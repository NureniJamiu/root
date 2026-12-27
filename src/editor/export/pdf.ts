/**
 * A Root document as a paginated vector PDF (.pdf).
 *
 * Mirrors the Word and Markdown exporters: headings, lists, task items, quotes,
 * code blocks, tables and images carry over, every citation becomes a numbered
 * note, and choosing a referencing style appends a formatted reference list
 * with hanging indents. Accepts optional layout geometry (`pageSize`,
 * `marginsMm`, `fontFamily`, `bodyFontSizePt`, `lineSpacing`) so institutional
 * formatting profiles render directly to print-ready pages.
 *
 * Loaded on demand from `export/index.ts`; images are supplied through
 * `loadImage` so this module runs identically in Node tests and the browser.
 */

import type { JSONContent } from '@tiptap/core';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import type { PDFFont, PDFPage } from 'pdf-lib';

import type { Node } from '../../data';
import { CITATION_STYLES, type Run } from '../../lib/citation';
import {
  analyzeCaptions,
  captionOf,
  crossRefText,
  figureImageOf,
  formatCaption,
} from '../captions';
import type { CaptionEntry, CaptionIndex, CaptionKind } from '../captions';
import { CROSS_REF, FIGURE, IDEA_CARD, IDEA_REF, SOURCE_REF } from '../links';
import { resolveTrackedChanges } from '../trackedChanges';

import type { LoadedImage } from './docx';
import { FootnoteRegistry, citationTarget, footnoteRuns, ideaTarget, referenceList } from './notes';
import type { CitationMode, LibraryCitationEntry } from './notes';

export interface PdfLayoutConfig {
  readonly pageSize?: 'A4' | 'Letter';
  readonly marginsMm?: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  readonly fontFamily?: 'serif' | 'sans';
  readonly bodyFontSizePt?: number;
  readonly lineSpacing?: number;
}

export interface PdfExportInput {
  readonly title: string;
  readonly content: JSONContent;
  readonly ideas: ReadonlyMap<string, Node>;
  readonly library?: ReadonlyMap<string, LibraryCitationEntry>;
  readonly loadImage?: (src: string) => Promise<LoadedImage | null>;
  readonly citations?: CitationMode;
  readonly layout?: PdfLayoutConfig;
  /** Core document properties. `author` is written only when the document is not anonymised. */
  readonly metadata?: {
    readonly author?: string;
    readonly subject?: string;
    readonly keywords?: readonly string[];
  };
  /** Strip author metadata, running headers and footers (double-blind review). */
  readonly anonymise?: boolean;
  /** Running header for the submitted (non-anonymous) manuscript. */
  readonly headerText?: string | null;
  /** Running footer, typically the corresponding author's contact line. */
  readonly footerText?: string | null;
  /** Generate a List of Figures / List of Tables when captioned blocks exist (default true). */
  readonly generateLists?: boolean;
}

const MM_TO_PT = 72 / 25.4;

const PAGE_DIMENSIONS: Record<'A4' | 'Letter', readonly [number, number]> = {
  A4: [595.28, 841.89],
  Letter: [612, 792],
};

const DEFAULT_MARGINS_MM = { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 };

interface FontSet {
  readonly regular: PDFFont;
  readonly bold: PDFFont;
  readonly italic: PDFFont;
  readonly boldItalic: PDFFont;
  readonly code: PDFFont;
}

interface StyledSpan {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly code?: boolean;
  readonly strike?: boolean;
  readonly highlight?: boolean;
  readonly link?: boolean;
  readonly superscript?: boolean;
}

interface PositionedToken {
  readonly text: string;
  readonly font: PDFFont;
  readonly size: number;
  readonly width: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly code: boolean;
  readonly strike: boolean;
  readonly highlight: boolean;
  readonly link: boolean;
  readonly superscript: boolean;
}

const UNICODE_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/☑/g, '[x]'],
  [/☐/g, '[ ]'],
  [/✦/g, '*'],
  [/→/g, '->'],
  [/←/g, '<-'],
  [/↔/g, '<->'],
  [/\u00A0/g, ' '],
];

/** Ensure every code point in `raw` can be encoded by `font` without throwing. */
function safeTextForFont(raw: string, font: PDFFont): string {
  let normalized = raw;
  for (const [pattern, replacement] of UNICODE_REPLACEMENTS) {
    normalized = normalized.replace(pattern, replacement);
  }
  const allowed = new Set(font.getCharacterSet());
  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp === 9) {
      out += '    ';
    } else if (cp < 32) {
      // Skip control characters that PDF single-line drawText rejects.
      continue;
    } else if (allowed.has(cp)) {
      out += ch;
    } else {
      const ascii = ch.normalize('NFKD').replace(/[^\x20-\x7E]/g, '');
      out += ascii || '?';
    }
  }
  return out;
}

