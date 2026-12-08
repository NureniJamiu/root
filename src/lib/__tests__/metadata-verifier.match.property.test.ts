// @vitest-environment node
/**
 * The metadata field-match predicate (Requirement 7.1, Property 7).
 *
 * The Metadata_Verifier compares a Library_Entry's title, authors, publication
 * year and container against a Scholarly_Registry record under these rules
 * (Requirement 7.1):
 *
 *   - title and container match when equal after ignoring letter case,
 *     punctuation and repeated whitespace;
 *   - authors match when both lists hold the same number of authors with the
 *     same family names (ignoring letter case) in the same order;
 *   - publication year matches when the two years are equal.
 *
 * This file drives `textFieldMatches`, `authorsMatch` and `fieldsMatch` over
 * randomized inputs and checks:
 *
 *   - textFieldMatches is reflexive and symmetric, is invariant to case,
 *     surrounding/intra punctuation and repeated whitespace, and separates a
 *     string from one differing by a letter;
 *   - authorsMatch is symmetric and holds exactly when the two lists share the
 *     same length and the same family names (case-insensitive) in the same
 *     order: case and given-name changes keep the match, while reordering or
 *     adding/dropping an author breaks it;
 *   - fieldsMatch returns exactly the four compared fields (title, authors,
 *     year, container), and each field's `matches` agrees with the matching
 *     predicate it stands for (numeric vs numeric-string year equality
 *     included).
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { authorsMatch, COMPARED_FIELDS, fieldsMatch, textFieldMatches } from '../metadata-verifier';
import type { PublicationMetadata } from '../library-store';

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/** A single lowercase ASCII letter. */
const LETTER = 'abcdefghijklmnopqrstuvwxyz'.split('');

/** A word of 2–8 lowercase letters — no punctuation, no whitespace. */
const wordArb = fc
  .array(fc.constantFrom(...LETTER), { minLength: 2, maxLength: 8 })
  .map((cs) => cs.join(''));

/** A base phrase of 1–5 letter-only words joined by single spaces. */
const basePhraseArb = fc
  .array(wordArb, { minLength: 1, maxLength: 5 })
  .map((words) => words.join(' '));

/** Punctuation characters that `normaliseTitle` strips. */
const PUNCTUATION = [':', ';', ',', '.', '!', '?', '-', '—', '/', '(', ')', '"', "'", '…'];

/**
 * Produce a variant of `base` that differs only by letter case, punctuation and
 * repeated whitespace — never by a letter. The normalised form of the result is
 * the normalised form of `base`, so `textFieldMatches(base, variant)` must hold.
 * It may: upper/lower-case each letter, insert punctuation between and around
 * words, and expand the inter-word spaces into longer whitespace runs.
 */
function variantArb(base: string): fc.Arbitrary<string> {
  const words = base.split(' ');
  // A bit of whitespace/punctuation decoration drawn per gap and per end.
  const gap = fc.array(fc.constantFrom(' ', '  ', '\t', ' , ', '; ', ' - ', '. '), {
    minLength: words.length + 1, // one before, one after and one between each word
    maxLength: words.length + 1,
  });
  const caseFlips = words.map((w) =>
    fc.array(fc.boolean(), { minLength: w.length, maxLength: w.length }),
  );
  const leadPunct = fc.array(fc.constantFrom(...PUNCTUATION), { maxLength: 3 });
  const tailPunct = fc.array(fc.constantFrom(...PUNCTUATION), { maxLength: 3 });

  return fc.tuple(gap, fc.tuple(...caseFlips), leadPunct, tailPunct).map(
    ([gaps, flips, lead, tail]) => {
      const cased = words.map((w, wi) =>
        w
          .split('')
          .map((ch, ci) => (flips[wi]![ci] ? ch.toUpperCase() : ch))
          .join(''),
      );
      let out = lead.join('');
      for (let i = 0; i < cased.length; i++) {
        out += gaps[i];
        out += cased[i];
      }
      out += gaps[cased.length];
      out += tail.join('');
      return out;
    },
  );
}

/**
 * Change exactly one letter of `base` to a different letter, leaving a string
 * whose normalised form differs from base's (the changed letter survives
 * normalisation, which only lowercases letters and drops punctuation/space).
 */
