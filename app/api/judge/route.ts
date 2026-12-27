import { hearingBody, opposingRole, proceedingFor, type PartyRole } from "@/lib/moot";
import { advocacyBundle, completeCaseReferences, removeUnsupportedAuthoritySentences } from "@/lib/kb/advocacy";
import { mootReferenceCase } from "@/lib/kb/curated";
import { sourceQuestions } from "@/lib/kb/source-questions";
import { benchAuthorityCue } from "@/lib/kb/bench-cue";
import { NextRequest, NextResponse } from "next/server";
import { chat, type ChatMessage } from "@/lib/llm/provider";
import { chatStream } from "@/lib/llm/stream";
import { formatContext } from "@/lib/rag/store";
import type { Authority } from "@/lib/coach/types";
import type { Speaker } from "@/lib/store";
import { loadCitedCases, formatCitedCases, authoritiesNamedIn } from "@/lib/kb/cited";
import { HEAR_OPPOSING, judgeSystemPrompt, type CourtPhase, type MootProblem, type SessionDifficulty, type JudicialTemperament } from "@/lib/llm/judge";
import { ensureJudgeInvitation, judgeHandoverPlan } from "@/lib/llm/handover";
import { authorityWeight } from "@/lib/kb/precedent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The final ruling is required to open on a fixed formula. The prompt asks
 * for it, but models paraphrase under pressure, so repair the buffered reply
 * here — the record and the spoken ruling then always match.
 */
function withRulingOpening(reply: string, bodyName: "court" | "tribunal", bothSidesHeard = true): string {
  const recordPhrase = bothSidesHeard ? "heard both sides" : "considered the available record";
  const opening = `Very well. The ${bodyName} has ${recordPhrase}. Now, the determinative issue is`;
  const text = reply.replace(/\*\*/g, "").trim();
  if (!text) return text;
  if (
    /^very well[.,]?\s+the (?:court|tribunal) has (?:heard both sides|considered the available record)[.,]?\s+now[.,]?\s+the determinative issue\b/i.test(
      text
    )
  ) {
    return text.replace(/the (?:court|tribunal) has (?:heard both sides|considered the available record)/i, `The ${bodyName} has ${recordPhrase}`);
  }
  // Drop whichever fragments of the formula the model did produce, then put
  // the formula back in one piece so no phrase is repeated.
  const rest = text
    .replace(/^very well[.,]?\s*/i, "")
    .replace(/^the (?:court|tribunal) has (?:heard both sides|considered the available record)[.,]?\s*/i, "")
    .replace(/^now[.,]?\s*/i, "");
  if (/^the determinative (?:issue|question)\b/i.test(rest)) {
    return `Very well. The ${bodyName} has ${recordPhrase}. Now, ${rest
      .charAt(0)
      .toLowerCase()}${rest.slice(1)}`;
  }
  return `${opening} this: ${rest}`;
}

function withRulingEnding(reply: string): string {
  const text = reply.trim().replace(/(?:\s*(?:(?:the )?(?:court|tribunal) rises|(?:and with that,?\s*)?this session is adjourned)\.?\s*)+$/i, "").trim();
  if (!text) return text;
  return `${text.replace(/[.!?]+$/, ".")} And with that, this session is adjourned.`;
}

type JudgeRequest = {
  sectorId: string;
  difficulty?: SessionDifficulty;
  temperament?: JudicialTemperament;
  problem?: MootProblem;
  transcript: { speaker: Speaker; text: string }[];
  /** Session id — scopes retrieval to include this student's own uploads. */
  scope?: string;
  /** Authorities counsel has confirmed they rely on. */
  citedCases?: { documentId: string; verified: boolean }[];
  /** Watched moot: which side's counsel the bench turns to after this intervention. */
  turnTo?: { side: PartyRole; opening?: boolean };
  /** Watched moot: the side on its feet continues — the bench does not hand over. */
  holdOpposing?: boolean;
  /** Set during the final stretch of a watched moot (closing submissions). */
  phase?: CourtPhase;
};

