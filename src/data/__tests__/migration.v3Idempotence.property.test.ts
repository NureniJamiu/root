/**
 * Property test — Property 30: Canvas v3 migration idempotence (task 1.11).
 *
 * // Feature: evidence-library, Property 30: Canvas v3 migration idempotence
 *
 * A canvas already at schema version 3 is at the end of the migration chain
 * (`legacy → v1 → v2 → v3`), so running it through `migrateCanvas` must change
 * nothing. The generated canvases exercise the full M1 surface — Evidence
 * family cards (`source`, `theme`, `interpretation`), `source.libraryEntryId`
 * fields, Extracted_Provenance on cards and connectors, and connector
 * Passage_Anchors — precisely the additive state `migrateV2ToV3` must leave
 * untouched. Equality is structural (deep, key-order-independent), which is
 * what `toEqual` checks.
 *
 * Validates: Requirements 19.5.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { CANVAS_SCHEMA_VERSION, canvasSchema, migrateCanvas } from '../schema';
import { arbV3Canvas } from './arbitraries';

/** Reverse every object's key order, leaving arrays and values in place. */
function reverseKeys<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).reverse())
      : v,
  ) as T;
}

describe('Feature: evidence-library, Property 30: Canvas v3 migration idempotence', () => {
  test('migrateCanvas(c) deep-equals c for every v3 canvas', () => {
    fc.assert(
      fc.property(arbV3Canvas, (c) => {
        expect(c.schemaVersion).toBe(CANVAS_SCHEMA_VERSION);
        // The migration chain must treat a v3 canvas as a fixed point: the
        // result is structurally identical to the input, key order aside.
        expect(migrateCanvas(c)).toEqual(c);
      }),
      { numRuns: 100 },
    );
  });

  test('migration is a fixed point regardless of key order', () => {
    fc.assert(
      fc.property(arbV3Canvas, (c) => {
        // Reordering object keys must not change what the migration produces:
        // idempotence is about structure, not byte layout.
        expect(migrateCanvas(reverseKeys(c))).toEqual(c);
      }),
      { numRuns: 100 },
    );
  });

  test('a migrated v3 canvas still parses as the same canvas', () => {
    fc.assert(
      fc.property(arbV3Canvas, (c) => {
        const migrated = migrateCanvas(c);
        const parsed = canvasSchema.safeParse(migrated);
        expect(parsed.success).toBe(true);
        if (parsed.success) expect(parsed.data).toEqual(c);
      }),
      { numRuns: 100 },
    );
  });
});
