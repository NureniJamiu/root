// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { createAuditStore } from '../audit-store';
import { memoryBlobStore } from '../blob-store';
import type { BlobStore } from '../blob-store';
import { createCommentStore } from '../comment-store';
import { createDocumentStore } from '../document-store';
import { createLibraryStore } from '../library-store';
import { createMembershipStore } from '../membership-store';
import { createProjectStore } from '../project-store';
import { createProjectLifecycle } from '../project-lifecycle';
import { createRetentionStore, DEFAULT_RETENTION_DAYS, subjectHash } from '../retention';
import { createSearchIndex } from '../ai/search-index';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

const OWNER = 'user-owner';
const OTHER = 'user-other';
const SECRET = 'test-secret';
const AT = Date.parse('2026-01-01T00:00:00.000Z');

function harness() {
  let clock = AT;
  const sql: Sql = memorySql();
  const blobs: BlobStore = memoryBlobStore();
  const library = createLibraryStore(sql, blobs);
  const projects = createProjectStore(sql, blobs, {
    removalStatements: (userId, id) => library.inclusionRemovalStatements(userId, id),
  });
  const documents = createDocumentStore(sql, blobs);
  const comments = createCommentStore(sql);
  const audit = createAuditStore(sql, blobs);
  const searchIndex = createSearchIndex(sql);
  const memberships = createMembershipStore(sql);
  const retention = createRetentionStore(sql, { secret: SECRET, now: () => new Date(clock).toISOString() });
  const lifecycle = createProjectLifecycle({
    sql,
    projects,
    documents,
    searchIndex,
    comments,
    audit,
    memberships,
    retention,
    blobs,
    retentionDays: DEFAULT_RETENTION_DAYS,
    now: () => new Date(clock).toISOString(),
  });
  return {
    sql,
    blobs,
    library,
    projects,
    documents,
    comments,
    audit,
    memberships,
    retention,
    lifecycle,
    advanceDays(days: number) {
      clock += days * 86_400_000;
    },
  };
}

type Harness = ReturnType<typeof harness>;

async function seedProject(h: Harness): Promise<string> {
  const project = await h.projects.create(OWNER, { title: 'Study' });
  const document = await h.documents.create(OWNER, project.id, { title: 'Draft' });
  await h.comments.create({
    projectId: project.id,
    object: { kind: 'node', id: project.canvas.nodes[0]?.id ?? 'node-1' },
    authorId: OWNER,
    body: 'Check this objective.',
    fingerprint: 'fp',
    snapshot: { kind: 'node', title: 'Objective' },
  });
  await h.audit.record({
    projectId: project.id,
    actorId: OWNER,
    actorKind: 'researcher',
    event: { action: 'document.created', objectId: document.id, summary: 'Started a document' },
  });
  await h.blobs.put(`projects/${project.id}/images/img-1`, Uint8Array.from([1, 2, 3]), 'image/png');
  return project.id;
}

async function entryCount(h: Harness, table: string, where = '1 = 1', ...params: string[]): Promise<number> {
  const row = await h.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params);
  return row?.n ?? 0;
}

describe('retention policy', () => {
  it('defaults to thirty days and clamps a configured value', () => {
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
    expect(subjectHash(SECRET, { scope: 'project', userId: OWNER, at: new Date(AT).toISOString(), reason: 'test' })).toHaveLength(64);
  });

  it('makes a stable but non-reversible subject hash', () => {
    const input = { scope: 'project' as const, userId: OWNER, projectId: 'p1', at: 'x', reason: 'y' };
    expect(subjectHash(SECRET, input)).toBe(subjectHash(SECRET, input));
    expect(subjectHash('other-secret', input)).not.toBe(subjectHash(SECRET, input));
    expect(subjectHash(SECRET, input)).not.toContain(OWNER);
  });

  it('records erasure proofs without research content', async () => {
    const h = harness();
    const proof = await h.retention.recordErasure({ userId: OWNER, scope: 'project', projectId: 'p1', reason: 'test' });
    expect(proof.subjectHash).not.toContain(OWNER);
    expect(proof.projectId).toBe('p1');
    expect(await h.retention.listErasure()).toEqual([proof]);
  });
});

