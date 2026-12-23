// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, test } from 'vitest';

import type { Node } from '../../data';
import { documentToDocx } from '../export/docx';
import { documentToPdf } from '../export/pdf';
import type { LibraryCitationEntry } from '../export/notes';
import {
  anonymiseManuscript,
  buildSubmissionPackage,
  defaultCoverLetter,
  stripSelfIdentifyingCitations,
} from '../export/submission';
import type { SubmissionAuthor } from '../export/submission';
import { FORMATTING_PRESETS } from '../formattingProfile';
import { IDEA_CARD, IDEA_REF, SOURCE_REF } from '../links';
import type { DocumentStructure } from '../structure';

const TS = '2024-01-01T00:00:00.000Z';
const IDEA_SELF = '00000000-0000-4000-8000-000000000001';
const IDEA_OTHER = '00000000-0000-4000-8000-000000000002';
const LIB_SELF = '10000000-0000-4000-8000-000000000001';
const LIB_OTHER = '10000000-0000-4000-8000-000000000002';

const authors: SubmissionAuthor[] = [
  {
    name: 'Jane Smith',
    affiliation: 'Department of Psychology, Example University',
    email: 'jane.smith@example.edu',
    corresponding: true,
  },
  { name: 'John Doe', affiliation: 'Example Institute' },
];

const rules = FORMATTING_PRESETS[0]!.rules;

const ideas = new Map<string, Node>([
  [
    IDEA_SELF,
    {
      id: IDEA_SELF,
      type: 'finding',
      title: 'Our earlier pilot result',
      body: 'Pilot data from the same lab.',
      images: [],
      position: { x: 0, y: 0 },
      collapsed: false,
      createdAt: TS,
      updatedAt: TS,
      fields: {},
      source: {
        kind: 'article',
        title: 'A prior self-citation',
        authors: ['Smith, Jane'],
        published: '2021',
        container: 'Example Journal',
      },
      provenance: { origin: 'researcher', edited: false },
    },
  ],
  [
    IDEA_OTHER,
    {
      id: IDEA_OTHER,
      type: 'finding',
      title: 'Sleep consolidates memory',
      body: 'Independent trial.',
      images: [],
      position: { x: 0, y: 0 },
      collapsed: false,
      createdAt: TS,
      updatedAt: TS,
      fields: {},
      source: {
        kind: 'article',
        title: 'Sleep and memory consolidation',
        authors: ['Walker, Matthew'],
        published: '2004',
        container: 'Neuron',
      },
      provenance: { origin: 'researcher', edited: false },
    },
  ],
]);

const library = new Map<string, LibraryCitationEntry>([
  [
    LIB_SELF,
    {
      id: LIB_SELF,
      metadata: {
        title: 'Self-cited library paper',
        authors: ['Smith, Jane'],
        year: 2020,
        container: 'Example Journal',
      },
    },
  ],
  [
    LIB_OTHER,
    {
      id: LIB_OTHER,
      metadata: {
        title: 'Independent library paper',
        authors: ['Walker, Matthew'],
        year: 2004,
        container: 'Neuron',
      },
    },
  ],
]);

const content: JSONContent = {
  type: 'doc',
  content: [
    {
      type: 'heading',
      attrs: { level: 1, id: 'title-page-h' },
      content: [{ type: 'text', text: 'Title Page' }],
    },
    {
      type: 'paragraph',
      attrs: { id: 'title-page-p' },
      content: [{ type: 'text', text: 'Jane Smith, Example University, jane.smith@example.edu' }],
    },
    {
      type: 'heading',
      attrs: { level: 2, id: 'intro-h' },
      content: [{ type: 'text', text: 'Introduction' }],
    },
    {
      type: 'paragraph',
      attrs: { id: 'intro-p' },
      content: [
        { type: 'text', text: 'Prior work by ' },
        { type: IDEA_REF, attrs: { id: IDEA_SELF, label: 'Self-cited idea' } },
        { type: 'text', text: ' and ' },
        { type: IDEA_REF, attrs: { id: IDEA_OTHER, label: 'Independent idea' } },
        { type: 'text', text: ' plus ' },
        { type: SOURCE_REF, attrs: { entryId: LIB_SELF, label: 'Self-cited library paper' } },
        { type: 'text', text: ' and ' },
        { type: SOURCE_REF, attrs: { entryId: LIB_OTHER, label: 'Independent library paper' } },
        { type: 'text', text: '.' },
      ],
    },
    { type: IDEA_CARD, attrs: { nodeId: IDEA_SELF, label: 'Self-cited idea' } },
    {
      type: 'heading',
      attrs: { level: 1, id: 'ack-h' },
      content: [{ type: 'text', text: 'Acknowledgements' }],
    },
    {
      type: 'paragraph',
      attrs: { id: 'ack-p' },
      content: [{ type: 'text', text: 'Thanks to Jane Smith and the Example University lab.' }],
    },
  ],
};

