import { proceedingFor } from "@/lib/moot";
import { NextRequest, NextResponse } from "next/server";
import type { ChatMessage } from "@/lib/llm/provider";
import { counselSystemPrompt, type CounselPhase, type MootProblem, type SessionDifficulty } from "@/lib/llm/judge";
import { formatContext } from "@/lib/rag/store";
import { advocacyBundle, CASE_SUBMISSION_RULE, sourceCaseAdvocacyRule, submitWithAuthorities, verifiedCaseMentioned } from "@/lib/kb/advocacy";
import { authorityLedger } from "@/lib/kb/authority-ledger";
import { authorityWeight } from "@/lib/kb/precedent";
import { ensureClosingPrayer } from "@/lib/llm/closing-prayer";
import type { Speaker } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CounselRequest = {
  sectorId: string;
  difficulty?: SessionDifficulty;
  problem?: MootProblem;
  /** Which side is being asked to speak; a watched moot alternates advocates. */
  side?: MootProblem["side"];
  transcript: { speaker: Speaker; text: string }[];
  /** Session id — counsel argues from the same bundle the bench sees. */
  scope?: string;
  /** "opening" for a side's first submission; "closing-prayers" for its last. */
  phase?: CounselPhase;
  /** The first advocate in a watched moot introduces the case background. */
  introduceMatter?: boolean;
  /** The voice this advocate is heard in; the invented name must match it. */
  voiceGender?: "male" | "female";
};

