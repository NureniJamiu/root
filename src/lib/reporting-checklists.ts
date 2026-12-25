/**
 * Data-driven reporting-standard checklists for research manuscripts and submission packages.
 *
 * Implements authoritative guideline checklists:
 * - CONSORT 2010 (Consolidated Standards of Reporting Trials - randomized trials)
 * - STROBE 2007 (Strengthening the Reporting of Observational Studies in Epidemiology - cohort/case-control/cross-sectional)
 * - PRISMA 2020 (Preferred Reporting Items for Systematic Reviews and Meta-Analyses)
 * - COREQ 2007 (Consolidated Criteria for Reporting Qualitative Research - interviews and focus groups)
 * - Quantitative & Qualitative baseline checklists for general empirical designs
 *
 * Provides:
 * - Deterministic checklist template resolution based on study design and research paradigm.
 * - Per-item status tracking (todo / addressed / not-applicable), notes, and manuscript links.
 * - Gap analysis, completion metrics, and submission package markdown/JSON export.
 *
 * Free of external dependencies and AI judgment.
 */

export type ReportingStandardId =
  | 'consort'
  | 'strobe'
  | 'prisma'
  | 'coreq'
  | 'quantitative-baseline'
  | 'qualitative-baseline';

export type ChecklistItemStatus = 'todo' | 'addressed' | 'not-applicable';

export interface ChecklistItemTemplate {
  readonly id: string;
  readonly standard: ReportingStandardId;
  readonly section: string; // e.g. "Title & Abstract", "Introduction", "Methods"
  readonly itemNumber: string; // e.g. "1a", "6b", "23"
  readonly topic: string;
  readonly description: string;
  readonly essential: boolean;
}

export interface ReportingChecklistTemplate {
  readonly id: ReportingStandardId;
  readonly name: string;
  readonly version: string;
  readonly reference: string;
  readonly applicableDesigns: readonly string[];
  readonly items: readonly ChecklistItemTemplate[];
}

export interface ChecklistItemState {
  readonly status: ChecklistItemStatus;
  readonly notes?: string;
  readonly manuscriptSection?: string;
  readonly linkedEvidenceIds?: readonly string[];
}

export interface ChecklistEvaluation {
  readonly standard: ReportingStandardId;
  readonly standardName: string;
  readonly totalItems: number;
  readonly addressedCount: number;
  readonly notApplicableCount: number;
  readonly todoCount: number;
  readonly completionPercentage: number; // addressed / (total - notApplicable) * 100
  readonly isComplete: boolean;
  readonly gaps: ReadonlyArray<{
    readonly id: string;
    readonly itemNumber: string;
    readonly topic: string;
    readonly section: string;
    readonly essential: boolean;
  }>;
}

/* -------------------------------------------------------------------------- */
/* Checklist Definitions                                                      */
/* -------------------------------------------------------------------------- */

