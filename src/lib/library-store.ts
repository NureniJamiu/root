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

import { resolveAnchor } from '../data/anchor';
import type { PassageAnchor } from '../data/anchor';
import { markEdited } from '../data/model/provenance';
import type { Provenance } from '../data/model/provenance';
import type { LibraryGraphView } from '../data/model/rules';
import { blobKeys } from './blob-store';
import type { BlobStore } from './blob-store';
import type { Plan } from './ai/plans';
import { normaliseDoi, normaliseTitle } from './doi';
import {
  DIMENSION_IDS,
  canSetDimensionState,
  evidenceItemSchema,
  isMetadataOnlyDimension,
  metadataOnlyRecord,
  pendingRecord,
  validateRecord,
} from './evidence-record';
import type {
  Dimension,
  DimensionId,
  DimensionState,
  EvidenceItem,
  EvidenceRecord,
} from './evidence-record';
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

/**
 * The ordered Pipeline_Stages an Ingestion_Job passes through (decisions D1,
 * D2). A job's `stage` is the stage it is at or about to run; `stageDone` is
 * the set of stages whose work is already persisted. Resume (Requirement 4.6)
 * runs the first stage of this list not in `stageDone`, so the order here is
 * the canonical pipeline order. This is the single source of truth: the
 * Pipeline_Stage functions in `src/lib/ingestion.ts` (task 6.6) import it.
 */
export const INGESTION_STAGES = [
  'ingesting',
  'processing',
  'metadata',
  'verifying',
  'extracting',
  'indexing',
] as const;

/** One Pipeline_Stage of the Ingestion_Pipeline. */
export type IngestionStage = (typeof INGESTION_STAGES)[number];

/** The lifecycle status of an Ingestion_Job. */
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/**
 * How long a job may sit in one Pipeline_Stage before the sweep fails it as
 * "interrupted" (Requirement 4.10): 15 minutes, in milliseconds.
 */
export const STALL_MS = 15 * 60 * 1000;

/**
 * The first Pipeline_Stage not yet in `done`, i.e. where a job resumes
 * (Requirement 4.6). Returns `null` when every stage is done. Pure.
 */
export function nextStage(done: Iterable<string>): IngestionStage | null {
  const set = new Set(done);
  for (const stage of INGESTION_STAGES) if (!set.has(stage)) return stage;
  return null;
}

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
  registryRecord: PublicationMetadata | null;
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

/** Input for creating a Library_Entry and its initial queued Ingestion_Job in one batch. */
export interface CreateEntryWithJobInput extends CreateEntryInput {
  /** Optional Original_File bytes and media type written to the blob store before the batch. */
  original?: { bytes: Uint8Array; mime: string };
  /** Explicit job id; otherwise minted. */
  jobId?: string;
  /** Initial Pipeline_Stage for the queued job; defaults to the first stage. */
  stage?: IngestionStage;
  /** Optional project to include the new entry in as `accepted` in the same batch. */
  projectId?: string;
  /** Origin for the created Project_Inclusion; defaults to `input.origin`. */
  inclusionOrigin?: Origin;
}

/** The result of {@link LibraryStore.createEntryWithJob}. */
export interface EntryWithJob {
  entry: LibraryEntry;
  job: IngestionJob;
  inclusion?: ProjectInclusion;
}

