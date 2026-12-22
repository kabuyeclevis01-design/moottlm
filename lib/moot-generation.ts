import { CURATED_CASES } from "@/lib/kb/curated";
import { isProceedingId, proceedingFor, type MootProblem, type ProceedingId } from "@/lib/moot";

type Scenario = { caseId: string; forums: ProceedingId[]; hinge: string };
const civil: ProceedingId[] = ["court-of-appeal", "high-court-civil", "magistrates-civil", "high-court-appeal"];
const scenarios: Record<string, Scenario[]> = {
  constitutional: [
    { caseId: "moot-dhawota", forums: ["equal-opportunities-tribunal"], hinge: "A workplace selection rule, incomplete comparator records and conflicting accounts of a hiring decision." },
    { caseId: "moot-buhio", forums: ["equal-opportunities-tribunal"], hinge: "Public-sector pay or access to leadership, comparable duties and the government's justification." },
    { caseId: "moot-lochoro", forums: ["human-rights-tribunal", "high-court-civil"], hinge: "A detention log conflicts with medical and witness evidence; responsibility and remedies are disputed." },
    { caseId: "case-1", forums: ["constitutional-petition", "court-of-appeal"], hinge: "Test a statutory exclusion power. For a Court of Appeal matter use an appeal from a High Court rights-enforcement judgment, never from the Constitutional Court." },
    { caseId: "case-2", forums: ["constitutional-petition", "high-court-civil"], hinge: "A state restriction on publication; statutory purpose, actual harm, proportionality and relief." },
    { caseId: "case-4", forums: ["supreme-court-appeal", "constitutional-petition"], hinge: "A fictional constitutional amendment is challenged on procedure; evidence of public participation and legislative compliance conflict." },
  ],
  land: [
    { caseId: "moot-bijego", forums: civil, hinge: "A boundary or customary occupation dispute turns on conflicting testimony and a survey." },
    { caseId: "moot-sendegeya", forums: civil, hinge: "A landholder and an institution give incompatible accounts of permission, occupation and documentary proof." },
    { caseId: "tort-lutaya", forums: ["court-of-appeal", "high-court-civil", "high-court-application"], hinge: "A contractor enters disputed land; possession and permission are contested. For an interim application put ongoing works and preservation in issue." },
  ],
  company: [
    { caseId: "moot-kulabako", forums: ["company-petition", "court-of-appeal", "high-court-application"], hinge: "A shareholder challenges a related-party transaction or exclusion from management; minutes and notice are disputed." },
    { caseId: "moot-nakabugo", forums: ["company-petition", "high-court-application", "high-court-civil"], hinge: "Competing company filings put a director's authority and the appropriate remedy in issue." },
  ],
  criminal: [
    { caseId: "moot-kizito", forums: ["high-court-appeal", "court-of-appeal", "high-court-criminal"], hinge: "Identification or participation is disputed; give competing accounts and an evidentiary gap that matters." },
    { caseId: "moot-mumbere", forums: ["high-court-appeal", "magistrates-criminal"], hinge: "A non-capital property offence puts possession, intent, custody of an exhibit or an alternative explanation in issue." },
    { caseId: "case-7", forums: ["magistrates-criminal", "high-court-criminal", "court-of-appeal"], hinge: "Circumstantial evidence supports prosecution, while the accused raises a plausible alternative; keep Magistrates Court charges non-capital." },
  ],
  tort: [
    { caseId: "tort-masembe", forums: civil, hinge: "A vehicle partly blocks the road; visibility, warning measures and each driver's contribution are disputed." },
    { caseId: "tort-gakumba", forums: civil, hinge: "A visitor is injured; control of a hazard, lighting and warning evidence are contested." },
    { caseId: "tort-kabiito", forums: ["court-of-appeal", "high-court-civil"], hinge: "A delayed clinical intervention and competing evidence on whether timely treatment would have prevented injury." },
    { caseId: "tort-wangala", forums: ["court-of-appeal", "high-court-civil"], hinge: "A workplace injury with conflicting accounts of machinery safeguards, training and statutory compensation." },
    { caseId: "tort-valley-view", forums: ["high-court-civil", "high-court-application", "court-of-appeal"], hinge: "Drainage works impair access to premises; mitigation, statutory authority and relief." },
  ],
  contract: [
    { caseId: "moot-galiwango", forums: civil, hinge: "Deliveries are partly acknowledged; invoices, signature authority and liability for the balance are contested." },
    { caseId: "moot-crystal", forums: ["court-of-appeal", "high-court-civil", "high-court-application"], hinge: "A supplier and customer disagree about milestone acceptance, early termination and relief." },
    { caseId: "case-8", forums: civil, hinge: "Late delivery disrupts a time-sensitive venture; there is a dispute about what losses were foreseeable when the contract was made." },
  ],
};

export const pick = <T,>(entries: readonly T[], random = Math.random): T => entries[Math.floor(random() * entries.length)];

