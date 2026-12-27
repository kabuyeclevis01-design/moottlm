import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store" };
let keyCheck: { available: boolean; checkedAt: number } | null = null;

export async function GET() {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ available: false }, { headers: responseHeaders });
  if (keyCheck && Date.now() - keyCheck.checkedAt < 60_000) {
    return NextResponse.json({ available: keyCheck.available }, { headers: responseHeaders });
  }
  let available = false;
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/user", {
      headers: { "xi-api-key": key },
      signal: AbortSignal.timeout(4000),
    });
    // A restricted key can be denied the user endpoint but still have STT access.
    available = res.ok || res.status === 403;
  } catch { /* Use browser recognition until provider status can be checked. */ }
  keyCheck = { available, checkedAt: Date.now() };
  return NextResponse.json({ available }, { headers: responseHeaders });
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
    const mime = req.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!mime?.startsWith("audio/")) {
      return NextResponse.json({ error: "A valid audio recording is required" }, { status: 400, headers: responseHeaders });
    }
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength < 100 || bytes.byteLength > MAX_AUDIO_BYTES) {
      return NextResponse.json({ error: "A valid audio recording is required" }, { status: 400, headers: responseHeaders });
    }
    file = new File([bytes], mime.includes("mp4") ? "submission.mp4" : mime.includes("aiff") ? "submission.aiff" : "submission.webm", { type: mime });
    const rawTerms = req.headers.get("x-moot-keyterms");
    if (rawTerms) {
      const requested = JSON.parse(decodeURIComponent(rawTerms));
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
      const failure: { detail?: { status?: string }; code?: string } = await res.json().catch(() => ({}));
      const providerCode = (failure.detail?.status || failure.code || "unknown").slice(0, 60);
      console.warn(`[STT API] ElevenLabs returned ${res.status}: ${providerCode}`);
      if (res.status === 401) {
        keyCheck = { available: false, checkedAt: Date.now() };
        return NextResponse.json({ code: "elevenlabs_auth", providerCode, error: "ElevenLabs rejected the configured key. Use browser recognition or type your submission." }, { status: 503, headers: responseHeaders });
      }
      return NextResponse.json({ error: "Transcription was unavailable. Please retry or type your submission." }, { status: 502, headers: responseHeaders });
    }
    const result: { text?: string } = await res.json();
    if (!result.text?.trim()) return NextResponse.json({ error: "No speech was detected. Please retry." }, { status: 422, headers: responseHeaders });
    return NextResponse.json({ text: result.text.trim() }, { headers: responseHeaders });
  } catch {
    return NextResponse.json({ error: "Transcription timed out. Please retry or type your submission." }, { status: 502, headers: responseHeaders });
  }
}