export const CONSORT_CHECKLIST: ReportingChecklistTemplate = {
  id: 'consort',
  name: 'CONSORT 2010 Statement',
  version: '2010',
  reference: 'Schulz, K. F., et al. (2010). CONSORT 2010 statement: updated guidelines for reporting parallel group randomised trials. BMJ, 340, c332.',
  applicableDesigns: ['experimental'],
  items: [
    {
      id: 'consort-1a',
      standard: 'consort',
      section: 'Title & Abstract',
      itemNumber: '1a',
      topic: 'Title identification',
      description: 'Identification as a randomised trial in the title.',
      essential: true,
    },
    {
      id: 'consort-1b',
      standard: 'consort',
      section: 'Title & Abstract',
      itemNumber: '1b',
      topic: 'Structured abstract',
      description: 'Structured summary of trial design, methods, results, and conclusions.',
      essential: true,
    },
    {
      id: 'consort-2a',
      standard: 'consort',
      section: 'Introduction',
      itemNumber: '2a',
      topic: 'Background and rationale',
      description: 'Scientific background and explanation of rationale.',
      essential: true,
    },
    {
      id: 'consort-2b',
      standard: 'consort',
      section: 'Introduction',
      itemNumber: '2b',
      topic: 'Specific objectives',
      description: 'Specific objectives or hypotheses.',
      essential: true,
    },
    {
      id: 'consort-3a',
      standard: 'consort',
      section: 'Methods - Trial Design',
      itemNumber: '3a',
      topic: 'Trial design description',
      description: 'Description of trial design (such as parallel, factorial) including allocation ratio.',
      essential: true,
    },
    {
      id: 'consort-4a',
      standard: 'consort',
      section: 'Methods - Participants',
      itemNumber: '4a',
      topic: 'Eligibility criteria',
      description: 'Eligibility criteria for participants and settings/locations where data were collected.',
      essential: true,
    },
    {
      id: 'consort-5',
      standard: 'consort',
      section: 'Methods - Interventions',
      itemNumber: '5',
      topic: 'Interventions details',
      description: 'Interventions for each group with sufficient detail to allow replication.',
      essential: true,
    },
    {
      id: 'consort-6a',
      standard: 'consort',
      section: 'Methods - Outcomes',
      itemNumber: '6a',
      topic: 'Primary and secondary outcomes',
      description: 'Completely defined pre-specified primary and secondary outcome measures.',
      essential: true,
    },
    {
      id: 'consort-7a',
      standard: 'consort',
      section: 'Methods - Sample Size',
      itemNumber: '7a',
      topic: 'Sample size determination',
      description: 'How sample size was determined (power calculation parameters and attrition).',
      essential: true,
    },
    {
      id: 'consort-8a',
      standard: 'consort',
      section: 'Methods - Randomisation',
      itemNumber: '8a',
      topic: 'Sequence generation',
      description: 'Method used to generate the random allocation sequence.',
      essential: true,
    },
    {
      id: 'consort-9',
      standard: 'consort',
      section: 'Methods - Randomisation',
      itemNumber: '9',
      topic: 'Allocation concealment mechanism',
      description: 'Mechanism used to implement the random allocation sequence (e.g., central or sealed envelopes).',
      essential: true,
    },
    {
      id: 'consort-11a',
      standard: 'consort',
      section: 'Methods - Blinding',
      itemNumber: '11a',
      topic: 'Blinding procedure',
      description: 'Who was blinded after assignment to interventions (participants, providers, outcome assessors).',
      essential: false,
    },
    {
      id: 'consort-12a',
      standard: 'consort',
      section: 'Methods - Statistical Methods',
      itemNumber: '12a',
      topic: 'Statistical comparisons',
      description: 'Statistical methods used to compare groups for primary and secondary outcomes.',
      essential: true,
    },
    {
      id: 'consort-13a',
      standard: 'consort',
      section: 'Results - Participant Flow',
      itemNumber: '13a',
      topic: 'Participant flow diagram',
      description: 'For each group, numbers randomly assigned, received intervention, and analysed for primary outcome.',
      essential: true,
    },
    {
      id: 'consort-19',
      standard: 'consort',
      section: 'Results - Harms',
      itemNumber: '19',
      topic: 'Harms and adverse events',
      description: 'All important harms or unintended effects in each group.',
      essential: true,
    },
  ],
};

export const STROBE_CHECKLIST: ReportingChecklistTemplate = {
  id: 'strobe',
  name: 'STROBE Statement',
  version: '2007',
  reference: 'von Elm, E., et al. (2007). The Strengthening the Reporting of Observational Studies in Epidemiology (STROBE) statement. Lancet, 370(9596), 1453-1457.',
  applicableDesigns: ['correlational', 'descriptive', 'survey', 'quasi-experimental', 'case-study'],
  items: [
    {
      id: 'strobe-1a',
      standard: 'strobe',
      section: 'Title & Abstract',
      itemNumber: '1a',
      topic: 'Study design in title',
      description: 'Indicate the study design with a commonly used term in the title or abstract.',
      essential: true,
    },
    {
      id: 'strobe-2',
      standard: 'strobe',
      section: 'Introduction',
      itemNumber: '2',
      topic: 'Background and rationale',
      description: 'Explain the scientific background and rationale for the investigation.',
      essential: true,
    },
    {
      id: 'strobe-4',
      standard: 'strobe',
      section: 'Methods - Study Design',
      itemNumber: '4',
      topic: 'Key design elements',
      description: 'Present key elements of study design early in the paper.',
      essential: true,
    },
    {
      id: 'strobe-6a',
      standard: 'strobe',
      section: 'Methods - Participants',
      itemNumber: '6a',
      topic: 'Participant selection',
      description: 'Give eligibility criteria and sources and methods of selection of participants.',
      essential: true,
    },
    {
      id: 'strobe-7',
      standard: 'strobe',
      section: 'Methods - Variables',
      itemNumber: '7',
      topic: 'Variables and definitions',
      description: 'Clearly define all outcomes, exposures, predictors, potential confounders, and effect modifiers.',
      essential: true,
    },
    {
      id: 'strobe-8',
      standard: 'strobe',
      section: 'Methods - Measurement',
      itemNumber: '8',
      topic: 'Data sources and measurement',
      description: 'For each variable of interest, give sources of data and details of methods of assessment.',
      essential: true,
    },
    {
      id: 'strobe-9',
      standard: 'strobe',
      section: 'Methods - Bias',
      itemNumber: '9',
      topic: 'Addressing bias',
      description: 'Describe any efforts to address potential sources of bias.',
      essential: true,
    },
    {
      id: 'strobe-10',
      standard: 'strobe',
      section: 'Methods - Study Size',
      itemNumber: '10',
      topic: 'Study size explanation',
      description: 'Explain how the study size was arrived at.',
      essential: true,
    },
    {
      id: 'strobe-12a',
      standard: 'strobe',
      section: 'Methods - Statistical Methods',
      itemNumber: '12a',
      topic: 'Statistical methods',
      description: 'Describe all statistical methods, including those used to control for confounding.',
      essential: true,
    },
    {
      id: 'strobe-13a',
      standard: 'strobe',
      section: 'Results - Participants',
      itemNumber: '13a',
      topic: 'Participant numbers',
      description: 'Report numbers of individuals at each stage of study (e.g. eligible, examined, analysed).',
      essential: true,
    },
    {
      id: 'strobe-19',
      standard: 'strobe',
      section: 'Discussion - Limitations',
      itemNumber: '19',
      topic: 'Study limitations',
      description: 'Discuss limitations of the study, taking into account sources of potential bias or imprecision.',
      essential: true,
    },
  ],
};

