/**
 * Property test — Property 8: BibTeX print→parse round-trip (task 4.12).
 *
 * // Feature: evidence-library, Property: BibTeX round-trip
 *
 * Exercises the Reference_Printer and Reference_Parser in `../reference-io`:
 * for any Publication_Metadata record carrying the round-trippable fields,
 *
 *     parseReferences(printReferences([rec], 'bibtex'), 'bibtex').records[0]
 *
 * equals `rec` on those fields (title, authors in order, year or date,
 * container, doi, url, volume, issue, pages). Equivalence is checked with
 * `toMatchObject`, matching the design's definition of "equal … after
 * trimming" (Property 8).
 *
 * The generator stays inside the slice of metadata the two sides agree on,
 * because the printer and parser are not total inverses everywhere:
 *
 *  - Values are NFC-normalised. `decodeLatex` NFC-normalises its output, so a
 *    decomposed input (e.g. "e" + U+0301) would come back as the composed form
 *    "é" — canonically equal but not string-equal. Generating NFC avoids a
 *    spurious mismatch while still covering diacritics and accents, which pass
 *    through the round-trip unchanged (the printer emits raw Unicode inside
 *    braces and `decodeLatex` leaves Unicode letters as they are).
 *  - The parser trims each value, so generated values carry no leading or
 *    trailing whitespace, and no newlines (BibTeX body parsing treats a line
 *    break as a value delimiter).
 *  - Author names avoid a standalone " and " token: the printer wraps each
 *    name in braces, but the parser splits the author field on /\s+and\s+/i
 *    across the whole value, so an embedded " and " would be split into two
 *    authors. Names may still carry commas and the letters "and" inside a word.
 *  - Free-text values exclude raw braces (the entry brace-walk counts escaped
 *    braces too, so an unbalanced count breaks the entry); a dedicated case
 *    covers balanced braces, which do survive.
 *
 * Covered per the task: authors with commas and unicode/diacritics in order;
 * values with the BibTeX special characters & % $ # _ ^ ~ { } and backslash;
 * a bare year via `year` and a partial/full date via `date`; several records
 * in one file each round-tripping with distinct generated keys; and a pages
 * range written with an en-dash or a hyphen.
 *
 * Validates: Requirements 8.5.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { parseReferences, printReferences, type ReferenceMetadata } from '../reference-io';

const RUNS = { numRuns: 200 };

/* -------------------------------------------------------------------------- */
/* String arbitraries                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A free-text value: a non-empty, NFC-normalised string with no leading or
 * trailing whitespace, no newlines and no raw braces. Drawn from a mix of
 * plain Unicode (including diacritics) and the BibTeX special characters that
 * survive escape→parse (& % $ # _ ^ ~ and backslash). Braces are covered by a
 * dedicated case rather than the generator.
 */
const freeTextArb: fc.Arbitrary<string> = fc
  .array(
    fc.oneof(
      { weight: 6, arbitrary: fc.unicode() },
      // Letters with diacritics / accents that must survive the round-trip.
      { weight: 2, arbitrary: fc.constantFrom(...'àáâäãåçèéêëìíîïñòóôöõùúûüýÿšžøœæßÅÄÖÜÉ'.split('')) },
      // BibTeX special characters (no braces here).
      { weight: 2, arbitrary: fc.constantFrom(...'&%$#_^~\\'.split('')) },
      { weight: 1, arbitrary: fc.constantFrom(' ', '-', '.', ',', ':', "'") },
    ),
    { minLength: 1, maxLength: 24 },
  )
  .map((cs) => cs.join('').normalize('NFC'))
  // Drop newlines and other control characters; keep it to printable content.
  .map((s) =>
    Array.from(s)
      .filter((ch) => {
        const code = ch.charCodeAt(0);
        return code >= 0x20 && code !== 0x7f && ch !== '{' && ch !== '}';
      })
      .join(''),
  )
  .map((s) => s.trim())
  .filter((s) => s.length > 0);

/** A non-empty title (same shape as any free-text value). */
const titleArb = freeTextArb;

/**
 * An author name in order-significant form. May be "Family, Given" (comma),
 * a single token, or an organisation-like multiword name — all with diacritics
 * allowed — but never containing a standalone " and " token (see the file
 * comment). Non-empty after NFC-trim.
 */
const authorArb: fc.Arbitrary<string> = freeTextArb
  // Forbid a word-boundary "and" surrounded by whitespace, case-insensitively.
  .filter((s) => !/(^|\s)and(\s|$)/i.test(s));

