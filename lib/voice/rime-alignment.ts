import { WebSocket } from "undici";

type Span = { text: string; start: string; end: string };

/** Ask Coda to align its finished recording. Send only millisecond offsets to the client. */
export function alignedRimeAudio(text: string, speaker: string, token: string, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket("wss://coda.api.rime.ai/ws", {
      protocols: ["rime.v1.json"], headers: { Authorization: `Bearer ${token}` },
    });
    const chunks: Buffer[] = [];
    const close = () => {
      signal.removeEventListener("abort", abort);
      socket.close();
    };
    const fail = () => { reject(new Error("Timed audio unavailable")); close(); };
    const abort = () => fail();
    signal.addEventListener("abort", abort, { once: true });
    socket.onerror = fail;
    socket.onclose = () => {
      signal.removeEventListener("abort", abort);
      reject(new Error("Audio connection closed"));
    };
    socket.onmessage = ({ data }) => {
      try {
        const event = JSON.parse(String(data));
        if (event.ready) {
          socket.send(JSON.stringify({ contextId: "turn", start: {
            text, speaker, language: "en", audioParameters: { audioFormat: "audio/mp3" }, timestamps: { enable: true },
          } }));
        } else if (event.audio) {
          chunks.push(Buffer.from(event.audio, "base64"));
        } else if (event.error) {
          fail();
        } else if (event.done) {
          if (!chunks.length) return fail();
          const words = text.trim().split(/\s+/);
          const spans: Span[] = event.done.timestamps?.spans ?? [];
          const headers = new Headers({ "Content-Type": "audio/mp3", "Cache-Control": "no-store" });
          if (spans.length === words.length && spans.every((span, i) => span.text === words[i])) {
            const times = spans.map(s => [s.start, s.end].map(t => Math.round(parseFloat(t) * 1000)));
            const encoded = JSON.stringify(times);
            if (encoded.length < 6000) headers.set("X-Word-Times", encoded);
          }
          resolve(new Response(new Uint8Array(Buffer.concat(chunks)), { headers }));
          close();
        }
      } catch { fail(); }
    };
  });
}
