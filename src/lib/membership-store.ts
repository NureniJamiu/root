/**
 * Membership and invitation storage for shared projects.
 *
 * The owner stays implicit (`project.userId`); everyone else is a row in
 * `project_member`. An invitation is a hashed, single-use, email-bound token in
 * `project_invite`; accepting it creates the membership and, for an
 * object-scoped invitation, the matching `object_grant` rows in one batch.
 *
 * Tokens are generated here and only their SHA-256 hash is stored, so a leaked
 * database row cannot be turned back into a working invite link.
 */

import crypto from 'node:crypto';

import { isGrantCapability, isMemberRole, isObjectKind } from './access';
import type { GrantCapability, MemberRole, ObjectKind, ScopeKind } from './access';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export type InviteRole = MemberRole;

export interface ProjectMember {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly role: MemberRole;
  readonly scopeKind: ScopeKind;
  readonly createdAt: string;
}

export interface ProjectInvite {
  readonly id: string;
  readonly projectId: string;
  readonly email: string;
  readonly role: MemberRole;
  readonly scopeKind: ScopeKind;
  readonly expiresAt: string;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface ObjectGrantInput {
  readonly objectKind: ObjectKind;
  readonly objectId: string;
  readonly capability: GrantCapability;
}

export interface ProjectGrant extends ObjectGrantInput {
  readonly userId: string;
  readonly grantedBy: string;
  readonly createdAt: string;
}

export interface CreatedInvite {
  readonly invite: ProjectInvite;
  /** The plaintext token; returned once, for the invitation mail. */
  readonly token: string;
  /** The link the invitee opens. */
  readonly url: string;
}

export type AcceptFailure = 'invalid' | 'expired' | 'email-mismatch' | 'revoked';

export type AcceptResult =
  | { readonly ok: true; readonly projectId: string; readonly role: MemberRole }
  | { readonly ok: false; readonly reason: AcceptFailure };

export class MembershipError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: 'invalid' | 'exists' | 'forbidden' | 'not-found',
    message: string,
  ) {
    super(message);
    this.name = 'MembershipError';
  }
}

export interface MembershipStoreOptions {
  /** Injectable clock, for expiry tests. */
  readonly now?: () => string;
  /** How long an invitation stays valid. */
  readonly inviteTtlMs?: number;
  /** Public app URL, for the invitation link. */
  readonly appUrl?: string;
}

const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashInviteToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validateGrant(grant: unknown): ObjectGrantInput {
  const item = grant as Partial<ObjectGrantInput> | null;
  if (
    !item ||
    !isObjectKind(item.objectKind) ||
    typeof item.objectId !== 'string' ||
    item.objectId.trim() === '' ||
    !isGrantCapability(item.capability)
  ) {
    throw new MembershipError(400, 'invalid', 'Choose a valid object and capability for each grant.');
  }
  if (item.capability === 'edit' && item.objectKind !== 'document') {
    throw new MembershipError(400, 'invalid', 'Edit grants are available only for documents.');
  }
  return {
    objectKind: item.objectKind,
    objectId: item.objectId,
    capability: item.capability,
  };
}

function validateGrants(grants: readonly unknown[]): ObjectGrantInput[] {
  return grants.map(validateGrant);
}

