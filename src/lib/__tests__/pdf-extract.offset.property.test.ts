/**
 * Property test — Property 2: Paper_Text offset invariant (task 4.16).
 *
 * // Feature: evidence-library, Property: Paper_Text offset invariant
 *
 * Exercises the pure `buildPaperText(pages)` in `../pdf-extract`, which turns
 * already-extracted pages (each a list of SourceBlock {kind, text}) into a
 * Paper_Text: one `fullText`, an ordered list of blocks with 1-based pages and
 * `[start, end)` offsets, the length, the page/total counts, the dropped pages
 * past `PDF_MAX_PAGES`, and the not-extractable pages.
 *
 * Properties asserted (Requirements 5.7, 5.4, with 5.6 and 5.8 for the
 * page-level guarantees):
 *  - Offset invariant: every block has `0 <= start < end <= length` and
 *    `fullText.slice(start, end)` equals that block's source text.
 *  - Blocks are in order and non-overlapping, with exactly one `\n` separating
 *    consecutive blocks (`block.start === previous.end + 1`).
 *  - `length === fullText.length`.
 *  - A page with zero non-whitespace text contributes no block and appears in
 *    `notExtractablePages`; a page flagged `extractable: false` has its blocks
 *    (if any) marked `extractable: false`.
 *  - `pageCount === min(totalPageCount, PDF_MAX_PAGES)`,
 *    `totalPageCount === pages.length`, and `droppedPages` lists the pages past
 *    the cap.
 *  - Every stored block satisfies `start < end` (no empty spans).
 *
 * Validates: Requirements 5.7, 5.4.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import {
  buildPaperText,
  PDF_MAX_PAGES,
  type ExtractedPage,
  type SourceBlock,
} from '../pdf-extract';

const RUNS = { numRuns: 200 };

const KINDS: SourceBlock['kind'][] = ['heading', 'paragraph', 'quote', 'item'];

/** Text that may be empty, whitespace-only, or carry Unicode and newlines. */
const blockTextArb: fc.Arbitrary<string> = fc.oneof(
  // Whitespace-only (including empty), to exercise non-readable blocks.
  fc.stringMatching(/^[ \t\n\r\u00a0]{0,6}$/),
  // Arbitrary text, possibly with Unicode and embedded whitespace.
  fc.string({ unit: 'binary', maxLength: 20 }),
);

const blockArb: fc.Arbitrary<SourceBlock> = fc.record({
  kind: fc.constantFrom(...KINDS),
  text: blockTextArb,
});

/**
 * A page: a list of blocks and an optional explicit `extractable` flag. When
 * the flag is `null` the key is omitted so the builder infers it; otherwise
 * the page is flagged `true` or `false`. Empty pages (no blocks) and
 * whitespace-only blocks arise naturally from the generators.
 */
const pageArb: fc.Arbitrary<ExtractedPage> = fc
  .record({
    blocks: fc.array(blockArb, { maxLength: 5 }),
    flag: fc.option(fc.boolean(), { nil: null }),
  })
  .map(({ blocks, flag }) =>
    flag === null ? { blocks } : { blocks, extractable: flag },
  );

/** Pages: usually small, but sometimes large enough to exceed PDF_MAX_PAGES. */
const pagesArb: fc.Arbitrary<ExtractedPage[]> = fc.oneof(
  { weight: 4, arbitrary: fc.array(pageArb, { maxLength: 12 }) },
  {
    weight: 1,
    arbitrary: fc.array(pageArb, {
      minLength: PDF_MAX_PAGES - 2,
      maxLength: PDF_MAX_PAGES + 5,
    }),
  },
);

/** A block carries readable text when it has a non-whitespace character. */
function hasText(block: SourceBlock): boolean {
  return block.text.trim() !== '';
}

describe('Feature: evidence-library, Property: Paper_Text offset invariant', () => {
  test('every block offset indexes back to its source text, in order and non-overlapping', () => {
    fc.assert(
      fc.property(pagesArb, (pages) => {
        const result = buildPaperText(pages);
        const kept = pages.slice(0, PDF_MAX_PAGES);

        // length tracks fullText exactly.
        expect(result.length).toBe(result.fullText.length);

        // Rebuild the expected flat list of readable source texts, in reading
        // order over the kept pages, to compare against the emitted blocks.
        const expectedTexts: string[] = [];
        for (const page of kept) {
          for (const block of page.blocks) {
            if (hasText(block)) expectedTexts.push(block.text);
          }
        }
        expect(result.blocks.length).toBe(expectedTexts.length);

        let previousEnd: number | null = null;
        result.blocks.forEach((block, i) => {
          // Offset invariant: 0 <= start < end <= length.
          expect(block.start).toBeGreaterThanOrEqual(0);
          expect(block.start).toBeLessThan(block.end);
          expect(block.end).toBeLessThanOrEqual(result.length);

          // The slice reproduces the exact source text.
          expect(result.fullText.slice(block.start, block.end)).toBe(expectedTexts[i]);

          // In order and non-overlapping, with exactly one '\n' separator
          // between consecutive blocks.
          if (previousEnd === null) {
            expect(block.start).toBe(0);
          } else {
            expect(block.start).toBe(previousEnd + 1);
            expect(result.fullText[previousEnd]).toBe('\n');
          }
          previousEnd = block.end;
        });
      }),
      RUNS,
    );
  });

  test('page-level guarantees: counts, dropped pages, not-extractable pages and the extractable flag', () => {
    fc.assert(
      fc.property(pagesArb, (pages) => {
        const result = buildPaperText(pages);
        const kept = pages.slice(0, PDF_MAX_PAGES);

        // Counts.
        expect(result.totalPageCount).toBe(pages.length);
        expect(result.pageCount).toBe(Math.min(pages.length, PDF_MAX_PAGES));

        // Dropped pages: the 1-based pages beyond the cap.
        const expectedDropped: number[] = [];
        for (let p = PDF_MAX_PAGES + 1; p <= pages.length; p++) expectedDropped.push(p);
        expect(result.droppedPages).toEqual(expectedDropped);

        // Per-page expectations, computed independently from the builder.
        const expectedNotExtractable: number[] = [];
        // Map 1-based kept page number -> the flag the builder should use.
        const expectedFlagByPage = new Map<number, boolean>();
        kept.forEach((page, index) => {
          const pageNumber = index + 1;
          const readable = page.blocks.filter(hasText);
          const flag = page.extractable ?? readable.length > 0;
          expectedFlagByPage.set(pageNumber, flag);
          // A page lands in notExtractablePages when flagged not extractable
          // or when it has no readable text at all.
          if (!flag || readable.length === 0) expectedNotExtractable.push(pageNumber);
        });
        expect(result.notExtractablePages).toEqual(expectedNotExtractable);

        // A page with zero readable text contributes no block.
        const pagesWithBlocks = new Set(result.blocks.map((b) => b.page));
        kept.forEach((page, index) => {
          const pageNumber = index + 1;
          if (page.blocks.filter(hasText).length === 0) {
            expect(pagesWithBlocks.has(pageNumber)).toBe(false);
          }
        });

        // Every block carries its page's extractable flag, and no empty spans.
        for (const block of result.blocks) {
          expect(block.start).toBeLessThan(block.end);
          expect(block.extractable).toBe(expectedFlagByPage.get(block.page));
          // Pages are 1-based and never past the cap.
          expect(block.page).toBeGreaterThanOrEqual(1);
          expect(block.page).toBeLessThanOrEqual(PDF_MAX_PAGES);
        }
      }),
      RUNS,
    );
  });
});
