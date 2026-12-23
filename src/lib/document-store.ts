/**
 * Research documents and the images pasted into them, on SQLite or D1.
 *
 * Documents belong to a project and are saved on their own, not inside the
 * canvas JSON: they change at typing speed and can be large, while a canvas
 * save rewrites the whole canvas. Every function takes the owning `userId`
 * and only touches documents of that user's projects.
 *
 *   - Content is TipTap JSON. It is checked against the same ProseMirror
 *     schema the editor uses (`editor/schema.ts`), links and images with an
 *     unsafe address are dropped, and anything that does not fit is refused.
 *   - Each save carries the `revision` it was based on; a stale one is refused
 *     with 409 so two open tabs cannot silently overwrite each other.
 *   - `document_link` is rebuilt on every save from the ideas the document
 *     mentions or embeds, so backlinks never need to load every document.
 */

import crypto from 'node:crypto';
import type { JSONContent } from '@tiptap/core';
import { z } from 'zod';

import {
  countWords,
  documentSchema,
  emptyDocument,
  extractLinks,
  isAllowedHref,
} from '../editor/schema';
import {
  DOCUMENT_SCHEMA_VERSION,
  documentStructureSchema,
  emptyDocumentStructure,
  migrateDocumentStructure,
  reconcileStructureWithContent,
} from '../editor/structure';
import type { DocumentStructure } from '../editor/structure';
import { blobKeys } from './blob-store';
import type { BlobStore } from './blob-store';
import { bytesOf, stmt } from './sql';
import { diffDocumentVersions } from './version-diff';
import type { VersionDiff } from './version-diff';
import type { Sql, SqlStatement, SqlValue } from './sql';

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

export const DOCUMENT_TITLE_MAX = 200;
/** Largest document accepted, measured as its JSON text. */
export const DOCUMENT_CONTENT_MAX_BYTES = 2 * 1024 * 1024;
/** Largest image accepted for a document. */
export const ASSET_MAX_BYTES = 5 * 1024 * 1024;
export const ASSET_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export interface DocumentSummary {
  id: string;
  projectId: string;
  title: string;
  wordCount: number;
  revision: number;
  schemaVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDetail extends DocumentSummary {
  content: JSONContent;
  structure: DocumentStructure;
}

/** A saved point in a document's history. */
export interface DocumentVersionSummary {
  readonly id: string;
  readonly documentId: string;
  readonly projectId: string;
  readonly version: number;
  readonly title: string;
  readonly wordCount: number;
  readonly authorId: string;
  readonly authorName: string;
  readonly summary: string;
  readonly restoredFromVersion: number | null;
  readonly createdAt: string;
}

export interface DocumentVersionDetail extends DocumentVersionSummary {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
}

interface DocumentVersionRow extends DocumentVersionSummary {
  content: string;
  structure: string | null;
}

/** Indexed region record linking a canvas node to an anchored section in a document. */
export interface ProjectDocumentRegionRow {
  documentId: string;
  regionId: string;
  nodeId: string;
  headingBlockId: string | null;
  nodeFingerprint: string;
  ownership: 'generated' | 'researcher-owned';
}

/** idea id → ids of the documents that mention or embed it. */
export type Backlinks = Record<string, string[]>;

export class DocumentError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413,
    readonly code: 'invalid' | 'not-found' | 'conflict' | 'too-large',
    message: string,
    readonly current?: DocumentDetail,
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}

/* -------------------------------------------------------------------------- */
/* Content checks                                                             */
/* -------------------------------------------------------------------------- */

/** Images in a document must be ones uploaded to this project, or https. */
function isAllowedImageSrc(src: unknown, projectId: string): boolean {
  if (typeof src !== 'string') return false;
  if (src.startsWith(`/api/projects/${projectId}/assets/`)) return true;
  return /^https:\/\//i.test(src);
}

/** Drop unsafe links and images; everything else is kept as sent. */
function sanitize(node: JSONContent, projectId: string): JSONContent | null {
  if (node.type === 'image' && !isAllowedImageSrc(node.attrs?.src, projectId)) return null;
  const out: JSONContent = { ...node };
  if (node.marks) {
    out.marks = node.marks.filter(
      (m) => m.type !== 'link' || (typeof m.attrs?.href === 'string' && isAllowedHref(m.attrs.href)),
    );
  }
  if (node.content) {
    out.content = node.content.flatMap((child) => {
      const clean = sanitize(child, projectId);
      return clean ? [clean] : [];
    });
  }
  return out;
}

