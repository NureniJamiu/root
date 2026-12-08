/**
 * Property test — Property 5: Anchor resolution invariant (task 4.19).
 *
 * // Feature: evidence-library, Property: anchor resolution invariant
 *
 * Exercises the pure `resolveAnchor(paperText, anchor)` in `../anchor`. An
 * anchor resolves when, and only when, every one of these holds for the given
 * Paper_Text:
 *   - `start >= 0`,
 *   - `start < end`,
 *   - `end <= length`,
 *   - `fullText.slice(start, end)` equals the anchor's `quote` exactly, and
 *   - the anchor's `page` equals the page of the block containing `start`
 *     (the block whose `[start, end)` covers the offset).
 * On failure it returns a typed reason, checked in a fixed precedence:
 * `out-of-range`, then `quote-mismatch`, then `page-mismatch`.
 *
 * The generator builds a `ResolvableText` the way `buildPaperText` lays one
 * out: block texts are concatenated into `fullText` with exactly one `\n`
 * between consecutive blocks, so each block owns `[start, end)` with
 * `end = start + text.length` and the separators fall in no block.
 *
 * Validates: Requirements 10.5, 10.6.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { AnchorBlock, AnchorFailure, PassageAnchor, ResolvableText } from '../anchor';
import { resolveAnchor } from '../anchor';

const RUNS = { numRuns: 300 };

/** A fixed, schema-valid uuid and version — `resolveAnchor` ignores both. */
const ENTRY_ID = '00000000-0000-4000-8000-000000000001';
const VERSION = 1;

/** One generated block: a 1-based page and a non-empty text. */
interface GenBlock {
  readonly page: number;
  readonly text: string;
}

/** Non-empty block text, possibly with Unicode but never containing '\n'. */
const blockTextArb: fc.Arbitrary<string> = fc
  .string({ unit: 'binary', minLength: 1, maxLength: 24 })
  .map((s) => s.replace(/\n/g, ' '))
  .filter((s) => s.length > 0);

/**
 * A run of blocks with ascending-ish 1-based pages. Pages need not be strictly
 * increasing (a page can hold several blocks), but they are non-decreasing so
 * the layout mirrors a real Paper_Text in reading order.
 */
const genBlocksArb: fc.Arbitrary<GenBlock[]> = fc
  .array(
    fc.record({ text: blockTextArb, bump: fc.boolean() }),
    { minLength: 1, maxLength: 8 },
  )
  .map((rows) => {
    let page = 1;
    return rows.map((row, i) => {
      if (i > 0 && row.bump) page += 1;
      return { page, text: row.text };
    });
  });

/**
 * Lay generated blocks out into a `ResolvableText` exactly as `buildPaperText`
 * does: one `fullText`, blocks separated by a single '\n', each block's
 * `start` = running length and `end = start + text.length`.
 */
function layout(blocks: GenBlock[]): {
  readonly paperText: ResolvableText;
  readonly spans: readonly AnchorBlock[];
} {
  let fullText = '';
  const spans: AnchorBlock[] = [];
  for (const block of blocks) {
    if (fullText.length > 0) fullText += '\n';
    const start = fullText.length;
    fullText += block.text;
    const end = fullText.length;
    spans.push({ page: block.page, start, end });
  }
  return {
    paperText: { fullText, length: fullText.length, blocks: spans },
    spans,
  };
}

/** Pick an element by a non-negative index, wrapping; asserts non-empty input. */
function pick<T>(items: readonly T[], at: number): T {
  const item = items[at % items.length];
  if (item === undefined) throw new Error('pick from empty array');
  return item;
}

function anchor(overrides: Partial<PassageAnchor>): PassageAnchor {
  return {
    libraryEntryId: ENTRY_ID,
    version: VERSION,
    page: 1,
    start: 0,
    end: 1,
    quote: '',
    ...overrides,
  };
}

/**
 * The reference specification of `resolveAnchor`, written independently from
 * the implementation. Returns `null` when the anchor resolves, otherwise the
 * expected failure reason in the required precedence order.
 */
function expectedReason(paperText: ResolvableText, a: PassageAnchor): AnchorFailure | null {
  if (a.start < 0 || a.start >= a.end || a.end > paperText.length) return 'out-of-range';
  if (paperText.fullText.slice(a.start, a.end) !== a.quote) return 'quote-mismatch';
  const container = paperText.blocks.find((b) => b.start <= a.start && a.start < b.end);
  if (!container || container.page !== a.page) return 'page-mismatch';
  return null;
}

