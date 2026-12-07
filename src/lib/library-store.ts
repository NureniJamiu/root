/**
 * The Evidence_Library store, on SQLite or D1 (see `sql.ts`).
 *
 * The library is per user and shared across every project, so entries,
 * originals, paper text, evidence records and inclusions live here rather than
 * in any project canvas blob (constraint from the requirements). Every table
 * carries `userId`; every read and write is scoped by it, and a request naming
 * an object the Researcher does not own gets the **same** `null` / not-found
 * answer as a missing object (Requirements 1.3, 1.4, 5.11).
 *
 * Multi-row changes read first, decide, then send one `sql.batch`, because D1
 * has no interactive transactions (mirrors `createProjectStore`). Blob writes
 * happen before the batch so a stored row never points at a missing blob.
 *
 * This file is built up across several tasks. Task 3.3 adds Library_Entry
 * CRUD, Original_File storage, ownership and the Library_Limit. Paper_Text
 * versions (3.5), Project_Inclusions and deletion cascade (3.7), duplicate
 * detection (4.3), Evidence_Records (4.23) and Ingestion_Jobs (6.1) are later
 * tasks; the sections are stubbed out so they slot in without reshaping this
 * factory.
 */

import crypto from 'node:crypto';

import { blobKeys } from './blob-store';
import type { BlobStore } from './blob-store';
import type { Plan } from './ai/plans';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

/* -------------------------------------------------------------------------- */
/* Limits and vocabulary                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The per-plan Library_Limit: the most Library_Entries with Content_State
 * other than `metadata-only` a plan allows (decision E11, Requirements 1.9,
 * 1.10). Metadata-only entries are unlimited and excluded from the count.
 * These are placeholder values and are meant to be easy to change.
 */
export const LIBRARY_LIMITS: Record<Plan, number> = {
  free: 50,
  pro: 2000,
};

/** The Content_State of a Library_Entry. */
export type ContentState = 'processing' | 'full-text' | 'metadata-only' | 'failed';

/** The Verification_Status of a Library_Entry (`pending` before verifying). */
export type VerificationStatus = 'verified' | 'mismatch' | 'unverified' | 'incomplete' | 'pending';

/** Who brought a Library_Entry in. */
export type Origin = 'researcher' | 'ai' | 'import';

/** The Researcher's rating of a Library_Entry. */
export type SourceQuality = 'high' | 'moderate' | 'low' | 'not-assessed';

/** The Inclusion_Status of a Project_Inclusion. */
export type InclusionStatus = 'candidate' | 'accepted' | 'rejected';

/** The Researcher's rating of a Library_Entry for one project (per-inclusion). */
export type SourceRelevance = 'high' | 'moderate' | 'low' | 'not-assessed';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The Publication_Metadata of a work. The structured schema lands with the
 * citation work (task 4.9); here it is stored as an opaque JSON object so the
 * store neither invents fields nor constrains later tasks.
 */
export type PublicationMetadata = Record<string, unknown>;

