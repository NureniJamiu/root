// @vitest-environment node
/**
 * A Researcher may set a Dimension's Dimension_State only when that state is
 * consistent with the Dimension's Evidence_Items (Requirement 12.12). The pure
 * guard `canSetDimensionState` (src/lib/evidence-record.ts) is the oracle:
 *   - `found` needs at least one non-`rejected` item;
 *   - `absent` / `not-extractable` / `not-applicable` are forbidden when any
 *     item is `accepted` or `verified`;
 *   - `pending` is never a Researcher-set state.
 *
 * The property seeds an entry's target Dimension with a randomised set of
 * items (each with an arbitrary Review_Status) through `putRecord` — which
 * validates completeness but does not resolve anchors, so arbitrary statuses
 * are easy to arrange — then calls `setDimensionState` with a random target
 * state and asserts the store agrees with the oracle:
 *   - oracle true  -> resolves; `getRecord` shows the new state, setByResearcher
 *     true, and the reason recorded when one was given;
 *   - oracle false -> throws a LibraryError; `getRecord` still shows the state
 *     the Dimension held before the call.
 */

import crypto from 'node:crypto';

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import type { Provenance } from '../../data/model/provenance';
import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore, LibraryError } from '../library-store';
import {
  canSetDimensionState,
  DIMENSION_IDS,
  DIMENSION_STATES,
  REVIEW_STATUSES,
  pendingRecord,
} from '../evidence-record';
import type {
  DimensionState,
  EvidenceItem,
  EvidenceRecord,
  ReviewStatus,
} from '../evidence-record';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** The anchored Dimension used as the target (its items require an anchor). */
const TARGET = 'findings' as const;

/** A fresh in-memory store, isolated per property run. */
function freshStore() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return createLibraryStore(sql, sqliteBlobStore(sql));
}

/**
 * A structurally valid Passage_Anchor. `putRecord` validates shape but does not
 * resolve anchors against a Paper_Text, so any well-formed anchor suffices.
 */
function anchor(entryId: string): PassageAnchor {
  return { libraryEntryId: entryId, version: 1, page: 1, start: 0, end: 4, quote: 'text' };
}

/** A valid Extracted_Provenance with an AI extractor. */
function provenance(a: PassageAnchor): Provenance {
  return {
    origin: 'extracted',
    anchor: a,
    extractor: { by: 'ai', ai: { feature: 'ai.extract', model: 'test-model', acceptedAt: '2024-01-01T00:00:00.000Z' } },
    edited: false,
  };
}

/** An Evidence_Item in the target Dimension carrying the given Review_Status. */
function item(entryId: string, reviewStatus: ReviewStatus): EvidenceItem {
  const a = anchor(entryId);
  return {
    id: crypto.randomUUID(),
    entryId,
    dimensionId: TARGET,
    text: 'a finding',
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus,
    anchor: a,
    provenance: provenance(a),
  };
}

/**
 * A complete Evidence_Record (all eleven Dimensions, each once) whose target
 * Dimension holds `items` with a prior state and the other ten are `pending`
 * and empty. The prior state is chosen so it is itself consistent with the
 * items, so the record is a plausible stored starting point.
 */
function recordWith(entryId: string, items: EvidenceItem[], priorState: DimensionState): EvidenceRecord {
  const base = pendingRecord(entryId);
  return {
    entryId,
    dimensions: base.dimensions.map((dim) =>
      dim.dimensionId === TARGET ? { ...dim, state: priorState, setByResearcher: false, items } : dim,
    ),
  };
}

const reviewStatus = fc.constantFrom<ReviewStatus>(...REVIEW_STATUSES);
const targetState = fc.constantFrom<DimensionState>(...DIMENSION_STATES);

describe('Dimension_State change respects its items', () => {
  // Feature: evidence-library, Property: Dimension_State changes
  // Property 20: Dimension_State change respects its items
  // Validates: Requirements 12.12
  test('setDimensionState succeeds iff canSetDimensionState, else throws and keeps the prior state', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(reviewStatus, { minLength: 0, maxLength: 6 }),
        targetState,
        fc.option(fc.string({ maxLength: 40 }), { nil: undefined }),
        async (statuses, state, reason) => {
          const store = freshStore();
          const entry = await store.create(USER, 'pro', { origin: 'researcher' });

          const items = statuses.map((s) => item(entry.id, s));

          // A prior state that is consistent with the items so the seed is a
          // plausible stored record: `found` when there is non-rejected
          // evidence, otherwise `absent`.
          const priorState: DimensionState = items.some((i) => i.reviewStatus !== 'rejected')
            ? 'found'
            : 'absent';
          await store.putRecord(USER, entry.id, recordWith(entry.id, items, priorState));

          const oracle = canSetDimensionState(state, items);

          if (oracle) {
            const record = await store.setDimensionState(USER, entry.id, TARGET, state, reason);
            const dim = record!.dimensions.find((d) => d.dimensionId === TARGET)!;
            expect(dim.state).toBe(state);
            expect(dim.setByResearcher).toBe(true);
            if (reason !== undefined) expect(dim.reason).toBe(reason);
            else expect(dim.reason).toBeUndefined();
          } else {
            let thrown: unknown;
            try {
              await store.setDimensionState(USER, entry.id, TARGET, state, reason);
            } catch (err) {
              thrown = err;
            }
            expect(thrown).toBeInstanceOf(LibraryError);

            // The stored state is unchanged: still the prior state, not set by
            // the Researcher.
            const after = await store.getRecord(USER, entry.id);
            const dim = after!.dimensions.find((d) => d.dimensionId === TARGET)!;
            expect(dim.state).toBe(priorState);
            expect(dim.setByResearcher).toBe(false);
          }

          // The guard the store uses matches the specific rules.
          const hasNonRejected = items.some((i) => i.reviewStatus !== 'rejected');
          const hasAcceptedOrVerified = items.some(
            (i) => i.reviewStatus === 'accepted' || i.reviewStatus === 'verified',
          );
          if (state === 'pending') expect(oracle).toBe(false);
          if (state === 'found') expect(oracle).toBe(hasNonRejected);
          if (state === 'absent' || state === 'not-extractable' || state === 'not-applicable') {
            expect(oracle).toBe(!hasAcceptedOrVerified);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

// Reference the full Dimension_Id list so the target is a known id; keeps the
// test honest if DIMENSION_IDS ever changes.
void DIMENSION_IDS;
