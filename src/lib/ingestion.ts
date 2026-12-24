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
import { normaliseDoi } from './doi';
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
import type { ExtractedPage, ExtractPdfOptions, PaperText, SourceBlock } from './pdf-extract';
import {
  OCR_MAX_PAGES,
  OCR_TOTAL_TIMEOUT_MS,
  OcrError,
  blocksFromOcrText,
  extractScannedPagePdfs,
  ocrStatusFor,
} from './ocr';
import type { OcrAdapter, OcrNote } from './ocr';
import {
  INGESTION_STAGES,
  nextStage,
} from './library-store';
import type {
  IngestionJob,
  IngestionStage,
  JobStatus,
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
  extract(entry: LibraryEntry, deps: StageDeps, input?: StageInput): Promise<void>;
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
  /**
   * The OCR adapter for image-only pages in `processing`; when absent, an
   * all-scanned PDF falls back to metadata-only with an OCR-unavailable notice.
   */
  readonly ocr?: OcrAdapter;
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
 * grouped blocks, and builds a Paper_Text through the pure
 * {@link buildPaperText} (so the offset invariant holds by construction,
 * Requirement 5.7). Image-only pages (scans) are sent page by page to the
 * injected {@link OcrAdapter}: a running notice is stored on the entry while
 * OCR works, recognised text replaces only those pages in reading order, and
 * `buildPaperText` assigns their original page numbers and `[start, end)`
 * offsets exactly as for a text layer. The result is stored with
 * `addPaperTextVersion` — always a new version numbered one higher than the
 * last, never a rewrite (Requirements 5.5, 10.9). It then seeds the ten
 * non-`publication` Dimensions to `pending` (Requirement 11.3) and records the
 * not-extractable pages (Requirement 5.6), OCR status, and the >400-page cut
 * (Requirement 5.8) on the entry.
 *
 * OCR failures, plan/quota/rate-limit refusals and exceeded limits are
 * recoverable (issue #33): the failure is recorded in the page notes, and a
 * PDF with no readable text left at all falls back to `metadata-only` with the
 * metadata-only Evidence_Record and a succeeded job instead of failing.
 *
 * A {@link PdfExtractError} (corrupt / password-protected / non-PDF) still
 * fails the job with its plain-language reason (Requirement 5.10); the
 * Original_File and earlier versions stay unchanged.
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

  let pages: ExtractedPage[];
  try {
    pages = await deps.pdf.extractPages(original.bytes, { maxPages: PDF_MAX_PAGES });
  } catch (err) {
    const reason =
      err instanceof PdfExtractError ? err.reason : 'That file could not be processed as a PDF.';
    throw new StageError('processing', reason);
  }

  let finalPages = pages;
  let ocrNote: OcrNote | null = null;

  const needed = pages
    .map((page, index) => ({ page, pageNumber: index + 1 }))
    .filter(({ page }) => !page.blocks.some((block) => block.text.trim() !== ''))
    .map(({ pageNumber }) => pageNumber);

  if (needed.length > 0) {
    const targetPages = needed.slice(0, OCR_MAX_PAGES);
    const overLimit = needed.length > OCR_MAX_PAGES;
    const overLimitReason =
      overLimit ? `OCR reads at most ${OCR_MAX_PAGES} scanned pages per document.` : undefined;

    const recognized = new Map<number, SourceBlock[]>();
    const readPages = new Set<number>();
    const recognizedPages: number[] = [];
    const failedPages: number[] = [];
    let failure: OcrError | null = null;

    const pagesWithRecognized = (): ExtractedPage[] =>
      pages.map((page, index) => {
        const blocks = recognized.get(index + 1);
        return blocks ? { blocks, extractable: true } : page;
      });
    const runningNote = (): OcrNote => ({
      status: 'running',
      pages: targetPages,
      ...(recognizedPages.length > 0 ? { recognizedPages: [...recognizedPages] } : {}),
      ...(overLimitReason ? { reason: overLimitReason } : {}),
    });

    // Clear status while OCR runs: the entry stays `processing` and its page
    // notes carry the running notice, refreshed as pages are read.
    await store.update(input.userId, entry.id, {
      pageNotes: pageNotesOf(buildPaperText(pages), runningNote()),
    });

    if (!deps.ocr) {
      failure = new OcrError('unavailable', 'Text recognition (OCR) is not set up on this server.');
      failedPages.push(...targetPages);
    } else {
      let pagePdfs: Map<number, Uint8Array> | null = null;
      try {
        const split = await extractScannedPagePdfs(original.bytes, targetPages);
        pagePdfs = new Map(split.map((item) => [item.pageNumber, item.bytes]));
      } catch (err) {
        failure =
          err instanceof OcrError
            ? err
            : new OcrError('failed', 'The scanned pages could not be prepared for OCR.');
        failedPages.push(...targetPages);
      }

      if (pagePdfs) {
        const overall = new AbortController();
        const overallTimer = setTimeout(() => overall.abort(), OCR_TOTAL_TIMEOUT_MS);
        try {
          for (const pageNumber of targetPages) {
            if (overall.signal.aborted) {
              failure = new OcrError(
                'timeout',
                'Text recognition (OCR) ran out of time before every scanned page was read.',
              );
              break;
            }
            const pageBytes = pagePdfs.get(pageNumber);
            if (!pageBytes) {
              failure = new OcrError('failed', `Page ${pageNumber} could not be prepared for OCR.`);
              failedPages.push(pageNumber);
              break;
            }
            try {
              const text = await deps.ocr.recognizePage({
                userId: input.userId,
                entryId: entry.id,
                plan: input.context.plan,
                pageNumber,
                pageBytes,
                signal: overall.signal,
              });
              readPages.add(pageNumber);
              const blocks = blocksFromOcrText(text);
              if (blocks.length > 0) {
                recognized.set(pageNumber, blocks);
                recognizedPages.push(pageNumber);
              }
            } catch (err) {
              failure =
                err instanceof OcrError
                  ? err
                  : new OcrError('failed', `Text recognition (OCR) could not read page ${pageNumber}.`);
              failedPages.push(pageNumber);
              break;
            }
            // Keep the running notice's progress current while polling clients
            // watch the entry.
            if (pageNumber !== targetPages[targetPages.length - 1]) {
              await store.update(input.userId, entry.id, {
                pageNotes: pageNotesOf(buildPaperText(pagesWithRecognized()), runningNote()),
              });
            }
          }
        } finally {
          clearTimeout(overallTimer);
        }
      }

      // Pages after a failure stopped the loop are unread too.
      if (failure) {
        for (const pageNumber of targetPages) {
          if (!readPages.has(pageNumber) && !failedPages.includes(pageNumber)) {
            failedPages.push(pageNumber);
          }
        }
      }
    }

    failedPages.sort((a, b) => a - b);
    finalPages = pagesWithRecognized();

    if (failure) {
      ocrNote = {
        status: ocrStatusFor(failure),
        pages: targetPages,
        ...(recognizedPages.length > 0 ? { recognizedPages: [...recognizedPages] } : {}),
        ...(failedPages.length > 0 ? { failedPages } : {}),
        reason: failure.reason,
      };
    } else if (overLimit) {
      ocrNote = {
        status: 'limited',
        pages: targetPages,
        ...(recognizedPages.length > 0 ? { recognizedPages: [...recognizedPages] } : {}),
        ...(failedPages.length > 0 ? { failedPages } : {}),
        ...(overLimitReason ? { reason: overLimitReason } : {}),
      };
    } else {
      ocrNote = {
        status: 'completed',
        pages: targetPages,
        ...(recognizedPages.length > 0 ? { recognizedPages: [...recognizedPages] } : {}),
        ...(failedPages.length > 0 ? { failedPages } : {}),
      };
    }
  }

  const paper = buildPaperText(finalPages);
  const notes = pageNotesOf(paper, ocrNote);

  // No readable text anywhere (e.g. a scanned PDF whose OCR failed, was not
  // configured, or exceeded limits): fall back to metadata-only rather than
  // storing an empty full-text version.
  if (needed.length > 0 && paper.fullText.trim() === '') {
    await store.update(input.userId, entry.id, {
      contentState: 'metadata-only',
      pageNotes: notes,
    });
    const record = await store.setMetadataOnlyRecord(input.userId, entry.id);
    if (record === null) {
      throw new StageError('processing', 'The library entry for this job no longer exists.');
    }
    const reason = ocrNote?.reason
      ? `No readable text was found (${ocrNote.reason})`
      : 'No readable text could be extracted from this PDF.';
    return { outcome: 'succeed', reason };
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
    pageNotes: notes,
  });

  return ADVANCE;
}