export interface UpdateEntryInput {
  contentState?: ContentState;
  verificationStatus?: VerificationStatus;
  sourceQuality?: SourceQuality;
  metadata?: PublicationMetadata;
  registryRecord?: PublicationMetadata | null;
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

/** A dismissed Observation persisted per project (Requirement 17.10). */
export interface DismissedObservation {
  key: string;
  fingerprint: string;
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

/**
 * An Ingestion_Job: one pass of a Library_Entry through the Ingestion_Pipeline.
 * A job is owned by the user whose entry it ingests (`userId`), but the runner
 * claims it across users by lease (decision D1). `stage` is the stage it is at;
 * `stageDone` is the set of stages whose results are persisted; a job resumes
 * from the first stage not in that set (Requirement 4.6).
 */
export interface IngestionJob {
  id: string;
  entryId: string;
  status: JobStatus;
  /** The current Pipeline_Stage (where the runner resumes). */
  stage: IngestionStage;
  /** The stages already completed, in pipeline order. */
  stageDone: IngestionStage[];
  /** The stage a `failed` job failed in, else `null`. */
  failedStage: IngestionStage | null;
  /** A plain-language failure reason (no stack traces), else `null`. */
  reason: string | null;
  /** The runner currently holding this job, else `null`. */
  leaseOwner: string | null;
  /** When the current lease expires (ISO), else `null`. */
  leaseExpiresAt: string | null;
  /** When the current stage started (ISO), for the 15-minute stall sweep. */
  stageStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What {@link LibraryStore.createJob} records when it enqueues a job. */
export interface CreateJobInput {
  /** An explicit id (e.g. allocated by the Entry_Point); otherwise minted. */
  id?: string;
  entryId: string;
  /** The stage to start at; defaults to the first Pipeline_Stage. */
  stage?: IngestionStage;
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
  registryRecord: string | null;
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
  'id, contentState, verificationStatus, origin, sourceQuality, metadata, registryRecord, ' +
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
  let registryRecord: PublicationMetadata | null = null;
  if (row.registryRecord !== null) {
    try {
      const parsed: unknown = JSON.parse(row.registryRecord);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        registryRecord = parsed as PublicationMetadata;
      }
    } catch {
      // a stored row with unreadable registryRecord degrades to null
    }
  }
  return {
    id: row.id,
    contentState: row.contentState,
    verificationStatus: row.verificationStatus,
    origin: row.origin,
    sourceQuality: row.sourceQuality,
    metadata,
    registryRecord,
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

interface JobRow {
  id: string;
  entryId: string;
  status: JobStatus;
  stage: IngestionStage;
  stageDone: string;
  failedStage: IngestionStage | null;
  reason: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  stageStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const JOB_COLUMNS =
  'id, entryId, status, stage, stageDone, failedStage, reason, ' +
  'leaseOwner, leaseExpiresAt, stageStartedAt, createdAt, updatedAt';

/** Decode the stored `stageDone` JSON, keeping only known stages, in pipeline order. */
function parseStageDone(json: string): IngestionStage[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const present = new Set(raw.filter((s): s is string => typeof s === 'string'));
  return INGESTION_STAGES.filter((stage) => present.has(stage));
}

function toJob(row: JobRow): IngestionJob {
  return {
    id: row.id,
    entryId: row.entryId,
    status: row.status,
    stage: row.stage,
    stageDone: parseStageDone(row.stageDone),
    failedStage: row.failedStage,
    reason: row.reason,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: row.leaseExpiresAt,
    stageStartedAt: row.stageStartedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const paperTextDecoder = new TextDecoder();
const paperTextEncoder = new TextEncoder();

/** The SHA-256 of some bytes as lowercase hex, through WebCrypto (Node + Workers). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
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
/* Evidence_Record row mapping                                                */
/* -------------------------------------------------------------------------- */

/** A row of `evidence_dimension`. */
interface DimensionRow {
  entryId: string;
  dimensionId: DimensionId;
  state: DimensionState;
  reason: string | null;
  setByResearcher: number;
}

/** A row of `evidence_item`. */
interface ItemRow {
  id: string;
  entryId: string;
  dimensionId: DimensionId;
  text: string;
  itemKind: string;
  confidence: string;
  reviewStatus: string;
  variableRole: string | null;
  derivesFrom: string | null;
  anchor: string | null;
  provenance: string;
}

const ITEM_COLUMNS =
  'id, entryId, dimensionId, text, itemKind, confidence, reviewStatus, variableRole, derivesFrom, anchor, provenance';

/** Decode a JSON column, returning `undefined` when it is null or unreadable. */
function parseJson<T>(json: string | null): T | undefined {
  if (json === null) return undefined;
  try {
    return JSON.parse(json) as T;
  } catch {
    return undefined;
  }
}

/**
 * Compose an {@link EvidenceItem} from its stored row. The row columns mirror
 * the pure `evidenceItemSchema` (task 4.20); `variableRole`, `derivesFrom` and
 * `anchor` are nullable columns mapped to optional/nullable fields.
 */
function toItem(row: ItemRow): EvidenceItem {
  const item: EvidenceItem = {
    id: row.id,
    entryId: row.entryId,
    dimensionId: row.dimensionId,
    text: row.text,
    itemKind: row.itemKind as EvidenceItem['itemKind'],
    confidence: row.confidence as EvidenceItem['confidence'],
    reviewStatus: row.reviewStatus as EvidenceItem['reviewStatus'],
    anchor: parseJson<PassageAnchor>(row.anchor) ?? null,
    provenance: parseJson<Provenance>(row.provenance) as Provenance,
  };
  if (row.variableRole !== null) item.variableRole = row.variableRole;
  const derivesFrom = parseJson<string[]>(row.derivesFrom);
  if (derivesFrom) item.derivesFrom = derivesFrom;
  return item;
}

/** The `evidence_item` INSERT statement for one item (used in replace-all). */
function insertItemStatement(item: EvidenceItem, now: string): SqlStatement {
  return stmt(
    `INSERT INTO evidence_item
       (id, entryId, dimensionId, text, itemKind, confidence, reviewStatus, variableRole, derivesFrom, anchor, provenance, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    item.id,
    item.entryId,
    item.dimensionId,
    item.text,
    item.itemKind,
    item.confidence,
    item.reviewStatus,
    item.variableRole ?? null,
    item.derivesFrom ? JSON.stringify(item.derivesFrom) : null,
    item.anchor ? JSON.stringify(item.anchor) : null,
    JSON.stringify(item.provenance),
    now,
    now,
  );
}

/** The `evidence_dimension` INSERT statement for one dimension (replace-all). */
function insertDimensionStatement(entryId: string, dim: Dimension): SqlStatement {
  return stmt(
    `INSERT INTO evidence_dimension (entryId, dimensionId, state, reason, setByResearcher)
     VALUES (?, ?, ?, ?, ?)`,
    entryId,
    dim.dimensionId,
    dim.state,
    dim.reason ?? null,
    dim.setByResearcher ? 1 : 0,
  );
}

/**
 * The outcome of {@link createLibraryStore}'s `acceptAll`: the undo token that
 * {@link LibraryStore.undoAcceptAll} reverts. It names the entry, the items the
 * action moved from `candidate` to `accepted`, and the acceptance time it
 * recorded, so a single undo returns exactly those items to `candidate` and
 * removes that acceptance time (Requirement 12.8).
 */
export interface AcceptAllResult {
  entryId: string;
  /** The ids of the items this action accepted (empty when none were candidates). */
  acceptedItemIds: string[];
  /** The acceptance time recorded on every accepted item by this action. */
  acceptedAt: string;
  /**
   * For each accepted item, the acceptance time its Provenance held *before*
   * this action, so {@link LibraryStore.undoAcceptAll} can restore it exactly
   * (Requirement 12.8). `null` when the item carried no acceptance time.
   */
  priorAcceptedAt: Record<string, string | null>;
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

  /** The stored dimension rows for an entry (empty when none exist yet). */
  async function dimensionRows(entryId: string): Promise<DimensionRow[]> {
    return sql.all<DimensionRow>(
      'SELECT entryId, dimensionId, state, reason, setByResearcher FROM evidence_dimension WHERE entryId = ?',
      entryId,
    );
  }

  /** The stored item rows for an entry, grouped by Dimension_Id. */
  async function itemsByDimension(entryId: string): Promise<Map<DimensionId, EvidenceItem[]>> {
    const rows = await sql.all<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM evidence_item WHERE entryId = ? ORDER BY createdAt ASC, id ASC`,
      entryId,
    );
    const map = new Map<DimensionId, EvidenceItem[]>();
    for (const row of rows) {
      const item = toItem(row);
      const list = map.get(item.dimensionId) ?? [];
      list.push(item);
      map.set(item.dimensionId, list);
    }
    return map;
  }

  /**
   * Compose an entry's stored {@link EvidenceRecord} from its dimension and item
   * rows, or `null` for a missing/foreign entry. An entry with no dimension rows
   * yet (nothing has been seeded) reads as a fresh {@link pendingRecord}.
   */
  async function readRecord(userId: string, entryId: string): Promise<EvidenceRecord | null> {
    if (!(await getRow(userId, entryId))) return null;
    const dims = await dimensionRows(entryId);
    if (dims.length === 0) return pendingRecord(entryId);
    const items = await itemsByDimension(entryId);
    const byId = new Map<DimensionId, DimensionRow>(dims.map((d) => [d.dimensionId, d]));
    return {
      entryId,
      dimensions: DIMENSION_IDS.map((dimensionId) => {
        const row = byId.get(dimensionId);
        const dim: Dimension = {
          dimensionId,
          state: row ? row.state : 'pending',
          setByResearcher: row ? row.setByResearcher !== 0 : false,
          items: items.get(dimensionId) ?? [],
        };
        if (row?.reason != null) dim.reason = row.reason;
        return dim;
      }),
    };
  }

  /** The replace-all batch that persists a whole {@link EvidenceRecord}. */
  function writeRecordStatements(record: EvidenceRecord, now: string): SqlStatement[] {
    const statements: SqlStatement[] = [
      stmt('DELETE FROM evidence_item WHERE entryId = ?', record.entryId),
      stmt('DELETE FROM evidence_dimension WHERE entryId = ?', record.entryId),
    ];
    for (const dim of record.dimensions) {
      statements.push(insertDimensionStatement(record.entryId, dim));
      for (const item of dim.items) statements.push(insertItemStatement(item, now));
    }
    return statements;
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

    /**
     * Create a Library_Entry and its initial `queued` Ingestion_Job (and optional
     * `accepted` Project_Inclusion) in **one `sql.batch`** (decision D1,
     * Requirements 1.9, 1.10, 2.9, 4.1, 16.2). When `input.original` is supplied,
     * the blob is written first so a stored row never points at a missing blob;
     * if the SQL batch fails, the blob is cleaned up best-effort.
     */
    async createEntryWithJob(
      userId: string,
      plan: Plan,
      input: CreateEntryWithJobInput,
    ): Promise<EntryWithJob> {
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
      const jobId = input.jobId ?? crypto.randomUUID();
      if (await sql.first('SELECT 1 FROM library_entry WHERE id = ?', id)) {
        throw new LibraryError(409, 'invalid', 'a library entry with this id already exists');
      }
      const metadata = input.metadata ?? {};
      const keys = duplicateKeys(metadata);

      let originalKey: string | null = null;
      let originalMime: string | null = null;
      let originalSha256: string | null = null;
      if (input.original) {
        originalSha256 = await sha256Hex(input.original.bytes);
        originalKey = blobKeys.libraryOriginal(userId, id);
        originalMime = input.original.mime;
        // Blob first: if it throws, no SQL row is written.
        await blobs.put(originalKey, input.original.bytes, originalMime);
      }

      const statements: SqlStatement[] = [
        stmt(
          `INSERT INTO library_entry
             (id, userId, contentState, verificationStatus, origin, sourceQuality, metadata,
              normalisedDoi, normalisedTitle, pubYear, originalKey, originalMime, originalSha256,
              createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, 'not-assessed', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          userId,
          contentState,
          input.verificationStatus ?? 'pending',
          input.origin,
          JSON.stringify(metadata),
          keys.normalisedDoi,
          keys.normalisedTitle,
          keys.pubYear,
          originalKey,
          originalMime,
          originalSha256,
          now,
          now,
        ),
        this.jobInsertStatement(
          userId,
          { id: jobId, entryId: id, ...(input.stage !== undefined ? { stage: input.stage } : {}) },
          now,
        ),
      ];

      if (input.projectId) {
        statements.push(
          stmt(
            `INSERT INTO project_inclusion
               (projectId, entryId, userId, status, origin, relevance, reason, createdAt, updatedAt)
             VALUES (?, ?, ?, 'accepted', ?, 'not-assessed', NULL, ?, ?)`,
            input.projectId,
            id,
            userId,
            input.inclusionOrigin ?? input.origin,
            now,
            now,
          ),
        );
      }

      try {
        await sql.batch(statements);
      } catch (err) {
        if (originalKey) await blobs.delete([originalKey]).catch(() => {});
        throw err;
      }

      const entry = (await get(userId, id))!;
      const job = (await this.getJob(userId, jobId))!;
      const inclusion = input.projectId ? ((await this.getInclusion(userId, input.projectId, id)) ?? undefined) : undefined;
      return inclusion ? { entry, job, inclusion } : { entry, job };
    },

    /** One entry, or `null` for both a missing and a foreign entry. */
    get,

    /**
     * Fetch the subset of `ids` owned by `userId`, chunked to stay well under
     * D1's 100-parameter-per-query limit. Missing and foreign ids are omitted.
     */
    async getByIds(userId: string, ids: readonly string[]): Promise<LibraryEntry[]> {
      const unique = [...new Set(ids)];
      if (unique.length === 0) return [];
      const CHUNK = 90;
      const out: LibraryEntry[] = [];
      for (let i = 0; i < unique.length; i += CHUNK) {
        const chunk = unique.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(', ');
        const rows = await sql.all<EntryRow>(
          `SELECT ${SELECT_COLUMNS} FROM library_entry WHERE userId = ? AND id IN (${placeholders})`,
          userId,
          ...chunk,
        );
        for (const row of rows) out.push(toEntry(row));
      }
      return out;
    },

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
        registryRecord:
          input.registryRecord !== undefined
            ? input.registryRecord === null
              ? null
              : JSON.stringify(input.registryRecord)
            : existing.registryRecord,
        pageNotes: input.pageNotes !== undefined ? input.pageNotes : existing.pageNotes,
      };
      await sql.run(
        `UPDATE library_entry
           SET contentState = ?, verificationStatus = ?, sourceQuality = ?, metadata = ?, registryRecord = ?, pageNotes = ?,
               normalisedDoi = ?, normalisedTitle = ?, pubYear = ?, updatedAt = ?
         WHERE id = ? AND userId = ?`,
        next.contentState,
        next.verificationStatus,
        next.sourceQuality,
        next.metadata,
        next.registryRecord,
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
     * Attach an Original_File to an existing `metadata-only` Library_Entry,
     * transitioning its Content_State to `processing` and enqueuing a new
     * `queued` Ingestion_Job in one `sql.batch` while keeping the same id,
     * Publication_Metadata, Source_Quality and Project_Inclusions
     * (Requirements 1.9, 2.10, 6.7). Refuses non-`metadata-only` entries and
     * enforces the per-plan Library_Limit. Returns `null` for a missing or
     * foreign entry.
     */
    async attachOriginal(
      userId: string,
      entryId: string,
      plan: Plan,
      bytes: Uint8Array,
      mime: string,
    ): Promise<{ entry: LibraryEntry; job: IngestionJob } | null> {
      const existing = await getRow(userId, entryId);
      if (!existing) return null;
      if (existing.contentState !== 'metadata-only') {
        throw new LibraryError(
          409,
          'invalid',
          'A PDF can only be attached to a metadata-only library entry.',
        );
      }
      const check = await this.canAddContent(userId, plan);
      if (!check.ok) {
        throw new LibraryError(
          409,
          'limit',
          `Your plan allows ${check.limit} library entries with content. Remove one to add another.`,
          check.limit,
        );
      }
      const sha256 = await sha256Hex(bytes);
      const key = blobKeys.libraryOriginal(userId, entryId);
      const now = new Date().toISOString();
      const jobId = crypto.randomUUID();
      // Blob first: if it throws, nothing on the row changed.
      await blobs.put(key, bytes, mime);
      try {
        await sql.batch([
          stmt(
            `UPDATE library_entry
                SET originalKey = ?, originalMime = ?, originalSha256 = ?, contentState = 'processing', updatedAt = ?
              WHERE id = ? AND userId = ?`,
            key,
            mime,
            sha256,
            now,
            entryId,
            userId,
          ),
          this.jobInsertStatement(userId, { id: jobId, entryId }, now),
        ]);
      } catch (err) {
        await blobs.delete([key]).catch(() => {});
        throw err;
      }
      const entry = (await get(userId, entryId))!;
      const job = (await this.getJob(userId, jobId))!;
      return { entry, job };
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
      return [
        stmt('DELETE FROM project_inclusion WHERE projectId = ? AND userId = ?', projectId, userId),
        stmt('DELETE FROM dismissed_observation WHERE projectId = ? AND userId = ?', projectId, userId),
      ];
    },

    /* -- Dismissed observations (Requirement 17.10) ------------------------- */

    /** List every dismissed observation (key + fingerprint) for one project, user-scoped. */
    async listDismissedObservations(userId: string, projectId: string): Promise<DismissedObservation[]> {
      const rows = await sql.all<{ key: string; fingerprint: string }>(
        'SELECT key, fingerprint FROM dismissed_observation WHERE userId = ? AND projectId = ? ORDER BY key ASC',
        userId,
        projectId,
      );
      return rows.map((r) => ({ key: r.key, fingerprint: r.fingerprint }));
    },

    /**
     * Record (or update the fingerprint of) a dismissed observation for one
     * project (Requirement 17.10). Upserts by `(projectId, key)` scoped to the
     * owning `userId` so re-dismissing an observation after its concerned items
     * changed stores the new fingerprint without affecting any other user.
     */
    async dismissObservation(
      userId: string,
      projectId: string,
      key: string,
      fingerprint: string,
    ): Promise<DismissedObservation> {
      await sql.run(
        `INSERT INTO dismissed_observation (userId, projectId, key, fingerprint)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (projectId, key) DO UPDATE SET fingerprint = excluded.fingerprint
         WHERE dismissed_observation.userId = excluded.userId`,
        userId,
        projectId,
        key,
        fingerprint,
      );
      return { key, fingerprint };
    },

    /**
     * The minimal library view the shared rule engine needs for a project
     * (M1 plan D7, Requirements 14.1, 14.12): the project's Project_Inclusions
     * keyed by entry id, and the Researcher's existing Library_Entries mapped
     * to the Paper_Text version numbers each holds (empty set when an entry
     * has no Paper_Text yet). User-scoped so foreign entries and inclusions
     * are never visible.
     */
    async graphView(userId: string, projectId: string): Promise<LibraryGraphView> {
      const [entryRows, inclusionRows] = await Promise.all([
        sql.all<{ entryId: string; version: number | null }>(
          `SELECT e.id AS entryId, pt.version AS version
             FROM library_entry e
             LEFT JOIN paper_text pt ON pt.entryId = e.id
            WHERE e.userId = ?`,
          userId,
        ),
        sql.all<{ entryId: string; status: InclusionStatus }>(
          'SELECT entryId, status FROM project_inclusion WHERE projectId = ? AND userId = ?',
          projectId,
          userId,
        ),
      ]);
      const entries = new Map<string, Set<number>>();
      for (const row of entryRows) {
        let versions = entries.get(row.entryId);
        if (!versions) {
          versions = new Set<number>();
          entries.set(row.entryId, versions);
        }
        if (row.version !== null) versions.add(row.version);
      }
      const inclusions = new Map<string, InclusionStatus>();
      for (const row of inclusionRows) {
        inclusions.set(row.entryId, row.status);
      }
      return { inclusions, entries };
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

    /* -- Evidence_Record ---------------------------------------------------- */

    /**
     * The full {@link EvidenceRecord} for an entry: its eleven Dimensions with
     * their Dimension_States composed from the `evidence_dimension` rows, each
     * carrying the matching `evidence_item` rows (Requirement 11.1). An entry
     * that has no dimension rows yet reads as a fresh {@link pendingRecord} with
     * every Dimension `pending` and no items (Requirement 11.3). Returns `null`
     * for a missing or foreign entry.
     */
    async getRecord(userId: string, entryId: string): Promise<EvidenceRecord | null> {
      return readRecord(userId, entryId);
    },

    /**
     * Store an entry's whole Evidence_Record, replacing every dimension and item
     * row in one batch. The record is validated first (Requirement 11.1, 11.2):
     * a record that omits, duplicates or adds a Dimension_Id, or holds a
     * Dimension without a state, is refused with a {@link LibraryError} naming
     * the invalid Dimension, leaving the stored record unchanged. Returns the
     * stored record, or `null` for a missing or foreign entry.
     */
    async putRecord(userId: string, entryId: string, record: EvidenceRecord): Promise<EvidenceRecord | null> {
      if (!(await getRow(userId, entryId))) return null;
      const normalised: EvidenceRecord = { ...record, entryId };
      const result = validateRecord(normalised);
      if (!result.ok) {
        throw new LibraryError(400, 'invalid', `invalid Evidence_Record: ${result.reason}`);
      }
      await sql.batch(writeRecordStatements(normalised, new Date().toISOString()));
      return readRecord(userId, entryId);
    },

    /**
     * Seed the Dimensions that a newly-`processing` entry or a new Paper_Text
     * version introduces: each of the ten non-`publication` Dimensions that
     * holds no Evidence_Item and whose state the Researcher has not set becomes
     * `pending`; the `publication` Dimension and every Researcher-set or
     * item-bearing Dimension is left unchanged (Requirement 11.3). Creates the
     * `evidence_dimension` rows when the entry has none yet. Returns the
     * resulting record, or `null` for a missing or foreign entry.
     */
    async ensurePendingDimensions(userId: string, entryId: string): Promise<EvidenceRecord | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((dim) => {
          if (isMetadataOnlyDimension(dim.dimensionId)) return dim;
          if (dim.setByResearcher || dim.items.length > 0) return dim;
          return { ...dim, state: 'pending' as DimensionState };
        }),
      };
      await sql.batch(writeRecordStatements(next, new Date().toISOString()));
      return readRecord(userId, entryId);
    },

    /**
     * Apply the metadata-only form of the record (Requirement 6.3): the ten
     * Dimensions other than `publication` become `not-extractable` with zero
     * Evidence_Items, used when a Library_Entry fails full-text ingestion. The
     * `publication` Dimension is left unchanged. Returns the resulting record,
     * or `null` for a missing or foreign entry.
     */
    async setMetadataOnlyRecord(userId: string, entryId: string): Promise<EvidenceRecord | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      const next = metadataOnlyRecord(record);
      await sql.batch(writeRecordStatements(next, new Date().toISOString()));
      return readRecord(userId, entryId);
    },

    /**
     * Store a new Evidence_Item in its Dimension and set that Dimension's state
     * to `found` (Requirement 11.16). The item is validated against the pure
     * `evidenceItemSchema`, and — outside the `publication` Dimension — its
     * Passage_Anchor must resolve against the entry's highest Paper_Text version
     * (Requirements 10.3, 10.4, 10.6): an anchorless item outside `publication`,
     * or one whose anchor fails resolution, is rejected with a
     * {@link LibraryError} and nothing is stored. Written as one read-decide-batch
     * so a failure keeps prior values. Returns the stored item, or `null` for a
     * missing or foreign entry.
     */
    async addItem(userId: string, entryId: string, item: EvidenceItem): Promise<EvidenceItem | null> {
      if (!(await getRow(userId, entryId))) return null;
      const candidate: EvidenceItem = { ...item, entryId };
      const parsed = evidenceItemSchema.safeParse(candidate);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new LibraryError(400, 'invalid', issue ? issue.message : 'invalid Evidence_Item');
      }
      const stored = parsed.data;
      // Outside `publication`, the anchor must resolve against the latest text.
      if (!isMetadataOnlyDimension(stored.dimensionId)) {
        if (!stored.anchor) {
          throw new LibraryError(
            400,
            'invalid',
            `an Evidence_Item in the "${stored.dimensionId}" dimension requires a Passage_Anchor`,
          );
        }
        const latest = await this.getLatestPaperText(userId, entryId);
        if (!latest || stored.anchor.version !== latest.version) {
          throw new LibraryError(400, 'invalid', 'the passage does not match the paper text');
        }
        const resolution = resolveAnchor(latest, stored.anchor);
        if (!resolution.resolved) {
          throw new LibraryError(400, 'invalid', 'the passage does not match the paper text');
        }
      }
      const record = (await readRecord(userId, entryId))!;
      const now = new Date().toISOString();
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((dim) =>
          dim.dimensionId === stored.dimensionId
            ? { ...dim, state: 'found' as DimensionState, items: [...dim.items, stored] }
            : dim,
        ),
      };
      await sql.batch(writeRecordStatements(next, now));
      return stored;
    },

    /**
     * One stored Evidence_Item, or `null` for a missing/foreign entry or an item
     * that is not in the entry.
     */
    async getItem(userId: string, entryId: string, itemId: string): Promise<EvidenceItem | null> {
      if (!(await getRow(userId, entryId))) return null;
      const row = await sql.first<ItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM evidence_item WHERE id = ? AND entryId = ?`,
        itemId,
        entryId,
      );
      return row ? toItem(row) : null;
    },

    /**
     * Accept a `candidate` Evidence_Item: set its Review_Status to `accepted`
     * and record the acceptance time in its Extracted_Provenance, leaving text,
     * Item_Kind, Confidence and Passage_Anchor unchanged (Requirement 12.2).
     * Returns the updated item, or `null` for a missing/foreign entry or item.
     */
    async acceptItem(userId: string, entryId: string, itemId: string): Promise<EvidenceItem | null> {
      return this.setReviewStatus(userId, entryId, itemId, 'accepted');
    },

    /**
     * Reject an Evidence_Item: set its Review_Status to `rejected`. The item is
     * kept in the Evidence_Record but left out of canvas placement and AI context
     * (Requirement 12.3). Returns the updated item, or `null` when not found.
     */
    async rejectItem(userId: string, entryId: string, itemId: string): Promise<EvidenceItem | null> {
      return this.setReviewStatus(userId, entryId, itemId, 'rejected');
    },

    /**
     * Mark an `accepted` Evidence_Item as checked against its passage, setting
     * its Review_Status to `verified` (Requirement 12.5). Only an `accepted`
     * item may be verified: calling this on an item with any other Review_Status
     * is refused with a {@link LibraryError}. Returns the updated item, or `null`
     * for a missing/foreign entry or item.
     */
    async markVerified(userId: string, entryId: string, itemId: string): Promise<EvidenceItem | null> {
      const item = await this.getItem(userId, entryId, itemId);
      if (!item) return null;
      if (item.reviewStatus !== 'accepted') {
        throw new LibraryError(
          400,
          'invalid',
          'only an accepted Evidence_Item can be marked as checked',
        );
      }
      return this.setReviewStatus(userId, entryId, itemId, 'verified');
    },

    /**
     * Set one Evidence_Item's Review_Status, recording the acceptance time in the
     * item's Extracted_Provenance when moving to `accepted` or `verified`
     * (Requirement 12.2). Written as one read-decide-batch so a failure keeps
     * prior values (Requirement 12.13). Returns the updated item, or `null` for a
     * missing/foreign entry or item.
     */
    async setReviewStatus(
      userId: string,
      entryId: string,
      itemId: string,
      reviewStatus: EvidenceItem['reviewStatus'],
    ): Promise<EvidenceItem | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      let updated: EvidenceItem | null = null;
      const now = new Date().toISOString();
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((dim) => {
          if (!dim.items.some((i) => i.id === itemId)) return dim;
          return {
            ...dim,
            items: dim.items.map((i) => {
              if (i.id !== itemId) return i;
              const provenance =
                reviewStatus === 'accepted' || reviewStatus === 'verified'
                  ? recordAcceptance(i.provenance, now)
                  : i.provenance;
              updated = { ...i, reviewStatus, provenance };
              return updated;
            }),
          };
        }),
      };
      if (!updated) return null;
      await sql.batch(writeRecordStatements(next, now));
      return updated;
    },

    /**
     * Save an edit to an Evidence_Item's `text`, `itemKind`, `confidence`,
     * `variableRole` or `anchor` (Requirement 12.4). The edited item is
     * revalidated — empty text, an anchor that fails resolution outside
     * `publication`, or an `interpretation` naming no stored non-`rejected`
     * `stated` item of the same entry is rejected with a {@link LibraryError} and
     * the previous values are kept (Requirement 12.11). An AI-extracted item's
     * Provenance is marked `edited`; a `verified` item whose text or anchor
     * changed returns to `accepted` (Requirement 12.6). Returns the updated item,
     * or `null` for a missing/foreign entry or item.
     */
    async editItem(
      userId: string,
      entryId: string,
      itemId: string,
      edit: Partial<
        Pick<EvidenceItem, 'text' | 'itemKind' | 'confidence' | 'variableRole' | 'derivesFrom' | 'anchor'>
      >,
    ): Promise<EvidenceItem | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      const current = record.dimensions.flatMap((d) => d.items).find((i) => i.id === itemId);
      if (!current) return null;

      if ('text' in edit && (typeof edit.text !== 'string' || edit.text.trim().length === 0)) {
        throw new LibraryError(400, 'invalid', 'Evidence item text cannot be empty.');
      }

      const merged: EvidenceItem = {
        ...current,
        ...('text' in edit ? { text: edit.text! } : {}),
        ...('itemKind' in edit ? { itemKind: edit.itemKind! } : {}),
        ...('confidence' in edit ? { confidence: edit.confidence! } : {}),
        ...('anchor' in edit ? { anchor: edit.anchor ?? null } : {}),
      };
      if ('variableRole' in edit) {
        if (edit.variableRole === undefined) delete merged.variableRole;
        else merged.variableRole = edit.variableRole;
      }
      if ('derivesFrom' in edit) {
        if (edit.derivesFrom === undefined) delete merged.derivesFrom;
        else merged.derivesFrom = edit.derivesFrom;
      }

      const parsed = evidenceItemSchema.safeParse(merged);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new LibraryError(400, 'invalid', issue ? issue.message : 'invalid Evidence_Item edit');
      }
      const editedItem = parsed.data;

      const textChanged = 'text' in edit && edit.text !== current.text;
      const anchorChanged =
        'anchor' in edit && JSON.stringify(edit.anchor ?? null) !== JSON.stringify(current.anchor);

      // An anchored item's new anchor must resolve against the latest text.
      if (!isMetadataOnlyDimension(editedItem.dimensionId) && anchorChanged) {
        if (!editedItem.anchor) {
          throw new LibraryError(
            400,
            'invalid',
            `an Evidence_Item in the "${editedItem.dimensionId}" dimension requires a Passage_Anchor`,
          );
        }
        const latest = await this.getLatestPaperText(userId, entryId);
        const resolution =
          latest && editedItem.anchor.version === latest.version
            ? resolveAnchor(latest, editedItem.anchor)
            : null;
        if (!resolution || !resolution.resolved) {
          throw new LibraryError(400, 'invalid', 'the passage does not match the paper text');
        }
      }

      // An interpretation must name at least one stored non-rejected stated item.
      if (editedItem.itemKind === 'interpretation') {
        const statedIds = new Set(
          record.dimensions
            .flatMap((d) => d.items)
            .filter((i) => i.id !== itemId && i.itemKind === 'stated' && i.reviewStatus !== 'rejected')
            .map((i) => i.id),
        );
        const roots = (editedItem.derivesFrom ?? []).filter((id) => statedIds.has(id));
        if (roots.length === 0) {
          throw new LibraryError(
            400,
            'invalid',
            'an interpretation must name at least one accepted stated Evidence_Item of the same entry',
          );
        }
      }

      // Mark AI provenance edited; keep extracted provenance's anchor in sync;
      // a verified item returns to accepted when its text or anchor changed (Requirement 12.6).
      let reviewStatus = editedItem.reviewStatus;
      if (reviewStatus === 'verified' && (textChanged || anchorChanged)) reviewStatus = 'accepted';
      let nextProvenance = markEdited(editedItem.provenance);
      if (anchorChanged && editedItem.anchor && nextProvenance.origin === 'extracted') {
        nextProvenance = { ...nextProvenance, anchor: { ...editedItem.anchor } };
      }
      const finalItem: EvidenceItem = {
        ...editedItem,
        reviewStatus,
        provenance: nextProvenance,
      };

      const now = new Date().toISOString();
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((dim) =>
          dim.items.some((i) => i.id === itemId)
            ? { ...dim, items: dim.items.map((i) => (i.id === itemId ? finalItem : i)) }
            : dim,
        ),
      };
      await sql.batch(writeRecordStatements(next, now));
      return finalItem;
    },

    /**
     * Accept every `candidate` Evidence_Item of a Dimension (or, with no
     * `dimensionId`, of the whole entry) as one action: each moves to `accepted`
     * with the acceptance time recorded in its Provenance (Requirement 12.8).
     * Returns an {@link AcceptAllResult} naming the items this action accepted
     * and the acceptance time it recorded — the token {@link undoAcceptAll}
     * reverts. Returns `null` for a missing or foreign entry. Written as one
     * read-decide-batch so a failure keeps prior values.
     */
    async acceptAll(
      userId: string,
      entryId: string,
      dimensionId?: DimensionId,
    ): Promise<AcceptAllResult | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      const now = new Date().toISOString();
      const acceptedItemIds: string[] = [];
      const priorAcceptedAt: Record<string, string | null> = {};
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((dim) => {
          if (dimensionId !== undefined && dim.dimensionId !== dimensionId) return dim;
          return {
            ...dim,
            items: dim.items.map((i) => {
              if (i.reviewStatus !== 'candidate') return i;
              acceptedItemIds.push(i.id);
              priorAcceptedAt[i.id] = acceptedAtOf(i.provenance);
              return { ...i, reviewStatus: 'accepted' as EvidenceItem['reviewStatus'], provenance: recordAcceptance(i.provenance, now) };
            }),
          };
        }),
      };
      if (acceptedItemIds.length > 0) await sql.batch(writeRecordStatements(next, now));
      return { entryId, acceptedItemIds, acceptedAt: now, priorAcceptedAt };
    },