function pickFont(fonts: FontSet, span: StyledSpan): PDFFont {
  if (span.code) return fonts.code;
  if (span.bold && span.italic) return fonts.boldItalic;
  if (span.bold) return fonts.bold;
  if (span.italic) return fonts.italic;
  return fonts.regular;
}

/** Break styled spans into wrapping tokens (words + trailing whitespace). */
function tokenizeSpans(spans: readonly StyledSpan[], fonts: FontSet, baseSize: number): PositionedToken[][] {
  const paragraphs: PositionedToken[][] = [[]];
  for (const span of spans) {
    const font = pickFont(fonts, span);
    const size = span.superscript ? Math.max(7, Math.round(baseSize * 0.72 * 10) / 10) : baseSize;
    const pieces = span.text.split('\n');
    pieces.forEach((piece, idx) => {
      if (idx > 0) paragraphs.push([]);
      const current = paragraphs[paragraphs.length - 1]!;
      const chunks = piece.match(/\S+\s*|\s+/g) ?? [];
      for (const rawChunk of chunks) {
        const text = safeTextForFont(rawChunk, font);
        if (!text) continue;
        current.push({
          text,
          font,
          size,
          width: font.widthOfTextAtSize(text, size),
          bold: Boolean(span.bold),
          italic: Boolean(span.italic),
          code: Boolean(span.code),
          strike: Boolean(span.strike),
          highlight: Boolean(span.highlight),
          link: Boolean(span.link),
          superscript: Boolean(span.superscript),
        });
      }
    });
  }
  return paragraphs;
}

/** Wrap a token list to lines no wider than `firstLineWidth` / `nextLineWidth`. */
function wrapTokens(
  tokens: readonly PositionedToken[],
  firstLineWidth: number,
  nextLineWidth: number,
): PositionedToken[][] {
  if (tokens.length === 0) return [[]];
  const lines: PositionedToken[][] = [];
  let current: PositionedToken[] = [];
  let lineWidth = 0;
  let maxWidth = Math.max(36, firstLineWidth);

  const pushLine = (): void => {
    lines.push(current);
    current = [];
    lineWidth = 0;
    maxWidth = Math.max(36, nextLineWidth);
  };

  for (const token of tokens) {
    if (current.length === 0 && /^\s+$/.test(token.text)) continue;
    if (current.length > 0 && lineWidth + token.width > maxWidth) {
      pushLine();
      if (/^\s+$/.test(token.text)) continue;
    }
    if (token.width > maxWidth) {
      // Break an over-long unbroken string (e.g. a long URL or DOI) across lines.
      let slice = '';
      for (const ch of token.text) {
        const candidate = slice + ch;
        const w = token.font.widthOfTextAtSize(candidate, token.size);
        if (slice.length > 0 && lineWidth + w > maxWidth) {
          current.push({ ...token, text: slice, width: token.font.widthOfTextAtSize(slice, token.size) });
          pushLine();
          slice = ch;
        } else {
          slice = candidate;
        }
      }
      if (slice) {
        const w = token.font.widthOfTextAtSize(slice, token.size);
        current.push({ ...token, text: slice, width: w });
        lineWidth += w;
      }
    } else {
      current.push(token);
      lineWidth += token.width;
    }
  }
  if (current.length > 0 || lines.length === 0) lines.push(current);
  return lines;
}

interface DrawParagraphOptions {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly spaceBefore?: number;
  readonly spaceAfter?: number;
  readonly leftIndent?: number;
  readonly hangingIndent?: number;
  readonly quoteBar?: boolean;
  readonly shaded?: boolean;
  readonly keepWithNext?: number;
}

const INK = rgb(0.11, 0.11, 0.12);
const MUTED = rgb(0.42, 0.42, 0.45);
const LINK_COLOR = rgb(0.11, 0.32, 0.58);
const RULE_COLOR = rgb(0.75, 0.75, 0.77);
const SHADE_FILL = rgb(0.95, 0.95, 0.96);
const HIGHLIGHT_FILL = rgb(1, 0.95, 0.62);

