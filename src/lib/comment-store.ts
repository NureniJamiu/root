/**
 * Feedback on research objects (`object_comment`).
 *
 * Comments belong to the object, not to a paragraph, and they keep the
 * semantic fingerprint and a compact snapshot from when they were written.
 * They are never auto-resolved: an object can be edited, or even deleted, and
 * the thread stays readable as the record of what was asked.
 *
 * Visibility is decided by the caller from `Access`: a project-scoped member
 * sees every thread, an object-scoped supervisor sees granted threads plus
 * their own comments, and a viewer sees nothing to write.
 */

import crypto from 'node:crypto';

import type { ObjectKind } from './access';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export interface CommentObject {
  readonly kind: ObjectKind;
  readonly id: string;
}

export interface ObjectComment {
  readonly id: string;
  readonly projectId: string;
  readonly objectKind: ObjectKind;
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
  /** Set on a deleted comment; the body is withheld and replies stay readable. */
  readonly deletedAt: string | null;
  readonly deletedBy: string | null;
  readonly deletedByName: string;
  /** Anchored text range, when the comment is tied to a selection in a document. */
  readonly anchorStart: number | null;
  readonly anchorEnd: number | null;
  readonly anchorQuote: string | null;
  /** Optional suggested replacement text attached to a document comment. */
  readonly suggestion: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The compact object description kept with a comment, so it survives edits. */
export interface CommentObjectSnapshot {
  readonly kind: ObjectKind;
  readonly title: string;
  readonly excerpt?: string;
  readonly typeLabel?: string;
}

export interface CommentRow {
  id: string;
  projectId: string;
  objectKind: string;
  objectId: string;
  parentId: string | null;
  authorId: string;
  authorName: string | null;
  authorEmail: string | null;
  body: string;
  objectFingerprint: string;
  objectSnapshot: string;
  status: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
  deletedByName: string | null;
  anchorStart: number | null;
  anchorEnd: number | null;
  anchorQuote: string | null;
  suggestion: string | null;
  createdAt: string;
  updatedAt: string;
}

function parseSnapshot(raw: string, kind: ObjectKind): CommentObjectSnapshot {
  try {
    const parsed = JSON.parse(raw) as Partial<CommentObjectSnapshot>;
    return {
      kind,
      title: typeof parsed.title === 'string' ? parsed.title : 'Removed object',
      ...(typeof parsed.excerpt === 'string' ? { excerpt: parsed.excerpt } : {}),
      ...(typeof parsed.typeLabel === 'string' ? { typeLabel: parsed.typeLabel } : {}),
    };
  } catch {
    return { kind, title: 'Removed object' };
  }
}

function toComment(row: CommentRow): ObjectComment {
  const kind = row.objectKind as ObjectKind;
  return {
    id: row.id,
    projectId: row.projectId,
    objectKind: kind,
    objectId: row.objectId,
    parentId: row.parentId,
    authorId: row.authorId,
    authorName: row.authorName ?? '',
    authorEmail: row.authorEmail ?? '',
    // A tombstone keeps the thread readable but not its text.
    body: row.deletedAt === null ? row.body : '',
    objectFingerprint: row.objectFingerprint,
    objectSnapshot: parseSnapshot(row.objectSnapshot, kind),
    status: row.status === 'resolved' ? 'resolved' : 'open',
    resolvedBy: row.resolvedBy,
    resolvedAt: row.resolvedAt,
    deletedAt: row.deletedAt,
    deletedBy: row.deletedBy,
    deletedByName: row.deletedByName ?? '',
    anchorStart: row.anchorStart,
    anchorEnd: row.anchorEnd,
    anchorQuote: row.anchorQuote,
    suggestion: row.suggestion,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const SELECT = `
  SELECT c.id, c.projectId, c.objectKind, c.objectId, c.parentId, c.authorId,
         u.name AS authorName, u.email AS authorEmail,
         c.body, c.objectFingerprint, c.objectSnapshot, c.status,
         c.resolvedBy, c.resolvedAt, c.deletedAt, c.deletedBy,
         c.anchorStart, c.anchorEnd, c.anchorQuote, c.suggestion,
         d.name AS deletedByName, c.createdAt, c.updatedAt
    FROM object_comment c
    LEFT JOIN "user" u ON u.id = c.authorId
    LEFT JOIN "user" d ON d.id = c.deletedBy`;

export interface CreateCommentInput {
  readonly projectId: string;
  readonly object: CommentObject;
  readonly authorId: string;
  readonly body: string;
  readonly fingerprint: string;
  readonly snapshot: CommentObjectSnapshot;
  readonly parentId?: string | null;
  readonly anchorStart?: number | null;
  readonly anchorEnd?: number | null;
  readonly anchorQuote?: string | null;
  readonly suggestion?: string | null;
}

export interface CommentStoreOptions {
  readonly now?: () => string;
}

export class CommentError extends Error {
  constructor(
    readonly status: 400 | 404,
    readonly code: 'invalid' | 'not-found',
    message: string,
  ) {
    super(message);
    this.name = 'CommentError';
  }
}

export function createCommentStore(sql: Sql, options: CommentStoreOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());

  async function get(projectId: string, id: string): Promise<ObjectComment | null> {
    const row = await sql.first<CommentRow>(`${SELECT} WHERE c.projectId = ? AND c.id = ?`, projectId, id);
    return row ? toComment(row) : null;
  }

  return {
    async list(projectId: string, filter?: CommentObject): Promise<ObjectComment[]> {
      const where = filter ? 'WHERE c.projectId = ? AND c.objectKind = ? AND c.objectId = ?' : 'WHERE c.projectId = ?';
      const params = filter ? [projectId, filter.kind, filter.id] : [projectId];
      const rows = await sql.all<CommentRow>(`${SELECT} ${where} ORDER BY c.createdAt ASC`, ...params);
      return rows.map(toComment);
    },

    async countOpen(projectId: string): Promise<Array<{ objectKind: ObjectKind; objectId: string; count: number }>> {
      const rows = await sql.all<{ objectKind: string; objectId: string; count: number }>(
        `SELECT objectKind, objectId, COUNT(*) AS count
           FROM object_comment
          WHERE projectId = ? AND status = 'open' AND deletedAt IS NULL AND parentId IS NULL
          GROUP BY objectKind, objectId`,
        projectId,
      );
      return rows.map((row) => ({ objectKind: row.objectKind as ObjectKind, objectId: row.objectId, count: row.count }));
    },

    get,

    async create(input: CreateCommentInput): Promise<ObjectComment> {
      const body = input.body.trim();
      if (!body) throw new CommentError(400, 'invalid', 'Write a comment first.');
      if (body.length > 10_000) throw new CommentError(400, 'invalid', 'Comments are limited to 10,000 characters.');
      let anchorStart: number | null = null;
      let anchorEnd: number | null = null;
      let anchorQuote: string | null = null;
      let suggestion: string | null = null;
      if (input.parentId) {
        const parent = await get(input.projectId, input.parentId);
        if (!parent || parent.deletedAt !== null) {
          throw new CommentError(404, 'not-found', 'The comment being replied to no longer exists.');
        }
        if (parent.parentId) throw new CommentError(400, 'invalid', 'Replies are one level deep.');
        if (parent.objectKind !== input.object.kind || parent.objectId !== input.object.id) {
          throw new CommentError(400, 'invalid', 'A reply must stay on the same object.');
        }
      } else {
        const rawStart = input.anchorStart;
        const rawEnd = input.anchorEnd;
        if (rawStart !== undefined && rawStart !== null || rawEnd !== undefined && rawEnd !== null) {
          if (
            typeof rawStart !== 'number' ||
            typeof rawEnd !== 'number' ||
            !Number.isInteger(rawStart) ||
            !Number.isInteger(rawEnd) ||
            rawStart < 0 ||
            rawEnd <= rawStart
          ) {
            throw new CommentError(400, 'invalid', 'Choose a non-empty text range for an anchored comment.');
          }
          anchorStart = rawStart;
          anchorEnd = rawEnd;
          if (typeof input.anchorQuote === 'string' && input.anchorQuote.trim()) {
            anchorQuote = input.anchorQuote.trim().slice(0, 4000);
          }
        }
        if (typeof input.suggestion === 'string' && input.suggestion.trim()) {
          if (input.suggestion.length > 10_000) {
            throw new CommentError(400, 'invalid', 'Suggestions are limited to 10,000 characters.');
          }
          suggestion = input.suggestion;
        }
      }
      const id = crypto.randomUUID();
      const at = now();
      await sql.run(
        `INSERT INTO object_comment
           (id, projectId, objectKind, objectId, parentId, authorId, body,
            objectFingerprint, objectSnapshot, status, resolvedBy, resolvedAt,
            anchorStart, anchorEnd, anchorQuote, suggestion, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?, ?, ?, ?, ?)`,
        id,
        input.projectId,
        input.object.kind,
        input.object.id,
        input.parentId ?? null,
        input.authorId,
        body,
        input.fingerprint,
        JSON.stringify(input.snapshot),
        anchorStart,
        anchorEnd,
        anchorQuote,
        suggestion,
        at,
        at,
      );
      return (await get(input.projectId, id))!;
    },

    async setStatus(projectId: string, id: string, resolved: boolean, by: string): Promise<ObjectComment | null> {
      const at = now();
      await sql.run(
        `UPDATE object_comment
            SET status = ?, resolvedBy = ?, resolvedAt = ?, updatedAt = ?
          WHERE projectId = ? AND id = ?`,
        resolved ? 'resolved' : 'open',
        resolved ? by : null,
        resolved ? at : null,
        at,
        projectId,
        id,
      );
      return get(projectId, id);
    },

    /**
     * Delete a comment as a tombstone: the API no longer returns its body, but
     * the row, its author and its replies stay so a thread never disappears.
     */
    async remove(projectId: string, id: string, by: string): Promise<ObjectComment | null> {
      const existing = await get(projectId, id);
      if (!existing) return null;
      if (existing.deletedAt !== null) return existing;
      const at = now();
      await sql.run(
        `UPDATE object_comment
            SET deletedAt = ?, deletedBy = ?, updatedAt = ?
          WHERE projectId = ? AND id = ?`,
        at,
        by,
        at,
        projectId,
        id,
      );
      return get(projectId, id);
    },

    /** Statements that remove a project's comments (and any snapshots) with it. */
    removeProjectStatements(projectId: string): SqlStatement[] {
      return [stmt('DELETE FROM object_comment WHERE projectId = ?', projectId)];
    },
  };
}

export type CommentStore = ReturnType<typeof createCommentStore>;
