import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store" };

export async function GET() {
  return NextResponse.json({ available: Boolean(process.env.ELEVENLABS_API_KEY) }, { headers: responseHeaders });
}

export async function POST(req: NextRequest) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ error: "ElevenLabs transcription is not configured" }, { status: 503, headers: responseHeaders });
  if (Number(req.headers.get("content-length")) > MAX_AUDIO_BYTES + 4096) {
    return NextResponse.json({ error: "Recording is too large" }, { status: 413, headers: responseHeaders });
  }
  let file: File;
  let keyterms: string[] = [];
  try {
    const incoming = await req.formData();
    const audio = incoming.get("file");
    if (!(audio instanceof File) || !audio.type.startsWith("audio/") || audio.size < 100 || audio.size > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: "A valid audio recording is required" }, { status: 400, headers: responseHeaders });
    }
    file = audio;
    const rawTerms = incoming.get("keyterms");
    if (typeof rawTerms === "string") {
      const requested = JSON.parse(rawTerms);
      if (Array.isArray(requested)) keyterms = requested.filter((term): term is string =>
        typeof term === "string" && term.length <= 50 && term.trim().split(/\s+/).length <= 5 &&
        !/[<>{}\[\]\\]/.test(term)).slice(0, 12);
    }
  } catch {
    return NextResponse.json({ error: "Invalid recording" }, { status: 400, headers: responseHeaders });
  }

  const form = new FormData();
  form.set("file", file, file.name || "submission.webm");
  form.set("model_id", "scribe_v3");
  form.set("language_code", "en");
  form.set("numbers_format", "digits");
  form.set("tag_audio_events", "false");
  form.set("timestamps_granularity", "none");
  for (const term of keyterms) form.append("keyterms", term);
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": key },
      body: form,
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(35_000)]),
    });
    if (!res.ok) {
      console.warn(`[STT API] ElevenLabs returned ${res.status}`);
      return NextResponse.json({ error: "Transcription was unavailable. Please retry or type your submission." }, { status: 502, headers: responseHeaders });
    }
    const result: { text?: string } = await res.json();
    if (!result.text?.trim()) return NextResponse.json({ error: "No speech was detected. Please retry." }, { status: 422, headers: responseHeaders });
    return NextResponse.json({ text: result.text.trim() }, { headers: responseHeaders });
  } catch {
    return NextResponse.json({ error: "Transcription timed out. Please retry or type your submission." }, { status: 502, headers: responseHeaders });
  }
}
