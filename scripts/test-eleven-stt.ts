import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/api/stt/route";

async function main() {
  const previousKey = process.env.ELEVENLABS_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.ELEVENLABS_API_KEY = "test-key";
  try {
  const status = await GET();
  assert.equal((await status.json()).available, true);

  let called = false;
  globalThis.fetch = async (input, init) => {
    called = true;
    assert.equal(input, "https://api.elevenlabs.io/v1/speech-to-text");
    const form = init?.body as FormData;
    assert.equal(form.get("model_id"), "scribe_v3");
    assert.equal(form.get("numbers_format"), "digits");
    assert.deepEqual(form.getAll("keyterms"), ["Foss v Harbottle"]);
    return Response.json({ text: "Foss v Harbottle governs this point." });
  };

  const form = new FormData();
  form.set("file", new File([new Uint8Array(200)], "submission.webm", { type: "audio/webm" }));
  form.set("keyterms", JSON.stringify(["Foss v Harbottle", "<invalid>"]));
  const response = await POST(new NextRequest("http://localhost/api/stt", { method: "POST", body: form }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).text, "Foss v Harbottle governs this point.");
  assert.equal(called, true);

  const invalid = new FormData();
  invalid.set("file", new File([new Uint8Array(10)], "submission.webm", { type: "audio/webm" }));
  assert.equal((await POST(new NextRequest("http://localhost/api/stt", { method: "POST", body: invalid }))).status, 400);
  console.log("ElevenLabs transcription route checks passed");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = previousKey;
  }
}

void main();
