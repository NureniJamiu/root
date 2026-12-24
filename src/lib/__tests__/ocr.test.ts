// @vitest-environment node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';

import { buildPaperText, extractPdfPages } from '../pdf-extract';
import {
  OCR_PAGE_MAX_BYTES,
  OcrError,
  blocksFromOcrText,
  extractScannedPagePdfs,
  ocrStatusFor,
} from '../ocr';
import { pageNotesOf } from '../ingestion';

const SCANNED_PDF = fileURLToPath(new URL('../../../e2e/fixtures/scanned-paper.pdf', import.meta.url));

describe('OCR helpers', () => {
  it('groups recognised text into paragraphs and mends line-break hyphenation', () => {
    const blocks = blocksFromOcrText(
      'Coastal wet-\nlands retain sediment.\r\n\r\n\r\nSecond paragraph   with  spaces.\n',
    );
    expect(blocks).toEqual([
      { kind: 'paragraph', text: 'Coastal wetlands retain sediment.' },
      { kind: 'paragraph', text: 'Second paragraph with spaces.' },
    ]);
  });

  it('returns no blocks for blank OCR text', () => {
    expect(blocksFromOcrText('')).toEqual([]);
    expect(blocksFromOcrText(' \n\t\r\n ')).toEqual([]);
  });

  it('maps OCR failures to page-note statuses', () => {
    expect(ocrStatusFor(new OcrError('unavailable', 'x'))).toBe('unavailable');
    expect(ocrStatusFor(new OcrError('plan', 'x'))).toBe('limited');
    expect(ocrStatusFor(new OcrError('quota', 'x'))).toBe('limited');
    expect(ocrStatusFor(new OcrError('rate-limit', 'x'))).toBe('limited');
    expect(ocrStatusFor(new OcrError('limit', 'x'))).toBe('limited');
    expect(ocrStatusFor(new OcrError('timeout', 'x'))).toBe('failed');
    expect(ocrStatusFor(new OcrError('failed', 'x'))).toBe('failed');
  });

  it('uses the scanned fixture as an image-only two-page PDF', async () => {
    const bytes = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const pages = await extractPdfPages(bytes);
    expect(pages).toHaveLength(2);
    for (const page of pages) {
      expect(page.blocks).toEqual([]);
      expect(page.extractable).toBe(false);
    }
  });

  it('splits selected scanned pages into valid single-page PDFs', async () => {
    const bytes = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const original = bytes.slice();
    const split = await extractScannedPagePdfs(bytes, [2, 1]);
    expect(split.map((p) => p.pageNumber)).toEqual([2, 1]);
    for (const item of split) {
      expect(item.bytes.byteLength).toBeGreaterThan(0);
      expect(item.bytes.byteLength).toBeLessThanOrEqual(OCR_PAGE_MAX_BYTES);
      const loaded = await PDFDocument.load(item.bytes);
      expect(loaded.getPageCount()).toBe(1);
    }
    // The caller's bytes are not detached or modified.
    expect(bytes).toEqual(original);
    expect(await extractScannedPagePdfs(bytes, [])).toEqual([]);
  });

  it('reports invalid or unreadable pages as typed OCR failures', async () => {
    const bytes = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    await expect(extractScannedPagePdfs(bytes, [3])).rejects.toMatchObject({
      name: 'OcrError',
      code: 'failed',
    });
    await expect(extractScannedPagePdfs(new Uint8Array([1, 2, 3]), [1])).rejects.toMatchObject({
      name: 'OcrError',
      code: 'failed',
    });
  });

  it('includes OCR status in page notes and omits notes for a clean document', () => {
    const clean = buildPaperText([
      { blocks: [{ kind: 'paragraph', text: 'Readable.' }], extractable: true },
    ]);
    expect(pageNotesOf(clean)).toBeNull();

    const blank = buildPaperText([
      { blocks: [], extractable: false },
      { blocks: [{ kind: 'paragraph', text: 'Readable.' }], extractable: true },
    ]);
    const notes = JSON.parse(
      pageNotesOf(blank, {
        status: 'failed',
        pages: [1],
        failedPages: [1],
        reason: 'OCR failed.',
      })!,
    );
    expect(notes).toEqual({
      notExtractablePages: [1],
      totalPageCount: 2,
      droppedPages: [],
      ocr: {
        status: 'failed',
        pages: [1],
        failedPages: [1],
        reason: 'OCR failed.',
      },
    });
  });
});
