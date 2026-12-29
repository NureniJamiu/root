/**
 * A Root document as a LaTeX source file (.tex) or an Overleaf-ready ZIP package.
 *
 * Mirrors the Markdown/Word/PDF exporters: headings, lists, quotes, code,
 * tables, images, captions, automatic figure/table numbering, lists of
 * figures/tables and cross-references carry over. Figures and tables get
 * `\caption` and `\label`; cross-references become `Figure~\ref{fig:...}` or
 * `Table~\ref{tab:...}`, so LaTeX resolves the number from document order and
 * renumbers automatically when blocks move.
 *
 * Supports article and thesis/report document classes, BibTeX integration
 * (`\cite{...}` and `references.bib`), and bundling into an Overleaf-ready ZIP.
 */

import type { JSONContent } from '@tiptap/core';

import type { Node } from '../../data';
import { bibKey } from '../../lib/citation';
import type { ReferenceSource, Run } from '../../lib/citation';
import {
  analyzeCaptions,
  captionOf,
  crossRefText,
  figureImageOf,
  latexCaptionLabel,
  resolveCrossReference,
} from '../captions';
import type { CaptionEntry, CaptionIndex, CaptionKind } from '../captions';
import { CROSS_REF, FIGURE, IDEA_CARD, IDEA_REF, SOURCE_REF } from '../links';
import { resolveTrackedChanges } from '../trackedChanges';

import { documentToBibtex } from './bibtex';
import { FootnoteRegistry, citationTarget, footnoteRuns, ideaTarget } from './notes';
import type { CitationMode, LibraryCitationEntry } from './notes';

export type LatexDocumentClass = 'article' | 'report' | 'thesis';

export interface LatexExportInput {
  readonly title: string;
  readonly content: JSONContent;
  readonly ideas: ReadonlyMap<string, Node>;
  readonly library?: ReadonlyMap<string, LibraryCitationEntry>;
  /** Turns an image `src` into a path/address to include. */
  readonly resolveSrc?: (src: string) => string;
  /** How footnotes describe cited ideas; a style also adds a reference list. */
  readonly citations?: CitationMode;
  /** Emit \listoffigures / \listoftables when captioned blocks exist (default true). */
  readonly generateLists?: boolean;
  /** LaTeX document class: 'article' (default), 'report', or 'thesis'. */
  readonly documentClass?: LatexDocumentClass;
  /** Name of the bibliography file (e.g. 'references.bib') to emit \cite and \bibliography. */
  readonly bibliographyFile?: string;
}

export interface OverleafZipExportInput extends LatexExportInput {
  /** Optional image loader function returning raw file bytes for bundling into the ZIP. */
  readonly loadImage?: (src: string) => Promise<Uint8Array | ArrayBuffer | null>;
}

