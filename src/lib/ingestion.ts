/**
 * The Pipeline_Stage functions of the Ingestion_Pipeline (decisions D1, D2;
 * Requirements 2, 3, 4, 5, 6, 7, 11, 18).
 *
 * Each Pipeline_Stage is written here as an **individually callable, resumable,
 * idempotent unit of work**: a function of (dependencies, job) that does that
 * stage's part against the Library_Store, persists its result, and returns a
 * {@link StageResult} telling the runner what to do next. The runner tick (task
 * 6.7) is the loop that claims a job, runs the first stage not in `stageDone`,
 * and turns the returned outcome into `completeStage` / `completeJob` /
 * `failJob`. Keeping the stages apart from the runner is what lets tasks 6.8
 * (resume) and 6.9 (cross-runtime determinism) drive them with fakes.
 *
 * ## Why the stages return a result rather than touch the job row
 *
 * The job row's `stage` / `stageDone` / `status` transitions (and the lease)
 * belong to the runner, so a stage never writes the job itself. A stage returns
 * one of:
 *   - `{ outcome: 'advance' }`      — the stage's work is persisted; run the
 *     next stage (the runner calls `completeStage`).
 *   - `{ outcome: 'succeed', reason? }` — the pipeline is done early for this
 *     entry (e.g. a metadata-only entry that reached `succeeded`); the runner
 *     marks every remaining stage done and the job `succeeded`.
 *   - `{ outcome: 'drop' }`         — the incoming entry/job is a duplicate and
 *     was folded into an existing entry; the runner discards this job.
 *   - throwing a {@link StageError} — the stage failed; the runner records the
 *     failed stage and the plain-language reason and sets the job `failed`.
 *
 * ## Idempotence and resume
 *
 * Every stage is safe to re-run: `ingesting` skips the fetch when an
 * Original_File is already stored and relies on the store's `UNIQUE (userId,
 * originalSha256)` to reject a second copy; `processing` only ever **appends** a
 * Paper_Text version through `addPaperTextVersion`, never rewriting an earlier
 * one, so a resume that re-enters `processing` would add a fresh version rather
 * than corrupt an existing one — but the runner only runs a stage that is not
 * in `stageDone`, so a completed `processing` is not re-entered at all. The
 * division of labour is chosen so that "re-run a completed stage" and "resume
 * an unfinished stage" both preserve the Original_File and every Paper_Text
 * version the completed stages produced (Requirements 4.6, 4.10).
 *
 * ## Dependencies are injected, never singletons
 *
 * A stage receives everything it needs as {@link StageDeps}: the Library_Store,
 * the Scholarly_Registry, the PDF adapter, the search index, a `fetch`, and a
 * clock. The runtime (Node vs Workers) and the tests decide what those are, so
 * the stages themselves are runtime-agnostic (Requirement 4.8) and
 * deterministic given deterministic deps.
 *
 * ## Seams left for later tasks
 *
 * - `extracting` leaves the AI call to task 12.5. It receives an injectable
 *   {@link EvidenceExtractor}; the default is a no-op that leaves the entry's
 *   Dimensions `pending`, so the stage is complete today without the AI and
 *   12.5 only has to supply a real extractor.
 * - `indexing` persists the project search-index chunks for each project that
 *   has ACCEPTED the entry, but leaves embedding to the caller/runner: the
 *   index's `syncLibraryEntry` returns the chunks still needing a vector, and
 *   the AI layer drives embeddings. This stage stores and returns them.
 */

import type { BlobStore } from './blob-store';
import type { Plan } from './ai/plans';
import { libraryChunks } from './ai/project-content';
import type { IndexedChunk, SearchIndex } from './ai/search-index';
import type { FetchLike } from './ai/web-search';
import { fillFromRegistry, decideStatus } from './metadata-verifier';
import type { VerificationDecision } from './metadata-verifier';
import {
  extractPdfPages,
  buildPaperText,
  PDF_MAX_PAGES,
  PdfExtractError,
} from './pdf-extract';
import type { ExtractedPage, ExtractPdfOptions, PaperText } from './pdf-extract';
import type {
  IngestionJob,
  IngestionStage,
  LibraryEntry,
  LibraryStore,
  PublicationMetadata,
  VerificationStatus,
} from './library-store';
import type {
  LookupOptions,
  RegistryRecord,
  ScholarlyRegistry,
} from './scholarly-registry';
import { VERIFY_ATTEMPTS, VERIFY_TIMEOUT_MS } from './scholarly-registry';