export const PRISMA_CHECKLIST: ReportingChecklistTemplate = {
  id: 'prisma',
  name: 'PRISMA 2020 Statement',
  version: '2020',
  reference: 'Page, M. J., et al. (2021). The PRISMA 2020 statement: an updated guideline for reporting systematic reviews. BMJ, 372, n71.',
  applicableDesigns: ['systematic-review', 'meta-analysis'],
  items: [
    {
      id: 'prisma-1',
      standard: 'prisma',
      section: 'Title',
      itemNumber: '1',
      topic: 'Title review identification',
      description: 'Identify the report as a systematic review.',
      essential: true,
    },
    {
      id: 'prisma-5',
      standard: 'prisma',
      section: 'Methods - Eligibility',
      itemNumber: '5',
      topic: 'Eligibility criteria',
      description: 'Specify inclusion and exclusion criteria and how studies were grouped for synthesis.',
      essential: true,
    },
    {
      id: 'prisma-6',
      standard: 'prisma',
      section: 'Methods - Information Sources',
      itemNumber: '6',
      topic: 'Information sources',
      description: 'Specify all databases, registers, and other sources searched and dates of coverage.',
      essential: true,
    },
    {
      id: 'prisma-7',
      standard: 'prisma',
      section: 'Methods - Search Strategy',
      itemNumber: '7',
      topic: 'Full search strategy',
      description: 'Present the full search strategy for at least one major database, including filters used.',
      essential: true,
    },
    {
      id: 'prisma-8',
      standard: 'prisma',
      section: 'Methods - Selection Process',
      itemNumber: '8',
      topic: 'Screening process',
      description: 'Specify methods used to decide whether a study met eligibility criteria, including screening tools.',
      essential: true,
    },
    {
      id: 'prisma-16a',
      standard: 'prisma',
      section: 'Results - Study Selection',
      itemNumber: '16a',
      topic: 'PRISMA flow diagram',
      description: 'Describe results of the search and selection process using a flow diagram (identified, screened, excluded, included).',
      essential: true,
    },
    {
      id: 'prisma-24a',
      standard: 'prisma',
      section: 'Other Information',
      itemNumber: '24a',
      topic: 'Registration and protocol',
      description: 'Provide registration information (e.g. PROSPERO) and protocol availability.',
      essential: true,
    },
  ],
};