function letterChangeArb(base: string): fc.Arbitrary<string> {
  const positions = [...base].flatMap((ch, i) => (/[a-z]/.test(ch) ? [i] : []));
  return fc.record({ pos: fc.constantFrom(...positions), repl: fc.constantFrom(...LETTER) }).map(
    ({ pos, repl }) => {
      const current = base[pos]!;
      // Pick a letter different from the current one.
      const next = repl === current ? LETTER[(LETTER.indexOf(current) + 1) % LETTER.length]! : repl;
      return base.slice(0, pos) + next + base.slice(pos + 1);
    },
  );
}

/** A family name: one lowercase letter-only word of length 3–10. */
const familyArb = fc
  .array(fc.constantFrom(...LETTER), { minLength: 3, maxLength: 10 })
  .map((cs) => cs.join(''));

/** A given name of 1–2 letter-only words (keeps the whole name 2–3 words). */
const givenArb = fc.array(wordArb, { minLength: 1, maxLength: 2 }).map((ws) => ws.join(' '));

interface Author {
  readonly family: string;
  readonly given: string;
}

const authorArb: fc.Arbitrary<Author> = fc.record({ family: familyArb, given: givenArb });

/** Render an author as "Given Family" or "Family, Given". */
function render(a: Author, comma: boolean): string {
  return comma ? `${a.family}, ${a.given}` : `${a.given} ${a.family}`;
}

/** A list of 1–4 authors, each with its own rendering choice. */
const authorListArb = fc.array(
  fc.record({ author: authorArb, comma: fc.boolean() }),
  { minLength: 1, maxLength: 4 },
);

type RenderedList = ReadonlyArray<{ readonly author: Author; readonly comma: boolean }>;

const renderList = (list: RenderedList): string[] => list.map((x) => render(x.author, x.comma));

/** Randomly change the case of a string, letter by letter. */
function recaseArb(s: string): fc.Arbitrary<string> {
  return fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map((flips) =>
    s
      .split('')
      .map((ch, i) => (flips[i] ? ch.toUpperCase() : ch.toLowerCase()))
      .join(''),
  );
}

