// Authorities counsel has expressly put before the court.
//
// These are not retrieval results — the student named them — so they lead the
// bundle regardless of similarity. The important part is what happens to the
// unverified ones: the judge is told plainly that the record does not confirm
// them, and instructed to press counsel for the citation rather than reason
// from a holding that may not exist. A moot trainer that accepts an invented
// authority teaches the single worst habit an advocate can have.

import { getDb } from "./db";
import { detectCaseMentions, type CaseMention } from "./case-mentions";
import { searchCases, SUGGEST } from "./case-index";
import { CURATED_CASES } from "./curated";
import type { Authority } from "@/lib/coach/types";

export type CitedCaseChunk = {
  documentId: string;
  chunkId: string;
  caseName: string;
  citation: string | null;
  ref: string;
  text: string;
  url?: string;
  verified: boolean;
};

export function loadCitedCases(documentIds: string[]): CitedCaseChunk[] {
  if (documentIds.length === 0) return [];
  const curated = CURATED_CASES.filter((entry) => documentIds.includes(entry.id)).map((entry) => ({
    documentId: entry.id,
    chunkId: entry.id,
    caseName: entry.title,
    citation: entry.citation,
    ref: entry.ref,
    text: entry.text,
    url: entry.url,
    verified: true,
  }));
  const db = getDb();
  const remaining = documentIds.filter((id) => !curated.some((entry) => entry.documentId === id));
  if (!db || remaining.length === 0) return curated;
  const placeholders = remaining.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT d.id AS documentId, d.case_name, d.reporter, d.verified,
              c.id AS chunkId, c.ref, c.text, c.url
       FROM documents d
       JOIN chunks c ON c.document_id = d.id
       WHERE d.id IN (${placeholders})
       GROUP BY d.id
       ORDER BY c.ordinal`
    )
    .all(...remaining) as Record<string, unknown>[];
  return [...curated, ...rows.map((r) => ({
    documentId: r.documentId as string,
    chunkId: r.chunkId as string,
    caseName: (r.case_name as string) ?? "",
    citation: (r.reporter as string) ?? null,
    ref: (r.ref as string) ?? "",
    text: (r.text as string) ?? "",
    url: (r.url as string | null) ?? undefined,
    verified: Boolean(r.verified),
  }))];
}

export function formatCitedCases(cases: CitedCaseChunk[]): string {
  if (cases.length === 0) return "";
  const confirmed = cases.filter((c) => c.verified);
  const unconfirmed = cases.filter((c) => !c.verified);

  let out = "\n\nAuthorities counsel has expressly relied on in argument:\n";
  for (const c of confirmed) {
    out += `- ${c.ref} — ${c.text.slice(0, 500)}\n`;
  }

  if (unconfirmed.length > 0) {
    out +=
      "\nCounsel has also cited the following, which the court's record does NOT confirm — " +
      "they were supplied by counsel or by unverified research:\n";
    for (const c of unconfirmed) {
      out += `- ${c.caseName}${c.citation ? `, ${c.citation}` : ""} — ${c.text.slice(0, 400)}\n`;
    }
    out +=
      "Do NOT treat these as settled law and do not state their holdings as established. " +
      "It is proper, and expected, to put it to counsel directly: " +
      '"I do not have that authority before me, Counsel — what is your citation?", ' +
      "or to ask what the case decided and test whether it supports the proposition. " +
      "Pressing counsel on an unconfirmed citation is correct judicial practice; " +
      "accepting it is not.\n";
  }
  return out;
}

/** Normalized party string, for spotting an authority already in the bundle. */
export function nameKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(?:vs|versus)\b/g, "v")
    .trim();
}

/**
 * Does an unresolved party string read like a case name?
 *
 * Authored prose is full of rhetorical "X versus Y" constructions ("form
 * versus substance", "the State versus the individual"). The microphone path
 * puts every candidate to the student; this path writes straight to the panel,
 * so it demands the one signal speech cannot give: the parties are proper
 * nouns, written with capitals.
 */
function titleCased(name: string): boolean {
  const sides = name.split(/\s+v\s+/i);
  if (sides.length !== 2) return false;
  return sides.every((side) => {
    const first = side.trim().split(/\s+/)[0] ?? "";
    return /^[A-Z]/.test(first);
  });
}

/**
 * Cases a speaker actually named, as authorities for the panel.
 *
 * Retrieval answers "what is relevant to this dispute"; the panel is supposed
 * to show "what was used in argument", and the two are not the same. Counsel
 * can cite a case the embedder never ranked, and the bench can name one that
 * is already in the bundle — either way the student should be able to open it
 * while the sitting is still running.
 *
 * A mention that resolves against the record carries the case's own text. One
 * that does not is still returned, unconfirmed: the panel should show what was
 * said and admit the record cannot check it, rather than silently drop the
 * authority counsel just relied on. Bare "the X case" mentions are surfaced
 * only when they resolve, because phrases like "the leading case" are ordinary
 * English, not citations, and would otherwise litter the bundle.
 */
export function authoritiesNamedIn(
  text: string,
  existing: Authority[] = [],
  scope: string | null = null
): Authority[] {
  const mentions = detectCaseMentions(text);
  if (mentions.length === 0) return [];
  try {
    return resolveMentions(mentions, existing, scope);
  } catch (err) {
    // The bundle is an enrichment: a failed lookup must never turn a turn the
    // bench has already spoken into a 502.
    console.warn(
      "named-case authority lookup failed:",
      err instanceof Error ? err.message : err
    );
    return [];
  }
}

function resolveMentions(
  mentions: CaseMention[],
  existing: Authority[],
  scope: string | null
): Authority[] {
  const seen = new Set(
    existing.map((a) => nameKey(a.title || a.ref)).filter(Boolean)
  );
  const out: Authority[] = [];

  for (const m of mentions) {
    const mentionKey = nameKey(m.name);
    if (!mentionKey || seen.has(mentionKey)) continue;

    const [match] = searchCases(
      { name: m.name, reporter: m.reporter, year: m.year, scope },
      1
    );

    if (match && match.score >= SUGGEST) {
      const resolvedKey = nameKey(match.caseName);
      if (seen.has(resolvedKey)) continue;
      const [chunk] = loadCitedCases([match.documentId]);
      seen.add(mentionKey);
      seen.add(resolvedKey);
      out.push({
        id: chunk?.chunkId ?? `case:${match.documentId}`,
        source: "case",
        ref:
          chunk?.ref ??
          (match.citation
            ? `${match.caseName}, ${match.citation}`
            : match.caseName),
        title: match.caseName,
        text: chunk?.text ?? "",
        url: chunk?.url,
        verified: match.verified,
      });
      continue;
    }

    // Only a decided party string counts as an unresolved citation; loose
    // "the X case" phrasing is too often ordinary English. Without a reporter,
    // it must also look like a name rather than a rhetorical opposition.
    if (m.confidence < 0.55) continue;
    if (m.confidence < 0.8 && !titleCased(m.name)) continue;
    seen.add(mentionKey);
    out.push({
      id: `cited:${mentionKey.replace(/\s+/g, "-")}`,
      source: "case",
      ref: m.name,
      title: m.name,
      text:
        "Cited in argument. The court's record does not contain this case, so its holding could not be checked.",
      verified: false,
    });
  }

  return out;
}
