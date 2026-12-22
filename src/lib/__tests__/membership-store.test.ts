// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { resolveAccess } from '../access';
import { createMembershipStore, hashInviteToken, MembershipError } from '../membership-store';
import type { MembershipStore } from '../membership-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';
import Database from 'better-sqlite3';

const OWNER = 'owner-1';
const SUPERVISOR = 'supervisor-1';
const STRANGER = 'stranger-1';
const PROJECT = 'project-1';
const NOW = '2026-01-01T00:00:00.000Z';

function sqlite(): { sql: Sql; db: Database.Database } {
  const db = new Database(':memory:');
  ensureSchema(db);
  return { sql: sqliteSql(db), db };
}

function addUser(sql: Sql, id: string, email: string, name = id): Promise<unknown> {
  return sql.run(
    `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
     VALUES (?, ?, ?, 0, ?, ?)`,
    id,
    name,
    email,
    NOW,
    NOW,
  );
}

async function seed(sql: Sql): Promise<void> {
  await addUser(sql, OWNER, 'owner@example.com', 'Owner');
  await addUser(sql, SUPERVISOR, 'supervisor@example.com', 'Supervisor');
  await addUser(sql, STRANGER, 'stranger@example.com', 'Stranger');
  await sql.run(
    `INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt)
     VALUES (?, ?, 'Dissertation', '{}', 0, ?, ?)`,
    PROJECT,
    OWNER,
    NOW,
    NOW,
  );
}