export interface LibraryEntry {
  id: string;
  contentState: ContentState;
  verificationStatus: VerificationStatus;
  origin: Origin;
  sourceQuality: SourceQuality;
  metadata: PublicationMetadata;
  originalMime: string | null;
  originalSha256: string | null;
  pageNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEntryInput {
  /** An explicit id, e.g. when an Entry_Point allocated one; otherwise minted. */
  id?: string;
  contentState?: ContentState;
  verificationStatus?: VerificationStatus;
  origin: Origin;
  metadata?: PublicationMetadata;
}

export interface UpdateEntryInput {
  contentState?: ContentState;
  verificationStatus?: VerificationStatus;
  sourceQuality?: SourceQuality;
  metadata?: PublicationMetadata;
  pageNotes?: string | null;
}

/** The stored Original_File bytes and their media type. */
export interface OriginalFile {
  bytes: Uint8Array;
  mime: string;
  sha256: string;
}

/** The kind of a Paper_Text block (decision E2, Requirement 5.4). */
export type PaperTextBlockKind = 'heading' | 'paragraph' | 'quote' | 'item';

/**
 * One block of a Paper_Text version: a span of the version's full text with a
 * 1-based page number and character offsets. `extractable` is `false` for a
 * block on a page with no readable text (Requirement 5.6). This is the stored
 * shape faithful to the `paper_text.blocks` schema column; the richer builder
 * that produces blocks from a PDF is task 4.15.
 */
export interface PaperTextBlock {
  kind: PaperTextBlockKind;
  /** 1-based page number. */
  page: number;
  /** Character offset of the block's first character in the full text. */
  start: number;
  /** Character offset just past the block's last character. */
  end: number;
  extractable: boolean;
}

/** A stored Paper_Text version: its body bytes/text, blocks and metadata. */
export interface PaperTextVersion {
  entryId: string;
  /** 1-based, monotonic per entry. */
  version: number;
  /** The full-text body, decoded from the stored bytes. */
  fullText: string;
  blocks: PaperTextBlock[];
  /** The character length of `fullText` (the `length` column). */
  length: number;
  pageCount: number;
  createdAt: string;
}

/** A Paper_Text version without its body, for listing an entry's versions. */
export interface PaperTextVersionSummary {
  entryId: string;
  version: number;
  length: number;
  pageCount: number;
  createdAt: string;
}

/**
 * A Project_Inclusion: the per-project link to one Library_Entry. Exactly one
 * row per (projectId, entryId) (PRIMARY KEY). Source_Relevance lives here,
 * separate from the entry's Source_Quality (decision E6).
 */
export interface ProjectInclusion {
  projectId: string;
  entryId: string;
  status: InclusionStatus;
  origin: Origin;
  relevance: SourceRelevance;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What `include` records when it first creates a Project_Inclusion. */
export interface IncludeInput {
  status: InclusionStatus;
  origin: Origin;
  reason?: string | null;
}

/** The outcome of a Library_Limit check. */
export interface LimitCheck {
  /** Whether a content entry or file attach is allowed. */
  ok: boolean;
  /** The plan's Library_Limit (the number a refusal states). */
  limit: number;
  /** How many content entries the Researcher currently holds. */
  count: number;
}

/** A request the store refuses, with the HTTP status the route should use. */
export class LibraryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413,
    readonly code: 'invalid' | 'not-found' | 'limit' | 'blob-write',
    message: string,
    /** For a Library_Limit refusal, the limit's number (Requirement 1.9). */
    readonly limit?: number,
  ) {
    super(message);
    this.name = 'LibraryError';
  }
}

/* -------------------------------------------------------------------------- */
/* Row mapping                                                                */
/* -------------------------------------------------------------------------- */

