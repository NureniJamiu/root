/**
 * Who may do what on a project (`product-decisions.md` §10e).
 *
 * The owner stays implicit: `project.userId` is the owner, so an existing
 * project needs no membership row and no backfill. Everyone else is a row in
 * `project_member` with a role and a scope. Capabilities are resolved in one
 * place so routes, stores and the UI ask the same question.
 *
 * Roles are hierarchical:
 *   editor    view + comment + edit (never manage)
 *   reviewer  view + comment (the legacy `supervisor` name is kept as an alias)
 *   viewer    view only
 *
 * `manage` (members, invites, deletion, export, history) is always owner-only.
 * A member with `scopeKind: 'objects'` may read the whole project for context
 * but can comment or edit only where an `object_grant` says so. Object grants
 * add detail within the role: a viewer never gains edit/comment from a grant,
 * and a reviewer never gains edit.
 */

import type { Sql } from './sql';

export type ProjectRole = 'owner' | 'editor' | 'reviewer' | 'supervisor' | 'viewer';
export type MemberRole = Exclude<ProjectRole, 'owner'>;
export type Capability = 'view' | 'comment' | 'edit' | 'manage';
export type ObjectKind = 'node' | 'document' | 'library-entry';
export type ScopeKind = 'project' | 'objects';
export type GrantCapability = 'view' | 'comment' | 'edit';

export interface AccessTarget {
  readonly kind: ObjectKind;
  readonly id: string;
}

export interface ObjectGrant {
  readonly objectKind: ObjectKind;
  readonly objectId: string;
  readonly capability: GrantCapability;
}

export interface Access {
  readonly projectId: string;
  readonly ownerId: string;
  readonly role: ProjectRole;
  readonly scopeKind: ScopeKind;
  /** The signed-in member's object grants (empty for owners and project-wide members without extras). */
  readonly grants: readonly ObjectGrant[];
  /** A project in the trash can only be restored or purged by its owner. */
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
  capability: GrantCapability;
}

export const MEMBER_ROLES: readonly MemberRole[] = ['editor', 'reviewer', 'supervisor', 'viewer'];

export function isMemberRole(value: unknown): value is MemberRole {
  return typeof value === 'string' && (MEMBER_ROLES as readonly string[]).includes(value);
}

export function isGrantCapability(value: unknown): value is GrantCapability {
  return value === 'view' || value === 'comment' || value === 'edit';
}

export function isObjectKind(value: unknown): value is ObjectKind {
  return value === 'node' || value === 'document' || value === 'library-entry';
}

function isCommenterRole(role: ProjectRole): boolean {
  return role === 'editor' || role === 'reviewer' || role === 'supervisor';
}

function makeAccess(
  projectId: string,
  ownerId: string,
  role: ProjectRole,
  scopeKind: ScopeKind,
  grants: readonly GrantRow[],
  deleted: boolean,
): Access {
  const normalisedGrants: ObjectGrant[] = grants.map((grant) => ({
    objectKind: grant.objectKind,
    objectId: grant.objectId,
    capability: grant.capability,
  }));

  const hasGrant = (target: AccessTarget, capability: GrantCapability): boolean =>
    grants.some((grant) => {
      if (grant.objectKind !== target.kind || grant.objectId !== target.id) return false;
      if (capability === 'view') return true;
      if (capability === 'comment') return grant.capability === 'comment' || grant.capability === 'edit';
      return grant.capability === 'edit';
    });

  function can(capability: Capability, target?: AccessTarget): boolean {
    if (role === 'owner') {
      return deleted ? capability === 'manage' : true;
    }
    if (deleted) return false;
    // Manage (members, invites, billing, deletion, export, history) is the
    // owner's alone for every role, including editors.
    if (capability === 'manage') return false;
    if (capability === 'view') return true;
    if (capability === 'edit') {
      if (role !== 'editor') return false;
      if (scopeKind === 'project') return true;
      return target ? hasGrant(target, 'edit') : false;
    }
    if (capability === 'comment') {
      if (!isCommenterRole(role)) return false;
      if (scopeKind === 'project') return true;
      return target ? hasGrant(target, 'comment') : false;
    }
    return false;
  }

  return { projectId, ownerId, role, scopeKind, grants: normalisedGrants, deleted, can };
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

  // Load grants for every member: they scope object-level access for an
  // `objects` member and are also surfaced to the workspace so document-scoped
  // editors know which documents they may change.
  const grants = await sql.all<GrantRow>(
    'SELECT objectKind, objectId, capability FROM object_grant WHERE projectId = ? AND userId = ?',
    projectId,
    userId,
  );

  return makeAccess(projectId, project.userId, member.role, member.scopeKind, grants, false);
}

/** The member's role label for a summary, or `null` when the project is not shared. */
export function roleLabel(role: ProjectRole): string {
  switch (role) {
    case 'owner':
      return 'Owner';
    case 'editor':
      return 'Editor';
    case 'reviewer':
      return 'Reviewer';
    case 'supervisor':
      return 'Supervisor';
    case 'viewer':
      return 'Viewer';
  }
}
