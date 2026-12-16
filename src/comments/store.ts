/**
 * The workbench's comments cache: one feed per project, loaded when the
 * project opens. Node cards read the open count, the inspector reads the
 * thread and composer, and mutations keep both in step.
 */

import { create } from 'zustand';

import type { CommentAnchor, CommentCount, CommentObjectKind, ObjectComment } from './api';
import { deleteComment, fetchComments, postComment, setCommentStatus } from './api';
import type { NewComment } from './api';

export interface ProjectComments {
  readonly comments: readonly ObjectComment[];
  readonly counts: readonly CommentCount[];
  readonly anchors: readonly CommentAnchor[];
  readonly loaded: boolean;
  readonly error: string | null;
}

const EMPTY: ProjectComments = { comments: [], counts: [], anchors: [], loaded: false, error: null };

interface CommentsStore {
  readonly byProject: Readonly<Record<string, ProjectComments>>;
  /** The project whose card badges are on screen. */
  readonly activeProjectId: string | null;
  setActive: (projectId: string | null) => void;
  load: (projectId: string) => Promise<void>;
  add: (projectId: string, input: NewComment) => Promise<string | null>;
  resolve: (projectId: string, commentId: string, resolved: boolean) => Promise<string | null>;
  remove: (projectId: string, commentId: string) => Promise<string | null>;
}

function countsFor(comments: readonly ObjectComment[]): CommentCount[] {
  const counts = new Map<string, CommentCount>();
  for (const comment of comments) {
    if (comment.status !== 'open' || comment.parentId || comment.deletedAt) continue;
    const key = `${comment.objectKind}:${comment.objectId}`;
    const existing = counts.get(key);
    counts.set(key, {
      objectKind: comment.objectKind,
      objectId: comment.objectId,
      count: (existing?.count ?? 0) + 1,
    });
  }
  return [...counts.values()];
}

function withComments(current: ProjectComments, comments: readonly ObjectComment[]): ProjectComments {
  return { ...current, comments, counts: countsFor(comments) };
}

export const useCommentsStore = create<CommentsStore>((set, get) => ({
  byProject: {},
  activeProjectId: null,

  setActive(projectId) {
    set({ activeProjectId: projectId });
  },

  async load(projectId) {
    const current = get().byProject[projectId] ?? EMPTY;
    if (current.loaded) return;
    const feed = await fetchComments(projectId);
    set((state) => ({
      byProject: {
        ...state.byProject,
        [projectId]: feed
          ? {
              comments: feed.comments,
              counts: feed.counts,
              anchors: feed.anchors,
              loaded: true,
              error: null,
            }
          : { ...current, loaded: true, error: 'Could not load feedback.' },
      },
    }));
  },

  async add(projectId, input) {
    const { comment, error } = await postComment(projectId, input);
    if (!comment) return error ?? 'Could not add the comment';
    set((state) => {
      const current = state.byProject[projectId] ?? EMPTY;
      return {
        byProject: {
          ...state.byProject,
          [projectId]: withComments({ ...current, loaded: true }, [...current.comments, comment]),
        },
      };
    });
    return null;
  },

  async resolve(projectId, commentId, resolved) {
    const { comment, error } = await setCommentStatus(projectId, commentId, resolved ? 'resolved' : 'open');
    if (!comment) return error ?? 'Could not update the comment';
    set((state) => {
      const current = state.byProject[projectId] ?? EMPTY;
      return {
        byProject: {
          ...state.byProject,
          [projectId]: withComments(
            current,
            current.comments.map((item) => (item.id === comment.id ? comment : item)),
          ),
        },
      };
    });
    return null;
  },

  async remove(projectId, commentId) {
    const result = await deleteComment(projectId, commentId);
    if (!result.ok) return result.error ?? 'Could not delete the comment';
    set((state) => {
      const current = state.byProject[projectId] ?? EMPTY;
      return {
        byProject: {
          ...state.byProject,
          [projectId]: withComments(
            current,
            // Keep the tombstone (and its replies) so the thread stays readable.
            current.comments.map((item) => (item.id === commentId ? (result.comment ?? item) : item)),
          ),
        },
      };
    });
    return null;
  },
}));

/** The feed for one project, with its loader; safe to call from any component. */
export function useProjectComments(projectId: string | null): ProjectComments {
  const feed = useCommentsStore((state) => (projectId ? state.byProject[projectId] : undefined));
  return feed ?? EMPTY;
}

export function openCommentCount(
  comments: readonly ObjectComment[],
  kind: CommentObjectKind,
  id: string,
): number {
  return comments.filter(
    (comment) =>
      comment.objectKind === kind &&
      comment.objectId === id &&
      comment.status === 'open' &&
      !comment.parentId &&
      !comment.deletedAt,
  ).length;
}
