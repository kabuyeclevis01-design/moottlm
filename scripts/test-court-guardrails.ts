import assert from "node:assert/strict";
import { authorityWeight } from "../lib/kb/precedent";
import { unsupportedAuthorityMentions } from "../lib/kb/advocacy";
import type { Authority } from "../lib/coach/types";

const caseAuthority: Authority = {
  id: "masembe", source: "case", title: "Milly Masembe v Sugar Corporation and Another",
  ref: "Milly Masembe v Sugar Corporation and Another, [2000] UGSC 44",
  court: "Supreme Court of Uganda", text: "Apportionment in a road collision.", verified: true,
};
const statute: Authority = {
  id: "evidence", source: "statute", title: "Evidence Act", ref: "Evidence Act, section 101",
  text: "Burden of proof.", verified: true,
};
const bundle = [caseAuthority, statute];
assert.deepEqual(unsupportedAuthorityMentions("Milly Masembe v Sugar Corporation and Another governs under section 101 of the Evidence Act.", bundle), []);
assert.ok(unsupportedAuthorityMentions("Imaginary Claimant v Ministry settles section 999 of the Fictional Act.", bundle).length >= 2);
assert.ok(unsupportedAuthorityMentions("Milly Masembe v Sugar Corporation and Another, [2000] UGSC 99 controls.", bundle).length > 0);
assert.equal(authorityWeight(caseAuthority, { title: "", facts: "", issues: [], side: "plaintiff", proceeding: "high-court-civil" }), "binding");
assert.equal(authorityWeight({ ...caseAuthority, court: "Supreme Court of Kenya", ref: "Kenyan judgment" }), "persuasive");
assert.equal(authorityWeight({ ...caseAuthority, verified: false }), "unclassified");
console.log("Court guardrails passed");
