import assert from "node:assert/strict";
import { createCitationNormalizer, normalizeCitations, normalizeSpokenNumerals } from "../lib/llm/text";
import { matchingProvisions } from "../lib/kb/provisions";
import { TORT_AUTHORITIES } from "../lib/kb/curated";
import { completeCaseReferences, unsupportedAuthorityMentions, verifiedCaseMentioned } from "../lib/kb/advocacy";
import { shortenPauses } from "../lib/voice/pauses";
import { speechSegments } from "../lib/voice/tts";
import { POST } from "../app/api/tts/route";
import { NextRequest } from "next/server";

async function test() {
  const sample = new Float32Array(5400);
  sample.fill(0.5, 0, 200);
  sample.fill(-0.5, 5200);
  const shortened = shortenPauses(sample, 1000, [[0, 200], [5200, 5400]]);
  assert.equal(shortened.audio.length, 700);
  assert.deepEqual(shortened.times, [[0, 200], [500, 700]]);
  assert.equal(shortened.audio[500], -0.5);
  const natural = sample.subarray(0, 500);
  assert.equal(shortenPauses(natural, 1000).audio, natural);
  const line = "In the court’s 1983 decision, [1993] appeared on page 1983.";
  const spoken = "In the court’s nineteen eighty three decision, [nineteen ninety three] appeared on page 1983.";
  assert.equal(normalizeCitations(line), line);
  const stream = createCitationNormalizer();
  assert.equal(["the court", "’", "s ", "1983 decision"].map(stream.push).join("") + stream.flush(), "the court’s 1983 decision");
  assert.deepEqual(speechSegments(line, "baobab"), [spoken]);
  assert.equal(normalizeSpokenNumerals("In one thousand nine hundred and eighty-three"), "In nineteen eighty three");
  assert.equal(normalizeSpokenNumerals("Section 1983, UGX 1983 and 1983 shillings"), "Section 1983, UGX 1983 and 1983 shillings");
  assert.equal(normalizeSpokenNumerals("KB Ltd v Kato and KB Ltd. vs Uganda"), "K B Limited versus Kato and K B Limited versus Uganda");
  assert.equal(normalizeSpokenNumerals("Kato v. Uganda"), "Kato versus Uganda");
  assert.deepEqual(speechSegments("All rise. The court is in session.", "godfrey"), ["All rise.", "The court is in session."]);
  assert.deepEqual(speechSegments("Much obliged, my Lord. The first point concerns duty. The second point concerns the disputed medical evidence.", "british-ugandan"), ["Much obliged, my Lord. The first point concerns duty. The second point concerns the disputed medical evidence."]);
  assert.deepEqual(speechSegments("Dr. Kato spoke. Counsel replied.", "baobab"), ["Dr. Kato spoke.", "Counsel replied."]);
  assert.deepEqual(speechSegments("Exhibit No. 1983 is dated 1903.", "baobab"), ["Exhibit No. 1983 is dated nineteen oh three."]);

  // Capture exactly what the public endpoint sends to the appellant's voice.
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.RIME_API_KEY;
  const originalGemini = process.env.GEMINI_TTS_API_KEY;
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

    process.env.GEMINI_TTS_API_KEY = "test";
    let limitedRequests = 0;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/interactions")) {
        limitedRequests++;
        return new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
      }
      const request = JSON.parse(String(init?.body));
      assert.equal(request.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
      assert.match(request.contents[0].parts[0].text, /British-Ugandan/);
      return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/l16;rate=24000", data: "AAA=" } }] } }] });
    };
    for (let turn = 0; turn < 2; turn++) {
      const audio = await POST(new NextRequest("http://localhost/api/tts", {
        method: "POST", body: JSON.stringify({ text: line, voice: "british-ugandan" }),
      }));
      assert.equal(audio.status, 200);
      const wav = Buffer.from(await audio.arrayBuffer());
      assert.equal(wav.toString("ascii", 0, 4), "RIFF");
      assert.equal(wav.readUInt32LE(24), 24000);
      assert.equal(wav.readUInt32LE(40), 2);
    }
    assert.equal(limitedRequests, 2);

    // When Gemini's last model is also limited, the respondent remains audible
    // through the independent female Rime voice.
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("generativelanguage.googleapis.com")) {
        return new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
      }
      const request = JSON.parse(String(init?.body));
      assert.equal(request.speaker, "cove");
      assert.equal(request.modelId, "mistv3");
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mp3" } });
    };
    const fallback = await POST(new NextRequest("http://localhost/api/tts", {
      method: "POST", body: JSON.stringify({ text: line, voice: "british-ugandan" }),
    }));
    assert.equal(fallback.status, 200);
    assert.equal(fallback.headers.get("X-Voice-Provider"), "rime-fallback");
    assert.deepEqual([...new Uint8Array(await fallback.arrayBuffer())], [1, 2, 3]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalGemini === undefined) delete process.env.GEMINI_TTS_API_KEY;
    else process.env.GEMINI_TTS_API_KEY = originalGemini;
    if (originalToken === undefined) delete process.env.RIME_API_KEY;
    else process.env.RIME_API_KEY = originalToken;
  }

  assert.equal(matchingProvisions("Are the lost profits too remote? Consider damages.", "contract")[0]?.ref, "Contracts Act, section 60");
  assert.deepEqual(matchingProvisions("Was a contract formed?", "contract"), []);
  assert.deepEqual(matchingProvisions("Are the lost profits too remote? Consider damages.", "criminal"), []);
  const statutes = TORT_AUTHORITIES.filter((entry) => entry.source === "statute");
  assert.deepEqual(unsupportedAuthorityMentions("Section 6 of the Law Reform (Miscellaneous Provisions) Act applies.", statutes), []);
  assert.deepEqual(unsupportedAuthorityMentions("Section 13 of the Occupational Safety and Health Act applies.", statutes), []);
  assert.deepEqual(unsupportedAuthorityMentions("Section 999 of the Occupational Safety and Health Act applies.", statutes), ["Section 999"]);
  const reportedCase = [{ id: "case-mumbere", source: "case" as const, title: "Mumbere Godwin v Uganda", ref: "Mumbere Godwin v Uganda, [2026] UGHC 166", text: "", verified: true }];
  assert.equal(completeCaseReferences("My Lord, [2026] UGHC 166 answers that point.", reportedCase), "My Lord, Mumbere Godwin v Uganda, [2026] UGHC 166 answers that point.");
  assert.equal(completeCaseReferences("Mumbere Godwin vs Uganda answers that point.", reportedCase), "Mumbere Godwin vs Uganda, [2026] UGHC 166 answers that point.");
  assert.equal(completeCaseReferences("Mumbere Godwin v Uganda, [2026] UGHC 166 answers that point.", reportedCase), "Mumbere Godwin v Uganda, [2026] UGHC 166 answers that point.");
  assert.equal(completeCaseReferences("Mumbere Godwin v Uganda, [2026] UGHC 166 answers that point.", reportedCase, ["Counsel previously cited Mumbere Godwin v Uganda, [2026] UGHC 166."]), "Mumbere Godwin v Uganda answers that point.");
  assert.equal(completeCaseReferences("My Lord, [2026] UGHC 166 answers that point.", reportedCase, ["The court previously cited Mumbere Godwin v Uganda, [2026] UGHC 166."]), "My Lord, Mumbere Godwin v Uganda answers that point.");
  assert.equal(completeCaseReferences("Mumbere Godwin v Uganda answers that point.", reportedCase, ["Counsel mentioned Mumbere Godwin v Uganda without a citation."]), "Mumbere Godwin v Uganda, [2026] UGHC 166 answers that point.");
  assert.equal(completeCaseReferences("Mumbere Godwin v Uganda, [2026] UGHC 166 applies. Mumbere Godwin v Uganda, [2026] UGHC 166 also answers causation.", reportedCase), "Mumbere Godwin v Uganda, [2026] UGHC 166 applies. Mumbere Godwin v Uganda also answers causation.");
  const onceStyled = completeCaseReferences("Mumbere Godwin v Uganda applies, and Mumbere Godwin v Uganda answers causation.", reportedCase);
  assert.equal(onceStyled, "Mumbere Godwin v Uganda, [2026] UGHC 166 applies, and Mumbere Godwin v Uganda answers causation.");
  assert.equal(completeCaseReferences(onceStyled, reportedCase), onceStyled);
  assert.equal(verifiedCaseMentioned("Opposing counsel invokes Mumbere Godwin vs Uganda, [2026] UGHC 166.", reportedCase)?.ref, reportedCase[0].ref);
  const workplaceCase = [{ id: "wangala", source: "case" as const, title: "Wangala v Steel and Tube Industries Limited", ref: "Wangala v Steel and Tube Industries Limited, [2024] UGHCCD 50", text: "", verified: true }];
  assert.equal(completeCaseReferences("The employer in Wangala was liable for unsafe machinery.", workplaceCase), "The employer in Wangala v Steel and Tube Industries Limited, [2024] UGHCCD 50 was liable for unsafe machinery.");
  assert.equal(completeCaseReferences("Wangala was injured at work.", workplaceCase), "Wangala was injured at work.");
  const docketCase = [{ id: "example", source: "case" as const, title: "Mumbere Godwin v Uganda", ref: "Mumbere Godwin v Uganda, UGHCC No. 3 of 2006", text: "", verified: true }];
  assert.equal(completeCaseReferences("My Lord, UGHCC No 3 of 2006 is distinguishable.", docketCase), "My Lord, Mumbere Godwin v Uganda, UGHCC No. 3 of 2006 is distinguishable.");
  const fossCase = [{ id: "foss", source: "case" as const, title: "Foss v Harbottle", ref: "Foss v Harbottle, (1843) 67 ER 189", text: "", verified: true }];
  assert.equal(completeCaseReferences("Foss vs Harbottle governs the question.", fossCase), "Foss vs Harbottle, (1843) 67 ER 189 governs the question.");
  assert.equal(completeCaseReferences("Foss vs Harbottle, (1843) 67 ER 189 governs the question.", fossCase, ["Foss v Harbottle, (1843) 67 ER 189 was cited."]), "Foss vs Harbottle governs the question.");
  assert.equal(completeCaseReferences("My Lord, (1843) 67 ER 189 applies.", fossCase, ["Foss v Harbottle, (1843) 67 ER 189 was cited."]), "My Lord, Foss v Harbottle applies.");
  assert.equal(completeCaseReferences("Foss v Harbottle, (1843) 67 ER 189 and Mumbere Godwin v Uganda apply.", [...fossCase, ...reportedCase], ["The respondent cited Foss v Harbottle, (1843) 67 ER 189."]), "Foss v Harbottle and Mumbere Godwin v Uganda, [2026] UGHC 166 apply.");
  const salomonCase = [{ id: "salomon", source: "case" as const, title: "Salomon v A Salomon & Co Ltd", ref: "Salomon v A Salomon & Co Ltd, [1897] AC 22 (HL)", text: "", verified: true }];
  assert.equal(completeCaseReferences("Salomon vs A Salomon & Co Ltd, [1897] AC 22 (HL) supports that point.", salomonCase), "Salomon vs A Salomon & Co Ltd, [1897] AC 22 (HL) supports that point.");
  assert.equal(completeCaseReferences("Salomon vs A Salomon & Co Ltd, [1897] AC 22 (HL) supports that point.", salomonCase, ["Salomon v A Salomon & Co Ltd, [1897] AC 22 (HL) was cited."]), "Salomon vs A Salomon & Co Ltd supports that point.");
  assert.deepEqual(unsupportedAuthorityMentions("My Lord, UGHCC No 3 of 2006 is distinguishable.", reportedCase), ["UGHCC No 3 of 2006"]);
  console.log("Hearing language checks passed.");
}
void test();
