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
];