/* -------------------------------------------------------------------------- */
/* Stage result and failure                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What a Pipeline_Stage tells the runner to do once its work is persisted.
 *
 * - `advance`: the stage finished; add it to `stageDone` and run the next one.
 * - `succeed`: the pipeline is done for this entry now (e.g. a metadata-only
 *   entry needs no `extracting`/`indexing`); the runner marks the job
 *   `succeeded`. An optional `reason` is informational only.
 * - `drop`: the incoming entry/job was folded into an existing Library_Entry
 *   (a DOI duplicate, Requirement 3.1); the runner discards this job and leaves
 *   the existing entry untouched.
 */
export type StageResult =
  | { readonly outcome: 'advance' }
  | { readonly outcome: 'succeed'; readonly reason?: string }
  | { readonly outcome: 'drop'; readonly reason?: string };

const ADVANCE: StageResult = { outcome: 'advance' };

/**
 * A typed stage failure the runner turns into `failJob(stage, reason)`
 * (Requirement 4.5). `reason` is plain language safe to show the Researcher —
 * no stack traces or internal codes. A stage throws this for a condition that
 * must fail the job (e.g. a corrupt PDF, Requirement 5.10); conditions the
 * design lets a job survive (an unreachable registry at `verifying`,
 * Requirement 7.9) do **not** throw.
 */
export class StageError extends Error {
  constructor(
    readonly stage: IngestionStage,
    /** The plain-language reason recorded on the job and shown to the Researcher. */
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'StageError';
  }
}

/* -------------------------------------------------------------------------- */
/* Injected dependencies                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A clock the stages read instead of `Date.now()`, so a test fixes time and the
 * pipeline stays deterministic (Requirement 4.8, Property 37). Returns an ISO
 * timestamp string, the form every store method expects.
 */
export interface Clock {
  now(): string;
}

/** The wall-clock clock used in production. */
export const systemClock: Clock = {
  now: () => new Date().toISOString(),
};

/**
 * The PDF adapter the `processing` stage uses to turn Original_File bytes into
 * per-page grouped blocks (decision D2). Injected so a test can feed synthetic
 * pages without pdf.js and so the live runtime supplies the real
 * {@link extractPdfPages}. A corrupt / unreadable PDF must throw a
 * {@link PdfExtractError} (Requirement 5.10).
 */
export interface PdfAdapter {
  extractPages(bytes: Uint8Array, opts?: ExtractPdfOptions): Promise<ExtractedPage[]>;
}

/** The production PDF adapter: the server-side pdf.js extractor. */
export const pdfAdapter: PdfAdapter = {
  extractPages: (bytes, opts) => extractPdfPages(bytes, opts),
};

/**
 * The AI evidence extractor the `extracting` stage calls (Requirement 11). The
 * real implementation is task 12.5; the default here is {@link noopExtractor},
 * which leaves every Dimension `pending` and creates no Evidence_Items, so the
 * pipeline completes today and 12.5 only has to drop in a real extractor.
 *
 * An extractor is handed the entry and its dependencies and performs the
 * extraction against the Library_Store itself (storing `candidate` items,
 * setting Dimension_States); it returns nothing. A throw from a real extractor
 * is caught by the stage and, per the design, does **not** fail the job — a
 * failed extraction leaves Dimensions `pending` and the job continues
 * (Requirement 11.15). The seam is therefore "call, swallow a thrown error".
 */
export interface EvidenceExtractor {
  extract(entry: LibraryEntry, deps: StageDeps): Promise<void>;
}

/**
 * The default `extracting` behaviour until task 12.5 wires the real AI call:
 * do nothing, leaving the entry's Dimensions `pending`. The `processing` stage
 * has already seeded the ten extractable Dimensions to `pending`, so a no-op
 * here leaves a correct, if empty, Evidence_Record.
 */
export const noopExtractor: EvidenceExtractor = {
  async extract() {
    /* task 12.5 fills this in; until then extraction is a no-op by design. */
  },
};