export async function POST(req: NextRequest) {
  let body: CounselRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  const side = body.side ?? (body.problem ? body.problem.side : "appellant");
  const problemSide = body.problem ? body.problem.side : "appellant";

  const ownTag = side === problemSide ? "counsel" : "opposing";
  const alreadySpoke = body.transcript.some((turn) => turn.speaker === ownTag);
  const phase = body.phase === "opening" && alreadySpoke ? undefined : body.phase;
  const introduceMatter = phase === "opening" && body.introduceMatter === true;

  const recent = body.transcript.slice(-8).reverse();
  const lastJudge = recent.find((t) => t.speaker === "judge");
  const opponentTag = side === problemSide ? "opposing" : "counsel";
  const lastOpponent = recent.find((t) => t.speaker === opponentTag);
  const lastOwnIndex = body.transcript.findLastIndex((turn) => turn.speaker === ownTag);
  const lastOpponentIndex = body.transcript.findLastIndex((turn) => turn.speaker === opponentTag);
  const ownTurns = body.transcript.filter((turn) => turn.speaker === ownTag).length;
  // Two turns in three answer an intervening opposing submission. The third
  // lets counsel develop an issue without making every reply sound formulaic.
  const replyToOpponent = phase !== "opening" && phase !== "closing-prayers" &&
    lastOpponent && lastOpponentIndex > lastOwnIndex && ownTurns % 3 !== 0;
  const query = [
    lastJudge?.text,
    lastOpponent?.text,
    body.problem?.issues.join(" "),
    body.problem?.facts,
  ]
    .filter(Boolean)
    .join("\n");

  const scope = body.scope ?? null;
  const authorities = await advocacyBundle(query, body.sectorId, scope, body.problem?.reference?.id);
  const opponentCase = lastOpponent ? verifiedCaseMentioned(lastOpponent.text, authorities) : undefined;
  const context = formatContext(authorities);
  const weightGuide = `\n\nAUTHORITY STATUS IN THIS FORUM:\n${authorities.map((entry) => `- ${entry.ref}: ${authorityWeight(entry, body.problem)}`).join("\n")}\nOnly call a case binding where marked binding.\n`;

  // The record is written from the perspective of the side about to speak:
  // whether a "counsel" entry is this advocate's own depends on which side the
  // moot problem assigned the student, not on the speaker tag itself.
  const record = body.transcript
    .slice(-16)
    .map((t) => {
      if (t.speaker === "judge") return `THE COURT: ${t.text}`;
      if (t.speaker === ownTag)
        return `YOU PREVIOUSLY SUBMITTED: ${t.text}`;
      return `YOUR OPPONENT: ${t.text}`;
    })
    .join("\n");

  const ledger = authorityLedger({
    transcript: body.transcript,
    side,
    problemSide,
    bundle: authorities,
  });

  // The phase instruction sits far back in the system prompt; restating it
  // in the final turn is what the model actually acts on.
  const ask =
    phase === "opening"
      ? introduceMatter
        ? `\n\n(You are the FIRST advocate to address the court. Begin "${proceedingFor(body.problem).address}" and introduce yourself and your party. Before citing law, give the court a short but complete chronological background from the brief: what began the dispute, what each side did or alleges, the decisive event and contested evidence, and how the matter reached this forum. Explain why the court must decide it now. Mark disputed facts as allegations. Then identify the live issue, the order you seek, and one verified case or governing section that frames your first argument. Aim for 160–190 spoken words, never more than 200. Do not add facts or a prior judgment absent from the brief.)`
        : `\n\n(This is your OPENING submission: begin "${proceedingFor(body.problem).address}", introduce yourself by name, state for whom you appear and name your assigned role — state the orders you seek, outline your issues, then open your first submission on your strongest authority: name the case or provision, state its ratio, and apply it to these facts. Hard limit: 115 words — count them, and stop at the limit rather than crowding in more points. Where a statute in the bundle governs that issue, give its rule alongside the case and apply both to the disputed fact.)`
      : phase === "closing-prayers"
        ? `\n\n(This is your CLOSING submission for the ${side}: answer the decisive opposing point briefly, then end with an explicit first-person prayer asking the ${proceedingFor(body.problem).forum} for the order that serves your client. If you are the respondent to an appeal, ask the court to dismiss the appeal and affirm the decision below when that follows from your argument; for another proceeding, ask to dismiss the claim, petition, application or complaint as appropriate. Do not merely ask the court to test the evidence. Tie the prayer to the verified authority you relied on. Two or three sentences; no new point.)`
        : "\n\n(It is your turn to speak. Make your submission in two to four sentences, about eighty-five words at most — answer, authority, application, stated once. Ground it in an authority you have not already made the centre of a submission.)";
  const exchangeCue = replyToOpponent
    ? `\n\nOPPOSING COUNSEL'S LIVE POINT: ${lastOpponent.text.slice(0, 900)}\nAddress the bench. Begin by identifying one concrete claim opposing counsel just made, then answer it: accept its limited force, dispute its premise, or distinguish its authority on a material fact.${opponentCase ? ` The case to answer is ${opponentCase.ref}. If its full citation is already in the hearing record, address it by party names only; otherwise give its full name and citation. Use only the holding described in the verified bundle.` : " If you answer a case counsel cited, use its party names alone once it has been fully cited; never say only its report or case number."} Connect that answer to your own verified case or provision and the order you seek. Do not use a generic phrase such as "my learned friend is wrong" without naming the point.`
    : "";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        counselSystemPrompt(
          body.sectorId,
          body.problem,
          body.difficulty,
          side,
          phase,
          body.voiceGender,
          introduceMatter
        ) +
        context +
        weightGuide +
        sourceCaseAdvocacyRule(body.problem?.reference?.kind === "inspired" ? body.problem.reference.id : undefined) +
        ledger +
        (phase === "closing-prayers" ? "" : `\n\n${CASE_SUBMISSION_RULE}`),
    },
    {
      role: "user",
      content: `${record}${ask}${exchangeCue}`,
    },
  ];

  try {
    const start = Date.now();
    // Buffered rather than streamed: this submission is spoken through TTS and
    // read on the record, and both wait for the whole text anyway.
    const result = await submitWithAuthorities(messages, authorities, scope, {
      temperature: 0.65,
      maxTokens: 400,
      timeoutMs: 20_000,
      signal: req.signal,
    }, phase, body.transcript.at(-1)?.speaker === "judge", body.transcript.map((turn) => turn.text));
    return NextResponse.json({
      ...result,
      submission: phase === "closing-prayers" ? ensureClosingPrayer(result.submission, body.problem, side) : result.submission,
      side,
      latencyMs: Date.now() - start,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Counsel unavailable" },
      { status: 502 }
    );
  }
}
