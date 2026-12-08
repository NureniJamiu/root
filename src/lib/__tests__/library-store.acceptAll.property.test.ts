// @vitest-environment node
/**
 * Property test — Property 19: Accept-all then single undo is a round-trip
 * (task 4.25).
 *
 * // Feature: evidence-library, Property: accept-all and single undo
 *
 * `acceptAll` moves every `candidate` Evidence_Item of a Dimension (or, with no
 * `dimensionId`, of the whole entry) to `accepted`, recording an acceptance
 * time on each, and returns a token. `undoAcceptAll(token)` returns exactly
 * those items to `candidate` and removes the acceptance time it recorded, so
 * accept-all followed by one undo is an exact round-trip (Requirement 12.8).
 *
 * For a randomized entry whose Evidence_Items sit in mixed Review_Statuses
 * (candidate / accepted / verified / rejected) across several anchored
 * Dimensions, this test asserts:
 *
 *  - after `acceptAll`, every item that was `candidate` (within the targeted
 *    Dimension, or the whole entry when no `dimensionId`) is now `accepted` and
 *    carries the recorded acceptance time; items already accepted / verified /
 *    rejected are unchanged; `token.acceptedItemIds` names exactly the items
 *    moved;
 *  - `undoAcceptAll(token)` makes `getRecord` deep-equal the record before
 *    `acceptAll`;
 *  - `acceptAll` scoped to a Dimension leaves items in other Dimensions
 *    untouched;
 *  - `acceptAll` on a Dimension with no candidate items yields an empty
 *    `acceptedItemIds` and its undo is a no-op.
 *
 * Each run builds a fresh in-memory store, seeds a Paper_Text version so
 * anchors resolve, adds items via `addItem`, then drives some to accepted /
 * verified / rejected via `acceptItem` / `markVerified` / `rejectItem`.
 *
 * Validates: Requirements 12.8.
 */

import crypto from 'node:crypto';

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { extractedProvenance } from '../../data/model/provenance';
import type { PassageAnchor } from '../../data/anchor';
import { sqliteBlobStore } from '../blob-store';
import { ANCHORED_DIMENSION_IDS } from '../evidence-record';
import type { DimensionId, EvidenceItem, EvidenceRecord } from '../evidence-record';
import { createLibraryStore } from '../library-store';
import type { LibraryStore, PaperTextBlock } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** A fresh store backed by its own `:memory:` database. */
function freshStore(): LibraryStore {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return createLibraryStore(sql, sqliteBlobStore(sql));
}

/** The seeded starting Review_Status for one item. */
type Target = 'candidate' | 'accepted' | 'verified' | 'rejected';

/** One planned item: which Dimension it lives in and where it should end up. */
interface PlannedItem {
  dimensionId: DimensionId;
  target: Target;
}

/**
 * A plan: a non-empty set of items spread over a few anchored Dimensions, each
 * with a target Review_Status. Using a handful of Dimensions guarantees some
 * runs have a Dimension with only non-candidate (or no candidate) items, which
 * exercises the scoped and the empty-token cases.
 */
const planArb: fc.Arbitrary<PlannedItem[]> = fc.array(
  fc.record({
    dimensionId: fc.constantFrom(...ANCHORED_DIMENSION_IDS.slice(0, 4)),
    target: fc.constantFrom<Target>('candidate', 'accepted', 'verified', 'rejected'),
  }),
  { minLength: 1, maxLength: 10 },
);

/**
 * Build a Paper_Text version with one paragraph block per item, each block a
 * distinct word in the full text so an item in block `i` can anchor into that
 * block (its page, offsets and quote all line up). Returns the full text, the
 * blocks and, for each block index, a resolvable anchor against version 1.
 */
function buildPaperText(entryId: string, count: number): {
  fullText: string;
  blocks: PaperTextBlock[];
  anchors: PassageAnchor[];
} {
  const words = Array.from({ length: count }, (_, i) => `word${i}`);
  const blocks: PaperTextBlock[] = [];
  const anchors: PassageAnchor[] = [];
  let offset = 0;
  let fullText = '';
  words.forEach((word, i) => {
    const start = offset;
    const end = start + word.length;
    const page = i + 1;
    blocks.push({ kind: 'paragraph', page, start, end, extractable: true });
    anchors.push({ libraryEntryId: entryId, version: 1, page, start, end, quote: word });
    fullText += word;
    offset = end;
    // Separate blocks with a single newline (not part of any anchored span).
    if (i < words.length - 1) {
      fullText += '\n';
      offset += 1;
    }
  });
  return { fullText, blocks, anchors };
}

/** A fresh candidate Evidence_Item in `dimensionId`, anchored at `anchor`. */
function candidateItem(entryId: string, dimensionId: DimensionId, anchor: PassageAnchor): EvidenceItem {
  return {
    id: crypto.randomUUID(),
    entryId,
    dimensionId,
    text: `evidence ${anchor.start}`,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'candidate',
    anchor,
    // An AI extractor so the acceptance time is recorded on accept and restored
    // on undo — the heart of the round-trip this property checks.
    provenance: extractedProvenance(anchor, {
      by: 'ai',
      ai: { feature: 'ai.extract', model: 'test-model', acceptedAt: new Date(0).toISOString() },
    }),
  };
}

