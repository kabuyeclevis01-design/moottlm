import { opposingRole, proceedingFor } from "@/lib/moot";
import { NextRequest, NextResponse } from "next/server";
import type { ChatMessage } from "@/lib/llm/provider";
import { opposingSystemPrompt, type MootProblem, type SessionDifficulty } from "@/lib/llm/judge";
import { formatContext } from "@/lib/rag/store";
import { advocacyBundle, CASE_SUBMISSION_RULE, sourceCaseAdvocacyRule, submitWithAuthorities, verifiedCaseMentioned } from "@/lib/kb/advocacy";
import { authorityLedger } from "@/lib/kb/authority-ledger";
import { authorityWeight } from "@/lib/kb/precedent";
import { ensureClosingPrayer } from "@/lib/llm/closing-prayer";
import { opposingOpening } from "@/lib/llm/opposing-opening";
import type { Speaker } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type OpposingRequest = {
  sectorId: string;
  difficulty?: SessionDifficulty;
  problem?: MootProblem;
  transcript: { speaker: Speaker; text: string }[];
  /** Session id — opposing counsel argues from the same bundle counsel has. */
  scope?: string;
  phase?: "closing-prayers";
};

export async function POST(req: NextRequest) {
  let body: OpposingRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  const problemSide = body.problem ? body.problem.side : "appellant";
  const side = opposingRole(body.problem);

  // Ground opposing counsel in the law that answers what the student actually
  // argued — retrieval anchored on the student's last submission, not on the
  // problem alone, so the rebuttal meets the point rather than the topic.
  const lastCounsel = [...body.transcript].reverse().find((t) => t.speaker === "counsel");
  const query = [
    lastCounsel?.text,
    body.problem?.issues.join(" "),
    body.problem?.facts,
  ]
    .filter(Boolean)
    .join("\n");

  const scope = body.scope ?? null;
  const opening = !body.transcript.some((turn) => turn.speaker === "opposing");
  const closing = body.phase === "closing-prayers";
  const authorities = await advocacyBundle(query, body.sectorId, scope, body.problem?.reference?.id);
  const opponentCase = lastCounsel ? verifiedCaseMentioned(lastCounsel.text, authorities) : undefined;
  const context = formatContext(authorities);
  const weightGuide = `\n\nSTATUS OF SUPPLIED AUTHORITIES IN THIS FORUM:\n${authorities.map((entry) => `- ${entry.ref}: ${authorityWeight(entry, body.problem)}`).join("\n")}\nOnly call an authority binding where marked binding. A governing provision is legislation, not precedent. Unclassified means the court level needs verification.\n`;

  // Opposing counsel reads the record as an observer: every prior turn is
  // context, including their own earlier submissions.
  const record = body.transcript
    .slice(-16)
    .map((t) => {
      if (t.speaker === "judge") return `THE COURT: ${t.text}`;
      if (t.speaker === "opposing") return `YOU PREVIOUSLY SUBMITTED: ${t.text}`;
      return `YOUR OPPONENT: ${t.text}`;
    })
    .join("\n");
  const exchangeCue = lastCounsel && !closing
    ? `\n\nCOUNSEL'S LIVE POINT: ${lastCounsel.text.slice(0, 900)}\nIdentify one concrete proposition counsel has just advanced and answer it through the bench.${opponentCase ? ` Counsel relies on ${opponentCase.ref}. If the hearing has already fully cited it, address it by party names only; otherwise give its full name and citation. Use only its verified holding.` : " If you address counsel's case, use party names alone after its full citation is on the record."} Say what you accept or contest, then apply a verified case or provision to the disputed fact. Do not offer a standalone speech or a generic statement of disagreement.`
    : "";

  const ledger = authorityLedger({
    transcript: body.transcript,
    side,
    problemSide,
    bundle: authorities,
  });

  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        opposingSystemPrompt(body.sectorId, body.problem, body.difficulty) +
        context +
        weightGuide +
        sourceCaseAdvocacyRule(body.problem?.reference?.kind === "inspired" ? body.problem.reference.id : undefined) +
        ledger +
        `\n\n${CASE_SUBMISSION_RULE}`,
    },
    {
      role: "user",
      content: `${record}\n\nBENCH: ${closing
        ? `Make your final submission for the ${side}. Answer the strongest point made by the other side, then expressly pray for the order you seek in this ${proceedingFor(body.problem).stage.toLowerCase()}. Do not raise a new issue.`
        : `Let me hear from counsel for the ${side}.${opening ? " A formal introduction and concise case background will be placed before your words. Begin with your legal submission and the order you seek; do not repeat the introduction or facts." : ""}${exchangeCue}`}`,
    },
  ];

  try {
    const start = Date.now();
    // This submission is spoken through TTS alongside the student's own turns,
    // so it should read like a full advocate's intervention, not a one-liner.
    const result = await submitWithAuthorities(messages, authorities, scope, {
      temperature: 0.65,
      maxTokens: 400,
      timeoutMs: 20_000,
      signal: req.signal,
    }, closing ? "closing-prayers" : opening ? "opening" : undefined, body.transcript.at(-1)?.speaker === "judge", body.transcript.map((turn) => turn.text));
    return NextResponse.json({
      ...result,
      submission: closing
        ? ensureClosingPrayer(result.submission, body.problem, side)
        : opening && body.problem ? opposingOpening(body.problem, side, result.submission) : result.submission,
      side,
      latencyMs: Date.now() - start,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Opposing counsel unavailable" },
      { status: 502 }
    );
  }
}
