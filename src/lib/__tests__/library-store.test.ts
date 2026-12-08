// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { memoryBlobStore, sqliteBlobStore } from '../blob-store';
import { createLibraryStore, LibraryError, LIBRARY_LIMITS } from '../library-store';
import type { LibraryStore } from '../library-store';
import { createProjectStore } from '../project-store';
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

  describe('Paper_Text versions', () => {
    const block = (page: number, start: number, end: number): import('../library-store').PaperTextBlock => ({
      kind: 'paragraph',
      page,
      start,
      end,
      extractable: true,
    });

    it('appends 1-based monotonic versions and reads bytes, blocks and metadata back', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.latestVersion(USER, entry.id)).toBe(0);

      const v1 = await store.addPaperTextVersion(USER, entry.id, 'hello world', [block(1, 0, 11)], 1);
      expect(v1).toMatchObject({ version: 1, length: 11, pageCount: 1, fullText: 'hello world' });
      expect(v1!.blocks).toEqual([block(1, 0, 11)]);

      const v2 = await store.addPaperTextVersion(USER, entry.id, 'hello world again', [block(1, 0, 17)], 2);
      expect(v2!.version).toBe(2);
      expect(await store.latestVersion(USER, entry.id)).toBe(2);

      const read1 = await store.getPaperText(USER, entry.id, 1);
      expect(read1).toMatchObject({ version: 1, fullText: 'hello world', length: 11, pageCount: 1 });
      expect(read1!.blocks).toEqual([block(1, 0, 11)]);

      const latest = await store.getLatestPaperText(USER, entry.id);
      expect(latest).toMatchObject({ version: 2, fullText: 'hello world again' });
    });

    it('keeps an earlier version unchanged after a re-processing', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.addPaperTextVersion(USER, entry.id, 'first text', [block(1, 0, 10)], 1);
      await store.addPaperTextVersion(USER, entry.id, 'second text differs', [block(1, 0, 19)], 1);
      const read1 = await store.getPaperText(USER, entry.id, 1);
      expect(read1!.fullText).toBe('first text');
    });

    it('lists versions oldest first without bodies', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.addPaperTextVersion(USER, entry.id, 'a', [block(1, 0, 1)], 1);
      await store.addPaperTextVersion(USER, entry.id, 'bb', [block(1, 0, 2)], 1);
      const versions = await store.listPaperTextVersions(USER, entry.id);
      expect(versions.map((v) => v.version)).toEqual([1, 2]);
      expect(versions.map((v) => v.length)).toEqual([1, 2]);
    });

    it('treats a foreign or missing entry as not found', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.addPaperTextVersion(USER, entry.id, 'x', [block(1, 0, 1)], 1);
      expect(await store.addPaperTextVersion(OTHER, entry.id, 'y', [block(1, 0, 1)], 1)).toBeNull();
      expect(await store.getPaperText(OTHER, entry.id, 1)).toBeNull();
      expect(await store.getLatestPaperText(OTHER, entry.id)).toBeNull();
      expect(await store.latestVersion(OTHER, entry.id)).toBeNull();
      expect(await store.listPaperTextVersions(OTHER, entry.id)).toEqual([]);
      expect(await store.getPaperText(USER, entry.id, 99)).toBeNull();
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

  describe('Project_Inclusions', () => {
    const PROJECT = 'project-1';

    it('creates exactly one inclusion with relevance not-assessed', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const inclusion = await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
      expect(inclusion).toMatchObject({
        projectId: PROJECT,
        entryId: entry.id,
        status: 'accepted',
        origin: 'researcher',
        relevance: 'not-assessed',
        reason: null,
      });
      const listed = await store.listInclusions(USER, PROJECT);
      expect(listed).toHaveLength(1);
    });

    it('returns null when the entry is missing or foreign', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.include(USER, PROJECT, 'no-such-entry', { status: 'accepted', origin: 'researcher' })).toBeNull();
      expect(await store.include(OTHER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' })).toBeNull();
      expect(await store.listInclusions(USER, PROJECT)).toEqual([]);
    });

    it('re-including creates no second row and accepts a candidate, keeping origin/reason/relevance', async () => {
      const entry = await store.create(USER, 'free', { origin: 'ai' });
      await store.include(USER, PROJECT, entry.id, { status: 'candidate', origin: 'ai', reason: 'looks relevant' });
      await store.setRelevance(USER, PROJECT, entry.id, 'high');

      const reincluded = await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
      expect(reincluded).toMatchObject({
        status: 'accepted',
        origin: 'ai', // kept
        reason: 'looks relevant', // kept
        relevance: 'high', // kept
      });
      expect(await store.listInclusions(USER, PROJECT)).toHaveLength(1);
    });

    it('leaves an already-accepted inclusion unchanged on re-include', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const first = await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher', reason: 'a' });
      await store.setRelevance(USER, PROJECT, entry.id, 'moderate');
      const again = await store.include(USER, PROJECT, entry.id, { status: 'candidate', origin: 'ai', reason: 'b' });
      expect(again).toMatchObject({
        status: 'accepted',
        origin: 'researcher',
        reason: 'a',
        relevance: 'moderate',
        createdAt: first!.createdAt,
      });
    });

    it('lists the projects an entry is included in', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, 'p-a', entry.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-b', entry.id, { status: 'candidate', origin: 'ai' });
      const projects = await store.projectsIncluding(USER, entry.id);
      expect(projects.map((p) => p.projectId).sort()).toEqual(['p-a', 'p-b']);
    });

    it('updates status, relevance and reason independently', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, PROJECT, entry.id, { status: 'candidate', origin: 'ai' });

      expect((await store.setInclusionStatus(USER, PROJECT, entry.id, 'rejected'))!.status).toBe('rejected');
      expect((await store.setRelevance(USER, PROJECT, entry.id, 'low'))!.relevance).toBe('low');
      const got = await store.getInclusion(USER, PROJECT, entry.id);
      expect(got).toMatchObject({ status: 'rejected', relevance: 'low' });
    });

    it('treats status/relevance updates on a foreign or missing inclusion as not found', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
      expect(await store.setInclusionStatus(OTHER, PROJECT, entry.id, 'rejected')).toBeNull();
      expect(await store.setRelevance(OTHER, PROJECT, entry.id, 'high')).toBeNull();
      expect(await store.getInclusion(OTHER, PROJECT, entry.id)).toBeNull();
      // The owner's row is untouched.
      expect(await store.getInclusion(USER, PROJECT, entry.id)).toMatchObject({ status: 'accepted', relevance: 'not-assessed' });
    });

    it('removes an inclusion', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
      expect(await store.removeInclusion(USER, PROJECT, entry.id)).toBe(true);
      expect(await store.getInclusion(USER, PROJECT, entry.id)).toBeNull();
      expect(await store.removeInclusion(USER, PROJECT, entry.id)).toBe(false);
    });

    it('keeps Source_Quality and Source_Relevance independent (per-entry vs per-project)', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, 'p-a', entry.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-b', entry.id, { status: 'accepted', origin: 'researcher' });

      await store.setQuality(USER, entry.id, 'high');
      await store.setRelevance(USER, 'p-a', entry.id, 'low');

      expect((await store.get(USER, entry.id))!.sourceQuality).toBe('high');
      expect((await store.getInclusion(USER, 'p-a', entry.id))!.relevance).toBe('low');
      // Setting relevance in p-a left quality and p-b's relevance untouched.
      expect((await store.getInclusion(USER, 'p-b', entry.id))!.relevance).toBe('not-assessed');
      // Setting quality left both inclusions' relevance alone.
      await store.setQuality(USER, entry.id, 'moderate');
      expect((await store.getInclusion(USER, 'p-a', entry.id))!.relevance).toBe('low');
    });
  });

  describe('entry hard delete', () => {
    const block = (page: number, start: number, end: number): import('../library-store').PaperTextBlock => ({
      kind: 'paragraph',
      page,
      start,
      end,
      extractable: true,
    });

    it('removes the entry and cascades to its rows and blobs', async () => {
      const blobs = memoryBlobStore();
      const s = createLibraryStore(sql, blobs);
      const entry = await s.create(USER, 'free', { origin: 'researcher' });
      await s.putOriginal(USER, entry.id, new Uint8Array([0x25, 0x50, 0x44, 0x46, 1]), 'application/pdf');
      await s.addPaperTextVersion(USER, entry.id, 'hello', [block(1, 0, 5)], 1);
      await s.include(USER, 'p-a', entry.id, { status: 'accepted', origin: 'researcher' });
      // Seed an evidence item, dimension and ingestion job directly.
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO evidence_item (id, entryId, dimensionId, text, itemKind, confidence, reviewStatus, provenance, createdAt, updatedAt) VALUES ('ev-1', ?, 'findings', 't', 'stated', 'supported', 'accepted', '{}', ?, ?)",
      ).run(entry.id, now, now);
      db.prepare(
        "INSERT INTO evidence_dimension (entryId, dimensionId, state) VALUES (?, 'findings', 'found')",
      ).run(entry.id);
      db.prepare(
        "INSERT INTO ingestion_job (id, entryId, userId, status, stage, stageDone, createdAt, updatedAt) VALUES ('job-1', ?, ?, 'queued', 'ingesting', '[]', ?, ?)",
      ).run(entry.id, USER, now, now);

      expect(blobs.keys().length).toBeGreaterThan(0);

      expect(await s.deleteEntry(USER, entry.id)).toBe(true);

      expect(await s.get(USER, entry.id)).toBeNull();
      expect(await s.getPaperText(USER, entry.id, 1)).toBeNull();
      expect(await s.getInclusion(USER, 'p-a', entry.id)).toBeNull();
      expect(blobs.keys()).toEqual([]);
      const count = (table: string) =>
        (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE entryId = ?`).get(entry.id) as { n: number }).n;
      expect(count('evidence_item')).toBe(0);
      expect(count('evidence_dimension')).toBe(0);
      expect(count('ingestion_job')).toBe(0);
    });

    it('returns false for a missing or foreign entry and changes nothing', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      expect(await store.deleteEntry(USER, 'no-such-entry')).toBe(false);
      expect(await store.deleteEntry(OTHER, entry.id)).toBe(false);
      expect(await store.get(USER, entry.id)).not.toBeNull();
    });

    it('leaves the entry listed when the blob delete fails, and a retry completes it', async () => {
      let failBlob = true;
      const base = memoryBlobStore();
      const flaky = {
        ...base,
        async deletePrefix(prefix: string) {
          if (failBlob) throw new Error('blob store down');
          return base.deletePrefix(prefix);
        },
      };
      const s = createLibraryStore(sql, flaky);
      const entry = await s.create(USER, 'free', { origin: 'researcher' });
      await s.putOriginal(USER, entry.id, new Uint8Array([0x25, 0x50, 0x44, 0x46, 1]), 'application/pdf');

      await expect(s.deleteEntry(USER, entry.id)).rejects.toThrow();
      expect(await s.get(USER, entry.id)).not.toBeNull(); // still listed

      failBlob = false;
      expect(await s.deleteEntry(USER, entry.id)).toBe(true);
      expect(await s.get(USER, entry.id)).toBeNull();
    });
  });

  describe('project deletion cascade', () => {
    it('inclusionRemovalStatements clears only that project’s inclusions, keeping entries', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, 'p-a', entry.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-b', entry.id, { status: 'accepted', origin: 'researcher' });

      await sql.batch(store.inclusionRemovalStatements(USER, 'p-a'));

      expect(await store.getInclusion(USER, 'p-a', entry.id)).toBeNull();
      expect(await store.getInclusion(USER, 'p-b', entry.id)).not.toBeNull();
      expect(await store.get(USER, entry.id)).not.toBeNull(); // the entry survives
    });

    it('a non-owner statement removes nothing', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, 'p-a', entry.id, { status: 'accepted', origin: 'researcher' });
      await sql.batch(store.inclusionRemovalStatements(OTHER, 'p-a'));
      expect(await store.getInclusion(USER, 'p-a', entry.id)).not.toBeNull();
    });

    it('wired into project-store.remove: deleting a project clears its inclusions but keeps the entry', async () => {
      const projects = createProjectStore(sql, undefined, {
        removalStatements: (userId, id) => store.inclusionRemovalStatements(userId, id),
      });
      const project = await projects.create(USER, { title: 'Lit review' });
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.include(USER, project.id, entry.id, { status: 'accepted', origin: 'researcher' });

      expect(await projects.remove(USER, project.id)).toBe(true);

      expect(await projects.get(USER, project.id)).toBeNull();
      expect(await store.getInclusion(USER, project.id, entry.id)).toBeNull();
      expect(await store.get(USER, entry.id)).not.toBeNull();
    });
  });

  // Light coverage; properties 4.24–4.26 cover metadata-only, accept-all/undo
  // and Dimension_State changes across many inputs.
  describe('Evidence_Record and review', () => {
    const block = (page: number, start: number, end: number): import('../library-store').PaperTextBlock => ({
      kind: 'paragraph',
      page,
      start,
      end,
      extractable: true,
    });

    async function entryWithText(text: string) {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      await store.addPaperTextVersion(USER, entry.id, text, [block(1, 0, text.length)], 1);
      return entry;
    }

    function anchor(entryId: string, text: string, start: number, end: number): import('../../data/anchor').PassageAnchor {
      return { libraryEntryId: entryId, version: 1, page: 1, start, end, quote: text.slice(start, end) };
    }

    function aiFindingItem(
      entryId: string,
      a: import('../../data/anchor').PassageAnchor,
      text = 'a finding',
    ): import('../library-store').EvidenceItem {
      return {
        id: crypto.randomUUID(),
        entryId,
        dimensionId: 'findings',
        text,
        itemKind: 'stated',
        confidence: 'supported',
        reviewStatus: 'candidate',
        anchor: a,
        provenance: {
          origin: 'extracted',
          anchor: a,
          extractor: { by: 'ai', ai: { feature: 'ai.extract', model: 'test-model', acceptedAt: '2024-01-01T00:00:00.000Z' } },
          edited: false,
        },
      };
    }

    it('reads a fresh pending record for an entry with no dimension rows', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const record = await store.getRecord(USER, entry.id);
      expect(record!.dimensions).toHaveLength(11);
      expect(record!.dimensions.every((d) => d.state === 'pending' && d.items.length === 0)).toBe(true);
      expect(await store.getRecord(OTHER, entry.id)).toBeNull();
    });

    it('rejects an incomplete record, naming the Dimension, and stores nothing', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const bad = { entryId: entry.id, dimensions: [{ dimensionId: 'findings', state: 'pending', setByResearcher: false, items: [] }] } as unknown as import('../library-store').EvidenceRecord;
      const err = await errorOf(() => store.putRecord(USER, entry.id, bad));
      expect(err.status).toBe(400);
      expect(err.message).toContain('publication');
      // Unchanged: still reads as pending.
      expect((await store.getRecord(USER, entry.id))!.dimensions).toHaveLength(11);
    });

    it('stores an anchored item, setting its Dimension to found; rejects a bad anchor', async () => {
      const entry = await entryWithText('the sample was small');
      const good = aiFindingItem(entry.id, anchor(entry.id, 'the sample was small', 0, 10));
      const stored = await store.addItem(USER, entry.id, good);
      expect(stored!.reviewStatus).toBe('candidate');
      const record = await store.getRecord(USER, entry.id);
      expect(record!.dimensions.find((d) => d.dimensionId === 'findings')!.state).toBe('found');

      // A drifted quote fails resolution and stores nothing.
      const bad = aiFindingItem(entry.id, { ...anchor(entry.id, 'the sample was small', 0, 10), quote: 'WRONG' });
      await expect(store.addItem(USER, entry.id, bad)).rejects.toThrow(/paper text/);
      const after = await store.getRecord(USER, entry.id);
      expect(after!.dimensions.find((d) => d.dimensionId === 'findings')!.items).toHaveLength(1);
    });

    it('rejects an anchorless item outside the publication dimension', async () => {
      const entry = await entryWithText('some text here');
      const item = aiFindingItem(entry.id, anchor(entry.id, 'some text here', 0, 4));
      const anchorless = { ...item, anchor: null } as unknown as import('../library-store').EvidenceItem;
      await expect(store.addItem(USER, entry.id, anchorless)).rejects.toThrow();
    });

    it('accept records the acceptance time; mark-verified only from accepted', async () => {
      const entry = await entryWithText('a measurable outcome');
      const stored = (await store.addItem(USER, entry.id, aiFindingItem(entry.id, anchor(entry.id, 'a measurable outcome', 0, 12))))!;
      const accepted = await store.acceptItem(USER, entry.id, stored.id);
      expect(accepted!.reviewStatus).toBe('accepted');
      expect(accepted!.provenance.origin === 'extracted' && accepted!.provenance.extractor.by === 'ai' && accepted!.provenance.extractor.ai.acceptedAt).not.toBe('2024-01-01T00:00:00.000Z');
      const verified = await store.markVerified(USER, entry.id, stored.id);
      expect(verified!.reviewStatus).toBe('verified');
      // A verified item cannot be verified again.
      await expect(store.markVerified(USER, entry.id, stored.id)).rejects.toThrow();
    });

    it('accept-all then a single undo is a round-trip', async () => {
      const entry = await entryWithText('alpha beta gamma delta');
      const i1 = (await store.addItem(USER, entry.id, aiFindingItem(entry.id, anchor(entry.id, 'alpha beta gamma delta', 0, 5), 'one')))!;
      const i2 = (await store.addItem(USER, entry.id, aiFindingItem(entry.id, anchor(entry.id, 'alpha beta gamma delta', 6, 10), 'two')))!;
      const before = await store.getRecord(USER, entry.id);

      const token = await store.acceptAll(USER, entry.id, 'findings');
      expect(token!.acceptedItemIds.sort()).toEqual([i1.id, i2.id].sort());
      const afterAccept = await store.getRecord(USER, entry.id);
      expect(afterAccept!.dimensions.find((d) => d.dimensionId === 'findings')!.items.every((i) => i.reviewStatus === 'accepted')).toBe(true);

      await store.undoAcceptAll(USER, token!);
      const afterUndo = await store.getRecord(USER, entry.id);
      expect(afterUndo).toEqual(before);
    });

    it('sets a Dimension_State only when consistent with its items', async () => {
      const entry = await entryWithText('the method was a survey');
      // No items: found is inconsistent, absent is fine.
      await expect(store.setDimensionState(USER, entry.id, 'findings', 'found')).rejects.toThrow();
      const absent = await store.setDimensionState(USER, entry.id, 'findings', 'absent', 'not reported');
      expect(absent!.dimensions.find((d) => d.dimensionId === 'findings')).toMatchObject({ state: 'absent', setByResearcher: true, reason: 'not reported' });

      // Accept an item, then absent becomes inconsistent and found is allowed.
      const stored = (await store.addItem(USER, entry.id, aiFindingItem(entry.id, anchor(entry.id, 'the method was a survey', 0, 10))))!;
      await store.acceptItem(USER, entry.id, stored.id);
      await expect(store.setDimensionState(USER, entry.id, 'findings', 'absent')).rejects.toThrow();
      const found = await store.setDimensionState(USER, entry.id, 'findings', 'found');
      expect(found!.dimensions.find((d) => d.dimensionId === 'findings')!.state).toBe('found');
    });

    it('metadata-only sets the ten non-publication dimensions to not-extractable', async () => {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const record = await store.setMetadataOnlyRecord(USER, entry.id);
      const nonPub = record!.dimensions.filter((d) => d.dimensionId !== 'publication');
      expect(nonPub.every((d) => d.state === 'not-extractable' && d.items.length === 0)).toBe(true);
      expect(record!.dimensions.find((d) => d.dimensionId === 'publication')!.state).toBe('pending');
    });
  });

  // Light coverage; task 4.4 covers duplicate detection fully.
  describe('duplicate detection', () => {
    it('finds an EXACT duplicate by Normalised_DOI across content states', async () => {
      const kept = await store.create(USER, 'free', {
        contentState: 'metadata-only',
        origin: 'researcher',
        metadata: { title: 'A', doi: '10.1000/abc' },
      });
      // A raw DOI (resolver prefix, mixed case) normalises to the same key.
      const found = await store.findByDoi(USER, 'https://doi.org/10.1000/ABC');
      expect(found!.id).toBe(kept.id);

      const matches = await store.findDuplicates(USER, { doi: 'doi:10.1000/abc' });
      expect(matches).toEqual([{ entryId: kept.id, kind: 'exact' }]);
    });

    it('flags a SUSPECTED duplicate by Normalised_Title and year, once', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'My Paper!', year: 2020 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'my  paper', year: 2020 } });
      const pairs = await store.suspectedDuplicates(USER);
      expect(pairs).toEqual([{ entryA: a.id <= b.id ? a.id : b.id, entryB: a.id <= b.id ? b.id : a.id }]);
    });

    it('excludes a pair whose DOIs both exist and differ', async () => {
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.1000/x' } });
      await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'T', year: 2021, doi: '10.2000/y' } });
      expect(await store.suspectedDuplicates(USER)).toEqual([]);
    });

    it('dismissed pair is not re-flagged until a title or year changes', async () => {
      const a = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Same', year: 2019 } });
      const b = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'same', year: 2019 } });
      expect(await store.dismissDuplicate(USER, a.id, b.id)).toBe(true);
      expect(await store.isDismissed(USER, b.id, a.id)).toBe(true);
      expect(await store.suspectedDuplicates(USER)).toEqual([]);

      // Changing one entry's year clears the dismissal and re-flags the pair.
      await store.update(USER, a.id, { metadata: { title: 'Same', year: 2020 } });
      expect(await store.isDismissed(USER, a.id, b.id)).toBe(false);
    });
  });

  // Light coverage; property 6.8/6.9 and integration 6.11 cover resume and the
  // concurrent runner fully. These check the store's claim/lease/resume
  // contract directly.
  describe('Ingestion_Jobs', () => {
    const LEASE_MS = 60_000;

    async function entryWithJob(stage?: import('../library-store').IngestionStage) {
      const entry = await store.create(USER, 'free', { origin: 'researcher' });
      const job = await store.createJob(USER, stage ? { entryId: entry.id, stage } : { entryId: entry.id });
      return { entry, job: job! };
    }

    it('enqueues a queued job at the first stage with an empty stageDone', async () => {
      const { job } = await entryWithJob();
      expect(job).toMatchObject({ status: 'queued', stage: 'ingesting', stageDone: [] });
      expect(job.leaseOwner).toBeNull();
      expect(job.leaseExpiresAt).toBeNull();
      expect(await store.getJob(USER, job.id)).toMatchObject({ status: 'queued' });
      expect(await store.getJobForEntry(USER, job.entryId)).toMatchObject({ id: job.id });
    });

    it('enqueues in the same batch as the entry via jobInsertStatement', async () => {
      const now = new Date().toISOString();
      const id = 'entry-batched';
      await sql.batch([
        // Minimal entry insert mirroring the Entry_Point path.
        {
          sql:
            'INSERT INTO library_entry (id, userId, contentState, verificationStatus, origin, sourceQuality, metadata, createdAt, updatedAt) ' +
            "VALUES (?, ?, 'processing', 'pending', 'researcher', 'not-assessed', '{}', ?, ?)",
          params: [id, USER, now, now],
        },
        store.jobInsertStatement(USER, { id: 'job-batched', entryId: id }, now),
      ]);
      expect(await store.getJob(USER, 'job-batched')).toMatchObject({ entryId: id, status: 'queued' });
    });

    it('returns null for a missing or foreign entry and never probes another user', async () => {
      const { job } = await entryWithJob();
      expect(await store.createJob(USER, { entryId: 'no-such-entry' })).toBeNull();
      expect(await store.getJob(OTHER, job.id)).toBeNull();
      expect(await store.jobsByIds(OTHER, [job.id])).toEqual([]);
      expect(await store.jobsByIds(USER, [job.id]).then((j) => j.map((x) => x.id))).toEqual([job.id]);
    });

    it('claims a queued job, taking the lease and starting the stage clock', async () => {
      const { job } = await entryWithJob();
      const now = '2024-01-01T00:00:00.000Z';
      const claimed = await store.claimJob('runner-a', now, LEASE_MS);
      expect(claimed).toMatchObject({ id: job.id, status: 'running', leaseOwner: 'runner-a', stageStartedAt: now });
      expect(claimed!.leaseExpiresAt).toBe('2024-01-01T00:01:00.000Z');
      // Nothing else to claim now.
      expect(await store.claimJob('runner-b', now, LEASE_MS)).toBeNull();
    });

    it('two runners never claim the same job (compare-and-set)', async () => {
      await entryWithJob();
      await entryWithJob();
      const now = '2024-01-01T00:00:00.000Z';
      const a = await store.claimJob('runner-a', now, LEASE_MS);
      const b = await store.claimJob('runner-b', now, LEASE_MS);
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      expect(a!.id).not.toBe(b!.id); // each got a distinct job
      // A third claim finds nothing runnable while both leases are live.
      expect(await store.claimJob('runner-c', now, LEASE_MS)).toBeNull();
    });

    it('does not claim a running job until its lease expires', async () => {
      const { job } = await entryWithJob();
      const claimed = await store.claimJob('runner-a', '2024-01-01T00:00:00.000Z', LEASE_MS);
      expect(claimed!.id).toBe(job.id);
      // Before expiry: not claimable.
      expect(await store.claimJob('runner-b', '2024-01-01T00:00:30.000Z', LEASE_MS)).toBeNull();
      // After expiry: a new runner reclaims the crashed job.
      const reclaimed = await store.claimJob('runner-b', '2024-01-01T00:02:00.000Z', LEASE_MS);
      expect(reclaimed).toMatchObject({ id: job.id, leaseOwner: 'runner-b' });
    });

    it('renews a lease only for the current owner while running', async () => {
      const { job } = await entryWithJob();
      await store.claimJob('runner-a', '2024-01-01T00:00:00.000Z', LEASE_MS);
      expect(await store.renewLease(job.id, 'runner-b', '2024-01-01T00:00:10.000Z', LEASE_MS)).toBeNull();
      const renewed = await store.renewLease(job.id, 'runner-a', '2024-01-01T00:00:10.000Z', LEASE_MS);
      expect(renewed!.leaseExpiresAt).toBe('2024-01-01T00:01:10.000Z');
    });

    it('completeStage appends to stageDone and advances to the next stage', async () => {
      const { job } = await entryWithJob();
      const now = '2024-01-01T00:00:00.000Z';
      await store.claimJob('runner-a', now, LEASE_MS);
      const afterIngesting = await store.completeStage(job.id, 'runner-a', 'ingesting', now);
      expect(afterIngesting).toMatchObject({ stage: 'processing', stageDone: ['ingesting'] });
      const afterProcessing = await store.completeStage(job.id, 'runner-a', 'processing', now);
      expect(afterProcessing).toMatchObject({ stage: 'metadata', stageDone: ['ingesting', 'processing'] });
      // A non-owner cannot advance it.
      expect(await store.completeStage(job.id, 'runner-b', 'metadata', now)).toBeNull();
    });

    it('fails a job with a plain reason and marks the entry failed, keeping stageDone', async () => {
      const { entry, job } = await entryWithJob();
      const now = '2024-01-01T00:00:00.000Z';
      await store.claimJob('runner-a', now, LEASE_MS);
      await store.completeStage(job.id, 'runner-a', 'ingesting', now);
      const failed = await store.failJob(job.id, 'runner-a', 'processing', 'the PDF could not be read', now);
      expect(failed).toMatchObject({ status: 'failed', failedStage: 'processing', reason: 'the PDF could not be read', stageDone: ['ingesting'] });
      expect(failed!.leaseOwner).toBeNull();
      expect((await store.get(USER, entry.id))!.contentState).toBe('failed');
    });

    it('retries a failed job from the first not-done stage, not re-running completed ones', async () => {
      const { entry, job } = await entryWithJob();
      const now = '2024-01-01T00:00:00.000Z';
      await store.claimJob('runner-a', now, LEASE_MS);
      await store.completeStage(job.id, 'runner-a', 'ingesting', now);
      await store.completeStage(job.id, 'runner-a', 'processing', now);
      await store.failJob(job.id, 'runner-a', 'metadata', 'registry blew up', now);

      const retried = await store.retryJob(USER, job.id, '2024-01-01T00:05:00.000Z');
      expect(retried).toMatchObject({ status: 'queued', stage: 'metadata', failedStage: null, reason: null, stageDone: ['ingesting', 'processing'] });
      expect((await store.get(USER, entry.id))!.contentState).toBe('processing');
    });

    it('refuses a retry of a job that is not failed, leaving it unchanged', async () => {
      const { job } = await entryWithJob();
      // queued: not retryable.
      expect(await store.retryJob(USER, job.id, '2024-01-01T00:00:00.000Z')).toBeNull();
      expect(await store.getJob(USER, job.id)).toMatchObject({ status: 'queued' });
      // running: still not retryable.
      await store.claimJob('runner-a', '2024-01-01T00:00:00.000Z', LEASE_MS);
      expect(await store.retryJob(USER, job.id, '2024-01-01T00:00:10.000Z')).toBeNull();
      expect(await store.getJob(USER, job.id)).toMatchObject({ status: 'running' });
      // A foreign retry is refused too.
      await store.failJob(job.id, 'runner-a', 'ingesting', 'x', '2024-01-01T00:00:20.000Z');
      expect(await store.retryJob(OTHER, job.id, '2024-01-01T00:00:30.000Z')).toBeNull();
    });

    it('sweeps a stage stalled past 15 minutes to failed "interrupted", keeping results', async () => {
      const { entry, job } = await entryWithJob();
      const start = '2024-01-01T00:00:00.000Z';
      await store.claimJob('runner-a', start, LEASE_MS);
      await store.completeStage(job.id, 'runner-a', 'ingesting', start);
      // 16 minutes later with a still-live lease (long lease), the stage clock is stale.
      await store.renewLease(job.id, 'runner-a', '2024-01-01T00:15:30.000Z', 60 * 60 * 1000);
      const swept = await store.sweepStalled('2024-01-01T00:16:01.000Z');
      expect(swept).toEqual([job.id]);
      const after = await store.getJob(USER, job.id);
      expect(after).toMatchObject({ status: 'failed', reason: 'interrupted', failedStage: 'processing', stageDone: ['ingesting'] });
      expect((await store.get(USER, entry.id))!.contentState).toBe('failed');
    });

    it('sweeps a running job whose lease expired to failed "interrupted"', async () => {
      const { job } = await entryWithJob();
      await store.claimJob('runner-a', '2024-01-01T00:00:00.000Z', LEASE_MS);
      // Lease expired at 00:01:00; sweep a minute later, well inside 15 minutes.
      const swept = await store.sweepStalled('2024-01-01T00:02:00.000Z');
      expect(swept).toEqual([job.id]);
      expect(await store.getJob(USER, job.id)).toMatchObject({ status: 'failed', reason: 'interrupted' });
    });

    it('leaves a healthy running job untouched during a sweep', async () => {
      const { job } = await entryWithJob();
      await store.claimJob('runner-a', '2024-01-01T00:00:00.000Z', LEASE_MS);
      // 30s in, lease still live, stage fresh: nothing to sweep.
      expect(await store.sweepStalled('2024-01-01T00:00:30.000Z')).toEqual([]);
      expect(await store.getJob(USER, job.id)).toMatchObject({ status: 'running' });
    });
  });
});
