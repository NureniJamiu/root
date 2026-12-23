// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { stableHash } from '../../editor/structure';
import { createDocumentStore } from '../document-store';
import { createProjectStore } from '../project-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import { createSubmissionStore, SubmissionError } from '../submission-store';
import type { SubmissionStore } from '../submission-store';

const USER = 'user-1';
const OTHER = 'user-2';

describe('submission package store', () => {
  let store: SubmissionStore;
  let documents: ReturnType<typeof createDocumentStore>;
  let projectId: string;
  let documentId: string;

  beforeEach(async () => {
    const db = new Database(':memory:');
    ensureSchema(db);
    const sql = sqliteSql(db);
    projectId = (await createProjectStore(sql).create(USER, { title: 'Dissertation' })).id;
    documents = createDocumentStore(sql);
    const document = await documents.create(USER, projectId, {
      title: 'Sleep and learning',
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First version.' }] }],
      },
    });
    documentId = document.id;
    store = createSubmissionStore(sql);
  });

  it('records monotonically versioned packages tied to the document state', async () => {
    const doc = await documents.get(USER, projectId, documentId);
    expect(doc).not.toBeNull();
    const hash = stableHash(JSON.stringify(doc!.content));

    const first = await store.create(USER, projectId, documentId, {
      venue: 'Journal of Sleep Research',
      keywords: ['sleep', 'memory'],
    });
    expect(first.version).toBe(1);
    expect(first.documentRevision).toBe(doc!.revision);
    expect(first.contentHash).toBe(hash);
    expect(first.anonymised).toBe(true);
    expect(first.keywords).toEqual(['sleep', 'memory']);

    // A later save is refused when the client prepared against the old state.
    await documents.update(USER, projectId, documentId, {
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second version.' }] }],
      },
      baseRevision: doc!.revision,
    });
    await expect(
      store.create(USER, projectId, documentId, {
        venue: 'Journal of Sleep Research',
        expectedContentHash: hash,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });

    const second = await store.create(USER, projectId, documentId, {
      venue: 'Journal of Sleep Research',
      anonymised: true,
    });
    expect(second.version).toBe(2);
    expect(second.documentRevision).toBe(doc!.revision + 1);
    expect(second.contentHash).not.toBe(hash);

    const list = await store.list(USER, projectId, documentId);
    expect(list.map((item) => item.version)).toEqual([2, 1]);

    const detail = await store.get(USER, projectId, documentId, first.id);
    expect(detail?.snapshot).toEqual(doc!.content);
  });

  it('validates ownership, venue and formatting profile references', async () => {
    await expect(store.list(OTHER, projectId, documentId)).rejects.toBeInstanceOf(SubmissionError);
    await expect(
      store.create(USER, projectId, documentId, { venue: '   ' }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid' });
    await expect(
      store.create(USER, projectId, documentId, {
        venue: 'Journal',
        formattingProfileId: '00000000-0000-4000-8000-000000000099',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid' });
    await expect(
      store.create(USER, projectId, '00000000-0000-4000-8000-000000000099', { venue: 'Journal' }),
    ).rejects.toMatchObject({ status: 404, code: 'not-found' });
  });
});
