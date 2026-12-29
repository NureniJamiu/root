/**
 * Download the open document as Markdown, Word, PDF, LaTeX or BibTeX, its idea
 * citations turned into notes/references. Browser glue around the pure
 * exporters: reads the canvas ideas, fetches images and saves the file.
 * Imported on demand from the document pane, so neither exporter (nor the
 * `docx` library) loads until someone exports.
 */

import type { JSONContent } from '@tiptap/core';

import { useCanvasStore } from '../../data';
import type { Node } from '../../data';
import type { PublicationMetadataInput } from '../../lib/citation';
import { useLibraryStore } from '../../library';

import { documentToBibtex } from './bibtex';
import { rulesToPdfLayout } from '../formattingProfile';
import type { FormattingRules } from '../formattingProfile';
import { loadExportImage } from './loadImage';
import { documentToMarkdown } from './markdown';
import { documentToLatex, documentToOverleafZip } from './latex';
import type { CitationMode, LibraryCitationEntry } from './notes';

export { documentToLatex, documentToOverleafZip } from './latex';
export type { LatexDocumentClass, LatexExportInput, OverleafZipExportInput } from './latex';
export type { CitationMode } from './notes';
export type { PdfLayoutConfig } from './pdf';

export type ExportFormat = 'markdown' | 'docx' | 'pdf' | 'bibtex' | 'latex' | 'overleaf';

const EXTENSIONS: Record<ExportFormat, string> = { markdown: 'md', docx: 'docx', pdf: 'pdf', bibtex: 'bib', latex: 'tex', overleaf: 'zip' };

/** Thrown when there is nothing to export; its message is meant for the reader. */
export class NothingToExport extends Error {}

function canvasIdeas(): Map<string, Node> {
  return new Map(useCanvasStore.getState().canvas.nodes.map((n) => [n.id, n]));
}

function projectLibraryEntries(): Map<string, LibraryCitationEntry> {
  const libState = useLibraryStore.getState();
  const accepted = new Set<string>();
  if (libState.activeProjectId) {
    for (const inc of libState.inclusionsByProject[libState.activeProjectId] ?? []) {
      if (inc.status === 'accepted') accepted.add(inc.entryId);
    }
  }
  return new Map(
    libState.entries
      .filter((e) => !libState.activeProjectId || accepted.has(e.id))
      .map((e) => [e.id, { id: e.id, metadata: e.metadata as PublicationMetadataInput }]),
  );
}

function absolute(src: string): string {
  try {
    return new URL(src, window.location.href).href;
  } catch {
    return src;
  }
}

/** A file name from the document title. */
export function exportFileName(title: string, format: ExportFormat): string {
  const base =
    title
      .trim()
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, 80)
      .trim() || 'Untitled document';
  return `${base}.${EXTENSIONS[format]}`;
}

function save(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Build the file for `format` and hand it to the browser to save. */
export async function exportDocument(
  format: ExportFormat,
  doc: { readonly title: string; readonly content: JSONContent },
  citations: CitationMode = 'notes',
  formatting: FormattingRules | null = null,
): Promise<void> {
  const ideas = canvasIdeas();
  const library = projectLibraryEntries();
  let blob: Blob;
  if (format === 'markdown') {
    const text = documentToMarkdown({ title: doc.title, content: doc.content, ideas, library, resolveSrc: absolute, citations });
    blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  } else if (format === 'latex') {
    const text = documentToLatex({ title: doc.title, content: doc.content, ideas, library, resolveSrc: absolute, citations });
    blob = new Blob([text], { type: 'application/x-tex;charset=utf-8' });
  } else if (format === 'overleaf') {
    blob = await documentToOverleafZip({
      title: doc.title,
      content: doc.content,
      ideas,
      library,
      resolveSrc: absolute,
      citations,
      loadImage: loadExportImage,
    });
  } else if (format === 'bibtex') {
    const { text, count } = documentToBibtex(doc.content, ideas, library);
    if (count === 0) throw new NothingToExport('None of the ideas or library entries this document cites has a source yet.');
    blob = new Blob([text], { type: 'application/x-bibtex;charset=utf-8' });
  } else if (format === 'pdf') {
    const { documentToPdf } = await import('./pdf');
    blob = await documentToPdf({
      title: doc.title,
      content: doc.content,
      ideas,
      library,
      loadImage: loadExportImage,
      citations,
      ...(formatting ? { layout: rulesToPdfLayout(formatting) } : {}),
    });
  } else {
    const { documentToDocx } = await import('./docx');
    blob = await documentToDocx({
      title: doc.title,
      content: doc.content,
      ideas,
      library,
      loadImage: loadExportImage,
      citations,
      formatting,
    });
  }
  save(blob, exportFileName(doc.title, format));
}
