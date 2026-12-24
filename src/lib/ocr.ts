/**
 * OCR support for image-only PDF pages (Requirement 5.6 follow-up, issue #33).
 *
 * A scanned page has no text layer, so `extractPdfPages` returns it with no
 * blocks and `extractable: false`. The `processing` Pipeline_Stage can ask an
 * injected {@link OcrAdapter} to read those pages and feed the recognised text
 * back through the same {@link buildPaperText} builder, which keeps page-level
 * anchors and character offsets exact by construction.
 *
 * This module holds the runtime-agnostic parts:
 *   - the {@link OcrAdapter} seam and typed {@link OcrError} failure codes;
 *   - per-page PDF splitting with `pdf-lib` (pure JavaScript, so it runs on
 *     Node and on Cloudflare Workers without a canvas/DOM);
 *   - turning recognised text into grouped paragraph blocks;
 *   - the limits that bound OCR cost and wall-clock time.
 *
 * The model-backed adapter lives in `src/lib/ai/ocr.ts` so this file stays
 * free of AI SDK and store dependencies.
 */

import { PDFDocument } from 'pdf-lib';

import type { Plan } from './ai/plans';
import type { SourceBlock } from './pdf-extract';

/** Most image-only pages read with OCR per document. */
export const OCR_MAX_PAGES = 20;

/** Most bytes a single page PDF sent to the OCR model may have. */
export const OCR_PAGE_MAX_BYTES = 8 * 1024 * 1024;

/** Most characters accepted from one OCR page before it counts as over limit. */
export const OCR_PAGE_MAX_CHARS = 30_000;

/** Wall-clock limit for reading one page with OCR. */
export const OCR_PAGE_TIMEOUT_MS = 30_000;

/** Wall-clock limit for the whole OCR pass across a document. */
export const OCR_TOTAL_TIMEOUT_MS = 90_000;

/** Why OCR did not run or stopped. All are recoverable (metadata-only fallback). */
export type OcrFailureCode =
  /** OCR is not configured on this runtime. */
  | 'unavailable'
  /** The Researcher's Plan does not include `ai.ocr`. */
  | 'plan'
  /** The monthly AI action allowance is exhausted. */
  | 'quota'
  /** The per-minute AI request limiter refused the call. */
  | 'rate-limit'
  /** A configured OCR limit was exceeded (pages, bytes, output length). */
  | 'limit'
  /** The OCR model took too long. */
  | 'timeout'
  /** The model or provider failed to read the page. */
  | 'failed';

/** A typed OCR failure whose `reason` is plain language safe to show. */
export class OcrError extends Error {
  constructor(
    readonly code: OcrFailureCode,
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'OcrError';
  }
}

/** One image-only page handed to the OCR adapter as a single-page PDF. */
export interface OcrPageInput {
  readonly userId: string;
  readonly entryId: string;
  /** The owner's Plan, resolved by the runner. */
  readonly plan: Plan;
  /** 1-based page number in the original PDF. */
  readonly pageNumber: number;
  /** A valid single-page PDF holding just this page. */
  readonly pageBytes: Uint8Array;
  /** Aborts when the overall OCR time budget runs out. */
  readonly signal: AbortSignal;
}

/**
 * The OCR seam injected into the `processing` stage. Implementations return
 * the page's plain text (empty for a truly blank page) or throw an
 * {@link OcrError} explaining why the page could not be read.
 */
export interface OcrAdapter {
  recognizePage(input: OcrPageInput): Promise<string>;
}

/** Status recorded on the entry's page notes while/after OCR. */
export type OcrStatus = 'running' | 'completed' | 'failed' | 'limited' | 'unavailable';

/** The OCR part of a Library_Entry's `pageNotes` JSON. */
export interface OcrNote {
  readonly status: OcrStatus;
  /** 1-based image-only pages OCR was asked to read. */
  readonly pages: readonly number[];
  /** Pages whose OCR text was kept. */
  readonly recognizedPages?: readonly number[];
  /** Pages OCR could not read (or never reached after stopping). */
  readonly failedPages?: readonly number[];
  /** Plain-language explanation for a non-completed status. */
  readonly reason?: string;
}

