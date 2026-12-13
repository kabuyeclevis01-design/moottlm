// LLM provider abstraction. All three free-tier providers expose an
// OpenAI-compatible chat completions endpoint, so one client covers them.
// Order of preference is env-driven; on rate-limit/failure we fall through
// to the next configured provider.

import { normalizeCitations } from "./text";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ChatOptions = {
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  requireComplete?: boolean;
  /** Caller-controlled cancellation (request aborted, session ended). */
  signal?: AbortSignal;
  /** Per-provider attempt budget. Default 15s. */
  timeoutMs?: number;
  /** Restrict to specific providers, e.g. to keep a background job off the
   *  same rate-limit bucket as the live bench. */
  only?: ProviderId[];
};

export type ProviderId = "groq" | "gemini" | "openrouter" | "cloudflare";

/** Default per-attempt timeout. A judge that never answers is worse than one
 *  that fails over: without this a hung provider hung the whole bench. */
const DEFAULT_TIMEOUT_MS = 15_000;

type HttpProvider = { id: Exclude<ProviderId, "cloudflare">; baseUrl: string; apiKeyEnv: string };
type ProviderConfig = (HttpProvider | { id: "cloudflare" }) & {
  model: string;
  /**
   * Model ids tried, in order, when the primary fails — a free-tier model's
   * daily request quota is often spent while another model on the same key
   * still answers. The court would otherwise go silent the moment the
   * configured model hits its cap.
   */
  fallbacks?: string[];
};

const geminiBaseUrl = process.env.GOOGLE_GEMINI_BASE_URL?.trim().replace(/\/+$/, "");
const openRouterBaseUrl = process.env.OPENROUTER_BASE_URL?.trim().replace(/\/+$/, "");

const PROVIDERS: (HttpProvider & ProviderConfig)[] = [
  {
    id: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
    model: process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",
  },
  {
    id: "gemini",
    baseUrl: geminiBaseUrl
      ? `${geminiBaseUrl.replace(/\/v1beta(?:\/openai)?$/, "")}/v1beta/openai`
      : "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKeyEnv: "GEMINI_API_KEY",
    model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
    // Same key, separate daily quota. Fast enough for the bench's 15–20 s
    // per-attempt budget, unlike the larger flash models.
    fallbacks: ["gemini-3.5-flash-lite"],
  },
  {
    id: "openrouter",
    // Netlify's injected token authenticates against its gateway, not OpenRouter directly.
    baseUrl: openRouterBaseUrl || "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
    model: process.env.OPENROUTER_MODEL ?? (
      openRouterBaseUrl ? "google/gemini-3.1-flash-lite" : "meta-llama/llama-3.3-70b-instruct:free"
    ),
  },
];

// OpenNext stores bindings in a request-scoped context. Read it inside the
// request so builds, local Next.js and Netlify can use their existing providers.
type WorkersAi = {
  run(model: string, inputs: Record<string, unknown>, options: { signal: AbortSignal; returnRawResponse: true }): Promise<Response>;
};
function workersAi(): WorkersAi | undefined {
  const globals = globalThis as typeof globalThis & {
    [key: symbol]: { env?: { AI?: WorkersAi } } | undefined;
  };
  return globals[Symbol.for("__cloudflare-context__")]?.env?.AI;
}

export const NO_PROVIDER = "No text provider is available. Configure the Worker’s AI binding or a server-side model API key.";

