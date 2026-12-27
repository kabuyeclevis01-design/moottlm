/** Record one push-to-talk submission, then transcribe it through the server. */
export type AudioTurnRecorder = {
  stop(): Promise<string>;
  abort(): void;
};

export function audioCaptureSupported(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";
}

export async function startAudioTurn(keyterms: string[], signal: AbortSignal): Promise<AudioTurnRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  if (signal.aborted) {
    release();
    throw new DOMException("Recording cancelled", "AbortError");
  }
  const preferred = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
    .find((type) => MediaRecorder.isTypeSupported(type));
  let recorder: MediaRecorder;
  try { recorder = new MediaRecorder(stream, preferred ? { mimeType: preferred } : undefined); }
  catch (err) { release(); throw err; }
  const chunks: Blob[] = [];
  const recorded = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => reject(new Error("Microphone recording failed"));
    recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
  });
  try { recorder.start(); } catch (err) { release(); throw err; }
  let stopped: Promise<string> | null = null;
  const abort = () => {
    if (recorder.state !== "inactive") recorder.stop();
    release();
  };
  signal.addEventListener("abort", abort, { once: true });
  return {
    abort,
    stop() {
      if (stopped) return stopped;
      stopped = (async () => {
        if (recorder.state !== "inactive") recorder.stop();
        try {
          const audio = await recorded;
          if (signal.aborted) return "";
          const res = await fetch("/api/stt", {
            method: "POST",
            headers: {
              "Content-Type": audio.type || "audio/webm",
              "X-Moot-Keyterms": encodeURIComponent(JSON.stringify(keyterms)),
            },
            body: audio,
            signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
          });
          const data: { text?: string; error?: string; code?: string } = await res.json();
          if (data.code === "elevenlabs_quota") throw new Error("ElevenLabs quota exceeded");
          if (data.code === "elevenlabs_auth") throw new Error("ElevenLabs key rejected");
          if (!res.ok) throw new Error(data.error || "Transcription unavailable");
          return data.text?.trim() || "";
        } finally {
          signal.removeEventListener("abort", abort);
          release();
        }
      })();
      return stopped;
    },
  };
}
