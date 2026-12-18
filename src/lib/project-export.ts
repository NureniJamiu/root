/**
 * A complete, machine-readable archive of one project.
 *
 * The JSON is the canonical form: everything needed to re-read the project
 * outside Root, with the canvas in the same shape the app stores. The ZIP adds
 * Markdown documents, images and a README so the archive is usable without the
 * app. Library originals are opt-in (`includeOriginals`), because they are the
 * largest files and may be copyrighted.
 */

import type { JSONContent } from '@tiptap/core';

import { CANVAS_SCHEMA_VERSION } from '../data/schema';
import type { Canvas } from '../data';
import { documentToMarkdown } from '../editor/export/markdown';
import type { LibraryCitationEntry } from '../editor/export/notes';
import type { ChangeEvent, SnapshotSummary } from './audit-store';
import type { ObjectComment } from './comment-store';
import type { DocumentDetail } from './document-store';
import type { LibraryEntry, ProjectInclusion } from './library-store';
import type { FormattingProfile } from '../editor/formattingProfile';

export interface ProjectExportInput {
  readonly project: {
    readonly id: string;
    readonly title: string;
    readonly nodeCount: number;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly canvas: Canvas;
  };
  readonly documents: readonly DocumentDetail[];
  readonly comments: readonly ObjectComment[];
  readonly events: readonly ChangeEvent[];
  readonly snapshots: readonly SnapshotSummary[];
  readonly inclusions: readonly ProjectInclusion[];
  readonly entries: readonly LibraryEntry[];
  readonly formattingProfiles: readonly FormattingProfile[];
  readonly generatedAt: string;
}

export interface ExportedInclusion {
  readonly entryId: string;
  readonly status: string;
  readonly relevance: string;
  readonly reason: string | null;
  readonly metadata: Record<string, unknown>;
}

export interface ProjectExport {
  readonly format: 'root-project';
  readonly schemaVersion: number;
  readonly generatedAt: string;
  readonly project: {
    readonly id: string;
    readonly title: string;
    readonly nodeCount: number;
    readonly createdAt: string;
    readonly updatedAt: string;
  };
  readonly canvas: Canvas;
  readonly documents: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly content: JSONContent;
    readonly structure: unknown;
    readonly wordCount: number;
    readonly revision: number;
    readonly createdAt: string;
    readonly updatedAt: string;
  }>;
  readonly comments: readonly ObjectComment[];
  readonly history: {
    readonly events: readonly ChangeEvent[];
    readonly snapshots: readonly SnapshotSummary[];
  };
  readonly library: {
    readonly inclusions: readonly ExportedInclusion[];
  };
  readonly formattingProfiles: readonly FormattingProfile[];
}

/** The export as plain JSON: the canonical archive, and what the ZIP wraps. */
export function buildProjectExport(input: ProjectExportInput): ProjectExport {
  const entries = new Map(input.entries.map((entry) => [entry.id, entry]));
  const inclusions: ExportedInclusion[] = input.inclusions
    .filter((inclusion) => inclusion.status === 'accepted')
    .map((inclusion) => ({
      entryId: inclusion.entryId,
      status: inclusion.status,
      relevance: inclusion.relevance,
      reason: inclusion.reason,
      metadata: entries.get(inclusion.entryId)?.metadata ?? {},
    }));

  return {
    format: 'root-project',
    schemaVersion: CANVAS_SCHEMA_VERSION,
    generatedAt: input.generatedAt,
    project: {
      id: input.project.id,
      title: input.project.title,
      nodeCount: input.project.nodeCount,
      createdAt: input.project.createdAt,
      updatedAt: input.project.updatedAt,
    },
    canvas: input.project.canvas,
    documents: input.documents.map((document) => ({
      id: document.id,
      title: document.title,
      content: document.content,
      structure: document.structure,
      wordCount: document.wordCount,
      revision: document.revision,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
    })),
    comments: input.comments,
    history: { events: input.events, snapshots: input.snapshots },
    library: { inclusions },
    formattingProfiles: input.formattingProfiles,
  };
}