/** Flatten a record's items across all Dimensions, keyed by id. */
function itemsById(record: EvidenceRecord): Map<string, EvidenceItem> {
  const map = new Map<string, EvidenceItem>();
  for (const dim of record.dimensions) for (const item of dim.items) map.set(item.id, item);
  return map;
}

describe('Feature: evidence-library, Property: accept-all and single undo', () => {
  test('accept-all then single undo is an exact round-trip', async () => {
    await fc.assert(
      fc.asyncProperty(
        planArb,
        // With and without a dimensionId argument.
        fc.option(fc.constantFrom(...ANCHORED_DIMENSION_IDS.slice(0, 4)), { nil: undefined }),
        async (plan, scope) => {
          const store = freshStore();
          const entry = await store.create(USER, 'pro', { origin: 'researcher' });

          // Seed a Paper_Text version (version 1) with a block per planned item
          // so each item's anchor resolves against the latest text.
          const { fullText, blocks, anchors } = buildPaperText(entry.id, plan.length);
          await store.addPaperTextVersion(USER, entry.id, fullText, blocks, plan.length);

          // Add each item as a candidate, then drive it to its target status.
          const seeded: { id: string; dimensionId: DimensionId; target: Target }[] = [];
          for (const [i, planned] of plan.entries()) {
            const item = candidateItem(entry.id, planned.dimensionId, anchors[i]!);
            const added = await store.addItem(USER, entry.id, item);
            expect(added).not.toBeNull();
            if (planned.target === 'accepted') {
              await store.acceptItem(USER, entry.id, item.id);
            } else if (planned.target === 'verified') {
              await store.acceptItem(USER, entry.id, item.id);
              await store.markVerified(USER, entry.id, item.id);
            } else if (planned.target === 'rejected') {
              await store.rejectItem(USER, entry.id, item.id);
            }
            seeded.push({ id: item.id, dimensionId: planned.dimensionId, target: planned.target });
          }

          const before = await store.getRecord(USER, entry.id);
          expect(before).not.toBeNull();
          const beforeById = itemsById(before!);

          // The ids the action should move: candidates in scope (whole entry
          // when `scope` is undefined, else only that Dimension).
          const expectedMoved = new Set(
            seeded
              .filter((s) => s.target === 'candidate' && (scope === undefined || s.dimensionId === scope))
              .map((s) => s.id),
          );

          const token = await store.acceptAll(USER, entry.id, scope);
          expect(token).not.toBeNull();

          // The token names exactly the moved items (order-independent).
          expect(new Set(token!.acceptedItemIds)).toEqual(expectedMoved);

          const afterAccept = await store.getRecord(USER, entry.id);
          const afterById = itemsById(afterAccept!);

          for (const s of seeded) {
            const now = afterById.get(s.id)!;
            const was = beforeById.get(s.id)!;
            if (expectedMoved.has(s.id)) {
              // A moved candidate is now accepted and carries the recorded time.
              expect(now.reviewStatus).toBe('accepted');
              expect(
                now.provenance.origin === 'extracted' && now.provenance.extractor.by === 'ai'
                  ? now.provenance.extractor.ai.acceptedAt
                  : null,
              ).toBe(token!.acceptedAt);
            } else {
              // Everything else — out-of-scope candidates and already
              // accepted / verified / rejected items — is byte-for-byte
              // unchanged by the accept-all.
              expect(now).toEqual(was);
            }
          }

          // A single undo returns the record to exactly its pre-acceptAll state.
          const undone = await store.undoAcceptAll(USER, token!);
          expect(undone).not.toBeNull();
          expect(undone).toEqual(before);
        },
      ),
      { numRuns: 100 },
    );
  });

  test('accept-all on a Dimension with no candidates is empty and its undo is a no-op', async () => {
    await fc.assert(
      fc.asyncProperty(planArb, async (plan) => {
        const store = freshStore();
        const entry = await store.create(USER, 'pro', { origin: 'researcher' });

        const { fullText, blocks, anchors } = buildPaperText(entry.id, plan.length);
        await store.addPaperTextVersion(USER, entry.id, fullText, blocks, plan.length);

        // Seed items but never leave any as a candidate: every one is driven to
        // accepted, verified or rejected, so no Dimension holds a candidate.
        const used = new Set<DimensionId>();
        for (const [i, planned] of plan.entries()) {
          const item = candidateItem(entry.id, planned.dimensionId, anchors[i]!);
          await store.addItem(USER, entry.id, item);
          used.add(planned.dimensionId);
          const nonCandidate = planned.target === 'candidate' ? 'accepted' : planned.target;
          if (nonCandidate === 'accepted') {
            await store.acceptItem(USER, entry.id, item.id);
          } else if (nonCandidate === 'verified') {
            await store.acceptItem(USER, entry.id, item.id);
            await store.markVerified(USER, entry.id, item.id);
          } else {
            await store.rejectItem(USER, entry.id, item.id);
          }
        }

        const before = await store.getRecord(USER, entry.id);

        for (const dimensionId of used) {
          const token = await store.acceptAll(USER, entry.id, dimensionId);
          expect(token!.acceptedItemIds).toEqual([]);
          const undone = await store.undoAcceptAll(USER, token!);
          // The no-candidate accept-all and its undo both leave the record as-is.
          expect(undone).toEqual(before);
        }
      }),
      { numRuns: 100 },
    );
  });
});
