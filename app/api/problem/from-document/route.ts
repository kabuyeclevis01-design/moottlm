import { NextRequest, NextResponse } from "next/server";
import { chat } from "@/lib/llm/provider";
import { normalizeCitations } from "@/lib/llm/text";
import { getDb } from "@/lib/kb/db";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";
import { PROCEEDING_IDS, proceedingFor } from "@/lib/moot";
import { parseBrief, pick } from "@/lib/moot-generation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Characters of the judgment fed to the model. The brief is settled from the
 * opening of the report — headnote, background and the facts — so a cap keeps
 * a 300-page judgment from blowing the provider's token budget without losing
 * what the problem needs.
 */
const EXTRACT_CHARS = 24_000;

export async function POST(req: NextRequest) {
  let documentId: string;
  let difficulty: SessionDifficulty = "moderate";
  try {
    const body = await req.json();
    documentId = body.documentId;
    if (body.difficulty && ["easy", "moderate", "supreme"].includes(body.difficulty)) {
      difficulty = body.difficulty;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!documentId) {
    return NextResponse.json(
      { error: "documentId required", reason: "No document was named." },
      { status: 400 }
    );
  }

  // The judgment is on the bench's own record — an upload scoped to this
  // session, indexed paragraph by paragraph by the ingest pipeline.
  let caseName: string | null = null;
  let citation: string | null = null;
  let extract = "";
  let truncated = false;
  try {
    const db = getDb();
    const doc = db
      ?.prepare("SELECT title, case_name, citation FROM documents WHERE id = ?")
      .get(documentId) as Record<string, unknown> | undefined;
    if (!db || !doc) {
      return NextResponse.json(
        {
          error: "No such document on the court's record",
          reason: "This judgment is not in the record — upload it again.",
        },
        { status: 404 }
      );
    }
    caseName = (doc.case_name as string) ?? (doc.title as string) ?? null;
    citation = (doc.citation as string) ?? null;

    const rows = db
      .prepare("SELECT text FROM chunks WHERE document_id = ? ORDER BY ordinal")
      .all(documentId) as Record<string, unknown>[];
    const parts: string[] = [];
    let used = 0;
    for (const r of rows) {
      const text = (r.text as string) ?? "";
      if (used + text.length > EXTRACT_CHARS) {
        truncated = true;
        break;
      }
      parts.push(text);
      used += text.length;
    }
    extract = parts.join("\n\n");
    if (!extract.trim()) {
      return NextResponse.json(
        {
          error: "The document has no readable text",
          reason: "Nothing could be read from this judgment — try re-uploading it.",
        },
        { status: 422 }
      );
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: "The court's record could not be read",
        reason: err instanceof Error ? err.message : "The knowledge base is unavailable.",
      },
      { status: 503 }
    );
  }

  const difficultyPrompt = {
    easy: "Set a clear, accessible problem with settled legal principles and straightforward factual application.",
    moderate: "Set a standard balanced moot problem with realistic statutory nuance and competing arguments.",
    supreme: "Give the most demanding arguable issues that arise in the forum shown by the judgment.",
  }[difficulty];

  try {
    const result = await chat(
      [
        {
          role: "system",
          content: `You set moot court problems for Ugandan law students (${difficulty.toUpperCase()} MODE: ${difficultyPrompt}). Counsel has brought a judgment to the court and will be heard on it. Respond ONLY with a JSON object:
{"title": "<the case name as reported>", "facts": "<4-6 sentence statement of the material facts>", "issues": ["<issue 1>", "<issue 2>"], "proceeding": "<one ID from the list below>"}
Identify the hearing that produced this judgment. Use the case heading and procedural history to identify whether this is a trial, appeal, petition, application or tribunal complaint. Use the appropriate parties for that stage and keep their names. Frame the issues for reargument, without revealing how this judgment resolved them. Do not invent a prior decision.
${PROCEEDING_IDS.map((id) => { const { forum, stage } = proceedingFor({ proceeding: id }); return `${id} = ${forum}, ${stage}`; }).join("\n")}`,
        },
        {
          role: "user",
          content: `The judgment counsel brings${truncated ? " (an extract — the opening portion of the report)" : ""}:

Case: ${caseName ? normalizeCitations(caseName) : "Unknown"}
${citation ? `Citation: ${normalizeCitations(citation)}\n` : ""}
${extract}

Settle a ${difficulty} mode moot problem from this judgment.`,
        },
      ],
      { temperature: 0.3, maxTokens: 800, jsonMode: true, signal: req.signal }
    );
    const brief = parseBrief(result.content);
    if (!brief.proceeding) throw new Error("The provider could not identify the judgment’s forum and stage");
    const problem: MootProblem = {
      ...brief,
      side: pick(proceedingFor(brief).roles),
      reference: { kind: "uploaded", title: caseName ?? brief.title, citation: citation ?? undefined },
    };
    return NextResponse.json({ problem });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Problem generation failed";
    return NextResponse.json(
      {
        error: "The brief could not be settled from this judgment",
        reason,
        quota: /quota|rate.?limit|429/i.test(reason),
      },
      { status: 502 }
    );
  }
}
