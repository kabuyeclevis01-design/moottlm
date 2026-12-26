import { opposingRole, proceedingFor, type MootProblem } from "@/lib/moot";

/** A short, citation-free turn keeps the other side in the hearing during LLM outages. */
export function opposingFallback(problem: MootProblem | null, opening: boolean): string {
  const role = opposingRole(problem);
  const issue = problem?.issues.find((value) => value.trim())?.trim().replace(/[.!?]+$/, "") ?? "the disputed issue";
  const introduction = opening ? `${proceedingFor(problem).address}. I appear for the ${role}. ` : "";
  const body = proceedingFor(problem).forum.includes("Tribunal") ? "tribunal" : "court";
  return `${introduction}I submit that my learned friend's position does not resolve ${issue.charAt(0).toLowerCase()}${issue.slice(1)}. I ask the ${body} to consider the competing position in the brief before deciding that point.`;
}