export const COREQ_CHECKLIST: ReportingChecklistTemplate = {
  id: 'coreq',
  name: 'COREQ 32-Item Checklist',
  version: '2007',
  reference: 'Tong, A., Sainsbury, P., & Craig, J. (2007). Consolidated criteria for reporting qualitative research (COREQ). International Journal for Quality in Health Care, 19(6), 349-357.',
  applicableDesigns: ['phenomenological', 'grounded-theory', 'ethnographic'],
  items: [
    {
      id: 'coreq-1',
      standard: 'coreq',
      section: 'Domain 1: Research Team & Reflexivity',
      itemNumber: '1',
      topic: 'Interviewer/facilitator',
      description: 'Which authors conducted the interview or focus group?',
      essential: true,
    },
    {
      id: 'coreq-4',
      standard: 'coreq',
      section: 'Domain 1: Research Team & Reflexivity',
      itemNumber: '4',
      topic: 'Researcher reflexivity and bias',
      description: 'What characteristics were reported about the interviewer (e.g. assumptions, relationship with participants)?',
      essential: true,
    },
    {
      id: 'coreq-9',
      standard: 'coreq',
      section: 'Domain 2: Study Design',
      itemNumber: '9',
      topic: 'Methodological orientation',
      description: 'Methodological orientation and theory stated (e.g. grounded theory, phenomenology, ethnography).',
      essential: true,
    },
    {
      id: 'coreq-10',
      standard: 'coreq',
      section: 'Domain 2: Study Design',
      itemNumber: '10',
      topic: 'Sampling strategy',
      description: 'How participants were selected (purposive, convenience, snowball).',
      essential: true,
    },
    {
      id: 'coreq-17',
      standard: 'coreq',
      section: 'Domain 2: Study Design',
      itemNumber: '17',
      topic: 'Interview guide & pilot',
      description: 'Questions, prompts or topic guides provided; pilot testing described.',
      essential: true,
    },
    {
      id: 'coreq-24',
      standard: 'coreq',
      section: 'Domain 3: Analysis & Findings',
      itemNumber: '24',
      topic: 'Data coding and coder count',
      description: 'How many data coders coded the data and how consensus was reached.',
      essential: true,
    },
    {
      id: 'coreq-26',
      standard: 'coreq',
      section: 'Domain 3: Analysis & Findings',
      itemNumber: '26',
      topic: 'Software used',
      description: 'What software (if any) was used to manage data.',
      essential: false,
    },
    {
      id: 'coreq-29',
      standard: 'coreq',
      section: 'Domain 3: Analysis & Findings',
      itemNumber: '29',
      topic: 'Quotations presented',
      description: 'Participant quotations presented to illustrate themes; participant identifiers protected.',
      essential: true,
    },
  ],
};

export const QUANTITATIVE_BASELINE_CHECKLIST: ReportingChecklistTemplate = {
  id: 'quantitative-baseline',
  name: 'Quantitative Empirical Baseline',
  version: '1.0',
  reference: 'Root Research Studio Methodological Reporting Standards.',
  applicableDesigns: ['quantitative'],
  items: [
    {
      id: 'quant-1',
      standard: 'quantitative-baseline',
      section: 'Framing',
      itemNumber: 'Q1',
      topic: 'Research questions and hypotheses',
      description: 'Explicit statement of testable hypotheses or operationalised questions.',
      essential: true,
    },
    {
      id: 'quant-2',
      standard: 'quantitative-baseline',
      section: 'Methodology',
      itemNumber: 'Q2',
      topic: 'Sample and statistical power',
      description: 'Target sample size justified with power calculation or precision target.',
      essential: true,
    },
    {
      id: 'quant-3',
      standard: 'quantitative-baseline',
      section: 'Methodology',
      itemNumber: 'Q3',
      topic: 'Instrument validity and reliability',
      description: 'Psychometric or calibration properties of measuring instruments documented.',
      essential: true,
    },
    {
      id: 'quant-4',
      standard: 'quantitative-baseline',
      section: 'Analysis',
      itemNumber: 'Q4',
      topic: 'Statistical assumptions and effect sizes',
      description: 'Verification of statistical assumptions and reporting of effect sizes with confidence intervals.',
      essential: true,
    },
  ],
};

export const QUALITATIVE_BASELINE_CHECKLIST: ReportingChecklistTemplate = {
  id: 'qualitative-baseline',
  name: 'Qualitative Inquiry Baseline',
  version: '1.0',
  reference: 'Root Research Studio Methodological Reporting Standards.',
  applicableDesigns: ['qualitative'],
  items: [
    {
      id: 'qual-1',
      standard: 'qualitative-baseline',
      section: 'Framing',
      itemNumber: 'QL1',
      topic: 'Inquiry paradigm and epistemological stance',
      description: 'Clear statement of qualitative tradition and philosophical underpinning.',
      essential: true,
    },
    {
      id: 'qual-2',
      standard: 'qualitative-baseline',
      section: 'Methods',
      itemNumber: 'QL2',
      topic: 'Sampling and data saturation',
      description: 'Rationale for participant selection and criteria for reaching thematic/data saturation.',
      essential: true,
    },
    {
      id: 'qual-3',
      standard: 'qualitative-baseline',
      section: 'Findings',
      itemNumber: 'QL3',
      topic: 'Trustworthiness and audit trail',
      description: 'Methods used to establish credibility, transferability, dependability and confirmability.',
      essential: true,
    },
  ],
};

