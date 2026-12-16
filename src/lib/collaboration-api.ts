/**
 * Client for project membership, invitations and object grants.
 *
 * Every call is same-origin and cookie-authenticated, like `projects-api`.
 * Failures resolve to a message or `null` instead of throwing so the sharing
 * dialog can show what went wrong without a try/catch at each call site.
 */

export type MemberRole = 'owner' | 'supervisor' | 'viewer';

export interface ProjectMemberInfo {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly role: Exclude<MemberRole, 'owner'>;
  readonly scopeKind: 'project' | 'objects';
  readonly createdAt: string;
}

export interface ProjectInviteInfo {
  readonly id: string;
  readonly email: string;
  readonly role: Exclude<MemberRole, 'owner'>;
  readonly scopeKind: 'project' | 'objects';
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface ProjectMembers {
  readonly owner: { readonly userId: string; readonly name: string; readonly email: string } | null;
  readonly members: readonly ProjectMemberInfo[];
  readonly invites: readonly ProjectInviteInfo[];
  readonly role: MemberRole;
  readonly scopeKind: 'project' | 'objects';
}

export interface InvitePreview {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly role: Exclude<MemberRole, 'owner'>;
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

/** Invite a supervisor or viewer by email. */
export async function inviteByEmail(
  projectId: string,
  email: string,
  role: Exclude<MemberRole, 'owner'>,
): Promise<InviteResult> {
  try {
    const res = await fetch(`${base}/${encodeURIComponent(projectId)}/invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, role }),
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
