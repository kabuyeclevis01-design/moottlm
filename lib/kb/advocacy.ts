import { matchingProvisions } from "./provisions";
import { CURATED_CASES, mootReferenceCase, rankTortAuthorities } from "./curated";
import { sourceQuestions } from "./source-questions";
import { authoritiesNamedIn, nameKey } from "./cited";
import { embed } from "@/lib/rag/embeddings";
import { retrieve, type LegalChunk } from "@/lib/rag/store";
import { chat, type ChatMessage, type ChatOptions } from "@/lib/llm/provider";
import type { Authority } from "@/lib/coach/types";
import type { CounselPhase } from "@/lib/llm/judge";
import { detectCaseMentions } from "./case-mentions";

export async function advocacyBundle(query: string, sectorId: string, scope: string | null, referenceId?: string): Promise<LegalChunk[]> {
  const curatedCases = sectorId === "tort"
    ? rankTortAuthorities(query, { sectorId, sources: ["case"], k: 6 })
    : CURATED_CASES.filter((entry) => entry.sectors.includes(sectorId));
  const curatedStatutes = sectorId === "tort"
    ? rankTortAuthorities(query, { sectorId, sources: ["statute"], k: 2 })
    : matchingProvisions(query, sectorId);

  let cases: LegalChunk[] = [];
  let general: LegalChunk[] = [];
  if (query && process.env.KB_BACKEND !== "curated") {
    try {
      const [vector] = await embed([query]);
      const options = { sectorId, scope, includeUnverified: false, queryVector: new Float32Array(vector) };
      const [caseResult, generalResult] = await Promise.allSettled([
        retrieve(query, { ...options, sources: ["case"], k: 6, expand: false }),
        retrieve(query, { ...options, k: 6 }),
      ]);
      if (caseResult.status === "fulfilled") cases = caseResult.value;
      if (generalResult.status === "fulfilled") general = generalResult.value;
    } catch (err) {
      console.warn("Advocacy retrieval unavailable, using curated authorities:", err);
    }
  }

  const seen = new Set<string>();
  const distinct = (chunks: LegalChunk[]) => chunks.filter((entry) => {
    const key = nameKey(entry.source === "case" ? entry.title : entry.ref);
    if (entry.verified === false || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const reference = mootReferenceCase(referenceId);
  const queryNames = nameKey(query);
  const namedCases = curatedCases.filter((entry) => queryNames.includes(nameKey(entry.title)));
  const caseBundle = distinct([
    ...(reference ? [reference] : []),
    ...namedCases,
    ...curatedCases.slice(0, sectorId === "tort" ? 4 : 2),
    ...cases,
    ...curatedCases,
    ...general.filter((entry) => entry.source === "case"),
  ]).slice(0, 6);
  const retrievedProvisions = general.filter((entry) => entry.source !== "case" &&
    (sectorId !== "tort" || queryNames.includes(nameKey(entry.title))));
  const provisions = distinct([...curatedStatutes, ...retrievedProvisions]).slice(0, 4);
  return [...caseBundle, ...provisions];
}

export const CASE_SUBMISSION_RULE = [
  "Lead a substantive argument with an on-point verified judgment from the supplied bundle. The first time a case is cited in this hearing, give its full party names and neutral or report citation together. Once that full citation is on the record, refer to the case by its parties only, even when the other advocate cited it first. Never say only a surname, report number or case number. Explain the rule or holding, then apply it to a specific fact.",
  "At the first substantive opportunity on a statutory issue, pair one governing provision from the bundle with an on-point case. Name the Act and its supplied section, explain what it requires, and show how the judgment helps decide a disputed fact. Return to that provision only if a new question calls for it. On a common-law issue, rely on the judgments that answer it.",
  "Prefer Ugandan appellate authority, then relevant local cases. Identify foreign judgments as persuasive. Cite only authorities that genuinely support the point and copy their names, first-use report references and section numbers from the bundle.",
  "If the bundle has no relevant judgment, use a supplied provision or a legal principle. Never supply a guessed case, holding, or section number.",
].join(" ");

/** Keep the real judgment useful as precedent without treating the moot as its replay. */
export function sourceCaseAdvocacyRule(referenceId?: string): string {
  const reference = mootReferenceCase(referenceId);
  if (!reference) return "";
  const questions = sourceQuestions(reference.id);
  return `\n\nSOURCE JUDGMENT FOR THIS MOOT (private preparation, not an announcement to the court): ${reference.ref}. The supplied summary says: ${reference.text}
The bench may test analogous disputes: ${questions.join(" ")}
At your first relevant substantive opportunity, cite this real judgment. Use its supplied name and citation only if the hearing has not yet fully cited it; otherwise use its party names alone. Explain only the holding or legal reasoning actually supported by the authority bundle, then apply or distinguish it against a disputed fact in THIS moot and explain the consequence for your party. Use other verified cases or provisions from the bundle to strengthen or answer that reasoning. If this judgment does not govern the fictional facts, say precisely why and rely on a better supplied authority. Never claim that this moot has the same parties, evidence, procedural history or result as the real case. Do not call the case the source of the simulation.`;
}

export function unsupportedAuthorityMentions(draft: string, bundle: Authority[]): string[] {
  const cases = detectCaseMentions(draft)
    .filter((mention) => mention.name.includes(" v ") && !bundle.some((entry) =>
      entry.source === "case" && entry.verified !== false &&
      (nameKey(entry.title).includes(nameKey(mention.name)) || nameKey(mention.name).startsWith(nameKey(entry.title)))
    )).map((mention) => mention.name);
  const acts = [...draft.matchAll(/\b([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,4}\s+Act)\b/g)]
    .map((match) => match[1])
    .filter((name) => !bundle.some((entry) => entry.verified !== false && entry.source === "statute" &&
      nameKey(`${entry.title} ${entry.ref}`).includes(nameKey(name))));
  const sections = [...draft.matchAll(/\b(?:section|s\.)\s*(\d+[A-Za-z]?)\b/gi)]
    .map((match) => match[0])
    .filter((section) => !bundle.some((entry) => entry.verified !== false && entry.source === "statute" &&
      sectionNumbers(entry).includes(section.match(/\d+[A-Za-z]?/)?.[0] ?? "")));
  const citations = [...draft.matchAll(/\[\d{4}\]\s+UG(?:SC|CA|CC|HC|HCCD)\s+\d+/gi)]
    .map((match) => match[0])
    .filter((citation) => !bundle.some((entry) => entry.verified !== false &&
      nameKey(entry.ref).includes(nameKey(citation))));
  const dockets = [...draft.matchAll(/\b(?:UG[A-Z]{2,6}|HCCS|HCCA)\s+(?:No\.?\s*)?\d+\s+of\s+\d{4}\b/gi)]
    .map((match) => match[0])
    .filter((citation) => !bundle.some((entry) => entry.source === "case" && entry.verified !== false &&
      nameKey(entry.ref).includes(nameKey(citation))));
  return [...new Set([...cases, ...acts, ...sections, ...citations, ...dockets])];
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function caseCitation(entry: Authority): string | null {
  if (!entry.title || !entry.ref.toLowerCase().startsWith(entry.title.toLowerCase())) return null;
  return entry.ref.slice(entry.title.length).replace(/^[\s,;:]+/, "").trim() || null;
}

export function verifiedCaseMentioned(text: string, bundle: Authority[]): Authority | undefined {
  const spoken = nameKey(text);
  const cases = bundle.filter((entry) => entry.source === "case" && entry.verified !== false);
  const named = cases.find((entry) => entry.title && spoken.includes(nameKey(entry.title)));
  if (named) return named;
  const byReport = cases.filter((entry) => {
    const citation = caseCitation(entry);
    return citation && spoken.includes(nameKey(citation));
  });
  return byReport.length === 1 ? byReport[0] : undefined;
}

function citationPattern(citation: string): RegExp {
  const tokens = nameKey(citation).split(" ").filter(Boolean).map(escapePattern);
  const bracketedYear = /^\[\d{4}\]/.test(citation);
  const parenthesizedYear = /^\(\d{4}\)/.test(citation);
  const first = bracketedYear ? `\\[?${tokens[0]}\\]?` : parenthesizedYear ? `\\(?${tokens[0]}\\)?` : `\\b${tokens[0]}`;
  const closingParenthesis = citation.endsWith(")") ? "\\)?" : "";
  return new RegExp(`${first}${tokens.slice(1).map((token) => `[\\s.,:;()\\[\\]-]*${token}`).join("")}\\b${closingParenthesis}`, "gi");
}

/** Cite a verified case fully once per hearing, then use its parties only. */
export function completeCaseReferences(draft: string, bundle: Authority[], priorTurns: string[] = []): string {
  const cases = bundle.filter((entry) => entry.source === "case" && entry.verified !== false && caseCitation(entry));
  let text = draft;
  for (const entry of cases) {
    const citation = caseCitation(entry)!;
    const uniqueCitation = cases.filter((other) => nameKey(caseCitation(other) ?? "") === nameKey(citation)).length === 1;
    const titleTokens = entry.title.split(/\s+/).map((token) =>
      /^(?:v|vs|versus)\.?$/i.test(token) ? "(?:v\\.?|vs\\.?|versus)" : escapePattern(token));
    const titlePattern = new RegExp(`\\b${titleTokens.join("\\s+")}\\b`, "gi");
    const reportPattern = citationPattern(citation);
    const fullPattern = new RegExp(`(${titlePattern.source})[\\s,;:()\\[\\]-]*(${reportPattern.source})`, "gi");
    let alreadyCited = priorTurns.some((turn) => new RegExp(fullPattern.source, "i").test(turn));
    type Mention = { start: number; end: number; parties: string; lead?: string };
    const mentions: Mention[] = [];
    for (const match of text.matchAll(fullPattern)) {
      mentions.push({ start: match.index, end: match.index + match[0].length, parties: match[1] });
    }
    if (uniqueCitation) {
      for (const match of text.matchAll(reportPattern)) {
        mentions.push({ start: match.index, end: match.index + match[0].length, parties: entry.title });
      }
    }
    for (const match of text.matchAll(titlePattern)) {
      mentions.push({ start: match.index, end: match.index + match[0].length, parties: match[0] });
    }
    const surname = entry.title.match(/^[A-Z][A-Za-z'’-]{3,}/)?.[0];
    if (surname && !/^(?:Uganda|Attorney|Republic|Government)$/i.test(surname) &&
        cases.filter((other) => other.title.startsWith(surname + " ")).length === 1) {
      const shortCase = new RegExp(`\\b((?:in|under|following|per|distinguishing|citing|cited|relying on)\\s+(?:the\\s+)?)(${escapePattern(surname)})\\b`, "gi");
      for (const match of text.matchAll(shortCase)) {
        const after = text.slice(match.index + match[0].length, match.index + match[0].length + 100);
        if (/^\s+(?:v|vs|versus)\b/i.test(after) || new RegExp(reportPattern.source, "i").test(after) ||
            nameKey(after).includes(nameKey(entry.title))) continue;
        mentions.push({ start: match.index, end: match.index + match[0].length, parties: entry.title, lead: match[1] });
      }
    }
    // A complete reference wins over its overlapping party name or report.
    mentions.sort((a, b) => a.start - b.start || b.end - a.end);
    let cursor = 0;
    let styled = "";
    for (const mention of mentions) {
      if (mention.start < cursor) continue;
      styled += text.slice(cursor, mention.start);
      styled += `${mention.lead ?? ""}${mention.parties}${alreadyCited ? "" : `, ${citation}`}`;
      alreadyCited = true;
      cursor = mention.end;
    }
    text = styled + text.slice(cursor);
  }
  return text;
}

function sectionNumbers(entry: Authority): string[] {
  const list = entry.ref.match(/\bsections?\s+((?:\d+[A-Za-z]?(?:\(\d+\))*\s*(?:,|and)?\s*)+)/i)?.[1];
  return list ? [...list.matchAll(/\d+[A-Za-z]?(?:\(\d+\))*/g)].map((match) => match[0].split("(")[0]) : [];
}

function citesProvision(text: string, bundle: Authority[]): boolean {
  const normal = nameKey(text);
  return bundle.some((entry) => entry.source === "statute" && entry.verified !== false &&
    normal.includes(nameKey(entry.title)) && sectionNumbers(entry).some((number) =>
      new RegExp(`\\b(?:section|sections|s\\.)\\s*${number}\\b`, "i").test(text)));
}

export function removeUnsupportedAuthoritySentences(draft: string, bundle: Authority[]): string {
  return draft.split(/(?<=[.!?])\s+/).filter((sentence) =>
    unsupportedAuthorityMentions(sentence, bundle).length === 0
  ).join(" ").trim();
}

function casesCited(text: string, bundle: Authority[]): Authority[] {
  const normal = ` ${nameKey(text)} `;
  return bundle.filter((entry) => {
    if (entry.source !== "case" || entry.verified === false) return false;
    const neutral = entry.ref.match(/\b\d{4}\]?\s+(?:UG[A-Z]+|UKSC|UKHL)\s+\d+\b/i)?.[0];
    return normal.includes(` ${nameKey(entry.title)} `) ||
      Boolean(neutral && normal.includes(` ${nameKey(neutral)} `));
  });
}

export async function submitWithAuthorities(
  messages: ChatMessage[],
  bundle: Authority[],
  scope: string | null,
  options: ChatOptions,
  phase: CounselPhase | undefined,
  invitedByBench: boolean,
  priorTurns: string[] = []
) {
  if (phase !== "opening") {
    messages = [...messages, {
      role: "user",
      content: "You have already appeared. Begin with your answer, argument or prayer for relief. Omit the opening salutation, your name and the announcement of whom you represent.",
    }];
  }
  let result = await chat(messages, options);
  result = { ...result, content: completeCaseReferences(result.content, bundle, priorTurns) };
  // A fluent invented judgment is worse than a citation-free submission.
  // Challenge the draft against the supplied names before it reaches TTS.
  if (unsupportedAuthorityMentions(result.content, bundle).length && !options.signal?.aborted) {
    const allowed = bundle.filter((entry) => entry.verified !== false).map((entry) => entry.ref).join("; ");
    try {
      result = await chat([...messages,
        { role: "assistant", content: result.content },
        { role: "user", content: `Your draft named an authority absent from the verified bundle. Rewrite with only these verified citations: ${allowed}. Remove unsupported judgments, legislation and section numbers. If none fits, argue the principle without a named citation. Preserve your specific answer to opposing counsel and keep the word limit.` },
      ], { ...options, temperature: 0.1, timeoutMs: 8_000 });
      result = { ...result, content: completeCaseReferences(result.content, bundle, priorTurns) };
    } catch {
      // The safe local filter below still runs if correction is unavailable.
    }
  }
  if (unsupportedAuthorityMentions(result.content, bundle).length) {
    result = { ...result, content: removeUnsupportedAuthoritySentences(result.content, bundle) || "The opponent has not established that proposition on the record. I ask the court to test the disputed element against the evidence supplied in the brief." };
  }
  let cited = casesCited(result.content, bundle);
  const statutoryOptions = bundle.filter((entry) => entry.source === "statute" && entry.verified !== false && sectionNumbers(entry).length);
  const usesProvision = citesProvision(result.content, bundle);
  const caseTarget = phase === "opening" && statutoryOptions.length === 0 ? 2 : 1;
  const target = Math.min(caseTarget, bundle.filter((entry) => entry.source === "case").length);
  const needsProvision = phase === "opening" && statutoryOptions.length > 0 && !usesProvision;
  if (phase !== "closing-prayers" && !options.signal?.aborted && (cited.length < target || needsProvision)) {
    try {
      const revision = await chat([
        ...messages,
        { role: "assistant", content: result.content },
        { role: "user", content: `Revise that submission within the same word limit. Use ${target === 2 ? "a distinct judgment for each live issue" : "an on-point judgment"} if the bundle supports it. Give its full case name and citation only if it has not yet been fully cited in this hearing; otherwise use its party names alone. Explain the rule and apply it to these facts.${needsProvision ? ` Also cite and apply one governing section, naming its Act, from these verified provisions only: ${statutoryOptions.map((entry) => `${entry.ref} — ${entry.text}`).join("; ")}. Choose a section only if it governs a live issue.` : " Retain any applicable statutory rule and its application."} Preserve any specific answer to opposing counsel. Keep the sound argument if no additional authority genuinely fits.` },
      ], { ...options, temperature: 0.3, timeoutMs: 8_000 });
      const completeRevision = completeCaseReferences(revision.content, bundle, priorTurns);
      const revisedCitations = casesCited(completeRevision, bundle);
      const addsProvision = !usesProvision && citesProvision(completeRevision, bundle);
      if (revisedCitations.length >= Math.min(cited.length, 1) && (revisedCitations.length > cited.length || addsProvision)) {
        result = { ...revision, content: completeRevision };
        cited = revisedCitations;
      }
    } catch {
      // A failed revision must not discard a completed submission.
    }
  }

  if (unsupportedAuthorityMentions(result.content, bundle).length) {
    result = { ...result, content: removeUnsupportedAuthoritySentences(result.content, bundle) || "The opponent has not established that proposition on the record. I ask the court to test the disputed element against the evidence supplied in the brief." };
    cited = casesCited(result.content, bundle);
  }

  // Recheck the final draft: a revision or safe filter may have changed which
  // case names remain after the first completion pass.
  const completed = completeCaseReferences(result.content, bundle, priorTurns);
  const finalContent = (unsupportedAuthorityMentions(completed, bundle).length
    ? removeUnsupportedAuthoritySentences(completed, bundle)
    : completed) || "The opponent has not established that proposition on the record. I ask the court to test the disputed element against the evidence supplied in the brief.";
  cited = casesCited(finalContent, bundle);
  const acknowledge = phase !== "opening" && invitedByBench && Math.random() < 0.7;
  const text = finalContent.trim().replace(/^(?:much obliged,?\s+my lord\b[\s.,:;!—–-]*)+/i, "");
  // Models sometimes echo the opening from the transcript despite the turn instruction.
  const argument = phase === "opening" && !acknowledge ? text : text.replace(
    /^(?:may it please\s+(?:(?:this|the)\s+(?:honou?rable\s+)?(?:court|tribunal)|your\s+(?:worships?|lordships?|ladyships?))\b[\s.,:;!—–-]*)+/i,
    ""
  ).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  const submission = acknowledge ? `Much obliged, my Lord. ${argument}` : argument;
  const named = authoritiesNamedIn(submission, bundle, scope);
  const seen = new Set<string>();
  const authorities = [...[...cited, ...named].map((entry) => ({ ...entry, cited: true })), ...bundle].filter((entry) => {
    const key = nameKey(entry.source === "case" ? entry.title : entry.ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { submission, authorities, provider: result.provider };
}
