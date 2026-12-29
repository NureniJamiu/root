/**
 * Property test — Property 9: RIS print→parse round-trip (task 4.13).
 *
 * // Feature: evidence-library, Property: RIS round-trip
 *
 * Exercises the pure RIS Reference_Printer and Reference_Parser in
 * `../reference-io`:
 *  - `printReferences(records, 'ris')` renders each record as an `ER`-terminated
 *    RIS record (`TY`, `AU`, `TI`, `JO`, `PY`/`DA`, `VL`, `IS`, `SP`/`EP`,
 *    `DO`, `UR`).
 *  - `parseReferences(text, 'ris')` reads those tags back into a
 *    Publication_Metadata record.
 *
 * Property (Property 9, the same equivalence as Property 8): for any valid
 * Publication_Metadata record carrying the round-trippable fields — title
 * (required, non-empty), authors (order significant), year OR date
 * (YYYY / YYYY-MM / YYYY-MM-DD), container, doi, url, volume, issue, pages —
 * `parseReferences(printReferences([rec], 'ris'), 'ris').records[0]`
 * `toMatchObject`s the record on those supported fields.
 *
 * The generators are shaped to the exact surface the RIS code round-trips,
 * read from `reference-io.ts` (not assumed):
 *  - values are trimmed, non-empty, single-line (the parser trims each tag
 *    value and splits on physical lines);
 *  - `date` matches the printer/parser's supported precision — the printer
 *    emits `DA  - YYYY[/MM[/DD]]` (with `/` placeholders) and the parser folds
 *    that back to `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, so the round-tripped
 *    `date` equals the input at the same precision;
 *  - `year` is an integer the printer writes verbatim and the parser reads back
 *    as a number (constrained so no digit is lost);
 *  - a page range is split into `SP`/`EP` from an en-dash or hyphen and rejoins
 *    as an en-dash range, so the expected `pages` for a range is the en-dash
 *    form; a single page round-trips verbatim.
 *
 * Also covers multiple records in one file, each `ER`-terminated and each
 * round-tripping independently.
 *
 * Validates: Requirements 8.6.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { parseReferences, printReferences, type ReferenceMetadata } from '../reference-io';

const RUNS = { numRuns: 200 };

/**
 * A trimmed, non-empty, single-line string with unicode/diacritics, safe to
 * round-trip through one RIS tag line. Control characters and line breaks are
 * excluded (the parser works line by line and trims each value), and the value
 * is trimmed and required non-empty so the printer emits it and the parser
 * reads it back unchanged.
 */
const cleanText: fc.Arbitrary<string> = fc
  .string({
    unit: fc.constantFrom(
      // plain words, digits, punctuation
      'a', 'b', 'c', 'Z', 'q', '1', '7', ' ', '.', ',', ':', '&', '(', ')', "'", '+',
      // diacritics and non-Latin scripts
      'é', 'ö', 'ü', 'ñ', 'ç', 'ø', 'ß', 'ő', 'Å', 'λ', 'Ω', '北', '京', 'м',
    ),
    minLength: 1,
    maxLength: 40,
  })
  .map((s) => s.replace(/\s+/g, ' ').trim())
  .filter((s) => s.length > 0);

/** An author name: clean text, but never containing the RIS tag separator run. */
const authorName: fc.Arbitrary<string> = cleanText;

/** A short alphanumeric token (volume, issue, single page). */
const token: fc.Arbitrary<string> = fc
  .string({ unit: fc.constantFrom('0', '1', '2', '3', '4', '9', 'A', 'e', 'S'), minLength: 1, maxLength: 6 })
  .filter((s) => s.length > 0);

/** A DOI-like string (no spaces, so it survives as a single tag value). */
const doiArb: fc.Arbitrary<string> = fc
  .record({ reg: fc.integer({ min: 1000, max: 999999 }), suf: token })
  .map(({ reg, suf }) => `10.${reg}/${suf}`);

/** A URL-like string (no spaces). */
const urlArb: fc.Arbitrary<string> = token.map((t) => `https://example.org/${t}`);

/** Two digits, zero-padded (month/day components of a `date`). */
const twoDigit = (min: number, max: number): fc.Arbitrary<string> =>
  fc.integer({ min, max }).map((n) => String(n).padStart(2, '0'));

/** A four-digit year string for `date` (exactly four digits, as `dateParts` requires). */
const yyyy: fc.Arbitrary<string> = fc.integer({ min: 1000, max: 9999 }).map(String);

/**
 * A date/year choice that round-trips:
 *  - `{ year }`: a positive integer ≤ 9999 (so the parser's `\d{1,4}` keeps
 *    every digit) written to `PY` and read back as a number.
 *  - `{ date }`: a `YYYY`, `YYYY-MM` or `YYYY-MM-DD` string carried through
 *    `DA` at the same precision.
 */
