/**
 * Turning page-structured blocks (as `pdfLayout` groups them) into the
 * Paper_Text the Library_Store stores: one `fullText` string, an ordered list
 * of blocks each carrying a 1-based page number and `[start, end)` character
 * offsets into `fullText`, the text length and the page count.
 *
 * Pure and free of pdf.js, so it can be tested on plain data. The server-side
 * pdf.js adapter (task 6.2) streams a PDF page by page into `buildPaperText`;
 * the live reader keeps using `pdfText.ts`, which shares the same `pdfLayout`
 * grouping core so reader text and ingested text never drift.
 */

import type { PaperTextBlock, PaperTextBlockKind } from './library-store';

/** The most PDF pages one Paper_Text is built from (Requirement 5.8). */
export const PDF_MAX_PAGES = 400;

/** One block of a page before offsets are assigned: a kind and its text. */
export interface SourceBlock {
  readonly kind: PaperTextBlockKind;
  readonly text: string;
}

/**
 * One extracted page handed to the builder. `blocks` are the grouped
 * heading/paragraph/quote/item blocks for the page in reading order; a page
 * that yielded no readable text carries no blocks and is marked
 * `extractable: false` (Requirement 5.6).
 */
export interface ExtractedPage {
  readonly blocks: readonly SourceBlock[];
  /**
   * Whether the page had readable text. When omitted it is inferred: a page is
   * extractable unless it has zero non-whitespace characters across its blocks.
   */
  readonly extractable?: boolean;
}

/** The Paper_Text a build produces, ready for `addPaperTextVersion`. */
export interface PaperText {
  /** The concatenated full text; blocks index into this string. */
  readonly fullText: string;
  /** Blocks in reading order, with 1-based pages and `[start, end)` offsets. */
  readonly blocks: PaperTextBlock[];
  /** The character length of `fullText` (equals `fullText.length`). */
  readonly length: number;
  /**
   * The page count recorded for the version: the number of pages built from,
   * capped at `PDF_MAX_PAGES`. `totalPageCount` keeps the original count when
   * pages were dropped.
   */
  readonly pageCount: number;
  /** The original number of input pages, including any dropped past the cap. */
  readonly totalPageCount: number;
  /** The 1-based pages left out because the input exceeded `PDF_MAX_PAGES`. */
  readonly droppedPages: number[];
  /**
   * The 1-based pages (within the kept pages) that had no readable text, for
   * the Library_Entry's "OCR not available yet" notice (Requirement 5.6).
   */
  readonly notExtractablePages: number[];
}

/** A block has readable text when it holds at least one non-whitespace character. */
function hasText(block: SourceBlock): boolean {
  return block.text.trim() !== '';
}

/**
 * Build a Paper_Text from already-extracted pages.
 *
 * Blocks are appended in reading order into one `fullText`, separated by
 * exactly one `\n`. Each block records `start` = the running length before it
 * is appended and `end = start + text.length`. By construction the blocks are
 * ordered by ascending `start`, never overlap, every `end ≤ fullText.length`,
 * and `fullText.slice(start, end) === block.text` — the offset invariant
 * (Requirement 5.7) holds by construction, not as a post-hoc check.
 *
 * A page with zero non-whitespace characters produces no block and is listed
 * in `notExtractablePages` (Requirement 5.6). Pages past `PDF_MAX_PAGES` are
 * dropped and listed in `droppedPages`, while `totalPageCount` keeps the
 * original count (Requirement 5.8). Empty-text blocks never enter `blocks`, so
 * every stored block satisfies `start < end`.
 */
export function buildPaperText(pages: readonly ExtractedPage[]): PaperText {
  const totalPageCount = pages.length;
  const kept = pages.slice(0, PDF_MAX_PAGES);
  const droppedPages: number[] = [];
  for (let page = PDF_MAX_PAGES + 1; page <= totalPageCount; page++) droppedPages.push(page);

  const blocks: PaperTextBlock[] = [];
  const notExtractablePages: number[] = [];
  let fullText = '';

  kept.forEach((page, index) => {
    const pageNumber = index + 1; // 1-based, within the kept pages.
    const readable = page.blocks.filter(hasText);
    // A page is not extractable when it is flagged so or has no readable text.
    const extractable = page.extractable ?? readable.length > 0;
    if (!extractable || readable.length === 0) {
      notExtractablePages.push(pageNumber);
      // A zero-text page contributes no block, so the offset invariant's
      // `start < end` is never broken by an empty span.
      if (readable.length === 0) return;
    }
    for (const block of readable) {
      // Exactly one `\n` separates consecutive blocks; none precedes the first.
      if (fullText.length > 0) fullText += '\n';
      const start = fullText.length;
      fullText += block.text;
      const end = fullText.length;
      blocks.push({ kind: block.kind, page: pageNumber, start, end, extractable });
    }
  });

  return {
    fullText,
    blocks,
    length: fullText.length,
    pageCount: kept.length,
    totalPageCount,
    droppedPages,
    notExtractablePages,
  };
}
