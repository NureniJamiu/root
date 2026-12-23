/**
 * Document feedback: range-anchored comments with threading, resolve/reopen
 * and optional suggested replacement text.
 *
 * Comments are stored as ordinary `document` object comments with anchor
 * metadata. A new comment can capture the editor's current selection (the
 * quote and ProseMirror range) and propose replacement text.
 */

import { useMemo, useState } from 'react';

import { useOptionalAuth } from '../auth';
import type { ObjectComment } from '../comments/api';
import { useCommentsStore, useProjectComments } from '../comments/store';

export interface CommentSelectionAnchor {
  readonly from: number;
  readonly to: number;
  readonly quote: string;
}

export interface DocumentCommentsPanelProps {
  readonly projectId: string;
  readonly documentId: string;
  readonly canComment: boolean;
  /** The project owner can resolve or delete anyone's thread. */
  readonly isOwner?: boolean;
  readonly selectionAnchor: CommentSelectionAnchor | null;
  readonly onClearSelectionAnchor: () => void;
  readonly onFocusAnchor: (anchor: { readonly from: number; readonly to: number }) => void;
  readonly onClose: () => void;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function DocumentCommentsPanel({
  projectId,
  documentId,
  canComment,
  isOwner = false,
  selectionAnchor,
  onClearSelectionAnchor,
  onFocusAnchor,
  onClose,
}: DocumentCommentsPanelProps): JSX.Element {
  const auth = useOptionalAuth();
  const feed = useProjectComments(projectId);
  const add = useCommentsStore((state) => state.add);
  const resolve = useCommentsStore((state) => state.resolve);
  const remove = useCommentsStore((state) => state.remove);
  const [body, setBody] = useState('');
  const [suggestion, setSuggestion] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const thread = useMemo(
    () =>
      feed.comments
        .filter((comment) => comment.objectKind === 'document' && comment.objectId === documentId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [feed.comments, documentId],
  );
  const roots = thread.filter((comment) => !comment.parentId);
  const repliesByParent = new Map<string, ObjectComment[]>();
  for (const comment of thread) {
    if (!comment.parentId) continue;
    const list = repliesByParent.get(comment.parentId) ?? [];
    list.push(comment);
    repliesByParent.set(comment.parentId, list);
  }
  const currentUserId = auth?.user?.id ?? null;

  const submit = async (): Promise<void> => {
    if (busy || !body.trim()) return;
    setBusy(true);
    setError(null);
    const anchor = replyTo ? null : selectionAnchor;
    const message = await add(projectId, {
      objectKind: 'document',
      objectId: documentId,
      body: body.trim(),
      parentId: replyTo,
      ...(anchor ? { anchorStart: anchor.from, anchorEnd: anchor.to, anchorQuote: anchor.quote } : {}),
      ...(!replyTo && suggestion.trim() ? { suggestion: suggestion.trim() } : {}),
    });
    setBusy(false);
    if (message) {
      setError(message);
      return;
    }
    setBody('');
    setSuggestion('');
    setReplyTo(null);
    if (!replyTo) onClearSelectionAnchor();
  };

  const run = async (work: () => Promise<string | null>): Promise<void> => {
    setError(null);
    const message = await work();
    if (message) setError(message);
  };

  return (
    <aside className="doc-comments-panel" aria-label="Document comments" data-testid="doc-comments-panel">
      <div className="doc-comments-head">
        <span className="font-sans text-[12px] font-medium text-ink-strong">
          Comments {roots.length > 0 ? `(${roots.filter((c) => c.status === 'open' && !c.deletedAt).length} open)` : ''}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="font-sans text-[11px] text-muted hover:text-ink-strong cursor-pointer px-1.5 py-1 rounded-[6px] hover:bg-sunken"
          aria-label="Close comments"
          data-testid="btn-doc-comments-close"
        >
          ✕
        </button>
      </div>

      {roots.length === 0 ? (
        <p className="px-3 py-2 m-0 font-sans text-[11px] leading-[17px] text-muted">
          {canComment
            ? 'Select text in the document and choose Comment to leave range-anchored feedback.'
            : 'No comments on this document.'}
        </p>
      ) : (
        <ul className="doc-comments-list" data-testid="doc-comments-list">
          {roots.map((comment) => {
            const replies = repliesByParent.get(comment.id) ?? [];
            const renderRow = (item: ObjectComment, reply: boolean): JSX.Element => {
              const deleted = item.deletedAt !== null;
              return (
                <li
                  key={item.id}
                  className={reply ? 'doc-comment-row is-reply' : 'doc-comment-row'}
                  data-testid={deleted ? `comment-deleted-${item.id}` : `comment-${item.id}`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-sans text-[12px] font-medium text-ink-strong truncate">
                      {item.authorName || item.authorEmail || 'Someone'}
                    </span>
                    <span className="font-sans text-[11px] text-muted shrink-0">{formatWhen(item.createdAt)}</span>
                  </div>
                  {!reply && item.anchorQuote && (
                    <button
                      type="button"
                      disabled={item.anchorStart === null || item.anchorEnd === null}
                      onClick={() => {
                        if (item.anchorStart !== null && item.anchorEnd !== null) {
                          onFocusAnchor({ from: item.anchorStart, to: item.anchorEnd });
                        }
                      }}
                      className="doc-comment-anchor text-left font-sans text-[11px] italic text-muted hover:text-ink-strong cursor-pointer"
                      title="Select anchored text"
                    >
                      “{item.anchorQuote}”
                    </button>
                  )}
                  {deleted ? (
                    <p className="m-0 font-sans text-[11px] italic text-muted">Deleted</p>
                  ) : (
                    <p className="m-0 whitespace-pre-wrap font-sans text-[12.5px] leading-[18px] text-ink-read">
                      {item.body}
                    </p>
                  )}
                  {!deleted && item.suggestion && (
                    <p className="m-0 font-sans text-[11.5px] leading-[17px] text-ink-read" data-testid={`comment-suggestion-${item.id}`}>
                      <span className="uppercase tracking-[0.05em] text-faint">Suggestion: </span>
                      {item.suggestion}
                    </p>
                  )}
                  {!deleted && (
                    <div className="flex items-center gap-3">
                      {canComment && !reply && (
                        <button
                          type="button"
                          onClick={() => setReplyTo(comment.id)}
                          className="font-sans text-[11px] text-topic hover:underline cursor-pointer"
                        >
                          Reply
                        </button>
                      )}
                      {canComment && (isOwner || currentUserId === item.authorId) && (
                        <button
                          type="button"
                          onClick={() => void run(() => resolve(projectId, comment.id, comment.status !== 'resolved'))}
                          className="font-sans text-[11px] text-muted hover:underline cursor-pointer"
                          data-testid={`comment-resolve-${comment.id}`}
                        >
                          {comment.status === 'open' ? 'Resolve' : 'Reopen'}
                        </button>
                      )}
                      {(isOwner || currentUserId === item.authorId || currentUserId === null) && !reply && (
                        <button
                          type="button"
                          onClick={() => void run(() => remove(projectId, item.id))}
                          className="font-sans text-[11px] text-danger hover:underline cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                      {item.status === 'resolved' && (
                        <span className="font-sans text-[11px] uppercase text-muted">Resolved</span>
                      )}
                    </div>
                  )}
                </li>
              );
            };
            return (
              <li key={comment.id} className="list-none">
                <ul className="m-0 p-0 list-none">
                  {renderRow(comment, false)}
                  {replies.map((reply) => renderRow(reply, true))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}

      {canComment && (
        <div className="doc-comment-composer">
          {selectionAnchor && !replyTo && (
            <div className="doc-comment-selection" data-testid="doc-comment-anchor-preview">
              <span className="flex-1 min-w-0 truncate italic">“{selectionAnchor.quote}”</span>
              <button type="button" onClick={onClearSelectionAnchor} className="cursor-pointer hover:underline">
                Clear
              </button>
            </div>
          )}
          {replyTo && (
            <div className="flex items-center justify-between font-sans text-[11px] text-muted">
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
            placeholder={replyTo ? 'Write a reply…' : 'Comment on this text…'}
            className="w-full resize-y rounded-sm border border-rule-2 bg-panel px-2 py-1.5 font-sans text-[13px] leading-[19px] text-ink placeholder:text-faint focus:border-ink-strong outline-none"
            data-testid="doc-comment-composer"
          />
          {!replyTo && (
            <input
              value={suggestion}
              onChange={(event) => setSuggestion(event.target.value)}
              placeholder="Optional suggested replacement"
              aria-label="Optional suggested replacement"
              className="w-full rounded-sm border border-rule-2 bg-panel px-2 py-1 font-sans text-[12px] text-ink placeholder:text-faint focus:border-ink-strong outline-none"
              data-testid="doc-comment-suggestion-input"
            />
          )}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || !body.trim()}
            className="self-end h-7 px-3 rounded-[6px] bg-accent text-on-accent font-sans text-[11px] hover:bg-accent-strong cursor-pointer disabled:opacity-50"
            data-testid="doc-comment-submit"
          >
            {replyTo ? 'Reply' : selectionAnchor ? 'Comment on selection' : 'Comment'}
          </button>
          {error && (
            <p className="m-0 font-sans text-[11px] text-danger" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
