// TTS for the courtroom. Two backends, tried in order:
//
// 1. **Remote** (preferred): POST /api/tts uses Rime for courtroom voices
//    and Gemini for the British-Ugandan respondent voice.
//
// 2. **Local fallback**: In-browser ONNX inference via a Web Worker
//    (lib/voice/tts.worker.ts). Downloads ~80 MB of model weights and runs
//    Kokoro-82M on the CPU through WASM. Heavy on RAM but works offline and
//    without an API key. Activated automatically when the remote API returns
//    501 (no token) or any network error.
//
// Produces audio plus estimated word timings in the shape TalkingHead's
// speakAudio() expects for lip-sync.

import { normalizeSpokenNumerals } from "@/lib/llm/text";
import { padTrailingSilence, shortenPauses } from "./pauses";
import { clearHighlight, highlightWord } from "./reading-guide";
import { RESPONDENT_VOICE } from "./respondent";

export type SpeechForLipsync = {
  text: string;
  audio: AudioBuffer;
  words: string[];
  wtimes: number[];
  wdurations: number[];
};

type AudioClip = { text: string; audio: Float32Array; sampleRate: number; times?: number[][] };

export const SENTENCE_PAUSE_MS = 420;

type TtsResponse =
  | { type: "ready" }
  | { type: "audio"; id: number; text: string; audio: Float32Array; sampleRate: number }
  | { type: "error"; id?: number; message: string };

type Pending = {
  resolve: (v: AudioClip) => void;
  reject: (e: Error) => void;
};

// ── Remote synthesis ───────────────────────────────────────────────────────

/**
 * A 501 disables remote synthesis for that set of voices for the session.
 * Track the respondent separately because it can use a different provider.
 */
let useRemoteTTS = true;
let useRemoteRespondentTTS = true;
let respondentRetryAt = 0;

export function speechRetryDelay(voice?: string) {
  return voice === RESPONDENT_VOICE ? Math.max(0, respondentRetryAt - Date.now()) : 0;
}
const WORKER_START_TIMEOUT_MS = 8_000;
const WORKER_SPEECH_TIMEOUT_MS = 12_000;

/** A shared OfflineAudioContext is fine — we only use it for decodeAudioData. */
let decodeCtx: OfflineAudioContext | null = null;

function getDecodeCtx(): OfflineAudioContext {
  if (!decodeCtx) decodeCtx = new OfflineAudioContext(1, 1, 24000);
  return decodeCtx;
}

/**
 * Call the server-side /api/tts route.
 * Returns the same shape as the worker path so callers don't need to care.
 */
async function speakOneRemote(
  text: string,
  voice?: string
): Promise<AudioClip> {
  if (speechRetryDelay(voice)) throw new Error("Respondent voice is rate limited");
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, wordTimings: text !== "." }),
    signal: AbortSignal.timeout(voice === RESPONDENT_VOICE ? 52_000 : 18_000),
  });

  if (res.status === 429 && voice === RESPONDENT_VOICE) {
    const retry = res.headers.get("Retry-After") || "60";
    const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    respondentRetryAt = Number.isFinite(until) ? until : Date.now() + 60_000;
  }
  if (res.status === 501) {
    if (voice === RESPONDENT_VOICE) useRemoteRespondentTTS = false;
    else useRemoteTTS = false;
    throw new Error("Remote TTS unavailable");
  }
  if (!res.ok) {
    throw new Error(`Remote TTS error: ${res.status}`);
  }

  const arrayBuf = await res.arrayBuffer();
  // Decode the audio bytes the server returned into raw PCM samples.
  const audioBuffer = await getDecodeCtx().decodeAudioData(arrayBuf.slice(0));
  const samples = audioBuffer.getChannelData(0);
  return {
    text,
    times: JSON.parse(res.headers.get("X-Word-Times") || "null") ?? undefined,
    audio: new Float32Array(samples),
    sampleRate: audioBuffer.sampleRate,
  };
}

