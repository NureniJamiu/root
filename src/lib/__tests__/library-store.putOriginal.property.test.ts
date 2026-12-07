// @vitest-environment node
/**
 * Storing an Original_File and reading it back is a lossless round-trip: the
 * bytes come out identical, the media type is preserved, and the SHA-256 the
 * store records matches an independently computed SHA-256 of the same bytes
 * (requirements 5.2, 5.3). The generators span empty and large byte arrays so
 * both boundaries are exercised. The expected hash is computed here with
 * node:crypto rather than by comparing the store to itself.
 */

import { createHash } from 'node:crypto';

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** Independently computed 64-hex SHA-256 of the given bytes. */
function expectedSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A fresh in-memory store, isolated per property run. */
function freshStore() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  return createLibraryStore(sql, sqliteBlobStore(sql));
}

// Byte arrays covering empty, small and large (up to ~64 KiB) inputs.
const byteArray = fc.oneof(
  { weight: 1, arbitrary: fc.constant(new Uint8Array(0)) },
  { weight: 4, arbitrary: fc.uint8Array({ minLength: 0, maxLength: 2048 }) },
  {
    weight: 2,
    arbitrary: fc.uint8Array({ minLength: 4096, maxLength: 65536 }),
  },
);

const mime = fc.constantFrom('application/pdf', 'text/html', 'application/octet-stream');

describe('Original_File byte and hash round-trip', () => {
  // Feature: evidence-library, Property 3: Original_File byte and hash round-trip
  test('stored bytes read back identical with a matching, independently computed SHA-256', async () => {
    await fc.assert(
      fc.asyncProperty(byteArray, mime, async (bytes, mediaType) => {
        const store = freshStore();
        const entry = await store.create(USER, 'pro', { origin: 'researcher' });

        const hash = await store.putOriginal(USER, entry.id, bytes, mediaType);
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hash).toBe(expectedSha256(bytes));

        const read = await store.readOriginal(USER, entry.id);
        expect(read).not.toBeNull();
        expect(Array.from(read!.bytes)).toEqual(Array.from(bytes));
        expect(read!.mime).toBe(mediaType);
        expect(read!.sha256).toBe(hash);
        expect(read!.sha256).toBe(expectedSha256(bytes));
      }),
      { numRuns: 100 },
    );
  });
});