export function drawMoot(sectorId: string, random = Math.random, previous?: { proceeding?: ProceedingId; referenceId?: string }) {
  const choices = scenarios[sectorId];
  const forums = [...new Set(choices.flatMap((entry) => entry.forums))];
  const differentForums = forums.filter((forum) => forum !== previous?.proceeding);
  const proceeding = pick(differentForums.length ? differentForums : forums, random);
  const side = pick(proceedingFor({ proceeding }).roles, random);
  if (random() < 0.30) {
    const variation = pick([
      "Two people made separate decisions at different times. Evidence that helps establish one element undermines another.",
      "The parties agree on what happened first. A later intervention leaves them divided about responsibility and the proper outcome.",
      "A contemporaneous record and a credible witness point in different directions. A missing fact matters to which legal rule applies.",
      "One party made an assurance and another acted on it. A later discovery changes what each side can prove or seek.",
    ], random);
    return { proceeding, side, variation, reference: undefined, scenario: undefined };
  }
  const applicable = choices.filter((entry) => entry.forums.includes(proceeding));
  const differentCases = applicable.filter((entry) => entry.caseId !== previous?.referenceId);
  const scenario = pick(differentCases.length ? differentCases : applicable, random);
  const reference = CURATED_CASES.find((entry) => entry.id === scenario.caseId);
  if (!reference) throw new Error("The selected moot has no matching source judgment");
  const variation = pick([
    "Make one contemporary record or digital communication materially ambiguous.",
    "Give both accounts of a decisive event objective support in part.",
    "Add a threshold question or a contested remedy alongside the merits.",
    "Give the weaker party a credible factual distinction from the apparent precedent.",
  ], random);
  return { proceeding, side, scenario, reference, variation };
}

export function parseBrief(raw: string): Pick<MootProblem, "title" | "facts" | "issues" | "proceeding"> {
  const value = JSON.parse(raw.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, "").trim());
  if (typeof value?.title !== "string" || !value.title.trim() ||
      typeof value.facts !== "string" || !value.facts.trim() ||
      !Array.isArray(value.issues) || value.issues.length < 2 ||
      !value.issues.every((issue: unknown) => typeof issue === "string" && issue.trim())) {
    throw new Error("The provider returned an incomplete moot brief");
  }
  return { title: value.title.trim(), facts: value.facts.trim(), issues: value.issues.slice(0, 3),
    proceeding: isProceedingId(value.proceeding) ? value.proceeding : undefined };
}

/** A usable, open-ended moot when every text provider is temporarily unavailable. */
export function fallbackBrief(sectorId: string, draw: ReturnType<typeof drawMoot>): Pick<MootProblem, "title" | "facts" | "issues"> {
  const seeds: Record<string, { title: string; facts: string; issue: string }> = {
    constitutional: {
      title: "Nankya v District Office",
      facts: "A public office denied an application after a hearing, but its written reasons differ from the hearing notes.",
      issue: "Whether the challenged decision infringes a protected right or exceeds lawful authority",
    },
    land: {
      title: "Kato v Namusoke",
      facts: "Two neighbours claim the same strip of land, relying on different occupation histories and a disputed survey.",
      issue: "Which party has proved the better land interest on the available evidence",
    },
    company: {
      title: "Nabirye v Kibuye Holdings Ltd",
      facts: "A shareholder challenges a company decision recorded in minutes that another director says were never properly approved.",
      issue: "Whether the disputed company decision was validly made and can be challenged by this party",
    },
    criminal: {
      title: "Uganda v Kato",
      facts: "A witness identifies the accused near a missing item, but a contemporaneous record gives a different time and location.",
      issue: "Whether the prosecution has proved every element of the charge beyond reasonable doubt",
    },
    tort: {
      title: "Amina Kato v Kibuye Transport Ltd",
      facts: "A person was injured near a hazard controlled by another party; the accounts of the warning given and the time of injury differ.",
      issue: "Whether a duty of care was breached and caused the claimed injury",
    },
    contract: {
      title: "Namara Traders Ltd v Kato Supplies Ltd",
      facts: "A buyer says goods arrived late and incomplete, while the supplier relies on a disputed delivery acknowledgment.",
      issue: "Whether the agreement was breached and any loss is recoverable",
    },
  };
  const seed = seeds[sectorId] ?? seeds.contract;
  const { proceeding, scenario, variation } = draw;
  const { forum, roles: [first, second] } = proceedingFor({ proceeding });
  const appeal = proceeding === "supreme-court-appeal" || proceeding === "court-of-appeal" || proceeding === "high-court-appeal";
  const trial = proceeding === "magistrates-criminal" || proceeding === "high-court-criminal";
  const application = proceeding === "high-court-application";
  const title = sectorId === "criminal"
    ? trial ? "Uganda v Kato" : "Kato v Uganda"
    : seed.title;
  const hinge = scenario?.hinge ?? seed.facts;
  const detail = scenario
    ? variation.includes("digital")
      ? "A recent message appears to support both accounts depending on when it was sent."
      : variation.includes("objective support")
        ? "Each account has some independent support, but neither resolves the decisive event."
        : variation.includes("threshold")
          ? "The parties also dispute whether the requested remedy is available at this stage."
          : "The apparent precedent has a material factual difference that the parties contest."
    : variation;
  const stage = appeal
    ? "The decision below adopted one account; the appellant says the disputed evidence was overlooked, while the respondent asks that the decision stand."
    : application
      ? "The applicant seeks interim protection pending trial; the respondent says the evidence is too uncertain for a temporary order."
      : trial
        ? "The prosecution seeks a conviction; the accused disputes the inference of guilt and asks to be acquitted."
        : `The ${first} seeks a finding and relief; the ${second} disputes liability and asks that the claim be dismissed.`;
  return {
    title: `${title} — ${forum}`,
    facts: [
      hinge,
      detail,
      `The ${first} relies on a dated record and one witness, while the ${second} questions when the record was made and offers a different account.`,
      stage,
      "Neither side accepts the other's account of the decisive event.",
      "The court must decide what the evidence proves and which finding or order follows at this stage.",
    ].join(" "),
    issues: [
      seed.issue,
      "How the conflicting witness and documentary evidence should be weighed",
      appeal ? "Whether the decision below should stand, be varied or be set aside"
        : application ? "Whether interim relief is justified before the merits are decided"
          : trial ? "Whether the proper finding is conviction or acquittal"
            : "What relief, if any, is available in this proceeding",
    ],
  };
}
