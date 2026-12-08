/**
 * Property test — Property 17: Evidence_Record dimension completeness
 * (task 4.22).
 *
 * // Feature: evidence-library, Property: Evidence_Record dimension completeness
 *
 * Exercises the pure completeness gate in `../evidence-record`:
 *  - `pendingRecord(entryId)` builds a fresh record with exactly the eleven
 *    Dimension_Ids, each `pending`.
 *  - `validateRecord(unknown)` accepts iff the Dimensions are exactly the
 *    eleven fixed Dimension_Ids, each appearing once with a valid
 *    Dimension_State, and otherwise names the offending Dimension.
 *  - `isCompleteRecord(record)` agrees with `validateRecord`.
 *
 * The completeness rule (Requirements 11.1, 11.2): a record is valid/complete
 * iff its Dimensions are EXACTLY the eleven Dimension_Ids, each once, each with
 * a valid Dimension_State. Completeness is about presence, not which state a
 * present Dimension carries, and it is independent of Dimension order.
 *
 * Method: start from `pendingRecord` and apply one mutation per run — drop a
 * Dimension, duplicate one, add an unknown one, shuffle the order, or set every
 * state to a random valid value — then assert the matching expectation. The
 * reason strings are checked against the exact wording emitted by
 * `validateRecord` ("missing", "duplicate", "unknown" plus the id).
 *
 * Validates: Requirements 11.1, 11.2.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import {
  DIMENSION_IDS,
  DIMENSION_STATES,
  isCompleteRecord,
  pendingRecord,
  validateRecord,
} from '../evidence-record';
import type { Dimension, EvidenceRecord } from '../evidence-record';

const RUNS = { numRuns: 200 };

/** A fixed, valid entry id to seed every generated record. */
const ENTRY = '11111111-1111-4111-8111-111111111111';

/** Index into the eleven Dimension_Ids. */
const dimensionIndexArb = fc.integer({ min: 0, max: DIMENSION_IDS.length - 1 });

/** Any of the valid Dimension_States. */
const stateArb = fc.constantFrom(...DIMENSION_STATES);

/** An id that is not one of the eleven fixed Dimension_Ids. */
const unknownIdArb: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 20 })
  .filter((s) => !(DIMENSION_IDS as readonly string[]).includes(s));

/**
 * A Fisher–Yates shuffle driven by a list of random indices, so a permutation
 * of the eleven Dimensions is reproducible from generated data.
 */
function shuffle<T>(items: readonly T[], picks: readonly number[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = picks[i]! % (i + 1);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

describe('Feature: evidence-library, Property: Evidence_Record dimension completeness', () => {
  test('a pendingRecord is complete: validateRecord ok and isCompleteRecord true', () => {
    fc.assert(
      fc.property(fc.constant(ENTRY), (entryId) => {
        const record = pendingRecord(entryId);
        expect(isCompleteRecord(record)).toBe(true);
        expect(validateRecord(record)).toEqual({ ok: true });
      }),
      RUNS,
    );
  });

  test('omitting any one Dimension is rejected, naming the missing id', () => {
    fc.assert(
      fc.property(dimensionIndexArb, (dropIndex) => {
        const base = pendingRecord(ENTRY);
        const dropped = base.dimensions[dropIndex]!.dimensionId;
        const record: EvidenceRecord = {
          entryId: base.entryId,
          dimensions: base.dimensions.filter((_, i) => i !== dropIndex),
        };

        const result = validateRecord(record);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toContain('missing');
          expect(result.reason).toContain(dropped);
        }
        expect(isCompleteRecord(record)).toBe(false);
      }),
      RUNS,
    );
  });

  test('duplicating any Dimension is rejected, mentioning duplicate and the id', () => {
    fc.assert(
      fc.property(dimensionIndexArb, (dupIndex) => {
        const base = pendingRecord(ENTRY);
        const duplicated = base.dimensions[dupIndex]!;
        const record: EvidenceRecord = {
          entryId: base.entryId,
          // Append a copy so the id appears twice; all eleven ids are present.
          dimensions: [...base.dimensions, { ...duplicated }],
        };

        const result = validateRecord(record);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toContain('duplicate');
          expect(result.reason).toContain(duplicated.dimensionId);
        }
        expect(isCompleteRecord(record)).toBe(false);
      }),
      RUNS,
    );
  });

  test('adding an unknown Dimension id is rejected, naming the unrecognised id', () => {
    fc.assert(
      fc.property(unknownIdArb, stateArb, (unknownId, state) => {
        const base = pendingRecord(ENTRY);
        // Build the extra Dimension as a plain object cast: the unknown id is
        // outside the DimensionId union, and validateRecord takes `unknown`.
        const extra = {
          dimensionId: unknownId,
          state,
          setByResearcher: false,
          items: [],
        } as unknown as Dimension;
        const record: EvidenceRecord = {
          entryId: base.entryId,
          dimensions: [...base.dimensions, extra],
        };

        const result = validateRecord(record);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          // An id outside the eleven fixed Dimension_Ids fails the enum at the
          // shape layer, so the reason is the invalid-enum-value message that
          // echoes the unrecognised id (see `dimensionIdSchema` /
          // `evidenceRecordShapeSchema` in `../evidence-record`).
          expect(result.reason).toContain('Invalid enum value');
          expect(result.reason).toContain(unknownId);
        }
        expect(isCompleteRecord(record)).toBe(false);
      }),
      RUNS,
    );
  });

  test('a random permutation of all eleven Dimensions is still complete (order independent)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat(), {
          minLength: DIMENSION_IDS.length,
          maxLength: DIMENSION_IDS.length,
        }),
        (picks) => {
          const base = pendingRecord(ENTRY);
          const record: EvidenceRecord = {
            entryId: base.entryId,
            dimensions: shuffle(base.dimensions, picks),
          };

          expect(isCompleteRecord(record)).toBe(true);
          expect(validateRecord(record)).toEqual({ ok: true });
        },
      ),
      RUNS,
    );
  });

  test('setting each present Dimension to any valid state keeps the record complete', () => {
    fc.assert(
      fc.property(
        fc.array(stateArb, {
          minLength: DIMENSION_IDS.length,
          maxLength: DIMENSION_IDS.length,
        }),
        (states) => {
          const base = pendingRecord(ENTRY);
          const record: EvidenceRecord = {
            entryId: base.entryId,
            dimensions: base.dimensions.map((dim, i) => ({
              ...dim,
              state: states[i]!,
            })),
          };

          // Completeness is about presence of the eleven ids, not which state
          // each present Dimension carries.
          expect(isCompleteRecord(record)).toBe(true);
          expect(validateRecord(record)).toEqual({ ok: true });
        },
      ),
      RUNS,
    );
  });
});