export async function POST(req: NextRequest) {
  let body: JudgeRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  // Ground the bench in authorities relevant to the dispute itself, not just
  // counsel's phrasing — anchoring on the problem facts keeps retrieval from
  // chasing whatever provision counsel's last sentence happened to echo.
  const lastCounsel = [...body.transcript].reverse().find((t) => t.speaker === "counsel");
  const query = [
    body.problem?.facts,
    body.problem?.issues.join(" "),
    lastCounsel?.text,
  ]
    .filter(Boolean)
    .join("\n");
  let context = "";
  // The bench's authorities are also counsel's bundle — the session panel
  // renders them. They used to come from the parallel /api/coach call; that
  // call is gone (coaching moved to the post-session review), and this route
  // already retrieves them, so it returns them too rather than paying for a
  // second retrieval.
  let authorities: Authority[] = [];
  if (query) {
    try {
      const chunks = await advocacyBundle(query, body.sectorId, body.scope ?? null, body.problem?.reference?.id);
      context = formatContext(chunks);
      authorities = chunks.map(({ id, source, ref, title, text, url, court, verified }) => ({
        id,
        source,
        ref,
        title,
        text,
        url,
        court,
        verified: verified !== false,
      }));
    } catch (err) {
      console.warn("RAG retrieval failed, continuing ungrounded:", err);
    }
  }

  const reference = mootReferenceCase(body.problem?.reference?.id);
  if (reference) {
    context = formatContext([reference]) + context;
    if (!authorities.some((entry) => entry.id === reference.id)) authorities.unshift(reference);
  }
  const sourceQuestionCues = reference && body.problem?.reference?.kind === "inspired"
    ? sourceQuestions(reference.id)
    : [];

  // Cases counsel has expressly put before the court outrank anything cosine
  // similarity turned up — they are what the argument is actually about.
  let citedContext = "";
  if (body.citedCases?.length) {
    try {
      const cited = loadCitedCases(body.citedCases.map((c) => c.documentId));
      if (cited.length) {
        citedContext = formatCitedCases(cited);
        // Prepend to the bundle so the panel shows them first too.
        authorities = [
          ...cited.map((c) => ({
            id: c.chunkId,
            source: "case" as const,
            ref: c.ref,
            title: c.caseName,
            text: c.text,
            url: c.url,
            verified: c.verified,
            cited: true,
          })),
          ...authorities.filter((a) => !cited.some((c) => c.chunkId === a.id)),
        ];
      }
    } catch (err) {
      console.warn("cited-case lookup failed:", err instanceof Error ? err.message : err);
    }
  }

  const otherSideLabel = opposingRole(body.problem);
  const { roles: [first, second] } = proceedingFor(body.problem);
  const bodyName = hearingBody(body.problem);
  const bothSidesHeard = body.transcript.some((turn) => turn.speaker === "counsel") &&
    body.transcript.some((turn) => turn.speaker === "opposing");

  // The interactive court and the watched moot share an explicit order of
  // address. In student mode, return the decision alongside the spoken text.
  const handoverPlan = judgeHandoverPlan(body);
  const turnTarget = handoverPlan.target;
  const lastOpposingIndex = body.transcript.findLastIndex((turn) => turn.speaker === "opposing");
  const exchangeSinceOpposing = body.transcript.slice(lastOpposingIndex + 1);
  const firstCounselIndex = exchangeSinceOpposing.findIndex((turn) => turn.speaker === "counsel");
  const followUpsSinceOpposing = firstCounselIndex < 0 ? 0 :
    exchangeSinceOpposing.slice(firstCounselIndex + 1).filter((turn) => turn.speaker === "judge").length;

  const transcriptMessages: ChatMessage[] = body.transcript.slice(-20).map((t): ChatMessage => {
    if (t.speaker === "judge") return { role: "assistant", content: t.text };
    // Opposing counsel is another advocate addressing the bench, so they
    // are a "user" turn too — labelled, so the court knows which side is
    // speaking and can put one side's argument to the other.
    if (t.speaker === "opposing") {
      return {
        role: "user",
        content: `COUNSEL FOR THE ${otherSideLabel.toUpperCase()} SUBMITS: ${t.text}`,
      };
    }
    return { role: "user", content: body.problem ? `COUNSEL FOR THE ${body.problem.side.toUpperCase()} SUBMITS: ${t.text}` : t.text };
  });

  // The closing instruction sits far back in the system prompt, past twenty
  // record entries; restating it in the final turn is what the model actually
  // acts on. Without this the bench happily cross-examines straight through
  // the invitation it was meant to issue.
  const closingReminder =
    body.phase === "closing-invite-first"
      ? ` (Invite counsel for the ${first} alone to state the orders they seek. Ask no new questions.)`
      : body.phase === "closing-invite-second"
        ? ` (The ${first} has closed. Invite counsel for the ${second} to state the orders they seek. Ask no new questions.)`
        : body.phase === "closing-ruling"
          ? ` (Deliver the ${bodyName}'s reasoned final decision now. Open with "Very well. The ${bodyName} has ${bothSidesHeard ? "heard both sides" : "considered the available record"}. Now, the determinative issue is…" Apply the governing authorities to the available evidence${bothSidesHeard ? ", address the strongest opposing argument" : "; acknowledge that one side was not heard"}, and make only orders available in this proceeding. End with "And with that, this session is adjourned.")`
          : "";
  // Same trick for the order of address in a watched moot.
  const turnHint =
    turnTarget
      ? turnTarget.opening
        ? ` (The bench now hears counsel for the ${turnTarget.side}: invite them, briefly, to make their opening submission — then stop. Do not ask them questions yet.)`
        : ` (You are turning to counsel for the ${turnTarget.side}: put the point just made to them and await their answer.)`
      : body.holdOpposing
        ? " (The counsel on their feet continues after this — press them further. Do not hand over to the other side yet.)"
        : "";
  const finalReminder = closingReminder || turnHint;
  if (finalReminder && transcriptMessages.length) {
    const last = transcriptMessages[transcriptMessages.length - 1];
    transcriptMessages[transcriptMessages.length - 1] = { ...last, content: last.content + finalReminder };
  }

  const lastSubmission = [...body.transcript].reverse().find((turn) =>
    turn.speaker === "counsel" || turn.speaker === "opposing")?.text ?? "";
  const substantiveExchange = lastSubmission && !body.phase && !turnTarget?.opening;
  const benchCue = substantiveExchange
    ? benchAuthorityCue(authorities, lastSubmission,
      body.transcript.filter((turn) => turn.speaker === "judge").slice(-8).map((turn) => turn.text))
    : "";

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: judgeSystemPrompt(body.sectorId, body.problem, false, body.difficulty, body.phase, turnTarget?.side, body.temperament, bothSidesHeard) +
        `\n\nAUTHORITY STATUS IN THIS FORUM:\n${authorities.map((entry) => `- ${entry.ref}: ${authorityWeight(entry, body.problem)}`).join("\n")}\nOnly call a case binding where marked binding; do not upgrade an unclassified source.\n` +
        (sourceQuestionCues.length ? `\nSOURCE-JUDGMENT QUESTION CUES (private bench guidance):\n${sourceQuestionCues.map((question) => `- ${question}`).join("\n")}\nDuring substantive exchanges, draw on these disputed legal or evidentiary questions when they fit the fictional facts. Adapt the wording and procedural posture to this matter; ask only one focused question at a time and follow counsel's last answer. Spread the cues across the hearing rather than repeating one. Do not present these as verbatim questions from the real hearing, reveal the source judgment as inspiration, introduce facts absent from this moot, or force a cue that does not fit. Opening invitations and closing phases take priority over these cues.\n` : "") + context + citedContext + (benchCue ? `\n\n${benchCue}` : "") +
        "\n\nCITATION STYLE: The hearing record controls. Give a verified case's full citation when first mentioning it; after it has been fully cited by anyone, use its party names alone. Never use a report number by itself." +
        (!body.phase && !turnTarget && followUpsSinceOpposing > 0
          ? "\n\nHEARING PACE: You have already challenged counsel since the other side last spoke. This is your final brief nudge on that point. If the answer remains weak, say why in one clause and shift to a different issue. Do not repeat an earlier question."
          : ""),
    },
    ...transcriptMessages,
    {
      role: "user",
      content: body.phase === "closing-ruling"
        ? `The parties have closed. Deliver the ${bodyName}'s decision and orders now.`
        : body.phase === "closing-invite-first" || body.phase === "closing-invite-second"
          ? `Invite the next advocate to make their closing submission for the ${bodyName}.`
          : turnTarget?.opening
            ? `Invite counsel for the ${turnTarget.side} to make their opening submission, then stop.`
          : turnTarget
            ? `Put the last submission to counsel for the ${turnTarget.side} and invite their answer, then stop.`
          : transcriptMessages.length
            ? benchCue
              ? "Identify the legal premise at stake in the last submission, put a verified authority to counsel, and ask one fact-specific question in the scheduled order."
              : "Respond to the last submission with one precise legal or evidentiary question in the scheduled order."
            : `Open the ${bodyName}'s consideration of the matter and invite the first advocate to speak.`,
    },
  ];

  // The final ruling is a reasoned judgment, not a bench intervention: it
  // needs room for issue, authority, answer and order, and a steadier hand
  // than the cut-and-thrust of the hearing.
  const ruling = body.phase === "closing-ruling";
  const llmOpts = {
    temperature: ruling ? 0.3 : 0.45,
    maxTokens: ruling ? 1200 : 200,
    requireComplete: ruling,
    signal: req.signal,
  };
  const start = Date.now();

  // Content negotiation rather than a separate route: the buffered path stays
  // byte-identical, so disabling streaming client-side is a complete rollback.
  if (req.headers.get("accept")?.includes("text/event-stream")) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Record<string, unknown>) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        try {
          // Authorities first: counsel's bundle fills the panel while the
          // bench is still composing its intervention.
          send({ type: "authorities", authorities });
          for await (const ev of chatStream(messages, llmOpts)) {
            if (ev.type === "meta") send({ type: "meta", provider: ev.provider });
            else if (ev.type === "delta") send({ type: "delta", text: ev.text });
            else if (ev.type === "error") send({ type: "error", message: ev.message });
            else {
              // The bench may name a case the retrieval bundle did not carry;
              // send it before the turn closes so the panel can show it.
              const namedCases = authoritiesNamedIn(
                ev.content,
                authorities,
                body.scope ?? null
              );
              if (namedCases.length) {
                send({ type: "authorities", authorities: namedCases });
              }
              const clean = ev.content.replaceAll(HEAR_OPPOSING, "").trim();
              const reply = ruling ? withRulingEnding(withRulingOpening(clean, bodyName, bothSidesHeard)) : ensureJudgeInvitation(clean, turnTarget);
              send({ type: "done", reply, handover: handoverPlan.handover, latencyMs: Date.now() - start });
            }
          }
        } catch (err) {
          // A client disconnect aborts req.signal; nothing left to report to.
          if (!req.signal.aborted) {
            send({
              type: "error",
              message: err instanceof Error ? err.message : "LLM call failed",
            });
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Without this some proxies buffer the whole response, silently
        // undoing the streaming.
        "X-Accel-Buffering": "no",
      },
    });
  }

  try {
    const result = await chat(messages, llmOpts);
    const verified = authorities.filter((entry) => entry.verified !== false);
    const grounded = removeUnsupportedAuthoritySentences(result.content, verified);
    const styled = completeCaseReferences(grounded, verified, body.transcript.map((turn) => turn.text)).replaceAll(HEAR_OPPOSING, "").trim();
    const reply = ruling
      ? withRulingEnding(withRulingOpening(styled || `The court has considered the record. On the evidence supplied, the issue must be decided by applying the governing legal principle to the proved facts. The court gives the order warranted by that finding.`, bodyName, bothSidesHeard))
      : ensureJudgeInvitation(styled || "Counsel, which fact in the record supports that proposition?", turnTarget);
    // The bench's own reasons name cases too — those are part of the bundle
    // the student is meant to argue from, not just the ones retrieval found.
    const namedCases = authoritiesNamedIn(
      reply,
      authorities,
      body.scope ?? null
    );
    return NextResponse.json({
      reply,
      handover: handoverPlan.handover,
      authorities: [...namedCases, ...authorities],
      provider: result.provider,
      latencyMs: Date.now() - start,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "LLM call failed" },
      { status: 502 }
    );
  }
}