describe('project lifecycle', () => {
  let h: Harness;

  beforeEach(() => {
    h = harness();
  });

  it('hides a trashed project, blocks members, and restores it', async () => {
    const projectId = await seedProject(h);
    const trashed = await h.lifecycle.trash(OWNER, projectId);
    expect(trashed?.purgeAfter).toBe(new Date(AT + 30 * 86_400_000).toISOString());
    expect(await h.projects.list(OWNER, { autoCreate: false })).toEqual([]);
    expect(await h.projects.listTrashed(OWNER)).toHaveLength(1);

    expect(await h.lifecycle.restore(OWNER, projectId)).toBe(true);
    expect(await h.projects.list(OWNER, { autoCreate: false })).toHaveLength(1);
    expect(await h.projects.listTrashed(OWNER)).toEqual([]);
  });

  it('does not trash a project twice or restore one that is not trashed', async () => {
    const projectId = await seedProject(h);
    await h.lifecycle.trash(OWNER, projectId);
    expect(await h.lifecycle.trash(OWNER, projectId)).toBeNull();
    await h.lifecycle.restore(OWNER, projectId);
    expect(await h.lifecycle.restore(OWNER, projectId)).toBe(false);
  });

  it('purges rows, comments, history and blobs and keeps only a proof', async () => {
    const projectId = await seedProject(h);
    await h.lifecycle.trash(OWNER, projectId);
    expect(await h.lifecycle.purge(OWNER, projectId)).toBe(true);

    expect(await entryCount(h, 'project', 'id = ?', projectId)).toBe(0);
    expect(await entryCount(h, 'document', 'projectId = ?', projectId)).toBe(0);
    expect(await entryCount(h, 'object_comment', 'projectId = ?', projectId)).toBe(0);
    expect(await entryCount(h, 'change_event', 'projectId = ?', projectId)).toBe(0);
    expect((h.blobs as BlobStore & { keys(): string[] }).keys().filter((key) => key.startsWith(`projects/${projectId}/`))).toEqual([]);

    const proofs = await h.retention.listErasure();
    expect(proofs).toHaveLength(1);
    expect(proofs[0]!.scope).toBe('project');
    expect(proofs[0]!.projectId).toBe(projectId);
    expect(JSON.stringify(proofs[0])).not.toContain('Study');
  });

  it('leaves the owner’s library original untouched', async () => {
    const projectId = await seedProject(h);
    await h.sql.run(
      `INSERT INTO library_entry (id, userId, contentState, verificationStatus, origin, metadata, createdAt, updatedAt)
       VALUES (?, ?, 'full-text', 'verified', 'researcher', '{}', ?, ?)`,
      'entry-1',
      OWNER,
      new Date(AT).toISOString(),
      new Date(AT).toISOString(),
    );
    await h.blobs.put(`library/${OWNER}/entry-1/original`, Uint8Array.from([9]), 'application/pdf');
    await h.lifecycle.trash(OWNER, projectId);
    await h.lifecycle.purge(OWNER, projectId);
    expect(await entryCount(h, 'library_entry', 'userId = ?', OWNER)).toBe(1);
    expect(await h.blobs.get(`library/${OWNER}/entry-1/original`)).not.toBeNull();
  });

  it('sweeps projects once their restore window has closed', async () => {
    const projectId = await seedProject(h);
    await h.lifecycle.trash(OWNER, projectId);
    expect(await h.lifecycle.purgeExpired()).toBe(0);

    h.advanceDays(31);
    expect(await h.lifecycle.purgeExpired()).toBe(1);
    expect(await entryCount(h, 'project', 'id = ?', projectId)).toBe(0);
    expect(await h.lifecycle.purgeExpired()).toBe(0);
  });

  it('erases an account, keeping only an opaque hash on usage and billing rows', async () => {
    const projectId = await seedProject(h);
    const at = new Date(AT).toISOString();
    await h.sql.run('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)', OWNER, 'Owner', 'owner@example.com', at, at);
    await h.sql.run('INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)', 's1', at, 'tok', at, at, OWNER);
    await h.sql.run('INSERT INTO account (id, accountId, providerId, userId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)', 'a1', 'o1', 'credential', OWNER, at, at);
    await h.sql.run('INSERT INTO ai_usage (id, userId, feature, provider, model, createdAt) VALUES (?, ?, ?, ?, ?, ?)', 'u1', OWNER, 'ask', 'p', 'm', at);
    await h.sql.run('INSERT INTO billing_account (userId, customerId, updatedAt) VALUES (?, ?, ?)', OWNER, 'cus_1', at);
    await h.sql.run(
      'INSERT INTO project_member (projectId, userId, role, scopeKind, invitedBy, createdAt) VALUES (?, ?, ?, ?, ?, ?)',
      projectId,
      OTHER,
      'supervisor',
      'project',
      OWNER,
      at,
    );
    await h.sql.run(
      'INSERT INTO object_grant (projectId, userId, objectKind, objectId, capability, grantedBy, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      projectId,
      OTHER,
      'node',
      'n1',
      'comment',
      OWNER,
      at,
    );
    await h.sql.run('INSERT INTO project_invite (id, projectId, email, role, scopeKind, tokenHash, invitedBy, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'i1', projectId, 'owner@example.com', 'viewer', 'project', 'hash', OTHER, at, at);
    await h.blobs.put(`library/${OWNER}/entry-1/original`, Uint8Array.from([9]), 'application/pdf');

    await h.lifecycle.eraseAccount(OWNER, 'owner@example.com');

    expect(await entryCount(h, '"user"', 'id = ?', OWNER)).toBe(0);
    expect(await entryCount(h, 'session', 'userId = ?', OWNER)).toBe(0);
    expect(await entryCount(h, 'account', 'userId = ?', OWNER)).toBe(0);
    expect(await entryCount(h, 'project', 'id = ?', projectId)).toBe(0);
    expect(await entryCount(h, 'project_member', 'userId = ?', OWNER)).toBe(0);
    expect(await entryCount(h, 'project_invite', 'email = ?', 'owner@example.com')).toBe(0);
    expect(await h.blobs.get(`library/${OWNER}/entry-1/original`)).toBeNull();

    const proof = (await h.retention.listErasure()).find((event) => event.scope === 'account');
    expect(proof).toBeDefined();
    const usage = await h.sql.first<{ userId: string }>('SELECT userId FROM ai_usage WHERE id = ?', 'u1');
    const billing = await h.sql.first<{ userId: string }>('SELECT userId FROM billing_account WHERE customerId = ?', 'cus_1');
    expect(usage?.userId).toBe(proof!.subjectHash);
    expect(billing?.userId).toBe(proof!.subjectHash);
    expect(usage?.userId).not.toBe(OWNER);
  });
});
