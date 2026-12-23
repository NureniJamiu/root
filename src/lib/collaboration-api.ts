/**
 * Client for project membership, invitations and object grants.
 *
 * Every call is same-origin and cookie-authenticated, like `projects-api`.
 * Failures resolve to a message or `null` instead of throwing so the sharing
 * dialog can show what went wrong without a try/catch at each call site.
 */

export type MemberRole = 'owner' | 'editor' | 'reviewer' | 'supervisor' | 'viewer';
export type MemberAccessRole = Exclude<MemberRole, 'owner'>;
export type GrantCapability = 'view' | 'comment' | 'edit';
export type GrantObjectKind = 'node' | 'document' | 'library-entry';

export interface ProjectGrantInput {
  readonly objectKind: GrantObjectKind;
  readonly objectId: string;
  readonly capability: GrantCapability;
}

export interface ProjectGrant extends ProjectGrantInput {
  readonly userId: string;
  readonly grantedBy: string;
  readonly createdAt: string;
}

export interface ProjectMemberInfo {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly role: MemberAccessRole;
  readonly scopeKind: 'project' | 'objects';
  readonly createdAt: string;
}

export interface ProjectInviteInfo {
  readonly id: string;
  readonly email: string;
  readonly role: MemberAccessRole;
  readonly scopeKind: 'project' | 'objects';
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface ProjectMembers {
  readonly owner: { readonly userId: string; readonly name: string; readonly email: string } | null;
  readonly members: readonly ProjectMemberInfo[];
  readonly invites: readonly ProjectInviteInfo[];
  readonly grants: readonly ProjectGrant[];
  readonly role: MemberRole;
  readonly scopeKind: 'project' | 'objects';
}

export interface InvitePreview {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly role: MemberAccessRole;
  readonly scopeKind: 'project' | 'objects';
  readonly invitedEmail: string;
  readonly matchesEmail: boolean;
  readonly state: 'pending' | 'accepted' | 'revoked' | 'expired';
}

const base = '/api/projects';

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

/** Members and pending invitations of a project. */
export async function fetchMembers(projectId: string): Promise<ProjectMembers | null> {
  try {
    const res = await fetch(`${base}/${encodeURIComponent(projectId)}/members`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) return null;
    return (await res.json()) as ProjectMembers;
  } catch {
    return null;
  }
}

export interface InviteResult {
  readonly ok: boolean;
  readonly message?: string;
  /** The invitation link, returned by the server for the development mailbox. */
  readonly url?: string;
}

/** Invite an editor, reviewer/commenter or viewer by email, optionally scoped to objects. */
export async function inviteByEmail(
  projectId: string,
  email: string,
  role: MemberAccessRole,
  options: {
    readonly scopeKind?: 'project' | 'objects';
    readonly scope?: readonly ProjectGrantInput[];
  } = {},
): Promise<InviteResult> {
  try {
    const res = await fetch(`${base}/${encodeURIComponent(projectId)}/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        email,
        role,
        ...(options.scopeKind ? { scopeKind: options.scopeKind } : {}),
        ...(options.scope ? { scope: options.scope } : {}),
      }),
    });
    if (!res.ok) return { ok: false, message: await errorMessage(res, 'Could not send the invitation') };
    const body = (await res.json()) as { url?: string };
    return { ok: true, ...(body.url ? { url: body.url } : {}) };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}

/** Revoke a pending invitation. */
export async function revokeInvite(projectId: string, inviteId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${base}/${encodeURIComponent(projectId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: 'DELETE', credentials: 'include' },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** Remove a member's access. */
export async function removeMember(projectId: string, userId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${base}/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE', credentials: 'include' },
    );
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

/** Change an existing member's role (owner only). */
export async function updateMemberRole(
  projectId: string,
  userId: string,
  role: MemberAccessRole,
): Promise<InviteResult> {
  try {
    const res = await fetch(
      `${base}/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ role }),
      },
    );
    if (!res.ok) return { ok: false, message: await errorMessage(res, 'Could not change that role') };
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}

/** Replace one member's object/document grants (owner only). */
export async function replaceMemberGrants(
  projectId: string,
  userId: string,
  grants: readonly ProjectGrantInput[],
): Promise<InviteResult> {
  try {
    const res = await fetch(
      `${base}/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}/grants`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ grants }),
      },
    );
    if (!res.ok) return { ok: false, message: await errorMessage(res, 'Could not update document access') };
    return { ok: true };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}

/** Read an invitation for the signed-in account. */
export async function fetchInvite(
  token: string,
): Promise<{ readonly preview?: InvitePreview; readonly message?: string }> {
  try {
    const res = await fetch(`/api/invites/${encodeURIComponent(token)}`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) return { message: await errorMessage(res, 'This invitation is not available') };
    return { preview: (await res.json()) as InvitePreview };
  } catch {
    return { message: 'Could not reach the server' };
  }
}

/** Accept an invitation as the signed-in account. */
export async function acceptInvite(
  token: string,
): Promise<{ readonly ok: boolean; readonly projectId?: string; readonly message?: string }> {
  try {
    const res = await fetch(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) return { ok: false, message: await errorMessage(res, 'Could not accept the invitation') };
    const body = (await res.json()) as { projectId?: string };
    return { ok: true, ...(body.projectId ? { projectId: body.projectId } : {}) };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}
