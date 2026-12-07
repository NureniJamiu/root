// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { memoryBlobStore, sqliteBlobStore } from '../blob-store';
import { createLibraryStore, LibraryError, LIBRARY_LIMITS } from '../library-store';
import type { LibraryStore } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';

const USER = 'user-1';
const OTHER = 'user-2';

async function errorOf(fn: () => Promise<unknown>): Promise<LibraryError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof LibraryError) return err;
    throw err;
  }
  throw new Error('expected a LibraryError');
}

describe('library store', () => {
  let db: Database.Database;
  let sql: Sql;
  let store: LibraryStore;

  beforeEach(() => {
    db = new Database(':memory:');
    ensureSchema(db);
    sql = sqliteSql(db);
    store = createLibraryStore(sql, sqliteBlobStore(sql));
  });

  describe('entry CRUD', () => {
    it('creates an entry with Source_Quality not-assessed and lists it', async () => {
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A paper' },
      });
      expect(entry.contentState).toBe('processing');
      expect(entry.verificationStatus).toBe('pending');
      expect(entry.sourceQuality).toBe('not-assessed');
      expect(entry.origin).toBe('researcher');
      expect(entry.metadata).toEqual({ title: 'A paper' });

      const listed = await store.list(USER);
      expect(listed.map((e) => e.id)).toEqual([entry.id]);
      expect(await store.get(USER, entry.id)).toMatchObject({ id: entry.id });
    });

    it('honours an explicit id and refuses a duplicate id', async () => {
      const id = '11111111-1111-4111-8111-111111111111';
      await store.create(USER, 'free', { id, origin: 'researcher' });
      const err = await errorOf(() => store.create(USER, 'free', { id, origin: 'researcher' }));
      expect(err.status).toBe(409);
    });

    it('updates only the fields given', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      const updated = await store.update(USER, entry.id, {
        sourceQuality: 'high',
        contentState: 'full-text',
      });
      expect(updated).toMatchObject({ sourceQuality: 'high', contentState: 'full-text' });
      expect(updated!.metadata).toEqual({ title: 'A' });
      expect(updated!.verificationStatus).toBe('pending');
    });
  });

  describe('ownership', () => {
    it('get/owns/update return the missing answer for a foreign entry', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.get(OTHER, entry.id)).toBeNull();
      expect(await store.owns(OTHER, entry.id)).toBe(false);
      expect(await store.update(OTHER, entry.id, { sourceQuality: 'low' })).toBeNull();
    });

    it('a cross-user update never touches the owner row', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.update(OTHER, entry.id, { sourceQuality: 'low' });
      expect((await store.get(USER, entry.id))!.sourceQuality).toBe('not-assessed');
    });

    it('get for a never-seen id is null, the same as a foreign id', async () => {
      expect(await store.get(USER, 'no-such-id')).toBeNull();
    });
  });

  describe('Original_File storage', () => {
    it('stores bytes, records the hash, and reads them back unchanged', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3, 255, 0]);
      const hash = await store.putOriginal(USER, entry.id, bytes, 'application/pdf');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);

      const read = await store.readOriginal(USER, entry.id);
      expect(read).not.toBeNull();
      expect(Array.from(read!.bytes)).toEqual(Array.from(bytes));
      expect(read!.mime).toBe('application/pdf');
      expect(read!.sha256).toBe(hash);
    });

    it('a foreign entry cannot store or read an original', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.putOriginal(OTHER, entry.id, new Uint8Array([1]), 'application/pdf')).toBeNull();
      expect(await store.readOriginal(OTHER, entry.id)).toBeNull();
    });

    it('readOriginal is null when no original was stored', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.readOriginal(USER, entry.id)).toBeNull();
    });

    it('leaves no partial original when the blob write fails', async () => {
      const failing = {
        ...memoryBlobStore(),
        async put() {
          throw new Error('blob down');
        },
      };
      const brittle = createLibraryStore(sql, failing);
      const entry = await brittle.create(USER, 'free', { origin: 'researcher' });
      await expect(brittle.putOriginal(USER, entry.id, new Uint8Array([1, 2, 3]), 'application/pdf')).rejects.toThrow();
      expect((await brittle.get(USER, entry.id))!.originalSha256).toBeNull();
    });
  });

  describe('Library_Limit', () => {
    it('exposes free: 50, pro: 2000', () => {
      expect(LIBRARY_LIMITS).toEqual({ free: 50, pro: 2000 });
    });

    it('counts only content entries, never metadata-only ones', async () => {
      await store.create(USER, 'free', { origin: 'researcher', contentState: 'processing' });
      await store.create(USER, 'free', { origin: 'import', contentState: 'metadata-only' });
      const check = await store.canAddContent(USER, 'free');
      expect(check).toMatchObject({ ok: true, limit: 50, count: 1 });
    });

    it('refuses a content entry at the limit, stating the number, but still accepts metadata-only', async () => {
      // A tiny limit is awkward to reach; drive the count directly to the Free limit.
      const now = new Date().toISOString();
      const insert = db.prepare(
        'INSERT INTO library_entry (id, userId, contentState, verificationStatus, origin, metadata, createdAt, updatedAt) ' +
          "VALUES (?, ?, 'full-text', 'verified', 'researcher', '{}', ?, ?)",
      );
      for (let i = 0; i < LIBRARY_LIMITS.free; i++) insert.run(`e-${i}`, USER, now, now);

      const check = await store.canAddContent(USER, 'free');
      expect(check).toMatchObject({ ok: false, limit: 50, count: 50 });

      const err = await errorOf(() => store.create(USER, 'free', { origin: 'researcher', contentState: 'processing' }));
      expect(err.code).toBe('limit');
      expect(err.limit).toBe(50);
      expect(err.message).toContain('50');

      // Metadata-only entries ignore the limit (Requirement 1.10).
      const meta = await store.create(USER, 'free', { origin: 'import', contentState: 'metadata-only' });
      expect(meta.contentState).toBe('metadata-only');
    });

    it('scopes the count per user', async () => {
      await store.create(USER, 'free', { origin: 'researcher', contentState: 'processing' });
      expect((await store.canAddContent(OTHER, 'free')).count).toBe(0);
    });
  });
});
