// @vitest-environment node
// Feature: evidence-library, Property: metadata-only dimensions
/**
 * Property 18: metadata-only clears the ten extractable dimensions
 * (Requirement 6.3).
 *
 * For any starting Evidence_Record stored on an entry, calling the store's
 * `setMetadataOnlyRecord(userId, entryId)` yields a record in which every one
 * of the ten Dimensions other than `publication` (the METADATA_ONLY_DIMENSION)
 * has state `not-extractable` with zero Evidence_Items and is not
 * Researcher-set, while the `publication` Dimension is left exactly as it was
 * (its state, reason, `setByResearcher` flag and items all preserved). The
 * resulting record is still complete — exactly the eleven Dimension_Ids, each
 * once — and reads back identically through `getRecord`.
 *
 * The starting record is seeded through the store's own `putRecord`, which
 * validates with `validateRecord` (it checks completeness and item shape but
 * does NOT resolve anchors), so a complete randomized record with a few valid
 * Evidence_Items seeds cleanly without going through `addItem`'s anchor gate.
 * Items outside `publication` carry a non-null Passage_Anchor (the item schema
 * requires one there); `publication` items may be null-anchored. Every item's
 * Provenance is an Extracted_Provenance built with `extractedProvenance`.
 */

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import type { Extractor } from '../../data/model/provenance';
import { sqliteBlobStore } from '../blob-store';
import {
  CONFIDENCES,
  DIMENSION_IDS,
  DIMENSION_REASON_MAX,
  DIMENSION_STATES,
  ITEM_KINDS,
  METADATA_ONLY_DIMENSION,
  REVIEW_STATUSES,
  pendingRecord,
} from '../evidence-record';
import type { Dimension, EvidenceItem, EvidenceRecord } from '../evidence-record';
import { createLibraryStore } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';
const RUNS = { numRuns: 120 } as const;

/* -------------------------------------------------------------------------- */
/* Fresh store per run                                                        */
/* -------------------------------------------------------------------------- */

/** A fresh in-memory SQLite-backed Library_Store, isolated per property run. */
function freshStore() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return createLibraryStore(sql, sqliteBlobStore(sql));
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/** A structurally valid Passage_Anchor for the entry (resolution is not checked). */
function anchorArb(entryId: string): fc.Arbitrary<PassageAnchor> {
  return fc
    .record({
      version: fc.integer({ min: 1, max: 20 }),
      page: fc.integer({ min: 1, max: 400 }),
      start: fc.integer({ min: 0, max: 5_000 }),
      span: fc.integer({ min: 1, max: 200 }),
      quote: fc.string({ minLength: 0, maxLength: 120 }),
    })
    .map(({ version, page, start, span, quote }) => ({
      libraryEntryId: entryId,
      version,
      page,
      start,
      end: start + span,
      quote,
    }));
}

/** A researcher or AI extractor for Extracted_Provenance. */
const extractorArb: fc.Arbitrary<Extractor> = fc.oneof(
  fc.constant<Extractor>({ by: 'researcher' }),
  fc
    .record({
      feature: fc.constantFrom('ai.extract', 'ai.discover', 'ai.observe'),
      model: fc.string({ minLength: 1, maxLength: 60 }),
      acceptedAt: fc.date({
        min: new Date('2000-01-01T00:00:00Z'),
        max: new Date('2100-01-01T00:00:00Z'),
      }),
    })
    .map(({ feature, model, acceptedAt }) => ({
      by: 'ai' as const,
      ai: { feature: feature as never, model, acceptedAt: acceptedAt.toISOString() },
    })),
);

/** One valid Evidence_Item for the given dimension. */
function itemArb(
  entryId: string,
  dimensionId: EvidenceItem['dimensionId'],
): fc.Arbitrary<EvidenceItem> {
  const anchor = anchorArb(entryId);
  // A null anchor is allowed only in the publication dimension; the provenance
  // anchor is always a real anchor (extractedProvenance requires one).
  const itemAnchorArb: fc.Arbitrary<PassageAnchor | null> =
    dimensionId === METADATA_ONLY_DIMENSION ? fc.oneof(anchor, fc.constant(null)) : anchor;

  return fc
    .record({
      id: fc.uuid(),
      text: fc.string({ minLength: 1, maxLength: 200 }),
      itemKind: fc.constantFrom(...ITEM_KINDS),
      confidence: fc.constantFrom(...CONFIDENCES),
      reviewStatus: fc.constantFrom(...REVIEW_STATUSES),
      variableRole: fc.option(fc.string({ minLength: 1, maxLength: 40 }), { nil: undefined }),
      derivesFrom: fc.option(fc.array(fc.uuid(), { maxLength: 4 }), { nil: undefined }),
      itemAnchor: itemAnchorArb,
      provenanceAnchor: anchor,
      extractor: extractorArb,
    })
    .map((r): EvidenceItem => {
      const item: EvidenceItem = {
        id: r.id,
        entryId,
        dimensionId,
        text: r.text,
        itemKind: r.itemKind,
        confidence: r.confidence,
        reviewStatus: r.reviewStatus,
        anchor: r.itemAnchor,
        provenance: extractedProvenance(r.provenanceAnchor, r.extractor),
      };
      if (r.variableRole !== undefined) item.variableRole = r.variableRole;
      if (r.derivesFrom !== undefined) item.derivesFrom = r.derivesFrom;
      return item;
    });
}

