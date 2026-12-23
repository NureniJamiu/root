/**
 * Client for feedback on research objects.
 *
 * Threads are keyed by project and refreshed when the project opens; a
 * mutation updates the local copy from the server's response so two open
 * workbenches converge on the next load without polling.
 */

export type CommentObjectKind = 'node' | 'document' | 'library-entry';

export interface CommentObjectSnapshot {
  readonly kind: CommentObjectKind;
  readonly title: string;
  readonly excerpt?: string;
  readonly typeLabel?: string;
}

export interface ObjectComment {
  readonly id: string;
  readonly projectId: string;
  readonly objectKind: CommentObjectKind;
  readonly objectId: string;
  readonly parentId: string | null;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly body: string;
  readonly objectFingerprint: string;
  readonly objectSnapshot: CommentObjectSnapshot;
  readonly status: 'open' | 'resolved';
  readonly resolvedBy: string | null;
  readonly resolvedAt: string | null;
  /** Set on a deleted comment; its body is withheld and replies stay visible. */
  readonly deletedAt: string | null;
  readonly deletedBy: string | null;
  readonly deletedByName: string;
  /** Anchored text range for document comments. */
  readonly anchorStart: number | null;
  readonly anchorEnd: number | null;
  readonly anchorQuote: string | null;
  /** Optional suggested replacement for the anchored text. */
  readonly suggestion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CommentCount {
  readonly objectKind: CommentObjectKind;
  readonly objectId: string;
  readonly count: number;
}

export interface CommentAnchor {
  readonly nodeId: string;
  readonly documentId: string;
  readonly title: string;
}

export interface CommentFeed {
  readonly comments: readonly ObjectComment[];
  readonly counts: readonly CommentCount[];
  readonly anchors: readonly CommentAnchor[];
}

function base(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/comments`;
}

async function readError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

export async function fetchComments(projectId: string): Promise<CommentFeed | null> {
  try {
    const res = await fetch(base(projectId), {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) return null;
    return (await res.json()) as CommentFeed;
  } catch {
    return null;
  }
}

export interface NewComment {
  readonly objectKind: CommentObjectKind;
  readonly objectId: string;
  readonly body: string;
  readonly parentId?: string | null;
  readonly anchorStart?: number | null;
  readonly anchorEnd?: number | null;
  readonly anchorQuote?: string | null;
  readonly suggestion?: string | null;
}

export async function postComment(
  projectId: string,
  input: NewComment,
): Promise<{ readonly comment?: ObjectComment; readonly error?: string }> {
  try {
    const res = await fetch(base(projectId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(input),
    });
    if (!res.ok) return { error: await readError(res, 'Could not add the comment') };
    return { comment: (await res.json()) as ObjectComment };
  } catch {
    return { error: 'Could not reach the server' };
  }
}

export async function setCommentStatus(
  projectId: string,
  commentId: string,
  status: 'open' | 'resolved',
): Promise<{ readonly comment?: ObjectComment; readonly error?: string }> {
  try {
    const res = await fetch(`${base(projectId)}/${encodeURIComponent(commentId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ status }),
    });
    if (!res.ok) return { error: await readError(res, 'Could not update the comment') };
    return { comment: (await res.json()) as ObjectComment };
  } catch {
    return { error: 'Could not reach the server' };
  }
}

export async function deleteComment(
  projectId: string,
  commentId: string,
): Promise<{ readonly ok: boolean; readonly comment?: ObjectComment; readonly error?: string }> {
  try {
    const res = await fetch(`${base(projectId)}/${encodeURIComponent(commentId)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (!res.ok) return { ok: false, error: await readError(res, 'Could not delete the comment') };
    const body = (await res.json()) as { comment?: ObjectComment };
    return body.comment ? { ok: true, comment: body.comment } : { ok: true };
  } catch {
    return { ok: false, error: 'Could not reach the server' };
  }
}
