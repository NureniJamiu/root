// @vitest-environment node
/**
 * Smoke test for the server-side PDF adapter in `../pdf-extract` (task 6.2):
 * `extractPdfPages` / `extractPaperTextFromPdf`. It confirms pdf.js loads and
 * reads text under the Node test environment (no DOM), that a readable page
 * yields grouped blocks, and that a non-PDF input throws the typed
 * `PdfExtractError`.
 *
 * Full coverage (a 2-page fixture, a page without a text layer, a corrupt
 * file) lives in task 6.3; this file only pins that the adapter is wired up and
 * runnable on the server.
 *
 * Requirements: 5.4 (Paper_Text blocks), 5.6 (not-extractable pages), 5.10
 * (corrupt/non-PDF throws a typed error).
 */

import { describe, expect, test } from 'vitest';

import {
  buildPaperText,
  extractPaperTextFromPdf,
  extractPdfPages,
  PdfExtractError,
} from '../pdf-extract';

/** A minimal, valid single-page PDF printing one line of text. */
const ONE_PAGE_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 52>>stream
BT /F1 24 Tf 100 700 Td (Hello library world) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
xref
0 6
0000000000 65535 f 
trailer<</Root 1 0 R/Size 6>>
startxref
0
%%EOF`;

const bytesOf = (s: string) => new TextEncoder().encode(s);

describe('extractPdfPages', () => {
  test('reads a one-page PDF into an extractable page of blocks', async () => {
    const pages = await extractPdfPages(bytesOf(ONE_PAGE_PDF));
    expect(pages).toHaveLength(1);
    expect(pages[0]!.extractable).toBe(true);
    expect(pages[0]!.blocks.length).toBeGreaterThan(0);
    const text = pages[0]!.blocks.map((b) => b.text).join(' ');
    expect(text).toContain('Hello library world');
  });

  test('feeds buildPaperText so the offset invariant holds', async () => {
    const pages = await extractPdfPages(bytesOf(ONE_PAGE_PDF));
    const paper = buildPaperText(pages);
    expect(paper.fullText).toContain('Hello library world');
    for (const block of paper.blocks) {
      expect(paper.fullText.slice(block.start, block.end)).toBe(
        pages.flatMap((p) => p.blocks)[paper.blocks.indexOf(block)]!.text,
      );
    }
  });

  test('extractPaperTextFromPdf builds the Paper_Text directly', async () => {
    const paper = await extractPaperTextFromPdf(bytesOf(ONE_PAGE_PDF));
    expect(paper.pageCount).toBe(1);
    expect(paper.fullText).toContain('Hello library world');
  });

  test('a non-PDF input throws the typed PdfExtractError', async () => {
    await expect(extractPdfPages(bytesOf('this is not a pdf at all'))).rejects.toBeInstanceOf(
      PdfExtractError,
    );
  });
});