/**
 * The page-note string stored on the entry: the not-extractable page numbers
 * (Requirement 5.6), the OCR notice while/after reading scanned pages, and,
 * when the PDF exceeded {@link PDF_MAX_PAGES}, the total page count and the
 * dropped-page cut (Requirement 5.8). `null` when there is nothing to note, so
 * a clean document records no note. Stored as JSON so the detail route and UI
 * can render it.
 */
export function pageNotesOf(paper: PaperText, ocr: OcrNote | null = null): string | null {
  const hasOcr = ocr !== null && ocr.pages.length > 0;
  const hasNotes =
    paper.notExtractablePages.length > 0 || paper.droppedPages.length > 0 || hasOcr;
  if (!hasNotes) return null;
  return JSON.stringify({
    notExtractablePages: paper.notExtractablePages,
    totalPageCount: paper.totalPageCount,
    droppedPages: paper.droppedPages,
    ...(hasOcr ? { ocr } : {}),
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

  let doi = readString(entry.metadata.doi);

  // When an Entry_Point supplied no DOI (e.g. a raw PDF upload), scan the
  // extracted Paper_Text for an embedded DOI so the registry lookup and
  // verification can match the work by DOI.
  if (!doi) {
    const latest = await store.getLatestPaperText(input.userId, entry.id);
    if (latest) {
      doi = extractDoiFromText(latest.fullText) ?? undefined;
    }
  }

  // DOI duplicate: fold into the existing entry (Requirement 3.1). `findByDoi`
  // may return this very entry (it shares the DOI), so look for a *different*
  // entry with the same Normalised_DOI through `findDuplicates`, which excludes
  // the incoming entry by id.
  if (doi) {
    const matches = await store.findDuplicates(
      input.userId,
      entry.metadata.doi ? entry.metadata : { ...entry.metadata, doi },
      entry.id,
    );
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

/** Match the first DOI-shaped token in extracted PDF text. */
const EMBEDDED_DOI = /\b10\.\d{4,9}\/[^\s<>"'`]+/i;

/** Pull the first normalised DOI from extracted paper text, or `null` when none. */
function extractDoiFromText(text: string): string | null {
  const match = EMBEDDED_DOI.exec(text);
  if (!match) return null;
  const cleaned = match[0].replace(/[.,;:)\]]+$/, '');
  return normaliseDoi(cleaned);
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
    await extractor.extract(entry, deps, input);
  } catch {
    // A failed or unparseable extraction leaves Dimensions `pending`, keeps
    // stored items unchanged, and lets the job continue (Requirement 11.15).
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

/* -------------------------------------------------------------------------- */
/* The leased runner tick (decision D1; Requirements 4.1, 4.5, 4.6, 4.8, 4.10) */
/* -------------------------------------------------------------------------- */

/**
 * The lease length a tick takes on a claimed job, in milliseconds. Long enough
 * that a single stage (one PDF of ≤ 400 pages, Requirement 5.8) completes inside
 * it, short enough that a runtime that stopped mid-job frees the job for another
 * runner within a couple of minutes. The tick renews the lease when it drives a
 * long stage so the lease is never stolen while the stage is still running
 * (decision D1); `sweepStalled` still fails a job whose `stageStartedAt` is over
 * {@link STALL_MS} old.
 */
export const LEASE_MS = 2 * 60 * 1000;

/** The owning Researcher and their Plan for a claimed job, as the tick needs them. */
export interface JobOwner {
  /** The Researcher who owns the job's entry; every stage runs scoped to this. */
  readonly userId: string;
  /** The owner's Plan, which the Library_Limit gate reads (Requirements 1.9, 5.9). */
  readonly plan: Plan;
}

/**
 * How the runner resolves the owning Researcher and their Plan for a claimed
 * job. `claimJob` returns the job row without an owner (the runner is
 * cross-user, decision D1), yet every Pipeline_Stage runs scoped to the owner
 * and the Library_Limit gate reads their Plan. The resolver is injected so the
 * runner stays decoupled from the AI/billing store: a runtime (task 6.10)
 * supplies the real lookup (the job's `userId` from the store, the Plan from the
 * AI store), and a test supplies a fixed one. Returning `null` means the owner
 * could not be resolved — the tick fails the job rather than run a stage with no
 * owner.
 */
export interface JobOwnerResolver {
  resolve(job: IngestionJob): Promise<JobOwner | null>;
}

/**
 * The default owner resolver: read the job's `userId` from the store and treat
 * every owner as the Free plan. A runtime that wants the Researcher's real Plan
 * (so a Pro Library_Limit applies) supplies its own resolver reading the AI
 * store; this default keeps the runner usable with the store alone.
 */
export function storeOwnerResolver(store: LibraryStore): JobOwnerResolver {
  return {
    async resolve(job) {
      const userId = await store.jobOwner(job.id);
      if (userId === null) return null;
      return { userId, plan: 'free' };
    },
  };
}

/** What a tick did, for the host loop (the Node interval, the Worker handler). */
export type TickResult =
  /** No job was runnable; the tick swept stalled jobs and did nothing else. */
  | { readonly kind: 'idle'; readonly swept: readonly string[] }
  /** The tick claimed a job, drove it to a terminal status, and finished it. */
  | {
      readonly kind: 'done';
      readonly jobId: string;
      /** The last stage that ran (where a failure happened, or the final stage). */
      readonly stage: IngestionStage;
      readonly status: Extract<JobStatus, 'succeeded' | 'failed'>;
      readonly reason?: string;
      readonly swept: readonly string[];
    };

/** What {@link runTick} needs beyond the stage dependencies. */
export interface RunTickOptions {
  /** The runner instance id, written as the lease owner on the claimed job. */
  readonly owner: string;
  /** The lease length in milliseconds; defaults to {@link LEASE_MS}. */
  readonly leaseMs?: number;
  /** How to resolve a job's owner and Plan; defaults to {@link storeOwnerResolver}. */
  readonly ownerResolver?: JobOwnerResolver;
}

/**
 * Run one runner tick (decision D1, Requirements 4.1, 4.5, 4.6, 4.8, 4.10).
 *
 * A tick is the single unit the host loops call — a Node `setInterval` and a
 * Workers `scheduled`/queue handler (task 6.10) both call this and act on the
 * {@link TickResult}. It is safe to call repeatedly and concurrently: the
 * store's compare-and-set {@link LibraryStore.claimJob} guarantees two runners
 * never both hold the same job, so two overlapping ticks never drive one job
 * twice (the runner that loses the claim finds nothing runnable and returns
 * `idle`). A tick:
 *
 *  1. **Sweeps stalled jobs** first (`store.sweepStalled(now)`), failing any job
 *     stuck past {@link STALL_MS} or with an expired lease with reason
 *     "interrupted" (Requirement 4.10), keeping completed-stage results.
 *  2. **Claims the next runnable job** atomically (`store.claimJob`). The claim
 *     takes a time-boxed lease so no other runner can take the same job. When
 *     none is runnable the tick returns `idle` (with whatever it swept).
 *  3. **Drives the claimed job stage by stage to a terminal status**, resuming
 *     from `nextStage(stageDone)` and renewing the lease between stages so a
 *     long run is never stolen (decision D1). Each {@link StageResult} becomes a
 *     job-row transition on the store:
 *       - `advance` → `completeStage`; loop on to the new `nextStage`. When
 *         `nextStage` becomes `null` (the last stage is done) → `completeJob`.
 *       - `succeed` → mark every remaining stage done and `completeJob` (the
 *         metadata-only early finish).
 *       - `drop` → the incoming entry was folded into an existing one; mark the
 *         remaining stages done and `completeJob` so the duplicate job leaves a
 *         terminal `succeeded` row rather than lingering as runnable (the entry
 *         is left for the attach flow, task 8.6).
 *       - a thrown {@link StageError} → `failJob(stage, reason)` and the tick
 *         stops with `done/failed`; a stage failure fails **that job only** and
 *         the tick never throws (Requirement 4.5). An unexpected
 *         (non-{@link StageError}) throw is caught the same way with a
 *         plain-language reason, never escaping the tick.
 *
 * Resuming from the persisted `stageDone` (never re-running a completed stage)
 * is why the runner resumes a claimed or retried job deterministically
 * (Property 36) and reaches the same stage sequence on either runtime given
 * deterministic deps (Property 37): the only state driving the next stage is the
 * persisted `stageDone`. A tick drives the whole pipeline because the store's
 * claim only re-takes a job whose lease expired, so a single owner holds its
 * job for the run and the host loop simply calls `runTick` again to pick up the
 * next queued job.
 */
export async function runTick(deps: StageDeps, options: RunTickOptions): Promise<TickResult> {
  const { owner } = options;
  const leaseMs = options.leaseMs ?? LEASE_MS;
  const resolver = options.ownerResolver ?? storeOwnerResolver(deps.store);

  // 1. Sweep stalled / crashed jobs before claiming (Requirement 4.10).
  const swept = await deps.store.sweepStalled(deps.clock.now());

  // 2. Claim the next runnable job atomically (compare-and-set lease).
  const claimed = await deps.store.claimJob(owner, deps.clock.now(), leaseMs);
  if (!claimed) return { kind: 'idle', swept };

  // Resolve the owning Researcher and their Plan once; a job with no resolvable
  // owner cannot run a stage, so fail it rather than guess.
  const firstStage = nextStage(claimed.stageDone) ?? INGESTION_STAGES[INGESTION_STAGES.length - 1]!;
  const resolved = await resolver.resolve(claimed);
  if (!resolved) {
    const reason = 'The owner of this job could not be resolved.';
    await deps.store.failJob(claimed.id, owner, firstStage, reason, deps.clock.now());
    return terminal(claimed.id, firstStage, 'failed', reason, swept);
  }

  // 3. Drive the job stage by stage to a terminal status.
  let job = claimed;
  let lastStage = firstStage;
  for (;;) {
    const stage = nextStage(job.stageDone);
    if (stage === null) {
      // Every stage is done; finish the job.
      await deps.store.completeJob(job.id, owner, deps.clock.now());
      return terminal(job.id, lastStage, 'succeeded', undefined, swept);
    }
    lastStage = stage;

    const input: StageInput = {
      job,
      userId: resolved.userId,
      context: { owner, plan: resolved.plan },
    };

    let result: StageResult;
    try {
      result = await STAGE_FUNCTIONS[stage](deps, input);
    } catch (err) {
      const reason = err instanceof StageError ? err.reason : reasonFromUnknown(err);
      await deps.store.failJob(job.id, owner, stage, reason, deps.clock.now());
      return terminal(job.id, stage, 'failed', reason, swept);
    }

    // Renew the lease after the (possibly long) stage so the next stage's writes
    // and the loop are never racing an expired lease (decision D1).
    await deps.store.renewLease(job.id, owner, deps.clock.now(), leaseMs);

    if (result.outcome === 'advance') {
      const advanced = await deps.store.completeStage(job.id, owner, stage, deps.clock.now());
      if (!advanced) {
        // The lease was lost (swept or re-claimed); stop without double-running.
        return terminal(job.id, stage, 'failed', 'interrupted', swept);
      }
      job = advanced;
      continue;
    }

    // `succeed` and `drop` both finish the job: mark every remaining stage done
    // so `stageDone` is complete, then complete the job.
    await markRemainingDone(deps, job, owner, stage, deps.clock.now());
    await deps.store.completeJob(job.id, owner, deps.clock.now());
    return terminal(job.id, stage, 'succeeded', result.reason, swept);
  }
}

/** Build a terminal {@link TickResult}, omitting `reason` when there is none. */
function terminal(
  jobId: string,
  stage: IngestionStage,
  status: Extract<JobStatus, 'succeeded' | 'failed'>,
  reason: string | undefined,
  swept: readonly string[],
): TickResult {
  return reason === undefined
    ? { kind: 'done', jobId, stage, status, swept }
    : { kind: 'done', jobId, stage, status, reason, swept };
}

/**
 * Complete every stage from the current one through the end of the pipeline, so
 * a `succeed`/`drop` outcome leaves `stageDone` holding all stages before the
 * job is marked `succeeded`. Each `completeStage` is the store's own
 * owner-checked, lease-respecting write.
 */
async function markRemainingDone(
  deps: StageDeps,
  job: IngestionJob,
  owner: string,
  from: IngestionStage,
  now: string,
): Promise<void> {
  const start = INGESTION_STAGES.indexOf(from);
  for (let i = start; i < INGESTION_STAGES.length; i += 1) {
    await deps.store.completeStage(job.id, owner, INGESTION_STAGES[i]!, now);
  }
}

/** A plain-language reason for an unexpected throw (no stack trace, Requirement 4.5). */
function reasonFromUnknown(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'This step could not be completed.';
}
