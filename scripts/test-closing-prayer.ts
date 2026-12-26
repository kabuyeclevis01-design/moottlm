import assert from "node:assert/strict";
import { ensureClosingPrayer, hasClosingPrayer } from "../lib/llm/closing-prayer";
import type { MootProblem } from "../lib/moot";

const appeal: MootProblem = {
  title: "Kato v Nambi", facts: "The appellant contests the judgment.", issues: ["Whether the record supports the judgment"],
  side: "appellant", proceeding: "court-of-appeal",
};
const original: MootProblem = { ...appeal, side: "plaintiff", proceeding: "high-court-civil" };
const tribunal: MootProblem = { ...appeal, side: "complainant", proceeding: "human-rights-tribunal" };

assert.equal(hasClosingPrayer("I ask the court to test the evidence again."), false);
assert.equal(hasClosingPrayer("I ask the court to test whether this appeal should be dismissed."), false);
assert.equal(ensureClosingPrayer("The evidence remains contested.", appeal, "respondent"),
  "The evidence remains contested. I therefore ask the court to dismiss the appeal and affirm the decision under appeal.");
assert.equal(ensureClosingPrayer("I ask this court to dismiss the appeal and affirm the decision below.", appeal, "respondent"),
  "I ask this court to dismiss the appeal and affirm the decision below.");
assert.equal(ensureClosingPrayer("I therefore pray that this Honourable Court dismisses the appeal and affirms the trial decision.", appeal, "respondent"),
  "I therefore pray that this Honourable Court dismisses the appeal and affirms the trial decision.");
assert.match(ensureClosingPrayer("The claim has not been proved", original, "defendant"), /dismiss the claim and refuse the relief sought/);
assert.match(ensureClosingPrayer("The complainant has not proved discrimination.", tribunal, "respondent"), /ask the tribunal to dismiss the complaint/);
assert.match(ensureClosingPrayer("The charge is not proved.", { ...appeal, proceeding: "magistrates-criminal", side: "accused" }, "accused"), /acquit the accused on the charge/);
console.log("Closing prayer checks passed.");
