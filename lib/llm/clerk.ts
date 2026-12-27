import { hearingBody, type MootProblem } from "@/lib/moot";

export function clerkOpening(problem: MootProblem): string {
  const title = problem.title.trim().replace(/[.!?]+$/, "");
  const firstFact = problem.facts.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/)[0];
  const factWords = firstFact?.split(/\s+/).length ?? 0;
  const summary = factWords >= 6 && factWords <= 32
    ? firstFact.replace(/[.!?]+$/, "")
    : `The key issue is: ${problem.issues[0]?.trim().replace(/[.!?]+$/, "") || "the dispute set out in the brief"}`;
  const body = hearingBody(problem);
  return `All rise. The ${body} is in session. Before the ${body} is ${title}. ${summary}.`;
}

export const CLERK_VERDICT_ANNOUNCEMENT = "The court has heard the closing submissions. The judge will now deliver the final verdict.";
export const CLERK_RISE = "All rise.";
