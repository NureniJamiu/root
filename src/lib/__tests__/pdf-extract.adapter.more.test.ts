// @vitest-environment node
/**
 * Fuller coverage for the server-side PDF adapter in `../pdf-extract` (task
 * 6.2): `extractPdfPages`, `extractPaperTextFromPdf` and `PdfExtractError`.
 *
 * The smoke test (`pdf-extract.adapter.test.ts`) pins that pdf.js loads under
 * the Node test environment, a readable page yields blocks, and a non-PDF
 * throws the typed error. This file extends that without repeating the smoke
 * cases: a multi-page PDF, an image-only (text-free) page, the `maxPages`
 * option and the 400-page cap, corrupt input, and cross-runtime determinism.
 *
 * All PDFs are built inline as minimal-but-valid byte strings, following the
 * pattern of the smoke test. Each helper documents how its page content is
 * shaped (text runs vs. a bare vector path) so the intent stays legible.
 *
 * Requirements:
 *  - 5.1  the adapter reads an Original_File into page-structured text
 *  - 5.4  every block records a 1-based page and `[start, end)` offsets
 *  - 5.6  a page with no readable text is marked not extractable, kept
 *  - 5.8  a PDF past 400 pages yields pages 1..400 with the total recorded
 *  - 5.10 corrupt / unreadable input throws a researcher-safe typed error
 */

import { describe, expect, test } from 'vitest';

import {
  buildPaperText,
  extractPaperTextFromPdf,
  extractPdfPages,
  PDF_MAX_PAGES,
  PdfExtractError,
  type ExtractedPage,
} from '../pdf-extract';

const bytesOf = (s: string) => new TextEncoder().encode(s);

/**
 * Build a minimal valid PDF from a list of page content streams.
 *
 * Objects: 1 = catalog, 2 = pages tree, 3 = shared Helvetica font, then one
 * `Page` object and one content-stream object per page. Offsets in the xref
 * table are not read by pdf.js when it falls back to "indexing all PDF
 * objects" (the warning the smoke test shows), so we keep a valid-shaped but
 * zeroed xref; pdf.js scans the objects directly. This mirrors how the
 * smoke-test PDF is accepted.
 *
 * @param contents one content stream per page, in page order.
 */
function makePdf(contents: readonly string[]): Uint8Array {
  const FONT_OBJ = 3;
  const firstPageObj = 4;
  const pageCount = contents.length;
  // Page objects occupy [4 .. 4+pageCount), content objects follow them.
  const pageObjNums = contents.map((_, i) => firstPageObj + i);
  const contentObjNums = contents.map((_, i) => firstPageObj + pageCount + i);

  const kids = pageObjNums.map((n) => `${n} 0 R`).join(' ');

  const header = `%PDF-1.4\n`;
  const objects: string[] = [];
  objects.push(`1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n`);
  objects.push(`2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pageCount}>>endobj\n`);
  objects.push(
    `${FONT_OBJ} 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n`,
  );
  contents.forEach((stream, i) => {
    const pageNum = pageObjNums[i]!;
    const contentNum = contentObjNums[i]!;
    objects.push(
      `${pageNum} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${contentNum} 0 R/Resources<</Font<</F1 ${FONT_OBJ} 0 R>>>>>>endobj\n`,
    );
    objects.push(
      `${contentNum} 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\n`,
    );
  });

  const totalObjs = 3 + pageCount * 2;
  const body = objects.join('');
  const trailer =
    `xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n` +
    `trailer<</Root 1 0 R/Size ${totalObjs + 1}>>\nstartxref\n0\n%%EOF`;
  return bytesOf(header + body + trailer);
}

/** A content stream that prints one line of text at the given position. */
function textStream(text: string, x = 100, y = 700): string {
  return `BT /F1 24 Tf ${x} ${y} Td (${text}) Tj ET`;
}

/**
 * A content stream that draws a vector rectangle and strokes it, with no text
 * operators at all. This models an image-only / scan page: the page has a
 * content stream and renders, but carries no text layer, so pdf.js returns no
 * text items and the adapter marks it not extractable (Requirement 5.6). A
 * truly embedded raster image would need a binary XObject that is awkward to
 * inline; a path-only stream exercises the same "no text runs" branch.
 */
const NO_TEXT_STREAM = `50 50 200 200 re S`;

