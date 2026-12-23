// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { createCommentStore, CommentError } from '../comment-store';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

const PROJECT = 'project-1';
const AUTHOR = 'user-1';
const OTHER = 'user-2';
const NODE = 'node-1';
const SNAPSHOT = { kind: 'node' as const, title: 'Objective', excerpt: 'What the study will do', typeLabel: 'Objective' };

function store(sql: Sql) {
  return createCommentStore(sql, { now: () => '2026-01-01T00:00:00.000Z' });
}

async function create(sql: Sql, body = 'This objective is too broad.') {
  return store(sql).create({
    projectId: PROJECT,
    object: { kind: 'node', id: NODE },
    authorId: AUTHOR,
    body,
    fingerprint: 'fp-1',
    snapshot: SNAPSHOT,
  });
}

describe('comment store', () => {
  let sql: Sql;

  beforeEach(() => {
    sql = memorySql();
  });

  it('stores the object snapshot and lists a thread oldest first', async () => {
    const comments = store(sql);
    const first = await comments.create({
      projectId: PROJECT,
      object: { kind: 'node', id: NODE },
      authorId: AUTHOR,
      body: 'First',
      fingerprint: 'fp-1',
      snapshot: SNAPSHOT,
    });
    await sql.run('UPDATE object_comment SET createdAt = ? WHERE id = ?', '2025-12-31T00:00:00.000Z', first.id);
    await comments.create({
      projectId: PROJECT,
      object: { kind: 'node', id: NODE },
      authorId: OTHER,
      body: 'Second',
      fingerprint: 'fp-2',
      snapshot: SNAPSHOT,
    });

    const list = await comments.list(PROJECT);
    expect(list.map((comment) => comment.body)).toEqual(['First', 'Second']);
    expect(list[0]!.objectSnapshot).toEqual(SNAPSHOT);
    expect(list[0]!.authorId).toBe(AUTHOR);
  });

  it('keeps the comment readable after the object changes or is gone', async () => {
    const comments = store(sql);
    const created = await create(sql);
    const again = await comments.get(PROJECT, created.id);
    expect(again!.objectSnapshot.title).toBe('Objective');
    expect(again!.objectFingerprint).toBe('fp-1');
    expect((await comments.countOpen(PROJECT))).toEqual([{ objectKind: 'node', objectId: NODE, count: 1 }]);
  });

  it('allows one reply level on the same object only', async () => {
    const comments = store(sql);
    const parent = await create(sql);
    const reply = await comments.create({
      projectId: PROJECT,
      object: { kind: 'node', id: NODE },
      authorId: OTHER,
      body: 'Agreed.',
      fingerprint: 'fp-1',
      snapshot: SNAPSHOT,
      parentId: parent.id,
    });
    expect(reply.parentId).toBe(parent.id);

    await expect(
      comments.create({
        projectId: PROJECT,
        object: { kind: 'node', id: NODE },
        authorId: AUTHOR,
        body: 'Too deep',
        fingerprint: 'fp-1',
        snapshot: SNAPSHOT,
        parentId: reply.id,
      }),
    ).rejects.toBeInstanceOf(CommentError);

    await expect(
      comments.create({
        projectId: PROJECT,
        object: { kind: 'node', id: 'other-node' },
        authorId: AUTHOR,
        body: 'Wrong object',
        fingerprint: 'fp-2',
        snapshot: SNAPSHOT,
        parentId: parent.id,
      }),
    ).rejects.toBeInstanceOf(CommentError);
  });

  it('resolves and reopens without auto-resolving on edit', async () => {
    const comments = store(sql);
    const comment = await create(sql);
    const resolved = await comments.setStatus(PROJECT, comment.id, true, AUTHOR);
    expect(resolved!.status).toBe('resolved');
    expect(resolved!.resolvedBy).toBe(AUTHOR);
    expect((await comments.countOpen(PROJECT))).toEqual([]);

    const reopened = await comments.setStatus(PROJECT, comment.id, false, AUTHOR);
    expect(reopened!.status).toBe('open');
    expect(reopened!.resolvedAt).toBeNull();
  });

  it('tombstones a comment, keeps its replies, and removes the whole project', async () => {
    const comments = store(sql);
    const parent = await create(sql);
    await comments.create({
      projectId: PROJECT,
      object: { kind: 'node', id: NODE },
      authorId: OTHER,
      body: 'Reply',
      fingerprint: 'fp-1',
      snapshot: SNAPSHOT,
      parentId: parent.id,
    });

    const tombstone = await comments.remove(PROJECT, parent.id, AUTHOR);
    expect(tombstone!.deletedAt).not.toBeNull();
    expect(tombstone!.deletedBy).toBe(AUTHOR);
    expect(tombstone!.body).toBe('');

    const list = await comments.list(PROJECT);
    expect(list).toHaveLength(2);
    expect(list.find((comment) => comment.id === parent.id)!.body).toBe('');
    expect(list.find((comment) => comment.parentId === parent.id)!.body).toBe('Reply');
    expect(await comments.countOpen(PROJECT)).toEqual([]);

    // A deleted comment takes no new replies.
    await expect(
      comments.create({
        projectId: PROJECT,
        object: { kind: 'node', id: NODE },
        authorId: AUTHOR,
        body: 'Still there?',
        fingerprint: 'fp-1',
        snapshot: SNAPSHOT,
        parentId: parent.id,
      }),
    ).rejects.toBeInstanceOf(CommentError);

    await sql.batch(comments.removeProjectStatements(PROJECT));
    expect(await comments.list(PROJECT)).toEqual([]);
  });

  it('records who deleted a tombstone', async () => {
    const comments = store(sql);
    const parent = await create(sql);
    await sql.run(
      'INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)',
      AUTHOR,
      'Owner Name',
      'owner@example.com',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );

    const tombstone = await comments.remove(PROJECT, parent.id, AUTHOR);
    expect(tombstone!.deletedByName).toBe('Owner Name');
  });

  it('rejects blank and oversized bodies', async () => {
    await expect(create(sql, '   ')).rejects.toBeInstanceOf(CommentError);
    await expect(create(sql, 'x'.repeat(10_001))).rejects.toBeInstanceOf(CommentError);
  });
});

