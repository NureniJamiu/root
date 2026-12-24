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

import type { TextItem } from 'pdfjs-dist/types/src/display/api';

import { linesOf, paragraphsOf, repeatedLines } from './pdfLayout';
import type { PdfLine, PdfRun } from './pdfLayout';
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
   * The 1-based pages (within the kept pages) that had no readable text in
   * the text layer and no OCR text either, for the Library_Entry's page notes
   * (Requirement 5.6, issue #33).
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

/* -------------------------------------------------------------------------- */
/* Server-side PDF adapter (decision D2 / E2, Requirements 5.1, 5.4, 5.6, 5.8) */
/* -------------------------------------------------------------------------- */

/**
 * The pdf.js module type, the same legacy build the browser reader
 * (`pdfText.ts`) uses. We import it lazily so that merely importing this module
 * (for the pure `buildPaperText` builder) never pulls pdf.js in.
 */
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let pdfjs: Promise<PdfJs> | null = null;

/**
 * Load pdf.js for server use (Node and Workers), mirroring the browser reader's
 * import but without the DOM worker.
 *
 * `pdfText.ts` loads `pdfjs-dist/legacy/build/pdf.mjs` plus a browser worker and
 * sets `GlobalWorkerOptions.workerSrc`. On the server there is no `document` and
 * no worker URL to hand pdf.js, so we load the same legacy build and leave
 * `GlobalWorkerOptions.workerSrc` unset: pdf.js then falls back to its inline
 * ("fake") worker and parses on the main "thread". (Setting `workerSrc` to an
 * empty string is treated as a broken worker, not "no worker", so we must not
 * touch it.) The legacy build is used for the same reason as in the reader: it
 * does not require very recent engine features and so parses both under Node's
 * VM — including a vitest `@vitest-environment node` run — and on workerd.
 */
async function loadPdfjs(): Promise<PdfJs> {
  pdfjs ??= (async () => {
    // pdf.js's fake-worker loader does a runtime `import(this.workerSrc)` when
    // it detects a Node-like environment, which workerd cannot resolve from a
    // bundled Worker. Importing the worker module here registers
    // `globalThis.pdfjsWorker`, which pdf.js prefers over that dynamic import.
    // Both imports stay lazy so the pure builders and the browser reader never
    // pull the server parser in.
    await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    return (await import('pdfjs-dist/legacy/build/pdf.mjs')) as PdfJs;
  })();
  return pdfjs;
}

/**
 * A PDF that could not be processed: corrupt bytes, not a PDF at all, or
 * password-protected. The `ingesting`/`processing` Pipeline_Stage turns this
 * into a `failed` Ingestion_Job carrying `reason` as its plain-language message
 * (Requirement 5.10), with no stack trace shown to the Researcher.
 */
export class PdfExtractError extends Error {
  constructor(
    message: string,
    /** Why extraction failed, in words safe to show the Researcher. */
    readonly reason: string = message,
  ) {
    super(message);
    this.name = 'PdfExtractError';
  }
}

/** A text item from pdf.js carries a `str`; graphics/marked-content items do not. */
function isTextItem(item: unknown): item is TextItem {
  return typeof item === 'object' && item !== null && 'str' in item;
}

/** Map a grouped reader block to a Paper_Text block kind, dropping page markers. */
function blockKind(kind: string): PaperTextBlockKind | null {
  switch (kind) {
    case 'heading':
    case 'paragraph':
    case 'quote':
    case 'item':
      return kind;
    default:
      // `page` markers (and anything unexpected) carry no extractable content.
      return null;
  }
}

/** Options for {@link extractPdfPages}. */
export interface ExtractPdfOptions {
  /** The most pages to read; defaults to `PDF_MAX_PAGES` (Requirement 5.8). */
  readonly maxPages?: number;
}

/**
 * Extract per-page grouped blocks from PDF bytes on the server.
 *
 * This is the server/Node+Workers counterpart of the browser `pdfToPage` in
 * `pdfText.ts`: it loads the PDF with pdf.js, iterates pages up to
 * `maxPages` (default `PDF_MAX_PAGES`), reads each page's positioned text runs,
 * and groups them through the shared pure core in `pdfLayout` (`linesOf`,
 * `repeatedLines`, `paragraphsOf`) — the exact functions the reader uses — so
 * server-extracted pages group identically to the live reader and the two never
 * drift (decision D2).
 *
 * Each returned {@link ExtractedPage} carries that page's blocks in reading
 * order. A page that yields no readable text (a scan or image page) is returned
 * with no blocks and `extractable: false` (Requirement 5.6). The result feeds
 * {@link buildPaperText}, which assigns the full text and `[start, end)` offsets
 * and records dropped/undetectable pages.
 *
 * Only text is read; nothing in the PDF is rendered or executed (eval off, XFA
 * off, fonts not loaded), matching the reader's hardening. A corrupt, non-PDF or
 * password-protected input throws {@link PdfExtractError} (Requirement 5.10).
 *
 * @param bytes the raw PDF bytes.
 * @param opts optional limits.
 * @returns one {@link ExtractedPage} per read page, in page order.
 * @throws {PdfExtractError} when the bytes cannot be opened as a readable PDF.
 */
export async function extractPdfPages(
  bytes: Uint8Array,
  opts: ExtractPdfOptions = {},
): Promise<ExtractedPage[]> {
  const maxPages = opts.maxPages ?? PDF_MAX_PAGES;
  const lib = await loadPdfjs();
  // A fresh plain Uint8Array copy: pdf.js may transfer/detach the buffer it is
  // handed, and rejects Node `Buffer` instances (whose `.slice()` still returns a Buffer).
  const data = new Uint8Array(bytes);
  const task = lib.getDocument({
    data,
    useWorkerFetch: false,
    disableFontFace: true,
    enableXfa: false,
    stopAtErrors: false,
  });

  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    void task.destroy();
    const message = err instanceof Error && /password/i.test(err.message)
      ? 'That PDF is protected with a password and could not be processed.'
      : 'That file could not be processed as a PDF.';
    throw new PdfExtractError(message);
  }

  try {
    const count = Math.min(doc.numPages, maxPages);
    // First pass: positioned lines per page, so running heads/footers that
    // repeat across pages can be detected before paragraphs are grouped.
    const pageLines: PdfLine[][] = [];
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const runs: PdfRun[] = content.items
        .filter(isTextItem)
        .map((item) => ({
          text: item.str,
          x: Number(item.transform[4]) || 0,
          y: Number(item.transform[5]) || 0,
          size: Math.abs(Number(item.transform[3])) || item.height || 10,
        }));
      pageLines.push(linesOf(runs));
      page.cleanup();
    }

    const skip = repeatedLines(pageLines);
    return pageLines.map((lines) => {
      const grouped = paragraphsOf(lines, skip);
      const blocks: SourceBlock[] = [];
      for (const block of grouped) {
        const kind = blockKind(block.kind);
        if (kind === null) continue;
        if (block.text.trim() === '') continue;
        blocks.push({ kind, text: block.text });
      }
      // A page with no grouped text is a scan/image page (Requirement 5.6).
      return { blocks, extractable: blocks.length > 0 };
    });
  } catch {
    throw new PdfExtractError('That file could not be processed as a PDF.');
  } finally {
    void task.destroy();
  }
}

/**
 * Convenience wrapper: extract pages and build the Paper_Text in one call.
 *
 * Equivalent to `buildPaperText(await extractPdfPages(bytes, opts))`. The
 * cleaner seam for the ingestion runner (task 6.6) is `extractPdfPages` feeding
 * `buildPaperText` directly, so the two phases can be tested and resumed apart;
 * this wrapper exists for callers that just want the finished Paper_Text.
 *
 * @throws {PdfExtractError} when the bytes cannot be opened as a readable PDF.
 */
export async function extractPaperTextFromPdf(
  bytes: Uint8Array,
  opts: ExtractPdfOptions = {},
): Promise<PaperText> {
  return buildPaperText(await extractPdfPages(bytes, opts));
}