describe('membership store', () => {
  let sql: Sql;
  let store: MembershipStore;

  beforeEach(async () => {
    ({ sql } = sqlite());
    await seed(sql);
    store = createMembershipStore(sql, { now: () => NOW });
  });

  it('stores only a hash of the invitation token', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'Supervisor@Example.com',
      role: 'supervisor',
      invitedBy: OWNER,
    });

    expect(created.invite.email).toBe('supervisor@example.com');
    expect(created.token).toHaveLength(64);
    expect(created.url).toContain('/invite?token=');
    const row = await sql.first<{ tokenHash: string }>('SELECT tokenHash FROM project_invite WHERE id = ?', created.invite.id);
    expect(row!.tokenHash).toBe(hashInviteToken(created.token));
    expect(row!.tokenHash).not.toBe(created.token);
  });

  it('accepts an invitation for the matching address and lists the shared project', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      invitedBy: OWNER,
    });

    const accepted = await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'Supervisor@Example.com' });
    expect(accepted).toEqual({ ok: true, projectId: PROJECT, role: 'supervisor' });

    expect(await store.listSharedProjects(SUPERVISOR)).toEqual([
      { id: PROJECT, title: 'Dissertation', nodeCount: 0, updatedAt: NOW, role: 'supervisor', scopeKind: 'project' },
    ]);
    const members = await store.listMembers(PROJECT);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ userId: SUPERVISOR, email: 'supervisor@example.com', role: 'supervisor' });

    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access?.role).toBe('supervisor');
  });

  it('refuses an invitation accepted by a different account', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      invitedBy: OWNER,
    });
    expect(await store.acceptInvite(created.token, { id: STRANGER, email: 'stranger@example.com' })).toEqual({
      ok: false,
      reason: 'email-mismatch',
    });
    expect(await store.listMembers(PROJECT)).toHaveLength(0);
  });

  it('refuses a reused, revoked or expired token', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      invitedBy: OWNER,
    });
    expect((await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' })).ok).toBe(true);
    expect(await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' })).toEqual({
      ok: false,
      reason: 'invalid',
    });

    const second = await store.createInvite({
      projectId: PROJECT,
      email: 'stranger@example.com',
      role: 'viewer',
      invitedBy: OWNER,
    });
    expect(await store.revokeInvite(PROJECT, second.invite.id)).toBe(true);
    expect(await store.acceptInvite(second.token, { id: STRANGER, email: 'stranger@example.com' })).toEqual({
      ok: false,
      reason: 'revoked',
    });

    const later = createMembershipStore(sql, {
      now: () => new Date(Date.parse(NOW) + 8 * 24 * 60 * 60 * 1000).toISOString(),
    });
    // The third invitation is created at the later clock, then read before it expires.
    const third = await later.createInvite({
      projectId: PROJECT,
      email: 'later@example.com',
      role: 'viewer',
      invitedBy: OWNER,
    });
    await addUser(sql, 'later-1', 'later@example.com');
    const after = createMembershipStore(sql, {
      now: () => new Date(Date.parse(third.invite.expiresAt) + 1).toISOString(),
    });
    expect(await after.acceptInvite(third.token, { id: 'later-1', email: 'later@example.com' })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('creates object grants when an object-scoped invitation is accepted', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      scopeKind: 'objects',
      scope: [{ objectKind: 'node', objectId: 'objective-1', capability: 'comment' }],
      invitedBy: OWNER,
    });
    await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' });

    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access!.scopeKind).toBe('objects');
    expect(access!.can('comment', { kind: 'node', id: 'objective-1' })).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'finding-1' })).toBe(false);
  });


  it('accepts an editor invitation and stores per-document edit grants', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'editor',
      scopeKind: 'objects',
      scope: [{ objectKind: 'document', objectId: 'doc-1', capability: 'edit' }],
      invitedBy: OWNER,
    });
    const accepted = await store.acceptInvite(created.token, {
      id: SUPERVISOR,
      email: 'supervisor@example.com',
    });
    expect(accepted).toEqual({ ok: true, projectId: PROJECT, role: 'editor' });

    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access!.role).toBe('editor');
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('edit', { kind: 'document', id: 'doc-2' })).toBe(false);

    const grants = await store.listGrants(PROJECT);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      userId: SUPERVISOR,
      objectKind: 'document',
      objectId: 'doc-1',
      capability: 'edit',
    });
  });

  it('changes a member role and records the previous role', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'reviewer',
      invitedBy: OWNER,
    });
    await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' });

    await expect(store.updateMemberRole(PROJECT, SUPERVISOR, 'editor')).resolves.toEqual({
      userId: SUPERVISOR,
      role: 'editor',
      previousRole: 'reviewer',
    });
    expect((await resolveAccess(sql, SUPERVISOR, PROJECT))!.can('edit')).toBe(true);

    await expect(store.updateMemberRole(PROJECT, 'missing', 'viewer')).resolves.toBeNull();
    await expect(
      store.updateMemberRole(PROJECT, SUPERVISOR, 'owner' as never),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('rejects malformed grants, non-member grants and edit grants on non-documents', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'editor',
      scopeKind: 'objects',
      scope: [{ objectKind: 'node', objectId: 'node-1', capability: 'view' }],
      invitedBy: OWNER,
    });
    await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' });

    await expect(
      store.replaceGrants({
        projectId: PROJECT,
        userId: SUPERVISOR,
        grants: [{ objectKind: 'node', objectId: 'node-1', capability: 'edit' }],
        grantedBy: OWNER,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      store.replaceGrants({
        projectId: PROJECT,
        userId: STRANGER,
        grants: [{ objectKind: 'document', objectId: 'doc-1', capability: 'view' }],
        grantedBy: OWNER,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'not-found' });

    await store.replaceGrants({
      projectId: PROJECT,
      userId: SUPERVISOR,
      grants: [{ objectKind: 'document', objectId: 'doc-1', capability: 'edit' }],
      grantedBy: OWNER,
    });
    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(true);

    // Replacing grants removes the ones left out.
    await store.replaceGrants({
      projectId: PROJECT,
      userId: SUPERVISOR,
      grants: [{ objectKind: 'document', objectId: 'doc-2', capability: 'view' }],
      grantedBy: OWNER,
    });
    const after = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(after!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(false);
    expect(after!.grants).toEqual([
      { objectKind: 'document', objectId: 'doc-2', capability: 'view' },
    ]);
  });

  it('refuses to create an invitation with an unknown role', async () => {
    await expect(
      store.createInvite({
        projectId: PROJECT,
        email: 'supervisor@example.com',
        role: 'owner' as never,
        invitedBy: OWNER,
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('rejects a duplicate or malformed invitation', async () => {
    await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      invitedBy: OWNER,
    });
    await expect(
      store.createInvite({
        projectId: PROJECT,
        email: 'supervisor@example.com',
        role: 'supervisor',
        invitedBy: OWNER,
      }),
    ).rejects.toBeInstanceOf(MembershipError);
    await expect(
      store.createInvite({ projectId: PROJECT, email: 'not-an-email', role: 'supervisor', invitedBy: OWNER }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('removes a member and their grants', async () => {
    const created = await store.createInvite({
      projectId: PROJECT,
      email: 'supervisor@example.com',
      role: 'supervisor',
      scopeKind: 'objects',
      scope: [{ objectKind: 'node', objectId: 'objective-1', capability: 'comment' }],
      invitedBy: OWNER,
    });
    await store.acceptInvite(created.token, { id: SUPERVISOR, email: 'supervisor@example.com' });

    expect(await store.removeMember(PROJECT, SUPERVISOR)).toBe(true);
    expect(await store.listSharedProjects(SUPERVISOR)).toEqual([]);
    expect(await resolveAccess(sql, SUPERVISOR, PROJECT)).toBeNull();
    expect(await sql.first('SELECT 1 FROM object_grant WHERE projectId = ? AND userId = ?', PROJECT, SUPERVISOR)).toBeNull();
  });
});