describe('extractPdfPages — multi-page documents', () => {
  test('a 3-page PDF yields one page of blocks per page, in order', async () => {
    const pdf = makePdf([
      textStream('Alpha page one text'),
      textStream('Bravo page two text'),
      textStream('Charlie page three text'),
    ]);
    const pages = await extractPdfPages(pdf);

    expect(pages).toHaveLength(3);
    for (const page of pages) {
      expect(page.extractable).toBe(true);
      expect(page.blocks.length).toBeGreaterThan(0);
    }
    expect(pages[0]!.blocks.map((b) => b.text).join(' ')).toContain('Alpha page one');
    expect(pages[1]!.blocks.map((b) => b.text).join(' ')).toContain('Bravo page two');
    expect(pages[2]!.blocks.map((b) => b.text).join(' ')).toContain('Charlie page three');
  });

  test('buildPaperText assigns 1-based pages, correct offsets and joins pages', async () => {
    const pdf = makePdf([
      textStream('Alpha page one text'),
      textStream('Bravo page two text'),
    ]);
    const pages = await extractPdfPages(pdf);
    const paper = buildPaperText(pages);

    expect(paper.pageCount).toBe(2);
    expect(paper.totalPageCount).toBe(2);
    expect(paper.droppedPages).toEqual([]);
    expect(paper.notExtractablePages).toEqual([]);

    // Pages are 1-based and non-decreasing across the block list.
    const seenPages = paper.blocks.map((b) => b.page);
    expect(Math.min(...seenPages)).toBe(1);
    expect(Math.max(...seenPages)).toBe(2);
    for (let i = 1; i < seenPages.length; i++) {
      expect(seenPages[i]!).toBeGreaterThanOrEqual(seenPages[i - 1]!);
    }

    // The offset invariant: every block's span is its own text, offsets rise
    // without overlap, and nothing runs past the full text length.
    const flat = pages.flatMap((p) => p.blocks);
    expect(paper.blocks).toHaveLength(flat.length);
    let prevEnd = -1;
    paper.blocks.forEach((block, i) => {
      expect(block.start).toBeGreaterThanOrEqual(0);
      expect(block.start).toBeLessThan(block.end);
      expect(block.end).toBeLessThanOrEqual(paper.length);
      expect(block.start).toBeGreaterThan(prevEnd);
      prevEnd = block.end;
      expect(paper.fullText.slice(block.start, block.end)).toBe(flat[i]!.text);
    });

    // Page one's text precedes page two's in the joined full text.
    const firstPageText = pages[0]!.blocks.map((b) => b.text).join('\n');
    const secondPageText = pages[1]!.blocks.map((b) => b.text).join('\n');
    expect(paper.fullText.indexOf(firstPageText.split('\n')[0]!)).toBeLessThan(
      paper.fullText.indexOf(secondPageText.split('\n')[0]!),
    );
  });
});

describe('extractPdfPages — pages without a text layer', () => {
  test('an image-only (text-free) page is returned, not extractable, with no blocks', async () => {
    // Page 1 draws only a vector path (no text); page 2 has real text, so we
    // confirm processing continues past the unreadable page (Requirement 5.6).
    const pdf = makePdf([NO_TEXT_STREAM, textStream('Real text on page two')]);
    const pages = await extractPdfPages(pdf);

    expect(pages).toHaveLength(2);
    expect(pages[0]!.extractable).toBe(false);
    expect(pages[0]!.blocks).toHaveLength(0);
    expect(pages[1]!.extractable).toBe(true);
    expect(pages[1]!.blocks.length).toBeGreaterThan(0);
  });

  test('buildPaperText lists the text-free page in notExtractablePages', async () => {
    const pdf = makePdf([NO_TEXT_STREAM, textStream('Real text on page two')]);
    const paper = buildPaperText(await extractPdfPages(pdf));

    expect(paper.notExtractablePages).toEqual([1]);
    // The text-free page contributes no block, so every stored block is on
    // page 2 and the offset invariant still holds.
    expect(paper.blocks.every((b) => b.page === 2)).toBe(true);
    expect(paper.fullText).toContain('Real text on page two');
  });
});

