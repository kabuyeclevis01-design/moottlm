import assert from "node:assert/strict";
import { ensureJudgeInvitation, judgeHandoverPlan } from "../lib/llm/handover";
import type { MootProblem } from "../lib/moot";
import type { Speaker } from "../lib/store";

const problem: MootProblem = {
  title: "Kato v Nambi", facts: "A disputed negligence claim.", issues: ["Causation"],
  side: "appellant", proceeding: "court-of-appeal",
};
const turns = (...speakers: Speaker[]) => speakers.map((speaker) => ({ speaker }));

assert.equal(judgeHandoverPlan({ problem, transcript: turns("counsel") }).handover, false);
assert.deepEqual(judgeHandoverPlan({ problem, transcript: turns("counsel", "judge", "counsel") }),
  { target: { side: "respondent", opening: true }, handover: true });
assert.equal(judgeHandoverPlan({ problem, transcript: turns("counsel", "judge", "counsel", "opposing", "counsel") }).handover, false);
assert.deepEqual(judgeHandoverPlan({ problem, transcript: turns("counsel", "judge", "counsel", "opposing", "counsel", "counsel", "counsel") }),
  { target: { side: "respondent", opening: false }, handover: true });
assert.equal(judgeHandoverPlan({ problem, transcript: turns("counsel", "counsel"), phase: "closing-ruling" }).handover, false);
assert.equal(judgeHandoverPlan({ problem, transcript: turns("counsel", "counsel"), holdOpposing: true }).handover, false);
assert.deepEqual(judgeHandoverPlan({ problem, transcript: turns("counsel", "counsel"), turnTo: { side: "respondent", opening: true } }),
  { target: { side: "respondent", opening: true }, handover: false });
assert.equal(ensureJudgeInvitation("", { side: "respondent", opening: true }), "Counsel for the respondent, please make your opening submission.");
assert.equal(ensureJudgeInvitation("Counsel for the respondent, you may open.", { side: "respondent", opening: true }), "Counsel for the respondent, you may open.");
console.log("Judge handover checks passed.");
