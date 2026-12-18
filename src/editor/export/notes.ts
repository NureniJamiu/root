/**
 * Footnotes for an exported document: every idea the document mentions or
 * embeds becomes a note that says what the idea is and where it came from
 * (its title, its type, the start of its notes and any links in them).
 *
 * Shared by the Markdown and Word exporters so both say the same thing.
 * Pure: the caller passes the canvas ideas in.
 */

import type { JSONContent } from '@tiptap/core';

import { nodeTypeLabel } from '../../data/model/nodeTypes';
import type { Node } from '../../data';
import {
  CITATION_STYLES,
  formatReference,
  parseName,
  referenceSourceFromMetadata,
  sortKey,
} from '../../lib/citation';
import type { CitationStyle, PublicationMetadataInput, ReferenceSource, Run } from '../../lib/citation';
import { markdownToPlainText, parseMarkdown } from '../../lib/markdown';
import { IDEA_CARD, IDEA_REF, SOURCE_REF } from '../links';

/** Minimal view of an accepted Evidence Library entry needed for citation formatting. */
export interface LibraryCitationEntry {
  readonly id: string;
  readonly metadata: PublicationMetadataInput;
}

/** Longest stretch of an idea's notes quoted in its footnote. */
export const NOTE_EXCERPT_MAX = 240;

export interface Footnote {
  /** 1-based, in order of first mention. */
  readonly number: number;
  readonly ideaId: string;
  readonly title: string;
  /** "Finding", or null when the idea is no longer on the canvas. */
  readonly typeName: string | null;
  readonly excerpt: string;
  readonly links: readonly string[];
  /** The idea's recorded source, when it has one. */
  readonly source?: ReferenceSource;
}

/**
 * How cited ideas are described: `notes` says what the idea is (title, type,
 * notes, links); a citation style gives the idea's source as a formal
 * reference instead, for ideas that have one.
 */
export type CitationMode = 'notes' | CitationStyle;

/** The footnote as runs (titles in italics), in `mode`. */
export function footnoteRuns(note: Footnote, mode: CitationMode = 'notes'): Run[] {
  if (mode !== 'notes' && note.source) return formatReference(note.source, mode);
  return [{ text: footnoteText(note) }];
}

/** The reference list for `notes` in `style`: each source once, sorted (or appearance-ordered for IEEE). */
export function referenceList(notes: readonly Footnote[], style: CitationStyle): { title: string; entries: Run[][] } {
  const seen = new Set<string>();
  const sources: ReferenceSource[] = [];
  for (const n of notes) {
    if (!n.source) continue;
    const key = JSON.stringify(n.source);
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push(n.source);
  }
  const styleDef = CITATION_STYLES.find((s) => s.style === style);
  const title = styleDef?.listTitle ?? 'References';
  if (styleDef?.ordered) {
    return {
      title,
      entries: sources.map((s, i) => formatReference(s, style, { index: i + 1 })),
    };
  }
  sources.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  return { title, entries: sources.map((s) => formatReference(s, style)) };
}

/** The footnote as one line of plain text, describing the idea. */
export function footnoteText(note: Footnote): string {
  const parts = [note.typeName ? `${note.title} (${note.typeName}).` : `${note.title} (no longer on the canvas).`];
  if (note.excerpt) parts.push(note.excerpt);
  if (note.links.length > 0) parts.push(note.links.join(' '));
  return parts.join(' ');
}

