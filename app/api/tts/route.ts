import { NextRequest, NextResponse } from "next/server";
import { normalizeSpokenNumerals } from "@/lib/llm/text";
import { RESPONDENT_VOICE } from "@/lib/voice/respondent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every voice the courtroom UI can select. Most live in the coda model;
// moyo_david is an ethnic voice from arcana, so it needs its own model. A
// voice missing from these sets falls through to mistv2, which rejects the
// speaker with 400.
const CODA_VOICES = new Set(["marlu", "astra", "godfrey", "orion", "belle", "baobab", "frost", "lintel"]);
const ARCANA_VOICES = new Set(["moyo_david"]);

async function synthesizeRespondent(text: string, apiKey: string, baseUrl: string, signal: AbortSignal, model: string) {
  const res = await fetch(
    `${baseUrl.replace(/\/+$/, "").replace(/\/v1beta$/, "")}/v1beta/interactions`,
    {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      body: JSON.stringify({
        model,
        store: false,
        input: [{
          type: "user_input",
          content: [{
            type: "text",
            text,
            annotations: [{
              type: "speech_metadata",
              style: "Natural British-Ugandan English accent. A composed female courtroom advocate addressing the bench.",
            }],
          }],
        }],
        response_format: { type: "audio", mime_type: "audio/wav" },
        generation_config: { speech_config: [{ voice: "Kore" }] },
      }),
    }
  );
  if (!res.ok) {
    return NextResponse.json(
      { error: "Respondent voice unavailable", providerStatus: res.status },
      res.status === 429
        ? { status: 429, headers: { "Retry-After": res.headers.get("Retry-After") || "60", "Cache-Control": "no-store" } }
        : { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const result: {
    steps?: { type: string; content?: { type: string; mime_type?: string; data?: string }[] }[];
  } = await res.json();
  const audio = result.steps
    ?.filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .find((part) => part.type === "audio" && part.mime_type === "audio/wav")?.data;
  if (!audio) throw new Error("Gemini TTS returned no WAV audio");

  return new NextResponse(Uint8Array.from(Buffer.from(audio, "base64")), {
    headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/tts
 *
 * Proxies text-to-speech requests to Gemini or Rime.
 * Returns raw audio bytes (WAV or MP3) to the browser so
 * the client never loads the ~80 MB ONNX model locally.
 *
 * Body: { text: string; voice?: string }
 */
export async function POST(req: NextRequest) {
  const token = process.env.RIME_API_KEY;
  let body: { text: string; voice?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  const spokenText = normalizeSpokenNumerals(body.text);
  if (body.voice === RESPONDENT_VOICE) {
    const directKey = process.env.GEMINI_TTS_API_KEY;
    const geminiKey = directKey || process.env.GEMINI_API_KEY;
    const gateway = directKey ? undefined : process.env.GOOGLE_GEMINI_BASE_URL;
    if (!geminiKey) {
      return NextResponse.json({ error: "Respondent voice unavailable" }, { status: 501 });
    }
    try {
      const base = gateway || "https://generativelanguage.googleapis.com";
      let response = await synthesizeRespondent(spokenText, geminiKey, base, req.signal, "gemini-3.8-flash-lite-tts");
      if (response.status === 429 && !req.signal.aborted) {
        // Both models accept the same Kore voice and accent direction. Only one clip reaches playback.
        const backup = await synthesizeRespondent(spokenText, geminiKey, base, req.signal, "gemini-3.8-flash-tts");
        if (backup.ok || backup.status === 429) response = backup;
      }
      if (!response.ok) response.headers.set("X-Speech-Provider", gateway ? "gateway" : "google");
      return response;
    } catch (err) {
      console.warn("[TTS API] Respondent synthesis failed:", err);
      return NextResponse.json({ error: "Respondent voice unavailable" }, { status: 502 });
    }
  }

  if (!token) {
    return NextResponse.json(
      { error: "Remote TTS unavailable" },
      { status: 501 }
    );
  }

  const speaker = body.voice || "astra";
  // The courtroom voices all live in the coda model, which reads digits and
  // figures correctly — mistv2 garbles numerals mid-sentence. moyo_david is
  // an ethnic voice that only exists in arcana. Unknown voice names (e.g.
  // passed-through Kokoro ids) keep the mistv2 fallback.
  const modelId = CODA_VOICES.has(speaker)
    ? "coda"
    : ARCANA_VOICES.has(speaker)
      ? "arcana"
      : "mistv2";
  const payload = {
    text: spokenText,
    speaker,
    modelId,
  };

  try {
    const res = await fetch("https://users.rime.ai/v1/rime-tts", {
      method: "POST",
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(9_000)]),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "audio/mp3",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.error(`[TTS API] Rime API error ${res.status}: ${errText}`);
      return NextResponse.json(
        { error: `Rime API error: ${res.status}` },
        { status: 502 }
      );
    }

    const audioBytes = await res.arrayBuffer();
    return new NextResponse(audioBytes, {
      status: 200,
      headers: {
        "Content-Type": res.headers.get("Content-Type") || "audio/mp3",
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[TTS API] fetch failed:", err);
    return NextResponse.json(
      { error: "Failed to reach Rime API" },
      { status: 502 }
    );
  }
}