/** 1–5 authors, order preserved by the round-trip. */
const authorsArb = fc.array(authorArb, { minLength: 1, maxLength: 5 });

/* -------------------------------------------------------------------------- */
/* Date / year arbitraries                                                    */
/* -------------------------------------------------------------------------- */

/** A bare year that round-trips through the BibTeX `year` field. */
const yearArb = fc.integer({ min: 1, max: 9999 });

/** A YYYY, YYYY-MM or YYYY-MM-DD date that round-trips through `date`. */
const dateArb: fc.Arbitrary<string> = fc
  .record({
    year: fc.integer({ min: 1000, max: 9999 }),
    month: fc.option(fc.integer({ min: 1, max: 12 }), { nil: undefined }),
    day: fc.option(fc.integer({ min: 1, max: 28 }), { nil: undefined }),
  })
  .map(({ year, month, day }) => {
    const y = String(year);
    if (month === undefined) return y;
    const mm = `${y}-${String(month).padStart(2, '0')}`;
    if (day === undefined) return mm;
    return `${mm}-${String(day).padStart(2, '0')}`;
  });

/**
 * A pages value: a single page, or a range joined with an en-dash or a hyphen.
 * The parser rewrites a literal `--` to an en-dash, so page tokens never use
 * a double hyphen (which would change the round-tripped value).
 */
const pageTokenArb = fc.integer({ min: 1, max: 9999 }).map(String);
const pagesArb: fc.Arbitrary<string> = fc.oneof(
  pageTokenArb,
  fc
    .tuple(pageTokenArb, pageTokenArb, fc.constantFrom('–', '-'))
    .map(([a, b, sep]) => `${a}${sep}${b}`),
);

/* -------------------------------------------------------------------------- */
/* Record arbitrary                                                           */
/* -------------------------------------------------------------------------- */

/**
 * A Publication_Metadata record over the round-trippable fields. `title` and
 * `authors` are always present; the remaining fields appear with some
 * probability. Exactly one of `year` and `date` is chosen so the two code
 * paths (bare year vs partial/full date) are each exercised without ambiguity.
 */
const recordArb: fc.Arbitrary<ReferenceMetadata> = fc
  .record({
    title: titleArb,
    authors: authorsArb,
    when: fc.oneof(
      yearArb.map((year) => ({ year }) as const),
      dateArb.map((date) => ({ date }) as const),
    ),
    container: fc.option(freeTextArb, { nil: undefined }),
    doi: fc.option(freeTextArb, { nil: undefined }),
    url: fc.option(
      // A URL survives verbatim (the printer never escapes it); keep it a plain
      // http(s) token with no whitespace or braces.
      fc
        .webUrl({ validSchemes: ['http', 'https'] })
        .filter((u) => !/[{}\s]/.test(u) && u.length <= 2000),
      { nil: undefined },
    ),
    volume: fc.option(freeTextArb, { nil: undefined }),
    issue: fc.option(freeTextArb, { nil: undefined }),
    pages: fc.option(pagesArb, { nil: undefined }),
  })
  .map(({ when, container, doi, url, volume, issue, pages, ...rest }) => {
    const record: ReferenceMetadata = { ...rest, ...when };
    if (container !== undefined) record.container = container;
    if (doi !== undefined) record.doi = doi;
    if (url !== undefined) record.url = url;
    if (volume !== undefined) record.volume = volume;
    if (issue !== undefined) record.issue = issue;
    if (pages !== undefined) record.pages = pages;
    return record;
  });

/** The subset of fields the round-trip must preserve. */
const SUPPORTED = ['title', 'authors', 'year', 'date', 'container', 'doi', 'url', 'volume', 'issue', 'pages'] as const;

/** The expected value for `toMatchObject`: only the supported fields present on the record. */
function expectedSubset(record: ReferenceMetadata): ReferenceMetadata {
  const out: ReferenceMetadata = {};
  for (const key of SUPPORTED) if (record[key] !== undefined) out[key] = record[key];
  return out;
}