const structure: DocumentStructure = {
  kind: 'academic',
  sections: [
    {
      id: 'sec-title',
      kind: 'preliminary',
      slot: 'title-page',
      title: 'Title Page',
      required: true,
      headingBlockId: 'title-page-h',
    },
    {
      id: 'sec-intro',
      kind: 'section',
      slot: 'introduction',
      title: 'Introduction',
      required: true,
      headingBlockId: 'intro-h',
    },
    {
      id: 'sec-ack',
      kind: 'preliminary',
      slot: 'acknowledgements',
      title: 'Acknowledgements',
      required: false,
      headingBlockId: 'ack-h',
    },
  ],
  regions: [],
  formattingProfileId: null,
};

async function unzip(blob: Blob): Promise<JSZip> {
  return JSZip.loadAsync(await blob.arrayBuffer());
}

async function pdfInfo(blob: Blob): Promise<{
  pageCount: number;
  author: string | undefined;
  creator: string | undefined;
  title: string | undefined;
  subject: string | undefined;
  keywords: string | undefined;
  text: string;
}> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parsed = await PDFDocument.load(bytes);
  const loading = getDocument({ data: bytes, useSystemFonts: true });
  const pdf = await loading.promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await loading.destroy();
  return {
    pageCount: pdf.numPages,
    author: parsed.getAuthor(),
    creator: parsed.getCreator(),
    title: parsed.getTitle(),
    subject: parsed.getSubject(),
    keywords: parsed.getKeywords(),
    text: pages.join('\n'),
  };
}

describe('submission anonymisation', () => {
  test('removes title page and acknowledgements sections from the manuscript', () => {
    const manuscript = anonymiseManuscript({
      content,
      structure,
      authors,
      ideas,
      library,
    });
    const json = JSON.stringify(manuscript);
    expect(json).not.toContain('Title Page');
    expect(json).not.toContain('Acknowledgements');
    expect(json).not.toContain('Thanks to Jane Smith');
    expect(json).toContain('Introduction');
  });

  test('optionally strips self-identifying idea and library citations', () => {
    const stripped = stripSelfIdentifyingCitations(content, authors, library, ideas);
    const json = JSON.stringify(stripped);
    expect(json).not.toContain(IDEA_SELF);
    expect(json).not.toContain(LIB_SELF);
    expect(json).toContain(IDEA_OTHER);
    expect(json).toContain(LIB_OTHER);
    expect(stripped.content?.some((block) => block.type === IDEA_CARD)).toBe(false);
  });

  test('DOCX anonymisation strips core author metadata and running headers/footers', async () => {
    const anonymous = await documentToDocx({
      title: 'Blind manuscript',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }] },
      ideas: new Map(),
      metadata: { author: 'Jane Smith', subject: 'Venue', keywords: ['sleep'] },
      anonymise: true,
      headerText: 'Smith & Doe',
      footerText: 'Corresponding author: Jane Smith — jane.smith@example.edu',
    });
    const anonymousZip = await unzip(anonymous);
    const core = (await anonymousZip.file('docProps/core.xml')?.async('string')) ?? '';
    expect(core).toContain('<dc:creator>Anonymous</dc:creator>');
    expect(core).not.toContain('Jane Smith');
    expect(anonymousZip.file('word/header1.xml')).toBeNull();
    expect(anonymousZip.file('word/footer1.xml')).toBeNull();
    expect(
      Object.keys(anonymousZip.files).some((name) => /word\/(header|footer)\d+\.xml$/.test(name)),
    ).toBe(false);

    const named = await documentToDocx({
      title: 'Named manuscript',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }] },
      ideas: new Map(),
      metadata: { author: 'Jane Smith', subject: 'Venue', keywords: ['sleep'] },
      headerText: 'Smith & Doe',
      footerText: 'Corresponding author: Jane Smith — jane.smith@example.edu',
    });
    const namedZip = await unzip(named);
    const namedCore = (await namedZip.file('docProps/core.xml')?.async('string')) ?? '';
    expect(namedCore).toContain('Jane Smith');
    expect(Object.keys(namedZip.files).some((name) => /word\/header\d+\.xml$/.test(name))).toBe(true);
    expect(Object.keys(namedZip.files).some((name) => /word\/footer\d+\.xml$/.test(name))).toBe(true);
  });

  test('PDF anonymisation strips Info metadata and running headers/footers', async () => {
    const doc = {
      type: 'doc' as const,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Body text' }] }],
    };
    const anonymous = await documentToPdf({
      title: 'Blind manuscript',
      content: doc,
      ideas: new Map(),
      metadata: { author: 'Jane Smith', subject: 'Venue', keywords: ['sleep'] },
      anonymise: true,
      headerText: 'Smith & Doe',
      footerText: 'Corresponding author: Jane Smith — jane.smith@example.edu',
    });
    const info = await pdfInfo(anonymous);
    expect(info.author ?? '').toBe('');
    expect(info.creator).toBe('Anonymous');
    expect(info.subject ?? '').toBe('');
    expect(info.keywords ?? '').toBe('');
    expect(info.text).toContain('Body text');
    expect(info.text).not.toContain('Smith');
    expect(info.text).not.toContain('jane.smith@example.edu');

    const named = await documentToPdf({
      title: 'Named manuscript',
      content: doc,
      ideas: new Map(),
      metadata: { author: 'Jane Smith', subject: 'Venue', keywords: ['sleep'] },
      headerText: 'Smith & Doe',
      footerText: 'Corresponding author: Jane Smith — jane.smith@example.edu',
    });
    const namedInfo = await pdfInfo(named);
    expect(namedInfo.author).toBe('Jane Smith');
    expect(namedInfo.text).toContain('Smith & Doe');
    expect(namedInfo.text).toContain('Corresponding author: Jane Smith');
  });
});

