/**
 * Unit tests for `buildPaperText(pages)` in `../pdf-extract` (task 4.17),
 * focused on blank, all-whitespace, flagged and oversized documents, plus a
 * few concrete offset/separator and round-trip examples.
 *
 * These complement the offset-invariant property test (task 4.16) in
 * `pdf-extract.offset.property.test.ts`, which already asserts the generic
 * `0 <= start < end <= length`, ordering, non-overlap and slice-round-trip
 * invariants across generated inputs. Here we pin exact behaviour on specific
 * documents: empty handling, the single-`\n` separator, the 400-page cap and
 * the not-extractable / dropped page bookkeeping.
 *
 * Requirements: 5.6 (not-extractable pages), 5.8 (page cap and recorded total).
 */

import { describe, expect, test } from 'vitest';

import {
  buildPaperText,
  PDF_MAX_PAGES,
  type ExtractedPage,
  type SourceBlock,
} from '../pdf-extract';

/** Shorthand for a single block of the given kind and text. */
function block(text: string, kind: SourceBlock['kind'] = 'paragraph'): SourceBlock {
  return { kind, text };
}

/** A page carrying the given blocks; `extractable` left to inference. */
function page(...blocks: SourceBlock[]): ExtractedPage {
  return { blocks };
}

describe('buildPaperText — blank and empty documents', () => {
  test('a completely blank document (zero pages) yields an empty Paper_Text', () => {
    const result = buildPaperText([]);

    expect(result.fullText).toBe('');
    expect(result.blocks).toEqual([]);
    expect(result.length).toBe(0);
    expect(result.pageCount).toBe(0);
    expect(result.totalPageCount).toBe(0);
    expect(result.droppedPages).toEqual([]);
    expect(result.notExtractablePages).toEqual([]);
  });

  test('an all-whitespace document marks every page not extractable and emits no blocks', () => {
    const pages: ExtractedPage[] = [
      page(block('   '), block('\t\n')),
      page(block('')),
      page(block('\u00a0 \r\n')),
    ];

    const result = buildPaperText(pages);

    expect(result.blocks).toEqual([]);
    expect(result.fullText).toBe('');
    expect(result.length).toBe(0);
    expect(result.pageCount).toBe(3);
    expect(result.totalPageCount).toBe(3);
    expect(result.droppedPages).toEqual([]);
    // Every page had no readable text, so all are listed (1-based).
    expect(result.notExtractablePages).toEqual([1, 2, 3]);
  });
});

describe('buildPaperText — the extractable flag', () => {
  test('a page flagged extractable:false but carrying text emits its blocks flagged false and lists the page', () => {
    const pages: ExtractedPage[] = [
      { blocks: [block('Scanned but has an OCR guess.')], extractable: false },
    ];

    const result = buildPaperText(pages);

    expect(result.fullText).toBe('Scanned but has an OCR guess.');
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]).toEqual({
      kind: 'paragraph',
      page: 1,
      start: 0,
      end: 'Scanned but has an OCR guess.'.length,
      extractable: false,
    });
    // The page is reported as not extractable despite carrying a block.
    expect(result.notExtractablePages).toEqual([1]);
    expect(result.pageCount).toBe(1);
    expect(result.totalPageCount).toBe(1);
  });

  test('a page flagged extractable:true with readable text is not listed as not-extractable', () => {
    const pages: ExtractedPage[] = [
      { blocks: [block('Clean text.')], extractable: true },
    ];

    const result = buildPaperText(pages);

    expect(result.blocks[0]?.extractable).toBe(true);
    expect(result.notExtractablePages).toEqual([]);
  });
});

describe('buildPaperText — interleaved readable and blank pages', () => {
  test('offsets, pages and notExtractablePages are correct across a mix', () => {
    // page 1: readable, page 2: blank, page 3: readable (two blocks),
    // page 4: whitespace-only, page 5: readable.
    const pages: ExtractedPage[] = [
      page(block('Alpha')),
      page(block('   ')),
      page(block('Beta', 'heading'), block('Gamma')),
      page(block('\n\t')),
      page(block('Delta')),
    ];

    const result = buildPaperText(pages);

    // Blocks joined by exactly one '\n' between every consecutive pair.
    expect(result.fullText).toBe('Alpha\nBeta\nGamma\nDelta');
    expect(result.length).toBe(result.fullText.length);

    expect(result.blocks).toEqual([
      { kind: 'paragraph', page: 1, start: 0, end: 5, extractable: true },
      { kind: 'heading', page: 3, start: 6, end: 10, extractable: true },
      { kind: 'paragraph', page: 3, start: 11, end: 16, extractable: true },
      { kind: 'paragraph', page: 5, start: 17, end: 22, extractable: true },
    ]);

    // Exactly the two blank pages are not extractable.
    expect(result.notExtractablePages).toEqual([2, 4]);
    expect(result.pageCount).toBe(5);
    expect(result.totalPageCount).toBe(5);
    expect(result.droppedPages).toEqual([]);

    // Each block's slice reproduces its source text.
    expect(result.fullText.slice(0, 5)).toBe('Alpha');
    expect(result.fullText.slice(6, 10)).toBe('Beta');
    expect(result.fullText.slice(11, 16)).toBe('Gamma');
    expect(result.fullText.slice(17, 22)).toBe('Delta');
  });
});

