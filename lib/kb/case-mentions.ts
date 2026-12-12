// Spot a case being cited in something a microphone heard.
//
// Deliberately separate from lib/kb/citations.ts: that module reads published
// legal prose, where names are capitalised and citations well formed. This
// reads speech recognition output, which is lowercase, punctuation-free, and
// spells "versus" as often as "v". The patterns here are looser and the
// confidences correspondingly lower — everything from this module is a
// question to put to the student, never a conclusion.

export type CaseMention = {
  /** As transcribed, so the confirm bar can pre-fill what they actually said. */
  raw: string;
  /** Best guess at the party string, normalized to "X v Y". */
  name: string;
  reporter?: string;
  year?: number;
  confidence: number;
};

/** "fisher versus bell" · "Fisher v. Bell" · "fisher vs bell" */
const PARTIES =
  /\b([a-z][\w'’-]*(?:\s+[\w'’-]+){0,5}?)\s+(?:v|vs|versus)\.?\s+([a-z][\w'’-]*(?:\s+[\w'’-]+){0,5})\b/gi;

/** "the Matovu case" · "the Abuki decision" */
const NAMED_CASE =
  /\b(?:the\s+)?([A-Za-z][\w'’-]{3,})\s+(?:case|decision|judgment|judgement|authority|ruling)\b/gi;

const REPORTER = /\[(\d{4})\]\s*([A-Za-z]{2,6})\s*(\d{1,4})/;
const DOCKET = /\b(?:appeal|application|petition)\s*(?:no\.?|number)?\s*(\d{1,4})\s+of\s+(\d{4})\b/i;

/**
 * Words that make a "X v Y" match meaningless. Speech is full of accidental
 * "versus" constructions ("the state versus the individual"), and matching
 * those would pester the student with a confirm bar mid-argument.
 */
const NOT_A_PARTY = new Set([
  "it", "this", "that", "which", "them", "him", "her", "us", "we", "they",
  "one", "other", "another", "state", "case", "argument", "position",
  "principle", "provision", "section", "article", "court", "law", "right",
]);

function plausibleParty(s: string): boolean {
  const words = s.trim().toLowerCase().split(/\s+/);
  if (words.length === 0 || words.length > 6) return false;
  // A party made entirely of common words is almost certainly not a party.
  return !words.every((w) => NOT_A_PARTY.has(w));
}

/**
 * Words that precede a party in speech but are not part of its name:
 * "I rely on Hadley" is a citation of Hadley, not of "I rely on Hadley".
 *
 * Only the LEFT side is trimmed this way. It grows backwards from the "v",
 * so everything before the party's first word is noise. The right side grows
 * forwards instead, and is clipped at the first clause marker below.
 */
const LEADING = new Set([
  "the", "a", "an", "in", "on", "at", "of", "for", "from", "to", "by",
  "with", "under", "upon", "per", "and", "but", "or", "so", "then", "now",
  "i", "we", "he", "she", "they", "it", "this", "that", "these", "those",
  "my", "our", "his", "her", "their", "your", "as", "also", "very", "well",
  "rely", "relies", "relying", "cite", "cites", "citing", "follow",
  "follows", "following", "apply", "applies", "applying", "see", "held",
  "holds", "decided", "decides", "said", "says", "lord", "court",
  "principle", "authority", "decision", "case", "learned", "counsel",
  // Advocates do not only "rely on" a case: they distinguish, answer and
  // criticise it by name, and those verbs sit immediately before the parties.
  "distinguish", "distinguishes", "distinguishing", "criticise",
  "criticises", "criticising", "criticize", "criticizes", "criticizing",
  "answer", "answers", "answering", "meet", "meets", "meeting",
  "reject", "rejects", "rejecting", "adopt", "adopts", "adopting",
  "consider", "considers", "considering", "invoke", "invokes", "invoking",
  "prefer", "prefers", "urging", "urges",
]);

/** Words that begin a new clause after a party name has ended. */
const CLAUSE = new Set([
  "the", "a", "an", "that", "which", "who", "whom", "whose", "held",
  "holds", "decided", "decides", "said", "says", "applies", "applied",
  "court", "last", "term",
]);

function cleanParty(side: "left" | "right", s: string): string {
  let words = s.trim().split(/\s+/).filter(Boolean);
  if (side === "left") {
    while (words.length > 1 && LEADING.has(words[0].toLowerCase())) {
      words.shift();
    }
  } else {
    const end = words.findIndex(
      (w, i) => i > 0 && CLAUSE.has(w.toLowerCase())
    );
    if (end > 0) words = words.slice(0, end);
  }
  // Drop a trailing connective left behind by a clipped clause.
  while (
    words.length > 1 &&
    ["and", "or", "of", "in", "on", "at", "to", "the", "a", "an"].includes(
      words[words.length - 1].toLowerCase()
    )
  ) {
    words.pop();
  }
  return words.join(" ");
}

export function detectCaseMentions(utterance: string): CaseMention[] {
  const out: CaseMention[] = [];
  const seen = new Set<string>();

  for (const m of utterance.matchAll(PARTIES)) {
    const left = cleanParty("left", m[1]);
    const right = cleanParty("right", m[2]);
    if (!plausibleParty(left) || !plausibleParty(right)) continue;
    const name = `${left} v ${right}`;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    // A reporter or docket immediately after lifts confidence a lot: it means
    // the student is reading a citation, not speaking loosely.
    const tail = utterance.slice(m.index! + m[0].length, m.index! + m[0].length + 60);
    const rep = REPORTER.exec(tail);
    const dock = DOCKET.exec(tail);

    out.push({
      raw: m[0].trim(),
      name,
      reporter: rep?.[0]?.trim(),
      year: rep ? parseInt(rep[1], 10) : dock ? parseInt(dock[2], 10) : undefined,
      confidence: rep || dock ? 0.8 : 0.55,
    });
  }

  for (const m of utterance.matchAll(NAMED_CASE)) {
    const name = m[1].trim();
    const key = name.toLowerCase();
    if (seen.has(key) || NOT_A_PARTY.has(key)) continue;
    // Skip if this word already appears inside a party match.
    if (out.some((o) => o.name.toLowerCase().includes(key))) continue;
    seen.add(key);
    out.push({ raw: m[0].trim(), name, confidence: 0.45 });
  }

  return out;
}
