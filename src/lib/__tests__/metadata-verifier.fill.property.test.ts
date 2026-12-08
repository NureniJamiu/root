// @vitest-environment node
/**
 * Registry fill fills only gaps and never overwrites researcher-set fields
 * (Requirement 7.8, Property 6). `fillFromRegistry(meta, record)` returns a new
 * Publication_Metadata in which:
 *
 *   - a field that is already non-empty in `meta` keeps meta's value exactly;
 *   - a field named in `meta.researcherSet` is left untouched, even if empty;
 *   - a field empty in `meta` and non-empty in `record` is filled with the
 *     record's value, and its name appears in the result's `fromRegistry`;
 *   - neither input is mutated, and every non-filled field equals meta's own.
 *
 * The property drives randomized metadata and registry records over the ten
 * Publication_Metadata fields (title, authors, year, date, container, doi, url,
 * volume, issue, pages) plus an optional `researcherSet` list and a prior
 * `fromRegistry` list, and checks the four guarantees above after each fill.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { fillFromRegistry } from '../metadata-verifier';
import type { PublicationMetadata } from '../library-store';

/* -------------------------------------------------------------------------- */
/* The ten fillable Publication_Metadata fields                               */
/* -------------------------------------------------------------------------- */

const FIELDS = [
  'title',
  'authors',
  'year',
  'date',
  'container',
  'doi',
  'url',
  'volume',
  'issue',
  'pages',
] as const;

type Field = (typeof FIELDS)[number];

/**
 * Whether a Publication_Metadata field holds a value, matching the module's own
 * "empty" rule: undefined/null, blank or whitespace-only strings, and arrays
 * with no non-blank string are empty.
 */
function fieldIsEmpty(meta: PublicationMetadata, field: string): boolean {
  const value = meta[field];
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) {
    return value.filter((a) => typeof a === 'string' && a.trim() !== '').length === 0;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/**
 * A value for one field. `authors` is a list of author strings; `year` is a
 * number; everything else is a string. Values are drawn so that some land
 * "empty" (blank string, whitespace, empty array) and some land non-empty, so
 * the gap/no-gap branches are both exercised.
 */
function valueFor(field: Field): fc.Arbitrary<unknown> {
  const blankString = fc.constantFrom('', '   ', '\t');
  if (field === 'authors') {
    return fc.oneof(
      fc.constant([]),
      fc.constant(['']),
      fc.array(fc.string({ minLength: 1, maxLength: 12 }), { minLength: 1, maxLength: 4 }),
    );
  }
  if (field === 'year') {
    return fc.oneof(fc.integer({ min: 1900, max: 2100 }), fc.constantFrom('', '2004-08'));
  }
  return fc.oneof(blankString, fc.string({ minLength: 1, maxLength: 20 }));
}

/** A metadata object: each field present with probability, carrying any value. */
function metadataArb(): fc.Arbitrary<PublicationMetadata> {
  const entries = FIELDS.map((field) =>
    fc.option(valueFor(field), { nil: undefined }).map((v) => [field, v] as const),
  );
  return fc.tuple(...entries).map((pairs) => {
    const meta: PublicationMetadata = {};
    for (const [field, value] of pairs) {
      if (value !== undefined) meta[field] = value;
    }
    return meta;
  });
}

/** A metadata plus an optional researcherSet and an optional prior fromRegistry. */
function metaWithListsArb(): fc.Arbitrary<PublicationMetadata> {
  return fc
    .tuple(
      metadataArb(),
      fc.subarray([...FIELDS]),
      fc.option(fc.subarray([...FIELDS]), { nil: undefined }),
    )
    .map(([meta, researcherSet, fromRegistry]) => {
      const out: PublicationMetadata = { ...meta };
      if (researcherSet.length > 0) out.researcherSet = researcherSet;
      if (fromRegistry !== undefined) out.fromRegistry = fromRegistry;
      return out;
    });
}

/* -------------------------------------------------------------------------- */
/* Property                                                                   */
/* -------------------------------------------------------------------------- */

describe('Registry fill never overwrites set values', () => {
  // Feature: evidence-library, Property: registry fill
  test('fills only gaps, protects researcher-set fields, and is pure', () => {
    fc.assert(
      fc.property(metaWithListsArb(), metadataArb(), (meta, record) => {
        // Deep snapshots to prove neither input is mutated.
        const metaBefore = structuredClone(meta);
        const recordBefore = structuredClone(record);

        const result = fillFromRegistry(meta, record);

        const protectedFields = new Set(
          Array.isArray(meta.researcherSet)
            ? meta.researcherSet.filter((f): f is string => typeof f === 'string')
            : [],
        );
        const resultFromRegistry = new Set(
          Array.isArray(result.fromRegistry)
            ? result.fromRegistry.filter((f): f is string => typeof f === 'string')
            : [],
        );
        // Any field already recorded as registry-sourced before this call; the
        // implementation preserves these in the result's fromRegistry, so they
        // may remain even for fields this call did not fill.
        const priorFromRegistry = new Set(
          Array.isArray(meta.fromRegistry)
            ? meta.fromRegistry.filter((f): f is string => typeof f === 'string')
            : [],
        );

        for (const field of FIELDS) {
          const metaEmpty = fieldIsEmpty(meta, field);
          const recordEmpty = fieldIsEmpty(record, field);
          const isProtected = protectedFields.has(field);
          const wasFilled = metaEmpty && !recordEmpty && !isProtected;

          if (wasFilled) {
            // A real gap filled from the registry: value equals the record's,
            // and the field is marked in fromRegistry.
            expect(result[field]).toEqual(record[field]);
            expect(resultFromRegistry.has(field)).toBe(true);
          } else {
            // Every non-filled field keeps meta's original value exactly.
            expect(result[field]).toEqual(meta[field]);

            // A present field is never overwritten.
            if (!metaEmpty) expect(result[field]).toEqual(meta[field]);

            // A researcher-set field is never touched, even when empty.
            if (isProtected) {
              expect(result[field]).toEqual(meta[field]);
            }

            // A field not filled this call is only ever present in
            // fromRegistry if it was already there before the call; this call
            // never adds a non-filled field.
            if (resultFromRegistry.has(field)) {
              expect(priorFromRegistry.has(field)).toBe(true);
            }
          }
        }

        // Purity: neither input mutated.
        expect(meta).toEqual(metaBefore);
        expect(record).toEqual(recordBefore);
      }),
      { numRuns: 200 },
    );
  });
});