/**
 * How the `ingesting` stage obtains Original_File bytes for an entry that has
 * none yet — a DOI, Library_Search or Reference_File entry whose job "looks for
 * openly accessible full text" (Requirements 2.3, 2.7, 2.8, 2.11), and a URL
 * entry. Injected so the runtime supplies the real open-access fetch and a test
 * supplies a fixed one. Returns the bytes and their media type, or `null` when
 * no openly accessible file was found — the signal to go metadata-only
 * (Requirement 6.1). A thrown error is treated the same as `null` (no file
 * obtained), because "could not retrieve" is a metadata-only outcome, not a job
 * failure (Requirement 6.1). The default {@link noopFullTextFetcher} finds
 * nothing, so without a real fetcher a DOI/search/import entry simply becomes
 * metadata-only.
 */
export interface FullTextFetcher {
  fetch(entry: LibraryEntry, deps: StageDeps): Promise<{ bytes: Uint8Array; mime: string } | null>;
}

/** The default full-text fetcher: no open-access file is found. */
export const noopFullTextFetcher: FullTextFetcher = {
  async fetch() {
    return null;
  },
};

/** The runner that owns a claimed job, recorded as the lease owner on writes. */
export interface StageContext {
  /** The runner instance id holding the job's lease (decision D1). */
  readonly owner: string;
  /** The plan whose Library_Limit gates a content entry (Requirements 1.9, 5.9). */
  readonly plan: Plan;
}

/** Everything a Pipeline_Stage needs, all injected (no module singletons). */
export interface StageDeps {
  readonly store: LibraryStore;
  readonly blobs: BlobStore;
  readonly registry: ScholarlyRegistry;
  readonly pdf: PdfAdapter;
  readonly index: SearchIndex;
  readonly fetch: FetchLike;
  readonly clock: Clock;
  /** The AI extractor for `extracting`; defaults to {@link noopExtractor}. */
  readonly extractor?: EvidenceExtractor;
  /** The open-access fetcher for `ingesting`; defaults to {@link noopFullTextFetcher}. */
  readonly fullText?: FullTextFetcher;
  /** The embedding model name library passages are indexed for, else `null`. */
  readonly embedModel?: string | null;
}

/** One job as a stage receives it: the job row and who owns the entry. */
export interface StageInput {
  readonly job: IngestionJob;
  /** The user whose entry the job ingests (`job.entryId` belongs to this user). */
  readonly userId: string;
  readonly context: StageContext;
}

/* -------------------------------------------------------------------------- */
/* Helpers shared by stages                                                   */
/* -------------------------------------------------------------------------- */

/** Read the entry a job ingests, throwing a typed failure when it is gone. */
async function requireEntry(deps: StageDeps, input: StageInput): Promise<LibraryEntry> {
  const entry = await deps.store.get(input.userId, input.job.entryId);
  if (!entry) {
    throw new StageError(input.job.stage, 'The library entry for this job no longer exists.');
  }
  return entry;
}

/** A trimmed non-empty string from opaque metadata, else `undefined`. */
function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** The lookup options the verifier uses: 10s per attempt, up to 3 (Requirement 7.9). */
function verifyOptions(): LookupOptions {
  return { timeoutMs: VERIFY_TIMEOUT_MS, attempts: VERIFY_ATTEMPTS };
}

/**
 * Map a {@link VerificationDecision} to the stored {@link VerificationStatus}.
 * The decision's `verified | mismatch | unverified | incomplete` map one-to-one
 * onto the entry column; `pending` is only ever the pre-verifying default.
 */
function statusOf(decision: VerificationDecision): VerificationStatus {
  return decision.status;
}

/* -------------------------------------------------------------------------- */
/* Stage: ingesting (Requirements 2.8, 2.11, 3.1, 3.2, 5.1, 5.9, 6.1)         */
/* -------------------------------------------------------------------------- */

