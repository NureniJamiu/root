/**
 * Who may do what on a project (`product-decisions.md` §10e).
 *
 * The owner stays implicit: `project.userId` is the owner, so an existing
 * project needs no membership row and no backfill. Everyone else is a row in
 * `project_member` with a role and a scope. Capabilities are resolved in one
 * place so routes, stores and the UI ask the same question.
 *
 * Feedback attaches to research objects, not documents, so comment access is
 * checked per object. A member with `scopeKind: 'objects'` may read the whole
 * project for context but comment only where an `object_grant` says so.
 */

import type { Sql } from './sql';

export type ProjectRole = 'owner' | 'supervisor' | 'viewer';
export type MemberRole = Exclude<ProjectRole, 'owner'>;
export type Capability = 'view' | 'comment' | 'edit' | 'manage';
export type ObjectKind = 'node' | 'document' | 'library-entry';
export type ScopeKind = 'project' | 'objects';

export interface AccessTarget {
  readonly kind: ObjectKind;
  readonly id: string;
}

export interface Access {
  readonly projectId: string;
  readonly ownerId: string;
  readonly role: ProjectRole;
  readonly scopeKind: ScopeKind;
  /** A project in the trash is readable and restorable by its owner, nothing more. */
  readonly deleted: boolean;
  can(capability: Capability, target?: AccessTarget): boolean;
}

interface ProjectRow {
  userId: string;
  deletedAt: string | null;
}

interface MemberRow {
  role: MemberRole;
  scopeKind: ScopeKind;
}

interface GrantRow {
  objectKind: ObjectKind;
  objectId: string;
  capability: 'view' | 'comment';
}

function makeAccess(
  projectId: string,
  ownerId: string,
  role: ProjectRole,
  scopeKind: ScopeKind,
  grants: readonly GrantRow[],
  deleted: boolean,
): Access {
  const hasGrant = (target: AccessTarget, capability: 'view' | 'comment'): boolean =>
    grants.some(
      (grant) =>
        grant.objectKind === target.kind &&
        grant.objectId === target.id &&
        (grant.capability === capability || (capability === 'view' && grant.capability === 'comment')),
    );

  function can(capability: Capability, target?: AccessTarget): boolean {
    if (role === 'owner') {
      return deleted ? capability === 'view' || capability === 'manage' : true;
    }
    if (deleted) return false;
    // Editing the graph, documents or inclusions is the owner's alone. The
    // role table already draws that line; a future editor role adds it here.
    if (capability === 'edit' || capability === 'manage') return false;
    if (capability === 'view') return true;
    if (capability !== 'comment') return false;
    if (role !== 'supervisor') return false;
    if (scopeKind === 'project') return true;
    return target ? hasGrant(target, 'comment') : false;
  }

  return { projectId, ownerId, role, scopeKind, deleted, can };
}

/**
 * Resolve a person's access to a project, or `null` when the project is missing
 * or they have no business seeing it. Callers turn `null` into a 404 so the
 * existence of someone else's project is not leaked.
 */
export async function resolveAccess(sql: Sql, userId: string, projectId: string): Promise<Access | null> {
  const project = await sql.first<ProjectRow>('SELECT userId, deletedAt FROM project WHERE id = ?', projectId);
  if (!project) return null;

  if (project.userId === userId) {
    return makeAccess(projectId, project.userId, 'owner', 'project', [], project.deletedAt !== null);
  }
  if (project.deletedAt !== null) return null;

  const member = await sql.first<MemberRow>(
    'SELECT role, scopeKind FROM project_member WHERE projectId = ? AND userId = ?',
    projectId,
    userId,
  );
  if (!member) return null;

  const grants =
    member.scopeKind === 'objects'
      ? await sql.all<GrantRow>(
          'SELECT objectKind, objectId, capability FROM object_grant WHERE projectId = ? AND userId = ?',
          projectId,
          userId,
        )
      : [];

  return makeAccess(projectId, project.userId, member.role, member.scopeKind, grants, false);
}

/** The member's role label for a summary, or `null` when the project is not shared. */
export function roleLabel(role: ProjectRole): string {
  return role === 'owner' ? 'Owner' : role === 'supervisor' ? 'Supervisor' : 'Viewer';
}