/* -------------------------------------------------------------------------- */
/* Properties                                                                 */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: BibTeX round-trip', () => {
  test('a single record round-trips on all supported fields', () => {
    fc.assert(
      fc.property(recordArb, (record) => {
        const { records } = parseReferences(printReferences([record], 'bibtex'), 'bibtex');
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject(expectedSubset(record));
      }),
      RUNS,
    );
  });

  test('authors with commas, diacritics and the letters "and" round-trip in order', () => {
    const commaAuthorArb = fc
      .tuple(freeTextArb, freeTextArb)
      .map(([family, given]) => `${family}, ${given}`)
      .filter((s) => !/(^|\s)and(\s|$)/i.test(s));
    fc.assert(
      fc.property(
        fc.array(fc.oneof(commaAuthorArb, authorArb), { minLength: 2, maxLength: 6 }),
        (authors) => {
          const record: ReferenceMetadata = { title: 'A Study', authors };
          const [back] = parseReferences(printReferences([record], 'bibtex'), 'bibtex').records;
          expect(back).toMatchObject({ title: 'A Study', authors });
        },
      ),
      RUNS,
    );
  });

  test('values with BibTeX special characters survive escape→parse', () => {
    // A value built from the escaped special characters plus plain letters.
    const specialArb = fc
      .array(fc.constantFrom(...'&%$#_^~\\abcABC 123'.split('')), { minLength: 1, maxLength: 20 })
      .map((cs) => cs.join('').trim())
      .filter((s) => s.length > 0);
    fc.assert(
      fc.property(specialArb, specialArb, specialArb, (title, container, pagesHead) => {
        const record: ReferenceMetadata = { title, container, pages: `${pagesHead}` };
        const [back] = parseReferences(printReferences([record], 'bibtex'), 'bibtex').records;
        expect(back).toMatchObject({ title, container, pages: pagesHead });
      }),
      RUNS,
    );
  });

  test('balanced braces in a value survive the round-trip', () => {
    // Build a string with equal, properly nestable brace counts so the entry
    // stays brace-balanced. Letters are interspersed around balanced pairs.
    const bracedArb = fc
      .array(
        fc.oneof(
          fc.constantFrom('a', 'b', 'c', ' ', '1'),
          fc.constant('{x}'),
          fc.constant('{}'),
        ),
        { minLength: 1, maxLength: 12 },
      )
      .map((parts) => parts.join('').trim())
      .filter((s) => s.length > 0);
    fc.assert(
      fc.property(bracedArb, (title) => {
        const [back] = parseReferences(printReferences([{ title }], 'bibtex'), 'bibtex').records;
        expect(back).toMatchObject({ title });
      }),
      RUNS,
    );
  });

  test('a bare year round-trips via year; a partial or full date via date', () => {
    fc.assert(
      fc.property(fc.oneof(yearArb.map((year) => ({ year })), dateArb.map((date) => ({ date }))), (when) => {
        const record: ReferenceMetadata = { title: 'Dated Work', authors: ['Solo'], ...when };
        const [back] = parseReferences(printReferences([record], 'bibtex'), 'bibtex').records;
        expect(back).toMatchObject(when);
        // The other time field is not introduced.
        if ('year' in when) expect(back).not.toHaveProperty('date');
        else expect(back).not.toHaveProperty('year');
      }),
      RUNS,
    );
  });

  test('pages ranges with an en-dash or a hyphen round-trip', () => {
    fc.assert(
      fc.property(pagesArb, (pages) => {
        const [back] = parseReferences(printReferences([{ title: 'Paged', pages }], 'bibtex'), 'bibtex').records;
        expect(back).toMatchObject({ pages });
      }),
      RUNS,
    );
  });

  test('multiple records in one file each round-trip with distinct keys', () => {
    fc.assert(
      fc.property(fc.array(recordArb, { minLength: 1, maxLength: 6 }), (records) => {
        const printed = printReferences(records, 'bibtex');

        // Every BibTeX citation key is distinct across the file (Requirement 8.4).
        const keys = [...printed.matchAll(/@misc\{([^,\n]+)/g)].map((m) => m[1]);
        expect(keys).toHaveLength(records.length);
        expect(new Set(keys).size).toBe(keys.length);

        const parsed = parseReferences(printed, 'bibtex').records;
        expect(parsed).toHaveLength(records.length);
        // printReferences orders entries deterministically (author, year, title),
        // so match each expected subset to a distinct parsed record regardless of order.
        const remaining = [...parsed];
        for (const record of records) {
          const expected = expectedSubset(record);
          const idx = remaining.findIndex((p) => {
            try {
              expect(p).toMatchObject(expected);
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

  test('printing does not mutate the input records', () => {
    fc.assert(
      fc.property(fc.array(recordArb, { minLength: 1, maxLength: 4 }), (records) => {
        const before = JSON.parse(JSON.stringify(records));
        printReferences(records, 'bibtex');
        expect(records).toEqual(before);
      }),
      RUNS,
    );
  });
});
