/**
 * A submission package for one document and one target venue.
 *
 * The package keeps the parts a journal or conference asks for separate:
 *
 *   - an editable cover letter (Markdown and Word),
 *   - a title page with authors, affiliations, the corresponding author, the
 *     word count and keywords (Word and PDF),
 *   - an anonymised manuscript for double-blind review (Word and PDF),
 *   - a manifest naming the exact document revision and content hash the
 *     package was built from.
 *
 * The pure anonymisation helpers are exported so tests can check each rule
 * without rendering a file. `buildSubmissionPackage` is loaded on demand from
 * the submission dialog: it pulls in the Word and PDF exporters.
 */

import type { JSONContent } from '@tiptap/core';

import type { Node } from '../../data';
import type { CitationStyle } from '../../lib/citation';
import { parseName } from '../../lib/citation';
import type { FormattingRules, ManuscriptLimitCheckResult } from '../formattingProfile';
import { checkManuscriptLimits, rulesToPdfLayout } from '../formattingProfile';
import { IDEA_CARD, IDEA_REF, SOURCE_REF, countWords } from '../links';
import { resolveTrackedChanges } from '../trackedChanges';
import type { DocumentStructure } from '../structure';
import { collectHeadingSpanBlocks, stableHash } from '../structure';
import type { LoadedImage } from './docx';
import { citationTarget, ideaTarget } from './notes';
import type { CitationMode, LibraryCitationEntry } from './notes';
import type { PublicationStatements } from '../publicationStatements';
import { buildPublicationStatementsBlocks, exportStatementsMarkdown, exportToCslJson } from '../publicationStatements';

export interface SubmissionAuthor {
  readonly name: string;
  readonly affiliation: string;
  readonly email?: string | null;
  readonly corresponding?: boolean;
}

export interface SubmissionPackageInput {
  readonly projectId: string;
  readonly documentId: string;
  readonly title: string;
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
  readonly ideas: ReadonlyMap<string, Node>;
  readonly library: ReadonlyMap<string, LibraryCitationEntry>;
  readonly rules: FormattingRules | null;
  readonly venue: string;
  readonly authors: readonly SubmissionAuthor[];
  readonly keywords: readonly string[];
  readonly abstract?: string;
  readonly highlights?: readonly string[];
  /** The researcher's edited cover letter; a sensible default is used when empty. */
  readonly coverLetter?: string;
  /** Remove author-identifying citations of the authors' own work. */
  readonly stripSelfCitations?: boolean;
  /** Server-recorded package version and the document state it names. */
  readonly version: number;
  readonly documentRevision: number;
  readonly contentHash: string;
  readonly generatedAt: string;
  readonly loadImage?: (src: string) => Promise<LoadedImage | null>;
  readonly statements?: PublicationStatements;
}

export interface SubmissionManifest {
  readonly format: 'root-submission';
  readonly schemaVersion: 1;
  readonly packageVersion: number;
  readonly projectId: string;
  readonly documentId: string;
  readonly documentRevision: number;
  readonly contentHash: string;
  readonly venue: string;
  readonly anonymised: true;
  readonly formattingProfileId: string | null;
  readonly generatedAt: string;
  readonly wordCount: number;
  readonly files: readonly string[];
  readonly limitsCheck?: ManuscriptLimitCheckResult;
}

export interface SubmissionPackage {
  readonly blob: Blob;
  readonly fileName: string;
  readonly manifest: SubmissionManifest;
  readonly coverLetter: string;
  readonly titlePage: JSONContent;
  readonly manuscript: JSONContent;
  readonly wordCount: number;
}

const TITLE_PAGE_SLOTS = new Set(['title-page', 'acknowledgements']);
const ACKNOWLEDGEMENT_HEADING = /^\s*acknowledge?ments?\s*$/i;

