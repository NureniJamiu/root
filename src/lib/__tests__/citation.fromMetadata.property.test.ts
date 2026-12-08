// @vitest-environment node
// Feature: evidence-library, Property: Source_Card citation record
/**
 * Property 13: Source_Card citation record respects limits and kind
 * (Requirements 9.11, 9.12).
 *
 * `citationFromMetadata(meta)` maps a Library_Entry's Publication_Metadata to
 * the `Source` citation record. This file drives it over randomized metadata
 * (title, authors, year/date, container, doi, url, volume, issue, pages, and a
 * kind/type hint) and checks the behaviour documented on the function:
 *
 *   - Field preservation: a supported field present (and non-empty) in meta
 *     appears on the Source; a field absent (or empty) from meta is omitted,
 *     never invented. Volume, issue and pages are never copied onto the record.
 *   - Caps: text fields are cut to SOURCE_TEXT_MAX; at most SOURCE_AUTHORS_MAX
 *     authors survive, in order; a URL over SOURCE_URL_MAX or with a non-http(s)
 *     scheme is dropped.
 *   - Date precision is preserved ("YYYY" / "YYYY-MM" / "YYYY-MM-DD"); a
 *     4-digit string or integer year becomes "YYYY"; a non-year value yields no
 *     `published`.
 *   - kind inference: no container -> 'other'; with a container, an explicit
 *     kind/type hint wins (journal/article -> article, book/chapter -> book,
 *     report/thesis -> report, web -> web), else a volume/issue/pages signal ->
 *     'article', else -> 'book'.
 *   - Purity: the input object is never mutated.
 *   - The derived Source round-trips through `referenceText(source, 'apa')`
 *     without throwing.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { SOURCE_AUTHORS_MAX, SOURCE_TEXT_MAX, SOURCE_URL_MAX } from '../../data';
import type { Source } from '../../data';
import { citationFromMetadata, referenceText, type PublicationMetadataInput } from '../citation';

const RUNS = { numRuns: 300 } as const;

/* -------------------------------------------------------------------------- */
/* Oracle: an independent reimplementation of the documented rules            */
/* -------------------------------------------------------------------------- */

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Trim and cap at SOURCE_TEXT_MAX; drop when empty. */
function expectText(value: unknown): string | undefined {
  const s = asString(value)?.trim();
  return s ? s.slice(0, SOURCE_TEXT_MAX) : undefined;
}

function expectDate(meta: PublicationMetadataInput): string | undefined {
  const date = asString(meta.date)?.trim();
  if (date) {
    const m = date.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
    if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : m[2] ? `${m[1]}-${m[2]}` : m[1]!;
  }
  const year =
    typeof meta.year === 'number' && Number.isInteger(meta.year)
      ? String(meta.year)
      : asString(meta.year)?.trim().match(/^\d{4}$/)?.[0];
  return year && /^\d{4}$/.test(year) ? year : undefined;
}

function expectUrl(value: unknown): string | undefined {
  const url = asString(value)?.trim();
  if (!url || url.length > SOURCE_URL_MAX || !/^https?:\/\//i.test(url)) return undefined;
  return url;
}

function expectAuthors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const authors = value
    .map((a) => asString(a)?.trim())
    .filter((a): a is string => !!a)
    .slice(0, SOURCE_AUTHORS_MAX)
    .map((a) => a.slice(0, SOURCE_TEXT_MAX));
  return authors.length > 0 ? authors : undefined;
}

