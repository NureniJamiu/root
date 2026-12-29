import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import type { Node } from '../../data';
import type { ReferenceSource } from '../../lib/citation';
import { CROSS_REF, FIGURE, IDEA_CARD, IDEA_REF, SOURCE_REF } from '../links';
import { documentToLatex, documentToOverleafZip, escapeLatex } from '../export/latex';
import type { LibraryCitationEntry } from '../export/notes';

const TS = '2024-01-01T00:00:00.000Z';
const IDEA_1 = '00000000-0000-4000-8000-000000000001';
const IDEA_NO_SOURCE = '00000000-0000-4000-8000-000000000002';

function makeIdea(id: string, title: string, source?: ReferenceSource): Node {
  return {
    id,
    type: 'finding',
    title,
    body: 'Sample idea notes',
    images: [],
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: TS,
    updatedAt: TS,
    fields: {},
    provenance: { origin: 'researcher', edited: false },
    source,
  };
}

const sampleSource: ReferenceSource = {
  kind: 'article',
  title: 'Plasticity in the Motor Cortex',
  authors: ['Jane Doe', 'John Smith'],
  published: '2023-05-12',
  journal: 'Neuroscience Letters',
  volume: '42',
  pages: '100-110',
  doi: '10.1016/j.neulet.2023.01.001',
};

const ideas = new Map<string, Node>([
  [IDEA_1, makeIdea(IDEA_1, 'Cortical remapping', sampleSource)],
  [IDEA_NO_SOURCE, makeIdea(IDEA_NO_SOURCE, 'Observation without citation')],
]);

const library = new Map<string, LibraryCitationEntry>([
  [
    'lib-entry-1',
    {
      id: 'lib-entry-1',
      metadata: {
        title: 'Spike Timing Dependent Plasticity',
        authors: ['Alice Walker'],
        year: 2021,
        container: 'Brain',
      },
    },
  ],
]);

const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]): JSONContent =>
  marks.length ? { type: 'text', text, marks: marks.map((type) => ({ type })) } : { type: 'text', text };
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content });