function inviteRow(row: {
  id: string;
  projectId: string;
  email: string;
  role: string;
  scopeKind: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}): ProjectInvite {
  return {
    id: row.id,
    projectId: row.projectId,
    email: row.email,
    role: row.role as MemberRole,
    scopeKind: row.scopeKind as ScopeKind,
    expiresAt: row.expiresAt,
    acceptedAt: row.acceptedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

/**
 * A membership store for `sql`. `appUrl` only builds the link that is put in
 * mail; the token itself never depends on it.
 */
export function createMembershipStore(sql: Sql, options: MembershipStoreOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  const inviteTtlMs = options.inviteTtlMs ?? DEFAULT_INVITE_TTL_MS;
  const appUrl = (options.appUrl ?? '').replace(/\/+$/, '');

  function inviteUrl(token: string): string {
    return `${appUrl}/invite?token=${encodeURIComponent(token)}`;
  }

  /** Active memberships of a project, with the person's current name and email. */
  async function listMembers(projectId: string): Promise<ProjectMember[]> {
    const rows = await sql.all<{
      userId: string;
      email: string | null;
      name: string | null;
      role: string;
      scopeKind: string;
      createdAt: string;
    }>(
      `SELECT m.userId, u.email, u.name, m.role, m.scopeKind, m.createdAt
         FROM project_member m LEFT JOIN "user" u ON u.id = m.userId
        WHERE m.projectId = ? ORDER BY m.createdAt`,
      projectId,
    );
    return rows.map((row) => ({
      userId: row.userId,
      email: row.email ?? '',
      name: row.name ?? '',
      role: row.role as MemberRole,
      scopeKind: row.scopeKind as ScopeKind,
      createdAt: row.createdAt,
    }));
  }

  /** Projects shared with a person, for the "Shared with you" list. */
  async function listSharedProjects(
    userId: string,
  ): Promise<
    Array<{
      id: string;
      title: string;
      nodeCount: number;
      updatedAt: string;
      role: MemberRole;
      scopeKind: ScopeKind;
    }>
  > {
    return (
      await sql.all<{
        id: string;
        title: string;
        nodeCount: number;
        updatedAt: string;
        role: string;
        scopeKind: string;
      }>(
        `SELECT p.id, p.title, p.nodeCount, p.updatedAt, m.role, m.scopeKind
           FROM project_member m JOIN project p ON p.id = m.projectId
          WHERE m.userId = ? AND p.deletedAt IS NULL
          ORDER BY p.updatedAt DESC`,
        userId,
      )
    ).map((row) => ({
      id: row.id,
      title: row.title,
      nodeCount: row.nodeCount,
      updatedAt: row.updatedAt,
      role: row.role as MemberRole,
      scopeKind: row.scopeKind as ScopeKind,
    }));
  }

  /** Pending invitations of a project. */
  async function listInvites(projectId: string): Promise<ProjectInvite[]> {
    const rows = await sql.all<Parameters<typeof inviteRow>[0]>(
      `SELECT id, projectId, email, role, scopeKind, expiresAt, acceptedAt, revokedAt, createdAt
         FROM project_invite WHERE projectId = ? ORDER BY createdAt DESC`,
      projectId,
    );
    return rows.map(inviteRow);
  }

  /** Create a pending invitation; returns the one-time token and its link. */
  async function createInvite(input: {
    projectId: string;
    email: string;
    role: MemberRole;
    scopeKind?: ScopeKind;
    scope?: readonly ObjectGrantInput[];
    invitedBy: string;
  }): Promise<CreatedInvite> {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new MembershipError(400, 'invalid', 'Give the email address of the person you want to invite.');
    }
    const role = input.role;
    if (!isMemberRole(role)) {
      throw new MembershipError(400, 'invalid', 'Choose the editor, reviewer or viewer role.');
    }
    const scopeKind: ScopeKind = input.scopeKind === 'objects' ? 'objects' : 'project';
    if (scopeKind === 'objects' && (!input.scope || input.scope.length === 0)) {
      throw new MembershipError(400, 'invalid', 'Choose at least one object for an object-scoped invitation.');
    }
    const scope = scopeKind === 'objects' ? validateGrants(input.scope ?? []) : [];

    const existing = await sql.first<{ userId: string }>(
      `SELECT m.userId FROM project_member m
         JOIN "user" u ON u.id = m.userId
        WHERE m.projectId = ? AND lower(u.email) = ?`,
      input.projectId,
      email,
    );
    if (existing) throw new MembershipError(409, 'exists', 'That person already has access to this project.');

    const pending = await sql.first<{ id: string }>(
      `SELECT id FROM project_invite
        WHERE projectId = ? AND lower(email) = ? AND acceptedAt IS NULL AND revokedAt IS NULL AND expiresAt > ?`,
      input.projectId,
      email,
      now(),
    );
    if (pending) throw new MembershipError(409, 'exists', 'An invitation is already waiting for that address.');

    const token = crypto.randomBytes(32).toString('hex');
    const id = crypto.randomUUID();
    const at = now();
    const expiresAt = new Date(Date.parse(at) + inviteTtlMs).toISOString();
    const invite: ProjectInvite = {
      id,
      projectId: input.projectId,
      email,
      role,
      scopeKind,
      expiresAt,
      acceptedAt: null,
      revokedAt: null,
      createdAt: at,
    };

    await sql.batch([
      stmt(
        `INSERT INTO project_invite
           (id, projectId, email, role, scopeKind, tokenHash, invitedBy, expiresAt, scopeJson, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.projectId,
        email,
        role,
        scopeKind,
        hashInviteToken(token),
        input.invitedBy,
        expiresAt,
        scopeKind === 'objects' ? JSON.stringify(scope) : null,
        at,
      ),
    ]);

    return { invite, token, url: inviteUrl(token) };
  }

  /** Revoke a pending invitation. Returns false when it is not pending. */
  async function revokeInvite(projectId: string, inviteId: string): Promise<boolean> {
    const at = now();
    const result = await sql.run(
      `UPDATE project_invite SET revokedAt = ?
        WHERE id = ? AND projectId = ? AND acceptedAt IS NULL AND revokedAt IS NULL`,
      at,
      inviteId,
      projectId,
    );
    return result.changes > 0;
  }

  /**
   * Accept an invitation as `user`. The account's email must match the invited
   * address; the token is single-use and expires.
   */
  async function acceptInvite(
    token: string,
    user: { id: string; email: string },
  ): Promise<AcceptResult> {
    if (!token) return { ok: false, reason: 'invalid' };
    const row = await sql.first<{
      id: string;
      projectId: string;
      email: string;
      role: string;
      scopeKind: string;
      scopeJson: string | null;
      expiresAt: string;
      acceptedAt: string | null;
      revokedAt: string | null;
    }>(
      `SELECT id, projectId, email, role, scopeKind, scopeJson, expiresAt, acceptedAt, revokedAt
         FROM project_invite WHERE tokenHash = ?`,
      hashInviteToken(token),
    );
    if (!row) return { ok: false, reason: 'invalid' };
    if (row.revokedAt) return { ok: false, reason: 'revoked' };
    if (row.acceptedAt) return { ok: false, reason: 'invalid' };
    if (Date.parse(row.expiresAt) <= Date.parse(now())) return { ok: false, reason: 'expired' };
    if (row.email !== user.email.trim().toLowerCase()) return { ok: false, reason: 'email-mismatch' };

    const at = now();
    const writes: SqlStatement[] = [
      stmt(
        `INSERT INTO project_member (projectId, userId, role, scopeKind, invitedBy, createdAt)
         SELECT projectId, ?, role, scopeKind, invitedBy, ?
           FROM project_invite WHERE id = ?
         ON CONFLICT (projectId, userId) DO UPDATE SET role = excluded.role, scopeKind = excluded.scopeKind`,
        user.id,
        at,
        row.id,
      ),
      stmt('UPDATE project_invite SET acceptedAt = ? WHERE id = ?', at, row.id),
      // Accepting the same invitation twice is a no-op, not a second membership.
      stmt('DELETE FROM object_grant WHERE projectId = ? AND userId = ?', row.projectId, user.id),
    ];

    if (row.scopeKind === 'objects' && row.scopeJson) {
      let scope: unknown;
      try {
        scope = JSON.parse(row.scopeJson);
      } catch {
        scope = [];
      }
      if (Array.isArray(scope)) {
        for (const item of scope) {
          const grant = item as Partial<ObjectGrantInput>;
          if (
            grant &&
            (grant.objectKind === 'node' || grant.objectKind === 'document' || grant.objectKind === 'library-entry') &&
            typeof grant.objectId === 'string' &&
            isGrantCapability(grant.capability) &&
            !(grant.capability === 'edit' && grant.objectKind !== 'document')
          ) {
            writes.push(
              stmt(
                `INSERT OR IGNORE INTO object_grant
                   (projectId, userId, objectKind, objectId, capability, grantedBy, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                row.projectId,
                user.id,
                grant.objectKind,
                grant.objectId,
                grant.capability,
                row.email,
                at,
              ),
            );
          }
        }
      }
    }

    await sql.batch(writes);
    return { ok: true, projectId: row.projectId, role: row.role as MemberRole };
  }

  /** Remove a member and their grants. Returns false when they were not a member. */
  async function removeMember(projectId: string, userId: string): Promise<boolean> {
    const results = await sql.batch([
      stmt('DELETE FROM object_grant WHERE projectId = ? AND userId = ?', projectId, userId),
      stmt('DELETE FROM project_seen WHERE projectId = ? AND userId = ?', projectId, userId),
      stmt('DELETE FROM project_member WHERE projectId = ? AND userId = ?', projectId, userId),
    ]);
    return results[results.length - 1]!.changes > 0;
  }

  /** All object grants of a project, for the owner's sharing dialog. */
  async function listGrants(projectId: string): Promise<ProjectGrant[]> {
    return sql.all<ProjectGrant>(
      `SELECT userId, objectKind, objectId, capability, grantedBy, createdAt
         FROM object_grant WHERE projectId = ? ORDER BY userId, objectKind, objectId, capability`,
      projectId,
    );
  }

  /** Change an existing member's project role. Returns null when they are not a member. */
  async function updateMemberRole(
    projectId: string,
    userId: string,
    role: MemberRole,
  ): Promise<{ readonly userId: string; readonly role: MemberRole; readonly previousRole: MemberRole } | null> {
    if (!isMemberRole(role)) {
      throw new MembershipError(400, 'invalid', 'Choose the editor, reviewer or viewer role.');
    }
    const existing = await sql.first<{ role: string }>(
      'SELECT role FROM project_member WHERE projectId = ? AND userId = ?',
      projectId,
      userId,
    );
    if (!existing) return null;
    await sql.run(
      'UPDATE project_member SET role = ? WHERE projectId = ? AND userId = ?',
      role,
      projectId,
      userId,
    );
    return { userId, role, previousRole: existing.role as MemberRole };
  }

  /** Replace one member's object grants, for the owner's grant editor. */
  async function replaceGrants(input: {
    projectId: string;
    userId: string;
    grants: readonly ObjectGrantInput[];
    grantedBy: string;
  }): Promise<void> {
    const member = await sql.first<{ role: string }>(
      'SELECT role FROM project_member WHERE projectId = ? AND userId = ?',
      input.projectId,
      input.userId,
    );
    if (!member) throw new MembershipError(404, 'not-found', 'Member not found');
    const grants = validateGrants(input.grants);
    const at = now();
    const writes: SqlStatement[] = [
      stmt('DELETE FROM object_grant WHERE projectId = ? AND userId = ?', input.projectId, input.userId),
    ];
    for (const grant of grants) {
      writes.push(
        stmt(
          `INSERT OR IGNORE INTO object_grant
             (projectId, userId, objectKind, objectId, capability, grantedBy, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          input.projectId,
          input.userId,
          grant.objectKind,
          grant.objectId,
          grant.capability,
          input.grantedBy,
          at,
        ),
      );
    }
    await sql.batch(writes);
  }

  /** What an invitation link would do for `user`, without accepting it. */
  async function previewInvite(
    token: string,
    user: { id: string; email: string },
  ): Promise<{
    projectId: string;
    projectTitle: string;
    role: MemberRole;
    scopeKind: ScopeKind;
    invitedEmail: string;
    matchesEmail: boolean;
    state: 'pending' | 'accepted' | 'revoked' | 'expired';
  } | null> {
    if (!token) return null;
    const row = await sql.first<{
      projectId: string;
      projectTitle: string;
      email: string;
      role: string;
      scopeKind: string;
      expiresAt: string;
      acceptedAt: string | null;
      revokedAt: string | null;
    }>(
      `SELECT i.projectId, p.title AS projectTitle, i.email, i.role, i.scopeKind, i.expiresAt, i.acceptedAt, i.revokedAt
         FROM project_invite i JOIN project p ON p.id = i.projectId
        WHERE i.tokenHash = ?`,
      hashInviteToken(token),
    );
    if (!row) return null;
    const state = row.revokedAt
      ? 'revoked'
      : row.acceptedAt
        ? 'accepted'
        : Date.parse(row.expiresAt) <= Date.parse(now())
          ? 'expired'
          : 'pending';
    return {
      projectId: row.projectId,
      projectTitle: row.projectTitle,
      role: row.role as MemberRole,
      scopeKind: row.scopeKind as ScopeKind,
      invitedEmail: row.email,
      matchesEmail: row.email === user.email.trim().toLowerCase(),
      state,
    };
  }

  /** Deletes every collaboration row of a project, for its hard delete or purge. */
  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [
      stmt('DELETE FROM project_member WHERE projectId = ?', projectId),
      stmt('DELETE FROM project_invite WHERE projectId = ?', projectId),
      stmt('DELETE FROM object_grant WHERE projectId = ?', projectId),
      stmt('DELETE FROM object_comment WHERE projectId = ?', projectId),
      stmt('DELETE FROM change_event WHERE projectId = ?', projectId),
      stmt('DELETE FROM project_snapshot WHERE projectId = ?', projectId),
      stmt(
        'DELETE FROM document_snapshot WHERE documentId IN (SELECT id FROM document WHERE projectId = ?)',
        projectId,
      ),
      stmt('DELETE FROM project_seen WHERE projectId = ?', projectId),
    ];
  }

  return {
    listMembers,
    listSharedProjects,
    listInvites,
    createInvite,
    revokeInvite,
    acceptInvite,
    removeMember,
    updateMemberRole,
    listGrants,
    replaceGrants,
    previewInvite,
    removeProjectStatements,
  };
}

export type MembershipStore = ReturnType<typeof createMembershipStore>;
