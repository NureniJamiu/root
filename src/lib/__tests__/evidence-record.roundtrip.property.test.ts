// @vitest-environment node
// Feature: evidence-library, Property: Evidence_Record round-trip
/**
 * Property 16: Evidence_Record serialize→parse round-trip (Requirement 11.14).
 *
 * For any VALID EvidenceRecord `rec`, `parseRecord(serialiseRecord(rec))`
 * deep-equals `rec`. A valid record holds exactly the eleven Dimension_Ids,
 * each once with a Dimension_State, and every Evidence_Item satisfies the item
 * schema — crucially the `superRefine` rule that a null anchor is allowed only
 * in the `publication` Dimension (Requirement 10.3).
 *
 * The generator starts from `pendingRecord(entryId)` so the record always has
 * exactly the eleven Dimensions, each present once, then fills each Dimension
 * with a random state, optional reason (<= DIMENSION_REASON_MAX),
 * `setByResearcher` flag and 0..n Evidence_Items. Each item's `anchor` is a
 * valid Passage_Anchor except in the `publication` Dimension, where it may be
 * null; its `provenance` is an Extracted_Provenance built with
 * `extractedProvenance` (a non-null anchor, researcher or AI extractor). This
 * keeps every generated record inside `parseRecord`'s accepted input space.
 *
 * A light negative check confirms `parseRecord` rejects an incomplete record
 * (a Dimension removed).
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import type { Extractor } from '../../data/model/provenance';
import {
  CONFIDENCES,
  DIMENSION_IDS,
  DIMENSION_REASON_MAX,
  DIMENSION_STATES,
  ITEM_KINDS,
  METADATA_ONLY_DIMENSION,
  REVIEW_STATUSES,
  parseRecord,
  pendingRecord,
  serialiseRecord,
} from '../evidence-record';
import type { Dimension, EvidenceItem, EvidenceRecord } from '../evidence-record';

const RUNS = { numRuns: 200 } as const;

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/** A valid Passage_Anchor: positive version/page, `0 <= start < end`, a quote. */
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

/** A researcher or AI extractor (the AI arm carries a valid `aiOrigin`). */
const extractorArb: fc.Arbitrary<Extractor> = fc.oneof(
  fc.constant<Extractor>({ by: 'researcher' }),
  fc
    .record({
      feature: fc.constantFrom('ai.extract', 'ai.discover', 'ai.observe'),
      model: fc.string({ minLength: 1, maxLength: 60 }),
      // z.string().datetime() needs a `Z`-suffixed ISO instant; toISOString gives that.
      acceptedAt: fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2100-01-01T00:00:00Z') }),
    })
    .map(({ feature, model, acceptedAt }) => ({
      by: 'ai' as const,
      ai: { feature: feature as never, model, acceptedAt: acceptedAt.toISOString() },
    })),
);

/** One valid Evidence_Item for the given dimension. */
function itemArb(entryId: string, dimensionId: EvidenceItem['dimensionId']): fc.Arbitrary<EvidenceItem> {
  // A null anchor is allowed only in the publication dimension; the provenance
  // anchor is always a real anchor (extractedProvenance requires one).
  const anchor = anchorArb(entryId);
  const itemAnchorArb: fc.Arbitrary<PassageAnchor | null> =
    dimensionId === METADATA_ONLY_DIMENSION
      ? fc.oneof(anchor, fc.constant(null))
      : anchor;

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
      const dim: Dimension = {
        dimensionId: seed.dimensionId,
        state,
        setByResearcher,
        items,
      };
      if (reason !== undefined) dim.reason = reason;
      return dim;
    });
}

/** A valid, complete Evidence_Record: the eleven Dimensions, each once. */
const recordArb: fc.Arbitrary<EvidenceRecord> = fc.uuid().chain((entryId) => {
  const seed = pendingRecord(entryId);
  const dims = seed.dimensions.map((d) => dimensionArb(entryId, d));
  return fc.tuple(...dims).map((dimensions) => ({ entryId, dimensions }));
});

/* -------------------------------------------------------------------------- */
/* Properties                                                                 */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: Evidence_Record round-trip', () => {
  test('parseRecord(serialiseRecord(rec)) deep-equals rec for any valid record', () => {
    fc.assert(
      fc.property(recordArb, (rec) => {
        const back = parseRecord(serialiseRecord(rec));
        expect(back).toEqual(rec);
      }),
      RUNS,
    );
  });

  test('the generated records keep exactly the eleven Dimension_Ids, each once', () => {
    fc.assert(
      fc.property(recordArb, (rec) => {
        const ids = rec.dimensions.map((d) => d.dimensionId);
        expect(ids).toEqual([...DIMENSION_IDS]);
      }),
      RUNS,
    );
  });

  test('parseRecord rejects an incomplete record (a Dimension removed)', () => {
    fc.assert(
      fc.property(
        recordArb,
        fc.integer({ min: 0, max: DIMENSION_IDS.length - 1 }),
        (rec, drop) => {
          const broken: EvidenceRecord = {
            entryId: rec.entryId,
            dimensions: rec.dimensions.filter((_, i) => i !== drop),
          };
          expect(() => parseRecord(serialiseRecord(broken))).toThrow();
        },
      ),
      RUNS,
    );
  });
});
