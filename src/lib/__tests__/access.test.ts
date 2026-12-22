// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { resolveAccess } from '../access';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

const OWNER = 'owner-1';
const SUPERVISOR = 'supervisor-1';
const VIEWER = 'viewer-1';
const STRANGER = 'stranger-1';
const PROJECT = 'project-1';
const NOW = '2026-01-01T00:00:00.000Z';

async function seedProject(sql: Sql, deletedAt: string | null = null): Promise<void> {
  await sql.run(
    `INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt, deletedAt)
     VALUES (?, ?, 'Dissertation', '{}', 0, ?, ?, ?)`,
    PROJECT,
    OWNER,
    NOW,
    NOW,
    deletedAt,
  );
}

async function addMember(
  sql: Sql,
  userId: string,
  role: 'editor' | 'reviewer' | 'supervisor' | 'viewer',
  scopeKind: 'project' | 'objects' = 'project',
): Promise<void> {
  await sql.run(
    `INSERT INTO project_member (projectId, userId, role, scopeKind, invitedBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?)`,
    PROJECT,
    userId,
    role,
    scopeKind,
    OWNER,
    NOW,
  );
}

async function addGrant(
  sql: Sql,
  userId: string,
  objectId: string,
  capability: 'view' | 'comment' | 'edit' = 'comment',
  objectKind: 'node' | 'document' | 'library-entry' = 'node',
): Promise<void> {
  await sql.run(
    `INSERT INTO object_grant (projectId, userId, objectKind, objectId, capability, grantedBy, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    PROJECT,
    userId,
    objectKind,
    objectId,
    capability,
    OWNER,
    NOW,
  );
}

describe('resolveAccess', () => {
  let sql: Sql;

  beforeEach(async () => {
    sql = memorySql();
    await seedProject(sql);
  });

  it('gives the implicit owner every capability', async () => {
    const access = await resolveAccess(sql, OWNER, PROJECT);
    expect(access).not.toBeNull();
    expect(access!.role).toBe('owner');
    expect(access!.deleted).toBe(false);
    for (const capability of ['view', 'comment', 'edit', 'manage'] as const) {
      expect(access!.can(capability), capability).toBe(true);
    }
  });

  it('gives a project-scoped supervisor view and comment, never edit or manage', async () => {
    await addMember(sql, SUPERVISOR, 'supervisor');
    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access).not.toBeNull();
    expect(access!.role).toBe('supervisor');
    expect(access!.scopeKind).toBe('project');
    expect(access!.can('view')).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'node-1' })).toBe(true);
    expect(access!.can('comment')).toBe(true);
    expect(access!.can('edit')).toBe(false);
    expect(access!.can('manage')).toBe(false);
  });


  it('gives a project-scoped editor view, comment and edit, never manage', async () => {
    await addMember(sql, 'editor-1', 'editor');
    const access = await resolveAccess(sql, 'editor-1', PROJECT);
    expect(access).not.toBeNull();
    expect(access!.role).toBe('editor');
    expect(access!.can('view')).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'node-1' })).toBe(true);
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('edit')).toBe(true);
    expect(access!.can('manage')).toBe(false);
  });

  it('treats reviewer and legacy supervisor as equivalent comment-only roles', async () => {
    await addMember(sql, 'reviewer-1', 'reviewer');
    const reviewer = await resolveAccess(sql, 'reviewer-1', PROJECT);
    expect(reviewer!.role).toBe('reviewer');
    expect(reviewer!.can('comment', { kind: 'node', id: 'node-1' })).toBe(true);
    expect(reviewer!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(false);
    expect(reviewer!.can('edit')).toBe(false);
    expect(reviewer!.can('manage')).toBe(false);

    await addMember(sql, 'supervisor-1', 'supervisor');
    const supervisor = await resolveAccess(sql, 'supervisor-1', PROJECT);
    expect(supervisor!.role).toBe('supervisor');
    expect(supervisor!.can('comment', { kind: 'node', id: 'node-1' })).toBe(true);
    expect(supervisor!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(false);
  });

  it('lets an object-scoped editor edit and comment only on granted documents', async () => {
    await addMember(sql, 'editor-1', 'editor', 'objects');
    await addGrant(sql, 'editor-1', 'doc-1', 'edit', 'document');
    await addGrant(sql, 'editor-1', 'objective-1', 'comment', 'node');
    const access = await resolveAccess(sql, 'editor-1', PROJECT);
    expect(access!.scopeKind).toBe('objects');
    expect(access!.grants).toHaveLength(2);
    expect(access!.can('view')).toBe(true);
    // An edit grant is enough to edit and comment on that document.
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('comment', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('edit', { kind: 'document', id: 'doc-2' })).toBe(false);
    expect(access!.can('edit', { kind: 'node', id: 'objective-1' })).toBe(false);
    expect(access!.can('comment', { kind: 'node', id: 'objective-1' })).toBe(true);
    expect(access!.can('edit')).toBe(false);
    expect(access!.can('comment')).toBe(false);
    expect(access!.can('manage')).toBe(false);
  });

  it('does not let a comment grant become an edit grant', async () => {
    await addMember(sql, 'editor-1', 'editor', 'objects');
    await addGrant(sql, 'editor-1', 'doc-1', 'comment', 'document');
    const access = await resolveAccess(sql, 'editor-1', PROJECT);
    expect(access!.can('comment', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(false);
  });

  it('keeps viewer read-only even when an edit grant exists', async () => {
    await addMember(sql, VIEWER, 'viewer', 'objects');
    await addGrant(sql, VIEWER, 'doc-1', 'edit', 'document');
    const access = await resolveAccess(sql, VIEWER, PROJECT);
    expect(access!.can('view')).toBe(true);
    expect(access!.can('comment', { kind: 'document', id: 'doc-1' })).toBe(false);
    expect(access!.can('edit', { kind: 'document', id: 'doc-1' })).toBe(false);
    expect(access!.can('manage')).toBe(false);
  });

  it('gives a viewer read-only access', async () => {
    await addMember(sql, VIEWER, 'viewer');
    const access = await resolveAccess(sql, VIEWER, PROJECT);
    expect(access).not.toBeNull();
    expect(access!.can('view')).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'node-1' })).toBe(false);
    expect(access!.can('edit')).toBe(false);
    expect(access!.can('manage')).toBe(false);
  });

  it('scopes a supervisor to the granted objects only', async () => {
    await addMember(sql, SUPERVISOR, 'supervisor', 'objects');
    await addGrant(sql, SUPERVISOR, 'objective-1');
    await addGrant(sql, SUPERVISOR, 'doc-1', 'comment', 'document');

    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access).not.toBeNull();
    expect(access!.scopeKind).toBe('objects');
    expect(access!.can('view')).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'objective-1' })).toBe(true);
    expect(access!.can('comment', { kind: 'document', id: 'doc-1' })).toBe(true);
    expect(access!.can('comment', { kind: 'node', id: 'finding-1' })).toBe(false);
    expect(access!.can('comment', { kind: 'document', id: 'objective-1' })).toBe(false);
    // Without a target a scoped member cannot claim a project-wide comment.
    expect(access!.can('comment')).toBe(false);
  });

  it('does not let a read grant become a comment grant', async () => {
    await addMember(sql, SUPERVISOR, 'supervisor', 'objects');
    await addGrant(sql, SUPERVISOR, 'objective-1', 'view');
    const access = await resolveAccess(sql, SUPERVISOR, PROJECT);
    expect(access!.can('comment', { kind: 'node', id: 'objective-1' })).toBe(false);
  });

  it('keeps a trashed project restorable by its owner, nothing more', async () => {
    await sql.run('UPDATE project SET deletedAt = ? WHERE id = ?', NOW, PROJECT);
    await addMember(sql, SUPERVISOR, 'supervisor');
    const owner = await resolveAccess(sql, OWNER, PROJECT);
    expect(owner).not.toBeNull();
    expect(owner!.deleted).toBe(true);
    expect(owner!.can('view')).toBe(false);
    expect(owner!.can('manage')).toBe(true);
    expect(owner!.can('edit')).toBe(false);
    expect(owner!.can('comment')).toBe(false);

    // Non-owners lose the project entirely while it is in the trash.
    expect(await resolveAccess(sql, SUPERVISOR, PROJECT)).toBeNull();
  });

  it('returns null for a stranger or a missing project', async () => {
    expect(await resolveAccess(sql, STRANGER, PROJECT)).toBeNull();
    expect(await resolveAccess(sql, OWNER, 'missing')).toBeNull();
  });
});