/* -------------------------------------------------------------------------- */
/* textFieldMatches                                                           */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: metadata field-match predicate', () => {
  test('textFieldMatches is reflexive and symmetric', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        expect(textFieldMatches(a, a)).toBe(true);
        expect(textFieldMatches(a, b)).toBe(textFieldMatches(b, a));
      }),
      { numRuns: 200 },
    );
  });

  test('textFieldMatches ignores case, punctuation and repeated whitespace', () => {
    fc.assert(
      fc.property(
        basePhraseArb.chain((base) =>
          fc.tuple(fc.constant(base), variantArb(base), variantArb(base)),
        ),
        ([base, left, right]) => {
          // Two variants of the same base differ only by case/punctuation/space.
          expect(textFieldMatches(base, left)).toBe(true);
          expect(textFieldMatches(left, right)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  test('textFieldMatches separates a string from one differing by a letter', () => {
    fc.assert(
      fc.property(
        basePhraseArb.chain((base) => fc.tuple(fc.constant(base), letterChangeArb(base))),
        ([base, changed]) => {
          expect(textFieldMatches(base, changed)).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  /* ------------------------------------------------------------------------ */
  /* authorsMatch                                                             */
  /* ------------------------------------------------------------------------ */

  test('authorsMatch is symmetric', () => {
    fc.assert(
      fc.property(authorListArb, authorListArb, (left, right) => {
        const a = renderList(left);
        const b = renderList(right);
        expect(authorsMatch(a, b)).toBe(authorsMatch(b, a));
      }),
      { numRuns: 200 },
    );
  });

  test('authorsMatch survives case changes and given-name changes', () => {
    fc.assert(
      fc.property(
        authorListArb.chain((list) =>
          fc.tuple(
            fc.constant(list),
            // One re-cased family and one fresh given name per author.
            fc.tuple(...list.map((x) => recaseArb(x.author.family))),
            fc.tuple(...list.map(() => givenArb)),
            fc.tuple(...list.map(() => fc.boolean())),
          ),
        ),
        ([list, families, givens, commas]) => {
          const original = renderList(list);
          // Same family names (case changed) in the same order, new given names.
          const variant = list.map((_x, i) =>
            render({ family: families[i]!, given: givens[i]! }, commas[i]!),
          );
          expect(authorsMatch(original, variant)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  test('authorsMatch fails when an author is reordered', () => {
    fc.assert(
      fc.property(authorListArb, (list) => {
        fc.pre(list.length >= 2);
        // The families must not all be identical, or a swap is a no-op.
        const families = list.map((x) => x.author.family.toLowerCase());
        fc.pre(new Set(families).size >= 2);
        const rendered = renderList(list);
        // Swap the first two.
        const swapped = [rendered[1]!, rendered[0]!, ...rendered.slice(2)];
        // Find a swap that actually changes family order (first two differ).
        fc.pre(families[0] !== families[1]);
        expect(authorsMatch(rendered, swapped)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  test('authorsMatch fails when an author is dropped or added', () => {
    fc.assert(
      fc.property(authorListArb, authorArb, fc.boolean(), (list, extra, comma) => {
        const rendered = renderList(list);
        const longer = [...rendered, render(extra, comma)];
        // Different lengths can never match.
        expect(authorsMatch(rendered, longer)).toBe(false);
        expect(authorsMatch(longer, rendered)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  /* ------------------------------------------------------------------------ */
  /* fieldsMatch                                                              */
  /* ------------------------------------------------------------------------ */

  test('fieldsMatch returns exactly the four compared fields', () => {
    fc.assert(
      fc.property(metadataArb(), metadataArb(), (a, b) => {
        const result = fieldsMatch(a, b);
        expect(result.map((f) => f.field)).toEqual([...COMPARED_FIELDS]);
      }),
      { numRuns: 200 },
    );
  });

  test('each matches agrees with the individual predicate', () => {
    fc.assert(
      fc.property(metadataArb(), metadataArb(), (a, b) => {
        const result = fieldsMatch(a, b);
        const by = (field: string) => result.find((f) => f.field === field)!;

        expect(by('title').matches).toBe(
          textFieldMatches(str(a.title), str(b.title)),
        );
        expect(by('container').matches).toBe(
          textFieldMatches(str(a.container), str(b.container)),
        );
        expect(by('authors').matches).toBe(
          authorsMatch(arr(a.authors), arr(b.authors)),
        );
        // Year equality: a number equals the matching numeric-string year.
        expect(by('year').matches).toBe(yearOf(a.year) === yearOf(b.year));
      }),
      { numRuns: 300 },
    );
  });
});

/* -------------------------------------------------------------------------- */
/* fieldsMatch metadata arbitrary and oracle helpers                          */
/* -------------------------------------------------------------------------- */

/**
 * A Publication_Metadata carrying the four compared fields with values that
 * exercise matching and non-matching cases: titles/containers as decorated
 * phrases, authors as rendered lists, years as numbers or "YYYY"/"YYYY-MM"
 * strings. Each field is present with some probability.
 */
function metadataArb(): fc.Arbitrary<PublicationMetadata> {
  const textField = fc.oneof(
    basePhraseArb,
    basePhraseArb.chain((b) => variantArb(b)),
  );
  const yearField = fc.oneof(
    fc.integer({ min: 1900, max: 2100 }),
    fc.integer({ min: 1900, max: 2100 }).map((y) => String(y)),
    fc
      .tuple(fc.integer({ min: 1900, max: 2100 }), fc.integer({ min: 1, max: 12 }))
      .map(([y, m]) => `${y}-${String(m).padStart(2, '0')}`),
  );
  const authorsField = authorListArb.map((list) => renderList(list));

  return fc
    .record(
      {
        title: fc.option(textField, { nil: undefined }),
        container: fc.option(textField, { nil: undefined }),
        year: fc.option(yearField, { nil: undefined }),
        authors: fc.option(authorsField, { nil: undefined }),
      },
      { requiredKeys: [] },
    )
    .map((rec) => {
      const meta: PublicationMetadata = {};
      for (const [k, v] of Object.entries(rec)) if (v !== undefined) meta[k] = v;
      return meta;
    });
}

/** Read a field as a trimmed non-empty string, else undefined (module's rule). */
function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  return t === '' ? undefined : t;
}

/** Read authors as a non-empty string list, else undefined (module's rule). */
function arr(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const authors = value.filter((a): a is string => typeof a === 'string' && a.trim() !== '');
  return authors.length === 0 ? undefined : authors;
}

/** Read a year as a number, accepting a leading "YYYY" string (module's rule). */
function yearOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{4})/);
    if (m) return Number(m[1]);
  }
  return undefined;
}