    /**
     * Undo one {@link acceptAll} action, given its {@link AcceptAllResult} token:
     * return exactly the items that action accepted to `candidate` and remove the
     * acceptance time it recorded from their Provenance (Requirement 12.8). An
     * item whose Review_Status is no longer `accepted`, or whose acceptance time
     * no longer matches the token (it was changed since), is left untouched, so
     * the undo is a clean single step. Returns the resulting record, or `null`
     * for a missing or foreign entry.
     */
    async undoAcceptAll(userId: string, token: AcceptAllResult): Promise<EvidenceRecord | null> {
      const record = await readRecord(userId, token.entryId);
      if (!record) return null;
      const toRevert = new Set(token.acceptedItemIds);
      if (toRevert.size === 0) return record;
      const now = new Date().toISOString();
      const next: EvidenceRecord = {
        entryId: token.entryId,
        dimensions: record.dimensions.map((dim) => ({
          ...dim,
          items: dim.items.map((i) => {
            if (!toRevert.has(i.id) || i.reviewStatus !== 'accepted') return i;
            // Only revert when the item still carries the acceptance time this
            // action recorded; a later change took ownership otherwise.
            if (acceptedAtOf(i.provenance) !== token.acceptedAt) return i;
            return {
              ...i,
              reviewStatus: 'candidate' as EvidenceItem['reviewStatus'],
              provenance: restoreAcceptance(i.provenance, token.priorAcceptedAt[i.id] ?? null),
            };
          }),
        })),
      };
      await sql.batch(writeRecordStatements(next, now));
      return readRecord(userId, token.entryId);
    },

