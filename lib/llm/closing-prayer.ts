import { hearingBody, type MootProblem, type PartyRole } from "@/lib/moot";

/** A closing must ask for an outcome, not merely invite further scrutiny. */
export function hasClosingPrayer(text: string): boolean {
  const action = "(?:dismiss(?:es|ed|al)?|allow(?:s|ed)?|affirm(?:s|ed|ation)?|uphold|upheld|set aside|quash(?:es|ed)?|remit(?:s|ted)?|grant(?:s|ed)?|refus(?:e|es|ed|al)|declin(?:e|es|ed)|enter(?:s|ed)? judgment|acquit(?:s|ted|tal)?|convict(?:s|ed|ion)?|award(?:s|ed)?|declar(?:e|es|ed|ation))";
  const explicitRequest = /\b(?:I|we)\s+(?:therefore\s+)?(?:ask|pray|invite|urge|request)\b|\bmy\s+prayer\s+is\b/gi;
  for (const match of text.matchAll(explicitRequest)) {
    const request = text.slice(match.index, match.index + 180).split(/[.!?]/)[0];
    if (/\b(?:test|consider|examine|review)\b/i.test(request)) continue;
    if (new RegExp(`\\b${action}\\b`, "i").test(request)) return true;
  }
  return false;
}

function requestedOrder(problem: MootProblem | undefined, side: PartyRole): string {
  const proceeding = problem?.proceeding;
  if (side === "accused") return "acquit the accused on the charge";
  if (side === "prosecution") return "convict the accused on the charge";
  if (side === "appellant") return "allow the appeal and set aside the decision under appeal";
  if (side === "defendant") return "dismiss the claim and refuse the relief sought";
  if (side === "plaintiff") return "enter judgment for the plaintiff and grant the pleaded relief";
  if (side === "petitioner") return "allow the petition and grant the relief sought";
  if (side === "complainant") return "uphold the complaint and grant relief within the Tribunal's powers";
  if (side === "applicant") return proceeding === "high-court-judicial-review"
    ? "grant the application and quash the challenged decision"
    : "grant the application and the order sought";
  if (proceeding === "high-court-application") return "dismiss the application and refuse the interim order sought";
  if (proceeding === "high-court-judicial-review") return "dismiss the application and leave the challenged decision undisturbed";
  if (proceeding === "constitutional-petition" || proceeding === "company-petition")
    return "dismiss the petition and decline the relief sought";
  if (proceeding === "equal-opportunities-tribunal" || proceeding === "human-rights-tribunal")
    return "dismiss the complaint and decline the relief sought";
  return "dismiss the appeal and affirm the decision under appeal";
}

export function ensureClosingPrayer(text: string, problem: MootProblem | undefined, side: PartyRole): string {
  const submission = text.trim();
  if (hasClosingPrayer(submission)) return submission;
  const body = hearingBody(problem);
  const prayer = `I therefore ask the ${body} to ${requestedOrder(problem, side)}.`;
  return submission ? `${submission.replace(/[\s,;:]+$/, "")}${/[.!?]$/.test(submission) ? "" : "."} ${prayer}` : prayer;
}