class PdfWriter {
  readonly notes: FootnoteRegistry;
  private page!: PDFPage;
  private cursorY = 0;
  private readonly pageWidth: number;
  private readonly pageHeight: number;
  private readonly marginTop: number;
  private readonly marginRight: number;
  private readonly marginBottom: number;
  private readonly marginLeft: number;
  private readonly bodySize: number;
  private readonly lineSpacing: number;
  private readonly images = new Map<string, Promise<LoadedImage | null>>();
  private readonly cursors: Record<CaptionKind, number> = { figure: 0, table: 0 };

  constructor(
    private readonly pdfDoc: PDFDocument,
    private readonly fonts: FontSet,
    ideas: ReadonlyMap<string, Node>,
    library: ReadonlyMap<string, LibraryCitationEntry>,
    private readonly loadImage: (src: string) => Promise<LoadedImage | null>,
    layout: PdfLayoutConfig = {},
    private readonly captions: CaptionIndex = { figures: [], tables: [], all: [], byId: new Map() },
  ) {
    this.notes = new FootnoteRegistry(ideas, library);
    const [w, h] = PAGE_DIMENSIONS[layout.pageSize ?? 'A4'];
    this.pageWidth = w;
    this.pageHeight = h;
    const margins = layout.marginsMm ?? DEFAULT_MARGINS_MM;
    this.marginTop = margins.top * MM_TO_PT;
    this.marginRight = margins.right * MM_TO_PT;
    this.marginBottom = margins.bottom * MM_TO_PT;
    this.marginLeft = margins.left * MM_TO_PT;
    this.bodySize = layout.bodyFontSizePt ?? 12;
    this.lineSpacing = layout.lineSpacing ?? 1.5;
    this.addPage();
  }

  private get contentWidth(): number {
    return Math.max(120, this.pageWidth - this.marginLeft - this.marginRight);
  }

  addPage(): void {
    this.page = this.pdfDoc.addPage([this.pageWidth, this.pageHeight]);
    this.cursorY = this.pageHeight - this.marginTop;
  }

  private ensureSpace(needed: number): void {
    if (this.cursorY - needed < this.marginBottom) {
      this.addPage();
    }
  }

  private entryFor(kind: CaptionKind, node: JSONContent): CaptionEntry | null {
    const list = kind === 'figure' ? this.captions.figures : this.captions.tables;
    const index = this.cursors[kind]++;
    const id = typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : null;
    const byId = id ? this.captions.byId.get(id) : undefined;
    if (byId && byId.kind === kind) return byId;
    return list[index] ?? null;
  }

  private drawCaption(entry: CaptionEntry, leftIndent: number): void {
    const captionSize = Math.max(9, this.bodySize - 1.5);
    const captionLineHeight = Math.round(captionSize * 1.3 * 10) / 10;
    this.drawSpans([{ text: formatCaption(entry), italic: true }], {
      fontSize: captionSize,
      lineHeight: captionLineHeight,
      leftIndent,
      spaceBefore: 2,
      spaceAfter: 6,
    });
  }

  /** Generated List of Figures / List of Tables, in reading order. */
  drawCaptionLists(captions: CaptionIndex): void {
    const drawList = (title: string, entries: readonly CaptionEntry[]): void => {
      if (entries.length === 0) return;
      const headingSize = Math.round(this.bodySize * 1.15 * 10) / 10;
      this.drawSpans([{ text: title, bold: true }], {
        fontSize: headingSize,
        lineHeight: Math.round(headingSize * 1.3 * 10) / 10,
        spaceBefore: Math.round(this.bodySize * 0.6),
        spaceAfter: Math.round(this.bodySize * 0.3),
        keepWithNext: headingSize * 1.5,
      });
      const entrySize = Math.max(9, this.bodySize - 1);
      const entryLineHeight = Math.round(entrySize * 1.35 * 10) / 10;
      for (const entry of entries) {
        this.drawSpans([{ text: formatCaption(entry) }], {
          fontSize: entrySize,
          lineHeight: entryLineHeight,
          leftIndent: 14,
          hangingIndent: 14,
          spaceAfter: 2,
        });
      }
    };
    drawList('List of Figures', captions.figures);
    drawList('List of Tables', captions.tables);
  }

  private fetchImage(src: string): Promise<LoadedImage | null> {
    let pending = this.images.get(src);
    if (!pending) {
      pending = this.loadImage(src).catch(() => null);
      this.images.set(src, pending);
    }
    return pending;
  }

  runsToSpans(runs: readonly Run[]): StyledSpan[] {
    return runs.map((r) => ({ text: r.text, ...(r.italic ? { italic: true } : {}) }));
  }

