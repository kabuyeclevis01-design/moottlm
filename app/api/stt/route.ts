import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store" };
let keyCheck: { available: boolean; reason?: string; checkedAt: number } | null = null;

async function providerErrorCode(res: Response): Promise<string> {
  const failure: { detail?: { status?: string }; code?: string } = await res.json().catch(() => ({}));
  const code = failure.detail?.status || failure.code || "unknown";
  return /^[a-z_]{1,60}$/.test(code) ? code : "unknown";
}

function statusProbeAudio(): File {
  // A valid 0.2-second mono WAV reaches the provider's quota check. Invalid
  // requests can return 422 before quota is checked and give a false positive.
  const sampleCount = 3200;
  const bytes = new ArrayBuffer(44 + sampleCount * 2);
  const view = new DataView(bytes);
  const label = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  label(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  label(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, "data");
  view.setUint32(40, sampleCount * 2, true);
  return new File([bytes], "status.wav", { type: "audio/wav" });
}

export async function GET() {
  if (process.env.ELEVENLABS_ENABLED !== "true") {
    return NextResponse.json({ available: false, reason: "disabled" }, { headers: responseHeaders });
  }
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ available: false, reason: "not_configured" }, { headers: responseHeaders });
  if (keyCheck && Date.now() - keyCheck.checkedAt < 60_000) {
    return NextResponse.json({ available: keyCheck.available, reason: keyCheck.reason }, { headers: responseHeaders });
  }
  let available = false;
  let reason: string | undefined;
  try {
    const probe = new FormData();
    probe.set("model_id", "scribe_v3");
    probe.set("file", statusProbeAudio());
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": key },
      body: probe,
      signal: AbortSignal.timeout(4000),
    });
    available = res.ok;
    if (!available) reason = await providerErrorCode(res);
  } catch { reason = "provider_unavailable"; }
  keyCheck = { available, reason, checkedAt: Date.now() };
  return NextResponse.json({ available, reason }, { headers: responseHeaders });
}

export async function POST(req: NextRequest) {
  if (process.env.ELEVENLABS_ENABLED !== "true") {
    return NextResponse.json({ error: "ElevenLabs transcription is disabled. Use browser recognition or type your submission." }, { status: 503, headers: responseHeaders });
  }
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
      const providerCode = await providerErrorCode(res);
      console.warn(`[STT API] ElevenLabs returned ${res.status}: ${providerCode}`);
      if (res.status === 401) {
        const quota = providerCode === "quota_exceeded";
        keyCheck = { available: false, reason: providerCode, checkedAt: Date.now() };
        return NextResponse.json({ code: quota ? "elevenlabs_quota" : "elevenlabs_auth", providerCode,
          error: quota ? "ElevenLabs quota is exhausted. Browser recognition remains available." : "ElevenLabs rejected the configured key. Browser recognition remains available." },
        { status: 503, headers: responseHeaders });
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