interface EntryRow {
  id: string;
  contentState: ContentState;
  verificationStatus: VerificationStatus;
  origin: Origin;
  sourceQuality: SourceQuality;
  metadata: string;
  originalKey: string | null;
  originalMime: string | null;
  originalSha256: string | null;
  pageNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT_COLUMNS =
  'id, contentState, verificationStatus, origin, sourceQuality, metadata, ' +
  'originalKey, originalMime, originalSha256, pageNotes, createdAt, updatedAt';

function toEntry(row: EntryRow): LibraryEntry {
  let metadata: PublicationMetadata = {};
  try {
    const parsed: unknown = JSON.parse(row.metadata);
    if (parsed && typeof parsed === 'object') metadata = parsed as PublicationMetadata;
  } catch {
    // a stored row with unreadable metadata degrades to an empty object
  }
  return {
    id: row.id,
    contentState: row.contentState,
    verificationStatus: row.verificationStatus,
    origin: row.origin,
    sourceQuality: row.sourceQuality,
    metadata,
    originalMime: row.originalMime,
    originalSha256: row.originalSha256,
    pageNotes: row.pageNotes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

interface PaperTextRow {
  entryId: string;
  version: number;
  bodyKey: string;
  blocks: string;
  length: number;
  pageCount: number;
  createdAt: string;
}

/** Decode the stored block JSON, degrading an unreadable row to no blocks. */
function parseBlocks(json: string): PaperTextBlock[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) return parsed as PaperTextBlock[];
  } catch {
    // a stored row with unreadable blocks degrades to an empty list
  }
  return [];
}

interface InclusionRow {
  projectId: string;
  entryId: string;
  status: InclusionStatus;
  origin: Origin;
  relevance: SourceRelevance;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

const INCLUSION_COLUMNS = 'projectId, entryId, status, origin, relevance, reason, createdAt, updatedAt';

function toInclusion(row: InclusionRow): ProjectInclusion {
  return {
    projectId: row.projectId,
    entryId: row.entryId,
    status: row.status,
    origin: row.origin,
    relevance: row.relevance,
    reason: row.reason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const paperTextDecoder = new TextDecoder();
const paperTextEncoder = new TextEncoder();

/** The SHA-256 of some bytes as lowercase hex, through WebCrypto (Node + Workers). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.webcrypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The Evidence_Library for `sql`. With `blobs`, Original_File bytes and
 * Paper_Text bodies go to blob storage (R2 on Workers); on the local Node
 * server the caller passes `sqliteBlobStore(sql)`, which keeps them in the
 * `library_blob` table. Either way the store talks to one `BlobStore`.
 */
export function createLibraryStore(sql: Sql, blobs: BlobStore) {
  /** The user's content entries (everything but `metadata-only`). */
  async function contentCount(userId: string): Promise<number> {
    const row = await sql.first<{ n: number }>(
      "SELECT COUNT(*) AS n FROM library_entry WHERE userId = ? AND contentState <> 'metadata-only'",
      userId,
    );
    return row?.n ?? 0;
  }

  async function get(userId: string, id: string): Promise<LibraryEntry | null> {
    const row = await sql.first<EntryRow>(
      `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE id = ? AND userId = ?`,
      id,
      userId,
    );
    return row ? toEntry(row) : null;
  }

  /** The row as stored, including the blob key; for internal use. */
  async function getRow(userId: string, id: string): Promise<EntryRow | null> {
    return sql.first<EntryRow>(
      `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE id = ? AND userId = ?`,
      id,
      userId,
    );
  }

  return {
    LIMITS: LIBRARY_LIMITS,

    /* -- Library_Entry CRUD, all user-scoped -------------------------------- */

    /**
     * Create a Library_Entry. A content entry (Content_State other than
     * `metadata-only`) is refused when the Researcher is at the Library_Limit
     * for `plan`; a `metadata-only` entry is always allowed (Requirements 1.9,
     * 1.10). New entries default Source_Quality `not-assessed` (decision E6)
     * and Verification_Status `pending` until the verifier runs.
     */
    async create(userId: string, plan: Plan, input: CreateEntryInput): Promise<LibraryEntry> {
      const contentState: ContentState = input.contentState ?? 'processing';
      if (contentState !== 'metadata-only') {
        const check = await this.canAddContent(userId, plan);
        if (!check.ok) {
          throw new LibraryError(
            409,
            'limit',
            `Your plan allows ${check.limit} library entries with content. Remove one to add another.`,
            check.limit,
          );
        }
      }
      const now = new Date().toISOString();
      const id = input.id ?? crypto.randomUUID();
      if (await sql.first('SELECT 1 FROM library_entry WHERE id = ?', id)) {
        throw new LibraryError(409, 'invalid', 'a library entry with this id already exists');
      }
      await sql.run(
        `INSERT INTO library_entry
           (id, userId, contentState, verificationStatus, origin, sourceQuality, metadata, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, 'not-assessed', ?, ?, ?)`,
        id,
        userId,
        contentState,
        input.verificationStatus ?? 'pending',
        input.origin,
        JSON.stringify(input.metadata ?? {}),
        now,
        now,
      );
      return (await get(userId, id))!;
    },

    /** One entry, or `null` for both a missing and a foreign entry. */
    get,

    /** The user's entries, newest first. */
    async list(userId: string): Promise<LibraryEntry[]> {
      const rows = await sql.all<EntryRow>(
        `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE userId = ? ORDER BY updatedAt DESC`,
        userId,
      );
      return rows.map(toEntry);
    },

    /** Whether the user owns this entry (same answer for missing and foreign). */
    async owns(userId: string, id: string): Promise<boolean> {
      return (await sql.first('SELECT 1 FROM library_entry WHERE id = ? AND userId = ?', id, userId)) !== null;
    },

    /**
     * Update an entry's mutable fields. Returns `null` for a missing or foreign
     * entry (so a route answers 404 identically). Only the fields present in
     * `input` change.
     */
    async update(userId: string, id: string, input: UpdateEntryInput): Promise<LibraryEntry | null> {
      const existing = await getRow(userId, id);
      if (!existing) return null;
      const now = new Date().toISOString();
      const next = {
        contentState: input.contentState ?? existing.contentState,
        verificationStatus: input.verificationStatus ?? existing.verificationStatus,
        sourceQuality: input.sourceQuality ?? existing.sourceQuality,
        metadata: input.metadata !== undefined ? JSON.stringify(input.metadata) : existing.metadata,
        pageNotes: input.pageNotes !== undefined ? input.pageNotes : existing.pageNotes,
      };
      await sql.run(
        `UPDATE library_entry
           SET contentState = ?, verificationStatus = ?, sourceQuality = ?, metadata = ?, pageNotes = ?, updatedAt = ?
         WHERE id = ? AND userId = ?`,
        next.contentState,
        next.verificationStatus,
        next.sourceQuality,
        next.metadata,
        next.pageNotes,
        now,
        id,
        userId,
      );
      return get(userId, id);
    },

    /* -- Library_Limit ------------------------------------------------------ */

    /**
     * Whether the Researcher may add a content entry or attach a file under
     * `plan`. The returned `limit` is the number a refusal must state
     * (Requirement 1.9). Metadata-only entries are excluded from the count
     * (Requirement 1.10).
     */
    async canAddContent(userId: string, plan: Plan): Promise<LimitCheck> {
      const limit = LIBRARY_LIMITS[plan];
      const count = await contentCount(userId);
      return { ok: count < limit, limit, count };
    },

    /* -- Original_File storage --------------------------------------------- */

    /**
     * Store an Original_File for an entry: compute its SHA-256, write the blob
     * first, then record `originalKey`/`originalMime`/`originalSha256` on the
     * row in one batch. A failed blob write leaves no partial Original_File
     * (the row is untouched, Requirement 5.9 is enforced by the caller when it
     * marks the entry `failed`). Returns the recorded hash, or `null` for a
     * missing or foreign entry.
     */
    async putOriginal(userId: string, entryId: string, bytes: Uint8Array, mime: string): Promise<string | null> {
      const existing = await getRow(userId, entryId);
      if (!existing) return null;
      const sha256 = await sha256Hex(bytes);
      const key = blobKeys.libraryOriginal(userId, entryId);
      const now = new Date().toISOString();
      // Blob first: if it throws, nothing on the row changed.
      await blobs.put(key, bytes, mime);
      await sql.batch([
        stmt(
          `UPDATE library_entry
             SET originalKey = ?, originalMime = ?, originalSha256 = ?, updatedAt = ?
           WHERE id = ? AND userId = ?`,
          key,
          mime,
          sha256,
          now,
          entryId,
          userId,
        ),
      ]);
      return sha256;
    },

    /**
     * The Original_File bytes and stored media type, or `null` when the entry
     * is missing, foreign, or has no Original_File. The bytes are the exact
     * ingested bytes, so their SHA-256 equals the recorded `originalSha256`
     * (Requirements 5.2, 5.3).
     */
    async readOriginal(userId: string, entryId: string): Promise<OriginalFile | null> {
      const row = await getRow(userId, entryId);
      if (!row || !row.originalKey) return null;
      const blob = await blobs.get(row.originalKey);
      if (!blob) return null;
      return { bytes: blob.bytes, mime: row.originalMime ?? blob.mime, sha256: row.originalSha256 ?? '' };
    },

    /* -- Paper_Text versions ----------------------------------------------- */

    /**
     * The highest Paper_Text version number for an entry, or `0` when the entry
     * has none; `null` for a missing or foreign entry. Versions are 1-based, so
     * the next version to write is this value plus one.
     */
    async latestVersion(userId: string, entryId: string): Promise<number | null> {
      if (!(await getRow(userId, entryId))) return null;
      const row = await sql.first<{ max: number | null }>(
        'SELECT MAX(version) AS max FROM paper_text WHERE entryId = ?',
        entryId,
      );
      return row?.max ?? 0;
    },

    /**
     * Append a new Paper_Text version for an entry: write the full-text body to
     * the blob at `libraryText(u, e, v)` first, then insert the `paper_text`
     * row, so a stored row never points at a missing body (mirrors
     * `putOriginal`). The version is `max + 1` with the first being 1, monotonic
     * per entry; an earlier version is never rewritten (Requirements 5.5, 10.9).
     * Returns the stored version, or `null` for a missing or foreign entry.
     */
    async addPaperTextVersion(
      userId: string,
      entryId: string,
      fullText: string,
      blocks: PaperTextBlock[],
      pageCount: number,
    ): Promise<PaperTextVersion | null> {
      const existingMax = await this.latestVersion(userId, entryId);
      if (existingMax === null) return null;
      const version = existingMax + 1;
      const length = fullText.length;
      const bodyKey = blobKeys.libraryText(userId, entryId, version);
      const blocksJson = JSON.stringify(blocks);
      const createdAt = new Date().toISOString();
      // Body first: if it throws, no row is inserted and the version is free.
      await blobs.put(bodyKey, paperTextEncoder.encode(fullText), 'text/plain; charset=utf-8');
      await sql.batch([
        stmt(
          `INSERT INTO paper_text (entryId, version, bodyKey, blocks, length, pageCount, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          entryId,
          version,
          bodyKey,
          blocksJson,
          length,
          pageCount,
          createdAt,
        ),
      ]);
      return { entryId, version, fullText, blocks, length, pageCount, createdAt };
    },

    /**
     * A specific Paper_Text version (bytes decoded to text, blocks and
     * metadata), user-scoped. Returns `null` for a missing or foreign entry, a
     * version that does not exist, or a body missing from the blob store.
     */
    async getPaperText(userId: string, entryId: string, version: number): Promise<PaperTextVersion | null> {
      if (!(await getRow(userId, entryId))) return null;
      const row = await sql.first<PaperTextRow>(
        'SELECT entryId, version, bodyKey, blocks, length, pageCount, createdAt FROM paper_text WHERE entryId = ? AND version = ?',
        entryId,
        version,
      );
      if (!row) return null;
      const blob = await blobs.get(row.bodyKey);
      if (!blob) return null;
      return {
        entryId: row.entryId,
        version: row.version,
        fullText: paperTextDecoder.decode(blob.bytes),
        blocks: parseBlocks(row.blocks),
        length: row.length,
        pageCount: row.pageCount,
        createdAt: row.createdAt,
      };
    },

    /**
     * The entry's latest Paper_Text version, or `null` for a missing or foreign
     * entry or an entry with no Paper_Text yet.
     */
    async getLatestPaperText(userId: string, entryId: string): Promise<PaperTextVersion | null> {
      const latest = await this.latestVersion(userId, entryId);
      if (!latest) return null;
      return this.getPaperText(userId, entryId, latest);
    },

    /**
     * The entry's Paper_Text versions, oldest first, without bodies. Returns an
     * empty list for an entry with no versions and for a missing or foreign
     * entry (consistent with the store's not-found-as-empty reads).
     */
    async listPaperTextVersions(userId: string, entryId: string): Promise<PaperTextVersionSummary[]> {
      if (!(await getRow(userId, entryId))) return [];
      const rows = await sql.all<Omit<PaperTextRow, 'bodyKey' | 'blocks'>>(
        'SELECT entryId, version, length, pageCount, createdAt FROM paper_text WHERE entryId = ? ORDER BY version ASC',
        entryId,
      );
      return rows.map((r) => ({
        entryId: r.entryId,
        version: r.version,
        length: r.length,
        pageCount: r.pageCount,
        createdAt: r.createdAt,
      }));
    },

    /* -- Project_Inclusions ------------------------------------------------- */

    /**
     * Include an entry in a project, creating **exactly one** Project_Inclusion
     * per (projectId, entryId) (Requirements 1.5, 1.12). The first call inserts
     * a row with the given status/origin, Source_Relevance `not-assessed` and
     * the optional reason. A later call for the same pair creates no second row:
     * an existing `candidate`/`rejected` row becomes `accepted` while keeping
     * its Origin, reason and relevance; an already-`accepted` row is left
     * unchanged. Returns the resulting inclusion, or `null` for a missing or
     * foreign entry.
     */
    async include(
      userId: string,
      projectId: string,
      entryId: string,
      input: IncludeInput,
    ): Promise<ProjectInclusion | null> {
      if (!(await getRow(userId, entryId))) return null;
      const existing = await sql.first<InclusionRow>(
        `SELECT ${INCLUSION_COLUMNS} FROM project_inclusion WHERE projectId = ? AND entryId = ? AND userId = ?`,
        projectId,
        entryId,
        userId,
      );
      const now = new Date().toISOString();
      if (!existing) {
        await sql.run(
          `INSERT INTO project_inclusion
             (projectId, entryId, userId, status, origin, relevance, reason, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, 'not-assessed', ?, ?, ?)`,
          projectId,
          entryId,
          userId,
          input.status,
          input.origin,
          input.reason ?? null,
          now,
          now,
        );
      } else if (existing.status !== 'accepted') {
        // Re-including a candidate/rejected inclusion accepts it; Origin, reason
        // and relevance are kept (Requirement 1.12).
        await sql.run(
          'UPDATE project_inclusion SET status = ?, updatedAt = ? WHERE projectId = ? AND entryId = ? AND userId = ?',
          'accepted',
          now,
          projectId,
          entryId,
          userId,
        );
      }
      // An already-accepted inclusion is returned unchanged.
      return this.getInclusion(userId, projectId, entryId);
    },

    /** One Project_Inclusion, or `null` for a missing or foreign pair. */
    async getInclusion(userId: string, projectId: string, entryId: string): Promise<ProjectInclusion | null> {
      const row = await sql.first<InclusionRow>(
        `SELECT ${INCLUSION_COLUMNS} FROM project_inclusion WHERE projectId = ? AND entryId = ? AND userId = ?`,
        projectId,
        entryId,
        userId,
      );
      return row ? toInclusion(row) : null;
    },

    /** The user's inclusions for a project, newest first. */
    async listInclusions(userId: string, projectId: string): Promise<ProjectInclusion[]> {
      const rows = await sql.all<InclusionRow>(
        `SELECT ${INCLUSION_COLUMNS} FROM project_inclusion WHERE projectId = ? AND userId = ? ORDER BY updatedAt DESC`,
        projectId,
        userId,
      );
      return rows.map(toInclusion);
    },

    /** Every project an entry is included in (the entry's inclusions), newest first. */
    async projectsIncluding(userId: string, entryId: string): Promise<ProjectInclusion[]> {
      const rows = await sql.all<InclusionRow>(
        `SELECT ${INCLUSION_COLUMNS} FROM project_inclusion WHERE entryId = ? AND userId = ? ORDER BY updatedAt DESC`,
        entryId,
        userId,
      );
      return rows.map(toInclusion);
    },

    /**
     * Set a Project_Inclusion's Inclusion_Status. Returns the updated inclusion,
     * or `null` for a missing or foreign pair (so a route answers 404
     * identically).
     */
    async setInclusionStatus(
      userId: string,
      projectId: string,
      entryId: string,
      status: InclusionStatus,
    ): Promise<ProjectInclusion | null> {
      const result = await sql.run(
        'UPDATE project_inclusion SET status = ?, updatedAt = ? WHERE projectId = ? AND entryId = ? AND userId = ?',
        status,
        new Date().toISOString(),
        projectId,
        entryId,
        userId,
      );
      if (result.changes === 0) return null;
      return this.getInclusion(userId, projectId, entryId);
    },

    /**
     * Set a Project_Inclusion's Source_Relevance. This touches that inclusion
     * only, leaving the entry's Source_Quality and every other inclusion's
     * relevance unchanged (Requirement 16.4, decision E6). Returns the updated
     * inclusion, or `null` for a missing or foreign pair.
     */
    async setRelevance(
      userId: string,
      projectId: string,
      entryId: string,
      relevance: SourceRelevance,
    ): Promise<ProjectInclusion | null> {
      const result = await sql.run(
        'UPDATE project_inclusion SET relevance = ?, updatedAt = ? WHERE projectId = ? AND entryId = ? AND userId = ?',
        relevance,
        new Date().toISOString(),
        projectId,
        entryId,
        userId,
      );
      if (result.changes === 0) return null;
      return this.getInclusion(userId, projectId, entryId);
    },

    /**
     * Set a Library_Entry's Source_Quality. Quality is per entry, independent of
     * any project's Source_Relevance (Requirement 16.1, decision E6). Returns
     * the updated entry, or `null` for a missing or foreign entry.
     */
    async setQuality(userId: string, entryId: string, quality: SourceQuality): Promise<LibraryEntry | null> {
      return this.update(userId, entryId, { sourceQuality: quality });
    },

    /** Remove a Project_Inclusion. Returns `true` when a row was removed. */
    async removeInclusion(userId: string, projectId: string, entryId: string): Promise<boolean> {
      const result = await sql.run(
        'DELETE FROM project_inclusion WHERE projectId = ? AND entryId = ? AND userId = ?',
        projectId,
        entryId,
        userId,
      );
      return result.changes > 0;
    },

    /**
     * The statements that remove every Project_Inclusion of one project, for a
     * batch with the other stores' project-deletion writes (mirrors
     * `createProjectStore.removeStatements`). Deleting a project clears its
     * inclusions but leaves every Library_Entry untouched — the library is per
     * user and shared across projects (Requirement 1.6, decision D4). Scoped by
     * `userId` so a non-owner's call removes nothing.
     */
    inclusionRemovalStatements(userId: string, projectId: string): SqlStatement[] {
      return [stmt('DELETE FROM project_inclusion WHERE projectId = ? AND userId = ?', projectId, userId)];
    },

    /* -- Entry hard delete -------------------------------------------------- */

    /**
     * Hard-delete a Library_Entry and everything it owns: its Paper_Text rows,
     * Evidence_Items and Evidence_Record dimension rows, Project_Inclusions and
     * Ingestion_Jobs, plus every blob under its prefix (the Original_File and
     * all Paper_Text bodies). Entries are never soft-deleted (decision E10).
     *
     * Blobs go first, then the row deletes in one batch (the blob-first /
     * row-batch order used by `putOriginal`), so a partially-done delete leaves
     * the entry listed; a confirmed retry completes it (Requirement 1.13).
     * Returns `true` when the entry existed and was removed, `false` for a
     * missing or foreign entry.
     */
    async deleteEntry(userId: string, entryId: string): Promise<boolean> {
      if (!(await getRow(userId, entryId))) return false;
      // Blobs first: if this throws, no rows change and the entry stays listed.
      await blobs.deletePrefix(blobKeys.libraryEntry(userId, entryId));
      const owned = 'EXISTS (SELECT 1 FROM library_entry WHERE id = ? AND userId = ?)';
      const results = await sql.batch([
        stmt(`DELETE FROM paper_text WHERE entryId = ? AND ${owned}`, entryId, entryId, userId),
        stmt(`DELETE FROM evidence_item WHERE entryId = ? AND ${owned}`, entryId, entryId, userId),
        stmt(`DELETE FROM evidence_dimension WHERE entryId = ? AND ${owned}`, entryId, entryId, userId),
        stmt('DELETE FROM project_inclusion WHERE entryId = ? AND userId = ?', entryId, userId),
        stmt('DELETE FROM ingestion_job WHERE entryId = ? AND userId = ?', entryId, userId),
        stmt('DELETE FROM library_entry WHERE id = ? AND userId = ?', entryId, userId),
      ]);
      return results[results.length - 1]!.changes > 0;
    },
  };
}

export type LibraryStore = ReturnType<typeof createLibraryStore>;
