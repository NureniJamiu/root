/**
 * Versioned submission packages on SQLite / Cloudflare D1.
 *
 * Each record names the exact document state a package was built from: its
 * revision, the content hash and a snapshot of the content itself. Versions
 * are monotonic per document, so a submission can always be traced back to
 * the manuscript that produced it, even after later edits.
 */

import crypto from 'node:crypto';
import type { JSONContent } from '@tiptap/core';
import { z } from 'zod';

import { stableHash } from '../editor/structure';
import type { Sql } from './sql';

export class SubmissionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: 'invalid' | 'not-found' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'SubmissionError';
  }
}

export interface SubmissionSummary {
  readonly id: string;
  readonly projectId: string;
  readonly documentId: string;
  readonly version: number;
  readonly documentRevision: number;
  readonly contentHash: string;
  readonly venue: string;
  readonly formattingProfileId: string | null;
  readonly anonymised: boolean;
  readonly keywords: readonly string[];
  readonly createdAt: string;
}

export interface SubmissionDetail extends SubmissionSummary {
  readonly snapshot: JSONContent;
}

const createInputSchema = z.object({
  venue: z.string().trim().min(1).max(200),
  formattingProfileId: z.string().uuid().nullable().optional(),
  anonymised: z.boolean().default(true),
  keywords: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  /** Optional guard from the client; the package is refused if the document changed. */
  expectedContentHash: z.string().min(8).max(128).optional(),
});

interface SubmissionRow {
  id: string;
  projectId: string;
  documentId: string;
  userId: string;
  version: number;
  documentRevision: number;
  contentHash: string;
  venue: string;
  formattingProfileId: string | null;
  anonymised: number;
  keywordsJson: string;
  snapshotJson: string;
  createdAt: string;
}

const SUMMARY_COLUMNS =
  'id, projectId, documentId, version, documentRevision, contentHash, venue, formattingProfileId, anonymised, keywordsJson, createdAt';

function hydrateSummary(row: Omit<SubmissionRow, 'userId' | 'snapshotJson'>): SubmissionSummary {
  let keywords: string[] = [];
  try {
    const parsed = JSON.parse(row.keywordsJson) as unknown;
    if (Array.isArray(parsed)) keywords = parsed.filter((k): k is string => typeof k === 'string');
  } catch {
    keywords = [];
  }
  return {
    id: row.id,
    projectId: row.projectId,
    documentId: row.documentId,
    version: row.version,
    documentRevision: row.documentRevision,
    contentHash: row.contentHash,
    venue: row.venue,
    formattingProfileId: row.formattingProfileId,
    anonymised: row.anonymised !== 0,
    keywords,
    createdAt: row.createdAt,
  };
}

export function createSubmissionStore(sql: Sql) {
  async function requireProject(userId: string, projectId: string): Promise<void> {
    if (!(await sql.first('SELECT 1 FROM project WHERE id = ? AND userId = ?', projectId, userId))) {
      throw new SubmissionError(404, 'not-found', 'Project not found');
    }
  }

  return {
    /** Record the current document state as the next submission package version. */
    async create(
      userId: string,
      projectId: string,
      documentId: string,
      input: unknown,
    ): Promise<SubmissionSummary> {
      await requireProject(userId, projectId);
      const parsed = createInputSchema.safeParse(input ?? {});
      if (!parsed.success) {
        throw new SubmissionError(
          400,
          'invalid',
          parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '),
        );
      }
      const body = parsed.data;
      const document = await sql.first<{ revision: number; content: string; title: string }>(
        'SELECT revision, content, title FROM document WHERE id = ? AND projectId = ? AND userId = ?',
        documentId,
        projectId,
        userId,
      );
      if (!document) throw new SubmissionError(404, 'not-found', 'Document not found');

      let snapshot: JSONContent;
      try {
        snapshot = JSON.parse(document.content) as JSONContent;
      } catch {
        throw new SubmissionError(400, 'invalid', 'The document content could not be read');
      }
      const contentHash = stableHash(JSON.stringify(snapshot));
      if (body.expectedContentHash && body.expectedContentHash !== contentHash) {
        throw new SubmissionError(
          409,
          'conflict',
          'The document changed while the package was being prepared. Save and try again.',
        );
      }

      if (body.formattingProfileId) {
        const profile = await sql.first(
          'SELECT 1 FROM formatting_profile WHERE id = ? AND projectId = ? AND userId = ?',
          body.formattingProfileId,
          projectId,
          userId,
        );
        if (!profile) throw new SubmissionError(400, 'invalid', 'Formatting profile not found');
      }

      const latest = await sql.first<{ version: number | null }>(
        'SELECT MAX(version) AS version FROM submission_package WHERE documentId = ?',
        documentId,
      );
      const version = (latest?.version ?? 0) + 1;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const keywordsJson = JSON.stringify(body.keywords);
      const snapshotJson = JSON.stringify(snapshot);

      await sql.run(
        `INSERT INTO submission_package
          (id, projectId, documentId, userId, version, documentRevision, contentHash, venue,
           formattingProfileId, anonymised, keywordsJson, snapshotJson, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        projectId,
        documentId,
        userId,
        version,
        document.revision,
        contentHash,
        body.venue,
        body.formattingProfileId ?? null,
        body.anonymised ? 1 : 0,
        keywordsJson,
        snapshotJson,
        now,
      );

      return {
        id,
        projectId,
        documentId,
        version,
        documentRevision: document.revision,
        contentHash,
        venue: body.venue,
        formattingProfileId: body.formattingProfileId ?? null,
        anonymised: body.anonymised,
        keywords: body.keywords,
        createdAt: now,
      };
    },

    async list(userId: string, projectId: string, documentId: string): Promise<SubmissionSummary[]> {
      await requireProject(userId, projectId);
      const rows = await sql.all<Omit<SubmissionRow, 'userId' | 'snapshotJson'>>(
        `SELECT ${SUMMARY_COLUMNS} FROM submission_package
         WHERE projectId = ? AND documentId = ? AND userId = ?
         ORDER BY version DESC`,
        projectId,
        documentId,
        userId,
      );
      return rows.map(hydrateSummary);
    },

    async get(
      userId: string,
      projectId: string,
      documentId: string,
      id: string,
    ): Promise<SubmissionDetail | null> {
      await requireProject(userId, projectId);
      const row = await sql.first<SubmissionRow>(
        `SELECT ${SUMMARY_COLUMNS}, snapshotJson FROM submission_package
         WHERE id = ? AND projectId = ? AND documentId = ? AND userId = ?`,
        id,
        projectId,
        documentId,
        userId,
      );
      if (!row) return null;
      let snapshot: JSONContent = { type: 'doc', content: [] };
      try {
        snapshot = JSON.parse(row.snapshotJson) as JSONContent;
      } catch {
        /* keep empty snapshot */
      }
      return { ...hydrateSummary(row), snapshot };
    },
  };
}

export type SubmissionStore = ReturnType<typeof createSubmissionStore>;
