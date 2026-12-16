/**
 * Institutional formatting profiles store on SQLite / Cloudflare D1 (§9g).
 *
 * Guidelines PDFs are processed through the shared `extractPaperTextFromPdf`
 * pipeline (`pdf-extract.ts`) and always saved as `status = 'proposed'` with
 * verbatim page + passage quotes (`anchorsJson`) until the researcher reviews
 * and confirms them (`status = 'confirmed'`).
 */

import crypto from 'node:crypto';
import { z } from 'zod';

import {
  extractCandidateGuidelinesFromPaperText,
  formattingProfileStatusSchema,
  formattingRuleAnchorSchema,
  formattingRulesSchema,
} from '../editor/formattingProfile';
import type {
  FormattingProfile,
  FormattingRuleAnchor,
} from '../editor/formattingProfile';
import type { BlobStore } from './blob-store';
import { extractPaperTextFromPdf, PdfExtractError } from './pdf-extract';
import type { Sql } from './sql';

export const GUIDELINES_PDF_MAX_BYTES = 5 * 1024 * 1024;

export class FormattingError extends Error {
  constructor(
    readonly status: 400 | 404 | 413,
    readonly code: 'invalid' | 'not-found' | 'too-large',
    message: string,
  ) {
    super(message);
    this.name = 'FormattingError';
  }
}

const createProfileSchema = z.object({
  name: z.string().trim().min(1).max(160),
  status: formattingProfileStatusSchema.default('confirmed'),
  sourceName: z.string().max(200).nullable().optional(),
  rules: formattingRulesSchema,
  anchors: z.array(formattingRuleAnchorSchema).max(50).default([]),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  status: formattingProfileStatusSchema.optional(),
  rules: formattingRulesSchema.optional(),
});

interface FormattingRow {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  status: 'proposed' | 'confirmed';
  sourceBlobKey: string | null;
  sourceName: string | null;
  rulesJson: string;
  anchorsJson: string;
  createdAt: string;
  updatedAt: string;
}

