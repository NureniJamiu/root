// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { LibraryStore, PaperTextBlock } from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';

/**
 * End-to-end Library_Store lifecycle scenarios. These complement the focused
 * per-method tests in `library-store.test.ts` and the property tests: they walk
 * a Library_Entry through its whole life (create → original → paper text →
 * inclusion → ratings → state changes → delete) and check cross-entry /
 * cross-project interactions, rather than one method at a time.
 */

const USER = 'user-1';
const OTHER = 'user-2';

const block = (page: number, start: number, end: number): PaperTextBlock => ({
  kind: 'paragraph',
  page,
  start,
  end,
  extractable: true,
});

describe('library store lifecycle', () => {
  let db: Database.Database;
  let sql: Sql;
  let blobs: ReturnType<typeof memoryBlobStore>;
  let store: LibraryStore;

  beforeEach(() => {
    db = new Database(':memory:');
    ensureSchema(db);
    sql = sqliteSql(db);
    blobs = memoryBlobStore();
    store = createLibraryStore(sql, blobs);
  });

  describe('full happy path', () => {
    it('walks an entry from creation through delete, asserting state at each stage', async () => {
      const PROJECT = 'p-happy';

      // Stage 1: create a content entry.
      const entry = await store.create(USER, 'pro', {
        origin: 'researcher',
        metadata: { title: 'Grounded theory in practice' },
      });
      expect(entry.contentState).toBe('processing');
      expect(entry.verificationStatus).toBe('pending');
      expect(entry.sourceQuality).toBe('not-assessed');
      expect((await store.canAddContent(USER, 'pro')).count).toBe(1);

      // Stage 2: store the Original_File. Its hash round-trips (Req 5.2, 5.3).
      const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 7, 8, 9, 255, 0]);
      const hash = await store.putOriginal(USER, entry.id, bytes, 'application/pdf');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      const original = await store.readOriginal(USER, entry.id);
      expect(Array.from(original!.bytes)).toEqual(Array.from(bytes));
      expect(original!.sha256).toBe(hash);

      // Stage 3: add Paper_Text v1 (Req 5.4, 5.5).
      const v1 = await store.addPaperTextVersion(USER, entry.id, 'page one text', [block(1, 0, 13)], 1);
      expect(v1!.version).toBe(1);
      expect(await store.latestVersion(USER, entry.id)).toBe(1);

      // Stage 4: include in a project (Req 1.5).
      const inclusion = await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
      expect(inclusion).toMatchObject({
        status: 'accepted',
        origin: 'researcher',
        relevance: 'not-assessed',
      });
      expect(await store.listInclusions(USER, PROJECT)).toHaveLength(1);

      // Stage 5: set quality (per entry) and relevance (per inclusion) (Req 16.1).
      await store.setQuality(USER, entry.id, 'high');
      await store.setRelevance(USER, PROJECT, entry.id, 'moderate');
      expect((await store.get(USER, entry.id))!.sourceQuality).toBe('high');
      expect((await store.getInclusion(USER, PROJECT, entry.id))!.relevance).toBe('moderate');

      // Stage 6: advance verification and content state.
      await store.update(USER, entry.id, { verificationStatus: 'verified', contentState: 'full-text' });
      const advanced = await store.get(USER, entry.id);
      expect(advanced).toMatchObject({ verificationStatus: 'verified', contentState: 'full-text', sourceQuality: 'high' });

      // Confirm the blob store actually holds the original and the paper text body.
      expect(blobs.keys().length).toBeGreaterThanOrEqual(2);

      // Stage 7: hard delete cascades everything (Req 1.8).
      expect(await store.deleteEntry(USER, entry.id)).toBe(true);
      expect(await store.get(USER, entry.id)).toBeNull();
      expect(await store.readOriginal(USER, entry.id)).toBeNull();
      expect(await store.getPaperText(USER, entry.id, 1)).toBeNull();
      expect(await store.getInclusion(USER, PROJECT, entry.id)).toBeNull();
      expect(await store.listInclusions(USER, PROJECT)).toEqual([]);
      expect(blobs.keys()).toEqual([]);
      // The content count is freed again.
      expect((await store.canAddContent(USER, 'pro')).count).toBe(0);
    });
  });

  describe('state transitions', () => {
    it('moves contentState processing → full-text and processing → failed', async () => {
      const ok = await store.create(USER, 'pro', { origin: 'researcher' });
      const bad = await store.create(USER, 'pro', { origin: 'researcher' });

      expect((await store.update(USER, ok.id, { contentState: 'full-text' }))!.contentState).toBe('full-text');
      expect((await store.update(USER, bad.id, { contentState: 'failed' }))!.contentState).toBe('failed');

      // A later read sees the settled states.
      expect((await store.get(USER, ok.id))!.contentState).toBe('full-text');
      expect((await store.get(USER, bad.id))!.contentState).toBe('failed');
    });

    it('moves verificationStatus pending → verified and pending → mismatch', async () => {
      const verified = await store.create(USER, 'pro', { origin: 'researcher' });
      const mismatched = await store.create(USER, 'pro', { origin: 'researcher' });
      expect(verified.verificationStatus).toBe('pending');

      expect((await store.update(USER, verified.id, { verificationStatus: 'verified' }))!.verificationStatus).toBe(
        'verified',
      );
      expect((await store.update(USER, mismatched.id, { verificationStatus: 'mismatch' }))!.verificationStatus).toBe(
        'mismatch',
      );
    });

    it('changes content and verification state independently of inclusion status', async () => {
      const PROJECT = 'p-independent';
      const entry = await store.create(USER, 'pro', { origin: 'researcher' });
      await store.include(USER, PROJECT, entry.id, { status: 'candidate', origin: 'ai' });

      // Changing entry state leaves the inclusion status alone.
      await store.update(USER, entry.id, { contentState: 'full-text', verificationStatus: 'verified' });
      expect((await store.getInclusion(USER, PROJECT, entry.id))!.status).toBe('candidate');

      // Changing inclusion status leaves entry content/verification state alone.
      await store.setInclusionStatus(USER, PROJECT, entry.id, 'accepted');
      const after = await store.get(USER, entry.id);
      expect(after).toMatchObject({ contentState: 'full-text', verificationStatus: 'verified' });
      expect((await store.getInclusion(USER, PROJECT, entry.id))!.status).toBe('accepted');
    });
  });

  describe('multiple entries and projects', () => {
    it('keeps content counts and inclusions isolated across entries and projects', async () => {
      const a = await store.create(USER, 'pro', { origin: 'researcher' });
      const b = await store.create(USER, 'pro', { origin: 'researcher' });
      await store.create(USER, 'pro', { origin: 'import', contentState: 'metadata-only' });

      // Two content entries; the metadata-only one is excluded (Req 1.10).
      expect((await store.canAddContent(USER, 'pro')).count).toBe(2);

      await store.include(USER, 'p-1', a.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-2', a.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-1', b.id, { status: 'candidate', origin: 'ai' });

      expect((await store.listInclusions(USER, 'p-1')).map((i) => i.entryId).sort()).toEqual([a.id, b.id].sort());
      expect((await store.listInclusions(USER, 'p-2')).map((i) => i.entryId)).toEqual([a.id]);
      expect((await store.projectsIncluding(USER, a.id)).map((i) => i.projectId).sort()).toEqual(['p-1', 'p-2']);
      expect((await store.projectsIncluding(USER, b.id)).map((i) => i.projectId)).toEqual(['p-1']);

      // Relevance on one inclusion does not bleed to the entry's other inclusion.
      await store.setRelevance(USER, 'p-1', a.id, 'high');
      expect((await store.getInclusion(USER, 'p-2', a.id))!.relevance).toBe('not-assessed');
    });

    it('a project deletion keeps entries and other projects inclusions', async () => {
      const a = await store.create(USER, 'pro', { origin: 'researcher' });
      const b = await store.create(USER, 'pro', { origin: 'researcher' });
      await store.include(USER, 'p-gone', a.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-gone', b.id, { status: 'accepted', origin: 'researcher' });
      await store.include(USER, 'p-keep', a.id, { status: 'accepted', origin: 'researcher' });

      await sql.batch(store.inclusionRemovalStatements(USER, 'p-gone'));

      // The deleted project's inclusions are gone; the other project's survive (Req 1.6).
      expect(await store.listInclusions(USER, 'p-gone')).toEqual([]);
      expect((await store.listInclusions(USER, 'p-keep')).map((i) => i.entryId)).toEqual([a.id]);
      // Both entries themselves survive.
      expect(await store.get(USER, a.id)).not.toBeNull();
      expect(await store.get(USER, b.id)).not.toBeNull();
    });

    it('deleting one entry leaves another user untouched', async () => {
      const mine = await store.create(USER, 'pro', { origin: 'researcher' });
      const theirs = await store.create(OTHER, 'pro', { origin: 'researcher' });
      await store.include(USER, 'p-mine', mine.id, { status: 'accepted', origin: 'researcher' });
      await store.include(OTHER, 'p-theirs', theirs.id, { status: 'accepted', origin: 'researcher' });

      expect(await store.deleteEntry(USER, mine.id)).toBe(true);

      expect(await store.get(USER, mine.id)).toBeNull();
      expect(await store.get(OTHER, theirs.id)).not.toBeNull();
      expect(await store.getInclusion(OTHER, 'p-theirs', theirs.id)).not.toBeNull();
    });
  });

  describe('re-processing', () => {
    it('adds a new Paper_Text version without disturbing inclusions or the earlier version', async () => {
      const PROJECT = 'p-reprocess';
      const entry = await store.create(USER, 'pro', { origin: 'researcher' });

      await store.addPaperTextVersion(USER, entry.id, 'original extraction', [block(1, 0, 19)], 1);
      await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher', reason: 'core source' });
      await store.setRelevance(USER, PROJECT, entry.id, 'high');
      await store.setQuality(USER, entry.id, 'high');

      const inclusionBefore = await store.getInclusion(USER, PROJECT, entry.id);

      // Re-process: a second version is appended.
      const v2 = await store.addPaperTextVersion(USER, entry.id, 'improved extraction v2', [block(1, 0, 22)], 1);
      expect(v2!.version).toBe(2);
      expect(await store.latestVersion(USER, entry.id)).toBe(2);

      // Earlier version is byte-for-byte unchanged (Req 5.5).
      const v1 = await store.getPaperText(USER, entry.id, 1);
      expect(v1!.fullText).toBe('original extraction');
      expect(v1!.blocks).toEqual([block(1, 0, 19)]);

      // The inclusion, its relevance and the entry's quality are undisturbed.
      const inclusionAfter = await store.getInclusion(USER, PROJECT, entry.id);
      expect(inclusionAfter).toEqual(inclusionBefore);
      expect(inclusionAfter).toMatchObject({ status: 'accepted', relevance: 'high', reason: 'core source' });
      expect((await store.get(USER, entry.id))!.sourceQuality).toBe('high');
      expect(await store.listInclusions(USER, PROJECT)).toHaveLength(1);
    });

    it('re-processing after seeded evidence leaves the evidence rows in place', async () => {
      const entry = await store.create(USER, 'pro', { origin: 'researcher' });
      await store.addPaperTextVersion(USER, entry.id, 'v1 body', [block(1, 0, 7)], 1);

      // Seed an evidence item and its dimension as an earlier stage would.
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO evidence_item (id, entryId, dimensionId, text, itemKind, confidence, reviewStatus, provenance, createdAt, updatedAt) VALUES ('ev-1', ?, 'findings', 'a finding', 'stated', 'supported', 'accepted', '{}', ?, ?)",
      ).run(entry.id, now, now);
      db.prepare("INSERT INTO evidence_dimension (entryId, dimensionId, state) VALUES (?, 'findings', 'found')").run(
        entry.id,
      );

      await store.addPaperTextVersion(USER, entry.id, 'v2 body differs', [block(1, 0, 15)], 1);

      // The earlier version and the evidence rows are untouched by re-processing.
      expect((await store.getPaperText(USER, entry.id, 1))!.fullText).toBe('v1 body');
      const itemCount = (db.prepare("SELECT COUNT(*) AS n FROM evidence_item WHERE entryId = ?").get(entry.id) as {
        n: number;
      }).n;
      expect(itemCount).toBe(1);
    });
  });
});