/** A randomized-but-valid Dimension built on the pending seed. */
function dimensionArb(entryId: string, seed: Dimension): fc.Arbitrary<Dimension> {
  return fc
    .record({
      state: fc.constantFrom(...DIMENSION_STATES),
      reason: fc.option(fc.string({ maxLength: DIMENSION_REASON_MAX }), { nil: undefined }),
      setByResearcher: fc.boolean(),
      items: fc.array(itemArb(entryId, seed.dimensionId), { maxLength: 3 }),
    })
    .map(({ state, reason, setByResearcher, items }) => {
      const dim: Dimension = { dimensionId: seed.dimensionId, state, setByResearcher, items };
      if (reason !== undefined) dim.reason = reason;
      return dim;
    });
}

/**
 * A valid, complete Evidence_Record (the eleven Dimensions, each once) paired
 * with its entryId — the randomized starting record seeded via `putRecord`.
 */
const recordArb: fc.Arbitrary<EvidenceRecord> = fc.uuid().chain((entryId) => {
  const seed = pendingRecord(entryId);
  const dims = seed.dimensions.map((d) => dimensionArb(entryId, d));
  return fc.tuple(...dims).map((dimensions) => ({ entryId, dimensions }));
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Items compared as an order-independent set (stored order is id-driven). */
function itemKey(i: EvidenceItem): string {
  return JSON.stringify(i);
}
function itemSet(items: readonly EvidenceItem[]): Set<string> {
  return new Set(items.map(itemKey));
}

/* -------------------------------------------------------------------------- */
/* Property                                                                   */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: metadata-only dimensions', () => {
  test('setMetadataOnlyRecord clears the ten extractable dimensions and preserves publication', async () => {
    await fc.assert(
      fc.asyncProperty(recordArb, async (starting) => {
          const store = freshStore();
          // The store needs a real entry; use the record's generated entryId so
          // it matches the row it is stored against.
          const entry = await store.create(USER, 'free', { id: starting.entryId, origin: 'researcher' });

          // Seed the randomized starting record through putRecord (validated,
          // anchors not resolved) and confirm it took.
          const seeded = await store.putRecord(USER, entry.id, starting);
          expect(seeded).not.toBeNull();

          // Remember the publication Dimension as stored, to assert it survives.
          const publicationBefore = seeded!.dimensions.find(
            (d) => d.dimensionId === METADATA_ONLY_DIMENSION,
          )!;

          // Apply the metadata-only transition.
          const result = await store.setMetadataOnlyRecord(USER, entry.id);
          expect(result).not.toBeNull();
          const record = result!;

          // Still complete: exactly the eleven Dimension_Ids, each once, in order.
          expect(record.dimensions.map((d) => d.dimensionId)).toEqual([...DIMENSION_IDS]);

          // The ten non-publication Dimensions are not-extractable, item-free
          // and not Researcher-set.
          for (const dim of record.dimensions) {
            if (dim.dimensionId === METADATA_ONLY_DIMENSION) continue;
            expect(dim.state).toBe('not-extractable');
            expect(dim.items).toEqual([]);
            expect(dim.setByResearcher).toBe(false);
            expect(dim.reason).toBeUndefined();
          }

          // The publication Dimension is left exactly as it was.
          const publicationAfter = record.dimensions.find(
            (d) => d.dimensionId === METADATA_ONLY_DIMENSION,
          )!;
          expect(publicationAfter.state).toBe(publicationBefore.state);
          expect(publicationAfter.setByResearcher).toBe(publicationBefore.setByResearcher);
          expect(publicationAfter.reason).toEqual(publicationBefore.reason);
          expect(itemSet(publicationAfter.items)).toEqual(itemSet(publicationBefore.items));

          // Reads back identically through getRecord.
          const reread = await store.getRecord(USER, entry.id);
          expect(reread).toEqual(record);
      }),
      RUNS,
    );
  });
});