  inlineSpans(nodes: readonly JSONContent[] | undefined, defaults: { bold?: boolean; italic?: boolean } = {}): StyledSpan[] {
    const out: StyledSpan[] = [];
    for (const node of nodes ?? []) {
      if (node.type === 'text') {
        const has = (t: string) => node.marks?.some((m) => m.type === t) ?? false;
        out.push({
          text: node.text ?? '',
          bold: defaults.bold || has('bold'),
          italic: defaults.italic || has('italic'),
          code: has('code'),
          strike: has('strike'),
          highlight: has('highlight'),
          link: has('link'),
        });
      } else if (node.type === 'hardBreak') {
        out.push({ text: '\n' });
      } else if (node.type === IDEA_REF) {
        const target = ideaTarget(node);
        if (!target) continue;
        const note = this.notes.noteFor(target.id, target.label);
        out.push(
          {
            text: this.notes.titleOf(target.id, target.label),
            bold: Boolean(defaults.bold),
            italic: Boolean(defaults.italic),
          },
          { text: `[${note.number}]`, superscript: true, bold: Boolean(defaults.bold) },
        );
      } else if (node.type === SOURCE_REF) {
        const target = citationTarget(node);
        if (!target || target.kind !== 'library') continue;
        const note = this.notes.noteForLibrary(target.entryId, target.label, target.page, target.quote);
        out.push(
          {
            text: this.notes.libraryTitleOf(target.entryId, target.label, target.page),
            bold: Boolean(defaults.bold),
            italic: Boolean(defaults.italic),
          },
          { text: `[${note.number}]`, superscript: true, bold: Boolean(defaults.bold) },
        );
      } else if (node.type === CROSS_REF) {
        out.push({ text: crossRefText(node, this.captions) });
      } else if (node.type === 'image') {
        const alt = String(node.attrs?.alt ?? '');
        out.push({ text: alt ? `[Image: ${alt}]` : '[Image]', italic: true });
      }
    }
    return out;
  }

  drawSpans(spans: readonly StyledSpan[], opts: DrawParagraphOptions): void {
    const leftIndent = opts.leftIndent ?? 0;
    const hanging = opts.hangingIndent ?? 0;
    const spaceBefore = opts.spaceBefore ?? 0;
    const spaceAfter = opts.spaceAfter ?? Math.round(this.bodySize * 0.45);

    if (spaceBefore > 0 && this.cursorY < this.pageHeight - this.marginTop) {
      this.cursorY -= spaceBefore;
    }

    const logicalLines = tokenizeSpans(spans, this.fonts, opts.fontSize);
    const firstWidth = this.contentWidth - leftIndent;
    const nextWidth = this.contentWidth - leftIndent - hanging;

    const allLines: Array<{ tokens: PositionedToken[]; isContinuation: boolean }> = [];
    for (const paraTokens of logicalLines) {
      const wrapped = wrapTokens(paraTokens, firstWidth, nextWidth);
      wrapped.forEach((tokens, idx) => {
        allLines.push({ tokens, isContinuation: idx > 0 });
      });
    }

    if (opts.keepWithNext) {
      this.ensureSpace(opts.lineHeight * Math.min(allLines.length, 2) + opts.keepWithNext);
    }

    for (const line of allLines) {
      this.ensureSpace(opts.lineHeight);
      const lineTop = this.cursorY;
      const baselineY = lineTop - opts.fontSize;
      const xStart = this.marginLeft + leftIndent + (line.isContinuation ? hanging : 0);

      if (opts.shaded) {
        this.page.drawRectangle({
          x: this.marginLeft + leftIndent - 4,
          y: baselineY - 3,
          width: this.contentWidth - leftIndent + 8,
          height: opts.lineHeight,
          color: SHADE_FILL,
        });
      }
      if (opts.quoteBar) {
        this.page.drawLine({
          start: { x: this.marginLeft + Math.max(0, leftIndent - 10), y: lineTop },
          end: { x: this.marginLeft + Math.max(0, leftIndent - 10), y: lineTop - opts.lineHeight },
          thickness: 2,
          color: RULE_COLOR,
        });
      }

      let x = xStart;
      for (const tok of line.tokens) {
        const y = tok.superscript ? baselineY + opts.fontSize * 0.32 : baselineY;
        if (tok.highlight) {
          this.page.drawRectangle({
            x,
            y: y - 2,
            width: tok.width,
            height: tok.size + 3,
            color: HIGHLIGHT_FILL,
          });
        }
        this.page.drawText(tok.text, {
          x,
          y,
          font: tok.font,
          size: tok.size,
          color: tok.link ? LINK_COLOR : INK,
        });
        if (tok.strike) {
          this.page.drawLine({
            start: { x, y: y + tok.size * 0.3 },
            end: { x: x + tok.width, y: y + tok.size * 0.3 },
            thickness: 0.75,
            color: INK,
          });
        }
        if (tok.link) {
          this.page.drawLine({
            start: { x, y: y - 1.5 },
            end: { x: x + tok.width, y: y - 1.5 },
            thickness: 0.6,
            color: LINK_COLOR,
          });
        }
        x += tok.width;
      }

      this.cursorY -= opts.lineHeight;
    }

    this.cursorY -= spaceAfter;
  }