/** Validate content against the editor's schema; returns the normalised JSON. */
export function checkContent(content: unknown, projectId: string): JSONContent {
  if (typeof content !== 'object' || content === null || (content as JSONContent).type !== 'doc') {
    throw new DocumentError(400, 'invalid', 'content must be a document');
  }
  const size = Buffer.byteLength(JSON.stringify(content));
  if (size > DOCUMENT_CONTENT_MAX_BYTES) {
    throw new DocumentError(413, 'too-large', 'this document is too large to save');
  }
  const clean = sanitize(content as JSONContent, projectId) as JSONContent;
  try {
    const node = documentSchema().nodeFromJSON(clean);
    node.check();
    return node.toJSON() as JSONContent;
  } catch (err) {
    throw new DocumentError(400, 'invalid', `content does not fit the document schema: ${(err as Error).message}`);
  }
}

/* -------------------------------------------------------------------------- */
/* Input validation                                                           */
/* -------------------------------------------------------------------------- */

const createInputSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().max(DOCUMENT_TITLE_MAX).optional(),
  content: z.unknown().optional(),
  structure: documentStructureSchema.optional(),
});

const updateInputSchema = z.object({
  title: z.string().max(DOCUMENT_TITLE_MAX).optional(),
  content: z.unknown().optional(),
  structure: documentStructureSchema.optional(),
  schemaVersion: z.number().int().positive().optional(),
  baseRevision: z.number().int().positive(),
});

function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new DocumentError(400, 'invalid', message);
  }
  return result.data;
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

interface DocumentRow extends DocumentSummary {
  schemaVersion: number;
  content: string;
  structure: string | null;
}

const SUMMARY_COLUMNS = 'id, projectId, title, wordCount, revision, schemaVersion, createdAt, updatedAt';
const SELECT_ROW = `SELECT ${SUMMARY_COLUMNS}, content, (SELECT structure FROM document_structure WHERE documentId = document.id) AS structure FROM document WHERE id = ? AND projectId = ? AND userId = ?`;

/**
 * Documents for `sql`. With `blobs`, uploaded images go to blob storage (R2
 * on Workers) and `project_asset` keeps only their type.
 */