export function configuredProviders(only?: ProviderId[]): ProviderConfig[] {
  const preferred = process.env.LLM_PROVIDER || (openRouterBaseUrl ? "openrouter" : undefined);
  let available: ProviderConfig[] = PROVIDERS.filter((p) => process.env[p.apiKeyEnv]);
  if (workersAi()) {
    available.unshift({ id: "cloudflare", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" });
  }
  if (only?.length) {
    const restricted = available.filter((p) => only.includes(p.id));
    // Never strand a caller with nothing: an unavailable preference falls
    // back to the full list rather than failing the request outright.
    if (restricted.length > 0) available = restricted;
  }
  if (!preferred) return available;
  return [
    ...available.filter((p) => p.id === preferred),
    ...available.filter((p) => p.id !== preferred),
  ];
}

/**
 * Reasoning models bill their hidden thinking tokens against max_tokens. The
 * court's spoken budgets (250–300) are sized for the visible answer alone, so
 * without headroom the whole allowance goes to reasoning and the completion
 * comes back empty (finish_reason "length", reasoning_tokens ≈ max_tokens).
 */
const REASONING_MODEL = /gpt-oss|gemini-2\.[5-9]|gemini-[3-9]|deepseek-r1/i;
const REASONING_HEADROOM = 2048;

/** Body shared by the buffered and streaming paths. */
function requestBody(
  p: ProviderConfig,
  messages: ChatMessage[],
  opts: ChatOptions,
  stream: boolean,
  model: string = p.model
) {
  const maxTokens = opts.maxTokens ?? 1024;
  return {
    messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: REASONING_MODEL.test(model) ? maxTokens + REASONING_HEADROOM : maxTokens,
    ...(opts.jsonMode ? { response_format: { type: "json_object" } } : {}),
    ...(stream ? { stream: true } : {}),
  };
}

export function requestCompletion(p: ProviderConfig, messages: ChatMessage[], opts: ChatOptions, stream: boolean, model: string, signal: AbortSignal) {
  const body = requestBody(p, messages, opts, stream, model);
  if (p.id === "cloudflare") {
    const ai = workersAi();
    if (!ai) throw new LLMError(NO_PROVIDER);
    return ai.run(model, body, { signal, returnRawResponse: true });
  }
  return fetch(`${p.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env[p.apiKeyEnv]}` },
    body: JSON.stringify({ model, ...body }),
    signal,
  });
}

/**
 * Combine the caller's signal with a per-attempt timeout.
 * Returns the signal plus a cleanup that must run to avoid a dangling timer.
 */
export function attemptSignal(opts: ChatOptions): {
  signal: AbortSignal;
  done: () => void;
  timedOut: () => boolean;
  /** Abort this attempt as a timeout — used by the streaming stall watchdog. */
  abort: () => void;
} {
  const ctl = new AbortController();
  let timedOut = false;
  const fail = () => {
    timedOut = true;
    ctl.abort();
  };
  const timer = setTimeout(fail, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    },
    timedOut: () => timedOut,
    abort: fail,
  };
}

export class LLMError extends Error {}

export async function chat(
  messages: ChatMessage[],
  opts: ChatOptions = {}
): Promise<{ content: string; provider: string; model: string }> {
  const providers = configuredProviders(opts.only);
  if (providers.length === 0) {
    throw new LLMError(
      NO_PROVIDER
    );
  }

  let lastError: unknown;
  for (const p of providers) {
    for (const model of [p.model, ...(p.fallbacks ?? [])]) {
      const attempt = attemptSignal(opts);
      try {
        const res = await requestCompletion(p, messages, opts, false, model, attempt.signal);
        if (!res.ok) {
          lastError = new LLMError(`${p.id} ${res.status}: ${await res.text()}`);
          // The chain overwrites lastError as it falls through, so without this
          // the only failure ever visible is the last provider's.
          console.warn(`[llm] ${p.id} ${model} failed: ${res.status}`);
          continue; // rate limited or misconfigured — try next model/provider
        }
        const data = await res.json();
        const choice = data.choices?.[0];
        if (opts.requireComplete && choice?.finish_reason === "length") {
          lastError = new LLMError(`${p.id} ${model}: incomplete completion`);
          continue;
        }
        const output = choice?.message?.content ?? (p.id === "cloudflare" ? data.response : undefined);
        const content = opts.jsonMode && output && typeof output === "object" ? JSON.stringify(output) : output;
        // Whitespace-only counts as empty: a reasoning model whose whole budget
        // went to hidden thinking returns 200 with content "", and handing that
        // back as success is how the courtroom went silent with a "could not be
        // reached" notice rather than failing over.
        if (typeof content !== "string" || !content.trim()) {
          lastError = new LLMError(`${p.id} ${model}: empty completion`);
          continue;
        }
        // House style travels with the text: everything this returns is either
        // shown on screen or spoken aloud.
        return { content: normalizeCitations(content), provider: p.id, model };
      } catch (err) {
        // A caller-initiated abort is not a provider failure — don't burn the
        // remaining providers retrying something nobody is waiting for.
        if (opts.signal?.aborted) throw err;
        lastError = attempt.timedOut()
          ? new LLMError(`${p.id}: timed out after ${opts.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`)
          : err;
        console.warn(
          `[llm] ${p.id} ${model} failed: ${lastError instanceof Error ? lastError.message.split("\n")[0].slice(0, 160) : lastError}`
        );
      } finally {
        attempt.done();
      }
    }
  }
  throw lastError instanceof Error ? lastError : new LLMError(String(lastError));
}