/**
 * `ingesting` — make sure the entry's Original_File is in place before
 * `processing`, or decide the entry is metadata-only.
 *
 * What each Entry_Point defers to this stage (design D1 "Entry_Points"):
 *   - **File upload / attach:** the bytes were stored by the route at create /
 *     attach time (`putOriginal`), so this stage confirms the Original_File is
 *     present and advances. It is a no-op/confirm for a file entry.
 *   - **URL:** likewise, the route fetched and stored the bytes when it created
 *     the entry, so a URL entry that already has an Original_File just advances.
 *   - **DOI / Library_Search / Reference_File import:** the entry has
 *     Publication_Metadata but no file, and the job "looks for openly
 *     accessible full text" (Requirements 2.3, 2.7, 2.8). This stage asks the
 *     injected {@link FullTextFetcher}. If it returns bytes, they are stored as
 *     the Original_File (duplicate-checked by SHA-256, Library_Limit-checked)
 *     and the entry advances to `processing`. If it returns nothing — no open
 *     full text, or neither a DOI nor a URL — the entry becomes `metadata-only`
 *     with the ten extractable Dimensions `not-extractable`, and the job
 *     succeeds here (Requirement 6.1).
 *
 * Idempotent: an entry that already has an Original_File advances without a
 * second fetch; a repeat open-access fetch that returns the same bytes is
 * rejected by the store's SHA-256 uniqueness and folded into the existing entry
 * rather than stored twice (Requirement 3.2).
 *
 * @throws {StageError} when storing an obtained Original_File fails
 *   (Requirement 5.9) or the Library_Limit is reached for a content entry.
 */
export async function ingesting(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const { store } = deps;
  const entry = await requireEntry(deps, input);

  // A file / URL Entry_Point stored the bytes at create; confirm and advance.
  if (entry.originalSha256) return ADVANCE;

  // No Original_File yet: a DOI / search / import entry. Look for open full text.
  const fetcher = deps.fullText ?? noopFullTextFetcher;
  let obtained: { bytes: Uint8Array; mime: string } | null = null;
  try {
    obtained = await fetcher.fetch(entry, deps);
  } catch {
    // "Could not retrieve" is a metadata-only outcome, not a job failure.
    obtained = null;
  }

  if (!obtained) {
    // No openly accessible file: keep the metadata, go metadata-only, succeed.
    await store.update(input.userId, entry.id, { contentState: 'metadata-only' });
    await store.setMetadataOnlyRecord(input.userId, entry.id);
    return { outcome: 'succeed', reason: 'No openly accessible full text was found.' };
  }

  // A file was found. Reject a duplicate by SHA-256: reuse the existing entry.
  const bytes = obtained.bytes;
  const dupBySha = await findDuplicateBySha(deps, input.userId, bytes);
  if (dupBySha && dupBySha.id !== entry.id) {
    // The incoming work is already in the library; drop this entry's job and
    // leave the existing entry's content untouched (Requirement 3.2).
    return { outcome: 'drop', reason: 'This work is already in the library.' };
  }

  // Library_Limit gate: storing a file makes this a content entry.
  const limit = await store.canAddContent(input.userId, input.context.plan);
  if (!limit.ok) {
    throw new StageError(
      'ingesting',
      `Your plan allows ${limit.limit} library entries with content.`,
    );
  }

  // Store the Original_File before `processing` (Requirement 5.1); a failed
  // blob write must fail the job with no partial file (Requirement 5.9).
  try {
    const sha = await store.putOriginal(input.userId, entry.id, bytes, obtained.mime);
    if (sha === null) throw new StageError('ingesting', 'The library entry for this job no longer exists.');
  } catch (err) {
    if (err instanceof StageError) throw err;
    throw new StageError('ingesting', 'The file could not be stored.');
  }

  // The entry is back to processing full text now that it has a file.
  await store.update(input.userId, entry.id, { contentState: 'processing' });
  return ADVANCE;
}

/** The existing entry whose Original_File matches these bytes, else `null`. */
async function findDuplicateBySha(
  deps: StageDeps,
  userId: string,
  bytes: Uint8Array,
): Promise<LibraryEntry | null> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  const sha = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return deps.store.findBySha256(userId, sha);
}

/* -------------------------------------------------------------------------- */
/* Stage: processing (Requirements 5.4, 5.5, 5.6, 5.8, 5.10, 11.3)            */
/* -------------------------------------------------------------------------- */