function excerptOf(body: string): string {
  const first = markdownToPlainText(body).split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ').trim() ?? '';
  if (first.length <= NOTE_EXCERPT_MAX) return first;
  const cut = first.slice(0, NOTE_EXCERPT_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), NOTE_EXCERPT_MAX / 2)).trimEnd()}…`;
}

function linksOf(body: string): string[] {
  const links = new Set<string>();
  for (const block of parseMarkdown(body)) {
    const runs = block.kind === 'paragraph' ? block.lines.flat() : block.kind === 'heading' ? block.inlines : block.items.flat();
    for (const run of runs) if (run.href && !run.href.startsWith('mailto:')) links.add(run.href);
  }
  // Bare addresses written straight into the notes.
  for (const m of body.matchAll(/https?:\/\/[^\s)<>\]]+/g)) links.add(m[0].replace(/[.,;:]+$/, ''));
  return [...links];
}

/** The idea an `ideaRef` or `ideaCard` node points at, with its saved label. */
export function ideaTarget(node: JSONContent): { id: string; label: string } | null {
  if (node.type === IDEA_REF && typeof node.attrs?.id === 'string') {
    return { id: node.attrs.id, label: String(node.attrs.label ?? '') };
  }
  if (node.type === IDEA_CARD && typeof node.attrs?.nodeId === 'string') {
    return { id: node.attrs.nodeId, label: String(node.attrs.label ?? '') };
  }
  return null;
}

export type CitationTarget =
  | { readonly kind: 'idea'; readonly id: string; readonly label: string }
  | {
      readonly kind: 'library';
      readonly entryId: string;
      readonly label: string;
      readonly page: number | null;
      readonly quote: string | null;
    };

/** Any citation node (`ideaRef`, `ideaCard`, or `sourceRef`) in a document. */
export function citationTarget(node: JSONContent): CitationTarget | null {
  const idea = ideaTarget(node);
  if (idea) return { kind: 'idea', id: idea.id, label: idea.label };
  if (node.type === SOURCE_REF && typeof node.attrs?.entryId === 'string') {
    return {
      kind: 'library',
      entryId: node.attrs.entryId,
      label: String(node.attrs.label ?? ''),
      page: typeof node.attrs.page === 'number' ? node.attrs.page : null,
      quote: typeof node.attrs.quote === 'string' && node.attrs.quote.trim() ? node.attrs.quote : null,
    };
  }
  return null;
}

function shortLibraryLabel(meta: PublicationMetadataInput | undefined, fallback: string): string {
  if (!meta) return fallback || 'Untitled source';
  const rawAuthors = Array.isArray(meta.authors)
    ? meta.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
    : [];
  const year =
    typeof meta.year === 'number'
      ? String(meta.year)
      : typeof meta.year === 'string' && /^\d{4}/.test(meta.year.trim())
        ? meta.year.trim().slice(0, 4)
        : typeof meta.date === 'string' && /^\d{4}/.test(meta.date.trim())
          ? meta.date.trim().slice(0, 4)
          : '';
  if (rawAuthors.length > 0) {
    const first = parseName(rawAuthors[0]!).family;
    const who =
      rawAuthors.length === 1
        ? first
        : rawAuthors.length === 2
          ? `${first} & ${parseName(rawAuthors[1]!).family}`
          : `${first} et al.`;
    return year ? `${who} (${year})` : who;
  }
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (title) return year ? `${title} (${year})` : title;
  return fallback || 'Untitled source';
}

function linkedLibraryEntryId(idea: Node | undefined): string | null {
  if (!idea) return null;
  if (idea.type === 'source' && typeof idea.fields?.libraryEntryId === 'string') {
    return idea.fields.libraryEntryId;
  }
  if (idea.provenance.origin === 'extracted') {
    return idea.provenance.anchor.libraryEntryId;
  }
  return null;
}

/**
 * Numbers the ideas and library entries a document points at, in reading order.
 * `noteFor` / `noteForLibrary` return the same footnote every time the same
 * target comes up again.
 */
export class FootnoteRegistry {
  private readonly byKey = new Map<string, Footnote>();

  constructor(
    private readonly ideas: ReadonlyMap<string, Node>,
    private readonly library: ReadonlyMap<string, LibraryCitationEntry> = new Map(),
  ) {}

  /** The idea itself, when it is still on the canvas. */
  idea(id: string): Node | undefined {
    return this.ideas.get(id);
  }

  /** Resolve the scholarly `ReferenceSource` for a canvas idea (preferring its linked Evidence Library entry). */
  sourceOfIdea(idea: Node | undefined): ReferenceSource | undefined {
    if (!idea) return undefined;
    const entryId = linkedLibraryEntryId(idea);
    const libEntry = entryId ? this.library.get(entryId) : undefined;
    if (libEntry) return referenceSourceFromMetadata(libEntry.metadata);
    return idea.source;
  }

  /** Resolve the scholarly `ReferenceSource` for a library entry id. */
  sourceOfLibrary(entryId: string): ReferenceSource | undefined {
    const entry = this.library.get(entryId);
    return entry ? referenceSourceFromMetadata(entry.metadata) : undefined;
  }

  /** The idea's current title, falling back to the label saved in the document. */
  titleOf(id: string, label: string): string {
    return this.ideas.get(id)?.title || label || 'Untitled idea';
  }

  /** Display label for an inline `sourceRef` mention. */
  libraryTitleOf(entryId: string, label: string, page: number | null = null): string {
    const entry = this.library.get(entryId);
    const base = entry ? shortLibraryLabel(entry.metadata, label) : label || 'Untitled source';
    return page !== null && entry ? `${base}, p. ${page}` : base;
  }

  noteFor(id: string, label: string): Footnote {
    const existing = this.byKey.get(id);
    if (existing) return existing;
    const idea = this.ideas.get(id);
    const resolvedSource = this.sourceOfIdea(idea);
    const note: Footnote = {
      number: this.byKey.size + 1,
      ideaId: id,
      title: this.titleOf(id, label),
      typeName: idea ? nodeTypeLabel(idea.type) : null,
      excerpt: idea ? excerptOf(idea.body) : '',
      links: idea ? linksOf(idea.body) : [],
      ...(resolvedSource ? { source: resolvedSource } : {}),
    };
    this.byKey.set(id, note);
    return note;
  }

  noteForLibrary(entryId: string, label: string, page: number | null = null, quote: string | null = null): Footnote {
    const key = page !== null ? `lib:${entryId}:p${page}` : `lib:${entryId}`;
    const existing = this.byKey.get(key);
    if (existing) return existing;
    const entry = this.library.get(entryId);
    const resolvedSource = entry ? referenceSourceFromMetadata(entry.metadata) : undefined;
    const fullTitle =
      typeof entry?.metadata.title === 'string' && entry.metadata.title.trim()
        ? entry.metadata.title.trim()
        : this.libraryTitleOf(entryId, label);
    const links: string[] = [];
    if (resolvedSource?.doi) links.push(`https://doi.org/${resolvedSource.doi}`);
    else if (resolvedSource?.url) links.push(resolvedSource.url);
    const note: Footnote = {
      number: this.byKey.size + 1,
      ideaId: key,
      title: page !== null ? `${fullTitle} (p. ${page})` : fullTitle,
      typeName: entry ? 'Evidence Library' : null,
      excerpt: quote ? excerptOf(quote) : '',
      links,
      ...(resolvedSource ? { source: resolvedSource } : {}),
    };
    this.byKey.set(key, note);
    return note;
  }

  all(): Footnote[] {
    return [...this.byKey.values()];
  }
}
