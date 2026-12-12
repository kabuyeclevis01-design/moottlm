// Can we find the right case from what the microphone actually heard?
//
// Every "heard" string below is the kind of thing Chrome's recogniser produces
// for a Ugandan law student speaking at pace. This is the test that decides
// whether the confirm bar is helpful or infuriating.
//
// Run: npx tsx scripts/test-case-matching.ts

import { detectCaseMentions } from "../lib/kb/case-mentions";
import { searchCases, AUTO_ACCEPT, SUGGEST } from "../lib/kb/case-index";
import { authoritiesNamedIn, loadCitedCases } from "../lib/kb/cited";
import { rankTortAuthorities } from "../lib/kb/curated";
import { phoneticKey } from "../lib/kb/phonetic";

// --- phonetic keys ----------------------------------------------------------
const PHONETIC: [string, string, boolean][] = [
  ["Fischer", "Fisher", true],
  ["Salomon", "Solomon", true],
  ["Matovu", "Matoovu", true],
  ["Obbo", "Obo", true],
  ["Woolmington", "Wolmington", true],
  ["Kigula", "Kigulah", true],
  ["Abuki", "Abuchi", false], // genuinely different sounds — must NOT collide
  ["Hadley", "Bradley", false],
];

// --- end-to-end: heard → expected case --------------------------------------
const HEARD: { said: string; expect: string | null }[] = [
  { said: "in fisher versus bell the court held", expect: null }, // not in corpus
  { said: "my lord I rely on hadley v baxendale", expect: "Hadley v Baxendale" },
  { said: "as this court held in hadley versus baxendale", expect: "Hadley v Baxendale" },
  { said: "the principle in solomon v a solomon and company", expect: "Salomon v A Salomon & Co Ltd" },
  { said: "following woolmington versus director of public prosecutions", expect: "Woolmington v Director of Public Prosecutions" },
  { said: "carlill versus carbolic smoke ball company", expect: "Carlill v Carbolic Smoke Ball Co" },
  { said: "foss versus harbottle applies here", expect: "Foss v Harbottle" },
  { said: "in the matovu case the high court said", expect: "Uganda v Commissioner of Prisons, ex parte Matovu" },
  { said: "onyango obbo and mwenda v attorney general", expect: "Charles Onyango-Obbo & Andrew Mwenda v Attorney General" },
  { said: "susan kigula and others versus attorney general", expect: "Susan Kigula & 416 Others v Attorney General" },
  // Must NOT fire — ordinary speech containing "versus"
  { said: "this is really the state versus the individual in principle", expect: null },
  { said: "my lord I submit that the provision is unconstitutional", expect: null },
];

let failed = 0;

console.log("Phonetic keys");
for (const [a, b, shouldMatch] of PHONETIC) {
  const ka = phoneticKey(a);
  const kb = phoneticKey(b);
  const same = ka === kb;
  const ok = same === shouldMatch;
  if (!ok) failed++;
  console.log(
    `  ${ok ? "ok  " : "FAIL"} ${a.padEnd(13)} ${ka.padEnd(8)} ${
      same ? "==" : "!="
    } ${kb.padEnd(8)} ${b}${ok ? "" : `   (expected ${shouldMatch ? "match" : "no match"})`}`
  );
}

console.log("\nHeard → matched");
for (const { said, expect } of HEARD) {
  const mentions = detectCaseMentions(said);
  let top: { caseName: string; score: number } | null = null;
  for (const m of mentions) {
    const [c] = searchCases({ name: m.name, year: m.year, reporter: m.reporter }, 1);
    if (c && (!top || c.score > top.score)) top = c;
  }

  const ok = expect === null ? top === null || top.score < SUGGEST : top?.caseName === expect;
  if (!ok) failed++;
  const verdict = top
    ? `${top.caseName.slice(0, 44)} ${top.score.toFixed(2)}${
        top.score >= AUTO_ACCEPT ? " AUTO" : " confirm"
      }`
    : "(no match)";
  console.log(`  ${ok ? "ok  " : "FAIL"} ${said.slice(0, 50).padEnd(52)} → ${verdict}`);
  if (!ok && expect) console.log(`         expected: ${expect}`);
}

// --- authorities named in argument ------------------------------------------
// These are the cases the panel must show after a turn, whether or not
// retrieval happened to rank them.
const NAMED: {
  said: string;
  expect: string | null;
  verified?: boolean;
}[] = [
  {
    said: "My Lord, in Hadley v Baxendale the court held that the loss must be foreseeable.",
    expect: "Hadley v Baxendale",
    verified: true,
  },
  {
    said: "We rely on Kampala District Land Board vs National Housing, My Lord.",
    expect: "Kampala District Land Board v National Housing",
    verified: false,
  },
  {
    said: "That is really the leading case on the point, My Lord.",
    expect: null,
  },
  {
    said: "The tension here is form versus substance, My Lord.",
    expect: null,
  },
];

console.log("\nNamed → authority entry");
for (const { said, expect, verified } of NAMED) {
  const found = authoritiesNamedIn(said);
  const top = found[0];
  const ok = expect === null ? found.length === 0 : top?.title === expect && top.verified === verified;
  if (!ok) failed++;
  console.log(
    `  ${ok ? "ok  " : "FAIL"} ${said.slice(0, 54).padEnd(56)} → ${
      top ? `${top.title.slice(0, 36)}${top.verified ? "" : " (unconfirmed)"}` : "(none)"
    }`
  );
}

const existing = authoritiesNamedIn("My Lord, in Hadley v Baxendale the court held.");
const deduped = authoritiesNamedIn(
  "Hadley v Baxendale is directly in point.",
  existing
);
const dedupeOk = existing.length === 1 && deduped.length === 0;
if (!dedupeOk) failed++;
console.log(
  `  ${dedupeOk ? "ok  " : "FAIL"} a case already in the bundle is not added twice`
);

const [kabiito] = rankTortAuthorities("blood transfusion and haemorrhage after surgery", {
  sectorId: "tort", sources: ["case"],
});
const [matchedTortCase] = searchCases({ name: "Kabiito v Attorney General", year: 2019 }, 1);
const [confirmedTortCase] = loadCitedCases(matchedTortCase ? [matchedTortCase.documentId] : []);
const tortLookupOk = kabiito?.id === "tort-kabiito" && confirmedTortCase?.verified &&
  confirmedTortCase.citation === "[2019] UGHCCD 197" && Boolean(confirmedTortCase.url);
if (!tortLookupOk) failed++;
console.log(`  ${tortLookupOk ? "ok  " : "FAIL"} a tort judgment ranks, resolves and has a source link`);

console.log(
  failed === 0
    ? `\nall ${PHONETIC.length + HEARD.length + NAMED.length + 2} case checks pass`
    : `\n${failed} FAILED`
);
process.exit(failed ? 1 : 0);
