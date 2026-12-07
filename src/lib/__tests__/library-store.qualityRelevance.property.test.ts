// @vitest-environment node
/**
 * Source_Quality and Source_Relevance are independent (decision E6,
 * requirements 16.1 and 16.4). Quality lives on the Library_Entry; relevance
 * lives on each Project_Inclusion. So:
 *   - setting an entry's quality never changes any inclusion's relevance, and
 *   - setting one project's relevance never changes the entry's quality, nor
 *     the relevance recorded in any other project.
 *
 * The property drives a random interleaving of setQuality and setRelevance
 * operations against an entry included in several projects, tracking the
 * expected values independently in the test, and after every step asserts the
 * stored entry quality and every inclusion's relevance equal the last value
 * set for that specific attribute.
 */

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore, type SourceQuality, type SourceRelevance } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** The four Source_Quality / Source_Relevance values (same set, decision E6). */
const RATINGS = ['high', 'moderate', 'low', 'not-assessed'] as const;

/** A fresh in-memory store, isolated per property run. */
function freshStore() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return createLibraryStore(sql, sqliteBlobStore(sql));
}

/** A setQuality operation carrying the new entry quality. */
interface QualityOp {
  kind: 'quality';
  value: SourceQuality;
}

/** A setRelevance operation carrying the target project index and new value. */
interface RelevanceOp {
  kind: 'relevance';
  projectIndex: number;
  value: SourceRelevance;
}

type Op = QualityOp | RelevanceOp;

const rating = fc.constantFrom(...RATINGS);

/** Build an arbitrary for an op sequence over `n` projects (indices 0..n-1). */
function opsFor(n: number): fc.Arbitrary<Op[]> {
  const op = fc.oneof(
    rating.map((value): Op => ({ kind: 'quality', value })),
    fc
      .tuple(fc.integer({ min: 0, max: n - 1 }), rating)
      .map(([projectIndex, value]): Op => ({ kind: 'relevance', projectIndex, value })),
  );
  return fc.array(op, { minLength: 1, maxLength: 40 });
}

describe('Quality and relevance are independent', () => {
  // Feature: evidence-library, Property 21: Quality and relevance are independent
  test('quality and per-project relevance never disturb one another across random ops', async () => {
    await fc.assert(
      fc.asyncProperty(
        // At least two projects so cross-project independence is exercised.
        fc.integer({ min: 2, max: 5 }).chain((n) => fc.tuple(fc.constant(n), opsFor(n))),
        async ([projectCount, ops]) => {
          const store = freshStore();
          const entry = await store.create(USER, 'pro', { origin: 'researcher' });
          const projectIds = Array.from({ length: projectCount }, (_, i) => `project-${i}`);
          for (const projectId of projectIds) {
            await store.include(USER, projectId, entry.id, { status: 'accepted', origin: 'researcher' });
          }

          // Independently tracked expectations. New entries and inclusions
          // start at 'not-assessed'.
          let expectedQuality: SourceQuality = 'not-assessed';
          const expectedRelevance: SourceRelevance[] = projectIds.map(() => 'not-assessed');

          for (const op of ops) {
            if (op.kind === 'quality') {
              const updated = await store.setQuality(USER, entry.id, op.value);
              expect(updated).not.toBeNull();
              expectedQuality = op.value;
            } else {
              const projectId = projectIds[op.projectIndex]!;
              const updated = await store.setRelevance(USER, projectId, entry.id, op.value);
              expect(updated).not.toBeNull();
              expectedRelevance[op.projectIndex] = op.value;
            }

            // After each step: the entry's quality is the last quality set,
            // independent of any relevance op.
            expect((await store.get(USER, entry.id))!.sourceQuality).toBe(expectedQuality);

            // Each inclusion's relevance is the last relevance set for THAT
            // project, independent of quality ops and other projects' ops.
            for (let i = 0; i < projectIds.length; i++) {
              const inclusion = await store.getInclusion(USER, projectIds[i]!, entry.id);
              expect(inclusion!.relevance).toBe(expectedRelevance[i]);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