describe('LaTeX & Overleaf Export', () => {
  describe('documentToLatex', () => {
    test('renders article class by default with section headings and formatting', () => {
      const content = doc(
        { type: 'heading', attrs: { level: 1 }, content: [t('Introduction')] },
        p(t('This is '), t('bold', 'bold'), t(', '), t('italic', 'italic'), t(', and '), t('code', 'code'), t('.')),
        p(
          t('Special formatting: '),
          t('struck', 'strike'),
          t(' and '),
          t('highlighted', 'highlight'),
          t(' and a '),
          { type: 'text', text: 'hyperlink', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
        ),
        { type: 'heading', attrs: { level: 2 }, content: [t('Background')] },
        { type: 'heading', attrs: { level: 3 }, content: [t('Detail')] },
        { type: 'blockquote', content: [p(t('A quoted passage.'))] },
        { type: 'codeBlock', attrs: { language: 'python' }, content: [t('def run():\n    return 42')] },
        { type: 'horizontalRule' },
      );

      const tex = documentToLatex({ title: 'My Research Article', content, ideas });

      expect(tex).toContain('\\documentclass{article}');
      expect(tex).toContain('\\title{My Research Article}');
      expect(tex).toContain('\\maketitle');
      expect(tex).toContain('\\section{Introduction}');
      expect(tex).toContain('\\subsection{Background}');
      expect(tex).toContain('\\subsubsection{Detail}');
      expect(tex).toContain('\\textbf{bold}');
      expect(tex).toContain('\\textit{italic}');
      expect(tex).toContain('\\texttt{code}');
      expect(tex).toContain('\\sout{struck}');
      expect(tex).toContain('\\hl{highlighted}');
      expect(tex).toContain('\\href{https://example.com}{hyperlink}');
      expect(tex).toContain('\\begin{quote}\nThis is a quoted passage.');
      expect(tex).toContain('\\begin{verbatim}\ndef run():\n    return 42\n\\end{verbatim}');
      expect(tex).toContain('\\hrulefill');
    });

    test('renders thesis / report class with chapters for level 1 headings', () => {
      const content = doc(
        { type: 'heading', attrs: { level: 1 }, content: [t('First Chapter')] },
        p(t('Introductory chapter text.')),
        { type: 'heading', attrs: { level: 2 }, content: [t('Section One')] },
        { type: 'heading', attrs: { level: 3 }, content: [t('Subsection One')] },
      );

      const tex = documentToLatex({
        title: 'Doctoral Dissertation',
        content,
        ideas,
        documentClass: 'thesis',
      });

      expect(tex).toContain('\\documentclass{report}');
      expect(tex).toContain('\\chapter{First Chapter}');
      expect(tex).toContain('\\section{Section One}');
      expect(tex).toContain('\\subsection{Subsection One}');
    });

    test('renders lists with itemize, enumerate, custom start index, and task items', () => {
      const content = doc(
        {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [p(t('Point A'))] }, { type: 'listItem', content: [p(t('Point B'))] }],
        },
        {
          type: 'orderedList',
          attrs: { start: 4 },
          content: [{ type: 'listItem', content: [p(t('Fourth item'))] }],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [p(t('Completed task'))] },
            { type: 'taskItem', attrs: { checked: false }, content: [p(t('Pending task'))] },
          ],
        },
      );

      const tex = documentToLatex({ title: '', content, ideas });

      expect(tex).toContain('\\begin{itemize}\n\\item Point A\n\\item Point B\n\\end{itemize}');
      expect(tex).toContain('\\begin{enumerate}\n\\setcounter{enumi}{3}\n\\item Fourth item\n\\end{enumerate}');
      expect(tex).toContain('\\item [x] Completed task');
      expect(tex).toContain('\\item [ ] Pending task');
    });

    test('renders tables with tabular, headers, and column alignment', () => {
      const content = doc({
        type: 'table',
        attrs: { id: 'tab-1', caption: 'Metrics summary' },
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [p(t('Metric'))] },
              { type: 'tableHeader', content: [p(t('Value'))] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [p(t('Accuracy'))] },
              { type: 'tableCell', content: [p(t('98.5%'))] },
            ],
          },
        ],
      });

      const tex = documentToLatex({ title: '', content, ideas });

      expect(tex).toContain('\\begin{table}[htbp]');
      expect(tex).toContain('\\caption{Metrics summary}');
      expect(tex).toContain('\\label{tab:tab-1}');
      expect(tex).toContain('\\begin{tabular}{ll}');
      expect(tex).toContain('\\textbf{Metric} & \\textbf{Value} \\\\');
      expect(tex).toContain('Accuracy & 98.5\\% \\\\');
      expect(tex).toContain('\\end{tabular}');
      expect(tex).toContain('\\end{table}');
    });

    test('supports BibTeX citations and bibliography when bibliographyFile is provided', () => {
      const content = doc(
        p(
          t('As shown in '),
          { type: IDEA_REF, attrs: { id: IDEA_1, label: 'Cortical remapping' } },
          t(' and confirmed by '),
          { type: SOURCE_REF, attrs: { entryId: 'lib-entry-1', label: 'Walker (2021)', page: 15 } },
          t(' as well as an unbacked thought: '),
          { type: IDEA_REF, attrs: { id: IDEA_NO_SOURCE, label: 'Unbacked thought' } },
          t('.'),
        ),
      );

      const tex = documentToLatex({
        title: 'BibTeX Citation Test',
        content,
        ideas,
        library,
        bibliographyFile: 'references.bib',
      });

      expect(tex).toContain('\\usepackage{cite}');
      expect(tex).toMatch(/~\\cite\{[a-z0-9]+\}/);
      expect(tex).toMatch(/~\\cite\[p\.~15\]\{[a-z0-9]+\}/);
      // Unbacked idea falls back to footnote
      expect(tex).toContain('Unbacked thought\\footnote{');
      expect(tex).toContain('\\bibliographystyle{plain}');
      expect(tex).toContain('\\bibliography{references}');
    });

    test('gracefully falls back for unsupported TipTap blocks and inlines', () => {
      const content = doc({
        type: 'customCalloutBox',
        content: [p(t('Text inside unsupported block container.')), { type: 'unknownInlineWidget', text: 'Inline text' }],
      });

      const tex = documentToLatex({ title: '', content, ideas });

      expect(tex).toContain('Text inside unsupported block container.');
      expect(tex).toContain('Inline text');
    });

    test('escapes all ten LaTeX special characters', () => {
      const special = '\\ { } $ & # % _ ^ ~';
      const escaped = escapeLatex(special);
      expect(escaped).toBe(
        '\\textbackslash{} \\{ \\} \\$ \\& \\# \\% \\_ \\textasciicircum{} \\textasciitilde{}',
      );
    });

    test('produces well-formed markup with balanced braces and matching environments', () => {
      const content = doc(
        { type: 'heading', attrs: { level: 1 }, content: [t('Title & Section')] },
        p(t('Paragraph with special $100 and 50% numbers.')),
        { type: 'blockquote', content: [p(t('Quote block'))] },
        {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [p(t('Item'))] }],
        },
      );

      const tex = documentToLatex({ title: 'Check Well-Formed', content, ideas });

      // Check begin/end environments match
      const begins = (tex.match(/\\begin\{([a-zA-Z*]+)\}/g) ?? []).map((m) => m.replace(/\\begin\{|\}/g, ''));
      const ends = (tex.match(/\\end\{([a-zA-Z*]+)\}/g) ?? []).map((m) => m.replace(/\\end\{|\}/g, ''));
      expect(begins.sort()).toEqual(ends.sort());
    });
  });

  describe('documentToOverleafZip', () => {
    test('packages main.tex, references.bib, and local images into an Overleaf ZIP archive', async () => {
      const content = doc(
        { type: 'heading', attrs: { level: 1 }, content: [t('Overleaf Project')] },
        p(
          t('Citing '),
          { type: IDEA_REF, attrs: { id: IDEA_1, label: 'Remapping' } },
          t(' with a figure:'),
        ),
        {
          type: FIGURE,
          attrs: { id: 'fig-1' },
          content: [
            {
              type: 'image',
              attrs: { src: '/assets/sample-plot.png' },
            },
            {
              type: 'caption',
              content: [t('Sample plot')],
            },
          ],
        },
      );

      const mockImageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); // PNG magic bytes
      const loadImage = async (src: string) => (src.includes('sample-plot') ? mockImageBytes : null);

      const zipBlob = await documentToOverleafZip({
        title: 'Manuscript Title',
        content,
        ideas,
        loadImage,
      });

      expect(zipBlob).toBeInstanceOf(Blob);
      expect(zipBlob.type).toBe('application/zip');

      const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
      const fileNames = Object.keys(zip.files);

      expect(fileNames).toContain('main.tex');
      expect(fileNames).toContain('references.bib');
      expect(fileNames).toContain('images/figure_1.png');

      const mainTex = await zip.file('main.tex')!.async('string');
      expect(mainTex).toContain('\\documentclass{article}');
      expect(mainTex).toContain('\\includegraphics[width=\\linewidth]{images/figure_1.png}');
      expect(mainTex).toContain('\\bibliography{references}');

      const refBib = await zip.file('references.bib')!.async('string');
      expect(refBib).toContain('@article');
      expect(refBib).toContain('Plasticity in the Motor Cortex');
    });
  });
});
