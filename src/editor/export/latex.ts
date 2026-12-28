/**
 * A Root document as a LaTeX source file (.tex).
 *
 * Mirrors the Markdown/Word/PDF exporters: headings, lists, quotes, code,
 * tables, images, captions, automatic figure/table numbering, lists of
 * figures/tables and cross-references carry over. Figures and tables get
 * `\caption` and `\label`; cross-references become `Figure~\ref{fig:...}` or
 * `Table~\ref{tab:...}`, so LaTeX resolves the number from document order and
 * renumbers automatically when blocks move. Pure and synchronous.
 */

import type { JSONContent } from '@tiptap/core';

import type { Node } from '../../data';
import type { Run } from '../../lib/citation';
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

import { FootnoteRegistry, citationTarget, footnoteRuns, ideaTarget } from './notes';
import type { CitationMode, LibraryCitationEntry } from './notes';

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
  private readonly cursors: Record<CaptionKind, number> = { figure: 0, table: 0 };

  constructor(
    ideas: ReadonlyMap<string, Node>,
    library: ReadonlyMap<string, LibraryCitationEntry>,
    private readonly resolveSrc: (src: string) => string,
    private readonly captions: CaptionIndex,
    private readonly citations: CitationMode,
  ) {
    this.notes = new FootnoteRegistry(ideas, library);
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
      if (node.type === 'text') out += this.text(node);
      else if (node.type === 'hardBreak') out += '\\\\\n';
      else if (node.type === IDEA_REF) {
        const target = ideaTarget(node);
        if (!target) continue;
        const note = this.notes.noteFor(target.id, target.label);
        out += `${escapeLatex(this.notes.titleOf(target.id, target.label))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
      } else if (node.type === IDEA_CARD) {
        const target = ideaTarget(node);
        if (!target) continue;
        const note = this.notes.noteFor(target.id, target.label);
        out += `${escapeLatex(this.notes.titleOf(target.id, target.label))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
      } else if (node.type === SOURCE_REF) {
        const target = citationTarget(node);
        if (!target || target.kind !== 'library') continue;
        const note = this.notes.noteForLibrary(target.entryId, target.label, target.page, target.quote);
        out += `${escapeLatex(this.notes.libraryTitleOf(target.entryId, target.label, target.page))}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
      } else if (node.type === CROSS_REF) {
        const resolution = resolveCrossReference(node, this.captions);
        if (resolution.resolved && resolution.targetId) {
          const kindLabel = resolution.kind === 'figure' ? 'Figure' : 'Table';
          out += `${kindLabel}~\\ref{${latexCaptionLabel(resolution.kind, resolution.targetId)}}`;
        } else {
          out += escapeLatex(crossRefText(node, this.captions));
        }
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
        const command = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'][level - 1]!;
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
      case 'orderedList':
        return `\\begin{enumerate}\n${this.list(node, false)}\n\\end{enumerate}`;
      case 'table':
        return this.table(node);
      case IDEA_CARD:
        return this.ideaCard(node);
      default:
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
    const note = this.notes.noteFor(target.id, target.label);
    const idea = this.notes.idea(target.id);
    const head = `\\textbf{${escapeLatex(this.notes.titleOf(target.id, target.label))}}\\footnote{${runsToLatex(footnoteRuns(note, this.citations))}}`;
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
}: LatexExportInput): string {
  // Only accepted tracked changes leave the app.
  const content = resolveTrackedChanges(rawContent, 'accepted');
  const captions = analyzeCaptions(content);
  const writer = new LatexWriter(ideas, library, resolveSrc, captions, citations);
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

  const preamble = [
    '\\documentclass{article}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage{graphicx}',
    '\\usepackage[normalem]{ulem}',
    '\\usepackage{soul}',
    '\\usepackage{xcolor}',
    '\\usepackage{hyperref}',
  ];
  return `${[...preamble, '\\begin{document}', ...parts, '\\end{document}'].join('\n\n')}\n`;
}
