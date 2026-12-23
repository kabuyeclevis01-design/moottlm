import { NextRequest, NextResponse } from "next/server";
import { chat } from "@/lib/llm/provider";
import { getSector } from "@/lib/sectors";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";
import { drawMoot, fallbackBrief, parseBrief } from "@/lib/moot-generation";
import { isProceedingId, proceedingContext, type ProceedingId } from "@/lib/moot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let sectorId: string;
  let difficulty: SessionDifficulty = "moderate";
  let previous: { proceeding?: ProceedingId; referenceId?: string } | undefined;
  let preparedOnly = false;
  try {
    const body = await req.json();
    sectorId = body.sectorId;
    preparedOnly = body.preparedOnly === true;
    if (body.previous) {
      previous = {
        proceeding: isProceedingId(body.previous.proceeding) ? body.previous.proceeding : undefined,
        referenceId: typeof body.previous.referenceId === "string" ? body.previous.referenceId : undefined,
      };
    }
    if (body.difficulty && ["easy", "moderate", "supreme"].includes(body.difficulty)) {
      difficulty = body.difficulty;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const sector = getSector(sectorId);
  if (!sector) {
    return NextResponse.json({ error: "Unknown sector" }, { status: 400 });
  }

  const difficultyPrompt = {
    easy: "Set a clear, accessible problem with settled legal principles and straightforward factual application.",
    moderate: "Set a standard balanced moot problem with realistic statutory nuance and competing arguments.",
    supreme: "Set a demanding problem in the assigned forum with credible competing authorities, a close evidentiary question or a difficult point of procedure.",
  }[difficulty];
  const draw = drawMoot(sector.id, Math.random, previous);
  const { proceeding, side, scenario, reference, variation } = draw;
  if (preparedOnly) {
    return NextResponse.json({
      problem: {
        ...fallbackBrief(sector.id, draw), proceeding, side,
        reference: reference ? { kind: "inspired", id: reference.id, title: reference.title, citation: reference.citation, url: reference.url } : undefined,
      } satisfies MootProblem,
      prepared: true,
    });
  }

  const assignment = reference
    ? `Scenario: ${scenario.hinge}\nVariation: ${variation}\nReal source for inspiration: ${reference.ref} (${reference.court ?? "reported judgment"}). ${reference.text} Adapt the legal conflict and factual pattern for the assigned forum. Change at least two material facts so the published outcome does not settle the moot.`
    : `Create an original problem question in ${sector.name} for the assigned forum. Choose a fresh setting and dispute within this field: ${sector.description}
Build the facts around this complication: ${variation}
Frame three linked questions for the bench. Ask which elements each side must establish, how a disputed fact supports a competing rule or defence, and how resolving that dispute changes the order or finding available. Give each side concrete evidence and give counsel reason to apply one authority and distinguish another. Pose the questions without supplying model answers.`;

  try {
    const result = await chat(
      [
        {
          role: "system",
          content: `Set a Ugandan moot for ${difficulty} difficulty. ${difficultyPrompt}
${proceedingContext({ proceeding })}
Area: ${sector.name}. Relevant legislation may include ${sector.keyStatutes.join("; ")}.
Use a fictional Ugandan case caption appropriate to the forum, with new party names. A criminal trial caption starts with Uganda. Give 5–7 sentences with concrete competing positions, at least one contested piece of evidence, and the remedy or finding sought. Only appeals have a judgment below. Set two or three live questions that counsel can plausibly argue both ways. Leave the outcome open. Do not invent a legal citation or present fictional events as facts from a real case.
Return only JSON with string title, string facts and array of string issues.`,
        },
        { role: "user", content: assignment },
      ],
      {
        temperature: 0.9,
        maxTokens: 750,
        jsonMode: true,
        timeoutMs: 10_000,
        // A suspended mobile connection should get a prepared brief before
        // the client's 50-second watchdog declares the sitting stalled.
        signal: AbortSignal.any([req.signal, AbortSignal.timeout(30_000)]),
      }
    );
    const problem: MootProblem = {
      ...parseBrief(result.content), proceeding, side,
      reference: reference ? { kind: "inspired", id: reference.id, title: reference.title, citation: reference.citation, url: reference.url } : undefined,
    };
    return NextResponse.json({ problem });
  } catch (err) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.warn("[problem] Text providers unavailable; using prepared moot:", err);
    const problem: MootProblem = {
      ...fallbackBrief(sector.id, draw), proceeding, side,
      reference: reference ? { kind: "inspired", id: reference.id, title: reference.title, citation: reference.citation, url: reference.url } : undefined,
    };
    return NextResponse.json({ problem, prepared: true });
  }
}