  async drawBlocks(nodes: readonly JSONContent[] | undefined, depth = 0, quote = false): Promise<void> {
    for (const node of nodes ?? []) {
      await this.drawBlock(node, depth, quote);
    }
  }

  private async drawBlock(node: JSONContent, depth: number, quote: boolean): Promise<void> {
    const baseIndent = depth * 18 + (quote ? 18 : 0);
    const bodyLineHeight = Math.round(this.bodySize * this.lineSpacing * 10) / 10;

    switch (node.type) {
      case 'paragraph': {
        const spans = this.inlineSpans(node.content);
        if (spans.length === 0) {
          this.cursorY -= bodyLineHeight * 0.5;
          return;
        }
        this.drawSpans(spans, {
          fontSize: this.bodySize,
          lineHeight: bodyLineHeight,
          leftIndent: baseIndent,
          quoteBar: quote,
        });
        return;
      }
      case 'heading': {
        const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
        const scale = level === 1 ? 1.45 : level === 2 ? 1.25 : level === 3 ? 1.12 : 1.05;
        const size = Math.round(this.bodySize * scale * 10) / 10;
        const spans = this.inlineSpans(node.content, { bold: true });
        this.drawSpans(spans.length > 0 ? spans : [{ text: 'Untitled section', bold: true }], {
          fontSize: size,
          lineHeight: Math.round(size * 1.3 * 10) / 10,
          spaceBefore: level <= 2 ? this.bodySize * 0.9 : this.bodySize * 0.6,
          spaceAfter: this.bodySize * 0.35,
          leftIndent: baseIndent,
          quoteBar: quote,
          keepWithNext: bodyLineHeight * 1.5,
        });
        return;
      }
      case 'blockquote':
        await this.drawBlocks(node.content, depth, true);
        return;
      case 'codeBlock': {
        const raw = (node.content ?? []).map((t) => t.text ?? '').join('');
        const codeSize = Math.max(9, this.bodySize - 1.5);
        this.drawSpans([{ text: raw, code: true }], {
          fontSize: codeSize,
          lineHeight: Math.round(codeSize * 1.35 * 10) / 10,
          leftIndent: baseIndent + 6,
          shaded: true,
          spaceBefore: 4,
          spaceAfter: 8,
        });
        return;
      }
      case 'horizontalRule': {
        this.ensureSpace(16);
        const y = this.cursorY - 6;
        this.page.drawLine({
          start: { x: this.marginLeft + baseIndent, y },
          end: { x: this.pageWidth - this.marginRight, y },
          thickness: 0.75,
          color: RULE_COLOR,
        });
        this.cursorY -= 14;
        return;
      }
      case FIGURE: {
        await this.drawFigureBlock(node, baseIndent);
        return;
      }
      case 'image': {
        if (captionOf(node)) await this.drawFigureBlock(node, baseIndent);
        else await this.drawImageBlock(node, baseIndent);
        return;
      }
      case 'bulletList':
      case 'taskList':
        await this.drawList(node, depth, quote, null);
        return;
      case 'orderedList':
        await this.drawList(node, depth, quote, Number(node.attrs?.start) || 1);
        return;
      case 'table': {
        if (captionOf(node)) {
          const entry = this.entryFor('table', node);
          if (entry) this.drawCaption(entry, baseIndent);
        }
        this.drawTable(node, baseIndent);
        return;
      }
      case IDEA_CARD:
        this.drawIdeaCard(node, baseIndent);
        return;
      default:
        if (node.content) await this.drawBlocks(node.content, depth, quote);
    }
  }