describe('buildSubmissionPackage', () => {
  test('produces a ZIP with cover letter, title page, anonymised DOCX + PDF and manifest', async () => {
    const coverLetter = defaultCoverLetter({
      title: 'Sleep and learning',
      venue: 'Journal of Sleep Research',
      authors,
      keywords: ['sleep', 'memory'],
    });
    const pkg = await buildSubmissionPackage({
      projectId: '20000000-0000-4000-8000-000000000001',
      documentId: '30000000-0000-4000-8000-000000000001',
      title: 'Sleep and learning',
      content,
      structure,
      ideas,
      library,
      rules,
      venue: 'Journal of Sleep Research',
      authors,
      keywords: ['sleep', 'memory'],
      coverLetter,
      stripSelfCitations: true,
      version: 3,
      documentRevision: 12,
      contentHash: 'abcdef0123456789',
      generatedAt: '2026-01-02T03:04:05.000Z',
    });

    expect(pkg.fileName).toBe('sleep-and-learning-submission-v3.zip');
    expect(pkg.coverLetter).toContain('Dear Editors of Journal of Sleep Research');
    expect(pkg.manifest.packageVersion).toBe(3);
    expect(pkg.manifest.documentRevision).toBe(12);
    expect(pkg.manifest.contentHash).toBe('abcdef0123456789');

    const zip = await unzip(pkg.blob);
    for (const name of [
      'README.txt',
      'manifest.json',
      'cover-letter.md',
      'cover-letter.docx',
      'title-page.docx',
      'title-page.pdf',
      'manuscript-anonymised.docx',
      'manuscript-anonymised.pdf',
    ]) {
      expect(zip.file(name), `missing ${name}`).not.toBeNull();
    }

    const manifestText = (await zip.file('manifest.json')!.async('string')) ?? '';
    expect(JSON.parse(manifestText)).toMatchObject({
      format: 'root-submission',
      schemaVersion: 1,
      packageVersion: 3,
      documentRevision: 12,
      contentHash: 'abcdef0123456789',
      venue: 'Journal of Sleep Research',
      anonymised: true,
    });
    expect(manifestText).not.toContain('Jane Smith');
    expect(manifestText).not.toContain('jane.smith@example.edu');
    expect(await zip.file('cover-letter.md')!.async('string')).toBe(coverLetter);

    // Title page carries every requested field.
    const titleDocx = await unzip(await zip.file('title-page.docx')!.async('blob'));
    const titleXml = (await titleDocx.file('word/document.xml')!.async('string')) ?? '';
    expect(titleXml).toContain('Sleep and learning');
    expect(titleXml).toContain('Jane Smith');
    expect(titleXml).toContain('John Doe');
    expect(titleXml).toContain('Department of Psychology, Example University');
    expect(titleXml).toContain('Corresponding author: Jane Smith');
    expect(titleXml).toContain('jane.smith@example.edu');
    expect(titleXml).toContain('Word count:');
    expect(titleXml).toContain('Keywords: sleep, memory');

    // Anonymised DOCX: no identifying names, acknowledgements, self-citations,
    // headers/footers or core author metadata.
    const manuscriptDocx = await unzip(await zip.file('manuscript-anonymised.docx')!.async('blob'));
    const docXml = (await manuscriptDocx.file('word/document.xml')!.async('string')) ?? '';
    const footnotesXml = (await manuscriptDocx.file('word/footnotes.xml')?.async('string')) ?? '';
    const coreXml = (await manuscriptDocx.file('docProps/core.xml')?.async('string')) ?? '';
    expect(docXml).toContain('Introduction');
    expect(docXml).toContain('Sleep consolidates memory');
    expect(docXml).toContain('Independent library paper');
    expect(docXml).not.toContain('Our earlier pilot result');
    expect(docXml).not.toContain('Self-cited idea');
    expect(docXml).not.toContain('Self-cited library paper');
    expect(docXml).not.toContain('Title Page');
    expect(docXml).not.toContain('Acknowledgements');
    expect(footnotesXml).not.toContain('Our earlier pilot result');
    expect(footnotesXml).toContain('Sleep and memory consolidation');
    expect(coreXml).not.toContain('Jane Smith');
    expect(coreXml).toContain('<dc:creator>Anonymous</dc:creator>');
    expect(
      Object.keys(manuscriptDocx.files).some((name) => /word\/(header|footer)\d+\.xml$/.test(name)),
    ).toBe(false);

    // Anonymised PDF: clean Info dictionary, no running head or identifying sections.
    const manuscriptPdf = await pdfInfo(await zip.file('manuscript-anonymised.pdf')!.async('blob'));
    expect(manuscriptPdf.author ?? '').toBe('');
    expect(manuscriptPdf.creator).toBe('Anonymous');
    expect(manuscriptPdf.text).toContain('Introduction');
    expect(manuscriptPdf.text).toContain('Sleep and memory consolidation');
    expect(manuscriptPdf.text).not.toContain('Jane Smith');
    expect(manuscriptPdf.text).not.toContain('Acknowledgements');
    expect(manuscriptPdf.text).not.toContain('Self-cited idea');

    // Title page PDF is not anonymised and includes the author block.
    const titlePdf = await pdfInfo(await zip.file('title-page.pdf')!.async('blob'));
    expect(titlePdf.text).toContain('Jane Smith');
    expect(titlePdf.text).toContain('Corresponding author: Jane Smith');
    expect(titlePdf.text).toContain('Keywords: sleep, memory');
  });
});