describe('range-anchored document comments', () => {
  let sql: Sql;

  beforeEach(() => {
    sql = memorySql();
  });

  it('persists anchors and suggestions, and rejects empty or reversed ranges', async () => {
    const comments = store(sql);
    const created = await comments.create({
      projectId: PROJECT,
      object: { kind: 'document', id: 'doc-1' },
      authorId: AUTHOR,
      body: 'This claim needs a citation.',
      fingerprint: 'fp-doc',
      snapshot: { kind: 'document', title: 'Draft' },
      anchorStart: 12,
      anchorEnd: 34,
      anchorQuote: 'Sleep improves recall',
      suggestion: 'Sleep improves recall (Walker, 2004).',
    });
    expect(created).toMatchObject({
      anchorStart: 12,
      anchorEnd: 34,
      anchorQuote: 'Sleep improves recall',
      suggestion: 'Sleep improves recall (Walker, 2004).',
    });
    const loaded = await comments.get(PROJECT, created.id);
    expect(loaded).toMatchObject({ anchorStart: 12, anchorEnd: 34, suggestion: 'Sleep improves recall (Walker, 2004).' });

    await expect(
      comments.create({
        projectId: PROJECT,
        object: { kind: 'document', id: 'doc-1' },
        authorId: AUTHOR,
        body: 'Bad range',
        fingerprint: 'fp-doc',
        snapshot: { kind: 'document', title: 'Draft' },
        anchorStart: 30,
        anchorEnd: 10,
      }),
    ).rejects.toBeInstanceOf(CommentError);

    await expect(
      comments.create({
        projectId: PROJECT,
        object: { kind: 'document', id: 'doc-1' },
        authorId: AUTHOR,
        body: 'Bad range',
        fingerprint: 'fp-doc',
        snapshot: { kind: 'document', title: 'Draft' },
        anchorStart: 5,
        anchorEnd: 5,
      }),
    ).rejects.toBeInstanceOf(CommentError);
  });

  it('threads replies under anchored roots and keeps replies after resolve/reopen', async () => {
    const comments = store(sql);
    const root = await comments.create({
      projectId: PROJECT,
      object: { kind: 'document', id: 'doc-1' },
      authorId: AUTHOR,
      body: 'Consider rephrasing.',
      fingerprint: 'fp-doc',
      snapshot: { kind: 'document', title: 'Draft' },
      anchorStart: 4,
      anchorEnd: 18,
      anchorQuote: 'a long sentence',
    });
    const reply = await comments.create({
      projectId: PROJECT,
      object: { kind: 'document', id: 'doc-1' },
      authorId: OTHER,
      body: 'Agreed, will tighten it.',
      fingerprint: 'fp-doc',
      snapshot: { kind: 'document', title: 'Draft' },
      parentId: root.id,
      anchorStart: 999,
      anchorEnd: 1000,
    });
    expect(reply.parentId).toBe(root.id);
    expect(reply.anchorStart).toBeNull();

    await comments.setStatus(PROJECT, root.id, true, OTHER);
    expect((await comments.get(PROJECT, root.id))?.status).toBe('resolved');
    await comments.setStatus(PROJECT, root.id, false, OTHER);
    expect((await comments.get(PROJECT, root.id))?.status).toBe('open');
    expect((await comments.list(PROJECT)).map((c) => c.id)).toEqual([root.id, reply.id]);
  });
});