  private async drawFigureBlock(node: JSONContent, leftIndent: number): Promise<void> {
    const image = figureImageOf(node);
    const entry = this.entryFor('figure', node);
    if (image) {
      await this.drawImageBlock(image, leftIndent, entry);
    } else if (entry) {
      this.drawCaption(entry, leftIndent);
    }
  }

  private async drawImageBlock(
    node: JSONContent,
    leftIndent: number,
    caption: CaptionEntry | null = null,
  ): Promise<void> {
    const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
    const alt = String(node.attrs?.alt ?? '');
    const loaded = src ? await this.fetchImage(src) : null;
    const bodyLineHeight = Math.round(this.bodySize * this.lineSpacing * 10) / 10;
    if (!loaded) {
      this.drawSpans([{ text: alt ? `[Image: ${alt}]` : '[Image]', italic: true }], {
        fontSize: this.bodySize,
        lineHeight: bodyLineHeight,
        leftIndent,
      });
      if (caption) this.drawCaption(caption, leftIndent);
      return;
    }
    try {
      const embedded =
        loaded.type === 'jpg'
          ? await this.pdfDoc.embedJpg(loaded.data)
          : await this.pdfDoc.embedPng(loaded.data);
      const maxWidth = this.contentWidth - leftIndent;
      const maxHeight = (this.pageHeight - this.marginTop - this.marginBottom) * 0.65;
      const scale = Math.min(1, maxWidth / loaded.width, maxHeight / loaded.height);
      const drawW = Math.max(1, loaded.width * scale);
      const drawH = Math.max(1, loaded.height * scale);
      this.ensureSpace(drawH + 12);
      const x = this.marginLeft + leftIndent + (maxWidth - drawW) / 2;
      this.page.drawImage(embedded, {
        x,
        y: this.cursorY - drawH,
        width: drawW,
        height: drawH,
      });
      this.cursorY -= drawH + 10;
    } catch {
      this.drawSpans([{ text: alt ? `[Image: ${alt}]` : '[Image]', italic: true }], {
        fontSize: this.bodySize,
        lineHeight: bodyLineHeight,
        leftIndent,
      });
    }
    if (caption) this.drawCaption(caption, leftIndent);
  }