    /**
     * Set a Dimension's Dimension_State, recording the Researcher as the setter
     * and an optional reason (Requirement 12.7). The change is applied only when
     * {@link canSetDimensionState} allows it for the Dimension's current items —
     * `found` needs a non-`rejected` item; `absent`/`not-extractable`/
     * `not-applicable` need no `accepted` or `verified` item — otherwise the
     * previous Dimension_State is kept and a {@link LibraryError} is raised
     * (Requirement 12.12). Returns the resulting record, or `null` for a
     * missing/foreign entry.
     */
    async setDimensionState(
      userId: string,
      entryId: string,
      dimensionId: DimensionId,
      state: DimensionState,
      reason?: string,
    ): Promise<EvidenceRecord | null> {
      const record = await readRecord(userId, entryId);
      if (!record) return null;
      const dim = record.dimensions.find((d) => d.dimensionId === dimensionId);
      if (!dim) return null;
      if (!canSetDimensionState(state, dim.items)) {
        throw new LibraryError(
          400,
          'invalid',
          `cannot set the "${dimensionId}" dimension to "${state}" given its evidence items`,
        );
      }
      const now = new Date().toISOString();
      const next: EvidenceRecord = {
        entryId,
        dimensions: record.dimensions.map((d) => {
          if (d.dimensionId !== dimensionId) return d;
          const updated: Dimension = { ...d, state, setByResearcher: true, items: d.items };
          if (reason !== undefined) updated.reason = reason;
          else delete updated.reason;
          return updated;
        }),
      };
      await sql.batch(writeRecordStatements(next, now));
      return readRecord(userId, entryId);
    },

