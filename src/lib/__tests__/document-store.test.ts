// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createDocumentStore, DocumentError } from '../document-store';
import type { DocumentStore } from '../document-store';
import { createProjectStore } from '../project-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';

const USER = 'user-1';
const OTHER = 'user-2';
const IDEA_A = '11111111-1111-4111-8111-111111111111';
const IDEA_B = '22222222-2222-4222-8222-222222222222';

function doc(...content: unknown[]) {
  return { type: 'doc', content };
}
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string, marks?: unknown[]) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
const cite = (id: string, label = 'Idea') => ({ type: 'ideaRef', attrs: { id, label } });
const card = (nodeId: string) => ({ type: 'ideaCard', attrs: { nodeId, label: 'Card' } });

async function errorOf(fn: () => Promise<unknown>): Promise<DocumentError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof DocumentError) return err;
    throw err;
  }
  throw new Error('expected a DocumentError');
}

describe('document store', () => {
  let db: Database.Database;
  let sql: Sql;
  let store: DocumentStore;
  let projectId: string;

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    sql = sqliteSql(db);
    projectId = (await createProjectStore(sql).create(USER, { title: 'Research' })).id;
    store = createDocumentStore(sql);
  });

  it('creates, lists, reads and saves a document', async () => {
    const created = await store.create(USER, projectId, { title: '  Draft  ', content: doc(p(text('Hello world'))) });
    expect(created.title).toBe('Draft');
    expect(created.revision).toBe(1);
    expect(created.wordCount).toBe(2);
    expect((await store.list(USER, projectId)).map((d) => d.id)).toEqual([created.id]);

    const saved = await store.update(USER, projectId, created.id, {
      title: 'Final',
      content: doc(p(text('Three words here'))),
      baseRevision: 1,
    });
    expect(saved.revision).toBe(2);
    expect(saved.wordCount).toBe(3);
    const read = await store.get(USER, projectId, created.id);
    expect(read?.title).toBe('Final');
    expect(JSON.stringify(read?.content)).toContain('Three words here');
  });

  it('gives an empty document and a default title when none are sent', async () => {
    const created = await store.create(USER, projectId, {});
    expect(created.title).toBe('Untitled document');
    expect(created.content.type).toBe('doc');
  });

  it('keeps other users out of the project and its documents', async () => {
    const created = await store.create(USER, projectId, {});
    expect((await errorOf(() => store.list(OTHER, projectId))).status).toBe(404);
    expect((await errorOf(() => store.get(OTHER, projectId, created.id))).status).toBe(404);
    expect((await errorOf(() => store.create(OTHER, projectId, {}))).status).toBe(404);
    expect((await errorOf(() => store.update(OTHER, projectId, created.id, { title: 'x', baseRevision: 1 }))).status).toBe(404);
    expect((await errorOf(() => store.remove(OTHER, projectId, created.id))).status).toBe(404);
    expect(await store.get(USER, projectId, created.id)).not.toBeNull();
  });

  it('refuses a save based on an old revision and returns the stored version', async () => {
    const created = await store.create(USER, projectId, { content: doc(p(text('v1'))) });
    await store.update(USER, projectId, created.id, { content: doc(p(text('v2 from tab A'))), baseRevision: 1 });
    const conflict = await errorOf(() =>
      store.update(USER, projectId, created.id, { content: doc(p(text('v2 from tab B'))), baseRevision: 1 }),
    );
    expect(conflict.status).toBe(409);
    expect(conflict.current?.revision).toBe(2);
    expect(JSON.stringify(conflict.current?.content)).toContain('tab A');
  });

  it('rejects content that does not fit the schema', async () => {
    expect((await errorOf(() => store.create(USER, projectId, { content: { type: 'paragraph' } }))).status).toBe(400);
    expect((await errorOf(() => store.create(USER, projectId, { content: doc({ type: 'script', text: 'x' }) }))).status).toBe(400);
    expect((await errorOf(() => store.create(USER, projectId, { content: doc(text('loose text at the top')) }))).status).toBe(400);
  });

  it('drops unsafe links and foreign images before saving', async () => {
    const created = await store.create(USER, projectId, {
      content: doc(
        p(text('bad', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
        p(text('good', [{ type: 'link', attrs: { href: 'https://example.com' } }])),
        { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
        { type: 'image', attrs: { src: `/api/projects/${projectId}/assets/abc` } },
        { type: 'image', attrs: { src: '/api/projects/someone-else/assets/abc' } },
      ),
    });
    const json = JSON.stringify(created.content);
    expect(json).not.toContain('javascript:');
    expect(json).toContain('https://example.com');
    expect(json).not.toContain('data:image');
    expect(json).toContain(`/api/projects/${projectId}/assets/abc`);
    expect(json).not.toContain('someone-else');
  });

  it('rejects a document over the size limit', async () => {
    const big = doc(p(text('x'.repeat(2 * 1024 * 1024 + 10))));
    expect((await errorOf(() => store.create(USER, projectId, { content: big }))).status).toBe(413);
  });

  it('tracks which ideas each document cites, through saves and deletes', async () => {
    const one = await store.create(USER, projectId, { content: doc(p(text('See '), cite(IDEA_A)), card(IDEA_B)) });
    const two = await store.create(USER, projectId, { content: doc(p(cite(IDEA_A), cite(IDEA_A))) });
    expect(await store.backlinks(USER, projectId)).toEqual({ [IDEA_A]: expect.arrayContaining([one.id, two.id]), [IDEA_B]: [one.id] });

    await store.update(USER, projectId, one.id, { content: doc(p(text('No more citations'))), baseRevision: 1 });
    expect(await store.backlinks(USER, projectId)).toEqual({ [IDEA_A]: [two.id] });

    expect(await store.remove(USER, projectId, two.id)).toBe(true);
    expect(await store.backlinks(USER, projectId)).toEqual({});
  });

  it('stores images for the project owner only', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const asset = await store.putAsset(USER, projectId, 'image/png', bytes);
    expect(asset.url).toBe(`/api/projects/${projectId}/assets/${asset.id}`);
    expect((await store.getAsset(USER, projectId, asset.id))?.mime).toBe('image/png');
    expect(await store.getAsset(OTHER, projectId, asset.id)).toBeNull();
    expect((await errorOf(() => store.putAsset(USER, projectId, 'image/svg+xml', bytes))).status).toBe(400);
    expect((await errorOf(() => store.putAsset(USER, projectId, 'image/png', Buffer.alloc(0)))).status).toBe(400);
    expect((await errorOf(() => store.putAsset(USER, projectId, 'image/png', Buffer.alloc(5 * 1024 * 1024 + 1)))).status).toBe(413);
  });

  it('removes everything of a project when it is deleted', async () => {
    await store.create(USER, projectId, { content: doc(p(cite(IDEA_A))) });
    await store.putAsset(USER, projectId, 'image/png', Buffer.from([1]));
    await sql.batch(store.removeProjectStatements(projectId));
    expect(await store.list(USER, projectId)).toEqual([]);
    expect(await store.backlinks(USER, projectId)).toEqual({});
    expect((db.prepare('SELECT COUNT(*) AS n FROM project_asset').get() as { n: number }).n).toBe(0);
  });

  it('refuses a save that lost a race, without touching the stored links', async () => {
    const created = await store.create(USER, projectId, { content: doc(p(cite(IDEA_A))) });
    // Another tab saves between this save's read and its write.
    const realFirst = sql.first.bind(sql);
    let raced = false;
    sql.first = (async (query: string, ...params: never[]) => {
      const row = await realFirst(query, ...params);
      if (!raced && query.startsWith('SELECT id, projectId')) {
        raced = true;
        db.prepare('UPDATE document SET revision = 2 WHERE id = ?').run(created.id);
      }
      return row;
    }) as Sql['first'];
    const lost = await errorOf(() =>
      store.update(USER, projectId, created.id, { content: doc(p(cite(IDEA_B))), baseRevision: 1 }),
    );
    expect(lost.status).toBe(409);
    expect(lost.current?.revision).toBe(2);
    expect(await store.backlinks(USER, projectId)).toEqual({ [IDEA_A]: [created.id] });
  });

  describe('images in blob storage (R2 on Workers)', () => {
    it('keeps the bytes in blob storage and only the type in the database', async () => {
      const blobs = memoryBlobStore();
      store = createDocumentStore(sql, blobs);
      const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
      const asset = await store.putAsset(USER, projectId, 'image/png', bytes);

      expect(blobs.keys()).toEqual([`projects/${projectId}/assets/${asset.id}`]);
      const row = db.prepare('SELECT length(bytes) AS n FROM project_asset WHERE id = ?').get(asset.id) as { n: number };
      expect(row.n).toBe(0);
      expect(await store.getAsset(USER, projectId, asset.id)).toEqual({ mime: 'image/png', bytes });
      expect(await store.getAsset(OTHER, projectId, asset.id)).toBeNull();

      await store.removeProjectBlobs(projectId);
      expect(blobs.keys()).toEqual([]);
    });
  });

  it('persists structured chapters and anchored regions, indexes projectRegions, and guards against v1 downgrade', async () => {
    const headingId = 'sec-ch1';
    const content = doc(
      { type: 'heading', attrs: { level: 1, id: headingId }, content: [text('Chapter 1: Introduction')] },
      { type: 'paragraph', attrs: { id: 'p-1' }, content: [text('Initial generated prose '), cite(IDEA_A)] },
    );
    const { computeRegionProseHash } = await import('../../editor/structure');
    const baseline = computeRegionProseHash(content as JSONContent, {
      headingBlockId: headingId,
      blockIds: [headingId, 'p-1'],
    });
    const created = await store.create(USER, projectId, {
      title: 'Thesis',
      content,
      structure: {
        kind: 'academic',
        templateId: 'dissertation',
        sections: [
          {
            id: 'ch1',
            kind: 'chapter',
            slot: 'introduction',
            number: 'Chapter 1',
            title: 'Introduction',
            required: true,
            headingBlockId: headingId,
          },
        ],
        regions: [
          {
            id: 'reg-1',
            sectionId: 'ch1',
            headingBlockId: headingId,
            blockIds: [headingId, 'p-1'],
            sourceNodeIds: [IDEA_A],
            sourceLibraryEntryIds: [],
            nodeSnapshots: { [IDEA_A]: { fingerprint: 'fp-a1', updatedAt: '2026-01-01T00:00:00.000Z' } },
            proseBaselineHash: baseline,
            ownership: 'generated',
            origin: 'ai',
            syncedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        formattingProfileId: null,
      },
    });

    expect(created.schemaVersion).toBe(2);
    expect(created.structure.regions[0]?.ownership).toBe('generated');
    expect(await store.projectRegions(USER, projectId)).toEqual([
      {
        documentId: created.id,
        regionId: 'reg-1',
        nodeId: IDEA_A,
        headingBlockId: headingId,
        nodeFingerprint: 'fp-a1',
        ownership: 'generated',
      },
    ]);

    const downgrade = await errorOf(() =>
      store.update(USER, projectId, created.id, {
        title: 'Stale tab',
        schemaVersion: 1,
        baseRevision: 1,
      }),
    );
    expect(downgrade.status).toBe(409);

    const editedContent = doc(
      { type: 'heading', attrs: { level: 1, id: headingId }, content: [text('Chapter 1: Introduction')] },
      { type: 'paragraph', attrs: { id: 'p-1' }, content: [text('Hand-refined academic prose '), cite(IDEA_A)] },
    );
    await store.update(USER, projectId, created.id, {
      content: editedContent,
      baseRevision: 1,
    });
    const reloaded = await store.get(USER, projectId, created.id);
    expect(reloaded?.structure.regions[0]?.ownership).toBe('researcher-owned');
    expect((await store.projectRegions(USER, projectId))[0]?.ownership).toBe('researcher-owned');
  });
});

describe('document version history', () => {
  let db: Database.Database;
  let store: DocumentStore;
  let projectId: string;

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    const sql = sqliteSql(db);
    projectId = (await createProjectStore(sql).create(USER, { title: 'Research' })).id;
    store = createDocumentStore(sql);
  });

  it('snapshots meaningful saves, lists them newest first, and diffs versions', async () => {
    const created = await store.create(USER, projectId, {
      title: 'First',
      content: doc(p(text('Opening paragraph'))),
    });
    expect(await store.listVersions(USER, projectId, created.id)).toMatchObject([
      { version: 1, title: 'First', summary: 'Initial version', authorId: USER, restoredFromVersion: null },
    ]);

    // A save that changes nothing does not add a version.
    await store.update(USER, projectId, created.id, { title: 'First', baseRevision: 1 });
    expect(await store.listVersions(USER, projectId, created.id)).toHaveLength(1);

    await store.update(USER, projectId, created.id, {
      title: 'Second',
      content: doc(p(text('Opening paragraph')), p(text('A new conclusion'))),
      baseRevision: 2,
    });
    const versions = await store.listVersions(USER, projectId, created.id);
    expect(versions.map((v) => v.version)).toEqual([2, 1]);
    expect(versions[0]).toMatchObject({ title: 'Second', wordCount: 5, summary: 'Document saved' });

    const diff = await store.diffVersions(USER, projectId, created.id, 1, 2);
    expect(diff.fromVersion).toBe(1);
    expect(diff.toVersion).toBe(2);
    expect(diff.added).toBe(1);
    expect(diff.lines).toContainEqual({ kind: 'same', text: 'Opening paragraph' });
    expect(diff.lines).toContainEqual({ kind: 'added', text: 'A new conclusion' });
  });

  it('restores by appending a new revision and never overwrites history', async () => {
    const created = await store.create(USER, projectId, {
      title: 'Original',
      content: doc(p(text('Version one text'))),
    });
    await store.update(USER, projectId, created.id, {
      title: 'Changed',
      content: doc(p(text('Version two text'))),
      baseRevision: 1,
    });
    const before = await store.listVersions(USER, projectId, created.id);
    expect(before.map((v) => v.version)).toEqual([2, 1]);

    const restored = await store.restoreVersion(USER, projectId, created.id, 1, { baseRevision: 2 });
    expect(restored.revision).toBe(3);
    expect(restored.title).toBe('Original');
    expect(JSON.stringify(restored.content)).toContain('Version one text');

    const after = await store.listVersions(USER, projectId, created.id);
    expect(after.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(after[0]).toMatchObject({
      title: 'Original',
      summary: 'Restored from version 1',
      restoredFromVersion: 1,
    });
    expect(after.find((v) => v.version === 2)?.title).toBe('Changed');
    expect((await store.getVersion(USER, projectId, created.id, 2))?.title).toBe('Changed');

    // Restoring again with a stale revision is refused, and does not touch history.
    const conflict = await errorOf(() =>
      store.restoreVersion(USER, projectId, created.id, 2, { baseRevision: 2 }),
    );
    expect(conflict.status).toBe(409);
    expect(await store.listVersions(USER, projectId, created.id)).toHaveLength(3);
  });

  it('keeps version history private to the project and removes it with the document', async () => {
    const created = await store.create(USER, projectId, { content: doc(p(text('Private'))) });
    await expect(store.listVersions(OTHER, projectId, created.id)).rejects.toMatchObject({ status: 404 });
    await expect(store.getVersion(OTHER, projectId, created.id, 1)).rejects.toMatchObject({ status: 404 });
    await store.remove(USER, projectId, created.id);
    expect((db.prepare('SELECT COUNT(*) AS n FROM document_version WHERE documentId = ?').get(created.id) as { n: number }).n).toBe(0);
  });
});