describe('buildPaperText — oversized documents and the page cap', () => {
  test('exactly PDF_MAX_PAGES pages keeps all pages with nothing dropped', () => {
    const pages: ExtractedPage[] = Array.from({ length: PDF_MAX_PAGES }, (_, i) =>
      page(block(`p${i + 1}`)),
    );

    const result = buildPaperText(pages);

    expect(result.pageCount).toBe(PDF_MAX_PAGES);
    expect(result.totalPageCount).toBe(PDF_MAX_PAGES);
    expect(result.droppedPages).toEqual([]);
    expect(result.blocks).toHaveLength(PDF_MAX_PAGES);
    expect(result.blocks[PDF_MAX_PAGES - 1]?.page).toBe(PDF_MAX_PAGES);
  });

  test('PDF_MAX_PAGES + 1 pages drops the last page and records the original total', () => {
    const pages: ExtractedPage[] = Array.from({ length: PDF_MAX_PAGES + 1 }, (_, i) =>
      page(block(`p${i + 1}`)),
    );

    const result = buildPaperText(pages);

    expect(result.pageCount).toBe(PDF_MAX_PAGES);
    expect(result.totalPageCount).toBe(PDF_MAX_PAGES + 1);
    expect(result.droppedPages).toEqual([PDF_MAX_PAGES + 1]);
    // The dropped page's text never appears in fullText.
    expect(result.fullText).not.toContain(`p${PDF_MAX_PAGES + 1}`);
    expect(result.fullText).toContain(`p${PDF_MAX_PAGES}`);
    // No kept block carries a page past the cap.
    expect(Math.max(...result.blocks.map((b) => b.page))).toBe(PDF_MAX_PAGES);
  });

  test('many pages past the cap are all dropped with the right 1-based numbers', () => {
    const extra = 5;
    const pages: ExtractedPage[] = Array.from(
      { length: PDF_MAX_PAGES + extra },
      (_, i) => page(block(`text-${i + 1}`)),
    );

    const result = buildPaperText(pages);

    expect(result.pageCount).toBe(PDF_MAX_PAGES);
    expect(result.totalPageCount).toBe(PDF_MAX_PAGES + extra);
    expect(result.droppedPages).toEqual([
      PDF_MAX_PAGES + 1,
      PDF_MAX_PAGES + 2,
      PDF_MAX_PAGES + 3,
      PDF_MAX_PAGES + 4,
      PDF_MAX_PAGES + 5,
    ]);
    // None of the dropped pages' text leaked into fullText.
    for (let p = PDF_MAX_PAGES + 1; p <= PDF_MAX_PAGES + extra; p++) {
      expect(result.fullText).not.toContain(`text-${p}`);
    }
  });
});

describe('buildPaperText — separator and offset edge cases', () => {
  test('a single page with a single block has no leading separator', () => {
    const result = buildPaperText([page(block('Only'))]);

    expect(result.fullText).toBe('Only');
    expect(result.blocks).toEqual([
      { kind: 'paragraph', page: 1, start: 0, end: 4, extractable: true },
    ]);
    // No stray newline before the first block.
    expect(result.fullText.startsWith('\n')).toBe(false);
  });

  test('multiple blocks on one page are separated by exactly one newline', () => {
    const result = buildPaperText([page(block('one'), block('two'), block('three'))]);

    expect(result.fullText).toBe('one\ntwo\nthree');
    // Exactly one '\n' between each pair — no doubled separators.
    expect(result.fullText).not.toContain('\n\n');

    const starts = result.blocks.map((b) => b.start);
    const ends = result.blocks.map((b) => b.end);
    expect(starts).toEqual([0, 4, 8]);
    expect(ends).toEqual([3, 7, 13]);
    // Each gap between a block end and the next start is a single '\n'.
    expect(result.fullText.slice(ends[0], starts[1])).toBe('\n');
    expect(result.fullText.slice(ends[1], starts[2])).toBe('\n');
  });

  test('a block with internal newlines and unicode round-trips through slice', () => {
    const tricky = 'Line 1\nLíne 2 — café ☕\nΔέλτα 日本語';
    const result = buildPaperText([page(block(tricky, 'quote'), block('after'))]);

    expect(result.blocks).toHaveLength(2);
    const first = result.blocks[0]!;
    const second = result.blocks[1]!;

    // The block's own internal '\n' characters are preserved verbatim.
    expect(result.fullText.slice(first.start, first.end)).toBe(tricky);
    expect(first.kind).toBe('quote');

    // The separator added between blocks is a single '\n' on top of the
    // block's own trailing content.
    expect(result.fullText.slice(first.end, second.start)).toBe('\n');
    expect(result.fullText.slice(second.start, second.end)).toBe('after');

    // Offsets still index back exactly despite multi-byte characters.
    expect(first.start).toBe(0);
    expect(first.end).toBe(tricky.length);
    expect(result.length).toBe(result.fullText.length);
  });
});
