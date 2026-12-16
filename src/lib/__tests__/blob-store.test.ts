// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { blobKeys, memoryBlobStore, sqliteBlobStore, sqliteProjectBlobStore } from '../blob-store';
import type { BlobStore } from '../blob-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';
const OTHER = 'user-2';
const ENTRY = 'entry-1';
const bytes = (...values: number[]) => Uint8Array.from(values);

/**
 * The canonical `library_blob` DDL lives in `src/lib/schema.ts` (task 3.1). If
 * it is not there yet, create a matching local table so these tests still run.
 */
function ensureLibraryBlobTable(db: Database.Database): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS "library_blob" (' +
      '"userId" TEXT NOT NULL, "key" TEXT NOT NULL, "mime" TEXT NOT NULL, "bytes" BLOB NOT NULL, ' +
      'PRIMARY KEY ("userId", "key"))',
  );
}

describe('blobKeys library layout (design D4)', () => {
  it('puts originals and text versions under a per-user, per-entry prefix', () => {
    expect(blobKeys.libraryEntry(USER, ENTRY)).toBe('library/user-1/entry-1/');
    expect(blobKeys.libraryOriginal(USER, ENTRY)).toBe('library/user-1/entry-1/original');
    expect(blobKeys.libraryText(USER, ENTRY, 1)).toBe('library/user-1/entry-1/text/v1');
    expect(blobKeys.libraryText(USER, ENTRY, 12)).toBe('library/user-1/entry-1/text/v12');
  });

  it('nests the original and every text version under the entry prefix', () => {
    const prefix = blobKeys.libraryEntry(USER, ENTRY);
    expect(blobKeys.libraryOriginal(USER, ENTRY).startsWith(prefix)).toBe(true);
    expect(blobKeys.libraryText(USER, ENTRY, 3).startsWith(prefix)).toBe(true);
  });

  it("keeps one user's blobs out of another user's prefix", () => {
    const mine = blobKeys.libraryEntry(USER, ENTRY);
    expect(blobKeys.libraryOriginal(OTHER, ENTRY).startsWith(mine)).toBe(false);
  });
});

// The store contract is the same whether blobs live in SQLite (Node) or R2
// (Workers); run the shared behaviour against both implementations.
describe.each([
  [
    'sqliteBlobStore (Node fallback)',
    () => {
      const db = new Database(':memory:');
      ensureSchema(db);
      ensureLibraryBlobTable(db);
      return sqliteBlobStore(sqliteSql(db));
    },
  ],
  ['memoryBlobStore (R2 code path)', () => memoryBlobStore()],
] as const)('%s', (_name, make) => {
  let store: BlobStore;

  beforeEach(() => {
    store = make();
  });

  it('round-trips bytes and the media type', async () => {
    const key = blobKeys.libraryOriginal(USER, ENTRY);
    await store.put(key, bytes(0x25, 0x50, 0x44, 0x46), 'application/pdf');
    const blob = await store.get(key);
    expect(blob).not.toBeNull();
    expect([...blob!.bytes]).toEqual([0x25, 0x50, 0x44, 0x46]);
    expect(blob!.mime).toBe('application/pdf');
  });

  it('returns null for a missing key', async () => {
    expect(await store.get(blobKeys.libraryText(USER, ENTRY, 9))).toBeNull();
  });

  it('overwrites an existing key with new bytes and type', async () => {
    const key = blobKeys.libraryText(USER, ENTRY, 1);
    await store.put(key, bytes(1, 2, 3), 'text/plain');
    await store.put(key, bytes(4, 5), 'text/markdown');
    const blob = await store.get(key);
    expect([...blob!.bytes]).toEqual([4, 5]);
    expect(blob!.mime).toBe('text/markdown');
  });

  it('deletes the named keys only', async () => {
    const a = blobKeys.libraryText(USER, ENTRY, 1);
    const b = blobKeys.libraryText(USER, ENTRY, 2);
    await store.put(a, bytes(1), 'text/plain');
    await store.put(b, bytes(2), 'text/plain');
    await store.delete([a]);
    expect(await store.get(a)).toBeNull();
    expect(await store.get(b)).not.toBeNull();
  });

  it('deleting an empty list is a no-op', async () => {
    const key = blobKeys.libraryOriginal(USER, ENTRY);
    await store.put(key, bytes(7), 'application/pdf');
    await store.delete([]);
    expect(await store.get(key)).not.toBeNull();
  });

  it('deletes the original and every text version under an entry prefix', async () => {
    await store.put(blobKeys.libraryOriginal(USER, ENTRY), bytes(1), 'application/pdf');
    await store.put(blobKeys.libraryText(USER, ENTRY, 1), bytes(2), 'text/plain');
    await store.put(blobKeys.libraryText(USER, ENTRY, 2), bytes(3), 'text/plain');
    await store.deletePrefix(blobKeys.libraryEntry(USER, ENTRY));
    expect(await store.get(blobKeys.libraryOriginal(USER, ENTRY))).toBeNull();
    expect(await store.get(blobKeys.libraryText(USER, ENTRY, 1))).toBeNull();
    expect(await store.get(blobKeys.libraryText(USER, ENTRY, 2))).toBeNull();
  });

  it('deletePrefix leaves another entry and another user untouched', async () => {
    await store.put(blobKeys.libraryOriginal(USER, ENTRY), bytes(1), 'application/pdf');
    await store.put(blobKeys.libraryOriginal(USER, 'entry-2'), bytes(2), 'application/pdf');
    await store.put(blobKeys.libraryOriginal(OTHER, ENTRY), bytes(3), 'application/pdf');
    await store.deletePrefix(blobKeys.libraryEntry(USER, ENTRY));
    expect(await store.get(blobKeys.libraryOriginal(USER, ENTRY))).toBeNull();
    expect(await store.get(blobKeys.libraryOriginal(USER, 'entry-2'))).not.toBeNull();
    expect(await store.get(blobKeys.libraryOriginal(OTHER, ENTRY))).not.toBeNull();
  });
});