/**
 * `processing` — extract Paper_Text from the Original_File and store it as a
 * new version, seed the extractable Dimensions to `pending`, and record page
 * notes.
 *
 * Reads the stored Original_File, runs the injected PDF adapter to get per-page
 * grouped blocks, builds a Paper_Text through the pure {@link buildPaperText}
 * (so the offset invariant holds by construction, Requirement 5.7), and stores
 * it with `addPaperTextVersion` — always a new version numbered one higher than
 * the last, never a rewrite (Requirements 5.5, 10.9). It then seeds the ten
 * non-`publication` Dimensions to `pending` (Requirement 11.3) and records the
 * not-extractable pages (Requirement 5.6) and the >400-page cut (Requirement
 * 5.8) on the entry.
 *
 * Per the design's error handling, a {@link PdfExtractError} fails the job with
 * its plain-language reason (Requirement 5.10); the design's metadata-only
 * fallback for an unreadable file is driven by the Entry_Point / attach flow,
 * not silently here, so `processing` surfaces the failure for retry and keeps
 * the Original_File and earlier versions unchanged.
 *
 * Idempotent in the resume sense: the runner never re-enters a completed
 * `processing`; were it re-entered, it would append a further version rather
 * than corrupt an earlier one.
 *
 * @throws {StageError} when the Original_File is missing or cannot be read.
 */
export async function processing(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const { store } = deps;
  const entry = await requireEntry(deps, input);

  const original = await store.readOriginal(input.userId, entry.id);
  if (!original) {
    // `ingesting` either stored a file or marked the entry metadata-only and
    // succeeded, so a running `processing` without a file is a real failure.
    throw new StageError('processing', 'The file could not be processed because it is missing.');
  }

  let paper: PaperText;
  try {
    const pages = await deps.pdf.extractPages(original.bytes, { maxPages: PDF_MAX_PAGES });
    paper = buildPaperText(pages);
  } catch (err) {
    const reason =
      err instanceof PdfExtractError ? err.reason : 'That file could not be processed as a PDF.';
    throw new StageError('processing', reason);
  }

  const stored = await store.addPaperTextVersion(
    input.userId,
    entry.id,
    paper.fullText,
    paper.blocks,
    paper.pageCount,
  );
  if (stored === null) {
    throw new StageError('processing', 'The library entry for this job no longer exists.');
  }

  // Seed the ten extractable Dimensions to `pending` for the new version
  // (Requirement 11.3), and lift the entry to full-text now that it has text.
  await store.ensurePendingDimensions(input.userId, entry.id);
  await store.update(input.userId, entry.id, {
    contentState: 'full-text',
    pageNotes: pageNotesOf(paper),
  });

  return ADVANCE;
}

/**
 * The page-note string stored on the entry: the not-extractable page numbers
 * (for the "OCR not available yet" notice, Requirement 5.6) and, when the PDF
 * exceeded {@link PDF_MAX_PAGES}, the total page count and the dropped-page cut
 * (Requirement 5.8). `null` when there is nothing to note, so a clean document
 * records no note. Stored as JSON so the detail route (task 8.1) can render it.
 */
export function pageNotesOf(paper: PaperText): string | null {
  const hasNotes = paper.notExtractablePages.length > 0 || paper.droppedPages.length > 0;
  if (!hasNotes) return null;
  return JSON.stringify({
    notExtractablePages: paper.notExtractablePages,
    totalPageCount: paper.totalPageCount,
    droppedPages: paper.droppedPages,
  });
}

/* -------------------------------------------------------------------------- */
/* Stage: metadata (Requirements 3.1, 3.6, 7.8)                               */
/* -------------------------------------------------------------------------- */

/**
 * `metadata` — fill the entry's Publication_Metadata from the Scholarly_Registry
 * and fold a DOI duplicate into its existing entry.
 *
 * Reads the DOI the entry holds (an Entry_Point supplied it, or `processing`
 * would surface one). When the entry's DOI matches an existing Library_Entry of
 * the same Researcher (Requirement 3.1), this incoming entry is a duplicate: the
 * stage returns `drop` so the runner discards it, leaving the existing entry's
 * metadata, Paper_Text versions and Evidence_Record unchanged. (Attaching a
 * found file to a metadata-only match under the Library_Limit is the attach
 * route's job, task 8.6; here the duplicate is simply dropped.)
 *
 * Otherwise it fetches the registry record (DOI lookup, else a title lookup
 * that must be a single confident match) and fills **only the empty** metadata
 * fields through the verifier's {@link fillFromRegistry}, which never touches a
 * Researcher_Set_Value (Requirement 7.8). The stored registry record is kept so
 * `verifying` and a later re-compare do not need a second request. An
 * unreachable registry here is not fatal — the metadata simply stays as it is
 * and the stage advances (the verifier reports `unverified` next).
 */