  private async drawList(node: JSONContent, depth: number, quote: boolean, orderedStart: number | null): Promise<void> {
    const items = node.content ?? [];
    const bodyLineHeight = Math.round(this.bodySize * this.lineSpacing * 10) / 10;
    const indent = depth * 18 + (quote ? 18 : 0);

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const [first, ...rest] = item.content ?? [];
      const bullet =
        item.type === 'taskItem'
          ? item.attrs?.checked
            ? '[x] '
            : '[ ] '
          : orderedStart !== null
            ? `${orderedStart + i}. `
            : '• ';
      const firstSpans = first?.type === 'paragraph' ? this.inlineSpans(first.content) : [];
      this.drawSpans([{ text: bullet, bold: orderedStart !== null }, ...firstSpans], {
        fontSize: this.bodySize,
        lineHeight: bodyLineHeight,
        leftIndent: indent + 6,
        hangingIndent: 14,
        spaceAfter: Math.round(this.bodySize * 0.2),
        quoteBar: quote,
      });
      const remaining = first?.type === 'paragraph' ? rest : item.content ?? [];
      if (remaining.length > 0) {
        await this.drawBlocks(remaining, depth + 1, quote);
      }
    }
    this.cursorY -= Math.round(this.bodySize * 0.25);
  }

  private drawTable(node: JSONContent, leftIndent: number): void {
    const rows = node.content ?? [];
    if (rows.length === 0) return;
    const cols = Math.max(1, ...rows.map((r) => r.content?.length ?? 0));
    const tableWidth = this.contentWidth - leftIndent;
    const colWidth = tableWidth / cols;
    const cellSize = Math.max(9, this.bodySize - 1);
    const cellLineHeight = Math.round(cellSize * 1.3 * 10) / 10;
    const padX = 5;
    const padY = 4;

    for (const row of rows) {
      const cellLayouts = Array.from({ length: cols }, (_, c) => {
        const cell = row.content?.[c];
        const isHeader = cell?.type === 'tableHeader';
        const spans: StyledSpan[] = [];
        (cell?.content ?? []).forEach((p, idx) => {
          if (idx > 0) spans.push({ text: '\n' });
          spans.push(...this.inlineSpans(p.content, { bold: isHeader }));
        });
        const paraTokens = tokenizeSpans(spans, this.fonts, cellSize);
        const lines = paraTokens.flatMap((t) => wrapTokens(t, colWidth - padX * 2, colWidth - padX * 2));
        return { isHeader, lines };
      });

      const maxLines = Math.max(1, ...cellLayouts.map((c) => c.lines.length));
      const rowHeight = maxLines * cellLineHeight + padY * 2;
      this.ensureSpace(rowHeight + 4);

      const rowTop = this.cursorY;
      cellLayouts.forEach((cell, c) => {
        const cellX = this.marginLeft + leftIndent + c * colWidth;
        if (cell.isHeader) {
          this.page.drawRectangle({
            x: cellX,
            y: rowTop - rowHeight,
            width: colWidth,
            height: rowHeight,
            color: SHADE_FILL,
          });
        }
        this.page.drawRectangle({
          x: cellX,
          y: rowTop - rowHeight,
          width: colWidth,
          height: rowHeight,
          borderColor: RULE_COLOR,
          borderWidth: 0.6,
        });

        cell.lines.forEach((tokens, lineIdx) => {
          let x = cellX + padX;
          const y = rowTop - padY - cellSize - lineIdx * cellLineHeight;
          for (const tok of tokens) {
            this.page.drawText(tok.text, {
              x,
              y,
              font: tok.font,
              size: tok.size,
              color: tok.link ? LINK_COLOR : INK,
            });
            x += tok.width;
          }
        });
      });

      this.cursorY -= rowHeight;
    }
    this.cursorY -= Math.round(this.bodySize * 0.5);
  }

  private drawIdeaCard(node: JSONContent, leftIndent: number): void {
    const target = ideaTarget(node);
    if (!target) return;
    const note = this.notes.noteFor(target.id, target.label);
    const bodyLineHeight = Math.round(this.bodySize * this.lineSpacing * 10) / 10;
    const quoteIndent = leftIndent + 18;

    this.drawSpans(
      [
        { text: this.notes.titleOf(target.id, target.label), bold: true },
        { text: `[${note.number}]`, superscript: true, bold: true },
      ],
      {
        fontSize: this.bodySize,
        lineHeight: bodyLineHeight,
        leftIndent: quoteIndent,
        quoteBar: true,
        spaceAfter: 4,
      },
    );

    const body = this.notes.idea(target.id)?.body.trim() ?? '';
    for (const para of body.split(/\n\s*\n/).filter((p) => p.trim())) {
      this.drawSpans([{ text: para.replace(/\s*\n\s*/g, ' ') }], {
        fontSize: this.bodySize,
        lineHeight: bodyLineHeight,
        leftIndent: quoteIndent,
        quoteBar: true,
        spaceAfter: 4,
      });
    }
    this.cursorY -= 4;
  }

  drawPageNumbers(): void {
    const pages = this.pdfDoc.getPages();
    const total = pages.length;
    const numSize = 9.5;
    pages.forEach((p, idx) => {
      const label = `${idx + 1} / ${total}`;
      const w = this.fonts.regular.widthOfTextAtSize(label, numSize);
      p.drawText(label, {
        x: (this.pageWidth - w) / 2,
        y: Math.max(16, this.marginBottom * 0.45),
        font: this.fonts.regular,
        size: numSize,
        color: MUTED,
      });
    });
  }

  /** Running head and contact line; callers pass null for an anonymised copy. */
  drawRunningText(headerText: string | null, footerText: string | null): void {
    const size = 9;
    for (const page of this.pdfDoc.getPages()) {
      if (headerText?.trim()) {
        const text = safeTextForFont(headerText.trim(), this.fonts.regular);
        const width = this.fonts.regular.widthOfTextAtSize(text, size);
        page.drawText(text, {
          x: this.pageWidth - this.marginRight - width,
          y: this.pageHeight - this.marginTop * 0.5,
          font: this.fonts.regular,
          size,
          color: MUTED,
        });
      }
      if (footerText?.trim()) {
        const text = safeTextForFont(footerText.trim(), this.fonts.regular);
        const width = this.fonts.regular.widthOfTextAtSize(text, size);
        page.drawText(text, {
          x: (this.pageWidth - width) / 2,
          y: Math.max(16, this.marginBottom * 0.8),
          font: this.fonts.regular,
          size,
          color: MUTED,
        });
      }
    }
  }
}

