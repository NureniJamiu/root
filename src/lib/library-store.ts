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
import { normaliseDoi, normaliseTitle } from './doi';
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

/**
 * The duplicate-detection keys derived from a Library_Entry's
 * Publication_Metadata and stored on the row so matching is an indexed lookup
 * (indexes `idx_library_entry_doi` and `idx_library_entry_dup`). `null` for a
 * field the metadata does not supply in a usable form.
 */
export interface DuplicateKeys {
  /** The Normalised_DOI, or `null` when the metadata has no DOI-shaped DOI. */
  normalisedDoi: string | null;
  /** The Normalised_Title, or `null` when the metadata has no title. */
  normalisedTitle: string | null;
  /** The four-digit publication year, or `null` when none is held. */
  pubYear: number | null;
}

/**
 * How a candidate matches an existing Library_Entry. An `exact` match shares
 * the Normalised_DOI (Requirement 3.1); a `suspected` match shares the
 * Normalised_Title and publication year (Requirement 3.4).
 */
export type DuplicateKind = 'exact' | 'suspected';

/** One existing entry a candidate's metadata matches, with the match kind. */
export interface DuplicateMatch {
  entryId: string;
  kind: DuplicateKind;
}

/**
 * A pair of the Researcher's Library_Entries flagged as a suspected duplicate
 * (same Normalised_Title and year), with the ids canonically sorted so a pair
 * appears once (Requirement 3.4).
 */