/** Escape the ten TeX special characters in plain text. */
export function escapeLatex(text: string): string {
  const replacements: Record<string, string> = {
    '\\': '\\textbackslash{}',
    '{': '\\{',
    '}': '\\}',
    $: '\\$',
    '&': '\\&',
    '#': '\\#',
    '%': '\\%',
    _: '\\_',
    '^': '\\textasciicircum{}',
    '~': '\\textasciitilde{}',
  };
  return text.replace(/[\\{}$&#%_^~]/g, (char) => replacements[char]!);
}

function runsToLatex(runs: readonly Run[]): string {
  return runs
    .map((r) => (r.italic ? `\\textit{${escapeLatex(r.text)}}` : escapeLatex(r.text)))
    .join('');
}

class LatexWriter {
  readonly notes: FootnoteRegistry;
  private readonly ideas: ReadonlyMap<string, Node>;
  private readonly resolveSrc: (src: string) => string;
  private readonly captions: CaptionIndex;
  private readonly citations: CitationMode;
  private readonly documentClass: LatexDocumentClass;
  private readonly bibliographyFile?: string;
  private readonly cursors: Record<CaptionKind, number> = { figure: 0, table: 0 };
  private readonly bibKeys = new Map<string, string>();
  private readonly takenKeys = new Set<string>();

  constructor(
    ideas: ReadonlyMap<string, Node>,
    library: ReadonlyMap<string, LibraryCitationEntry>,
    resolveSrc: (src: string) => string,
    captions: CaptionIndex,
    citations: CitationMode,
    documentClass: LatexDocumentClass = 'article',
    bibliographyFile?: string,
  ) {
    this.ideas = ideas;
    this.resolveSrc = resolveSrc;
    this.captions = captions;
    this.citations = citations;
    this.documentClass = documentClass;
    this.bibliographyFile = bibliographyFile;
    this.notes = new FootnoteRegistry(ideas, library);
  }

  private getBibKey(target: { kind: 'library'; entryId: string } | { kind: 'idea'; id: string }): string | null {
    const key = target.kind === 'library' ? `lib:${target.entryId}` : `idea:${target.id}`;
    const cached = this.bibKeys.get(key);
    if (cached) return cached;
    const source: ReferenceSource | undefined =
      target.kind === 'library'
        ? this.notes.sourceOfLibrary(target.entryId)
        : this.notes.sourceOfIdea(this.ideas.get(target.id));
    if (!source) return null;
    const generated = bibKey(source, this.takenKeys);
    this.bibKeys.set(key, generated);
    return generated;
  }

  private entryFor(kind: CaptionKind, node: JSONContent): CaptionEntry | null {
    const list = kind === 'figure' ? this.captions.figures : this.captions.tables;
    const index = this.cursors[kind]++;
    const id = typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : null;
    const byId = id ? this.captions.byId.get(id) : undefined;
    if (byId && byId.kind === kind) return byId;
    return list[index] ?? null;
  }

  inline(nodes: readonly JSONContent[] | undefined): string {
    let out = '';
    for (const node of nodes ?? []) {
      if (node.type === 'text') {
        out += this.text(node);
      } else if (node.type === 'hardBreak') {
        out += '\\\\\n';
      } else if (node.type === IDEA_REF) {
        const target = ideaTarget(node);
        if (!target) continue;
        const bKey = this.bibliographyFile ? this.getBibKey({ kind: 'idea', id: target.id }) : null;
        if (bKey) {
          out += `~\\cite{${bKey}}`;
        } else {
          const note = this.notes.noteFor(target.id, target.label);
          out += `${escapeLatex(this.notes.titleOf(target.id, target.label))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
        }
      } else if (node.type === IDEA_CARD) {
        const target = ideaTarget(node);
        if (!target) continue;
        const bKey = this.bibliographyFile ? this.getBibKey({ kind: 'idea', id: target.id }) : null;
        if (bKey) {
          out += `~\\cite{${bKey}}`;
        } else {
          const note = this.notes.noteFor(target.id, target.label);
          out += `${escapeLatex(this.notes.titleOf(target.id, target.label))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
        }
      } else if (node.type === SOURCE_REF) {
        const target = citationTarget(node);
        if (!target || target.kind !== 'library') continue;
        const bKey = this.bibliographyFile ? this.getBibKey(target) : null;
        if (bKey) {
          const pageOpt = target.page ? `[p.~${target.page}]` : '';
          out += `~\\cite${pageOpt}{${bKey}}`;
        } else {
          const note = this.notes.noteForLibrary(target.entryId, target.label, target.page, target.quote);
          out += `${escapeLatex(this.notes.libraryTitleOf(target.entryId, target.label, target.page))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
        }
      } else if (node.type === CROSS_REF) {
        const resolution = resolveCrossReference(node, this.captions);
        if (resolution.resolved && resolution.targetId) {
          const kindLabel = resolution.kind === 'figure' ? 'Figure' : 'Table';
          out += `${kindLabel}~\\ref{${latexCaptionLabel(resolution.kind, resolution.targetId)}}`;
        } else {
          out += escapeLatex(crossRefText(node, this.captions));
        }
      } else {
        // Fallback for unsupported inline nodes: preserve text or child content
        if (node.text) out += this.text(node);
        else if (node.content) out += this.inline(node.content);
      }
    }
    return out;
  }

  private text(node: JSONContent): string {
    const has = (type: string) => node.marks?.some((m) => m.type === type) ?? false;
    let inner = escapeLatex(node.text ?? '');
    if (has('code')) inner = `\\texttt{${inner}}`;
    if (has('bold')) inner = `\\textbf{${inner}}`;
    if (has('italic')) inner = `\\textit{${inner}}`;
    if (has('strike')) inner = `\\sout{${inner}}`;
    if (has('highlight')) inner = `\\hl{${inner}}`;
    const link = node.marks?.find((m) => m.type === 'link');
    if (typeof link?.attrs?.href === 'string') {
      inner = `\\href{${escapeLatex(link.attrs.href)}}{${inner}}`;
    }
    return inner;
  }

  /** Blocks separated by blank lines. */
  blocks(nodes: readonly JSONContent[] | undefined): string {
    return (nodes ?? [])
      .map((node) => this.block(node))
      .filter((value) => value.trim() !== '')
      .join('\n\n');
  }

  block(node: JSONContent): string {
    switch (node.type) {
      case 'paragraph':
        return `${this.inline(node.content)}\n`;
      case 'heading': {
        const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
        const isThesis = this.documentClass === 'thesis' || this.documentClass === 'report';
        const commands = isThesis
          ? ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']
          : ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
        const command = commands[level - 1]!;
        return `\\${command}{${this.inline(node.content)}}`;
      }
      case 'blockquote':
        return `\\begin{quote}\n${this.blocks(node.content)}\n\\end{quote}`;
      case 'codeBlock': {
        const raw = (node.content ?? []).map((t) => t.text ?? '').join('');
        return `\\begin{verbatim}\n${raw}\n\\end{verbatim}`;
      }
      case 'horizontalRule':
        return '\\hrulefill';
      case FIGURE:
        return this.figure(node);
      case 'image': {
        if (captionOf(node)) return this.figure(node);
        const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
        if (!src) return '';
        return `\\begin{center}\n\\includegraphics[width=\\linewidth]{${escapeLatex(this.resolveSrc(src))}}\n\\end{center}`;
      }
      case 'bulletList':
        return `\\begin{itemize}\n${this.list(node, false)}\n\\end{itemize}`;
      case 'taskList':
        return `\\begin{itemize}\n${this.list(node, true)}\n\\end{itemize}`;
      case 'orderedList': {
        const start = Number(node.attrs?.start);
        const setCounter = Number.isInteger(start) && start > 1 ? `\\setcounter{enumi}{${start - 1}}\n` : '';
        return `\\begin{enumerate}\n${setCounter}${this.list(node, false)}\n\\end{enumerate}`;
      }
      case 'table':
        return this.table(node);
      case IDEA_CARD:
        return this.ideaCard(node);
      default:
        // Graceful fallback for unsupported or custom TipTap block constructs:
        // Recursively extract and render inline or child blocks so content is never lost.
        return node.content ? this.blocks(node.content) : '';
    }
  }

  private list(node: JSONContent, tasks: boolean): string {
    return (node.content ?? [])
      .map((item) => {
        const prefix = tasks ? (item.attrs?.checked ? '[x] ' : '[ ] ') : '';
        const blocks = (item.content ?? []).map((child) => this.block(child));
        const first = blocks.shift() ?? '';
        const rest = blocks.length > 0 ? `\n${blocks.join('\n\n')}` : '';
        return `\\item ${prefix}${first.trim()}${rest}`;
      })
      .join('\n');
  }

  private figure(node: JSONContent): string {
    const image = figureImageOf(node);
    const entry = this.entryFor('figure', node);
    const src = typeof image?.attrs?.src === 'string' ? image.attrs.src : '';
    const lines = ['\\begin{figure}[htbp]', '\\centering'];
    if (src) lines.push(`\\includegraphics[width=\\linewidth]{${escapeLatex(this.resolveSrc(src))}}`);
    if (entry) {
      lines.push(`\\caption{${escapeLatex(entry.caption)}}`);
      lines.push(`\\label{${latexCaptionLabel('figure', entry.id)}}`);
    }
    lines.push('\\end{figure}');
    return lines.join('\n');
  }

  private table(node: JSONContent): string {
    const rows = node.content ?? [];
    if (rows.length === 0) return '';
    const cols = Math.max(1, ...rows.map((row) => row.content?.length ?? 0));
    const entry = captionOf(node) ? this.entryFor('table', node) : null;
    const lines = ['\\begin{table}[htbp]', '\\centering'];
    if (entry) {
      lines.push(`\\caption{${escapeLatex(entry.caption)}}`);
      lines.push(`\\label{${latexCaptionLabel('table', entry.id)}}`);
    }
    lines.push(`\\begin{tabular}{${'l'.repeat(cols)}}`);
    lines.push('\\hline');
    rows.forEach((row, rowIdx) => {
      const cells = Array.from({ length: cols }, (_, i) => {
        const cell = row.content?.[i];
        const content = (cell?.content ?? [])
          .map((paragraph) => this.inline(paragraph.content))
          .filter(Boolean)
          .join(' ');
        return cell?.type === 'tableHeader' && content ? `\\textbf{${content}}` : content;
      });
      lines.push(`${cells.join(' & ')} \\\\`);
      if (rowIdx === 0 && rows.length > 1) lines.push('\\hline');
    });
    lines.push('\\hline');
    lines.push('\\end{tabular}', '\\end{table}');
    return lines.join('\n');
  }

  private ideaCard(node: JSONContent): string {
    const target = ideaTarget(node);
    if (!target) return '';
    const bKey = this.bibliographyFile ? this.getBibKey({ kind: 'idea', id: target.id }) : null;
    const citeOrFootnote = bKey
      ? `~\\cite{${bKey}}`
      : `\\footnote{${runsToLatex(footnoteRuns(this.notes.noteFor(target.id, target.label), this.citations))}}`;
    const idea = this.notes.idea(target.id);
    const head = `\\textbf{${escapeLatex(this.notes.titleOf(target.id, target.label))}}${citeOrFootnote}`;
    const body = idea?.body.trim() ? `\n\n${escapeLatex(idea.body.trim())}` : '';
    return `\\begin{quote}\n${head}${body}\n\\end{quote}`;
  }
}

/** The document as a stand-alone LaTeX source file. */
export function documentToLatex({
  title,
  content: rawContent,
  ideas,
  library = new Map(),
  resolveSrc = (src) => src,
  citations = 'notes',
  generateLists = true,
  documentClass = 'article',
  bibliographyFile,
}: LatexExportInput): string {
  // Only accepted tracked changes leave the app.
  const content = resolveTrackedChanges(rawContent, 'accepted');
  const captions = analyzeCaptions(content);
  const writer = new LatexWriter(
    ideas,
    library,
    resolveSrc,
    captions,
    citations,
    documentClass,
    bibliographyFile,
  );
  const parts: string[] = [];
  const cleanTitle = title.trim();
  if (cleanTitle) {
    parts.push(`\\title{${escapeLatex(cleanTitle)}}`);
    parts.push('\\maketitle');
  }
  if (generateLists) {
    if (captions.figures.length > 0) parts.push('\\listoffigures');
    if (captions.tables.length > 0) parts.push('\\listoftables');
  }
  const body = writer.blocks(content.content);
  if (body) parts.push(body);

  if (bibliographyFile) {
    const bibBase = bibliographyFile.replace(/\.bib$/i, '');
    parts.push(`\\bibliographystyle{plain}\n\\bibliography{${bibBase}}`);
  }

  const texClass = documentClass === 'thesis' || documentClass === 'report' ? 'report' : 'article';
  const preamble = [
    `\\documentclass{${texClass}}`,
    '\\usepackage[T1]{fontenc}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage{graphicx}',
    '\\usepackage[normalem]{ulem}',
    '\\usepackage{soul}',
    '\\usepackage{xcolor}',
    '\\usepackage{hyperref}',
  ];
  if (bibliographyFile) {
    preamble.push('\\usepackage{cite}');
  }
  return `${[...preamble, '\\begin{document}', ...parts, '\\end{document}'].join('\n\n')}\n`;
}

/**
 * Packages the manuscript into an Overleaf-ready ZIP archive containing:
 * - `main.tex`: the LaTeX document configured with native figures, tables, cross-references and citations
 * - `references.bib`: BibTeX entries for cited sources (when present)
 * - `images/`: local bundled image assets referenced in `\includegraphics`
 */
export async function documentToOverleafZip({
  title,
  content,
  ideas,
  library = new Map(),
  resolveSrc = (src) => src,
  citations = 'notes',
  generateLists = true,
  documentClass = 'article',
  bibliographyFile,
  loadImage,
}: OverleafZipExportInput): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();

  const { text: bibText, count: bibCount } = documentToBibtex(content, ideas, library);
  const bibFileName = bibliographyFile || 'references.bib';
  if (bibCount > 0) {
    zip.file(bibFileName, bibText);
  }

  // Map image src to local bundle paths (e.g. images/figure_1.png)
  const imageMap = new Map<string, string>();
  let imageCounter = 0;
  const collectImages = (node: JSONContent) => {
    const src = typeof node.attrs?.src === 'string' ? node.attrs.src.trim() : '';
    if (src && !imageMap.has(src)) {
      imageCounter++;
      const cleanSrc = src.split('?')[0]!.split('#')[0]!;
      const match = cleanSrc.match(/\.([a-zA-Z0-9]+)$/);
      const ext = match ? match[1]!.toLowerCase() : 'png';
      imageMap.set(src, `images/figure_${imageCounter}.${ext}`);
    }
    for (const child of node.content ?? []) {
      collectImages(child);
    }
  };
  collectImages(content);

  if (loadImage) {
    for (const [src, localPath] of imageMap.entries()) {
      try {
        const data = await loadImage(src);
        if (data) {
          zip.file(localPath, data);
        }
      } catch {
        /* image loading failure degrades gracefully without crashing the export */
      }
    }
  }

  const tex = documentToLatex({
    title,
    content,
    ideas,
    library,
    resolveSrc: (src) => imageMap.get(src) ?? resolveSrc(src),
    citations,
    generateLists,
    documentClass,
    bibliographyFile: bibCount > 0 ? bibFileName : undefined,
  });
  zip.file('main.tex', tex);

  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}
