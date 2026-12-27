import assert from "node:assert/strict";
import { clerkOpening } from "../lib/llm/clerk";
import {
  deadlineVerdict,
  STUDENT_CLOSING_AT_MS,
  STUDENT_SITTING_MS,
  STUDENT_VERDICT_GUARD_MS,
} from "../lib/llm/student-hearing";
import type { MootProblem } from "../lib/moot";

const base: MootProblem = {
  title: "A v B",
  facts: "A disputed delivery was made on Monday. The parties disagree about payment.",
  issues: ["Whether payment was due"],
  side: "plaintiff",
  proceeding: "high-court-civil",
};

assert.equal(STUDENT_SITTING_MS, 15 * 60_000);
assert.ok(STUDENT_CLOSING_AT_MS < STUDENT_VERDICT_GUARD_MS);
assert.ok(STUDENT_VERDICT_GUARD_MS < STUDENT_SITTING_MS);
assert.match(clerkOpening(base), /All rise.*A v B.*disputed delivery/);

for (const [proceeding, expected] of [
  ["high-court-civil", "claim is dismissed"],
  ["high-court-appeal", "appeal is dismissed"],
  ["magistrates-criminal", "accused is acquitted"],
  ["high-court-application", "application is dismissed"],
  ["equal-opportunities-tribunal", "complaint is dismissed"],
] as const) {
  const ruling = deadlineVerdict({ ...base, proceeding });
  assert.ok(ruling.includes(expected), proceeding);
  assert.ok(ruling.includes("Whether payment was due"), proceeding);
  assert.ok(ruling.endsWith("this session is adjourned."), proceeding);
}

console.log("Student hearing deadline and clerk checks passed");
