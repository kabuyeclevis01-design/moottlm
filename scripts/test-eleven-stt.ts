import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/api/stt/route";

function recording(size = 200) {
  return new NextRequest("http://localhost/api/stt", {
    method: "POST",
    headers: {
      "Content-Type": "audio/webm",
      "X-Moot-Keyterms": encodeURIComponent(JSON.stringify(["Foss v Harbottle", "<invalid>"])),
    },
    body: new Uint8Array(size),
  });
}

async function main() {
  const previousKey = process.env.ELEVENLABS_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.ELEVENLABS_API_KEY = "test-key";
  try {
    let called = false;
    globalThis.fetch = async (input, init) => {
      assert.equal(input, "https://api.elevenlabs.io/v1/speech-to-text");
      const form = init?.body as FormData;
      if (!form.has("file")) return Response.json({ detail: { status: "missing_file" } }, { status: 422 });
      called = true;
      assert.equal(form.get("model_id"), "scribe_v3");
      assert.equal(form.get("numbers_format"), "digits");
      assert.deepEqual(form.getAll("keyterms"), ["Foss v Harbottle"]);
      return Response.json({ text: "Foss v Harbottle governs this point." });
    };
    assert.equal((await (await GET()).json()).available, true);
    const response = await POST(recording());
    assert.equal(response.status, 200);
    assert.equal((await response.json()).text, "Foss v Harbottle governs this point.");
    assert.equal(called, true);
    assert.equal((await POST(recording(10))).status, 400);

    globalThis.fetch = async () => Response.json({ detail: { status: "quota_exceeded" } }, { status: 401 });
    const unauthorized = await POST(recording());
    assert.equal(unauthorized.status, 503);
    assert.equal((await unauthorized.json()).code, "elevenlabs_quota");
    const checked = await (await GET()).json();
    assert.equal(checked.available, false);
    assert.equal(checked.reason, "quota_exceeded");
    console.log("ElevenLabs transcription route checks passed");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = previousKey;
  }
}

void main();