// ── Local WASM worker path (fallback) ───────────────────────────────────────

let worker: Worker | null = null;
let workerFailure: Error | null = null;
let readyPromise: Promise<void> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function failWorker(err: Error) {
  workerFailure = err;
  worker?.terminate();
  worker = null;
  for (const request of pending.values()) request.reject(err);
  pending.clear();
}

function getWorker(): Worker {
  if (workerFailure) throw workerFailure;
  if (worker) return worker;
  worker = new Worker(new URL("./tts.worker.ts", import.meta.url));
  worker.addEventListener("message", (e: MessageEvent<TtsResponse>) => {
    const msg = e.data;
    if (msg.type === "audio") {
      pending.get(msg.id)?.resolve(msg);
      pending.delete(msg.id);
    } else if (msg.type === "error" && msg.id !== undefined) {
      pending.get(msg.id)?.reject(new Error(msg.message));
      pending.delete(msg.id);
    }
  });
  return worker;
}

function speakOneLocal(text: string, voice?: string) {
  const w = getWorker();
  const id = nextId++;
  return new Promise<AudioClip>((resolve, reject) => {
    const timeout = setTimeout(() => failWorker(new Error("Local speech synthesis timed out")), WORKER_SPEECH_TIMEOUT_MS);
    pending.set(id, {
      resolve: (clip) => { clearTimeout(timeout); resolve(clip); },
      reject: (err) => { clearTimeout(timeout); reject(err); },
    });
    try {
      w.postMessage({ type: "speak", id, text, voice });
    } catch (err) {
      failWorker(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function preloadWorker(voice?: string): Promise<void> {
  if (!readyPromise) {
    readyPromise = new Promise<void>((resolve, reject) => {
      const w = getWorker();
      const loaded = () => {
        clearTimeout(timeout);
        w.removeEventListener("message", onMessage);
      };
      const fail = (err: Error) => {
        loaded();
        failWorker(err);
        reject(err);
      };
      const onMessage = (event: MessageEvent<TtsResponse>) => {
        const msg = event.data;
        if (msg.type === "ready") {
          loaded();
          resolve();
        } else if (msg.type === "error" && msg.id === undefined) {
          fail(new Error(msg.message));
        }
      };
      const timeout = setTimeout(() => fail(new Error("Local speech worker did not start")), WORKER_START_TIMEOUT_MS);
      w.addEventListener("message", onMessage);
      w.addEventListener("error", (event) => fail(new Error(event.message || "Local speech worker failed")), { once: true });
      try {
        w.postMessage({ type: "init", voice });
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
  return readyPromise;
}

// ── Unified speak function ──────────────────────────────────────────────────

/**
 * Try remote first; on any failure, fall back to the local WASM worker.
 * If remote returns 501 the flag flips and all subsequent calls skip straight
 * to local without a round-trip.
 */
async function speakOne(
  text: string,
  voice?: string
): Promise<AudioClip> {
  if (voice === RESPONDENT_VOICE) {
    if (!useRemoteRespondentTTS) throw new Error("Respondent voice unavailable");
    return speakOneRemote(text, voice);
  }
  if (useRemoteTTS) {
    try {
      return await speakOneRemote(text, voice);
    } catch (err) {
      logRemote(`[TTS] Remote failed, falling back to local: ${err}`);
      // Fall through to local
    }
  }
  // Local WASM fallback — initialise the worker on first use
  await preloadWorker(voice);
  return speakOneLocal(text, voice);
}

/**
 * Preload TTS. For the remote path this is a no-op (the API is stateless).
 * For the local fallback it downloads the ONNX model. We probe the API once
 * to decide which path we'll use; if remote works, we skip the heavy
 * worker init entirely.
 */
export async function preloadTTS(voice?: string): Promise<void> {
  // A disposable probe costs one scarce Gemini request per sitting. The
  // respondent's remote voice is checked by the first real submission.
  if (voice === RESPONDENT_VOICE) return;
  if (voice === RESPONDENT_VOICE ? useRemoteRespondentTTS : useRemoteTTS) {
    try {
      // Lightweight probe — synthesize a tiny string to confirm the API works.
      // The result is discarded; we just want to know if 501 comes back.
      await speakOneRemote(".", voice);
      logRemote("[TTS] Remote speech synthesis available — skipping local model download");
      return;
    } catch {
      if (voice === RESPONDENT_VOICE) return;
      // Remote unavailable, fall through to worker init
      logRemote("[TTS] Remote unavailable, preloading local WASM model…");
    }
  }
  if (voice === RESPONDENT_VOICE) return;
  return preloadWorker(voice);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

// Kokoro doesn't emit word timestamps, so distribute the clip duration across
// words weighted by character count — close enough for viseme animation.
function estimateTimings(text: string, samples: Float32Array, rate: number) {
  const words = text.split(/\s+/).filter(Boolean);
  // Distribute words over voiced frames, leaving leading silence and pauses out.
  const frames: number[] = [];
  const step = Math.max(1, Math.round(rate * 0.01));
  for (let start = 0; start < samples.length; start += step) {
    let energy = 0;
    for (let i = start; i < Math.min(start + step, samples.length); i += 4) energy += samples[i] ** 2;
    if (energy / step > 0.000012) frames.push(start * 1000 / rate);
  }
  const durationMs = samples.length * 1000 / rate;
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const wtimes: number[] = [];
  const wdurations: number[] = [];
  let position = 0;
  const timeAt = (n: number) => frames.length
    ? frames[Math.min(frames.length - 1, Math.floor(n / total * frames.length))]
    : n / total * durationMs;
  for (const weight of weights) {
    const start = timeAt(position);
    position += weight;
    wtimes.push(start);
    wdurations.push(Math.max(1, timeAt(position) - start));
  }
  return { words, wtimes, wdurations };
}

function logRemote(msg: string) {
  console.log(msg);
  fetch("/api/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: msg }) }).catch(() => {});
}

/** The level every voice is brought to, and the most gain a quiet clip may get. */
const TARGET_RMS = 0.1;
const MAX_LEVEL_GAIN = 4;

/**
 * Bring a clip to the court's common loudness.
 *
 * Rime masters its speakers at different levels, and the bench's voice is
 * quieter than the advocates — unlevelled, the judge sounds distant while
 * counsel fills the room. RMS-normalising every clip makes the three voices
 * sit at one volume; the peak cap keeps the boost from clipping.
 */
function levelSamples(samples: Float32Array): { rms: number; gain: number } {
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sumSq += s * s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sumSq / (samples.length || 1));
  if (rms < 1e-5) return { rms, gain: 1 };

  let gain = Math.min(MAX_LEVEL_GAIN, TARGET_RMS / rms);
  if (peak * gain > 0.98) gain = 0.98 / peak;
  if (gain !== 1) {
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  }
  return { rms, gain };
}

function toSpeech(clip: AudioClip, pauseAfter = false): SpeechForLipsync {
  const { text, sampleRate } = clip;
  const { audio: samples, times } = shortenPauses(clip.audio, sampleRate, clip.times);
  const { rms, gain } = levelSamples(samples);
  logRemote(
    `[TTS] Synthesized "${text.substring(0, 20)}...", samples: ${samples.length}, ` +
      `rate: ${sampleRate}, rms: ${rms.toFixed(3)}, level gain: ${gain.toFixed(2)}x`
  );
  // AudioBuffer's bare constructor avoids spinning up (and leaking until GC)
  // a whole AudioContext per synthesized sentence.
  const playback = pauseAfter ? padTrailingSilence(samples, sampleRate, SENTENCE_PAUSE_MS) : samples;
  const buffer = new AudioBuffer({ length: playback.length, sampleRate, numberOfChannels: 1 });
  buffer.getChannelData(0).set(playback);
  const words = text.trim().split(/\s+/);
  if (times?.length === words.length && times.every(([start, end]) => Number.isFinite(start) && end >= start)) {
    return { text, audio: buffer, words, wtimes: times.map(t => t[0]), wdurations: times.map(t => t[1] - t[0]) };
  }
  return { text, audio: buffer, ...estimateTimings(text, samples, sampleRate) };
}

/** Rough sentence split, for callers that hand over a whole block of text. */
export function speechSegments(text: string, _voice?: string): string[] {
  // Preserve context such as "No. 1993" before splitting at punctuation.
  const spoken = normalizeSpokenNumerals(text.trim());
  // Gemini has a per-request quota. An advocate turn fits in one clip and
  // Gemini supplies the natural sentence cadence within it.
  if (_voice === RESPONDENT_VOICE) return spoken ? [spoken] : [];
  const sentences = spoken
    .split(/(?<=[.!?])(?<!\b(?:No|Cap|Art|Chap|Para|Reg|S|Ss|Dr|Mr|Mrs|Ms|Prof|Hon|Ltd)\.)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  // One sentence per clip gives every full stop the same audible beat.
  // The following clips are synthesized ahead of playback below.
  return sentences;
}

/**
 * How many sentences may be synthesised ahead of playback.
 *
 * The consumer plays one clip at a time and only asks for the next once the
 * current one has finished, so without lookahead every full stop eats the
 * network round-trip for the next clip (seconds of silence). Holding playback
 * two clips behind synthesis keeps the next sentences in flight while the
 * current one plays, so a slow round-trip can never leave a full stop silent.
 */
const SYNTH_LOOKAHEAD = 3;

/**
 * The first sentence of a turn that is about to speak, synthesised while the
 * current speaker is still talking. Lookahead cannot cover a speaker change:
 * the next turn's text does not exist until the model answers. The simulation
 * calls this as soon as that answer lands, so the next voice starts the moment
 * the previous one stops instead of waiting out a fresh round-trip.
 */
const prefetchedClips = new Map<
  string,
  Promise<AudioClip>
>();

function clipKey(sentence: string, voice?: string): string {
  return `${voice ?? ""}\u0000${sentence}`;
}

/** Warm the opening clips of a turn that is about to be spoken. */
export function prefetchSpeech(text: string, voice?: string): void {
  // Two sentences: the first covers the speaker change, the second covers the
  // first sentence's full stop. A single short opener ("Yes, Counsel.") would
  // otherwise leave the following sentence to a cold round-trip.
  for (const sentence of speechSegments(text, voice).slice(0, voice === RESPONDENT_VOICE ? 1 : 2)) {
    const key = clipKey(sentence, voice);
    if (prefetchedClips.has(key)) continue;
    const pending = speakOne(sentence, voice);
    // The consumer retries on use if this fails; keep a prefetch failure from
    // surfacing as an unhandled rejection in the meantime.
    pending.catch(() => {});
    prefetchedClips.set(key, pending);
  }
  // One turn is prefetched at a time; cap the map so retries or a new sitting
  // cannot accumulate clips.
  while (prefetchedClips.size > 8) {
    const oldest = prefetchedClips.keys().next().value;
    if (oldest === undefined) break;
    prefetchedClips.delete(oldest);
  }
}

/**
 * Synthesize sentence by sentence, yielding each clip as soon as it is ready
 * so the judge starts speaking after the FIRST sentence rather than the whole
 * reply. Accepts either a complete string or a stream of sentences, which is
 * what the live bench passes as the model produces them. Synthesis runs a
 * clip ahead of playback (see SYNTH_LOOKAHEAD), so the pause at a full stop
 * is playback scheduling, not a fresh round-trip.
 */
export async function* synthesizeStream(
  text: string | AsyncIterable<string>,
  voice?: string
): AsyncGenerator<SpeechForLipsync> {
  const source: AsyncIterable<string> =
    typeof text === "string"
      ? (async function* () {
          yield* speechSegments(text, voice);
        })()
      : text;

  const queue: Promise<AudioClip>[] = [];
  const enqueue = (sentence: string) => {
    const key = clipKey(sentence, voice);
    const prefetched = prefetchedClips.get(key);
    prefetchedClips.delete(key);
    // A warmed clip starts instantly; if it failed, retry the sentence so a
    // prefetch miss can never cost the turn its audio.
    const pending = prefetched
      ? prefetched.catch(() => speakOne(sentence, voice))
      : speakOne(sentence, voice);
    // If the consumer abandons the stream mid-playback this clip is never
    // awaited; swallow the rejection here so it does not surface as an
    // unhandled promise — a real await still rejects as before.
    pending.catch(() => {});
    queue.push(pending);
  };

  for await (const sentence of source) {
    const spoken = typeof text === "string" ? sentence : normalizeSpokenNumerals(sentence.trim());
    if (!spoken) continue;
    enqueue(spoken);
    while (queue.length >= SYNTH_LOOKAHEAD) {
      const clip = await queue.shift()!;
      if (!clip.audio.length) continue;
      yield toSpeech(clip, true);
    }
  }
  while (queue.length) {
    const clip = await queue.shift()!;
    if (!clip.audio.length) continue;
    yield toSpeech(clip, queue.length > 0);
  }
}

export async function synthesize(text: string, voice?: string): Promise<SpeechForLipsync> {
  const spoken = normalizeSpokenNumerals(text);
  const clip = await speakOne(spoken, voice);
  return toSpeech(clip);
}

// Browser speech keeps a hearing audible when the audio providers are unavailable.
export function speakFallback(text: string, signal: AbortSignal, voice?: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted || typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") {
      return resolve(false);
    }
    const u = new SpeechSynthesisUtterance(normalizeSpokenNumerals(text));
    if (voice === RESPONDENT_VOICE) {
      // OS voice catalogs differ. Prefer Ugandan English, then another
      // African English locale; do not substitute an unrelated accent.
      const voices = speechSynthesis.getVoices();
      const africanEnglish = ["UG", "KE", "TZ", "NG", "GH", "ZA"]
        .map((region) => voices.find((candidate) => new RegExp(`^en[-_]${region}$`, "i").test(candidate.lang)))
        .find(Boolean);
      if (!africanEnglish) return resolve(false);
      u.voice = africanEnglish;
    }
    u.lang = u.voice?.lang ?? "en-GB";
    u.rate = voice === "godfrey" ? 0.9 : 0.95;
    u.pitch = voice === "frost" ? 0.85 : 1;
    const matches = Array.from(u.text.matchAll(/\S+/g));
    const words = matches.map(m => m[0]);
    u.onboundary = (event) => {
      if (event.name !== "word" || signal.aborted) return;
      const i = matches.findIndex(m => m.index! + m[0].length > event.charIndex);
      if (i >= 0) highlightWord(words, i);
    };
    const finish = (played: boolean) => {
      clearHighlight(words);
      u.onboundary = null;
      clearTimeout(startTimeout);
      clearTimeout(endTimeout);
      signal.removeEventListener("abort", stop);
      u.onstart = u.onend = u.onerror = null;
      resolve(played);
    };
    const stop = () => {
      finish(false);
      speechSynthesis.cancel();
    };
    const startTimeout = setTimeout(stop, 3_000);
    const endTimeout = setTimeout(stop, Math.min(180_000, 5_000 + text.trim().split(/\s+/).length * 700));
    u.onstart = () => clearTimeout(startTimeout);
    u.onend = () => finish(true);
    u.onerror = () => finish(false);
    signal.addEventListener("abort", stop, { once: true });
    try { speechSynthesis.speak(u); } catch { finish(false); }
  });
}

export async function speakAloud(text: string | AsyncIterable<string>, voice: string, signal: AbortSignal): Promise<boolean> {
  let played = false;
  let spokenText = typeof text === "string" ? text : "";
  if (signal.aborted) return false;
  try {
    const source = typeof text === "string" ? text : (async function* () {
      for await (const piece of text) {
        spokenText += piece;
        yield piece;
      }
    })();
    for await (const speech of synthesizeStream(source, voice)) {
      if (signal.aborted) return played;
      signal.addEventListener("abort", abortAllSpeech, { once: true });
      try { await playSpeech(speech); }
      finally { signal.removeEventListener("abort", abortAllSpeech); }
      played = true;
    }
  } catch (err) {
    logRemote(`[TTS] Could not play synthesized speech: ${err}`);
  }
  // Keep a partially delivered turn on the record without replaying it in a second voice.
  return played || (spokenText.trim() ? speakFallback(spokenText, signal, voice) : false);
}

let sharedCtx: AudioContext | null = null;

export function unlockAudio() {
  if (!sharedCtx) {
    type WebkitWindow = Window & { webkitAudioContext?: typeof window.AudioContext };
    const AudioCtor = window.AudioContext || (window as WebkitWindow).webkitAudioContext;
    if (!AudioCtor) return;
    sharedCtx = new AudioCtor();
    logRemote(`[TTS] AudioContext created, state: ${sharedCtx.state}`);
  }
  if (sharedCtx.state === "suspended") {
    logRemote("[TTS] Resuming suspended AudioContext...");
    sharedCtx.resume().catch((err) => logRemote(`[TTS] Resume failed: ${err}`));
  }
}

let stopActiveSpeech: (() => void) | undefined;

export function abortAllSpeech() {
  stopActiveSpeech?.();
  clearHighlight();
}

/** Helper to play SpeechForLipsync directly without a talking head.
 *  `speed` adjusts playback rate (default 1 — natural rate). */
export async function playSpeech(speech: SpeechForLipsync, speed = 1): Promise<void> {
  abortAllSpeech();
  unlockAudio();
  // resume() is asynchronous. The first clip can arrive while the context is
  // still suspended, especially on mobile after the page regains focus.
  if (sharedCtx?.state === "suspended") await sharedCtx.resume();
  return new Promise((resolve, reject) => {
    try {
      const ctx = sharedCtx;
      if (ctx?.state !== "running") throw new Error("Browser audio playback is suspended");
      logRemote(`[TTS] Playing audio, state: ${ctx.state}, duration: ${speech.audio.duration}s, speed: ${speed}x`);
      const source = ctx.createBufferSource();
      source.buffer = speech.audio;
      source.playbackRate.value = speed;
      source.connect(ctx.destination);
      let frame = 0;
      let index = -1;
      const started = ctx.currentTime;
      const update = () => {
        const ms = (ctx.currentTime - started) * speed * 1000;
        while (index + 1 < speech.words.length && speech.wtimes[index + 1] <= ms) index++;
        if (index >= 0) highlightWord(speech.words, index);
        frame = requestAnimationFrame(update);
      };
      const finish = () => {
        if (stopActiveSpeech !== finish) return;
        stopActiveSpeech = undefined;
        cancelAnimationFrame(frame);
        clearHighlight(speech.words);
        clearTimeout(timeout);
        source.onended = null;
        try {
          source.stop();
        } catch {}
        source.disconnect();
        logRemote(`[TTS] Finished playing audio`);
        resolve();
      };

      const durationMs = (speech.audio.duration / speed) * 1000;
      source.start(started);
      frame = requestAnimationFrame(update);
      stopActiveSpeech = finish;
      source.onended = finish;
      const timeout = setTimeout(finish, durationMs + 500);
    } catch (err) {
      logRemote(`[TTS] Error in playSpeech: ${err}`);
      reject(err);
    }
  });
}
