import { opposingRole, type MootProblem, type PartyRole } from "@/lib/moot";
import type { Speaker } from "@/lib/store";
import type { CourtPhase } from "@/lib/llm/judge";

const FIRST_HANDOVER_AFTER = 2;
const NEXT_HANDOVER_AFTER = 3;

type Turn = { speaker: Speaker };
type Target = { side: PartyRole; opening?: boolean };

/** Decide the floor in code so a model's wording cannot strand opposing counsel. */
export function judgeHandoverPlan(args: {
  transcript: Turn[];
  problem?: MootProblem;
  phase?: CourtPhase;
  holdOpposing?: boolean;
  turnTo?: Target;
}): { target?: Target; handover: boolean } {
  if (args.phase || args.holdOpposing) return { handover: false };
  if (args.turnTo) return { target: args.turnTo, handover: false };

  const { transcript } = args;
  const opposingIndex = transcript.findLastIndex((turn) => turn.speaker === "opposing");
  const counselSinceOpposing = transcript.slice(opposingIndex + 1).filter((turn) => turn.speaker === "counsel").length;
  const enough = opposingIndex < 0
    ? counselSinceOpposing >= FIRST_HANDOVER_AFTER
    : counselSinceOpposing >= NEXT_HANDOVER_AFTER;
  if (!enough || transcript.at(-1)?.speaker !== "counsel") return { handover: false };
  return { target: { side: opposingRole(args.problem), opening: opposingIndex < 0 }, handover: true };
}

/** Keep a handover audible and explicit if the model forgets the invitation. */
export function ensureJudgeInvitation(reply: string, target: Target | undefined): string {
  if (!target) return reply;
  const role = target.side;
  if (new RegExp(`\\bcounsel for (?:the )?${role}\\b`, "i").test(reply)) return reply;
  return target.opening
    ? `Counsel for the ${role}, please make your opening submission.`
    : `Counsel for the ${role}, please answer the point just made.`;
}
