import assert from "node:assert/strict";
import { createCitationNormalizer, normalizeCitations, normalizeSpokenNumerals } from "../lib/llm/text";
import { matchingProvisions } from "../lib/kb/provisions";
import { speechSegments } from "../lib/voice/tts";
import { POST } from "../app/api/tts/route";
import { NextRequest } from "next/server";

async function test() {
  const line = "In the court’s 1983 decision, [1993] appeared on page 1983.";
  const spoken = "In the court’s nineteen eighty three decision, [nineteen ninety three] appeared on page 1983.";
  assert.equal(normalizeCitations(line), line);
  const stream = createCitationNormalizer();
  assert.equal(["the court", "’", "s ", "1983 decision"].map(stream.push).join("") + stream.flush(), "the court’s 1983 decision");
  assert.deepEqual(speechSegments(line, "baobab"), [spoken]);
  assert.equal(normalizeSpokenNumerals("In one thousand nine hundred and eighty-three"), "In nineteen eighty three");
  assert.equal(normalizeSpokenNumerals("Section 1983, UGX 1983 and 1983 shillings"), "Section 1983, UGX 1983 and 1983 shillings");
  assert.deepEqual(speechSegments("Exhibit No. 1983 is dated 1903.", "baobab"), ["Exhibit No. 1983 is dated nineteen oh three."]);

  // Capture exactly what the public endpoint sends to the appellant's voice.
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.RIME_API_KEY;
  try {
    process.env.RIME_API_KEY = "test";
    let sent;
    globalThis.fetch = async (_url, init) => {
      sent = JSON.parse(String(init?.body));
      return new Response(new Uint8Array([1]), { headers: { "Content-Type": "audio/mp3" } });
    };
    const response = await POST(new NextRequest("http://localhost/api/tts", {
      method: "POST", body: JSON.stringify({ text: line, voice: "baobab" }),
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(sent, { text: spoken, speaker: "baobab", modelId: "coda" });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.RIME_API_KEY;
    else process.env.RIME_API_KEY = originalToken;
  }

  assert.equal(matchingProvisions("Are the lost profits too remote? Consider damages.", "contract")[0]?.ref, "Contracts Act, section 60");
  assert.deepEqual(matchingProvisions("Was a contract formed?", "contract"), []);
  assert.deepEqual(matchingProvisions("Are the lost profits too remote? Consider damages.", "criminal"), []);
  console.log("Hearing language checks passed.");
}
void test();