    /* -- Ingestion_Jobs ----------------------------------------------------- */

    /**
     * The `ingestion_job` INSERT statement for an entry, for a batch with the
     * entry's own INSERT so the Entry_Point writes both atomically (decision D1,
     * Requirement 4.1). The job starts `queued` at `stage` (the first
     * Pipeline_Stage by default) with an empty `stageDone` and no lease. The
     * caller is responsible for the entry existing and for `userId` ownership;
     * this is a pure statement builder and does not read.
     */
    jobInsertStatement(userId: string, input: CreateJobInput, now: string): SqlStatement {
      const id = input.id ?? crypto.randomUUID();
      return stmt(
        `INSERT INTO ingestion_job
           (id, entryId, userId, status, stage, stageDone, createdAt, updatedAt)
         VALUES (?, ?, ?, 'queued', ?, '[]', ?, ?)`,
        id,
        input.entryId,
        userId,
        input.stage ?? INGESTION_STAGES[0],
        now,
        now,
      );
    },

    /**
     * Enqueue an Ingestion_Job for an entry: status `queued`, an initial stage
     * (the first Pipeline_Stage by default), empty `stageDone`, no lease
     * (Requirement 4.1). Returns the created job, or `null` for a missing or
     * foreign entry. A route that creates the entry in the same request should
     * instead use {@link jobInsertStatement} in the entry's batch; this method
     * is for enqueuing against an entry that already exists (e.g. a file attach,
     * Requirement 2.10).
     */
    async createJob(userId: string, input: CreateJobInput): Promise<IngestionJob | null> {
      if (!(await getRow(userId, input.entryId))) return null;
      const now = new Date().toISOString();
      const id = input.id ?? crypto.randomUUID();
      if (await sql.first('SELECT 1 FROM ingestion_job WHERE id = ?', id)) {
        throw new LibraryError(409, 'invalid', 'an ingestion job with this id already exists');
      }
      await sql.batch([this.jobInsertStatement(userId, { ...input, id }, now)]);
      return this.getJob(userId, id);
    },