function expectKind(meta: PublicationMetadataInput, container: string | undefined): Source['kind'] {
  if (!container) return 'other';
  const hint = (asString(meta.kind) ?? asString(meta.type))?.toLowerCase();
  if (hint) {
    if (/journal|article|proceeding|conference|paper/.test(hint)) return 'article';
    if (/book|monograph|chapter/.test(hint)) return 'book';
    if (/report|thesis|dissertation|working.?paper|preprint/.test(hint)) return 'report';
    if (/web|online|page|post|blog/.test(hint)) return 'web';
  }
  const hasArticleSignal = [meta.volume, meta.issue, meta.pages].some((f) => !!asString(f)?.trim());
  return hasArticleSignal ? 'article' : 'book';
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/** A plain non-empty-ish text value: ordinary words plus occasional length and whitespace stress. */
const textValueArb = fc.oneof(
  { weight: 6, arbitrary: fc.string({ minLength: 0, maxLength: 60 }) },
  // Values long enough to exercise the SOURCE_TEXT_MAX cap.
  { weight: 2, arbitrary: fc.string({ minLength: SOURCE_TEXT_MAX + 1, maxLength: SOURCE_TEXT_MAX + 120 }) },
  // Leading/trailing whitespace to exercise trimming (and empty-after-trim).
  { weight: 2, arbitrary: fc.string({ maxLength: 20 }).map((s) => `  ${s}  `) },
);

/** A single author value: mostly strings, with a sprinkling of non-strings to verify filtering. */
const authorValueArb = fc.oneof(
  { weight: 8, arbitrary: fc.string({ maxLength: 40 }) },
  { weight: 1, arbitrary: fc.string({ minLength: SOURCE_TEXT_MAX + 1, maxLength: SOURCE_TEXT_MAX + 30 }) },
  { weight: 1, arbitrary: fc.constantFrom('', '   ') },
);

const authorsArb = fc.oneof(
  // Normal and over-the-cap lists.
  fc.array(authorValueArb, { minLength: 0, maxLength: SOURCE_AUTHORS_MAX + 6 }),
  // Occasionally a non-array (should yield no authors).
  fc.constantFrom(undefined, 'not an array', 42),
);

/** A year value: integer, "YYYY" string, non-year string, or a float. */
const yearArb = fc.oneof(
  fc.integer({ min: 0, max: 3000 }),
  fc.integer({ min: 1000, max: 2999 }).map((y) => String(y)),
  fc.constantFrom('not a year', '20', '20245', '', '1999a'),
  fc.double({ min: 1900, max: 2100, noNaN: true }).filter((n) => !Number.isInteger(n)),
);

/** A date value at varying precision, plus some malformed strings. */
const dateArb = fc.oneof(
  fc.integer({ min: 1000, max: 2999 }).map(String),
  fc.tuple(fc.integer({ min: 1000, max: 2999 }), fc.integer({ min: 1, max: 12 })).map(([y, m]) => `${y}-${String(m).padStart(2, '0')}`),
  fc
    .tuple(fc.integer({ min: 1000, max: 2999 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
    .map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`),
  fc.constantFrom('not a date', '', '  2021-05  '),
);

/** A URL value: valid http(s), too long, non-http scheme, or junk. */
const urlArb = fc.oneof(
  fc.webUrl(),
  fc.constantFrom('https://example.com/p', 'http://example.org/a'),
  fc.constantFrom('ftp://files.example/x', 'mailto:a@b.com', 'www.example.com', 'javascript:alert(1)'),
  fc.string({ maxLength: 10 }).map((s) => `https://e.com/${'a'.repeat(SOURCE_URL_MAX)}${s}`),
  fc.constantFrom('', '   https://example.com/trim   '),
);

/** A kind/type hint, including values that match each inference branch and ones that match none. */
const hintArb = fc.constantFrom(
  'journal-article',
  'article',
  'proceedings',
  'conference-paper',
  'book',
  'book-chapter',
  'monograph',
  'report',
  'thesis',
  'dissertation',
  'working-paper',
  'preprint',
  'web',
  'online',
  'blog-post',
  'dataset',
  'software',
  'misc',
  'UNKNOWN',
);

const signalArb = fc.oneof(fc.string({ maxLength: 8 }), fc.integer({ min: 0, max: 999 }), fc.constantFrom('', '  '));

/** A Publication_Metadata with each key optionally present. */
const metaArb: fc.Arbitrary<PublicationMetadataInput> = fc
  .record(
    {
      title: textValueArb,
      authors: authorsArb,
      year: yearArb,
      date: dateArb,
      container: textValueArb,
      doi: textValueArb,
      url: urlArb,
      volume: signalArb,
      issue: signalArb,
      pages: signalArb,
      kind: hintArb,
      type: hintArb,
    },
    { requiredKeys: [] },
  )
  .map((rec) => {
    const meta: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) if (v !== undefined) meta[k] = v;
    return meta as PublicationMetadataInput;
  });

/* -------------------------------------------------------------------------- */
/* Properties                                                                 */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: Source_Card citation record', () => {
  test('field preservation: present fields carried, absent fields omitted, never invented', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const source = citationFromMetadata(meta);

        const title = expectText(meta.title);
        const authors = expectAuthors(meta.authors);
        const published = expectDate(meta);
        const container = expectText(meta.container);
        const doi = expectText(meta.doi);
        const url = expectUrl(meta.url);

        // A field is present on the Source exactly when the rule yields a value.
        expect('title' in source).toBe(title !== undefined);
        expect(source.title).toBe(title);

        expect('authors' in source).toBe(authors !== undefined);
        expect(source.authors).toEqual(authors);

        expect('published' in source).toBe(published !== undefined);
        expect(source.published).toBe(published);

        expect('container' in source).toBe(container !== undefined);
        expect(source.container).toBe(container);

        expect('doi' in source).toBe(doi !== undefined);
        expect(source.doi).toBe(doi);

        expect('url' in source).toBe(url !== undefined);
        expect(source.url).toBe(url);

        // Volume, issue and pages are never copied onto the record, and no
        // field outside the known set is ever added.
        const allowed = new Set(['kind', 'title', 'authors', 'published', 'container', 'doi', 'url']);
        for (const key of Object.keys(source)) expect(allowed.has(key)).toBe(true);
        expect('volume' in source).toBe(false);
        expect('issue' in source).toBe(false);
        expect('pages' in source).toBe(false);
      }),
      RUNS,
    );
  });

  test('caps: text <= SOURCE_TEXT_MAX, authors <= SOURCE_AUTHORS_MAX in order, URL limits', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const source = citationFromMetadata(meta);

        for (const field of [source.title, source.container, source.doi]) {
          if (field !== undefined) expect(field.length).toBeLessThanOrEqual(SOURCE_TEXT_MAX);
        }

        if (source.authors !== undefined) {
          expect(source.authors.length).toBeLessThanOrEqual(SOURCE_AUTHORS_MAX);
          for (const a of source.authors) expect(a.length).toBeLessThanOrEqual(SOURCE_TEXT_MAX);

          // Order and membership: the kept authors are the first non-empty
          // string values, trimmed and cut, in their original order.
          const expected = expectAuthors(meta.authors);
          expect(source.authors).toEqual(expected);
        }

        if (source.url !== undefined) {
          expect(source.url.length).toBeLessThanOrEqual(SOURCE_URL_MAX);
          expect(/^https?:\/\//i.test(source.url)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  test('date precision is preserved and derived only from a real year/date', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const source = citationFromMetadata(meta);
        const expected = expectDate(meta);
        expect(source.published).toBe(expected);
        if (source.published !== undefined) {
          expect(/^\d{4}(-\d{2}(-\d{2})?)?$/.test(source.published)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  test('a 4-digit string or integer year becomes "YYYY"; a non-year yields no published', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 1000, max: 9999 }),
          fc.integer({ min: 1000, max: 9999 }).map(String),
        ),
        (year) => {
          // No `date` key, so the year drives `published`.
          const source = citationFromMetadata({ year });
          expect(source.published).toBe(String(typeof year === 'number' ? year : Number(year)));
          expect(source.published).toMatch(/^\d{4}$/);
        },
      ),
      RUNS,
    );

    fc.assert(
      fc.property(fc.constantFrom('not a year', '', '20', '20245', '1999a', 'MMXX'), (year) => {
        expect(citationFromMetadata({ year }).published).toBeUndefined();
      }),
      RUNS,
    );
  });

  test('kind inference matches the documented rules', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const container = expectText(meta.container);
        expect(citationFromMetadata(meta).kind).toBe(expectKind(meta, container));
      }),
      RUNS,
    );
  });

  test('no container is always other; a hint only applies with a container', () => {
    fc.assert(
      fc.property(
        fc.record(
          { year: yearArb, doi: textValueArb, url: urlArb, volume: signalArb, kind: hintArb, type: hintArb },
          { requiredKeys: [] },
        ),
        (rec) => {
          // Explicitly no container, no title that could stand in for one.
          const source = citationFromMetadata(rec as PublicationMetadataInput);
          expect(source.kind).toBe('other');
        },
      ),
      RUNS,
    );
  });

  test('a kind/type hint wins over the volume/issue/pages signal', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('book', 'book-chapter', 'monograph'),
        fc.constantFrom('v1', '1', '10-20'),
        (hint, signal) => {
          // An article signal is present, but a book hint must win.
          const source = citationFromMetadata({ container: 'Some Press', pages: signal, type: hint });
          expect(source.kind).toBe('book');
        },
      ),
      RUNS,
    );
  });

  test('purity: the input is never mutated', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const snapshot = structuredClone(meta);
        citationFromMetadata(meta);
        expect(meta).toEqual(snapshot);
      }),
      RUNS,
    );
  });

  test('the derived Source round-trips through referenceText(source, "apa")', () => {
    fc.assert(
      fc.property(metaArb, (meta) => {
        const source = citationFromMetadata(meta);
        expect(() => referenceText(source, 'apa')).not.toThrow();
        expect(typeof referenceText(source, 'apa')).toBe('string');
      }),
      RUNS,
    );
  });
});
