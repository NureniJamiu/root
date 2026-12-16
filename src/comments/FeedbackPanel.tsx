/**
 * Feedback UI: a badge on each idea card and the thread in the inspector.
 *
 * Comments attach to the selected research object. The panel also names the
 * objects a change there could touch, using the shared propagation engine, and
 * the documents whose anchored sections cite the idea.
 */

import { useMemo, useState } from 'react';

import { affectedDownstream, canvasActions, nodeTypeLabel, useCanvasStore } from '../data';
import type { UUID } from '../data';
import { useOptionalAuth } from '../auth';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useCommentsStore, useProjectComments } from './store';
import type { ObjectComment } from './api';

/** Open-comment count for a node, or 0. Reads the active project's feed. */
export function NodeCommentBadge({ nodeId }: { readonly nodeId: UUID }): JSX.Element | null {
  const count = useCommentsStore((state) => {
    const projectId = state.activeProjectId;
    if (!projectId) return 0;
    const feed = state.byProject[projectId];
    return (
      feed?.comments.filter(
        (comment) =>
          comment.objectKind === 'node' &&
          comment.objectId === nodeId &&
          comment.status === 'open' &&
          !comment.parentId &&
          !comment.deletedAt,
      ).length ?? 0
    );
  });
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        canvasActions.select(nodeId);
      }}
      className="inline-flex items-center gap-1 rounded-[2px] bg-sunken px-1 text-ink-3 hover:bg-sunken-2 cursor-pointer"
      title={`${count} open ${count === 1 ? 'comment' : 'comments'}`}
      data-testid={`node-comment-badge-${nodeId}`}
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {count}
    </button>
  );
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function CommentRow({
  comment,
  onReply,
  onResolve,
  onDelete,
}: {
  readonly comment: ObjectComment;
  readonly onReply?: (() => void) | undefined;
  readonly onResolve?: (() => void) | undefined;
  readonly onDelete?: (() => void) | undefined;
}): JSX.Element {
  const deleted = comment.deletedAt !== null;
  return (
    <li
      className="flex flex-col gap-1 py-2"
      data-testid={deleted ? `comment-deleted-${comment.id}` : `comment-${comment.id}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-serif text-[12.5px] font-medium text-ink-strong truncate">
          {comment.authorName || comment.authorEmail || 'Someone'}
        </span>
        <span className="font-mono text-[9px] text-muted shrink-0">{formatWhen(comment.createdAt)}</span>
      </div>
      {deleted ? (
        <p className="m-0 font-serif text-[12.5px] italic leading-[18px] text-muted">
          Deleted{comment.deletedByName ? ` by ${comment.deletedByName}` : ''}
        </p>
      ) : (
        <p className="m-0 whitespace-pre-wrap font-serif text-[13px] leading-[19px] text-ink-read">{comment.body}</p>
      )}
      {!deleted && <div className="flex items-center gap-3">
        {onReply && (
          <button type="button" onClick={onReply} className="font-mono text-[9.5px] text-topic hover:underline cursor-pointer">
            Reply
          </button>
        )}
        {onResolve && (
          <button type="button" onClick={onResolve} className="font-mono text-[9.5px] text-muted hover:underline cursor-pointer">
            {comment.status === 'open' ? 'Resolve' : 'Reopen'}
          </button>
        )}
        {onDelete && (
          <button type="button" onClick={onDelete} className="font-mono text-[9.5px] text-danger hover:underline cursor-pointer">
            Delete
          </button>
        )}
        {comment.status === 'resolved' && <span className="font-mono text-[9px] uppercase text-muted">Resolved</span>}
      </div>}
    </li>
  );
}

export interface FeedbackPanelProps {
  readonly projectId: string;
  readonly nodeId: UUID;
  /** Viewers can read the thread but not write to it. */
  readonly canComment: boolean;
  /** The owner can resolve any thread, not only their own. */
  readonly isOwner?: boolean;
}

export function FeedbackPanel({ projectId, nodeId, canComment, isOwner = false }: FeedbackPanelProps): JSX.Element {
  const auth = useOptionalAuth();
  const feed = useProjectComments(projectId);
  const canvas = useCanvasStore((state) => state.canvas);
  const add = useCommentsStore((state) => state.add);
  const resolve = useCommentsStore((state) => state.resolve);
  const remove = useCommentsStore((state) => state.remove);
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ readonly id: string; readonly isReply: boolean } | null>(null);

  const thread = useMemo(
    () =>
      feed.comments
        .filter((comment) => comment.objectKind === 'node' && comment.objectId === nodeId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [feed.comments, nodeId],
  );
  const roots = thread.filter((comment) => !comment.parentId);
  const repliesByParent = new Map<string, ObjectComment[]>();
  for (const comment of thread) {
    if (!comment.parentId) continue;
    const list = repliesByParent.get(comment.parentId) ?? [];
    list.push(comment);
    repliesByParent.set(comment.parentId, list);
  }

  const affected = useMemo(
    () =>
      affectedDownstream(canvas, [nodeId])
        .map((item) => {
          const node = canvas.nodes.find((candidate) => candidate.id === item.nodeId);
          return node ? `${nodeTypeLabel(node.type)} “${node.title.trim() || 'Untitled'}”` : null;
        })
        .filter((label): label is string => Boolean(label)),
    [canvas, nodeId],
  );
  const anchored = feed.anchors.filter((anchor) => anchor.nodeId === nodeId);
  const currentUserId = auth?.user?.id ?? null;

  const submit = async (): Promise<void> => {
    if (busy || !body.trim()) return;
    setBusy(true);
    setError(null);
    const message = await add(projectId, {
      objectKind: 'node',
      objectId: nodeId,
      body: body.trim(),
      parentId: replyTo,
    });
    setBusy(false);
    if (message) {
      setError(message);
      return;
    }
    setBody('');
    setReplyTo(null);
  };

  const run = async (work: () => Promise<string | null>): Promise<void> => {
    setError(null);
    const message = await work();
    if (message) setError(message);
  };

  return (
    <section className="flex flex-col gap-2" aria-label="Feedback" data-testid="feedback-panel">
      <div className="flex items-center justify-between">
        <h3 className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">Feedback</h3>
        {roots.length > 0 && (
          <span className="font-mono text-[9px] text-muted">
            {roots.filter((comment) => comment.status === 'open' && !comment.deletedAt).length} open
          </span>
        )}
      </div>

      {roots.length === 0 ? (
        <p className="m-0 font-serif text-[12px] leading-[18px] text-muted">
          {canComment ? 'No feedback yet. Ask about this object below.' : 'No feedback on this object.'}
        </p>
      ) : (
        <ul className="m-0 p-0 list-none divide-y divide-rule">
          {roots.map((comment) => (
            <li key={comment.id} className="list-none">
              <ul className="m-0 p-0 list-none">
                <CommentRow
                  comment={comment}
                  onReply={canComment && !comment.deletedAt ? () => setReplyTo(comment.id) : undefined}
                  onResolve={
                    canComment && !comment.deletedAt && (isOwner || currentUserId === comment.authorId)
                      ? () => void run(() => resolve(projectId, comment.id, comment.status !== 'resolved'))
                      : undefined
                  }
                  onDelete={
                    !comment.deletedAt && (isOwner || currentUserId === comment.authorId)
                      ? () => setPendingDelete({ id: comment.id, isReply: false })
                      : undefined
                  }
                />
                {(repliesByParent.get(comment.id) ?? []).map((reply) => (
                  <div key={reply.id} className="pl-4 border-l border-rule">
                    <ul className="m-0 p-0 list-none">
                      <CommentRow
                        comment={reply}
                        onDelete={
                          !reply.deletedAt && (isOwner || currentUserId === reply.authorId)
                            ? () => setPendingDelete({ id: reply.id, isReply: true })
                            : undefined
                        }
                      />
                    </ul>
                  </div>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      {canComment && (
        <div className="flex flex-col gap-1.5">
          {replyTo && (
            <div className="flex items-center justify-between font-mono text-[9px] text-muted">
              <span>Replying to a comment</span>
              <button type="button" onClick={() => setReplyTo(null)} className="hover:underline cursor-pointer">
                Cancel
              </button>
            </div>
          )}
          <textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            rows={3}
            placeholder={replyTo ? 'Write a reply…' : 'Comment on this object…'}
            className="w-full resize-y rounded-sm border border-rule-2 bg-panel px-2 py-1.5 font-serif text-[13px] leading-[19px] text-ink placeholder:text-faint focus:border-ink-strong outline-none"
            data-testid="comment-composer"
          />
          <Button
            size="sm"
            variant="primary"
            onClick={() => void submit()}
            disabled={busy || !body.trim()}
            className="self-end font-mono text-[10px]"
            data-testid="comment-submit"
          >
            {replyTo ? 'Reply' : 'Comment'}
          </Button>
        </div>
      )}

      {error && (
        <p className="m-0 font-mono text-[10px] text-danger" role="alert">
          {error}
        </p>
      )}

      {(affected.length > 0 || anchored.length > 0) && (
        <div className="flex flex-col gap-1 border-t border-rule pt-2" data-testid="feedback-affected">
          <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-muted">Potentially affected</span>
          {affected.map((label) => (
            <span key={label} className="font-serif text-[12px] leading-[17px] text-ink-read">
              {label}
            </span>
          ))}
          {anchored.map((anchor) => (
            <span key={anchor.documentId} className="font-serif text-[12px] leading-[17px] text-ink-read">
              Section anchored in “{anchor.title}”
            </span>
          ))}
        </div>
      )}

      {pendingDelete && (
        <ConfirmDialog
          testId="confirm-delete-comment"
          title={pendingDelete.isReply ? 'Delete this reply?' : 'Delete this comment?'}
          description="The thread keeps a note that it was deleted."
          confirmLabel="Delete"
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            const { id } = pendingDelete;
            setPendingDelete(null);
            void run(() => remove(projectId, id));
          }}
        />
      )}
    </section>
  );
}
