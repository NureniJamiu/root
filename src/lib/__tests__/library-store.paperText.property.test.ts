// @vitest-environment node
/**
 * Property test — Property 4: Paper_Text versioning preserves earlier versions
 * (task 3.6).
 *
 * // Feature: evidence-library, Property: Paper_Text versioning
 *
 * A Library_Entry accumulates Paper_Text versions by appending: each
 * `addPaperTextVersion` writes a new version numbered one past the previous,
 * starting at 1, and never rewrites an earlier version (Requirements 5.5,
 * 10.9). This test drives a sequence of appends on a single entry and asserts:
 *
 *  - version numbers are 1-based and strictly increasing by 1 (the Nth append
 *    returns version N, and `latestVersion` equals the number of appends);
 *  - an earlier version's fullText / blocks / length / pageCount are never
 *    altered by a later append — reading version k back after more appends is
 *    byte-identical to what was written;
 *  - `getLatestPaperText` returns the highest version, and
 *    `listPaperTextVersions` lists versions oldest-first with matching lengths.
 *
 * Each property run builds a fresh in-memory store, so the invariants are
 * checked independently of any accumulated state.
 *
 * Validates: Requirements 5.5, 10.9.
 */

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { PaperTextBlock } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** A fresh store backed by its own `:memory:` database. */
function freshStore() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return { db, store: createLibraryStore(sql, sqliteBlobStore(sql)) };
}

/** What one append writes: the body text, its blocks and the page count. */
interface Append {
  fullText: string;
  blocks: PaperTextBlock[];
  pageCount: number;
}

/**
 * An arbitrary append. The blocks carry plausible offsets derived from the
 * text length but the store treats them as opaque JSON, so the test only needs
 * them to round-trip byte-identically. Unicode text exercises the TextEncoder
 * body round-trip.
 */
const appendArb: fc.Arbitrary<Append> = fc
  .record({
    fullText: fc.string({ unit: 'binary', maxLength: 200 }),
    pageCount: fc.integer({ min: 0, max: 500 }),
    blockCount: fc.integer({ min: 0, max: 5 }),
  })
  .map(({ fullText, pageCount, blockCount }) => {
    const kinds: PaperTextBlock['kind'][] = ['heading', 'paragraph', 'quote', 'item'];
    const len = fullText.length;
    const blocks: PaperTextBlock[] = [];
    for (let i = 0; i < blockCount; i++) {
      const start = len === 0 ? 0 : Math.floor((i / (blockCount || 1)) * len);
      const end = len === 0 ? 0 : Math.min(len, start + 1);
      blocks.push({
        kind: kinds[i % kinds.length] as PaperTextBlock['kind'],
        page: (i % Math.max(pageCount, 1)) + 1,
        start,
        end,
        extractable: i % 2 === 0,
      });
    }
    return { fullText, blocks, pageCount };
  });

describe('Feature: evidence-library, Property: Paper_Text versioning', () => {
  test('versions are 1..n, earlier versions are immutable, and reads agree', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(appendArb, { minLength: 1, maxLength: 8 }), async (appends) => {
        const { store } = freshStore();
        const entry = await store.create(USER, 'pro', { origin: 'researcher' });

        // An entry with no Paper_Text starts at version 0.
        expect(await store.latestVersion(USER, entry.id)).toBe(0);

        // Snapshot each version exactly as it was written, to compare later.
        const written: Append[] = [];

        for (const [i, a] of appends.entries()) {
          const result = await store.addPaperTextVersion(USER, entry.id, a.fullText, a.blocks, a.pageCount);
          expect(result).not.toBeNull();

          // 1-based, strictly increasing by 1: the Nth append yields version N.
          expect(result!.version).toBe(i + 1);
          // latestVersion tracks the number of appends.
          expect(await store.latestVersion(USER, entry.id)).toBe(i + 1);

          written.push(a);

          // Every earlier version (and this one) must read back byte-identical
          // to what was written — a later append never alters an earlier one.
          for (const [k, prior] of written.entries()) {
            const read = await store.getPaperText(USER, entry.id, k + 1);
            expect(read).not.toBeNull();
            expect(read!.version).toBe(k + 1);
            expect(read!.fullText).toBe(prior.fullText);
            expect(read!.length).toBe(prior.fullText.length);
            expect(read!.pageCount).toBe(prior.pageCount);
            expect(read!.blocks).toEqual(prior.blocks);
          }
        }

        // getLatestPaperText returns the highest version.
        const lastAppend = appends[appends.length - 1]!;
        const latest = await store.getLatestPaperText(USER, entry.id);
        expect(latest).not.toBeNull();
        expect(latest!.version).toBe(appends.length);
        expect(latest!.fullText).toBe(lastAppend.fullText);

        // listPaperTextVersions is oldest-first with matching lengths.
        const summaries = await store.listPaperTextVersions(USER, entry.id);
        expect(summaries.map((s) => s.version)).toEqual(written.map((_, i) => i + 1));
        expect(summaries.map((s) => s.length)).toEqual(written.map((a) => a.fullText.length));
        expect(summaries.map((s) => s.pageCount)).toEqual(written.map((a) => a.pageCount));
      }),
      { numRuns: 100 },
    );
  });
});
