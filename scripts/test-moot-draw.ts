import assert from "node:assert/strict";
import { LAW_SECTORS } from "../lib/sectors";
import { drawMoot, fallbackBrief, parseBrief } from "../lib/moot-generation";
import { hearingBody, opposingRole, proceedingFor, type MootProblem } from "../lib/moot";
import { arcSystemPrompt, counselSystemPrompt, judgeSystemPrompt } from "../lib/llm/judge";
import { rankTortAuthorities } from "../lib/kb/curated";

let state = 42;
const random = () => {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return state / 2 ** 32;
};

const forums = new Set<string>();
for (const { id } of LAW_SECTORS) {
  let previous: Parameters<typeof drawMoot>[2];
  let anchored = 0;
  for (let sample = 0; sample < 300; sample++) {
    const draw = drawMoot(id, random, previous);
    const roles: readonly string[] = proceedingFor(draw).roles;
    assert.ok(roles.includes(draw.side));
    assert.notEqual(draw.proceeding, previous?.proceeding);
    const prepared = fallbackBrief(id, draw);
    assert.ok(prepared.title && prepared.facts && prepared.issues.length >= 2);
    assert.ok(prepared.facts.includes(proceedingFor(draw).roles[0]));
    if (draw.proceeding === "magistrates-criminal") {
      assert.match(prepared.title, /^Uganda v /);
      assert.doesNotMatch(prepared.facts, /decision below/i);
    }
    if (draw.reference) {
      assert.ok(draw.scenario.forums.includes(draw.proceeding));
      anchored++;
      assert.match(draw.reference.url ?? "", /^https:/);
    } else {
      assert.equal(draw.scenario, undefined);
    }
    forums.add(draw.proceeding);
    previous = { proceeding: draw.proceeding, referenceId: draw.reference?.id };
  }
  assert.ok(anchored > 180 && anchored < 240, `${id} anchored draws: ${anchored}`);
}
assert.ok(forums.has("court-of-appeal"));
assert.ok(forums.has("high-court-civil"));
assert.ok(forums.has("magistrates-criminal"));
assert.ok(forums.has("equal-opportunities-tribunal"));
assert.ok(forums.has("human-rights-tribunal"));

const brief = parseBrief(JSON.stringify({ title: "Example", facts: "A contested claim", issues: ["Evidence", "Remedy"] }));
const tribunal: MootProblem = { ...brief, side: "respondent", proceeding: "equal-opportunities-tribunal" };
assert.equal(opposingRole(tribunal), "complainant");
assert.equal(hearingBody(tribunal), "tribunal");
assert.match(judgeSystemPrompt("constitutional", tribunal, false, "moderate", "closing-invite-first"), /Invite counsel for the complainant alone/);
assert.match(counselSystemPrompt("constitutional", tribunal, "moderate", "respondent", "opening"), /May it please the Tribunal/);
assert.match(counselSystemPrompt("constitutional", tribunal, "moderate", "respondent", "opening", "male", true), /chronological order/);
assert.deepEqual(rankTortAuthorities("drainage excavation obstructs access", { sectorId: "tort", sources: ["statute"], k: 2 }), []);
assert.deepEqual(rankTortAuthorities("local authority drainage works obstruct access", { sectorId: "tort", sources: ["statute"], k: 2 }), []);
assert.ok(rankTortAuthorities("workplace injury from unsafe machinery", { sectorId: "tort", sources: ["statute"], k: 2 }).some((entry) => entry.ref.includes("section 13")));
assert.match(arcSystemPrompt("constitutional", tribunal), /"winner": "complainant" \| "respondent"/);
const trial: MootProblem = { ...brief, side: "accused", proceeding: "magistrates-criminal" };
assert.equal(opposingRole(trial), "prosecution");
assert.match(judgeSystemPrompt("criminal", trial), /beyond reasonable doubt/);
assert.equal(opposingRole({ ...brief, side: "respondent" }), "appellant");
console.log("Moot shuffle, reference coverage, role pairing, forum prompts and legacy appeals passed.");
