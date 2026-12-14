import type { LegalChunk } from "@/lib/rag/store";

// A small statutory bundle for hosted hearings without the local vector corpus.
const provisions = [
  {
    sector: "contract", title: "Contracts Act", section: "60", act: "2010/7",
    topics: /\b(damages|remoteness|remote loss|loss of profit|mitigat\w*)\b/i,
    text: "Compensation covers loss caused by breach. Remote and indirect loss is excluded. In assessing loss, account for available means of reducing the harm.",
  },
  {
    sector: "land", title: "Land Act", section: "3(1)", act: "1998/16",
    topics: /\b(customary|communal tenure)\b/i,
    text: "Customary tenure depends on the binding rules of the relevant community, subject to section 27. Those rules can govern individual, household and communal interests.",
  },
  {
    sector: "company", title: "Companies Act", section: "243", act: "2012/1",
    topics: /\b(oppress\w*|minority shareholder\w*|winding up)\b/i,
    text: "A member alleging oppression may petition the Registrar. Where winding up would unfairly prejudice the members affected and the statutory conditions are met, the Registrar may grant alternative relief, including a share purchase.",
  },
  {
    sector: "constitutional", title: "Equal Opportunities Commission Act", section: "14(2)(a)", act: "2007/2",
    topics: /\b(discriminat\w*|marginali[sz]\w*|equal opportunities)\b/i,
    text: "The Commission may investigate apparent discrimination, marginalisation or impairment of equal opportunities, on complaint or on its own initiative.",
  },
  {
    sector: "criminal", title: "Evidence Act", section: "59", act: "ord/1909/11",
    topics: /\b(hearsay|eyewitness\w*|oral evidence|identification)\b/i,
    text: "For a fact perceived by sight or hearing, direct oral evidence comes from a witness who says they saw or heard it. Distinguish the witness's own observations from what another person reported.",
  },
];

export function matchingProvisions(query: string, sectorId: string): LegalChunk[] {
  return provisions.filter((p) => p.sector === sectorId && p.topics.test(query))
    .map((p) => ({
      id: `ug-${p.act}-s${p.section}`, source: "statute", title: p.title,
      ref: `${p.title}, section ${p.section}`, text: p.text, sectors: [p.sector],
      verified: true, url: `https://ulii.org/en/akn/ug/act/${p.act}/eng@2023-12-31`,
    }));
}