const dateOrYear: fc.Arbitrary<{ year?: number; date?: string }> = fc.oneof(
  fc.integer({ min: 1, max: 9999 }).map((year) => ({ year })),
  yyyy.map((y) => ({ date: y })),
  fc.record({ y: yyyy, m: twoDigit(1, 12) }).map(({ y, m }) => ({ date: `${y}-${m}` })),
  fc.record({ y: yyyy, m: twoDigit(1, 12), d: twoDigit(1, 31) }).map(({ y, m, d }) => ({
    date: `${y}-${m}-${d}`,
  })),
);

/**
 * A pages value and the value expected after round-trip. A range is split by
 * the printer into `SP`/`EP` and rejoined by the parser with an en-dash, so a
 * hyphen range normalises to an en-dash range; a single page is verbatim.
 */
const pagesArb: fc.Arbitrary<{ input: string; expected: string }> = fc.oneof(
  // single page
  token.map((p) => ({ input: p, expected: p })),
  // en-dash range
  fc.record({ a: token, b: token }).map(({ a, b }) => ({ input: `${a}–${b}`, expected: `${a}–${b}` })),
  // hyphen range (normalises to en-dash)
  fc.record({ a: token, b: token }).map(({ a, b }) => ({ input: `${a}-${b}`, expected: `${a}–${b}` })),
);

/** A generated record together with the subset expected back after round-trip. */
interface GenRecord {
  record: ReferenceMetadata;
  expected: ReferenceMetadata;
}

const recordArb: fc.Arbitrary<GenRecord> = fc
  .record({
    title: cleanText,
    authors: fc.option(fc.array(authorName, { minLength: 1, maxLength: 5 }), { nil: undefined }),
    when: dateOrYear,
    container: fc.option(cleanText, { nil: undefined }),
    doi: fc.option(doiArb, { nil: undefined }),
    url: fc.option(urlArb, { nil: undefined }),
    volume: fc.option(token, { nil: undefined }),
    issue: fc.option(token, { nil: undefined }),
    pages: fc.option(pagesArb, { nil: undefined }),
  })
  .map(({ title, authors, when, container, doi, url, volume, issue, pages }) => {
    const record: ReferenceMetadata = { title };
    const expected: ReferenceMetadata = { title };
    if (authors) {
      record.authors = authors;
      expected.authors = authors;
    }
    if (when.year !== undefined) {
      record.year = when.year;
      expected.year = when.year;
    } else if (when.date !== undefined) {
      record.date = when.date;
      expected.date = when.date;
    }
    if (container !== undefined) {
      record.container = container;
      expected.container = container;
    }
    if (doi !== undefined) {
      record.doi = doi;
      expected.doi = doi;
    }
    if (url !== undefined) {
      record.url = url;
      expected.url = url;
    }
    if (volume !== undefined) {
      record.volume = volume;
      expected.volume = volume;
    }
    if (issue !== undefined) {
      record.issue = issue;
      expected.issue = issue;
    }
    if (pages !== undefined) {
      record.pages = pages.input;
      expected.pages = pages.expected;
    }
    return { record, expected };
  });

describe('Feature: evidence-library, Property: RIS round-trip', () => {
  test('print then parse a single RIS record preserves every supported field', () => {
    fc.assert(
      fc.property(recordArb, ({ record, expected }) => {
        const text = printReferences([record], 'ris');
        const { records, skipped } = parseReferences(text, 'ris');
        expect(skipped).toHaveLength(0);
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject(expected);
      }),
      RUNS,
    );
  });

  test('multiple records in one file each round-trip (ER-terminated)', () => {
    fc.assert(
      fc.property(fc.array(recordArb, { minLength: 1, maxLength: 6 }), (gens) => {
        const text = printReferences(
          gens.map((g) => g.record),
          'ris',
        );
        const { records, skipped } = parseReferences(text, 'ris');
        expect(skipped).toHaveLength(0);
        expect(records).toHaveLength(gens.length);
        // printReferences orders entries deterministically (author, year, title),
        // so match each expected record to a distinct parsed record regardless of order.
        const remaining = [...records];
        for (const g of gens) {
          const idx = remaining.findIndex((r) => {
            try {
              expect(r).toMatchObject(g.expected);
              return true;
            } catch {
              return false;
            }
          });
          expect(idx).toBeGreaterThanOrEqual(0);
          remaining.splice(idx, 1);
        }
      }),
      RUNS,
    );
  });

  test('a bare year survives as PY and a dated record as DA, at the input precision', () => {
    fc.assert(
      fc.property(
        cleanText,
        dateOrYear,
        (title, when) => {
          const record: ReferenceMetadata = { title };
          if (when.year !== undefined) record.year = when.year;
          else if (when.date !== undefined) record.date = when.date;
          const text = printReferences([record], 'ris');
          const back = parseReferences(text, 'ris').records[0]!;
          if (when.year !== undefined) {
            expect(back.year).toBe(when.year);
            expect(back.date).toBeUndefined();
          } else {
            expect(back.date).toBe(when.date);
            expect(back.year).toBeUndefined();
          }
        },
      ),
      RUNS,
    );
  });
});
