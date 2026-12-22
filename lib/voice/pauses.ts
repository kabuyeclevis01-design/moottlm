// Trim sustained near-silence. Keep room on both sides of each cut so a
// quiet consonant or breath at the edge of speech stays intact.
export function shortenPauses(audio: Float32Array, sampleRate: number, times?: number[][]) {
  const block = Math.max(1, Math.round(sampleRate / 100));
  const cuts: { from: number; to: number }[] = [];
  let quietStart = 0;
  const endQuiet = (end: number) => {
    if (end - quietStart < sampleRate * 0.65) return;
    const from = quietStart + (quietStart ? Math.round(sampleRate * 0.16) : 0);
    const to = end - (end === audio.length ? 0 : Math.round(sampleRate * 0.14));
    if (to - from < audio.length) cuts.push({ from, to });
  };
  for (let i = 0; i < audio.length; i += block) {
    const end = Math.min(i + block, audio.length);
    for (let j = i; j < end; j++) {
      if (Math.abs(audio[j]) > 0.002) {
        endQuiet(i);
        quietStart = end;
        break;
      }
    }
  }
  endQuiet(audio.length);
  if (!cuts.length) return { audio, times };
  const trimmed = new Float32Array(audio.length - cuts.reduce((n, cut) => n + cut.to - cut.from, 0));
  let input = 0;
  let output = 0;
  for (const { from, to } of cuts) {
    trimmed.set(audio.subarray(input, from), output);
    output += from - input;
    input = to;
  }
  trimmed.set(audio.subarray(input), output);
  const remap = (ms: number) => {
    const frame = ms * sampleRate / 1000;
    const removed = cuts.reduce((n, { from, to }) => n + Math.max(0, Math.min(frame, to) - from), 0);
    return (frame - removed) * 1000 / sampleRate;
  };
  return { audio: trimmed, times: times?.map(pair => pair.map(remap)) };
}

/** Make the quiet tail at least this long without stacking a second pause on it. */
export function padTrailingSilence(audio: Float32Array, sampleRate: number, milliseconds: number) {
  let quietFrames = 0;
  for (let i = audio.length - 1; i >= 0 && Math.abs(audio[i]) <= 0.002; i--) quietFrames++;
  const missingFrames = Math.max(0, Math.round(sampleRate * milliseconds / 1000) - quietFrames);
  if (!missingFrames) return audio;
  const padded = new Float32Array(audio.length + missingFrames);
  padded.set(audio);
  return padded;
}