    /** One Ingestion_Job by id, or `null` for a missing or foreign job. */
    async getJob(userId: string, id: string): Promise<IngestionJob | null> {
      const row = await sql.first<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ? AND userId = ?`,
        id,
        userId,
      );
      return row ? toJob(row) : null;
    },

    /**
     * The Ingestion_Job for an entry, or `null` when the entry has none or is
     * missing/foreign. An entry has at most one job at a time; when several
     * exist (a retry re-enqueues the same row, but an attach may create a new
     * one over the entry's life), the most recent is returned.
     */
    async getJobForEntry(userId: string, entryId: string): Promise<IngestionJob | null> {
      const row = await sql.first<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE entryId = ? AND userId = ? ORDER BY createdAt DESC`,
        entryId,
        userId,
      );
      return row ? toJob(row) : null;
    },

    /** The user's Ingestion_Jobs, newest first. */
    async listJobs(userId: string): Promise<IngestionJob[]> {
      const rows = await sql.all<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE userId = ? ORDER BY createdAt DESC`,
        userId,
      );
      return rows.map(toJob);
    },

    /**
     * The user's Ingestion_Jobs with the given ids (for the polling endpoint),
     * newest first. Ids the user does not own are silently dropped, so a poll
     * cannot probe another Researcher's jobs (Requirement 4.3).
     */
    async jobsByIds(userId: string, ids: string[]): Promise<IngestionJob[]> {
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await sql.all<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE userId = ? AND id IN (${placeholders}) ORDER BY createdAt DESC`,
        userId,
        ...ids,
      );
      return rows.map(toJob);
    },

    /**
     * Claim the next runnable Ingestion_Job for `owner` — this is the runner's
     * atomic claim and is **cross-user by lease** (decision D1), so it is not
     * `userId`-scoped. A job is runnable when it is `queued`, or `running` with
     * a lease that has expired at or before `now` (a crashed runtime). The claim
     * is a compare-and-set `UPDATE … WHERE status IN ('queued','running') AND
     * (leaseExpiresAt IS NULL OR leaseExpiresAt < ?)` against one job's id, so
     * two runners racing for the same job see exactly one win: the loser's
     * UPDATE changes zero rows and it tries the next candidate. Sets the job
     * `running`, records `leaseOwner`, `leaseExpiresAt = now + leaseMs` and
     * `stageStartedAt = now`. Returns the claimed job, or `null` when none is
     * runnable. `now` is an ISO string; `leaseMs` the lease length.
     */
    async claimJob(owner: string, now: string, leaseMs: number): Promise<IngestionJob | null> {
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMs).toISOString();
      // Candidates oldest-first, so the queue is fair; the `idx_job_claim` index
      // on (status, leaseExpiresAt) serves this scan.
      const candidates = await sql.all<{ id: string }>(
        `SELECT id FROM ingestion_job
          WHERE status IN ('queued', 'running')
            AND (leaseExpiresAt IS NULL OR leaseExpiresAt < ?)
          ORDER BY createdAt ASC`,
        now,
      );
      for (const { id } of candidates) {
        // Compare-and-set against this one job: only the runner whose UPDATE
        // changes the row has claimed it (the WHERE re-checks the lease so a
        // racing runner that claimed it a moment ago changes zero rows here).
        const result = await sql.run(
          `UPDATE ingestion_job
             SET status = 'running', leaseOwner = ?, leaseExpiresAt = ?, stageStartedAt = ?, updatedAt = ?
           WHERE id = ?
             AND status IN ('queued', 'running')
             AND (leaseExpiresAt IS NULL OR leaseExpiresAt < ?)`,
          owner,
          leaseExpiresAt,
          now,
          now,
          id,
          now,
        );
        if (result.changes > 0) {
          const row = await sql.first<JobRow>(`SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ?`, id);
          return row ? toJob(row) : null;
        }
      }
      return null;
    },

    /**
     * Extend a claimed job's lease to `now + leaseMs`, for a runner still working
     * a long stage (decision D1). Only the current `leaseOwner` may renew, and
     * only while the job is `running`, so a renew after the job was swept to
     * `failed` or claimed by another runtime changes nothing. Returns the updated
     * job, or `null` when the renew did not apply.
     */
    async renewLease(id: string, owner: string, now: string, leaseMs: number): Promise<IngestionJob | null> {
      const leaseExpiresAt = new Date(new Date(now).getTime() + leaseMs).toISOString();
      const result = await sql.run(
        `UPDATE ingestion_job
           SET leaseExpiresAt = ?, updatedAt = ?
         WHERE id = ? AND status = 'running' AND leaseOwner = ?`,
        leaseExpiresAt,
        now,
        id,
        owner,
      );
      if (result.changes === 0) return null;
      const row = await sql.first<JobRow>(`SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ?`, id);
      return row ? toJob(row) : null;
    },

    /**
     * Mark a Pipeline_Stage complete: add `stage` to the job's `stageDone` set
     * and advance `stage` to the first stage not yet done (decision D1,
     * Requirement 4.6). The job stays `running` and keeps its lease; completing
     * the last stage leaves `stage` at that last stage with every stage in
     * `stageDone` (use {@link completeJob} to finish). Also refreshes
     * `stageStartedAt` to `now` so the stall sweep measures the new stage.
     * Only the current `leaseOwner` may advance a `running` job. Returns the
     * updated job, or `null` when it did not apply.
     */
    async completeStage(
      id: string,
      owner: string,
      stage: IngestionStage,
      now: string,
    ): Promise<IngestionJob | null> {
      const current = await sql.first<JobRow>(`SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ?`, id);
      if (!current || current.status !== 'running' || current.leaseOwner !== owner) return null;
      const done = parseStageDone(current.stageDone);
      const nextDone = done.includes(stage) ? done : INGESTION_STAGES.filter((s) => done.includes(s) || s === stage);
      const advanced = nextStage(nextDone) ?? stage;
      await sql.run(
        `UPDATE ingestion_job
           SET stageDone = ?, stage = ?, stageStartedAt = ?, updatedAt = ?
         WHERE id = ? AND leaseOwner = ?`,
        JSON.stringify(nextDone),
        advanced,
        now,
        now,
        id,
        owner,
      );
      return this.getJobById(id);
    },

    /**
     * Mark a job `succeeded` once every Pipeline_Stage has run (Requirement 4.4).
     * Clears the lease. Only the current `leaseOwner` may complete a `running`
     * job. Returns the updated job, or `null` when it did not apply.
     */
    async completeJob(id: string, owner: string, now: string): Promise<IngestionJob | null> {
      const result = await sql.run(
        `UPDATE ingestion_job
           SET status = 'succeeded', leaseOwner = NULL, leaseExpiresAt = NULL, updatedAt = ?
         WHERE id = ? AND status = 'running' AND leaseOwner = ?`,
        now,
        id,
        owner,
      );
      if (result.changes === 0) return null;
      return this.getJobById(id);
    },

    /**
     * Fail a job in `stage` with a plain-language `reason` (no stack traces,
     * Requirement 4.5): set status `failed`, record `failedStage` and `reason`,
     * clear the lease, and set the entry's Content_State to `failed`, all in one
     * batch so the two rows move together. Completed stages' `stageDone` and
     * their Original_File / Paper_Text results are kept for a later retry. Only
     * the current `leaseOwner` may fail a `running` job; a `queued` job (e.g.
     * swept) may be failed by the sweeper regardless of owner — see
     * {@link sweepStalled}. Returns the updated job, or `null` when it did not
     * apply.
     */
    async failJob(
      id: string,
      owner: string,
      stage: IngestionStage,
      reason: string,
      now: string,
    ): Promise<IngestionJob | null> {
      const current = await sql.first<JobRow>(`SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ?`, id);
      if (!current || current.status !== 'running' || current.leaseOwner !== owner) return null;
      await sql.batch([
        stmt(
          `UPDATE ingestion_job
             SET status = 'failed', failedStage = ?, reason = ?, leaseOwner = NULL, leaseExpiresAt = NULL, updatedAt = ?
           WHERE id = ?`,
          stage,
          reason,
          now,
          id,
        ),
        stmt(
          "UPDATE library_entry SET contentState = 'failed', updatedAt = ? WHERE id = ?",
          now,
          current.entryId,
        ),
      ]);
      return this.getJobById(id);
    },

    /**
     * Retry a `failed` job (Requirement 4.6): set it back to `queued`, the
     * entry's Content_State to `processing`, and `stage` to the stage it resumes
     * from — the first stage not in `stageDone`, which for a fresh failure is the
     * failed stage. Completed stages are not re-run and their results are kept.
     * A retry of a job that is not `failed` is refused and leaves the job
     * unchanged (Requirement 4.11): this returns `null` so the route can answer
     * "already in progress or finished". Returns the requeued job on success.
     */
    async retryJob(userId: string, id: string, now: string): Promise<IngestionJob | null> {
      const current = await sql.first<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ? AND userId = ?`,
        id,
        userId,
      );
      if (!current || current.status !== 'failed') return null;
      const resumeStage = nextStage(parseStageDone(current.stageDone)) ?? current.failedStage ?? current.stage;
      await sql.batch([
        stmt(
          `UPDATE ingestion_job
             SET status = 'queued', stage = ?, failedStage = NULL, reason = NULL,
                 leaseOwner = NULL, leaseExpiresAt = NULL, stageStartedAt = NULL, updatedAt = ?
           WHERE id = ? AND userId = ?`,
          resumeStage,
          now,
          id,
          userId,
        ),
        stmt(
          "UPDATE library_entry SET contentState = 'processing', updatedAt = ? WHERE id = ? AND userId = ?",
          now,
          current.entryId,
          userId,
        ),
      ]);
      return this.getJob(userId, id);
    },

    /**
     * Sweep stalled Ingestion_Jobs (Requirement 4.10): fail every `running` job
     * whose current stage started more than 15 minutes before `now`, or whose
     * lease has expired at or before `now` (the runtime stopped mid-job), with
     * reason "interrupted". Completed stages and their results are kept so a
     * retry resumes. Each swept job also sets its entry's Content_State to
     * `failed`. Cross-user by design (the sweeper is part of the runner).
     * Returns the ids of the jobs it failed.
     */
    async sweepStalled(now: string): Promise<string[]> {
      const cutoff = new Date(new Date(now).getTime() - STALL_MS).toISOString();
      const stalled = await sql.all<{ id: string; entryId: string; stage: IngestionStage }>(
        `SELECT id, entryId, stage FROM ingestion_job
          WHERE status = 'running'
            AND ((stageStartedAt IS NOT NULL AND stageStartedAt < ?)
                 OR (leaseExpiresAt IS NOT NULL AND leaseExpiresAt <= ?))`,
        cutoff,
        now,
      );
      if (stalled.length === 0) return [];
      const statements: SqlStatement[] = [];
      for (const job of stalled) {
        statements.push(
          stmt(
            `UPDATE ingestion_job
               SET status = 'failed', failedStage = ?, reason = 'interrupted', leaseOwner = NULL, leaseExpiresAt = NULL, updatedAt = ?
             WHERE id = ? AND status = 'running'`,
            job.stage,
            now,
            job.id,
          ),
          stmt(
            "UPDATE library_entry SET contentState = 'failed', updatedAt = ? WHERE id = ?",
            now,
            job.entryId,
          ),
        );
      }
      await sql.batch(statements);
      return stalled.map((j) => j.id);
    },

    /** One Ingestion_Job by id across users, for the runner's own reads. */
    async getJobById(id: string): Promise<IngestionJob | null> {
      const row = await sql.first<JobRow>(`SELECT ${JOB_COLUMNS} FROM ingestion_job WHERE id = ?`, id);
      return row ? toJob(row) : null;
    },

    /**
     * The owning `userId` of a job by id, across users, or `null` when the job
     * is gone. The runner tick needs this because {@link claimJob} returns the
     * job row without its owner (the runner is cross-user), yet every stage runs
     * scoped to the owning Researcher.
     */
    async jobOwner(id: string): Promise<string | null> {
      const row = await sql.first<{ userId: string }>(
        'SELECT userId FROM ingestion_job WHERE id = ?',
        id,
      );
      return row?.userId ?? null;
    },
  };
}

/**
 * Record an acceptance time on an Evidence_Item's Extracted_Provenance when it
 * is accepted or verified (Requirement 12.2). Only an `extracted` Provenance
 * with an AI extractor carries an `acceptedAt`; a researcher-extractor or any
 * other Provenance is returned unchanged.
 */
function recordAcceptance(provenance: Provenance, acceptedAt: string): Provenance {
  if (provenance.origin === 'extracted' && provenance.extractor.by === 'ai') {
    return {
      ...provenance,
      extractor: { by: 'ai', ai: { ...provenance.extractor.ai, acceptedAt } },
    };
  }
  return provenance;
}

/** The acceptance time recorded on an item's Provenance, or `null` when none. */
function acceptedAtOf(provenance: Provenance): string | null {
  if (provenance.origin === 'extracted' && provenance.extractor.by === 'ai') {
    return provenance.extractor.ai.acceptedAt;
  }
  return null;
}

/**
 * Restore the acceptance time an {@link acceptAll} overwrote when the action is
 * undone (Requirement 12.8): put the item's prior `acceptedAt` back on an AI
 * extractor's Provenance, so the undo removes the time *that action* recorded
 * and leaves the Provenance byte-for-byte as it was before. `prior` is `null`
 * when the item carried no acceptance time, in which case there is nothing to
 * restore and the Provenance is returned unchanged.
 */
function restoreAcceptance(provenance: Provenance, prior: string | null): Provenance {
  if (prior !== null && provenance.origin === 'extracted' && provenance.extractor.by === 'ai') {
    return {
      ...provenance,
      extractor: { by: 'ai', ai: { ...provenance.extractor.ai, acceptedAt: prior } },
    };
  }
  return provenance;
}

export type LibraryStore = ReturnType<typeof createLibraryStore>;

/** Re-exported Evidence_Record types so callers of the store need one import. */
export type { Dimension, DimensionId, DimensionState, EvidenceItem, EvidenceRecord } from './evidence-record';