describe('Feature: evidence-library, Property: anchor resolution invariant', () => {
  test('a real block span with the exact slice and page resolves to that slice', () => {
    fc.assert(
      fc.property(
        genBlocksArb,
        fc.nat(),
        (blocks, at) => {
          const { paperText, spans } = layout(blocks);
          const span = pick(spans, at);
          const slice = paperText.fullText.slice(span.start, span.end);
          const result = resolveAnchor(
            paperText,
            anchor({ page: span.page, start: span.start, end: span.end, quote: slice }),
          );
          expect(result).toEqual({ resolved: true, text: slice });
          // Round-trip: the returned text is the live slice and equals the quote.
          if (result.resolved) {
            expect(result.text).toBe(slice);
            expect(paperText.fullText.slice(span.start, span.end)).toBe(result.text);
          }
        },
      ),
      RUNS,
    );
  });

  test('out-of-range offsets fail before the quote and page are even consulted', () => {
    fc.assert(
      fc.property(
        genBlocksArb,
        fc.nat(),
        fc.constantFrom<'neg' | 'empty' | 'past'>('neg', 'empty', 'past'),
        (blocks, at, kind) => {
          const { paperText, spans } = layout(blocks);
          const span = pick(spans, at);
          // A correct slice/page would otherwise resolve; only the offsets are wrong.
          const base = {
            page: span.page,
            quote: paperText.fullText.slice(span.start, span.end),
          };
          let overrides: Partial<PassageAnchor>;
          if (kind === 'neg') {
            overrides = { ...base, start: -1, end: span.end };
          } else if (kind === 'empty') {
            overrides = { ...base, start: span.start, end: span.start };
          } else {
            overrides = { ...base, start: span.start, end: paperText.length + 1 };
          }
          expect(resolveAnchor(paperText, anchor(overrides))).toEqual({
            resolved: false,
            reason: 'out-of-range',
          });
        },
      ),
      RUNS,
    );
  });

  test('a correct span with a mutated quote fails as a quote mismatch (not a page mismatch)', () => {
    fc.assert(
      fc.property(
        genBlocksArb,
        fc.nat(),
        fc.nat(),
        (blocks, at, mutateAt) => {
          const { paperText, spans } = layout(blocks);
          const span = pick(spans, at);
          const slice = paperText.fullText.slice(span.start, span.end);
          // Flip one character of the slice so the stored quote no longer matches.
          const idx = mutateAt % slice.length;
          const replacement = slice[idx] === 'x' ? 'y' : 'x';
          const mutated = slice.slice(0, idx) + replacement + slice.slice(idx + 1);
          // The mutation changes at least one character, so it is a real drift.
          expect(mutated).not.toBe(slice);
          // Use the correct page so only the quote is wrong — the reason must be
          // quote-mismatch, proving quote precedes page in the order.
          expect(
            resolveAnchor(
              paperText,
              anchor({ page: span.page, start: span.start, end: span.end, quote: mutated }),
            ),
          ).toEqual({ resolved: false, reason: 'quote-mismatch' });
        },
      ),
      RUNS,
    );
  });

  test('a correct span and quote on the wrong page fails as a page mismatch', () => {
    fc.assert(
      fc.property(
        genBlocksArb,
        fc.nat(),
        fc.integer({ min: 1, max: 1000 }),
        (blocks, at, pageDelta) => {
          const { paperText, spans } = layout(blocks);
          const span = pick(spans, at);
          const slice = paperText.fullText.slice(span.start, span.end);
          const wrongPage = span.page + pageDelta; // strictly different, still positive
          expect(
            resolveAnchor(
              paperText,
              anchor({ page: wrongPage, start: span.start, end: span.end, quote: slice }),
            ),
          ).toEqual({ resolved: false, reason: 'page-mismatch' });
        },
      ),
      RUNS,
    );
  });

  test("a start on a '\\n' separator lands in no block and fails as a page mismatch", () => {
    fc.assert(
      fc.property(
        // At least two blocks so there is a separator between them.
        genBlocksArb.filter((bs) => bs.length >= 2),
        fc.nat(),
        (blocks, at) => {
          const { paperText, spans } = layout(blocks);
          // Separator offsets are exactly the `end` of every block but the last.
          const sepStarts = spans.slice(0, -1).map((s) => s.end);
          const sepStart = pick(sepStarts, at);
          expect(paperText.fullText[sepStart]).toBe('\n');
          // A one-character span over the '\n' with the exact quote and any page:
          // no block covers the separator, so it is always a page mismatch.
          expect(
            resolveAnchor(
              paperText,
              anchor({ page: 1, start: sepStart, end: sepStart + 1, quote: '\n' }),
            ),
          ).toEqual({ resolved: false, reason: 'page-mismatch' });
        },
      ),
      RUNS,
    );
  });

  test('matches the reference specification on broadly generated anchors', () => {
    // Build a pool of plausible offsets (real spans, separators, out-of-range)
    // and pages, so the generated anchor hits every branch of the invariant.
    const caseArb = genBlocksArb.chain((blocks) => {
      const { paperText, spans } = layout(blocks);
      const offsets = [
        -1,
        0,
        paperText.length,
        paperText.length + 1,
        ...spans.flatMap((s) => [s.start, s.end]),
      ];
      const quotes = [
        '',
        '\n',
        ...spans.map((s) => paperText.fullText.slice(s.start, s.end)),
      ];
      return fc.record({
        paperText: fc.constant(paperText),
        start: fc.constantFrom(...offsets),
        end: fc.constantFrom(...offsets),
        page: fc.integer({ min: 1, max: 6 }),
        quote: fc.constantFrom(...quotes),
      });
    });

    fc.assert(
      fc.property(caseArb, ({ paperText, start, end, page, quote }) => {
        const a = anchor({ start, end, page, quote });
        const result = resolveAnchor(paperText, a);
        const reason = expectedReason(paperText, a);
        if (reason === null) {
          expect(result).toEqual({
            resolved: true,
            text: paperText.fullText.slice(start, end),
          });
        } else {
          expect(result).toEqual({ resolved: false, reason });
        }
      }),
      RUNS,
    );
  });
});