export const ALL_CHECKLIST_TEMPLATES: readonly ReportingChecklistTemplate[] = [
  CONSORT_CHECKLIST,
  STROBE_CHECKLIST,
  PRISMA_CHECKLIST,
  COREQ_CHECKLIST,
  QUANTITATIVE_BASELINE_CHECKLIST,
  QUALITATIVE_BASELINE_CHECKLIST,
];

/* -------------------------------------------------------------------------- */
/* Checklist Matching & Evaluation                                            */
/* -------------------------------------------------------------------------- */

/**
 * Determine the most appropriate reporting standard checklist based on study design and paradigm.
 */
export function resolveChecklistForDesign(
  designCategory?: string,
  paradigm?: string,
): ReportingChecklistTemplate {
  if (designCategory === 'experimental') return CONSORT_CHECKLIST;

  if (designCategory === 'phenomenological' || designCategory === 'grounded-theory' || designCategory === 'ethnographic') {
    return COREQ_CHECKLIST;
  }

  if (
    designCategory === 'correlational' ||
    designCategory === 'descriptive' ||
    designCategory === 'survey' ||
    designCategory === 'quasi-experimental' ||
    designCategory === 'case-study'
  ) {
    return STROBE_CHECKLIST;
  }

  if (designCategory === 'systematic-review' || designCategory === 'meta-analysis') {
    return PRISMA_CHECKLIST;
  }

  if (paradigm === 'qualitative') return QUALITATIVE_BASELINE_CHECKLIST;
  return QUANTITATIVE_BASELINE_CHECKLIST;
}

/**
 * Evaluate checklist completion, percentage, and outstanding gaps.
 */
export function evaluateChecklistCompletion(
  template: ReportingChecklistTemplate,
  states: Readonly<Record<string, ChecklistItemState>>,
): ChecklistEvaluation {
  let addressed = 0;
  let notApplicable = 0;
  let todo = 0;
  const gaps: Array<{
    id: string;
    itemNumber: string;
    topic: string;
    section: string;
    essential: boolean;
  }> = [];

  for (const item of template.items) {
    const state = states[item.id]?.status ?? 'todo';
    if (state === 'addressed') {
      addressed++;
    } else if (state === 'not-applicable') {
      notApplicable++;
    } else {
      todo++;
      gaps.push({
        id: item.id,
        itemNumber: item.itemNumber,
        topic: item.topic,
        section: item.section,
        essential: item.essential,
      });
    }
  }

  const denominator = template.items.length - notApplicable;
  const completionPercentage = denominator > 0 ? Math.round((addressed / denominator) * 100) : 100;
  const isComplete = gaps.length === 0;

  return {
    standard: template.id,
    standardName: template.name,
    totalItems: template.items.length,
    addressedCount: addressed,
    notApplicableCount: notApplicable,
    todoCount: todo,
    completionPercentage,
    isComplete,
    gaps,
  };
}

/* -------------------------------------------------------------------------- */
/* Checklist Export                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Format a completed or in-progress checklist as clean Markdown for inclusion in a manuscript submission package.
 */
export function exportChecklistAsMarkdown(
  template: ReportingChecklistTemplate,
  states: Readonly<Record<string, ChecklistItemState>>,
  projectTitle: string,
): string {
  const evalResult = evaluateChecklistCompletion(template, states);
  const lines: string[] = [
    `# Reporting Standard Checklist: ${template.name}`,
    `**Project:** ${projectTitle}`,
    `**Reference:** ${template.reference}`,
    `**Completion:** ${evalResult.completionPercentage}% (${evalResult.addressedCount}/${evalResult.totalItems - evalResult.notApplicableCount} applicable items addressed)`,
    '',
    '| Item # | Section | Topic | Status | Manuscript Location / Notes |',
    '| :--- | :--- | :--- | :--- | :--- |',
  ];

  for (const item of template.items) {
    const itemState = states[item.id];
    const status = itemState?.status ?? 'todo';
    const statusLabel =
      status === 'addressed' ? '✓ Addressed' : status === 'not-applicable' ? 'N/A' : '⚠ To Do';
    const location = itemState?.manuscriptSection ?? '';
    const note = itemState?.notes ? ` (${itemState.notes})` : '';
    const detail = `${location}${note}`.trim() || '—';

    lines.push(
      `| ${item.itemNumber} | ${item.section} | ${item.topic} | ${statusLabel} | ${detail} |`,
    );
  }

  if (evalResult.gaps.length > 0) {
    lines.push('');
    lines.push('## Outstanding Checklist Gaps');
    for (const gap of evalResult.gaps) {
      lines.push(`- **Item ${gap.itemNumber} (${gap.section})**: ${gap.topic}${gap.essential ? ' *(Essential)*' : ''}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
