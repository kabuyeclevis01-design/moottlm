import assert from "node:assert/strict";
import { benchAuthorityCue } from "../lib/kb/bench-cue";
import { judgeSystemPrompt } from "../lib/llm/judge";
import type { Authority } from "../lib/coach/types";

const authorities: Authority[] = [
  { id: "a", source: "case", title: "Alpha v Beta", ref: "Alpha v Beta, [2024] UGHC 1", text: "A claimant must prove causation.", verified: true },
  { id: "b", source: "case", title: "Gamma v Delta", ref: "Gamma v Delta, [2023] UGCA 2", text: "The appellate court tests the error shown on the record.", verified: true },
  { id: "c", source: "case", title: "Invented v Party", ref: "Invented v Party, [2025] UGHC 3", text: "This has not been verified.", verified: false },
];

assert.match(benchAuthorityCue(authorities, "Counsel relies on Gamma v Delta.", []), /Gamma v Delta, \[2023\] UGCA 2/);
assert.match(benchAuthorityCue(authorities, "Counsel denies causation.", ["Alpha v Beta, [2024] UGHC 1 applies."]), /Gamma v Delta, \[2023\] UGCA 2/);
assert.doesNotMatch(benchAuthorityCue(authorities, "Invented v Party governs.", []), /Invented v Party/);
assert.equal(benchAuthorityCue([], "Counsel submits.", []), "");
const prompt = judgeSystemPrompt("tort");
assert.match(prompt, /state a short, accurate legal premise from a supplied judgment or provision/i);
assert.match(prompt, /full party names and citation/i);
console.log("Bench authority checks passed.");
