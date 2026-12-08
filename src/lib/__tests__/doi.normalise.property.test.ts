/**
 * Property test — Property 1: Normalised_DOI idempotence and output form
 * (task 4.2).
 *
 * // Feature: evidence-library, Property: Normalised_DOI
 *
 * Exercises the pure normalisation helpers in `../doi`:
 *  - `normaliseDoi` produces a Normalised_DOI (trimmed, prefix-free,
 *    lowercase, DOI-shaped) or null.
 *  - `normaliseTitle` produces a Normalised_Title (lowercase, diacritic- and
 *    punctuation-free, whitespace-collapsed).
 *
 * Properties asserted (Requirement 3.5, with 3.4 for titles):
 *  - Idempotence: a non-null `normaliseDoi(raw)` is a fixed point.
 *  - Output form: the result is either null or DOI-shaped, lowercase and
 *    carries no leading prefix or surrounding whitespace.
 *  - Prefix / whitespace / case invariance: every decorated variant of a bare
 *    DOI normalises to the lowercased bare DOI.
 *  - `normaliseTitle` idempotence and invariance to case, punctuation,
 *    diacritics and whitespace.
 *
 * Validates: Requirements 3.5.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { isDoiShape, normaliseDoi, normaliseTitle } from '../doi';

const RUNS = { numRuns: 200 };

/**
 * A valid bare DOI: `10.` + a 4–9 digit registrant + `/` + a non-empty suffix
 * with no whitespace. Suffix characters are drawn from the printable-ASCII
 * range minus whitespace so the result always satisfies `isDoiShape`.
 */
const bareDoiArb: fc.Arbitrary<string> = fc
  .record({
    registrant: fc.integer({ min: 1000, max: 999999999 }),
    suffix: fc
      .string({ minLength: 1, maxLength: 24 })
      .filter((s) => s.length > 0 && !/\s/.test(s)),
  })
  .map(({ registrant, suffix }) => `10.${registrant}/${suffix}`)
  .filter(isDoiShape);

/** The resolver / `doi:` prefixes `normaliseDoi` strips, case-insensitively. */
const PREFIXES = [
  'https://doi.org/',
  'http://doi.org/',
  'https://dx.doi.org/',
  'http://dx.doi.org/',
  'doi:',
  '',
];

/** Randomly flip the case of a prefix so case-insensitivity is exercised. */
function randomCase(s: string, seed: number): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    out += (seed >> i) & 1 ? ch.toUpperCase() : ch.toLowerCase();
  }
  return out;
}

describe('Feature: evidence-library, Property: Normalised_DOI', () => {
  test('normaliseDoi is idempotent on its own output', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (raw) => {
        const once = normaliseDoi(raw);
        if (once !== null) {
          expect(normaliseDoi(once)).toBe(once);
        }
      }),
      RUNS,
    );
  });

  test('normaliseDoi output is null or a trimmed, lowercase, prefix-free, DOI-shaped string', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (raw) => {
        const out = normaliseDoi(raw);
        if (out === null) return;
        // DOI-shaped.
        expect(isDoiShape(out)).toBe(true);
        // Lowercase.
        expect(out).toBe(out.toLowerCase());
        // No surrounding whitespace.
        expect(out).toBe(out.trim());
        // No leading resolver / doi: prefix remains.
        expect(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i.test(out)).toBe(false);
      }),
      RUNS,
    );
  });

  test('prefix, whitespace and case variants of a bare DOI all normalise to the lowercased bare DOI', () => {
    fc.assert(
      fc.property(
        bareDoiArb,
        fc.integer({ min: 0, max: PREFIXES.length - 1 }),
        fc.nat(),
        fc.nat(),
        fc.stringMatching(/^[ \t\n\r]*$/),
        fc.stringMatching(/^[ \t\n\r]*$/),
        (bare, prefixIdx, prefixSeed, suffixCaseSeed, leading, trailing) => {
          const expected = bare.toLowerCase();

          // Flip case in the suffix portion only (leave `10.<digits>/` intact).
          const slash = bare.indexOf('/');
          const head = bare.slice(0, slash + 1);
          const tail = bare.slice(slash + 1);
          const casedTail = randomCase(tail, suffixCaseSeed);
          const casedBare = head + casedTail;

          const prefix = randomCase(PREFIXES[prefixIdx]!, prefixSeed);
          const variant = `${leading}${prefix}${casedBare}${trailing}`;

          expect(normaliseDoi(variant)).toBe(expected);
        },
      ),
      RUNS,
    );
  });

  test('normaliseTitle is idempotent on its own output', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 120 }), (raw) => {
        const once = normaliseTitle(raw);
        expect(normaliseTitle(once)).toBe(once);
      }),
      RUNS,
    );
  });

  test('normaliseTitle is invariant to case, extra whitespace and extra punctuation', () => {
    const PUNCT = ['-', ':', '.', ',', '!', '?', '/', '(', ')', ';'];
    const WS = [' ', '\t', '\n', '  '];
    fc.assert(
      fc.property(
        // Words built from letters only, so added punctuation/whitespace are
        // the only differences between the two forms.
        fc.array(fc.stringMatching(/^[A-Za-z]{1,8}$/), { minLength: 1, maxLength: 6 }),
        fc.nat(),
        fc.nat(),
        (words, puncSeed, wsSeed) => {
          const base = words.join(' ');
          // Build a decorated variant: random case, random whitespace between
          // words, random trailing punctuation on words.
          const decorated = words
            .map((w, i) => {
              const cased = randomCase(w, puncSeed + i);
              const punct = (puncSeed >> i) & 1 ? PUNCT[(puncSeed + i) % PUNCT.length] : '';
              return cased + punct;
            })
            .join(WS[(wsSeed % WS.length)]!);

          expect(normaliseTitle(decorated)).toBe(normaliseTitle(base));
        },
      ),
      RUNS,
    );
  });
});
