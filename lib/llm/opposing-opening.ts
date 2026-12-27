import { hearingBody, proceedingFor, type MootProblem, type PartyRole } from "@/lib/moot";

/** Give the AI opponent a reliable formal opening before its legal argument. */
export function opposingOpening(problem: MootProblem, side: PartyRole, argument: string): string {
  const address = proceedingFor(problem).address;
  const forum = hearingBody(problem);
  const facts = problem.facts.trim().replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).filter(Boolean);
  const background = facts.length > 2
    ? [facts[0], facts[facts.length - 1]].join(" ")
    : facts.join(" ");
  const issue = problem.issues[0]?.trim().replace(/[.!?]+$/, "") || "the issue in the brief";
  const intro = `${address}. I am Counsel Grace Nankya, appearing for the ${side}. The matter before the ${forum} is ${problem.title.trim().replace(/[.!?]+$/, "")}. ${background} The central question is ${issue}.`;
  const cleanArgument = argument.trim()
    .replace(/^(?:may it please (?:this|the) honou?rable court|may it please the tribunal|may it please your worship)[\s.,:;!—–-]*/i, "")
    .replace(/^(?:I am [^.]+? appearing for the [^.]+?\.|I appear for the [^.]+?\.)\s*/i, "")
    .trim();
  return `${intro} ${cleanArgument}`.trim();
}
