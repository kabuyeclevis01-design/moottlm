import type { Authority } from "@/lib/coach/types";
import type { MootProblem } from "@/lib/moot";

/** Conservative labels: an unknown court never becomes a binding precedent. */
export function authorityWeight(authority: Authority, problem?: MootProblem): "governing law" | "binding" | "persuasive" | "unclassified" {
  if (authority.verified === false) return "unclassified";
  if (authority.source !== "case") return "governing law";
  const court = authority.court?.toLowerCase() ?? "";
  if (!court && !/\bUG(?:SC|CA|CC|HC)\b/i.test(authority.ref)) return "unclassified";
  if (!court.includes("uganda") && !/\bug(?:sc|ca|cc|hc)\b/i.test(authority.ref)) return "persuasive";
  const forum = problem?.proceeding ?? "court-of-appeal";
  if (court.includes("supreme") || /\bUGSC\b/i.test(authority.ref)) return "binding";
  if (court.includes("appeal") || court.includes("constitutional") || /\bUGCA\b|\bUGCC\b/i.test(authority.ref)) {
    return forum === "supreme-court-appeal" || forum === "court-of-appeal" || forum === "constitutional-petition" ? "persuasive" : "binding";
  }
  if (court.includes("high court") || /\bUGHC\b/i.test(authority.ref)) {
    return forum.startsWith("magistrates-") ? "binding" : "persuasive";
  }
  return "unclassified";
}
