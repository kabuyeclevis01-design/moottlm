import landmarks from "@/data/seed/landmark-cases.json";
import tortAuthorities from "@/data/seed/tort-authorities.json";
import mootCases from "@/data/seed/moot-cases.json";
import type { LegalChunk } from "@/lib/rag/store";

type CuratedAuthority = LegalChunk & {
  citation: string;
  court: string | null;
  topics: string[];
};

export const TORT_AUTHORITIES: CuratedAuthority[] = tortAuthorities.map((entry) => ({
  id: entry.id,
  source: entry.source === "case" ? "case" : "statute",
  ref: `${entry.title}, ${entry.citation}`,
  title: entry.title,
  text: entry.summary,
  url: entry.url,
  sectors: ["tort"],
  citation: entry.citation,
  court: entry.court,
  topics: entry.topics,
  verified: true,
}));

export const CURATED_CASES: CuratedAuthority[] = [
  ...landmarks.map((entry, index): CuratedAuthority => ({
    id: `case-${index}`,
    source: "case",
    ref: `${entry.name}, ${entry.citation}`,
    title: entry.name,
    text: entry.summary,
    url: entry.url,
    sectors: entry.sectors,
    citation: entry.citation,
    court: null,
    topics: [],
    verified: true,
  })),
  ...TORT_AUTHORITIES.filter((entry) => entry.source === "case"),
  ...mootCases.map((entry): CuratedAuthority => ({
    id: entry.id, source: "case", title: entry.title, citation: entry.citation,
    ref: `${entry.title}, ${entry.citation}`, court: entry.court, text: entry.summary,
    sectors: entry.sectors, url: entry.url, verified: true, topics: [],
  })),
];

export function mootReferenceCase(id?: string) {
  return id ? CURATED_CASES.find((entry) => entry.id === id) : undefined;
}

const words = (value: string) => value.toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function rankTortAuthorities(
  query: string,
  { sectorId, sources, k = 6 }: { sectorId?: string; sources?: LegalChunk["source"][]; k?: number } = {}
): LegalChunk[] {
  if (sectorId && sectorId !== "tort") return [];
  const queryWords = words(query);
  const terms = new Set(queryWords);
  const phrase = ` ${queryWords.join(" ")} `;
  return TORT_AUTHORITIES.filter((entry) => !sources || sources.includes(entry.source))
    .map((entry) => {
      const labels = [entry.title, entry.citation, ...entry.topics];
      const labelWords = new Set(labels.flatMap(words));
      const exactTopics = labels.filter((label) => phrase.includes(` ${words(label).join(" ")} `)).length;
      const overlap = [...labelWords].filter((term) => term.length > 4 && terms.has(term)).length;
      return { entry, score: exactTopics * 5 + overlap };
    })
    // A case can still be useful as a general tort authority. A statutory
    // section must match this dispute before counsel is invited to cite it.
    .filter(({ entry, score }) => score >= (sectorId === "tort" && entry.source === "case" ? 0 : sectorId === "tort" ? 5 : 4))
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ entry }) => entry);
}
