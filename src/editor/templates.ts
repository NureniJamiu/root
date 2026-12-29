/**
 * Starting points for a new document. Each is ordinary document content the
 * writer replaces; headings carry the structure, placeholders say what goes
 * under them.
 */

import type { JSONContent } from '@tiptap/core';

import { emptyDocument } from './links';
import { emptyDocumentStructure } from './structure';
import type { DocumentSection, DocumentStructure } from './structure';

export interface BuiltTemplate {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
}

export interface DocumentTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly academic?: true;
  readonly content: () => JSONContent;
  readonly build: () => BuiltTemplate;
}

const h = (level: 1 | 2 | 3, text: string, id?: string): JSONContent => ({
  type: 'heading',
  attrs: id ? { level, id } : { level },
  content: [{ type: 'text', text }],
});
const p = (text: string, id?: string): JSONContent => ({
  type: 'paragraph',
  ...(id ? { attrs: { id } } : {}),
  content: [{ type: 'text', text }],
});
const hint = (text: string, id?: string): JSONContent => ({
  type: 'paragraph',
  ...(id ? { attrs: { id } } : {}),
  content: [{ type: 'text', text, marks: [{ type: 'italic' }] }],
});
const todo = (...items: string[]): JSONContent => ({
  type: 'taskList',
  content: items.map((text) => ({
    type: 'taskItem',
    attrs: { checked: false },
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  })),
});
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content: [...content, { type: 'paragraph' }] });

function buildAcademicTemplate(
  templateId: string,
  defs: ReadonlyArray<{
    readonly section: Omit<DocumentSection, 'headingBlockId'>;
    readonly hintText: string;
  }>,
): BuiltTemplate {
  const sections: DocumentSection[] = [];
  const blocks: JSONContent[] = [];
  for (const { section, hintText } of defs) {
    const headingBlockId = `sec-${templateId}-${section.id}`;
    sections.push({ ...section, headingBlockId });
    const headingTitle = section.number ? `${section.number}: ${section.title}` : section.title;
    blocks.push(h(1, headingTitle, headingBlockId), hint(hintText, `${headingBlockId}-hint`));
  }
  blocks.push({ type: 'paragraph' });
  return {
    content: { type: 'doc', content: blocks },
    structure: {
      kind: 'academic',
      templateId,
      sections,
      regions: [],
      formattingProfileId: null,
    },
  };
}

