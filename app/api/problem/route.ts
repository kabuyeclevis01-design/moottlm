import { NextRequest, NextResponse } from "next/server";
import { chat } from "@/lib/llm/provider";
import { getSector } from "@/lib/sectors";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";
import { drawMoot, parseBrief } from "@/lib/moot-generation";
import { isProceedingId, proceedingContext, type ProceedingId } from "@/lib/moot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let sectorId: string;
  let difficulty: SessionDifficulty = "moderate";
  let previous: { proceeding?: ProceedingId; referenceId?: string } | undefined;
  try {
    const body = await req.json();
    sectorId = body.sectorId;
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
  const { proceeding, side, scenario, reference, variation } = drawMoot(sector.id, Math.random, previous);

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
      { temperature: 0.9, maxTokens: 750, jsonMode: true, signal: req.signal }
    );
    const problem: MootProblem = {
      ...parseBrief(result.content), proceeding, side,
      reference: reference ? { kind: "inspired", id: reference.id, title: reference.title, citation: reference.citation, url: reference.url } : undefined,
    };
    return NextResponse.json({ problem });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Problem generation failed";
    return NextResponse.json(
      {
        error: "Problem generation failed",
        reason,
        quota: /quota|rate.?limit|429/i.test(reason),
      },
      { status: 502 }
    );
  }
}