function headingText(node: JSONContent): string {
  const parts: string[] = [];
  const visit = (n: JSONContent): void => {
    if (n.type === 'text' && n.text) parts.push(n.text);
    else if (n.type === IDEA_REF || n.type === SOURCE_REF) parts.push(String(n.attrs?.label ?? ''));
    for (const child of n.content ?? []) visit(child);
  };
  visit(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Blocks covered by a structured section, stopping at the next section in the outline. */
function collectSectionBlocks(
  content: JSONContent,
  structure: DocumentStructure,
  sectionIndex: number,
): JSONContent[] {
  const section = structure.sections[sectionIndex];
  if (!section?.headingBlockId) return [];
  const top = content.content ?? [];
  const start = top.findIndex((block) => block.attrs?.id === section.headingBlockId);
  if (start === -1) return [];
  const laterHeadings = new Set(
    structure.sections
      .slice(sectionIndex + 1)
      .map((candidate) => candidate.headingBlockId)
      .filter((id): id is string => Boolean(id)),
  );
  const blocks: JSONContent[] = [];
  for (let i = start; i < top.length; i++) {
    const block = top[i]!;
    if (i > start && block.type === 'heading' && typeof block.attrs?.id === 'string' && laterHeadings.has(block.attrs.id)) {
      break;
    }
    blocks.push(block);
  }
  return blocks.length > 0 ? blocks : collectHeadingSpanBlocks(content, section.headingBlockId);
}

/** Blocks belonging to sections that identify the author, plus their headings. */
function identifyingBlocks(content: JSONContent, structure: DocumentStructure): Set<JSONContent> {
  const remove = new Set<JSONContent>();
  const top = content.content ?? [];
  structure.sections.forEach((section, index) => {
    if (!TITLE_PAGE_SLOTS.has(section.slot)) return;
    for (const block of collectSectionBlocks(content, structure, index)) remove.add(block);
  });

  // A document may carry an acknowledgements heading without a matching
  // structure entry (for example a legacy or freeform document).
  for (let i = 0; i < top.length; i++) {
    const block = top[i]!;
    if (block.type !== 'heading' || !ACKNOWLEDGEMENT_HEADING.test(headingText(block))) continue;
    const level = Number(block.attrs?.level) || 1;
    remove.add(block);
    for (let j = i + 1; j < top.length; j++) {
      const next = top[j]!;
      if (next.type === 'heading' && (Number(next.attrs?.level) || 1) <= level) break;
      remove.add(next);
    }
  }
  return remove;
}

function familyNames(authors: readonly SubmissionAuthor[]): Set<string> {
  const names = new Set<string>();
  for (const author of authors) {
    const family = parseName(author.name).family.trim().toLowerCase();
    if (family) names.add(family);
    const full = author.name.trim().toLowerCase();
    if (full) names.add(full);
  }
  return names;
}

function authorsAreSelf(raw: unknown, families: ReadonlySet<string>): boolean {
  if (!Array.isArray(raw)) return false;
  return raw.some((value) => {
    if (typeof value !== 'string') return false;
    const family = parseName(value).family.trim().toLowerCase();
    return families.has(family) || families.has(value.trim().toLowerCase());
  });
}

/**
 * Remove citations whose source is by one of the manuscript's authors.
 * References are dropped; the prose around them is kept.
 */
export function stripSelfIdentifyingCitations(
  content: JSONContent,
  authors: readonly SubmissionAuthor[],
  library: ReadonlyMap<string, LibraryCitationEntry>,
  ideas: ReadonlyMap<string, Node>,
): JSONContent {
  const families = familyNames(authors);
  const isSelf = (node: JSONContent): boolean => {
    if (node.type === SOURCE_REF) {
      const target = citationTarget(node);
      if (!target || target.kind !== 'library') return false;
      return authorsAreSelf(library.get(target.entryId)?.metadata.authors, families);
    }
    if (node.type === IDEA_REF || node.type === IDEA_CARD) {
      const target = ideaTarget(node);
      if (!target) return false;
      return authorsAreSelf(ideas.get(target.id)?.source?.authors, families);
    }
    return false;
  };

  const visit = (node: JSONContent): JSONContent | null => {
    if (isSelf(node)) return null;
    if (!node.content) return node;
    const children = node.content.flatMap((child) => {
      const clean = visit(child);
      return clean ? [clean] : [];
    });
    return { ...node, content: children };
  };

  return visit(content) ?? { type: 'doc', content: [] };
}

/**
 * The manuscript a reviewer receives: title-page and acknowledgement sections
 * removed, optional self-citations stripped, no author metadata. The title is
 * kept because it is not identifying on its own.
 */
export function anonymiseManuscript(input: {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
  readonly authors: readonly SubmissionAuthor[];
  readonly ideas: ReadonlyMap<string, Node>;
  readonly library: ReadonlyMap<string, LibraryCitationEntry>;
  readonly stripSelfCitations?: boolean;
}): JSONContent {
  const remove = identifyingBlocks(input.content, input.structure);
  const withoutIdentifiers: JSONContent = {
    ...input.content,
    content: (input.content.content ?? []).filter((block) => !remove.has(block)),
  };
  return input.stripSelfCitations
    ? stripSelfIdentifyingCitations(withoutIdentifiers, input.authors, input.library, input.ideas)
    : withoutIdentifiers;
}

function paragraph(text: string): JSONContent {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
}

function heading(text: string, level = 1): JSONContent {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

/** A title page with every field a venue normally asks for. */
export function buildTitlePageContent(input: {
  readonly title: string;
  readonly venue: string;
  readonly authors: readonly SubmissionAuthor[];
  readonly keywords: readonly string[];
  readonly wordCount: number;
  readonly abstract?: string;
  readonly highlights?: readonly string[];
  readonly statements?: PublicationStatements;
}): JSONContent {
  const authorLines = input.authors.map((author) => {
    const affiliation = author.affiliation.trim();
    const email = author.email?.trim();
    const marker = author.corresponding ? ' (corresponding author)' : '';
    const contact = email ? ` — ${email}` : '';
    return `${author.name}${affiliation ? `, ${affiliation}` : ''}${marker}${contact}`;
  });
  const corresponding = input.authors.find((author) => author.corresponding) ?? input.authors[0] ?? null;

  const content: JSONContent[] = [
    heading(input.title.trim() || 'Untitled document'),
    paragraph(`Venue: ${input.venue.trim() || 'Not specified'}`),
    ...authorLines.map(paragraph),
  ];
  if (corresponding) {
    const email = corresponding.email?.trim();
    content.push(
      paragraph(
        `Corresponding author: ${corresponding.name}${corresponding.affiliation ? `, ${corresponding.affiliation}` : ''}${
          email ? ` (${email})` : ''
        }`,
      ),
    );
  }
  content.push(paragraph(`Word count: ${input.wordCount.toLocaleString('en-US')}`));

  if (input.highlights && input.highlights.length > 0) {
    content.push(heading('Research Highlights', 2));
    for (const h of input.highlights) {
      if (h.trim()) content.push(paragraph(`• ${h.trim()}`));
    }
  }

  if (input.abstract && input.abstract.trim()) {
    content.push(heading('Abstract', 2));
    content.push(paragraph(input.abstract.trim()));
  }

  if (input.keywords.length > 0) content.push(paragraph(`Keywords: ${input.keywords.join(', ')}`));

  if (input.statements) {
    const statementBlocks = buildPublicationStatementsBlocks(input.statements);
    content.push(...statementBlocks);
  }

  return { type: 'doc', content };
}

/** A ready-to-edit cover letter; the researcher can rewrite it in the dialog. */
export function defaultCoverLetter(input: {
  readonly title: string;
  readonly venue: string;
  readonly authors: readonly SubmissionAuthor[];
  readonly keywords: readonly string[];
}): string {
  const corresponding = input.authors.find((author) => author.corresponding) ?? input.authors[0] ?? null;
  const signature = corresponding
    ? `${corresponding.name}${corresponding.affiliation ? `\n${corresponding.affiliation}` : ''}${
        corresponding.email ? `\n${corresponding.email}` : ''
      }`
    : 'The authors';
  const keywordLine =
    input.keywords.length > 0 ? `\n\nKeywords: ${input.keywords.join(', ')}` : '';
  return `Dear Editors of ${input.venue.trim() || 'the journal'},

We are pleased to submit “${input.title.trim() || 'our manuscript'}” for consideration. The manuscript reports original research that has not been published elsewhere and is not under consideration by another venue.

We confirm that all authors have approved the manuscript and agree with its submission.${keywordLine}

Thank you for considering our work.

Yours sincerely,

${signature}
`;
}

function markdownToDoc(markdown: string): JSONContent {
  const blocks = markdown
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => paragraph(part.replace(/\s*\n\s*/g, ' ')));
  return { type: 'doc', content: blocks };
}

function slug(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'document'
  );
}

function runningHead(authors: readonly SubmissionAuthor[]): string {
  const names = authors.map((author) => parseName(author.name).family.trim()).filter(Boolean);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]} et al.`;
}

function contactLine(authors: readonly SubmissionAuthor[]): string {
  const corresponding = authors.find((author) => author.corresponding) ?? authors[0] ?? null;
  if (!corresponding) return '';
  const email = corresponding.email?.trim();
  return email ? `Corresponding author: ${corresponding.name} — ${email}` : `Corresponding author: ${corresponding.name}`;
}

function citationMode(style: CitationStyle | undefined): CitationMode {
  return style ?? 'notes';
}

/** Build the ZIP and return it with the parts a caller may want to preview. */
export async function buildSubmissionPackage(input: SubmissionPackageInput): Promise<SubmissionPackage> {
  // Only accepted tracked changes leave the app in submission files too.
  const content = resolveTrackedChanges(input.content, 'accepted');
  const coverLetter = input.coverLetter?.trim() ? input.coverLetter : defaultCoverLetter(input);
  const manuscript = anonymiseManuscript({
    content,
    structure: input.structure,
    authors: input.authors,
    ideas: input.ideas,
    library: input.library,
    ...(input.stripSelfCitations ? { stripSelfCitations: true } : {}),
  });
  const wordCount = countWords(manuscript);
  const titlePage = buildTitlePageContent({
    title: input.title,
    venue: input.venue,
    authors: input.authors,
    keywords: input.keywords,
    wordCount,
    ...(input.abstract !== undefined ? { abstract: input.abstract } : {}),
    ...(input.highlights !== undefined ? { highlights: input.highlights } : {}),
    ...(input.statements !== undefined ? { statements: input.statements } : {}),
  });
  const citations = citationMode(input.rules?.citationStyle);
  const layout = input.rules ? rulesToPdfLayout(input.rules) : undefined;
  const authorLine = input.authors.map((author) => author.name).join(', ');
  const keywords = input.keywords;
  const loadImage = input.loadImage ?? (async () => null);
  const formatting = input.rules;
  const [{ documentToDocx }, { documentToPdf }] = await Promise.all([
    import('./docx'),
    import('./pdf'),
  ]);

  const [manuscriptDocx, manuscriptPdf, titlePageDocx, titlePagePdf, coverLetterDocx] = await Promise.all([
    documentToDocx({
      title: input.title,
      content: manuscript,
      ideas: input.ideas,
      library: input.library,
      loadImage,
      citations,
      formatting,
      metadata: { author: authorLine, subject: input.venue, keywords },
      anonymise: true,
      headerText: runningHead(input.authors),
      footerText: contactLine(input.authors),
    }),
    documentToPdf({
      title: input.title,
      content: manuscript,
      ideas: input.ideas,
      library: input.library,
      loadImage,
      citations,
      ...(layout ? { layout } : {}),
      metadata: { author: authorLine, subject: input.venue, keywords },
      anonymise: true,
      headerText: runningHead(input.authors),
      footerText: contactLine(input.authors),
    }),
    documentToDocx({
      title: '',
      content: titlePage,
      ideas: new Map(),
      library: new Map(),
      citations: 'notes',
      formatting,
      metadata: { author: authorLine, subject: input.venue, keywords },
    }),
    documentToPdf({
      title: '',
      content: titlePage,
      ideas: new Map(),
      library: new Map(),
      citations: 'notes',
      ...(layout ? { layout } : {}),
      metadata: { author: authorLine, subject: input.venue, keywords },
    }),
    documentToDocx({
      title: '',
      content: markdownToDoc(coverLetter),
      ideas: new Map(),
      library: new Map(),
      citations: 'notes',
      metadata: { author: authorLine, subject: `Cover letter — ${input.title}`, keywords },
    }),
  ]);

  const files: string[] = [
    'README.txt',
    'manifest.json',
    'cover-letter.md',
    'cover-letter.docx',
    'title-page.docx',
    'title-page.pdf',
    'manuscript-anonymised.docx',
    'manuscript-anonymised.pdf',
  ];
  if (input.statements) {
    files.push('metadata-csl.json', 'statements.md');
  }

  let abstractWords = 0;
  let figureCount = 0;
  let tableCount = 0;
  const visitCounts = (n: JSONContent): void => {
    if (n.type === 'table') tableCount++;
    if (n.type === 'image' || n.type === 'figure') figureCount++;
    for (const child of n.content ?? []) visitCounts(child);
  };
  visitCounts(input.content);

  const abstractSection = input.structure.sections.find((s) => s.slot === 'abstract');
  const abstractBlocks = abstractSection?.headingBlockId
    ? collectHeadingSpanBlocks(input.content, abstractSection.headingBlockId)
    : [];
  for (const b of abstractBlocks) {
    abstractWords += countWords(b);
  }

  const limitsCheck = input.rules
    ? checkManuscriptLimits({
        abstractWordCount: abstractWords,
        bodyWordCount: Math.max(0, wordCount - abstractWords),
        totalWordCount: wordCount,
        referenceCount: input.library.size,
        figureCount,
        tableCount,
        rules: input.rules,
        presentSlots: input.structure.sections.map((s) => s.slot),
      })
    : undefined;

  const manifest: SubmissionManifest = {
    format: 'root-submission',
    schemaVersion: 1,
    packageVersion: input.version,
    projectId: input.projectId,
    documentId: input.documentId,
    documentRevision: input.documentRevision,
    contentHash: input.contentHash,
    venue: input.venue,
    anonymised: true,
    formattingProfileId: input.structure.formattingProfileId,
    generatedAt: input.generatedAt,
    wordCount,
    files,
    ...(limitsCheck ? { limitsCheck } : {}),
  };
  let limitsNotes = '';
  if (limitsCheck && limitsCheck.violations.length > 0) {
    limitsNotes = `\nManuscript guideline check warnings/violations:\n` +
      limitsCheck.violations.map((v) => `  - [${v.severity.toUpperCase()}] ${v.message}`).join('\n') + '\n';
  }

  const readme = `Submission package: ${input.title}
