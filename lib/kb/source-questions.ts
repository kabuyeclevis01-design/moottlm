/** Questions analogous to the disputes in the source judgments, not quotations from their hearings. */
const questions: Record<string, readonly string[]> = {
  "moot-dhawota": [
    "What comparator evidence would establish differential treatment rather than an isolated hiring decision?",
    "If systemic discrimination is not proved, what narrower remedy could the tribunal still grant?",
  ],
  "moot-buhio": [
    "Are the two health cadres genuinely comparable in duties and conditions?",
    "What justification, if any, explains the difference in pay or access to leadership?",
  ],
  "moot-lochoro": [
    "How should the detention log be weighed against the medical and witness evidence?",
    "What links the alleged unlawful detention or injury to the state respondent, and what relief follows?",
  ],
  "moot-kulabako": [
    "What makes the shareholder's complaint a personal wrong or a wrong to the company?",
    "What do the disputed minutes establish about authority for the transaction and available relief?",
  ],
  "moot-nakabugo": [
    "Who had authority to make the disputed company filing, and what evidence proves it?",
    "What correction can this forum order if the corporate record is inaccurate?",
  ],
  "moot-bijego": [
    "What evidence establishes the claimed land interest apart from possession alone?",
    "If this is an appeal, which finding below is said to be wrong and why?",
  ],
  "moot-sendegeya": [
    "Was occupation permitted, and what evidence shows when any permission ended?",
    "How should the documentary record be reconciled with the competing testimony?",
  ],
  "moot-kizito": [
    "How reliable is the identification evidence in light of the gap in the prosecution record?",
    "Could the remaining evidence sustain the finding under the burden applicable here?",
  ],
  "moot-mumbere": [
    "What does the evidence of possession prove about participation and intent?",
    "Has the alternative explanation been displaced to the required standard?",
  ],
  "moot-galiwango": [
    "Which deliveries were accepted, and which part of the claimed debt remains unproved?",
    "Who had authority to acknowledge liability on the defendant's behalf?",
  ],
  "moot-crystal": [
    "What evidence establishes performance of the disputed milestone?",
    "If termination was premature, which loss is proved and recoverable?",
  ],
  "tort-masembe": [
    "What warning and visibility evidence bears on each driver's duty of care?",
    "How would each party's contribution affect liability and damages?",
  ],
  "tort-gakumba": [
    "Who controlled the hazard, and what did that person know or ought they to have known?",
    "Would an adequate warning or lighting have prevented this injury?",
  ],
  "tort-kabiito": [
    "What treatment was required at the critical time, and what evidence shows it was delayed?",
    "Would timely intervention probably have changed the patient's outcome?",
  ],
  "tort-wangala": [
    "Which safeguard or training measure was required for the machinery used?",
    "How do negligence and any statutory compensation scheme affect the relief sought?",
  ],
  "tort-valley-view": [
    "Did the drainage works cause the loss of access, or did another condition contribute?",
    "What relief is available if the works were authorised but their effects were avoidable?",
  ],
  "tort-lutaya": [
    "What evidence establishes possession and the limits of any permission to enter?",
    "If interim relief is sought, what continuing harm requires protection before trial?",
  ],
  "case-1": [
    "What statutory power authorised the exclusion, and were its conditions met?",
    "How should the competing rights and public interest be weighed on these facts?",
  ],
  "case-2": [
    "What concrete harm is said to justify the restriction on publication?",
    "Was a less restrictive response available to the decision maker?",
  ],
  "case-4": [
    "Which procedural step in the amendment process is disputed, and what evidence proves compliance?",
    "If a defect is established, what relief is available in this forum?",
  ],
  "case-7": [
    "Do the circumstances form a complete chain pointing to guilt?",
    "What innocent explanation remains reasonably open on the evidence?",
  ],
  "case-8": [
    "Which losses were within the parties' reasonable contemplation when they contracted?",
    "What evidence separates foreseeable loss from a later independent cause?",
  ],
};

export function sourceQuestions(referenceId?: string): readonly string[] {
  return referenceId ? questions[referenceId] ?? [] : [];
}