test('submission packages export only accepted tracked changes', async () => {
  const attrs = {
    changeId: 'sub-1',
    kind: 'replace',
    authorId: 'u1',
    authorName: 'Ada',
    timestamp: TS,
  };
  const tracked: JSONContent = {
    type: 'doc',
    content: [
      {
        type: 'heading',
        attrs: { level: 1, id: 'intro-h' },
        content: [{ type: 'text', text: 'Introduction' }],
      },
      {
        type: 'paragraph',
        attrs: { id: 'intro-p' },
        content: [
          { type: 'text', text: 'The ' },
          { type: 'text', text: 'superseded', marks: [{ type: 'trackedDelete', attrs }] },
          { type: 'text', text: 'accepted', marks: [{ type: 'trackedInsert', attrs }] },
          { type: 'text', text: ' claim.' },
        ],
      },
    ],
  };
  const pkg = await buildSubmissionPackage({
    projectId: '20000000-0000-4000-8000-000000000001',
    documentId: '30000000-0000-4000-8000-000000000001',
    title: 'Tracked manuscript',
    content: tracked,
    structure: { kind: 'freeform', sections: [], regions: [], formattingProfileId: null },
    ideas: new Map(),
    library: new Map(),
    rules,
    venue: 'Journal of Sleep Research',
    authors,
    keywords: ['sleep'],
    version: 1,
    documentRevision: 1,
    contentHash: 'abcdef0123456789',
    generatedAt: '2026-01-02T03:04:05.000Z',
  });
  expect(JSON.stringify(pkg.manuscript)).toContain('"accepted"');
  expect(JSON.stringify(pkg.manuscript)).toContain('" claim."');
  expect(JSON.stringify(pkg.manuscript)).not.toContain('superseded');
  expect(JSON.stringify(pkg.manuscript)).not.toContain('trackedInsert');
});