Venue: ${input.venue}
Package version: ${input.version}
Built from document revision ${input.documentRevision} (${input.contentHash}).
${limitsNotes}
manifest.json                Version, venue and the exact document state.
cover-letter.md              Editable cover letter.
cover-letter.docx            The same letter as a Word file.
title-page.docx / .pdf       Authors, affiliations, corresponding author, word count and keywords.
manuscript-anonymised.docx   Double-blind manuscript (Word).
manuscript-anonymised.pdf    Double-blind manuscript (PDF).
`;

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file('README.txt', readme);
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('cover-letter.md', coverLetter);
  zip.file('cover-letter.docx', coverLetterDocx);
  zip.file('title-page.docx', titlePageDocx);
  zip.file('title-page.pdf', titlePagePdf);
  zip.file('manuscript-anonymised.docx', manuscriptDocx);
  zip.file('manuscript-anonymised.pdf', manuscriptPdf);
  if (input.statements) {
    const cslData = exportToCslJson({
      title: input.title,
      authors: input.statements.authors,
      venue: input.venue,
      abstract: input.abstract,
      keywords: input.keywords,
      statements: input.statements,
    });
    zip.file('metadata-csl.json', JSON.stringify(cslData, null, 2));
    zip.file(
      'statements.md',
      exportStatementsMarkdown({
        title: input.title,
        venue: input.venue,
        statements: input.statements,
      }),
    );
  }

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  return {
    blob: new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: 'application/zip',
    }),
    fileName: `${slug(input.title)}-submission-v${input.version}.zip`,
    manifest,
    coverLetter,
    titlePage,
    manuscript,
    wordCount,
  };
}

/** Hash used by the server to tie a package to the exact document content. */
export function submissionContentHash(content: JSONContent): string {
  return stableHash(JSON.stringify(content));
}