function hydrateRow(row: FormattingRow): FormattingProfile {
  const rules = formattingRulesSchema.parse(JSON.parse(row.rulesJson));
  let anchors: FormattingRuleAnchor[] = [];
  try {
    anchors = z.array(formattingRuleAnchorSchema).parse(JSON.parse(row.anchorsJson));
  } catch {
    anchors = [];
  }
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    status: row.status,
    sourceName: row.sourceName,
    rules,
    anchors,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createFormattingStore(sql: Sql, blobs?: BlobStore) {
  async function requireProject(userId: string, projectId: string): Promise<void> {
    if (!(await sql.first('SELECT 1 FROM project WHERE id = ? AND userId = ?', projectId, userId))) {
      throw new FormattingError(404, 'not-found', 'Project not found');
    }
  }

  return {
    async list(userId: string, projectId: string): Promise<FormattingProfile[]> {
      await requireProject(userId, projectId);
      const rows = await sql.all<FormattingRow>(
        'SELECT * FROM formatting_profile WHERE projectId = ? AND userId = ? ORDER BY updatedAt DESC',
        projectId,
        userId,
      );
      return rows.map(hydrateRow);
    },

    async get(userId: string, projectId: string, id: string): Promise<FormattingProfile | null> {
      await requireProject(userId, projectId);
      const row = await sql.first<FormattingRow>(
        'SELECT * FROM formatting_profile WHERE id = ? AND projectId = ? AND userId = ?',
        id,
        projectId,
        userId,
      );
      return row ? hydrateRow(row) : null;
    },

    async create(userId: string, projectId: string, input: unknown): Promise<FormattingProfile> {
      await requireProject(userId, projectId);
      const parsed = createProfileSchema.safeParse(input ?? {});
      if (!parsed.success) {
        throw new FormattingError(400, 'invalid', parsed.error.issues.map((i) => i.message).join('; '));
      }
      const body = parsed.data;
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await sql.run(
        `INSERT INTO formatting_profile
          (id, projectId, userId, name, status, sourceBlobKey, sourceName, rulesJson, anchorsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
        id,
        projectId,
        userId,
        body.name,
        body.status,
        body.sourceName ?? null,
        JSON.stringify(body.rules),
        JSON.stringify(body.anchors),
        now,
        now,
      );
      return {
        id,
        projectId,
        name: body.name,
        status: body.status,
        sourceName: body.sourceName ?? null,
        rules: body.rules,
        anchors: body.anchors,
        createdAt: now,
        updatedAt: now,
      };
    },

    /**
     * Ingest an institutional guidelines PDF using the shared Evidence Library
     * `extractPaperTextFromPdf` extractor, saving extracted rules strictly as
     * `status: 'proposed'` with verbatim page + passage anchors (§0.3, §9g).
     */
    async extractFromPdf(
      userId: string,
      projectId: string,
      fileName: string,
      bytes: Uint8Array,
    ): Promise<FormattingProfile> {
      await requireProject(userId, projectId);
      if (bytes.length === 0) {
        throw new FormattingError(400, 'invalid', 'The uploaded guidelines PDF is empty.');
      }
      if (bytes.length > GUIDELINES_PDF_MAX_BYTES) {
        throw new FormattingError(413, 'too-large', 'Guidelines PDFs must be under 5 MB.');
      }

      let paper;
      try {
        paper = await extractPaperTextFromPdf(bytes, { maxPages: 80 });
      } catch (err) {
        const msg =
          err instanceof PdfExtractError
            ? 'Could not read text from that PDF. Upload a text-based PDF guideline.'
            : 'Failed to parse guidelines PDF.';
        throw new FormattingError(400, 'invalid', msg);
      }

      if (!paper.fullText.trim()) {
        throw new FormattingError(
          400,
          'invalid',
          'That PDF has no selectable text layer. Use a preset or enter rules manually.',
        );
      }

      const id = crypto.randomUUID();
      const blobKey = `library/${userId}/guidelines/${projectId}/${id}.pdf`;
      if (blobs) {
        await blobs.put(blobKey, bytes, 'application/pdf');
      }

      const cleanName =
        fileName
          .replace(/\.pdf$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim()
          .slice(0, 120) || 'Institutional Guidelines';
      const extracted = extractCandidateGuidelinesFromPaperText(paper);
      const now = new Date().toISOString();

      await sql.run(
        `INSERT INTO formatting_profile
          (id, projectId, userId, name, status, sourceBlobKey, sourceName, rulesJson, anchorsJson, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?)`,
        id,
        projectId,
        userId,
        cleanName,
        blobs ? blobKey : null,
        fileName.slice(0, 200),
        JSON.stringify(extracted.rules),
        JSON.stringify(extracted.anchors),
        now,
        now,
      );

      return {
        id,
        projectId,
        name: cleanName,
        status: 'proposed',
        sourceName: fileName.slice(0, 200),
        rules: extracted.rules,
        anchors: extracted.anchors,
        createdAt: now,
        updatedAt: now,
      };
    },

    async update(userId: string, projectId: string, id: string, input: unknown): Promise<FormattingProfile> {
      await requireProject(userId, projectId);
      const parsed = updateProfileSchema.safeParse(input ?? {});
      if (!parsed.success) {
        throw new FormattingError(400, 'invalid', parsed.error.issues.map((i) => i.message).join('; '));
      }
      const existing = await sql.first<FormattingRow>(
        'SELECT * FROM formatting_profile WHERE id = ? AND projectId = ? AND userId = ?',
        id,
        projectId,
        userId,
      );
      if (!existing) throw new FormattingError(404, 'not-found', 'Formatting profile not found');
      const current = hydrateRow(existing);
      const body = parsed.data;
      const nextName = body.name ?? current.name;
      const nextStatus = body.status ?? current.status;
      const nextRules = body.rules ?? current.rules;
      const now = new Date().toISOString();

      await sql.run(
        `UPDATE formatting_profile
         SET name = ?, status = ?, rulesJson = ?, updatedAt = ?
         WHERE id = ? AND projectId = ? AND userId = ?`,
        nextName,
        nextStatus,
        JSON.stringify(nextRules),
        now,
        id,
        projectId,
        userId,
      );

      return {
        ...current,
        name: nextName,
        status: nextStatus,
        rules: nextRules,
        updatedAt: now,
      };
    },

    async remove(userId: string, projectId: string, id: string): Promise<boolean> {
      await requireProject(userId, projectId);
      const res = await sql.run(
        'DELETE FROM formatting_profile WHERE id = ? AND projectId = ? AND userId = ?',
        id,
        projectId,
        userId,
      );
      return res.changes > 0;
    },
  };
}

export type FormattingStore = ReturnType<typeof createFormattingStore>;
