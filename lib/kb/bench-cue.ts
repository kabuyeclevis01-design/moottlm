import type { Authority } from "@/lib/coach/types";
import { nameKey } from "./cited";

/** Give the bench a concrete, verified point to test in its next intervention. */
export function benchAuthorityCue(
  authorities: Authority[],
  lastSubmission: string,
  previousBenchTurns: string[]
): string {
  const usable = authorities.filter((entry) => entry.verified !== false && entry.text.trim() &&
    (entry.source === "case" || entry.source === "statute"));
  if (!usable.length) return "";

  const submission = nameKey(lastSubmission);
  const mentioned = usable.find((entry) => entry.source === "case" &&
    (submission.includes(nameKey(entry.title)) || submission.includes(nameKey(entry.ref))));
  const prior = previousBenchTurns.map(nameKey);
  const candidate = mentioned ?? [...usable].sort((a, b) => {
    const uses = (entry: Authority) => prior.filter((turn) => turn.includes(nameKey(entry.title)) || turn.includes(nameKey(entry.ref))).length;
    return uses(a) - uses(b);
  })[0];

  return `BENCH POINT FOR THIS INTERVENTION (private guidance): ${candidate.ref}. Verified summary: ${candidate.text.slice(0, 420)}. ` +
    "Test counsel's last legal claim against the part of this summary that actually applies to the pleaded facts. " +
    "State that limited legal premise accurately, then ask one question about the decisive evidence, distinction, burden or available order. " +
    "If the authority does not fit that claim, choose another supplied authority or ask about the principle without a citation. Do not invent a holding.";
}