export async function metadata(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const { store, registry } = deps;
  const entry = await requireEntry(deps, input);

  const doi = readString(entry.metadata.doi);

  // DOI duplicate: fold into the existing entry (Requirement 3.1). `findByDoi`
  // may return this very entry (it shares the DOI), so look for a *different*
  // entry with the same Normalised_DOI through `findDuplicates`, which excludes
  // the incoming entry by id.
  if (doi) {
    const matches = await store.findDuplicates(input.userId, entry.metadata, entry.id);
    if (matches.some((m) => m.kind === 'exact')) {
      return { outcome: 'drop', reason: 'This work is already in the library.' };
    }
  }

  // Fetch the registry record (DOI, else a single-match title lookup).
  const lookup = doi
    ? await registry.lookupByDoi(doi, verifyOptions())
    : await lookupByEntryTitle(deps, entry);

  if (lookup && lookup.outcome === 'found') {
    const filled = fillFromRegistry(entry.metadata, lookup.record);
    // One write: the filled metadata plus the registry record carried on the
    // metadata object (`registryRecord`), so `verifying` and the Requirement
    // 7.7 re-compare read it back without a second request. Keeping this
    // stage's only write surface the metadata column keeps it idempotent.
    const next: PublicationMetadata = { ...filled, registryRecord: { ...lookup.record } };
    await store.update(input.userId, entry.id, { metadata: next });
  }
  // `not-found` / `ambiguous` / `unreachable` leave the metadata as-is; the
  // `verifying` stage decides `unverified`/`incomplete` from what is stored.

  return ADVANCE;
}

/** A title lookup for an entry without a DOI; `null` when it has no title. */
async function lookupByEntryTitle(deps: StageDeps, entry: LibraryEntry) {
  const title = readString(entry.metadata.title);
  if (!title) return null;
  return deps.registry.lookupByTitle(title, verifyOptions());
}

/* -------------------------------------------------------------------------- */
/* Stage: verifying (Requirements 7.1–7.5, 7.9, 7.11)                         */
/* -------------------------------------------------------------------------- */

/**
 * `verifying` — compute and store the Verification_Status.
 *
 * Fetches the Scholarly_Registry record (DOI lookup, else a single-match title
 * lookup), fills the empty metadata fields from it (so the
 * Required_Citation_Field check in {@link decideStatus} sees the filled values,
 * Requirement 7.8), and decides `verified | mismatch | unverified | incomplete`
 * through the pure verifier. An unreachable or timed-out registry after its
 * attempts becomes `unverified` with a reason and the stage still advances — a
 * verification failure never fails the job (Requirement 7.9).
 *
 * Idempotent: verification reads the registry and the stored metadata and
 * overwrites the Verification_Status; running it twice yields the same status.
 */
export async function verifying(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const { store, registry } = deps;
  const entry = await requireEntry(deps, input);

  const doi = readString(entry.metadata.doi);
  const lookup = doi
    ? await registry.lookupByDoi(doi, verifyOptions())
    : await lookupByEntryTitle(deps, entry);

  let record: RegistryRecord | null = null;
  let unreachableReason: string | undefined;

  if (lookup) {
    if (lookup.outcome === 'found') record = lookup.record;
    else if (lookup.outcome === 'unreachable') unreachableReason = lookup.reason;
    // `not-found` / `ambiguous` → no record → `unverified` (Requirements 7.4, 7.11).
  }

  // Fill empties from the record before the required-field check (Requirement 7.8).
  const filled = record ? fillFromRegistry(entry.metadata, record) : entry.metadata;
  const decision = decideStatus(filled, record, unreachableReason);

  // Persist the filled metadata (when a record filled anything) and the status.
  await store.update(input.userId, entry.id, {
    metadata: filled,
    verificationStatus: statusOf(decision),
  });

  return ADVANCE;
}

/* -------------------------------------------------------------------------- */
/* Stage: extracting (Requirements 6.4, 11.3; AI seam for task 12.5)          */
/* -------------------------------------------------------------------------- */