/** Map an OCR failure to the status shown in the entry's page notes. */
export function ocrStatusFor(error: OcrError): OcrStatus {
  switch (error.code) {
    case 'unavailable':
      return 'unavailable';
    case 'plan':
    case 'quota':
    case 'rate-limit':
    case 'limit':
      return 'limited';
    case 'timeout':
    case 'failed':
      return 'failed';
  }
}

/** One split page PDF ready to send to the OCR adapter. */
export interface OcrPagePdf {
  readonly pageNumber: number;
  readonly bytes: Uint8Array;
}

/**
 * Split selected pages of an original PDF into independent single-page PDFs.
 *
 * OCR needs each page on its own so a result maps unambiguously to the
 * original 1-based page number, each call can be time-limited, and one bad
 * page cannot corrupt another. `pdf-lib` parses and rewrites PDFs in pure
 * JavaScript, so this works in both the Node server and the Cloudflare Worker
 * without a canvas, DOM or native binary.
 *
 * The page's content stream (including any scanned image) is copied as-is; the
 * output PDF is not rasterised or modified. Throws an {@link OcrError} when the
 * input was encrypted or the pages cannot be copied.
 */
export async function extractScannedPagePdfs(
  pdfBytes: Uint8Array,
  pageNumbers: readonly number[],
): Promise<OcrPagePdf[]> {
  if (pageNumbers.length === 0) return [];
  let source;
  try {
    // Copy bytes so pdf-lib cannot detach the caller's array/buffer.
    source = await PDFDocument.load(new Uint8Array(pdfBytes), { updateMetadata: false });
  } catch {
    throw new OcrError('failed', 'The scanned pages could not be prepared for OCR.');
  }
  const count = source.getPageCount();
  const out: OcrPagePdf[] = [];
  for (const pageNumber of pageNumbers) {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > count) {
      throw new OcrError('failed', `Page ${pageNumber} could not be prepared for OCR.`);
    }
    try {
      const single = await PDFDocument.create();
      const [copied] = await single.copyPages(source, [pageNumber - 1]);
      if (!copied) throw new Error('missing copied page');
      single.addPage(copied);
      const bytes = await single.save();
      if (bytes.byteLength > OCR_PAGE_MAX_BYTES) {
        throw new OcrError(
          'limit',
          `Page ${pageNumber} is too large to send to OCR (limit ${Math.round(OCR_PAGE_MAX_BYTES / (1024 * 1024))} MB per page).`,
        );
      }
      out.push({ pageNumber, bytes });
    } catch (error) {
      if (error instanceof OcrError) throw error;
      throw new OcrError('failed', `Page ${pageNumber} could not be prepared for OCR.`);
    }
  }
  return out;
}

/** Join lines of one paragraph, mending a word hyphenated across a line break. */
function joinWrappedLines(lines: readonly string[]): string {
  let paragraph = '';
  for (const line of lines) {
    if (!paragraph) {
      paragraph = line;
    } else if (/[a-z]-$/.test(paragraph) && /^[a-z]/.test(line)) {
      paragraph = paragraph.slice(0, -1) + line;
    } else {
      paragraph = `${paragraph} ${line}`;
    }
  }
  return paragraph;
}

/**
 * Turn a page's recognised plain text into grouped blocks for
 * {@link buildPaperText}. Blank-line-separated groups become paragraphs; runs
 * of line breaks inside a paragraph wrap back into one string. Whitespace-only
 * text yields no blocks, so a blank page stays not-extractable.
 */
export function blocksFromOcrText(text: string): SourceBlock[] {
  const normalised = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!normalised) return [];
  const blocks: SourceBlock[] = [];
  for (const group of normalised.split(/\n\s*\n+/)) {
    const lines = group
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    const paragraph = joinWrappedLines(lines).trim();
    if (paragraph) blocks.push({ kind: 'paragraph', text: paragraph });
  }
  return blocks;
}