/** `study-2026-01-01.json` / `.zip`: safe to save on any filesystem. */
export function projectExportFileName(title: string, extension: 'json' | 'zip', at = new Date()): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  const date = at.toISOString().slice(0, 10);
  return `${slug || 'project'}-${date}.${extension}`;
}

function libraryCitationMap(entries: readonly LibraryEntry[]): Map<string, LibraryCitationEntry> {
  return new Map(entries.map((entry) => [entry.id, { id: entry.id, metadata: entry.metadata }]));
}

function safeName(value: string, fallback: string): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return cleaned || fallback;
}

function imageExtension(mime: string): string {
  const subtype = mime.split('/')[1]?.split('+')[0] ?? 'png';
  if (subtype === 'jpeg') return 'jpg';
  if (subtype === 'svg') return 'svg';
  return subtype.replace(/[^a-z0-9]/gi, '') || 'png';
}

/** A `data:` URL's bytes and mime, or `null` when it is not an inline image. */
function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes, mime: match[1]! };
}

const README = (projectTitle: string, includeOriginals: boolean): string =>
  `Root project archive: ${projectTitle}

project.json      The complete project: canvas, documents, comments, history,
                  accepted evidence and formatting profiles. The canvas uses
                  Root's storage schema (version ${CANVAS_SCHEMA_VERSION}).
documents/        Each document as Markdown, with its citations as footnotes.
images/           Images embedded on canvas cards.
library/          inclusions.json: the accepted sources this project cites.
${includeOriginals ? 'library/originals/  The source files themselves, as uploaded.\n' : ''}
Originals of library entries are ${includeOriginals ? 'included' : 'not included'}; they are
personal library files, and a project only refers to them.
`;

export interface ZipProjectOptions {
  readonly includeOriginals?: boolean;
  /** Reads an original file; supplied by the server so the archive can include it. */
  readonly readOriginal?: (entryId: string) => Promise<{ bytes: Uint8Array; mime: string } | null>;
}

/**
 * Wrap an export in a ZIP. `jszip` is loaded on demand: the JSON path needs no
 * compression, and the dependency stays out of the hot path.
 */
export async function buildProjectZip(
  exported: ProjectExport,
  input: ProjectExportInput,
  options: ZipProjectOptions = {},
): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const includeOriginals = options.includeOriginals === true;

  zip.file('project.json', JSON.stringify(exported, null, 2));
  zip.file('README.txt', README(exported.project.title, includeOriginals));

  const citations = libraryCitationMap(input.entries);
  const ideas = new Map(exported.canvas.nodes.map((node) => [node.id, node]));
  const usedNames = new Set<string>();
  for (const document of input.documents) {
    const base = safeName(document.title, 'untitled-document');
    let name = `${base}.md`;
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${base}-${n++}.md`;
    usedNames.add(name.toLowerCase());
    const markdown = documentToMarkdown({
      title: document.title,
      content: document.content,
      ideas,
      library: citations,
    });
    zip.file(`documents/${name}`, markdown);
  }

  for (const node of exported.canvas.nodes) {
    for (const image of node.images) {
      const decoded = decodeDataUrl(image.dataUrl);
      if (!decoded) continue;
      zip.file(`images/${image.id}.${imageExtension(decoded.mime)}`, decoded.bytes);
    }
  }

  zip.file('library/inclusions.json', JSON.stringify(exported.library.inclusions, null, 2));

  if (includeOriginals && options.readOriginal) {
    for (const inclusion of exported.library.inclusions) {
      const original = await options.readOriginal(inclusion.entryId);
      if (!original) continue;
      zip.file(
        `library/originals/${inclusion.entryId}.${imageExtension(original.mime)}`,
        original.bytes,
      );
    }
  }

  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
