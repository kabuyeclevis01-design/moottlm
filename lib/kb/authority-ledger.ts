// What each side has already put to the court, turned into an instruction to
// move the argument forward rather than orbit one case.
//
// Both advocates are grounded in the same retrieved bundle, so without a
// ledger the model happily makes its strongest case the centre of every
// submission. This reads the record instead: cases this side has used, cases
// the opponent has used, and bundle authorities neither side has touched.

import { detectCaseMentions } from "./case-mentions";
import { nameKey } from "./cited";
import type { Authority } from "@/lib/coach/types";
import type { MootProblem } from "@/lib/llm/judge";

type RecordedTurn = { speaker: string; text: string };

type Used = { label: string; count: number };

function collect(turns: RecordedTurn[]): Map<string, Used> {
  const out = new Map<string, Used>();
  for (const turn of turns) {
    const inThisTurn = new Set<string>();
    for (const mention of detectCaseMentions(turn.text)) {
      const key = nameKey(mention.name);
      if (!key || inThisTurn.has(key)) continue;
      inThisTurn.add(key);
      const row = out.get(key);
      if (row) row.count++;
      else out.set(key, { label: mention.name, count: 1 });
    }
  }
  return out;
}

/** One normalized key contains the other: "X v Y" and "X v Y Corporation". */
const overlaps = (a: string, b: string) => a === b || a.includes(b) || b.includes(a);

function alreadyUsed(key: string, used: Map<string, Used>): boolean {
  if (used.has(key)) return true;
  for (const other of used.keys()) if (overlaps(other, key)) return true;
  return false;
}

function list(used: Map<string, Used>): string {
  return [...used.values()]
    .map((u) => (u.count > 1 ? `${u.label} (${u.count} submissions)` : u.label))
    .join("; ");
}

/**
 * The ledger for the side about to speak. `side` is the party being asked to
 * submit; the record tags the student's party as "counsel" and the other as
 * "opposing", so which tag is "ours" depends on the problem's assigned side.
 */
export function authorityLedger(input: {
  transcript: RecordedTurn[];
  side: MootProblem["side"];
  problemSide: MootProblem["side"];
  bundle: Authority[];
}): string {
  const ownTag = input.side === input.problemSide ? "counsel" : "opposing";
  const advocateTurns = input.transcript.filter((t) => t.speaker !== "judge");
  const ours = collect(advocateTurns.filter((t) => t.speaker === ownTag));
  const theirs = collect(advocateTurns.filter((t) => t.speaker !== ownTag));

  const unused = new Map<string, string>();
  for (const authority of input.bundle) {
    if (authority.source !== "case" || authority.verified === false) continue;
    const label = authority.title || authority.ref;
    const key = nameKey(label);
    if (!key || unused.has(key)) continue;
    if (alreadyUsed(key, ours) || alreadyUsed(key, theirs)) continue;
    unused.set(key, label);
  }

  const sections: string[] = [];
  sections.push(
    ours.size
      ? `- Cases YOU have already relied on: ${list(ours)}.`
      : "- You have not yet put a case before the court."
  );
  sections.push(
    theirs.size
      ? `- Cases YOUR OPPONENT has relied on: ${list(theirs)}.`
      : "- Your opponent has not yet named a case."
  );
  if (unused.size) {
    sections.push(
      `- Cases in the bundle that neither side has used: ${[...unused.values()].join("; ")}.`
    );
  }

  return `

AUTHORITY LEDGER — what each side has already put to the court (the bench notices a case recycled from submission to submission):
${sections.join("\n")}
Rules for this submission:
- Advance the argument on a case or provision YOU have not already made the centre of a submission. If the untouched list above contains an authority that genuinely answers the present point, take this submission's authority from it; otherwise choose the bundle authority that best answers the point without making it the centre of a second submission.
- Never make the same case the centre of two submissions. Return to an earlier case only in a single clause applying it to a genuinely new point — never as the foundation of the submission again.
- Distinguish your opponent's case on a material fact or answer it with a genuinely relevant contrasting authority. If the same binding judgment helps both sides, explain why your application is different.
- When the bench asks about a case your opponent used, identify it by its party names and answer its actual point. Repeat its citation only if the full citation has not yet been spoken in this hearing. You may then rely on a different case for your own rule; answering the opponent's case does not count as recycling your own central authority.
- Connect the new authority to what is already in play — say how it answers or qualifies the opponent's case — rather than starting an unrelated argument.
- Never invent a case or section, and never cite an off-topic authority merely to vary the citation. If no distinct real authority genuinely fits, argue from a provision or principle already in the bundle instead of repeating the same case.`;
}
