import { NextRequest, NextResponse } from "next/server";
import { normalizeSpokenNumerals } from "@/lib/llm/text";
import { alignedRimeAudio } from "@/lib/voice/rime-alignment";
import { RESPONDENT_VOICE } from "@/lib/voice/respondent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every voice the courtroom UI can select. Most live in the coda model;
// moyo_david is an ethnic voice from arcana, so it needs its own model. A
// voice missing from these sets falls through to mistv2, which rejects the
// speaker with 400.
const CODA_VOICES = new Set(["marlu", "astra", "godfrey", "orion", "belle", "baobab", "frost", "lintel"]);
const ARCANA_VOICES = new Set(["moyo_david"]);

/** Route internal courtroom roles to user-selected ElevenLabs voice IDs. */
function elevenVoiceId(voice?: string): string | undefined {
  if (voice === "baobab") return process.env.ELEVENLABS_FIRST_COUNSEL_VOICE_ID;
  if (voice === RESPONDENT_VOICE) return process.env.ELEVENLABS_RESPONDENT_VOICE_ID;
  if (voice === "frost") return process.env.ELEVENLABS_JUDGE_VOICE_ID;
  if (voice === "godfrey") return process.env.ELEVENLABS_CLERK_VOICE_ID;
  return undefined;
}

async function synthesizeElevenLabs(text: string, voice: string | undefined, signal: AbortSignal): Promise<Response | null> {
  if (process.env.ELEVENLABS_ENABLED !== "true") return null;
  const key = process.env.ELEVENLABS_API_KEY;
  const voiceId = elevenVoiceId(voice);
  if (!key || !voiceId || !/^[A-Za-z0-9]{20}$/.test(voiceId)) return null;
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5" }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!res.ok) {
      console.warn(`[TTS API] ElevenLabs ${voice ?? "voice"} returned ${res.status}`);
      return null;
    }
    return new NextResponse(await res.arrayBuffer(), {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-Voice-Provider": "elevenlabs" },
    });
  } catch (err) {
    if (!signal.aborted) console.warn(`[TTS API] ElevenLabs ${voice ?? "voice"} failed:`, err);
    return null;
  }
}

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

// The preview endpoint returns raw mono PCM. Wrap it for browser decoding.
async function synthesizeKorePreview(text: string, key: string, base: string, signal: AbortSignal) {
  const response = await fetch(base.replace(/\/+$/, "").replace(/\/v1beta$/, "") +
    "/v1beta/models/gemini-3.1-flash-tts-preview:generateContent", {
    method: "POST", signal, headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: "Read the following submission verbatim as a composed female advocate with a natural British-Ugandan English accent.\n\n" + text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } },
    }),
  });
  if (!response.ok) return new Response(null, { status: response.status, headers: { "Retry-After": response.headers.get("Retry-After") || "60" } });
  const result = await response.json();
  const audio = result.candidates?.[0]?.content?.parts?.find((p: { inlineData?: { mimeType: string } }) =>
    p.inlineData?.mimeType.startsWith("audio/l16"))?.inlineData;
  if (!audio?.data) throw new Error("Missing PCM audio");
  const pcm = Buffer.from(audio.data, "base64");
  const rate = Number(/rate=(\d+)/.exec(audio.mimeType)?.[1] || 24000);
  const wav = Buffer.alloc(44 + pcm.length);
  wav.write("RIFF");
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return new Response(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
}

const respondentModels = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts", "gemini-3.1-flash-tts-preview"];
const retryAt = new Map<string, number>();

/** A separate female voice keeps the respondent audible during Gemini outages. */
async function respondentRimeFallback(text: string, token: string | undefined, signal: AbortSignal): Promise<Response | null> {
  if (!token || signal.aborted) return null;
  try {
    const res = await fetch("https://users.rime.ai/v1/rime-tts", {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "audio/mp3",
      },
      body: JSON.stringify({ text, speaker: "cove", modelId: "mistv3", lang: "en" }),
    });
    if (!res.ok) {
      console.warn(`[TTS API] Respondent fallback returned ${res.status}`);
      return null;
    }
    return new NextResponse(await res.arrayBuffer(), {
      headers: {
        "Content-Type": res.headers.get("Content-Type") || "audio/mp3",
        "Cache-Control": "no-store",
        "X-Voice-Provider": "rime-fallback",
      },
    });
  } catch (err) {
    if (!signal.aborted) console.warn("[TTS API] Respondent fallback failed:", err);
    return null;
  }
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
  let body: { text: string; voice?: string; wordTimings?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.text?.trim()) {
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  }

  const spokenText = normalizeSpokenNumerals(body.text);
  const elevenAudio = await synthesizeElevenLabs(spokenText, body.voice, req.signal);
  if (elevenAudio) return elevenAudio;
  if (body.voice === RESPONDENT_VOICE) {
    const directKey = process.env.GEMINI_TTS_API_KEY;
    const geminiKey = directKey || process.env.GEMINI_API_KEY;
    const gateway = directKey ? undefined : process.env.GOOGLE_GEMINI_BASE_URL;
    if (!geminiKey) {
      const fallback = await respondentRimeFallback(spokenText, token, req.signal);
      if (fallback) return fallback;
      return NextResponse.json({ error: "Respondent voice unavailable" }, { status: 501 });
    }
    try {
      const base = gateway || "https://generativelanguage.googleapis.com";
      const signal = AbortSignal.any([req.signal, AbortSignal.timeout(38_000)]);
      for (const model of respondentModels) {
        if ((retryAt.get(model) || 0) > Date.now()) continue;
        const response = model === "gemini-3.1-flash-tts-preview"
          ? await synthesizeKorePreview(spokenText, geminiKey, base, signal)
          : await synthesizeRespondent(spokenText, geminiKey, base, signal, model);
        if (response.ok) return response;
        console.warn(`[TTS API] Respondent ${model} returned ${response.status}`);
        if (response.status === 429) {
          const after = response.headers.get("Retry-After") || "60";
          const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
          retryAt.set(model, Number.isFinite(until) ? until : Date.now() + 60_000);
        }
      }
      const fallback = await respondentRimeFallback(spokenText, token, req.signal);
      if (fallback) return fallback;
      const next = Math.min(...respondentModels.map(model => retryAt.get(model) || 0));
      const seconds = Math.ceil((next - Date.now()) / 1000);
      return NextResponse.json({ error: "Respondent voice temporarily unavailable" }, {
        status: seconds > 0 ? 429 : 502,
        headers: { "Retry-After": String(Math.max(1, seconds)), "Cache-Control": "no-store" },
      });
    } catch (err) {
      console.warn("[TTS API] Respondent synthesis failed:", err);
      const fallback = await respondentRimeFallback(spokenText, token, req.signal);
      if (fallback) return fallback;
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
  if (body.wordTimings && modelId === "coda") {
    try {
      return await alignedRimeAudio(spokenText, speaker, token, AbortSignal.any([req.signal, AbortSignal.timeout(7000)]));
    } catch {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      // Keep the existing HTTP audio path when the alignment service is unavailable.
    }
  }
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
