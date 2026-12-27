import { hearingBody, type MootProblem } from "@/lib/moot";

export const STUDENT_SITTING_MS = 15 * 60_000;
export const STUDENT_CLOSING_AT_MS = 12 * 60_000;
export const STUDENT_CLOSING_WAIT_MS = 45_000;
export const STUDENT_VERDICT_GUARD_MS = 14 * 60_000;

/** A limited-record order for the deadline if the bench cannot finish in time. */
export function deadlineVerdict(problem: MootProblem): string {
  const body = hearingBody(problem);
  const proceeding = problem.proceeding;
  const order = proceeding?.includes("appeal") || proceeding === "supreme-court-appeal" || proceeding === "court-of-appeal"
    ? "No sufficient basis has been established on the available record to disturb the decision under appeal. The appeal is dismissed."
    : proceeding === "magistrates-criminal" || proceeding === "high-court-criminal"
      ? "The material before the court does not establish the charge beyond reasonable doubt. The accused is acquitted."
      : proceeding === "high-court-application" || proceeding === "high-court-judicial-review"
        ? "The applicant has not established a basis for the order sought on this record. The application is dismissed."
        : proceeding === "constitutional-petition" || proceeding === "company-petition"
          ? "The petitioner has not established a basis for the relief sought on this record. The petition is dismissed."
          : proceeding === "equal-opportunities-tribunal" || proceeding === "human-rights-tribunal"
            ? "The complainant has not established a basis for relief on this record. The complaint is dismissed."
            : "The claimant has not established the claim on the available record. The claim is dismissed.";
  const issue = problem.issues[0]?.trim().replace(/[.!?]+$/, "") || "the issue stated in the brief";
  return `The ${body} has considered the available record. The central issue is ${issue}. ${order} This ruling is confined to the submissions and material available in this moot; disputed facts not proved here are not treated as established. And with that, this session is adjourned.`;
}