/** Build the document as a paginated `.pdf` Blob. */
export async function documentToPdf({
  title,
  content: rawContent,
  ideas,
  library = new Map(),
  loadImage = async () => null,
  citations = 'notes',
  layout = {},
  metadata = {},
  anonymise = false,
  headerText = null,
  footerText = null,
  generateLists = true,
}: PdfExportInput): Promise<Blob> {
  // Only accepted tracked changes leave the app.
  const content = resolveTrackedChanges(rawContent, 'accepted');
  const captions = analyzeCaptions(content);
  const pdfDoc = await PDFDocument.create();
  const cleanTitle = title.trim() || 'Untitled document';
  pdfDoc.setTitle(cleanTitle);
  if (anonymise) {
    // The Info dictionary is part of the file a reviewer receives: no author,
    // contact details or keywords, and no XMP packet that could carry them.
    pdfDoc.setAuthor('');
    pdfDoc.setCreator('Anonymous');
    pdfDoc.setProducer('Root');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.catalog.delete(PDFName.of('Metadata'));
  } else {
    pdfDoc.setCreator('Root');
    if (metadata.author?.trim()) pdfDoc.setAuthor(metadata.author.trim());
    if (metadata.subject?.trim()) pdfDoc.setSubject(metadata.subject.trim());
    if (metadata.keywords?.length) pdfDoc.setKeywords([...metadata.keywords]);
  }

  const sans = layout.fontFamily === 'sans';
  const fonts: FontSet = {
    regular: await pdfDoc.embedFont(sans ? StandardFonts.Helvetica : StandardFonts.TimesRoman),
    bold: await pdfDoc.embedFont(sans ? StandardFonts.HelveticaBold : StandardFonts.TimesRomanBold),
    italic: await pdfDoc.embedFont(sans ? StandardFonts.HelveticaOblique : StandardFonts.TimesRomanItalic),
    boldItalic: await pdfDoc.embedFont(sans ? StandardFonts.HelveticaBoldOblique : StandardFonts.TimesRomanBoldItalic),
    code: await pdfDoc.embedFont(StandardFonts.Courier),
  };

  const writer = new PdfWriter(pdfDoc, fonts, ideas, library, loadImage, layout, captions);
  const bodySize = layout.bodyFontSizePt ?? 12;

  if (title.trim()) {
    const titleSize = Math.round(bodySize * 1.75 * 10) / 10;
    writer.drawSpans([{ text: title.trim(), bold: true }], {
      fontSize: titleSize,
      lineHeight: Math.round(titleSize * 1.25 * 10) / 10,
      spaceAfter: bodySize * 0.9,
      keepWithNext: bodySize * 2,
    });
  }

  if (generateLists) writer.drawCaptionLists(captions);
  await writer.drawBlocks(content.content);

  const notes = writer.notes.all();
  if (notes.length > 0) {
    const noteSize = Math.max(9.5, bodySize - 1.5);
    const noteLineHeight = Math.round(noteSize * 1.35 * 10) / 10;

    if (citations !== 'notes') {
      const list = referenceList(notes, citations);
      if (list.entries.length > 0) {
        writer.addPage();
        const headingSize = Math.round(bodySize * 1.45 * 10) / 10;
        writer.drawSpans([{ text: list.title, bold: true }], {
          fontSize: headingSize,
          lineHeight: Math.round(headingSize * 1.3 * 10) / 10,
          spaceAfter: bodySize * 0.6,
        });
        for (const entry of list.entries) {
          writer.drawSpans(writer.runsToSpans(entry), {
            fontSize: bodySize,
            lineHeight: Math.round(bodySize * (layout.lineSpacing ?? 1.5) * 10) / 10,
            hangingIndent: CITATION_STYLES.find((s) => s.style === citations)?.ordered ? 20 : 24,
            spaceAfter: Math.round(bodySize * 0.45),
          });
        }
      }
    }

    writer.drawSpans([{ text: 'Notes', bold: true }], {
      fontSize: Math.round(bodySize * 1.2 * 10) / 10,
      lineHeight: Math.round(bodySize * 1.5 * 10) / 10,
      spaceBefore: bodySize,
      spaceAfter: bodySize * 0.35,
      keepWithNext: noteLineHeight * 1.5,
    });

    for (const note of notes) {
      writer.drawSpans(
        [{ text: `${note.number}. `, bold: true }, ...writer.runsToSpans(footnoteRuns(note, citations))],
        {
          fontSize: noteSize,
          lineHeight: noteLineHeight,
          hangingIndent: 14,
          spaceAfter: 4,
        },
      );
    }
  }

  writer.drawPageNumbers();
  writer.drawRunningText(anonymise ? null : headerText, anonymise ? null : footerText);

  const bytes = await pdfDoc.save();
  return new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: 'application/pdf',
  });
}