export function createDocumentStore(sql: Sql, blobs?: BlobStore) {
  async function requireProject(userId: string, projectId: string): Promise<void> {
    if (!(await sql.first('SELECT 1 FROM project WHERE id = ? AND userId = ?', projectId, userId))) {
      throw new DocumentError(404, 'not-found', 'Project not found');
    }
  }

  /**
   * The writes that replace a document's links. `when` is an SQL condition
   * (with its parameters) that must hold for them to apply.
   */
  function linkWrites(
    documentId: string,
    projectId: string,
    content: JSONContent,
    when: { sql: string; params: SqlValue[] } = { sql: '1', params: [] },
  ): SqlStatement[] {
    const { mentions, embeds, libraryMentions } = extractLinks(content);
    const links = [
      ...[...mentions].map((nodeId) => [nodeId, 'mention'] as const),
      ...[...embeds].map((nodeId) => [nodeId, 'embed'] as const),
      ...[...libraryMentions].map((entryId) => [entryId, 'library-mention'] as const),
    ];
    return [
      stmt(`DELETE FROM document_link WHERE documentId = ? AND ${when.sql}`, documentId, ...when.params),
      ...links.map(([nodeId, kind]) =>
        stmt(
          `INSERT OR IGNORE INTO document_link (documentId, projectId, nodeId, kind) SELECT ?, ?, ?, ? WHERE ${when.sql}`,
          documentId,
          projectId,
          nodeId,
          kind,
          ...when.params,
        ),
      ),
    ];
  }

  function regionWrites(
    documentId: string,
    projectId: string,
    userId: string,
    structure: DocumentStructure,
    now: string,
    when: { sql: string; params: SqlValue[] } = { sql: '1', params: [] },
  ): SqlStatement[] {
    const regionRows: Array<{
      regionId: string;
      nodeId: string;
      headingBlockId: string | null;
      nodeFingerprint: string;
      ownership: string;
    }> = [];
    for (const reg of structure.regions) {
      for (const nodeId of reg.sourceNodeIds) {
        const snap = reg.nodeSnapshots[nodeId];
        regionRows.push({
          regionId: reg.id,
          nodeId,
          headingBlockId: reg.headingBlockId || null,
          nodeFingerprint: snap?.fingerprint ?? 'unknown',
          ownership: reg.ownership,
        });
      }
    }
    return [
      stmt(
        `INSERT OR REPLACE INTO document_structure (documentId, projectId, userId, structure, updatedAt)
         SELECT ?, ?, ?, ?, ? WHERE ${when.sql}`,
        documentId,
        projectId,
        userId,
        JSON.stringify(structure),
        now,
        ...when.params,
      ),
      stmt(`DELETE FROM document_region WHERE documentId = ? AND ${when.sql}`, documentId, ...when.params),
      ...regionRows.map((r) =>
        stmt(
          `INSERT OR REPLACE INTO document_region (documentId, projectId, regionId, nodeId, headingBlockId, nodeFingerprint, ownership)
           SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${when.sql}`,
          documentId,
          projectId,
          r.regionId,
          r.nodeId,
          r.headingBlockId,
          r.nodeFingerprint,
          r.ownership,
          ...when.params,
        ),
      ),
    ];
  }

  function toDetail(row: DocumentRow): DocumentDetail {
    let content: JSONContent;
    try {
      content = JSON.parse(row.content) as JSONContent;
    } catch {
      content = emptyDocument();
    }
    const structure = migrateDocumentStructure(row.structure);
    const { content: _raw, structure: _rawStruct, ...summary } = row;
    return { ...summary, schemaVersion: DOCUMENT_SCHEMA_VERSION, content, structure };
  }

  return {
    async list(userId: string, projectId: string): Promise<DocumentSummary[]> {
      await requireProject(userId, projectId);
      return sql.all<DocumentSummary>(
        `SELECT ${SUMMARY_COLUMNS} FROM document WHERE projectId = ? AND userId = ? ORDER BY updatedAt DESC`,
        projectId,
        userId,
      );
    },

    async get(userId: string, projectId: string, id: string): Promise<DocumentDetail | null> {
      await requireProject(userId, projectId);
      const row = await sql.first<DocumentRow>(SELECT_ROW, id, projectId, userId);
      return row ? toDetail(row) : null;
    },

    async create(
      userId: string,
      projectId: string,
      input: unknown,
      options: { readonly actorId?: string } = {},
    ): Promise<DocumentDetail> {
      await requireProject(userId, projectId);
      const body = parseInput(createInputSchema, input);
      const id = body.id ?? crypto.randomUUID();
      if (await sql.first('SELECT 1 FROM document WHERE id = ?', id)) {
        throw new DocumentError(409, 'conflict', 'a document with this id already exists');
      }
      const content = checkContent(body.content ?? emptyDocument(), projectId);
      const structure = reconcileStructureWithContent(content, body.structure ?? emptyDocumentStructure());
      const title = body.title?.trim() || 'Untitled document';
      const now = new Date().toISOString();
      const wordCount = countWords(content);
      await sql.batch([
        stmt(
          `INSERT INTO document (id, projectId, userId, title, content, schemaVersion, revision, wordCount, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
          id,
          projectId,
          userId,
          title,
          JSON.stringify(content),
          DOCUMENT_SCHEMA_VERSION,
          wordCount,
          now,
          now,
        ),
        ...linkWrites(id, projectId, content),
        ...regionWrites(id, projectId, userId, structure, now),
        stmt(
          `INSERT INTO document_version
             (id, documentId, projectId, version, title, content, structure, wordCount, authorId, summary, restoredFromVersion, createdAt)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          crypto.randomUUID(),
          id,
          projectId,
          title,
          JSON.stringify(content),
          JSON.stringify(structure),
          wordCount,
          options.actorId ?? userId,
          'Initial version',
          now,
        ),
      ]);
      return {
        id,
        projectId,
        title,
        wordCount,
        revision: 1,
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
        createdAt: now,
        updatedAt: now,
        content,
        structure,
      };
    },

    /**
     * Save a document. Refused with 409 (carrying the current version) when
     * `baseRevision` is not the stored revision.
     */
    async update(
      userId: string,
      projectId: string,
      id: string,
      input: unknown,
      options: { readonly actorId?: string } = {},
    ): Promise<DocumentSummary> {
      await requireProject(userId, projectId);
      const body = parseInput(updateInputSchema, input);
      const content = body.content === undefined ? undefined : checkContent(body.content, projectId);
      const conflict = async (): Promise<never> => {
        const current = await sql.first<DocumentRow>(SELECT_ROW, id, projectId, userId);
        if (!current) throw new DocumentError(404, 'not-found', 'Document not found');
        throw new DocumentError(409, 'conflict', 'This document was changed somewhere else', toDetail(current));
      };

      const row = await sql.first<DocumentRow>(SELECT_ROW, id, projectId, userId);
      if (!row) throw new DocumentError(404, 'not-found', 'Document not found');
      // Downgrade guard: reject explicitly downgraded saves from a stale v1 client once upgraded to v2.
      if (row.schemaVersion >= DOCUMENT_SCHEMA_VERSION && body.schemaVersion !== undefined && body.schemaVersion < DOCUMENT_SCHEMA_VERSION) {
        throw new DocumentError(
          409,
          'conflict',
          'This document uses a newer format. Reload to continue.',
          toDetail(row),
        );
      }
      if (row.revision !== body.baseRevision) return conflict();

      // Strictly later than the version read, so this save's (revision, updatedAt) is its own.
      const now = new Date(Math.max(Date.now(), Date.parse(row.updatedAt) + 1)).toISOString();
      const title = body.title === undefined ? row.title : body.title.trim() || 'Untitled document';
      const nextContent =
        content !== undefined
          ? content
          : (() => {
              try {
                return JSON.parse(row.content) as JSONContent;
              } catch {
                return emptyDocument();
              }
            })();
      const baseStructure = body.structure ?? migrateDocumentStructure(row.structure);
      const nextStructure = reconcileStructureWithContent(nextContent, baseStructure);
      const serialized = content === undefined ? row.content : JSON.stringify(content);
      const wordCount = content === undefined ? row.wordCount : countWords(content);
      const revision = row.revision + 1;
      const storedGuard = {
        sql: 'EXISTS (SELECT 1 FROM document WHERE id = ? AND revision = ? AND updatedAt = ?)',
        params: [id, revision, now] as SqlValue[],
      };
      // The update only applies if nobody saved since we read; the links and regions only
      // if this very save (this revision and timestamp) is the one stored.
      const previousStructure = migrateDocumentStructure(row.structure);
      const meaningful =
        title !== row.title ||
        serialized !== row.content ||
        JSON.stringify(nextStructure) !== JSON.stringify(previousStructure);
      const versionNumber = meaningful
        ? ((await sql.first<{ maxVersion: number | null }>(
            'SELECT MAX(version) AS maxVersion FROM document_version WHERE documentId = ?',
            id,
          ))?.maxVersion ?? 0) + 1
        : null;
      const results = await sql.batch([
        stmt(
          `UPDATE document SET title = ?, content = ?, schemaVersion = ?, revision = ?, wordCount = ?, updatedAt = ?
           WHERE id = ? AND projectId = ? AND userId = ? AND revision = ?`,
          title,
          serialized,
          DOCUMENT_SCHEMA_VERSION,
          revision,
          wordCount,
          now,
          id,
          projectId,
          userId,
          row.revision,
        ),
        ...(content === undefined ? [] : linkWrites(id, projectId, content, storedGuard)),
        ...(content === undefined && body.structure === undefined
          ? []
          : regionWrites(id, projectId, userId, nextStructure, now, storedGuard)),
        ...(versionNumber === null
          ? []
          : [
              stmt(
                `INSERT INTO document_version
                   (id, documentId, projectId, version, title, content, structure, wordCount, authorId, summary, restoredFromVersion, createdAt)
                 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?
                  WHERE ${storedGuard.sql}`,
                crypto.randomUUID(),
                id,
                projectId,
                versionNumber,
                title,
                serialized,
                JSON.stringify(nextStructure),
                wordCount,
                options.actorId ?? userId,
                'Document saved',
                now,
                ...storedGuard.params,
              ),
            ]),
      ]);
      if (results[0]!.changes === 0) return conflict();
      return {
        id,
        projectId,
        title,
        wordCount,
        revision,
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
        createdAt: row.createdAt,
        updatedAt: now,
      };
    },

    async remove(userId: string, projectId: string, id: string): Promise<boolean> {
      await requireProject(userId, projectId);
      const owned = 'EXISTS (SELECT 1 FROM document WHERE id = ? AND projectId = ? AND userId = ?)';
      const results = await sql.batch([
        stmt(`DELETE FROM document_link WHERE documentId = ? AND ${owned}`, id, id, projectId, userId),
        stmt(`DELETE FROM document_region WHERE documentId = ? AND ${owned}`, id, id, projectId, userId),
        stmt(`DELETE FROM document_structure WHERE documentId = ? AND ${owned}`, id, id, projectId, userId),
        stmt(`DELETE FROM submission_package WHERE documentId = ? AND ${owned}`, id, id, projectId, userId),
        stmt(`DELETE FROM document_version WHERE documentId = ? AND ${owned}`, id, id, projectId, userId),
        stmt('DELETE FROM document WHERE id = ? AND projectId = ? AND userId = ?', id, projectId, userId),
      ]);
      return results[5]!.changes > 0;
    },

    /**
     * The writes that remove every document, link and asset of a project
     * (the project is being deleted), for one batch with the project's own.
     * Blob storage is cleared by `removeProjectBlobs` once they have run.
     */
    removeProjectStatements(projectId: string): SqlStatement[] {
      return [
        stmt('DELETE FROM document_link WHERE projectId = ?', projectId),
        stmt('DELETE FROM document_region WHERE projectId = ?', projectId),
        stmt('DELETE FROM document_structure WHERE projectId = ?', projectId),
        stmt('DELETE FROM submission_package WHERE projectId = ?', projectId),
        stmt('DELETE FROM formatting_profile WHERE projectId = ?', projectId),
        stmt('DELETE FROM document_version WHERE projectId = ?', projectId),
        stmt('DELETE FROM document WHERE projectId = ?', projectId),
        stmt('DELETE FROM project_asset WHERE projectId = ?', projectId),
      ];
    },

    /** Delete a deleted project's images from blob storage. */
    async removeProjectBlobs(projectId: string): Promise<void> {
      await blobs?.deletePrefix(blobKeys.project(projectId));
    },

    async backlinks(userId: string, projectId: string): Promise<Backlinks> {
      await requireProject(userId, projectId);
      const out: Backlinks = {};
      const rows = await sql.all<{ nodeId: string; documentId: string }>(
        `SELECT l.nodeId, l.documentId FROM document_link l
         JOIN document d ON d.id = l.documentId
         WHERE l.projectId = ? AND d.userId = ?`,
        projectId,
        userId,
      );
      for (const { nodeId, documentId } of rows) {
        const list = (out[nodeId] ??= []);
        if (!list.includes(documentId)) list.push(documentId);
      }
      return out;
    },

    /** Return all indexed anchored regions across a project's documents. */
    async projectRegions(userId: string, projectId: string): Promise<ProjectDocumentRegionRow[]> {
      await requireProject(userId, projectId);
      return sql.all<ProjectDocumentRegionRow>(
        `SELECT r.documentId, r.regionId, r.nodeId, r.headingBlockId, r.nodeFingerprint, r.ownership
         FROM document_region r
         JOIN document d ON d.id = r.documentId
         WHERE r.projectId = ? AND d.userId = ?`,
        projectId,
        userId,
      );
    },

    /* ----------------------------- version history ----------------------------- */

    async listVersions(userId: string, projectId: string, documentId: string): Promise<DocumentVersionSummary[]> {
      await requireProject(userId, projectId);
      if (!(await sql.first('SELECT 1 FROM document WHERE id = ? AND projectId = ? AND userId = ?', documentId, projectId, userId))) {
        throw new DocumentError(404, 'not-found', 'Document not found');
      }
      return sql.all<DocumentVersionSummary>(
        `SELECT v.id, v.documentId, v.projectId, v.version, v.title, v.wordCount,
                v.authorId, COALESCE(u.name, '') AS authorName, v.summary,
                v.restoredFromVersion, v.createdAt
           FROM document_version v
           LEFT JOIN "user" u ON u.id = v.authorId
          WHERE v.documentId = ? AND v.projectId = ?
          ORDER BY v.version DESC`,
        documentId,
        projectId,
      );
    },

    async getVersion(
      userId: string,
      projectId: string,
      documentId: string,
      version: number,
    ): Promise<DocumentVersionDetail | null> {
      await requireProject(userId, projectId);
      if (!(await sql.first('SELECT 1 FROM document WHERE id = ? AND projectId = ? AND userId = ?', documentId, projectId, userId))) {
        return null;
      }
      const row = await sql.first<DocumentVersionRow>(
        `SELECT v.id, v.documentId, v.projectId, v.version, v.title, v.wordCount,
                v.authorId, COALESCE(u.name, '') AS authorName, v.summary,
                v.restoredFromVersion, v.createdAt, v.content, v.structure
           FROM document_version v
           LEFT JOIN "user" u ON u.id = v.authorId
          WHERE v.documentId = ? AND v.projectId = ? AND v.version = ?`,
        documentId,
        projectId,
        version,
      );
      if (!row) return null;
      let content: JSONContent;
      try {
        content = JSON.parse(row.content) as JSONContent;
      } catch {
        content = emptyDocument();
      }
      return {
        ...row,
        content,
        structure: migrateDocumentStructure(row.structure),
      };
    },

    async diffVersions(
      userId: string,
      projectId: string,
      documentId: string,
      fromVersion: number,
      toVersion: number,
    ): Promise<VersionDiff> {
      const [from, to] = await Promise.all([
        this.getVersion(userId, projectId, documentId, fromVersion),
        this.getVersion(userId, projectId, documentId, toVersion),
      ]);
      if (!from || !to) throw new DocumentError(404, 'not-found', 'Document version not found');
      return diffDocumentVersions(fromVersion, toVersion, from.content, to.content);
    },

    /**
     * Restore an earlier snapshot by writing it as a new document revision and
     * appending a history entry. Existing versions are never modified or removed.
     */
    async restoreVersion(
      userId: string,
      projectId: string,
      documentId: string,
      version: number,
      input: { readonly baseRevision?: number } = {},
      options: { readonly actorId?: string } = {},
    ): Promise<DocumentDetail> {
      await requireProject(userId, projectId);
      const row = await sql.first<DocumentRow>(SELECT_ROW, documentId, projectId, userId);
      if (!row) throw new DocumentError(404, 'not-found', 'Document not found');
      const target = await sql.first<DocumentVersionRow>(
        `SELECT v.id, v.documentId, v.projectId, v.version, v.title, v.wordCount,
                v.authorId, COALESCE(u.name, '') AS authorName, v.summary,
                v.restoredFromVersion, v.createdAt, v.content, v.structure
           FROM document_version v
           LEFT JOIN "user" u ON u.id = v.authorId
          WHERE v.documentId = ? AND v.projectId = ? AND v.version = ?`,
        documentId,
        projectId,
        version,
      );
      if (!target) throw new DocumentError(404, 'not-found', 'Document version not found');
      if (input.baseRevision !== undefined && row.revision !== input.baseRevision) {
        throw new DocumentError(409, 'conflict', 'This document was changed somewhere else', toDetail(row));
      }
      let targetContent: JSONContent;
      try {
        targetContent = JSON.parse(target.content) as JSONContent;
      } catch {
        targetContent = emptyDocument();
      }
      const targetTitle = target.title.trim() || 'Untitled document';
      const nextStructure = reconcileStructureWithContent(targetContent, migrateDocumentStructure(target.structure));
      const wordCount = countWords(targetContent);
      const now = new Date(Math.max(Date.now(), Date.parse(row.updatedAt) + 1)).toISOString();
      const revision = row.revision + 1;
      const versionNumber = ((await sql.first<{ maxVersion: number | null }>(
        'SELECT MAX(version) AS maxVersion FROM document_version WHERE documentId = ?',
        documentId,
      ))?.maxVersion ?? 0) + 1;
      const storedGuard = {
        sql: 'EXISTS (SELECT 1 FROM document WHERE id = ? AND revision = ? AND updatedAt = ?)',
        params: [documentId, revision, now] as SqlValue[],
      };
      const serialized = JSON.stringify(targetContent);
      const results = await sql.batch([
        stmt(
          `UPDATE document SET title = ?, content = ?, schemaVersion = ?, revision = ?, wordCount = ?, updatedAt = ?
           WHERE id = ? AND projectId = ? AND userId = ? AND revision = ?`,
          targetTitle,
          serialized,
          DOCUMENT_SCHEMA_VERSION,
          revision,
          wordCount,
          now,
          documentId,
          projectId,
          userId,
          row.revision,
        ),
        ...linkWrites(documentId, projectId, targetContent, storedGuard),
        ...regionWrites(documentId, projectId, userId, nextStructure, now, storedGuard),
        stmt(
          `INSERT INTO document_version
             (id, documentId, projectId, version, title, content, structure, wordCount, authorId, summary, restoredFromVersion, createdAt)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${storedGuard.sql}`,
          crypto.randomUUID(),
          documentId,
          projectId,
          versionNumber,
          targetTitle,
          serialized,
          JSON.stringify(nextStructure),
          wordCount,
          options.actorId ?? userId,
          `Restored from version ${version}`,
          version,
          now,
          ...storedGuard.params,
        ),
      ]);
      if (results[0]!.changes === 0) {
        const current = await sql.first<DocumentRow>(SELECT_ROW, documentId, projectId, userId);
        if (!current) throw new DocumentError(404, 'not-found', 'Document not found');
        throw new DocumentError(409, 'conflict', 'This document was changed somewhere else', toDetail(current));
      }
      return {
        id: documentId,
        projectId,
        title: targetTitle,
        wordCount,
        revision,
        schemaVersion: DOCUMENT_SCHEMA_VERSION,
        createdAt: row.createdAt,
        updatedAt: now,
        content: targetContent,
        structure: nextStructure,
      };
    },

    async putAsset(
      userId: string,
      projectId: string,
      mime: string,
      bytes: Uint8Array,
    ): Promise<{ id: string; url: string }> {
      await requireProject(userId, projectId);
      if (!(ASSET_MIME_TYPES as readonly string[]).includes(mime)) {
        throw new DocumentError(400, 'invalid', 'only PNG, JPEG, GIF and WebP images can be uploaded');
      }
      if (bytes.length === 0) throw new DocumentError(400, 'invalid', 'the image is empty');
      if (bytes.length > ASSET_MAX_BYTES) throw new DocumentError(413, 'too-large', 'images must be under 5 MB');
      const id = crypto.randomUUID();
      if (blobs) await blobs.put(blobKeys.documentAsset(projectId, id), bytes, mime);
      await sql.run(
        'INSERT INTO project_asset (projectId, id, mime, bytes, createdAt) VALUES (?, ?, ?, ?, ?)',
        projectId,
        id,
        mime,
        blobs ? new Uint8Array(0) : bytes,
        new Date().toISOString(),
      );
      return { id, url: `/api/projects/${projectId}/assets/${id}` };
    },

    async getAsset(userId: string, projectId: string, id: string): Promise<{ mime: string; bytes: Uint8Array } | null> {
      const row = await sql.first<{ mime: string; bytes: unknown }>(
        `SELECT a.mime, a.bytes FROM project_asset a
         JOIN project p ON p.id = a.projectId
         WHERE a.projectId = ? AND a.id = ? AND p.userId = ?`,
        projectId,
        id,
        userId,
      );
      if (!row) return null;
      const bytes = bytesOf(row.bytes);
      if (bytes.length > 0 || !blobs) return { mime: row.mime, bytes };
      const blob = await blobs.get(blobKeys.documentAsset(projectId, id));
      return blob ? { mime: row.mime, bytes: blob.bytes } : null;
    },
  };
}

export type DocumentStore = ReturnType<typeof createDocumentStore>;
