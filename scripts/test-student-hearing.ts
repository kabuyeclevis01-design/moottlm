import assert from "node:assert/strict";
import { clerkOpening } from "../lib/llm/clerk";
import {
  deadlineVerdict,
  STUDENT_CLOSING_AT_MS,
  STUDENT_SITTING_MS,
} from "../lib/llm/student-hearing";
import type { MootProblem } from "../lib/moot";
import { opposingOpening } from "../lib/llm/opposing-opening";

const base: MootProblem = {
  title: "A v B",
  facts: "A disputed delivery was made on Monday. The parties disagree about payment.",
  issues: ["Whether payment was due"],
  side: "plaintiff",
  proceeding: "high-court-civil",
};

assert.equal(STUDENT_SITTING_MS, 15 * 60_000);
assert.ok(STUDENT_CLOSING_AT_MS < STUDENT_SITTING_MS);
assert.match(clerkOpening(base), /All rise.*A v B.*disputed delivery/);
const opponent = opposingOpening(base, "defendant", "May it please this Honourable Court. I appear for the defendant. The evidence does not establish payment.");
assert.match(opponent, /^May it please this Honourable Court\. I am Counsel Grace Nankya, appearing for the defendant\./);
assert.match(opponent, /The matter before the court is A v B\./);
assert.match(opponent, /A disputed delivery was made on Monday/);
assert.match(opponent, /The evidence does not establish payment\.$/);
assert.equal((opponent.match(/May it please this Honourable Court/g) ?? []).length, 1);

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
