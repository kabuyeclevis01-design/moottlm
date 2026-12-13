const PROCEEDINGS = {
  "supreme-court-appeal": {
    forum: "Supreme Court of Uganda",
    stage: "Appeal",
    roles: ["appellant", "respondent"],
    presider: "Supreme Court justice",
    address: "May it please this Honourable Court",
    procedure: "Hear an appeal from the Court of Appeal or Constitutional Court where the law permits. Test the grounds and the applicable limits of further appellate review.",
  },
  "court-of-appeal": {
    forum: "Court of Appeal of Uganda",
    stage: "Appeal",
    roles: ["appellant", "respondent"],
    presider: "appellate justice",
    address: "May it please this Honourable Court",
    procedure: "Give the decision under appeal and the alleged error. Test the grounds and standard of appellate intervention on the existing record. Orders may affirm, vary, reverse or remit as appropriate.",
  },
  "high-court-appeal": {
    forum: "High Court of Uganda",
    stage: "Appeal from a Magistrates Court",
    roles: ["appellant", "respondent"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Give the Magistrates Court's decision and the alleged error. Test the grounds, the first appellate court's treatment of the record, and the proper appellate orders.",
  },
  "high-court-civil": {
    forum: "High Court of Uganda",
    stage: "Civil suit at first instance",
    roles: ["plaintiff", "defendant"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Hear the civil claim at first instance. Focus on pleadings, admissible evidence, the civil burden, liability and relief. There is no judgment below or appeal to allow.",
  },
  "magistrates-civil": {
    forum: "Chief Magistrate’s Court",
    stage: "Civil suit at first instance",
    roles: ["plaintiff", "defendant"],
    presider: "Chief Magistrate",
    address: "May it please Your Worship",
    procedure: "Hear a first-instance civil claim within the court's subject-matter and monetary jurisdiction. Keep any valuation or damages claim modest. Test the pleaded claim, evidence, civil burden and available relief.",
  },
  "magistrates-criminal": {
    forum: "Chief Magistrate’s Court",
    stage: "Criminal trial at first instance",
    roles: ["prosecution", "accused"],
    presider: "Chief Magistrate",
    address: "May it please Your Worship",
    procedure: "Hear a non-capital criminal charge within the court's jurisdiction. The prosecution opens and must prove the elements beyond reasonable doubt. Test admissibility, credibility and reasonable doubt. The proper finding is conviction or acquittal on the charge.",
  },
  "high-court-criminal": {
    forum: "High Court of Uganda",
    stage: "Criminal trial at first instance",
    roles: ["prosecution", "accused"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Hear the charge at first instance on the supplied evidence. The prosecution bears the burden beyond reasonable doubt. Test elements, reliability and any defence before deciding guilt on the charge.",
  },
  "constitutional-petition": {
    forum: "Constitutional Court of Uganda",
    stage: "Constitutional petition",
    roles: ["petitioner", "respondent"],
    presider: "constitutional justice",
    address: "May it please this Honourable Court",
    procedure: "Hear an original Article 137 petition raising a genuine issue of constitutional interpretation. Test jurisdiction, interpretation, justification and constitutional relief. Do not give it a lower-court judgment or rehear an ordinary damages claim as an appeal.",
  },
  "high-court-application": {
    forum: "High Court of Uganda",
    stage: "Interlocutory application",
    roles: ["applicant", "respondent"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Hear an application for interim relief in a pending civil suit. Identify the underlying claim, urgency, evidence and interim order sought without deciding the merits prematurely.",
  },
  "high-court-judicial-review": {
    forum: "High Court of Uganda",
    stage: "Judicial review application",
    roles: ["applicant", "respondent"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Review the legality, fairness or rationality of an administrative decision. Test the review grounds and available orders without rehearing the administrative merits as an appeal.",
  },
  "company-petition": {
    forum: "High Court of Uganda, Commercial Division",
    stage: "Companies Act petition",
    roles: ["petitioner", "respondent"],
    presider: "High Court judge",
    address: "May it please this Honourable Court",
    procedure: "Hear an original company petition. Test standing, the statutory ground, the disputed management conduct and the remedy available on this petition.",
  },
  "equal-opportunities-tribunal": {
    forum: "Equal Opportunities Commission Tribunal",
    stage: "Discrimination complaint",
    roles: ["complainant", "respondent"],
    presider: "tribunal chair",
    address: "May it please the Tribunal",
    procedure: "Hear an original complaint under the Equal Opportunities Commission Act. Test jurisdiction, the protected ground and factual comparison, justification and relief within the Tribunal's statutory powers. Use Tribunal and Chairperson in address and orders.",
  },
  "human-rights-tribunal": {
    forum: "Uganda Human Rights Commission Tribunal",
    stage: "Human rights complaint",
    roles: ["complainant", "respondent"],
    presider: "tribunal chair",
    address: "May it please the Tribunal",
    procedure: "Hear an original human rights complaint within the Commission's mandate. Test admissibility, attribution, proof and Article 53 relief. Keep pending court proceedings and other statutory limits in view. Use Tribunal and Chairperson in address and orders.",
  },
} as const;

export type ProceedingId = keyof typeof PROCEEDINGS;
export type PartyRole = (typeof PROCEEDINGS)[ProceedingId]["roles"][number];

export type MootProblem = {
  title: string;
  facts: string;
  issues: string[];
  side: PartyRole;
  proceeding?: ProceedingId;
  reference?: { id?: string; title: string; citation?: string; url?: string; kind: "inspired" | "uploaded" };
};

export const PROCEEDING_IDS = Object.keys(PROCEEDINGS) as ProceedingId[];

export function isProceedingId(value: unknown): value is ProceedingId {
  return typeof value === "string" && Object.hasOwn(PROCEEDINGS, value);
}

export function proceedingFor(problem?: Pick<MootProblem, "proceeding"> | null) {
  return PROCEEDINGS[isProceedingId(problem?.proceeding) ? problem.proceeding : "court-of-appeal"];
}

export function opposingRole(problem?: MootProblem | null): PartyRole {
  const [first, second] = proceedingFor(problem).roles;
  return problem?.side === second ? first : second;
}

export function hearingBody(problem?: MootProblem | null) {
  return proceedingFor(problem).roles[0] === "complainant" ? "tribunal" : "court";
}

export function proceedingContext(problem?: Pick<MootProblem, "proceeding">) {
  const { forum, stage, roles: [first, second], procedure, address } = proceedingFor(problem);
  return `Forum: ${forum}. Stage: ${stage}. The parties are the ${first} and the ${second}. The ${first} presents its case first. ${procedure} Formal opening, once per advocate on first appearance only: "${address}."`;
}