describe('extractPdfPages — maxPages and the 400-page cap', () => {
  test('maxPages stops reading early (maxPages 1 on a 2-page PDF → one page)', async () => {
    const pdf = makePdf([
      textStream('Alpha page one text'),
      textStream('Bravo page two text'),
    ]);
    const pages = await extractPdfPages(pdf, { maxPages: 1 });

    expect(pages).toHaveLength(1);
    expect(pages[0]!.blocks.map((b) => b.text).join(' ')).toContain('Alpha page one');
  });

  test('extractPaperTextFromPdf honours maxPages for its page count', async () => {
    const pdf = makePdf([
      textStream('Alpha page one text'),
      textStream('Bravo page two text'),
    ]);
    const paper = await extractPaperTextFromPdf(pdf, { maxPages: 1 });

    expect(paper.pageCount).toBe(1);
    // With maxPages the reader stops early, so the dropped-page accounting of
    // the 400 cap (totalPageCount > pageCount) does not apply here.
    expect(paper.totalPageCount).toBe(1);
    expect(paper.fullText).toContain('Alpha page one');
    expect(paper.fullText).not.toContain('Bravo page two');
  });

  test('buildPaperText drops pages past the 400 cap and records the total', () => {
    // Synthetic page array rather than a 401-page PDF: the cap lives in the
    // pure builder, so a 401-element input exercises it directly and fast.
    const over = PDF_MAX_PAGES + 1;
    const pages: ExtractedPage[] = Array.from({ length: over }, (_, i) => ({
      blocks: [{ kind: 'paragraph', text: `Page ${i + 1} body text` }],
      extractable: true,
    }));
    const paper = buildPaperText(pages);

    expect(paper.pageCount).toBe(PDF_MAX_PAGES);
    expect(paper.totalPageCount).toBe(over);
    expect(paper.droppedPages).toEqual([over]);
    // Only pages 1..400 produced blocks; none sits on the dropped page.
    expect(Math.max(...paper.blocks.map((b) => b.page))).toBe(PDF_MAX_PAGES);
    expect(paper.blocks.some((b) => b.page === over)).toBe(false);
  });

  test('buildPaperText records every dropped page for a far-over-cap count', () => {
    const over = PDF_MAX_PAGES + 5;
    const pages: ExtractedPage[] = Array.from({ length: over }, (_, i) => ({
      blocks: [{ kind: 'paragraph', text: `body ${i + 1}` }],
    }));
    const paper = buildPaperText(pages);

    expect(paper.pageCount).toBe(PDF_MAX_PAGES);
    expect(paper.totalPageCount).toBe(over);
    expect(paper.droppedPages).toEqual([401, 402, 403, 404, 405]);
  });
});

describe('extractPdfPages — unreadable input', () => {
  test('a corrupt pseudo-PDF throws PdfExtractError with a researcher-safe reason', async () => {
    // Starts with the %PDF signature but the body is garbage, so pdf.js fails
    // to parse it: the adapter must surface the typed, stack-free error.
    const corrupt = bytesOf('%PDF-1.4\n%%%% not a real pdf body %%%%\n');
    const err = await extractPdfPages(corrupt).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(PdfExtractError);
    const pdfErr = err as PdfExtractError;
    // Researcher-safe: plain language, no stack trace or internal detail.
    expect(pdfErr.reason).toMatch(/could not be processed/i);
    expect(pdfErr.reason).not.toMatch(/stack|at Object|\.ts:|\.js:/i);
    // The corrupt-input path yields the generic message; the password branch
    // (`/password/i` on the pdf.js error) returns the password-specific text.
    // A password-protected PDF cannot be crafted as a tiny inline byte string
    // without an encryption dictionary and key derivation, so that branch is
    // covered by the adapter's `message` selection rather than exercised here.
    expect(pdfErr.reason).not.toMatch(/password/i);
    expect(pdfErr.name).toBe('PdfExtractError');
  });

  test('empty input throws PdfExtractError, not a raw error', async () => {
    await expect(extractPdfPages(new Uint8Array())).rejects.toBeInstanceOf(PdfExtractError);
  });

  test('extractPaperTextFromPdf propagates the typed error', async () => {
    await expect(
      extractPaperTextFromPdf(bytesOf('definitely not a pdf')),
    ).rejects.toBeInstanceOf(PdfExtractError);
  });
});

describe('extractPdfPages — determinism', () => {
  test('extracting the same bytes twice yields identical ExtractedPage[]', async () => {
    // Supports the cross-runtime determinism property (6.9): a fixed input
    // must map to one fixed page structure, run to run.
    const pdf = makePdf([
      textStream('Alpha page one text'),
      NO_TEXT_STREAM,
      textStream('Charlie page three text'),
    ]);
    const first = await extractPdfPages(pdf);
    const second = await extractPdfPages(pdf);

    expect(second).toEqual(first);
    // And the derived Paper_Text is identical too.
    expect(buildPaperText(second)).toEqual(buildPaperText(first));
  });
});