export interface SuspectedPair {
  entryA: string;
  entryB: string;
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
  normalisedDoi: string | null;
  normalisedTitle: string | null;
  pubYear: number | null;
  originalKey: string | null;
  originalMime: string | null;
  originalSha256: string | null;
  pageNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT_COLUMNS =
  'id, contentState, verificationStatus, origin, sourceQuality, metadata, ' +
  'normalisedDoi, normalisedTitle, pubYear, ' +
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

interface DismissedRow {
  entryA: string;
  entryB: string;
  titleA: string;
  yearA: number | null;
  titleB: string;
  yearB: number | null;
}

/**
 * Order a pair of entry ids so a dismissed pair is stored and looked up
 * canonically regardless of the order the Researcher named the two entries
 * (Requirement 3.7). Returns `[low, high]` by string comparison.
 */
function canonicalPair(a: string, b: string): [string, string] {
  return a <= b ? [a, b] : [b, a];
}

const paperTextDecoder = new TextDecoder();
const paperTextEncoder = new TextEncoder();

/** The SHA-256 of some bytes as lowercase hex, through WebCrypto (Node + Workers). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.webcrypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* -------------------------------------------------------------------------- */
/* Duplicate-detection keys                                                   */
/* -------------------------------------------------------------------------- */

/** A string field from opaque metadata, trimmed; `undefined` if not a string. */
function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

/**
 * The four-digit publication year held in opaque Publication_Metadata, read the
 * same way the citation builder does: the leading year of a `date` string
 * ("YYYY", "YYYY-MM", "YYYY-MM-DD") if present, else a numeric or four-digit
 * string `year`. `null` when neither yields a plausible year.
 */
function readPubYear(metadata: PublicationMetadata): number | null {
  const date = readString(metadata.date);
  const fromDate = date?.match(/^(\d{4})\b/)?.[1];
  if (fromDate) return Number(fromDate);
  const year = metadata.year;
  if (typeof year === 'number' && Number.isInteger(year)) return year;
  const fromString = readString(year)?.match(/^(\d{4})$/)?.[1];
  return fromString ? Number(fromString) : null;
}

/**
 * Derive the Normalised_DOI, Normalised_Title and publication year used for
 * duplicate detection from a Library_Entry's opaque Publication_Metadata
 * (Requirements 3.1, 3.4). Reads `doi`, `title` and `year`/`date` defensively
 * so a metadata object lacking a field, or holding a non-string, simply yields
 * `null` for that key rather than throwing. Pure.
 */
export function duplicateKeys(metadata: PublicationMetadata): DuplicateKeys {
  const doi = readString(metadata.doi);
  const title = readString(metadata.title);
  return {
    normalisedDoi: doi ? normaliseDoi(doi) : null,
    normalisedTitle: title ? normaliseTitle(title) || null : null,
    pubYear: readPubYear(metadata),
  };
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
      const metadata = input.metadata ?? {};
      // Keep the indexed duplicate-detection columns in step with the metadata
      // so matching is an indexed lookup (Requirements 3.1, 3.4).
      const keys = duplicateKeys(metadata);
      await sql.run(
        `INSERT INTO library_entry
           (id, userId, contentState, verificationStatus, origin, sourceQuality, metadata,
            normalisedDoi, normalisedTitle, pubYear, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, 'not-assessed', ?, ?, ?, ?, ?, ?)`,
        id,
        userId,
        contentState,
        input.verificationStatus ?? 'pending',
        input.origin,
        JSON.stringify(metadata),
        keys.normalisedDoi,
        keys.normalisedTitle,
        keys.pubYear,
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
      // When metadata is replaced, re-derive the duplicate-detection keys from
      // the new metadata; otherwise leave the stored columns untouched.
      const keys =
        input.metadata !== undefined
          ? duplicateKeys(input.metadata)
          : {
              normalisedDoi: existing.normalisedDoi,
              normalisedTitle: existing.normalisedTitle,
              pubYear: existing.pubYear,
            };
      const next = {
        contentState: input.contentState ?? existing.contentState,
        verificationStatus: input.verificationStatus ?? existing.verificationStatus,
        sourceQuality: input.sourceQuality ?? existing.sourceQuality,
        metadata: input.metadata !== undefined ? JSON.stringify(input.metadata) : existing.metadata,
        pageNotes: input.pageNotes !== undefined ? input.pageNotes : existing.pageNotes,
      };
      await sql.run(
        `UPDATE library_entry
           SET contentState = ?, verificationStatus = ?, sourceQuality = ?, metadata = ?, pageNotes = ?,
               normalisedDoi = ?, normalisedTitle = ?, pubYear = ?, updatedAt = ?
         WHERE id = ? AND userId = ?`,
        next.contentState,
        next.verificationStatus,
        next.sourceQuality,
        next.metadata,
        next.pageNotes,
        keys.normalisedDoi,
        keys.normalisedTitle,
        keys.pubYear,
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

    /* -- Duplicate detection ------------------------------------------------ */

    /**
     * The Researcher's Library_Entry whose Normalised_DOI equals `doi`'s
     * Normalised_DOI, in any Content_State, or `null` when none matches or the
     * input is not a DOI (Requirement 3.1). This is the EXACT-duplicate lookup;
     * it uses the `idx_library_entry_doi` index. The `doi` argument may be raw
     * (resolver prefix, mixed case) — it is normalised here.
     */
    async findByDoi(userId: string, doi: string): Promise<LibraryEntry | null> {
      const normalised = normaliseDoi(doi);
      if (!normalised) return null;
      const row = await sql.first<EntryRow>(
        `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE userId = ? AND normalisedDoi = ? ORDER BY createdAt ASC`,
        userId,
        normalised,
      );
      return row ? toEntry(row) : null;
    },

    /**
     * The Researcher's Library_Entry whose Original_File has SHA-256 `sha256`,
     * or `null` when none matches (Requirement 3.2). A match is returned whatever
     * the matching entry's Ingestion_Job status, so an in-flight ingest is still
     * recognised. `sha256` is compared as stored (lowercase hex).
     */
    async findBySha256(userId: string, sha256: string): Promise<LibraryEntry | null> {
      const row = await sql.first<EntryRow>(
        `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE userId = ? AND originalSha256 = ?`,
        userId,
        sha256,
      );
      return row ? toEntry(row) : null;
    },

    /**
     * Find the Researcher's existing Library_Entries that a candidate's
     * Publication_Metadata duplicates, without yet creating the candidate. An
     * `exact` match shares the Normalised_DOI (Requirement 3.1); a `suspected`
     * match shares the Normalised_Title and publication year (Requirement 3.4).
     * A given entry is reported once, as `exact` when both apply. `excludeId`
     * drops a specific entry (e.g. the candidate itself once it exists).
     *
     * Dismissals are NOT applied here: this is the raw metadata lookup used at
     * ingest time. The Library_View's suspected-duplicate flagging, which honours
     * the "not duplicates" ledger, is {@link suspectedDuplicates}.
     */
    async findDuplicates(
      userId: string,
      metadata: PublicationMetadata,
      excludeId?: string,
    ): Promise<DuplicateMatch[]> {
      const keys = duplicateKeys(metadata);
      const matched = new Map<string, DuplicateKind>();
      if (keys.normalisedDoi) {
        const rows = await sql.all<{ id: string }>(
          'SELECT id FROM library_entry WHERE userId = ? AND normalisedDoi = ?',
          userId,
          keys.normalisedDoi,
        );
        for (const r of rows) if (r.id !== excludeId) matched.set(r.id, 'exact');
      }
      if (keys.normalisedTitle && keys.pubYear !== null) {
        const rows = await sql.all<{ id: string }>(
          'SELECT id FROM library_entry WHERE userId = ? AND normalisedTitle = ? AND pubYear = ?',
          userId,
          keys.normalisedTitle,
          keys.pubYear,
        );
        // An exact DOI match wins over a title+year match for the same entry.
        for (const r of rows) if (r.id !== excludeId && !matched.has(r.id)) matched.set(r.id, 'suspected');
      }
      return [...matched].map(([entryId, kind]) => ({ entryId, kind }));
    },

    /**
     * Every pair of the Researcher's Library_Entries to flag as a suspected
     * duplicate in the Library_View (Requirement 3.4): two entries with the same
     * Normalised_Title and the same publication year. A pair is excluded when
     * both entries have DOIs whose Normalised_DOIs differ (they are distinct
     * works), and when the pair has been dismissed as "not duplicates" and
     * neither entry's title or year has changed since (Requirement 3.7). Each
     * pair is returned once with ids canonically sorted.
     */
    async suspectedDuplicates(userId: string): Promise<SuspectedPair[]> {
      // Group entries sharing (normalisedTitle, pubYear); both must be present.
      const rows = await sql.all<{
        id: string;
        normalisedTitle: string;
        pubYear: number;
        normalisedDoi: string | null;
      }>(
        `SELECT id, normalisedTitle, pubYear, normalisedDoi
           FROM library_entry
          WHERE userId = ? AND normalisedTitle IS NOT NULL AND pubYear IS NOT NULL
          ORDER BY id ASC`,
        userId,
      );
      const groups = new Map<string, { id: string; normalisedDoi: string | null }[]>();
      for (const r of rows) {
        const key = `${r.normalisedTitle}\u0000${r.pubYear}`;
        const list = groups.get(key) ?? [];
        list.push({ id: r.id, normalisedDoi: r.normalisedDoi });
        groups.set(key, list);
      }
      const pairs: SuspectedPair[] = [];
      for (const list of groups.values()) {
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            const a = list[i]!;
            const b = list[j]!;
            // Both have DOIs that differ => distinct works, not a duplicate.
            if (a.normalisedDoi && b.normalisedDoi && a.normalisedDoi !== b.normalisedDoi) continue;
            const [entryA, entryB] = canonicalPair(a.id, b.id);
            if (await this.isDismissed(userId, entryA, entryB)) continue;
            pairs.push({ entryA, entryB });
          }
        }
      }
      return pairs;
    },

    /**
     * Record a suspected-duplicate pair as "not duplicates" (Requirement 3.7).
     * Stores the canonically sorted pair together with a snapshot of each entry's
     * current Normalised_Title and publication year; {@link isDismissed} compares
     * that snapshot against the entries' current values so the pair re-flags only
     * after either entry's title or year changes. A no-op (returns `false`) when
     * the two ids are equal or either entry is missing or foreign. Returns `true`
     * when the dismissal was stored.
     */
    async dismissDuplicate(userId: string, a: string, b: string): Promise<boolean> {
      if (a === b) return false;
      const [entryA, entryB] = canonicalPair(a, b);
      const rowA = await getRow(userId, entryA);
      const rowB = await getRow(userId, entryB);
      if (!rowA || !rowB) return false;
      await sql.run(
        `INSERT INTO duplicate_dismissed (userId, entryA, entryB, titleA, yearA, titleB, yearB)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (userId, entryA, entryB) DO UPDATE SET
           titleA = excluded.titleA, yearA = excluded.yearA,
           titleB = excluded.titleB, yearB = excluded.yearB`,
        userId,
        entryA,
        entryB,
        rowA.normalisedTitle ?? '',
        rowA.pubYear,
        rowB.normalisedTitle ?? '',
        rowB.pubYear,
      );
      return true;
    },

    /**
     * Whether the pair `(a, b)` is currently dismissed as "not duplicates": a
     * dismissal row exists and the stored title/year snapshot of each entry still
     * matches the entry's current Normalised_Title and publication year. A change
     * to either entry's title or year since the dismissal clears it, so the pair
     * flags again (Requirement 3.7). Ids are canonicalised, so order does not
     * matter.
     */
    async isDismissed(userId: string, a: string, b: string): Promise<boolean> {
      const [entryA, entryB] = canonicalPair(a, b);
      const dismissed = await sql.first<DismissedRow>(
        'SELECT entryA, entryB, titleA, yearA, titleB, yearB FROM duplicate_dismissed WHERE userId = ? AND entryA = ? AND entryB = ?',
        userId,
        entryA,
        entryB,
      );
      if (!dismissed) return false;
      const rowA = await getRow(userId, entryA);
      const rowB = await getRow(userId, entryB);
      if (!rowA || !rowB) return false;
      const sameA = (rowA.normalisedTitle ?? '') === dismissed.titleA && rowA.pubYear === dismissed.yearA;
      const sameB = (rowB.normalisedTitle ?? '') === dismissed.titleB && rowB.pubYear === dismissed.yearB;
      return sameA && sameB;
    },
  };
}

export type LibraryStore = ReturnType<typeof createLibraryStore>;