export const DOCUMENT_TEMPLATES: readonly DocumentTemplate[] = [
  {
    id: 'blank',
    name: 'Blank document',
    description: 'Start from an empty page.',
    content: emptyDocument,
    build: () => ({ content: emptyDocument(), structure: emptyDocumentStructure() }),
  },
  {
    id: 'dissertation',
    name: 'Academic dissertation / thesis',
    description: 'Preliminary pages plus Chapters 1–5 anchored to your research stages.',
    academic: true,
    build: () =>
      buildAcademicTemplate('dissertation', [
        {
          section: { id: 'abstract', kind: 'preliminary', slot: 'abstract', title: 'Abstract', required: true },
          hintText: 'Summarize the research problem, methodology, key findings, and main conclusion (typically 150–300 words).',
        },
        {
          section: { id: 'acknowledgements', kind: 'preliminary', slot: 'acknowledgements', title: 'Acknowledgements', required: false },
          hintText: 'Optional acknowledgements of supervision, funding, or institutional support.',
        },
        {
          section: { id: 'ch1', kind: 'chapter', slot: 'introduction', number: 'Chapter 1', title: 'Introduction', required: true },
          hintText: 'Background, problem statement, research objectives, research questions, hypotheses, and significance.',
        },
        {
          section: {
            id: 'ch2',
            kind: 'chapter',
            slot: 'literature-review',
            number: 'Chapter 2',
            title: 'Literature Review & Conceptual Framework',
            required: true,
          },
          hintText: 'Thematic synthesis of accepted Evidence Library sources, contradictions, limitations, and conceptual variables.',
        },
        {
          section: { id: 'ch3', kind: 'chapter', slot: 'methodology', number: 'Chapter 3', title: 'Research Methodology', required: true },
          hintText: 'Research approach, design, population, sampling strategy, instruments, procedures, analysis techniques, and ethics.',
        },
        {
          section: {
            id: 'ch4',
            kind: 'chapter',
            slot: 'results-discussion',
            number: 'Chapter 4',
            title: 'Results, Interpretation & Discussion',
            required: true,
          },
          hintText: 'Empirical findings and their interpretation compared against verified literature.',
        },
        {
          section: {
            id: 'ch5',
            kind: 'chapter',
            slot: 'conclusion',
            number: 'Chapter 5',
            title: 'Summary, Conclusions & Recommendations',
            required: true,
          },
          hintText: 'Synthesis of conclusions, explicit study limitations, and recommendations for future work.',
        },
      ]),
    content() {
      return this.build().content;
    },
  },
  {
    id: 'empirical-paper',
    name: 'Empirical journal article',
    description: 'Abstract, Introduction, Related Work, Methodology, Results & Discussion.',
    academic: true,
    build: () =>
      buildAcademicTemplate('empirical-paper', [
        {
          section: { id: 'abstract', kind: 'preliminary', slot: 'abstract', title: 'Abstract', required: true },
          hintText: 'Concise summary of problem, method, findings, and contribution.',
        },
        {
          section: { id: 'sec1', kind: 'chapter', slot: 'introduction', number: '1', title: 'Introduction', required: true },
          hintText: 'Motivation, problem framing, research questions, and contributions.',
        },
        {
          section: { id: 'sec2', kind: 'chapter', slot: 'literature-review', number: '2', title: 'Related Work & Hypotheses', required: true },
          hintText: 'Prior literature from your Evidence Library, theoretical framing, and hypotheses.',
        },
        {
          section: { id: 'sec3', kind: 'chapter', slot: 'methodology', number: '3', title: 'Methodology', required: true },
          hintText: 'Design, participants/sample, instruments, variables, and analytical techniques.',
        },
        {
          section: { id: 'sec4', kind: 'chapter', slot: 'results-discussion', number: '4', title: 'Results & Discussion', required: true },
          hintText: 'Findings, comparison with prior studies, and interpretation.',
        },
        {
          section: { id: 'sec5', kind: 'chapter', slot: 'conclusion', number: '5', title: 'Conclusion & Limitations', required: true },
          hintText: 'Conclusions, limitations, and future directions.',
        },
      ]),
    content() {
      return this.build().content;
    },
  },
  {
    id: 'brief',
    name: 'Research brief',
    description: 'Question, findings, evidence and what to do next.',
    content: () =>
      doc(
        h(2, 'Question'),
        hint('What are you trying to find out, and why does it matter? Type @ to cite an idea from the canvas.'),
        h(2, 'Key findings'),
        hint('One short paragraph per finding. Drag a card in to show it here.'),
        h(2, 'Evidence'),
        hint('What supports each finding, and how strong is it?'),
        h(2, 'Open questions'),
        todo('First thing still unknown'),
        h(2, 'Conclusion'),
        hint('What you now believe, and what you would do next.'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'literature',
    name: 'Literature review',
    description: 'Themes across sources, gaps and where your work fits.',
    content: () =>
      doc(
        h(2, 'Scope'),
        hint('Which question, field and time span does this review cover?'),
        h(2, 'Themes'),
        h(3, 'Theme one'),
        hint('What the sources agree and disagree on.'),
        h(3, 'Theme two'),
        hint('What the sources agree and disagree on.'),
        h(2, 'Gaps'),
        hint('What nobody has answered yet.'),
        h(2, 'Sources'),
        hint('Author, year, title and a link for each source.'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'notes',
    name: 'Meeting or interview notes',
    description: 'Who, what was said, and follow-ups.',
    content: () =>
      doc(
        h(2, 'Who and when'),
        hint('People, date and context.'),
        h(2, 'Notes'),
        hint('What was said. Highlight text and choose Make idea to send a finding to the canvas.'),
        h(2, 'Follow-ups'),
        todo('Follow-up'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'informed-consent',
    name: 'Informed consent form',
    description: 'Participant information, study purpose, safeguards, confidentiality, and consent checklist.',
    content: () =>
      doc(
        h(1, 'Informed Consent Form: {{PROJECT_TITLE}}'),
        h(2, 'Study Information'),
        p('Principal Investigator: {{RESEARCHERS}}'),
        p('Institution: {{INSTITUTION}}'),
        p('Date: {{DATE}}'),
        h(2, 'Purpose of the Study'),
        hint('Describe what the study investigates, why participants are invited, and the main research objectives: {{OBJECTIVES}}.'),
        h(2, 'Study Procedures'),
        hint('Explain what participants will do, duration of involvement, and methods used: {{METHODS}}.'),
        h(2, 'Confidentiality & Data Protection'),
        hint('Notice: This template never stores participant identifiers (names, IDs, contact details) by default. All data collected will be de-identified and reported only in aggregate.'),
        h(2, 'Voluntary Participation'),
        hint('Participation is entirely voluntary. You may decline to answer any question or withdraw at any time without penalty.'),
        h(2, 'Consent Statements'),
        todo(
          'I confirm that I have read and understood the information for the above study.',
          'I understand that my participation is voluntary and that I am free to withdraw at any time.',
          'I understand that no personal identifying information will be shared or published.',
          'I agree to take part in the above study.',
        ),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'ethics-application',
    name: 'Ethics application summary',
    description: 'Summary of protocol, participant recruitment, ethical risks, mitigation, and data governance.',
    content: () =>
      doc(
        h(1, 'Ethics Application Summary: {{PROJECT_TITLE}}'),
        h(2, '1. Project Overview'),
        p('Project Title: {{PROJECT_TITLE}}'),
        p('Lead Researchers: {{RESEARCHERS}}'),
        p('Institution / Department: {{INSTITUTION}}'),
        p('Date of Application: {{DATE}}'),
        h(2, '2. Research Objectives & Rationale'),
        hint('Detail the scientific rationale and key objectives: {{OBJECTIVES}}.'),
        h(2, '3. Methodology & Participant Recruitment'),
        hint('Describe sampling strategy, target population, sample size rationale, and methodology: {{METHODS}}.'),
        h(2, '4. Ethical Considerations & Risk Assessment'),
        hint('Identify any physical, psychological, social, or legal risks to participants and outline safeguards.'),
        h(2, '5. Data Governance & PII Safeguards'),
        hint('Describe data storage, anonymization protocols, access controls, and retention schedule. Confirm participant identifiers will not be stored with research data.'),
        h(2, '6. Informed Consent & Debriefing'),
        hint('Specify the consent mechanism (written, oral, digital) and debriefing procedures.'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'conflict-of-interest',
    name: 'Conflict of interest statement',
    description: 'Financial, institutional, personal, and commercial disclosure statements for authors.',
    content: () =>
      doc(
        h(1, 'Conflict of Interest Statement: {{PROJECT_TITLE}}'),
        h(2, 'Investigator & Project Information'),
        p('Title: {{PROJECT_TITLE}}'),
        p('Authors / Investigators: {{RESEARCHERS}}'),
        p('Institution: {{INSTITUTION}}'),
        h(2, 'Financial Interests & Funding'),
        hint('Disclose grants, consultancies, honoraria, stock ownership, or patents related to the research. If none: "The authors declare that they have no relevant financial interests."'),
        h(2, 'Non-Financial & Institutional Interests'),
        hint('Disclose personal or professional affiliations, board memberships, or advocacy roles that could influence the work.'),
        h(2, 'Commercial & Industry Relationships'),
        hint('Disclose any direct or indirect corporate sponsorship or product provision.'),
        h(2, 'Author Declaration'),
        hint('Each author certifies that all competing interests have been fully declared and research objectivity maintained.'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
  {
    id: 'preregistration',
    name: 'Preregistration protocol (OSF-style)',
    description: 'OSF-style research plan: study design, hypotheses, sampling strategy, variables, and analysis plan.',
    content: () =>
      doc(
        h(1, 'Study Preregistration Protocol: {{PROJECT_TITLE}}'),
        h(2, '1. Study Information'),
        p('Title: {{PROJECT_TITLE}}'),
        p('Authors / Researchers: {{RESEARCHERS}}'),
        p('Affiliated Institution: {{INSTITUTION}}'),
        hint('Brief description of the study and theoretical rationale.'),
        h(3, 'Hypotheses'),
        hint('Specific, directional predictions for each research question: {{OBJECTIVES}}.'),
        h(2, '2. Design Plan'),
        hint('Study design (e.g. experimental, observational, longitudinal), blinding, and randomization: {{METHODS}}.'),
        h(2, '3. Sampling Plan'),
        hint('Target sample size, power analysis rationale, participant inclusion/exclusion criteria, and stopping rules.'),
        h(2, '4. Variables'),
        hint('Measured variables, manipulated conditions, and index or composite transformations.'),
        h(2, '5. Analysis Plan'),
        hint('Statistical models, inference criteria (alpha level, two-tailed), handling of missing data, and exclusion criteria.'),
      ),
    build() {
      return { content: this.content(), structure: emptyDocumentStructure() };
    },
  },
];

/* -------------------------------------------------------------------------- */
/* Project Metadata Substitution & PII Safeguards                             */
/* -------------------------------------------------------------------------- */

export interface ProjectMetadataForTemplate {
  readonly title?: string;
  readonly researchers?: readonly string[] | string;
  readonly institution?: string;
  readonly objectives?: readonly string[] | string;
  readonly methods?: string;
  readonly date?: string;
}

/**
 * Fills template content placeholders with project metadata fields (Issue #41).
 */
export function fillTemplateWithProjectMetadata(
  content: JSONContent,
  metadata: ProjectMetadataForTemplate,
): JSONContent {
  const title = metadata.title ?? '';
  const researchers =
    typeof metadata.researchers === 'string'
      ? metadata.researchers
      : (metadata.researchers?.join(', ') ?? '');
  const institution = metadata.institution ?? '';
  const objectives =
    typeof metadata.objectives === 'string'
      ? metadata.objectives
      : (metadata.objectives?.join('; ') ?? '');
  const methods = metadata.methods ?? '';
  const date = metadata.date ?? new Date().toISOString().slice(0, 10);

  const replacements: Record<string, string> = {
    '{{PROJECT_TITLE}}': title,
    '{{TITLE}}': title,
    '{{RESEARCHERS}}': researchers,
    '{{AUTHORS}}': researchers,
    '{{INSTITUTION}}': institution,
    '{{OBJECTIVES}}': objectives,
    '{{METHODS}}': methods,
    '{{DATE}}': date,
  };

  function substituteText(str: string): string {
    let out = str;
    for (const [key, val] of Object.entries(replacements)) {
      if (val) {
        out = out.replaceAll(key, val);
      }
    }
    return out;
  }

  function transformNode(node: JSONContent): JSONContent {
    const clone: JSONContent = { ...node };
    if (typeof clone.text === 'string') {
      clone.text = substituteText(clone.text);
    }
    if (Array.isArray(clone.content)) {
      clone.content = clone.content.map(transformNode);
    }
    return clone;
  }

  return transformNode(content);
}

export interface PiiDetectionWarning {
  readonly type: 'email' | 'phone' | 'ssn_or_id' | 'credit_card' | 'dob';
  readonly match: string;
  readonly message: string;
}

/**
 * Scans template or document content for potential participant identifiers (PII)
 * such as email addresses, phone numbers, government IDs, and credit cards.
 */
export function detectPotentialPii(content: JSONContent): PiiDetectionWarning[] {
  const texts: string[] = [];
  function collect(node: JSONContent): void {
    if (typeof node.text === 'string' && node.text.trim()) {
      texts.push(node.text);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) collect(child);
    }
  }
  collect(content);
  const fullText = texts.join(' ');
  const warnings: PiiDetectionWarning[] = [];

  const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  let m: RegExpExecArray | null;
  while ((m = emailRegex.exec(fullText)) !== null) {
    warnings.push({
      type: 'email',
      match: m[0],
      message: `Potential participant email address detected: "${m[0]}". Ensure participant contact information is not stored in template content.`,
    });
  }

  const phoneRegex = /\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g;
  while ((m = phoneRegex.exec(fullText)) !== null) {
    warnings.push({
      type: 'phone',
      match: m[0],
      message: `Potential phone number detected: "${m[0]}". Participant direct contact numbers should be kept in a secure enrollment key, not the document.`,
    });
  }

  const ssnRegex = /\b\d{3}-\d{2}-\d{4}\b/g;
  while ((m = ssnRegex.exec(fullText)) !== null) {
    warnings.push({
      type: 'ssn_or_id',
      match: m[0],
      message: `Potential national ID / SSN detected: "${m[0]}". Never store government identifiers in research document templates.`,
    });
  }

  const ccRegex = /\b(?:\d{4}[-\s]?){3}\d{4}\b/g;
  while ((m = ccRegex.exec(fullText)) !== null) {
    warnings.push({
      type: 'credit_card',
      match: m[0],
      message: `Potential credit card number detected: "${m[0]}". Financial payment data must never be stored in research document templates.`,
    });
  }

  const dobRegex = /\b(?:DOB|date of birth|birthdate)\s*[:=]\s*\S+/gi;
  while ((m = dobRegex.exec(fullText)) !== null) {
    warnings.push({
      type: 'dob',
      match: m[0],
      message: `Potential participant date of birth detected: "${m[0]}". Use age groups instead of specific dates of birth to preserve anonymity.`,
    });
  }

  return warnings;
}