describe('sqliteBlobStore ownership isolation', () => {
  let store: BlobStore;

  beforeEach(() => {
    const db = new Database(':memory:');
    ensureSchema(db);
    ensureLibraryBlobTable(db);
    store = sqliteBlobStore(sqliteSql(db));
  });

  it('scopes rows by the userId read from the key', async () => {
    const mine = blobKeys.libraryOriginal(USER, ENTRY);
    const theirs = blobKeys.libraryOriginal(OTHER, ENTRY);
    await store.put(mine, bytes(1), 'application/pdf');
    await store.put(theirs, bytes(2), 'application/pdf');
    expect([...(await store.get(mine))!.bytes]).toEqual([1]);
    expect([...(await store.get(theirs))!.bytes]).toEqual([2]);
  });

  it('rejects a key that is not a library key', async () => {
    await expect(store.put('projects/p1/images/i1', bytes(1), 'image/png')).rejects.toThrow();
  });
});

describe('sqliteProjectBlobStore (Node project snapshots)', () => {
  let store: BlobStore;

  beforeEach(() => {
    const db = new Database(':memory:');
    ensureSchema(db);
    store = sqliteProjectBlobStore(sqliteSql(db));
  });

  it('round-trips a snapshot and overwrites the same version', async () => {
    const key = blobKeys.projectSnapshot('project-1', 1);
    await store.put(key, bytes(1, 2, 3), 'application/json');
    expect([...(await store.get(key))!.bytes]).toEqual([1, 2, 3]);
    expect((await store.get(key))!.mime).toBe('application/json');

    await store.put(key, bytes(4), 'application/json');
    expect([...(await store.get(key))!.bytes]).toEqual([4]);
  });

  it('deletes a single version without touching the others', async () => {
    const first = blobKeys.projectSnapshot('project-1', 1);
    const second = blobKeys.projectSnapshot('project-1', 2);
    await store.put(first, bytes(1), 'application/json');
    await store.put(second, bytes(2), 'application/json');

    await store.delete([first]);
    expect(await store.get(first)).toBeNull();
    expect(await store.get(second)).not.toBeNull();
  });

  it('purges every blob of one project and leaves another project alone', async () => {
    await store.put(blobKeys.projectSnapshot('project-1', 1), bytes(1), 'application/json');
    await store.put(blobKeys.projectSnapshot('project-1', 2), bytes(2), 'application/json');
    await store.put(blobKeys.projectSnapshot('project-2', 1), bytes(3), 'application/json');

    await store.deletePrefix(blobKeys.project('project-1'));
    expect(await store.get(blobKeys.projectSnapshot('project-1', 1))).toBeNull();
    expect(await store.get(blobKeys.projectSnapshot('project-1', 2))).toBeNull();
    expect(await store.get(blobKeys.projectSnapshot('project-2', 1))).not.toBeNull();
  });

  it('rejects a key that is not a project key', async () => {
    await expect(store.put('library/u1/e1/original', bytes(1), 'application/pdf')).rejects.toThrow();
  });
});