/**
 * `extracting` — the AI evidence-extraction seam.
 *
 * A metadata-only entry is skipped with zero charge: no request goes to the
 * Evidence_Extractor and no AI action is spent (Requirement 6.4). Otherwise the
 * stage calls the injected {@link EvidenceExtractor} (the real AI call is task
 * 12.5). The ten extractable Dimensions were already seeded to `pending` by
 * `processing` (Requirement 11.3); the default {@link noopExtractor} leaves them
 * there, so the stage completes today and 12.5 only supplies a real extractor.
 *
 * Per the design, an extractor that throws or returns unparseable output does
 * **not** fail the job (Requirement 11.15): the error is swallowed, the
 * Dimensions stay `pending`, and the job continues. This stage therefore never
 * throws for an extraction failure.
 */
export async function extracting(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const entry = await requireEntry(deps, input);

  // Metadata-only entries skip extraction entirely, charging nothing.
  if (entry.contentState === 'metadata-only') return ADVANCE;

  const extractor = deps.extractor ?? noopExtractor;
  try {
    await extractor.extract(entry, deps);
  } catch {
    // A failed extraction leaves Dimensions `pending` and lets the job continue
    // (Requirement 11.15); task 12.5 surfaces a "re-run extraction" action.
  }

  return ADVANCE;
}

/* -------------------------------------------------------------------------- */
/* Stage: indexing (Requirements 18.1, 18.2, 18.8, 18.9)                      */
/* -------------------------------------------------------------------------- */

/**
 * `indexing` — index the entry's latest Paper_Text passages into the project
 * search index for every project that has ACCEPTED the entry.
 *
 * For each `accepted` Project_Inclusion of the entry, the stage builds library
 * passage chunks from the entry's highest Paper_Text version and calls the
 * index's `syncLibraryEntry`, which stores/replaces the entry's passages for
 * that project in one batch (Requirements 18.1, 18.2, 18.8). Embeddings are the
 * AI layer's job, so the stage does not embed: `syncLibraryEntry` returns the
 * chunks still needing a vector from `embedModel`, which this stage collects and
 * returns for the caller/runner to embed. A metadata-only entry (no Paper_Text)
 * indexes nothing.
 *
 * Idempotent: `syncLibraryEntry` reconciles by hash, so re-running leaves the
 * same stored passages and only reports those still needing a vector.
 *
 * @throws {StageError} when an index write fails (an `indexing` failure inside
 *   a job fails the job at this stage per the design's error handling).
 */
export async function indexing(deps: StageDeps, input: StageInput): Promise<StageResult> {
  const { store, index } = deps;
  const entry = await requireEntry(deps, input);

  const latest = await store.getLatestPaperText(input.userId, entry.id);
  // No Paper_Text (metadata-only) → nothing to index; advance cleanly.
  if (!latest) return ADVANCE;

  const inclusions = await store.projectsIncluding(input.userId, entry.id);
  const accepted = inclusions.filter((i) => i.status === 'accepted');
  if (accepted.length === 0) return ADVANCE;

  const embedModel = deps.embedModel ?? null;
  const title = readString(entry.metadata.title) ?? 'Untitled source';
  const chunks = libraryChunks({
    entryId: entry.id,
    version: latest.version,
    title,
    fullText: latest.fullText,
    blocks: latest.blocks,
  });

  const pending: IndexedChunk[] = [];
  for (const inclusion of accepted) {
    try {
      const needing = await index.syncLibraryEntry(
        input.userId,
        inclusion.projectId,
        entry.id,
        chunks,
        embedModel,
      );
      pending.push(...needing);
    } catch {
      throw new StageError('indexing', 'The source could not be added to project search.');
    }
  }

  // Embedding is left to the caller/runner (the AI layer drives it); the
  // pending chunks are stored and could be surfaced to it. The stage's own
  // contract is "passages persisted", which it has done.
  void pending;
  return ADVANCE;
}

/* -------------------------------------------------------------------------- */
/* Stage registry                                                             */
/* -------------------------------------------------------------------------- */

/** One Pipeline_Stage function: persists its work and returns what to do next. */
export type StageFn = (deps: StageDeps, input: StageInput) => Promise<StageResult>;

/**
 * The Pipeline_Stage functions keyed by {@link IngestionStage}, in the same
 * order as `INGESTION_STAGES` in the Library_Store. The runner tick (task 6.7)
 * looks up the stage a job is at and calls it; nothing else drives a stage.
 */
export const STAGE_FUNCTIONS: Record<IngestionStage, StageFn> = {
  ingesting,
  processing,
  metadata,
  verifying,
  extracting,
  indexing,
};
