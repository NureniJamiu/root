/**
 * `/api/library/*`: the Evidence_Library over HTTP.
 *
 * The library is per user and shared across every project (decision D4). Every
 * route here runs behind `requireUser` in `app.ts`, so `res.locals.userId` is
 * always set, and every call into the Library_Store passes that id. A request
 * naming an object the Researcher does not own gets the **same** 404 body as a
 * request for an object that does not exist, because the store returns `null`
 * identically for missing and foreign objects (Requirements 1.3, 1.4, 5.11).
 *
 * This router is built up across several tasks; the section layout below is the
 * single place new routes slot into so later tasks do not reshape the factory:
 *
 *   - Read routes (this task, 8.1): list entries, one entry.
 *   - Entry_Points (8.3): `POST /entries` for file/DOI/URL/search.
 *   - Attach / verify / metadata / quality / jobs (8.6).
 *   - Reference import/export (8.7).
 *   - Library_Search over the registry (8.9).
 *   - Inclusion / duplicate routes (8.10).
 *   - Evidence item routes (8.11).
 *
 * All refusals go through `sendLibraryError`, the Library equivalent of
 * `app.ts`'s `sendError` / `sendDocumentError`: a `LibraryError` maps to its
 * own status and code (and, for a Library_Limit refusal, the limit number per
 * Requirement 1.9); anything else is a logged 500.
 */

import crypto from 'node:crypto';
import express from 'express';

import { passageAnchorSchema } from '../data/anchor';
import type { PassageAnchor } from '../data/anchor';
import { extractedProvenance, researcherProvenance } from '../data/model/provenance';
import type { AiStore } from './ai/ai-store';
import type { Plan } from './ai/plans';
import { libraryChunks } from './ai/project-content';
import type { SearchIndex } from './ai/search-index';
import type { FetchLike } from './ai/web-search';
import { normaliseDoi } from './doi';
import {
  CONFIDENCES,
  DIMENSION_IDS,
  DIMENSION_REASON_MAX,
  DIMENSION_STATES,
  ITEM_KINDS,
  isMetadataOnlyDimension,
} from './evidence-record';
import type { Confidence, DimensionId, DimensionState, EvidenceItem, ItemKind } from './evidence-record';
import { LibraryError, sha256Hex } from './library-store';
import type {
  AcceptAllResult,
  InclusionStatus,
  IngestionJob,
  LibraryEntry,
  LibraryStore,
  Origin,
  ProjectInclusion,
  PublicationMetadata,
  SourceQuality,
  SourceRelevance,
} from './library-store';
import { decideStatus, fillFromRegistry } from './metadata-verifier';
import type { VerificationDecision } from './metadata-verifier';
import { isFetchableUrl, isPdf, pageDetails } from './reader';
import {
  parseReferenceFile,
  printReferences,
  REFERENCE_MAX_BYTES,
  REFERENCE_MAX_ENTRIES,
  ReferenceLimitError,
} from './reference-io';
import type { ReferenceFormat, SkippedEntry } from './reference-io';
import {
  LOOKUP_TIMEOUT_MS,
  SEARCH_RESULT_LIMIT,
  VERIFY_ATTEMPTS,
  VERIFY_TIMEOUT_MS,
} from './scholarly-registry';
import type { RegistryRecord, ScholarlyRegistry } from './scholarly-registry';

/** Maximum accepted PDF / URL response size: 25 MB (Requirements 2.1, 2.2, 2.4). */
export const PDF_MAX_BYTES = 26_214_400;

/** Rejection message for the PDF upload/attach gate (Requirement 2.2). */
export const PDF_GATE_ERROR = 'Only PDF files up to 25 MB (26,214,400 bytes) are accepted.';

/** Rejection message naming reference import formats and limits (Requirement 8.9). */
export const REFERENCE_IMPORT_LIMIT_ERROR =
  'Only .bib (BibTeX) and .ris (RIS) files can be imported, up to 5 MB and 2,000 entries.';

/** Rejection message when a reference export selects 0 or >2,000 entries (Requirement 8.11). */
export const REFERENCE_EXPORT_LIMIT_ERROR = 'An export takes 1 to 2,000 library entries.';

/** Maximum accepted length for a URL Entry_Point (Requirements 2.4, 2.5). */
export const URL_MAX_LENGTH = 2048;

/** Total timeout for fetching a URL Entry_Point (Requirements 2.4, 2.5). */
export const URL_FETCH_TIMEOUT_MS = 30_000;

/** Maximum accepted length for a Library_Search query (Requirement 2.6). */
export const SEARCH_QUERY_MAX_LENGTH = 300;

/** Message shown when a Library_Search matches no works (Requirement 2.6). */
export const SEARCH_EMPTY_MESSAGE = 'No works matched your search.';

/** Rejection message for an Evidence_Item outside `publication` without a Passage_Anchor (Requirement 10.4). */
export const ITEM_NO_BACKING_PASSAGE_ERROR = 'This item has no backing passage.';

/** Rejection message for a Passage_Anchor that fails resolution against Paper_Text (Requirement 10.6). */
export const ANCHOR_MISMATCH_ERROR = 'The passage does not match the paper text.';

/** One Library_Search result returned by `GET /api/library/search` (Requirement 2.6). */
export interface LibrarySearchResult {
  readonly title: string;
  readonly authors: string[];
  readonly year: number | null;
  readonly container: string | null;
  readonly openAccess: boolean;
  readonly doi?: string;
  readonly url?: string;
  readonly date?: string;
  readonly volume?: string;
  readonly issue?: string;
  readonly pages?: string;
  readonly kind?: string;
}

/** Response envelope for `GET /api/library/search` (Requirements 2.6, 2.12). */
export interface LibrarySearchResponse {
  readonly query: string;
  readonly results: LibrarySearchResult[];
  readonly empty: boolean;
  readonly message?: string;
}

const MAX_URL_REDIRECTS = 5;

/** Result payload of `POST /api/library/reference-import` (Requirements 2.8, 3.3, 8.3, 8.10). */
export interface ReferenceImportResult {
  readonly added: number;
  readonly matched: number;
  readonly skipped: SkippedEntry[];
  readonly entryCount: number;
  readonly incomplete: boolean;
  readonly firstUnprocessedPosition?: number;
  readonly error?: string;
  readonly entries: LibraryEntry[];
  readonly jobs: IngestionJob[];
}

/**
 * The PDF upload gating predicate (Requirements 2.1, 2.2; Property 35):
 * 1 byte to 26,214,400 bytes (25 MB) inclusive, starting with `%PDF-`,
 * regardless of file name extension. Pure.
 */
export function isValidPdfUpload(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 1 && bytes.byteLength <= PDF_MAX_BYTES && isPdf(bytes);
}

/** Notice returned when an Entry_Point reuses an existing Library_Entry (Requirement 3.3). */
export interface DuplicateNotice {
  readonly id: string;
  readonly title: string;
  readonly message: string;
}

/**
 * Everything the Library router needs, handed in by `app.ts` the way
 * `createAiRouter` / `createBillingRouter` take their deps. Only `store` is
 * required for the read routes this task adds; the rest are declared now so the
 * later route tasks (8.3–8.11) wire them without reshaping the factory.
 */
export interface LibraryRouterOptions {
  /** The one Library_Store `app.ts` builds, shared with the ingestion runner. */
  readonly store: LibraryStore;
  /** The plan for the request, for the Library_Limit; defaults to `defaultPlan`. */
  readonly ai?: Pick<AiStore, 'getPlan'>;
  /** The plan for a Researcher with none stored (Free in production, Pro in dev). */
  readonly defaultPlan: Plan;
  /** The project search index, for indexing a new Paper_Text version (later tasks). */
  readonly index?: SearchIndex;
  /** The Scholarly_Registry client, for DOI/URL/search Entry_Points (later tasks). */
  readonly registry?: ScholarlyRegistry;
  /**
   * Project titles for the detail route's inclusions, keyed by project id. Only
   * the ids the Researcher owns need resolve; an id with no title is reported
   * with a `null` title rather than dropped.
   */
  readonly projectTitles?: (userId: string, projectIds: readonly string[]) => Promise<Record<string, string | null>>;
  /**
   * Kick the ingestion runner after an Entry_Point enqueues a job (task 8.3).
   * On Node this is a no-op (the interval loop claims the job); on Workers it
   * maps to `ctx.waitUntil(runTick(...))`. Defaults to a no-op.
   */
  readonly scheduleTick?: () => void;
  /**
   * Injectable `fetch` for the URL Entry_Point (task 8.3). Defaults to
   * `globalThis.fetch`; tests inject a fake to exercise timeouts, redirects,
   * size caps and media types without the network.
   */
  readonly fetch?: FetchLike;
  /** Optional override for the URL Entry_Point's 30-second fetch timeout (tests). */
  readonly urlTimeoutMs?: number;
  /**
   * Optional ownership check for `projectId` supplied on an Entry_Point.
   * Wired to `projects.owns` in `app.ts` so a request cannot attach an entry
   * to another Researcher's project.
   */
  readonly ownsProject?: (userId: string, projectId: string) => Promise<boolean>;
}

/** A Library_Entry summary for the list view: the entry plus its job progress and duplicate flags. */
export interface EntrySummary extends LibraryEntry {
  /** The most recent Ingestion_Job's status, or `null` when the entry has none. */
  jobStatus: IngestionJob['status'] | null;
  /** The job's current Pipeline_Stage, or `null` when the entry has no job. */
  jobStage: IngestionJob['stage'] | null;
  /** Ids of other Library_Entries flagged as suspected duplicates of this entry (Requirement 3.4). */
  suspectedDuplicateIds: string[];
  /** Stored Paper_Text version numbers for client-side `anchor-unresolved` checks (Requirement 14.12). */
  readonly paperTextVersions?: readonly number[];
}

/** Response for an inclusion write, carrying any started job or indexing error. */
export interface InclusionResponse extends ProjectInclusion {
  /** The Ingestion_Job started when accepting a metadata-only candidate (Requirement 15.12). */
  job?: IngestionJob;
  /** Plain-language indexing failure message when adding passages to project search failed (Requirement 18.9). */
  indexError?: string;
}

/** One inclusion in the detail view, with the including project's title resolved. */
interface InclusionView extends ProjectInclusion {
  /** The project's title, or `null` when it could not be resolved. */
  projectTitle: string | null;
}

export function createLibraryRouter(opts: LibraryRouterOptions): express.Router {
  const router = express.Router();
  const { store } = opts;

  /** The plan to charge the Library_Limit against for this request. */
  async function planFor(userId: string): Promise<Plan> {
    const stored = opts.ai ? await opts.ai.getPlan(userId) : null;
    return stored ?? opts.defaultPlan;
  }

  /**
   * Map a refused request to its HTTP response; anything else is a logged 500.
   * A Library_Limit refusal carries the limit number so the client can state it
   * (Requirement 1.9); mirrors `sendDocumentError` carrying `current`.
   */
  function sendLibraryError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof LibraryError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.limit !== undefined ? { limit: error.limit } : {}),
      });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  /** The 404 body used for a missing or foreign entry (identical, Requirement 1.4). */
  function notFound(res: express.Response): express.Response {
    return res.status(404).json({ error: 'Library entry not found' });
  }

  /* ------------------------------------------------------------------------ */
  /* Read routes                                                              */
  /* ------------------------------------------------------------------------ */

  // List the Researcher's Library_Entries, newest first, each carrying its most
  // recent Ingestion_Job's status and stage and any suspected-duplicate flags
  // so the Library_View can poll progress and flag duplicates (Requirements
  // 1.3, 3.4, 3.7, 4.2, design D9).
  router.get('/entries', async (_req, res) => {
    try {
      const userId = res.locals.userId as string;
      const [entries, jobs, duplicatePairs, graph] = await Promise.all([
        store.list(userId),
        store.listJobs(userId),
        store.suspectedDuplicates(userId),
        store.graphView(userId, ''),
      ]);
      // listJobs is newest first, so the first job seen for an entry is its most recent.
      const latest = new Map<string, IngestionJob>();
      for (const job of jobs) if (!latest.has(job.entryId)) latest.set(job.entryId, job);
      // Flag both entries of each non-dismissed suspected-duplicate pair (Requirement 3.4).
      const dupMap = new Map<string, string[]>();
      for (const { entryA, entryB } of duplicatePairs) {
        const listA = dupMap.get(entryA) ?? [];
        listA.push(entryB);
        dupMap.set(entryA, listA);
        const listB = dupMap.get(entryB) ?? [];
        listB.push(entryA);
        dupMap.set(entryB, listB);
      }
      const summaries: EntrySummary[] = entries.map((entry) => {
        const job = latest.get(entry.id) ?? null;
        return {
          ...entry,
          jobStatus: job?.status ?? null,
          jobStage: job?.stage ?? null,
          suspectedDuplicateIds: dupMap.get(entry.id) ?? [],
          paperTextVersions: [...(graph.entries.get(entry.id) ?? [])].sort((a, b) => a - b),
        };
      });
      return res.json(summaries);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to list library entries');
    }
  });

  // One Library_Entry with its verification, dimensions, inclusions (with
  // project titles) and page notes. A missing or foreign entry is the identical
  // 404 (Requirements 1.4, 6, 7, design D9).
  router.get('/entries/:id', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entry = await store.get(userId, req.params.id);
      if (!entry) return notFound(res);
      const [record, inclusions, job] = await Promise.all([
        store.getRecord(userId, entry.id),
        store.projectsIncluding(userId, entry.id),
        store.getJobForEntry(userId, entry.id),
      ]);
      const inclusionViews = await withProjectTitles(userId, inclusions);
      return res.json({
        ...entry,
        verificationStatus: entry.verificationStatus,
        dimensions: record ? record.dimensions : [],
        inclusions: inclusionViews,
        job: job ?? null,
      });
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to fetch library entry');
    }
  });

  /**
   * `GET /api/library/entries/:id/original`: serve the stored Original_File
   * bytes with its recorded media type, or the identical 404 body when missing,
   * foreign, or absent (Requirements 1.3–1.4, 5.3, 5.11).
   */
  router.get('/entries/:id/original', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const original = await store.readOriginal(userId, req.params.id);
      if (!original) return notFound(res);
      res.setHeader('Content-Type', original.mime);
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(200).send(Buffer.from(original.bytes));
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to fetch original file');
    }
  });

  /**
   * `GET /api/library/entries/:id/text?version=`: serve a specific Paper_Text
   * version (or the latest when `version` is omitted), or the identical 404
   * body when missing, foreign, or not available (Requirements 1.3–1.4, 5.11,
   * 10.7–10.8).
   */
  router.get('/entries/:id/text', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const rawVersion = req.query.version;
      let paperText;
      if (rawVersion !== undefined && rawVersion !== '') {
        if (typeof rawVersion !== 'string' || !/^[1-9]\d*$/.test(rawVersion)) {
          return res.status(400).json({ error: 'Invalid Paper_Text version.', code: 'invalid' });
        }
        paperText = await store.getPaperText(userId, req.params.id, Number(rawVersion));
      } else {
        paperText = await store.getLatestPaperText(userId, req.params.id);
      }
      if (!paperText) return notFound(res);
      return res.status(200).json(paperText);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to fetch paper text');
    }
  });

  /**
   * `DELETE /api/library/entries/:id`: hard-delete an owned Library_Entry and
   * its dependent rows and blobs, returning the identical 404 body when missing
   * or foreign (Requirements 1.3–1.4, 1.7–1.8, 1.13).
   */
  router.delete('/entries/:id', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = req.params.id;
      const inclusions = opts.index ? await store.projectsIncluding(userId, entryId) : [];
      const deleted = await store.deleteEntry(userId, entryId);
      if (!deleted) return notFound(res);
      if (opts.index && inclusions.length > 0) {
        await Promise.allSettled(
          inclusions.map((inc) => opts.index!.syncLibraryEntry(userId, inc.projectId, entryId, [], null)),
        );
      }
      return res.status(200).json({ deleted: true, id: entryId });
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to delete library entry');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Entry_Points (task 8.3): POST /entries for file, DOI, URL, search-result */
  /* ------------------------------------------------------------------------ */

  const entryJson = express.json({ limit: '1mb' });
  const entryRaw = express.raw({ type: () => true, limit: PDF_MAX_BYTES });

  /** Parse a JSON body, returning a structured 400 on malformed JSON. */
  function parseJsonBody(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void {
    entryJson(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: 'Invalid JSON request body.', code: 'invalid' });
        return;
      }
      next();
    });
  }

  /**
   * Parse a raw binary PDF upload/attach body. A payload over 25 MB is caught
   * here and turned into the PDF-gate JSON error naming PDF and 25 MB
   * (Requirement 2.2) instead of Express's default HTML 413 page.
   */
  function parseRawPdfBody(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void {
    entryRaw(req, res, (err) => {
      if (err) {
        const status =
          typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : 400;
        const isTooLarge = status === 413 || (err as { type?: unknown }).type === 'entity.too.large';
        res.status(isTooLarge ? 413 : 400).json({ error: PDF_GATE_ERROR, code: 'invalid' });
        return;
      }
      next();
    });
  }

  /** Choose JSON vs raw-binary body parsing by Content-Type for `POST /entries`. */
  function parseEntryBody(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void {
    if (req.is('application/json')) {
      parseJsonBody(req, res, next);
      return;
    }
    parseRawPdfBody(req, res, next);
  }

  /**
   * Read an optional `projectId` from JSON body, query string or `x-project-id`
   * header. Returns `undefined` when absent, `null` when invalid, or the trimmed id.
   */
  function readProjectId(req: express.Request, fromBody?: unknown): string | null | undefined {
    const raw =
      fromBody !== undefined
        ? fromBody
        : req.query.projectId !== undefined
          ? req.query.projectId
          : req.header('x-project-id');
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }

  /** Verify the signed-in user owns `projectId` when `ownsProject` is wired. */
  async function ensureProjectOwned(
    res: express.Response,
    userId: string,
    projectId: string | undefined,
  ): Promise<boolean> {
    if (!projectId || !opts.ownsProject) return true;
    if (await opts.ownsProject(userId, projectId)) return true;
    res.status(404).json({ error: 'Project not found' });
    return false;
  }

  /** Build the duplicate notice response and ensure inclusion when `projectId` is set. */
  async function respondDuplicate(
    res: express.Response,
    userId: string,
    existing: LibraryEntry,
    projectId: string | undefined,
    jobOverride?: IngestionJob | null,
  ): Promise<express.Response> {
    const [job, inclusion] = await Promise.all([
      jobOverride !== undefined ? Promise.resolve(jobOverride) : store.getJobForEntry(userId, existing.id),
      projectId
        ? store.include(userId, projectId, existing.id, { status: 'accepted', origin: 'researcher' })
        : Promise.resolve(null),
    ]);
    return res.status(200).json({
      entry: existing,
      job: job ?? null,
      duplicate: duplicateNotice(existing),
      ...(inclusion ? { inclusion } : {}),
    });
  }

  /**
   * Handle `POST /api/library/entries` for the four Entry_Points:
   *   - raw binary body: PDF file upload (1 B – 25 MB, `%PDF-` signature)
   *   - JSON `{ kind: 'doi', doi, projectId? }`
   *   - JSON `{ kind: 'url', url, projectId? }`
   *   - JSON `{ kind: 'search-result', metadata, projectId? }`
   *
   * Writes the entry and its `queued` Ingestion_Job in one batch, calls
   * `scheduleTick`, and returns immediately without running any Pipeline_Stage
   * (Requirements 1.9–1.10, 2.1–2.5, 2.7, 2.9, 2.12, 3.1–3.3, 3.6, 3.8, 4.1, 16.2).
   */
  router.post('/entries', parseEntryBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;

      // 1. Raw file upload Entry_Point (non-JSON Content-Type).
      if (!req.is('application/json')) {
        const projectId = readProjectId(req);
        if (projectId === null) {
          return res.status(400).json({ error: 'Invalid projectId.', code: 'invalid' });
        }
        const bytes =
          req.body instanceof Uint8Array
            ? new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength)
            : new Uint8Array(0);
        if (!isValidPdfUpload(bytes)) {
          const status = bytes.byteLength > PDF_MAX_BYTES ? 413 : 400;
          return res.status(status).json({ error: PDF_GATE_ERROR, code: 'invalid' });
        }
        if (!(await ensureProjectOwned(res, userId, projectId))) return;

        // Duplicate by SHA-256 reuses the existing entry without storing a copy
        // or starting a new job (Requirement 3.2).
        const sha = await sha256Hex(bytes);
        const existing = await store.findBySha256(userId, sha);
        if (existing) {
          return respondDuplicate(res, userId, existing, projectId);
        }

        const rawTitle =
          typeof req.query.title === 'string'
            ? req.query.title.trim()
            : typeof req.query.filename === 'string'
              ? req.query.filename.trim()
              : (req.header('x-filename')?.trim() ?? '');
        const metadata: PublicationMetadata = rawTitle ? { title: rawTitle } : {};

        const plan = await planFor(userId);
        const created = await store.createEntryWithJob(userId, plan, {
          origin: 'researcher',
          contentState: 'processing',
          metadata,
          original: { bytes, mime: 'application/pdf' },
          ...(projectId ? { projectId, inclusionOrigin: 'researcher' } : {}),
        });
        opts.scheduleTick?.();
        return res.status(201).json(created);
      }

      // JSON Entry_Points: discriminated on `kind`.
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }
      const projectId = readProjectId(req, body.projectId);
      if (projectId === null) {
        return res.status(400).json({ error: 'Invalid projectId.', code: 'invalid' });
      }

      switch (body.kind) {
        case 'doi': {
          const rawDoi = typeof body.doi === 'string' ? body.doi : '';
          const normalised = normaliseDoi(rawDoi);
          if (!normalised) {
            return res.status(400).json({
              error: 'Invalid DOI format. Enter a DOI starting with 10. followed by a registrant code, a slash, and a suffix.',
              code: 'invalid',
            });
          }
          if (!(await ensureProjectOwned(res, userId, projectId))) return;

          // Exact duplicate by Normalised_DOI reuses the existing entry in any
          // Content_State (Requirement 3.1).
          const existing = await store.findByDoi(userId, normalised);
          if (existing) {
            return respondDuplicate(res, userId, existing, projectId);
          }

          if (!opts.registry) {
            return res.status(503).json({
              error: 'The scholarly registry is unavailable right now. Please try again later.',
              code: 'registry-unavailable',
            });
          }

          const lookup = await opts.registry.lookupByDoi(normalised, {
            timeoutMs: LOOKUP_TIMEOUT_MS,
            attempts: 1,
          });
          if (lookup.outcome === 'unreachable') {
            return res.status(503).json({
              error: 'The scholarly registry is unavailable right now. Please try again later.',
              code: 'registry-unavailable',
            });
          }
          if (lookup.outcome !== 'found') {
            return res.status(404).json({
              error: 'No scholarly registry record was found for that DOI.',
              code: 'not-found',
            });
          }

          const metadata: PublicationMetadata = {
            ...lookup.record,
            doi: lookup.record.doi ?? normalised,
          };

          // Re-check if the registry returned a canonical DOI already in the library.
          if (metadata.doi && metadata.doi !== normalised) {
            const byCanonical = await store.findByDoi(userId, String(metadata.doi));
            if (byCanonical) {
              return respondDuplicate(res, userId, byCanonical, projectId);
            }
          }

          const plan = await planFor(userId);
          const created = await store.createEntryWithJob(userId, plan, {
            origin: 'researcher',
            contentState: 'processing',
            metadata,
            ...(projectId ? { projectId, inclusionOrigin: 'researcher' } : {}),
          });
          opts.scheduleTick?.();
          return res.status(201).json(created);
        }

        case 'url': {
          const rawUrl = typeof body.url === 'string' ? body.url : '';
          if (!(await ensureProjectOwned(res, userId, projectId))) return;

          let fetched: FetchedUrl;
          try {
            fetched = await fetchUrlForLibrary(
              rawUrl,
              opts.fetch ?? fetch,
              opts.urlTimeoutMs ?? URL_FETCH_TIMEOUT_MS,
            );
          } catch (err) {
            if (err instanceof UrlFetchError) {
              return res.status(err.status).json({ error: err.message, code: err.code });
            }
            throw err;
          }

          // Duplicate by SHA-256 reuses the existing entry without storing a
          // second file or starting a new job (Requirement 3.2).
          const sha = await sha256Hex(fetched.bytes);
          const dupBySha = await store.findBySha256(userId, sha);
          if (dupBySha) {
            return respondDuplicate(res, userId, dupBySha, projectId);
          }

          // Duplicate by Normalised_DOI read from HTML metadata (Requirements 3.1, 3.6).
          const fetchedDoi = typeof fetched.metadata.doi === 'string' ? normaliseDoi(fetched.metadata.doi) : null;
          if (fetchedDoi) {
            const dupByDoi = await store.findByDoi(userId, fetchedDoi);
            if (dupByDoi) {
              // Requirement 3.6: if the existing entry is metadata-only with no
              // Original_File, attach the fetched file (subject to Library_Limit)
              // and start one Ingestion_Job for that existing entry.
              if (dupByDoi.contentState === 'metadata-only' && !dupByDoi.originalSha256) {
                const plan = await planFor(userId);
                const limit = await store.canAddContent(userId, plan);
                if (!limit.ok) {
                  throw new LibraryError(
                    409,
                    'limit',
                    `Your plan allows ${limit.limit} library entries with content. Remove one to add another.`,
                    limit.limit,
                  );
                }
                await store.putOriginal(userId, dupByDoi.id, fetched.bytes, fetched.mime);
                const updated =
                  (await store.update(userId, dupByDoi.id, { contentState: 'processing' })) ?? dupByDoi;
                const job = await store.createJob(userId, { entryId: dupByDoi.id });
                opts.scheduleTick?.();
                return respondDuplicate(res, userId, updated, projectId, job);
              }
              return respondDuplicate(res, userId, dupByDoi, projectId);
            }
          }

          const plan = await planFor(userId);
          const created = await store.createEntryWithJob(userId, plan, {
            origin: 'researcher',
            contentState: 'processing',
            metadata: fetched.metadata,
            original: { bytes: fetched.bytes, mime: fetched.mime },
            ...(projectId ? { projectId, inclusionOrigin: 'researcher' } : {}),
          });
          opts.scheduleTick?.();
          return res.status(201).json(created);
        }

        case 'search-result': {
          const metadata = sanitiseSearchMetadata(body.metadata);
          if (!metadata) {
            return res.status(400).json({
              error: 'Search result metadata with a title is required.',
              code: 'invalid',
            });
          }
          if (!(await ensureProjectOwned(res, userId, projectId))) return;

          const doi = typeof metadata.doi === 'string' ? normaliseDoi(metadata.doi) : null;
          if (doi) {
            const existing = await store.findByDoi(userId, doi);
            if (existing) {
              return respondDuplicate(res, userId, existing, projectId);
            }
          }

          const plan = await planFor(userId);
          const created = await store.createEntryWithJob(userId, plan, {
            origin: 'researcher',
            contentState: 'processing',
            metadata,
            ...(projectId ? { projectId, inclusionOrigin: 'researcher' } : {}),
          });
          opts.scheduleTick?.();
          return res.status(201).json(created);
        }

        default:
          return res.status(400).json({
            error: 'Unsupported entry point kind. Expected "doi", "url", or "search-result".',
            code: 'invalid',
          });
      }
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to create library entry');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Attach, verification, metadata, quality and job routes (task 8.6)        */
  /* ------------------------------------------------------------------------ */

  // Attach a PDF to an existing `metadata-only` Library_Entry (Requirements
  // 1.9, 2.2, 2.10, 3.2, 6.7). Keeps the same id, metadata, Source_Quality and
  // Project_Inclusions, transitions Content_State to `processing`, and starts a
  // new `queued` Ingestion_Job.
  router.post('/entries/:id/attach', parseRawPdfBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entry = await store.get(userId, String(req.params.id));
      if (!entry) return notFound(res);

      if (entry.contentState !== 'metadata-only') {
        return res.status(409).json({
          error: 'A PDF can only be attached to a metadata-only library entry.',
          code: 'invalid',
        });
      }

      const bytes =
        req.body instanceof Uint8Array
          ? new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength)
          : new Uint8Array(0);
      if (!isValidPdfUpload(bytes)) {
        const status = bytes.byteLength > PDF_MAX_BYTES ? 413 : 400;
        return res.status(status).json({ error: PDF_GATE_ERROR, code: 'invalid' });
      }

      // Duplicate by SHA-256 reuses the existing entry without storing a second
      // copy or starting a new job (Requirement 3.2).
      const sha = await sha256Hex(bytes);
      const existingBySha = await store.findBySha256(userId, sha);
      if (existingBySha && existingBySha.id !== entry.id) {
        return respondDuplicate(res, userId, existingBySha, undefined);
      }

      const plan = await planFor(userId);
      const attached = await store.attachOriginal(userId, entry.id, plan, bytes, 'application/pdf');
      if (!attached) return notFound(res);

      opts.scheduleTick?.();
      return res.status(200).json(attached);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to attach PDF to library entry');
    }
  });

  // Re-verify an entry against the Scholarly_Registry (Requirements 7.1–7.5,
  // 7.8–7.11, 16.6). Sends a new registry request (DOI, else single title
  // match), replaces the stored registry record and Verification_Status, and
  // keeps every Researcher_Set_Value and Source_Quality unchanged.
  router.post('/entries/:id/verify', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entry = await store.get(userId, req.params.id);
      if (!entry) return notFound(res);

      const doi = readTrimmedString(entry.metadata.doi);
      const title = readTrimmedString(entry.metadata.title);
      let record: RegistryRecord | null = null;
      let unreachableReason: string | undefined;

      if (!opts.registry) {
        unreachableReason = 'The scholarly registry is unavailable right now.';
      } else {
        const verifyOpts = { timeoutMs: VERIFY_TIMEOUT_MS, attempts: VERIFY_ATTEMPTS };
        const lookup = doi
          ? await opts.registry.lookupByDoi(doi, verifyOpts)
          : title
            ? await opts.registry.lookupByTitle(title, verifyOpts)
            : null;
        if (lookup) {
          if (lookup.outcome === 'found') record = lookup.record;
          else if (lookup.outcome === 'unreachable') unreachableReason = lookup.reason;
          // `not-found` / `ambiguous` -> no record -> `unverified` (or `incomplete`).
        }
      }

      const filled = record ? fillFromRegistry(entry.metadata, record) : { ...entry.metadata };
      const decision = decideStatus(filled, record, unreachableReason);
      const nextMeta = withVerificationFields(filled, decision);

      const updated = await store.update(userId, entry.id, {
        metadata: nextMeta,
        registryRecord: record ? { ...record } : null,
        verificationStatus: decision.status,
      });
      if (!updated) return notFound(res);

      return res.json({ entry: updated, verification: decision });
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to verify library entry metadata');
    }
  });

  // Edit Publication_Metadata fields or choose a value for a mismatch
  // (Requirements 7.6, 7.7, 16.6). Stores each updated field as a
  // Researcher_Set_Value and re-compares against the stored registry record
  // WITHOUT sending a new request to the Scholarly_Registry.
  router.put('/entries/:id/metadata', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entry = await store.get(userId, String(req.params.id));
      if (!entry) return notFound(res);

      const patchResult = parseMetadataPatch(req.body);
      if (!patchResult.ok) {
        return res.status(400).json({ error: patchResult.error, code: 'invalid' });
      }

      const merged = applyMetadataPatch(entry.metadata, patchResult.patch);
      const storedRecord = storedRegistryRecord(entry);
      const priorNote =
        typeof entry.metadata.verificationNote === 'string' ? entry.metadata.verificationNote : undefined;
      const decision = decideStatus(merged, storedRecord, storedRecord === null ? priorNote : undefined);
      const nextMeta = withVerificationFields(merged, decision);

      const updated = await store.update(userId, entry.id, {
        metadata: nextMeta,
        verificationStatus: decision.status,
      });
      if (!updated) return notFound(res);

      return res.json({ entry: updated, verification: decision });
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to update library entry metadata');
    }
  });

  // Set a Library_Entry's Source_Quality (Requirements 16.3, 16.6, 16.8).
  // Accepts only `high | moderate | low | not-assessed`; rejects anything else
  // leaving the prior value unchanged.
  router.put('/entries/:id/quality', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entry = await store.get(userId, String(req.params.id));
      if (!entry) return notFound(res);

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      const rawQuality = body
        ? 'quality' in body
          ? body.quality
          : body.sourceQuality
        : undefined;
      if (typeof rawQuality !== 'string' || !VALID_SOURCE_QUALITIES.has(rawQuality)) {
        return res.status(400).json({
          error:
            'Invalid source quality. Expected high, moderate, low, or not-assessed. The rating was not saved.',
          code: 'invalid',
        });
      }

      const updated = await store.setQuality(userId, entry.id, rawQuality as SourceQuality);
      if (!updated) return notFound(res);
      return res.json(updated);
    } catch (error) {
      return sendLibraryError(res, error, 'The source quality rating was not saved.');
    }
  });

  // Poll Ingestion_Jobs for the signed-in Researcher (Requirement 4.3).
  // Accepts `?ids=id1,id2,...` (dropping unknown/foreign ids silently) or
  // returns all of the Researcher's jobs when `ids` is omitted.
  router.get('/jobs', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      if (req.query.ids === undefined) {
        return res.json(await store.listJobs(userId));
      }
      const rawIds = req.query.ids;
      const parts = Array.isArray(rawIds) ? rawIds : [rawIds];
      const ids = parts
        .flatMap((part) => (typeof part === 'string' ? part.split(',') : []))
        .map((id) => id.trim())
        .filter((id) => id !== '');
      return res.json(await store.jobsByIds(userId, ids));
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to list ingestion jobs');
    }
  });

  // Retry a `failed` Ingestion_Job (Requirements 4.6, 4.11). Missing and
  // foreign jobs receive the identical 404; a job in any status other than
  // `failed` is refused with 409 stating it is already in progress or finished.
  router.post('/jobs/:id/retry', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const existing = await store.getJob(userId, req.params.id);
      if (!existing) {
        return res.status(404).json({ error: 'Ingestion job not found' });
      }
      if (existing.status !== 'failed') {
        return res.status(409).json({
          error: 'This ingestion job is already in progress or finished.',
          code: 'invalid',
        });
      }
      const retried = await store.retryJob(userId, existing.id, new Date().toISOString());
      if (!retried) {
        return res.status(409).json({
          error: 'This ingestion job is already in progress or finished.',
          code: 'invalid',
        });
      }
      opts.scheduleTick?.();
      return res.json(retried);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to retry ingestion job');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Reference import and export routes (task 8.7)                            */
  /* ------------------------------------------------------------------------ */

  const importJson = express.json({ limit: '15mb' });
  const importRaw = express.raw({ type: () => true, limit: REFERENCE_MAX_BYTES });

  /** Parse either JSON `{ filename, content, projectId? }` or raw text for reference import. */
  function parseReferenceImportBody(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ): void {
    const parser = req.is('application/json') ? importJson : importRaw;
    parser(req, res, (err) => {
      if (err) {
        const status =
          typeof (err as { status?: unknown }).status === 'number'
            ? (err as { status: number }).status
            : 400;
        const isTooLarge = status === 413 || (err as { type?: unknown }).type === 'entity.too.large';
        if (isTooLarge) {
          res.status(413).json({
            error: `The file exceeds the 5 MB size limit. ${REFERENCE_IMPORT_LIMIT_ERROR}`,
            code: 'too-large',
          });
          return;
        }
        res.status(400).json({ error: 'Invalid request body.', code: 'invalid' });
        return;
      }
      next();
    });
  }

  // Import a BibTeX (`.bib`) or RIS (`.ris`) Reference_File (Requirements 2.8,
  // 2.9, 2.13, 3.1, 3.3, 3.8, 6.3, 8.1–8.3, 8.8–8.10). Whole-file extension,
  // 5 MB and 2,000-entry checks reject the entire file before any write. Each
  // readable reference becomes an `import`-origin `metadata-only` entry (or
  // matches an existing / earlier-in-file entry by Normalised_DOI); jobs are
  // queued only for new entries that have a valid DOI.
  router.post('/reference-import', parseReferenceImportBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;

      let filename = '';
      let content: string | null = null;
      let projectId: string | null | undefined;

      if (req.is('application/json')) {
        const body =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : null;
        if (!body) {
          return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
        }
        const rawName = typeof body.filename === 'string' ? body.filename : typeof body.name === 'string' ? body.name : '';
        filename = rawName.trim();
        content =
          typeof body.content === 'string'
            ? body.content
            : typeof body.text === 'string'
              ? body.text
              : null;
        projectId = readProjectId(req, body.projectId);
      } else {
        const rawName =
          typeof req.query.filename === 'string'
            ? req.query.filename
            : typeof req.query.name === 'string'
              ? req.query.name
              : (req.header('x-filename') ?? '');
        filename = rawName.trim();
        const bytes =
          req.body instanceof Uint8Array
            ? new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength)
            : new Uint8Array(0);
        if (bytes.byteLength > REFERENCE_MAX_BYTES) {
          return res.status(413).json({
            error: `The file exceeds the 5 MB size limit. ${REFERENCE_IMPORT_LIMIT_ERROR}`,
            code: 'too-large',
          });
        }
        content = new TextDecoder('utf-8').decode(bytes);
        projectId = readProjectId(req);
      }

      if (projectId === null) {
        return res.status(400).json({ error: 'Invalid projectId.', code: 'invalid' });
      }
      if (!filename) {
        return res.status(400).json({ error: REFERENCE_IMPORT_LIMIT_ERROR, code: 'bad-extension' });
      }
      if (content === null) {
        return res.status(400).json({ error: 'Reference file content is required.', code: 'invalid' });
      }

      let parsed: ReturnType<typeof parseReferenceFile>;
      try {
        parsed = parseReferenceFile(filename, content);
      } catch (err) {
        if (err instanceof ReferenceLimitError) {
          if (err.code === 'too-large') {
            return res.status(413).json({
              error: `The file exceeds the 5 MB size limit. ${REFERENCE_IMPORT_LIMIT_ERROR}`,
              code: err.code,
            });
          }
          if (err.code === 'too-many-entries') {
            return res.status(400).json({
              error: `The file exceeds the 2,000-entry limit. ${REFERENCE_IMPORT_LIMIT_ERROR}`,
              code: err.code,
            });
          }
          return res.status(400).json({
            error: REFERENCE_IMPORT_LIMIT_ERROR,
            code: err.code,
          });
        }
        throw err;
      }

      if (parsed.records.length === 0) {
        return res.status(400).json({
          error: 'The reference file contains no readable references.',
          code: 'no-readable-references',
          added: 0,
          matched: 0,
          skipped: parsed.skipped,
          entryCount: parsed.entryCount,
          incomplete: false,
          entries: [],
          jobs: [],
        });
      }

      if (!(await ensureProjectOwned(res, userId, projectId))) return;

      const plan = await planFor(userId);
      const recordPositions = readableRecordPositions(parsed.entryCount, parsed.skipped);
      const seenByDoi = new Map<string, LibraryEntry>();
      const entries: LibraryEntry[] = [];
      const jobs: IngestionJob[] = [];
      let added = 0;
      let matched = 0;

      for (let i = 0; i < parsed.records.length; i++) {
        const record = parsed.records[i]!;
        const position = recordPositions[i]!;
        try {
          const rawDoi = typeof record.doi === 'string' ? record.doi : undefined;
          const normDoi = rawDoi ? normaliseDoi(rawDoi) : null;

          if (normDoi) {
            const existing = seenByDoi.get(normDoi) ?? (await store.findByDoi(userId, normDoi));
            if (existing) {
              seenByDoi.set(normDoi, existing);
              if (projectId) {
                await store.include(userId, projectId, existing.id, { status: 'accepted', origin: 'import' });
              }
              matched++;
              continue;
            }
          }

          if (normDoi) {
            const created = await store.createEntryWithJob(userId, plan, {
              origin: 'import',
              contentState: 'metadata-only',
              metadata: { ...record },
              ...(projectId ? { projectId, inclusionOrigin: 'import' } : {}),
            });
            await store.setMetadataOnlyRecord(userId, created.entry.id);
            seenByDoi.set(normDoi, created.entry);
            entries.push(created.entry);
            jobs.push(created.job);
            added++;
          } else {
            const entry = await store.create(userId, plan, {
              origin: 'import',
              contentState: 'metadata-only',
              metadata: { ...record },
            });
            await store.setMetadataOnlyRecord(userId, entry.id);
            if (projectId) {
              await store.include(userId, projectId, entry.id, { status: 'accepted', origin: 'import' });
            }
            entries.push(entry);
            added++;
          }
        } catch (err) {
          console.error('Reference import stopped early', err);
          if (jobs.length > 0) opts.scheduleTick?.();
          const skippedSoFar = parsed.skipped.filter((s) => s.position < position);
          const partial: ReferenceImportResult = {
            added,
            matched,
            skipped: skippedSoFar,
            entryCount: parsed.entryCount,
            incomplete: true,
            firstUnprocessedPosition: position,
            error: 'Import stopped before every entry was processed.',
            entries,
            jobs,
          };
          return res.status(200).json(partial);
        }
      }

      if (jobs.length > 0) opts.scheduleTick?.();
      const result: ReferenceImportResult = {
        added,
        matched,
        skipped: parsed.skipped,
        entryCount: parsed.entryCount,
        incomplete: false,
        entries,
        jobs,
      };
      return res.status(200).json(result);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to import reference file');
    }
  });

  // Export 1 to 2,000 selected Library_Entries as BibTeX (`.bib`) or RIS
  // (`.ris`), preserving list order and including `metadata-only` entries
  // (Requirements 1.3, 1.4, 8.4, 8.7, 8.11).
  router.post('/reference-export', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      const format = parseExportFormat(body.format);
      if (!format) {
        return res.status(400).json({
          error: 'Export format must be "bibtex", "biblatex", "ris", "endnote", or "csl-json".',
          code: 'invalid',
        });
      }

      let records: PublicationMetadata[] = [];
      const rawIds = body.entryIds;
      if (body.all === true || rawIds === undefined || (Array.isArray(rawIds) && rawIds.length === 0)) {
        // Whole-library export
        const entries = await store.list(userId);
        if (entries.length === 0) {
          return res.status(400).json({ error: 'No library entries to export.', code: 'invalid' });
        }
        if (entries.length > REFERENCE_MAX_ENTRIES) {
          return res.status(400).json({ error: REFERENCE_EXPORT_LIMIT_ERROR, code: 'invalid' });
        }
        records = entries.map((e) => e.metadata);
      } else {
        if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > REFERENCE_MAX_ENTRIES) {
          return res.status(400).json({ error: REFERENCE_EXPORT_LIMIT_ERROR, code: 'invalid' });
        }

        const entryIds: string[] = [];
        for (const id of rawIds) {
          if (typeof id !== 'string' || id.trim() === '') {
            return res.status(400).json({ error: 'Each entry id must be a non-empty string.', code: 'invalid' });
          }
          entryIds.push(id.trim());
        }

        const owned = await store.getByIds(userId, entryIds);
        const byId = new Map<string, LibraryEntry>(owned.map((e) => [e.id, e]));
        for (const id of entryIds) {
          const entry = byId.get(id);
          if (!entry) return notFound(res);
          records.push(entry.metadata);
        }
      }

      const content = printReferences(records, format);
      const extMap: Record<ReferenceFormat, string> = {
        bibtex: 'bib',
        biblatex: 'bib',
        ris: 'ris',
        endnote: 'enw',
        'csl-json': 'json',
      };
      const contentTypeMap: Record<ReferenceFormat, string> = {
        bibtex: 'application/x-bibtex; charset=utf-8',
        biblatex: 'application/x-bibtex; charset=utf-8',
        ris: 'application/x-research-info-systems; charset=utf-8',
        endnote: 'application/x-endnote-refer; charset=utf-8',
        'csl-json': 'application/vnd.citationstyles.csl+json; charset=utf-8',
      };
      const ext = extMap[format];
      const contentType = contentTypeMap[format];
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="references.${ext}"`);
      return res.status(200).send(content);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to export references');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Library_Search over the Scholarly_Registry (task 8.9)                    */
  /* ------------------------------------------------------------------------ */

  // Search the Scholarly_Registry for matching works (Requirements 2.6, 2.12).
  // Accepts a trimmed query of 1 to 300 characters, returns at most 25 results
  // with title, authors, year, container, open-access flag, and any citation
  // fields carried by the registry record. Returns 200 with `empty: true` and
  // a no-match message when nothing matches, and 503 when the registry is
  // unavailable or does not respond within 15 seconds.
  router.get('/search', async (req, res) => {
    try {
      const rawQuery = typeof req.query.q === 'string' ? req.query.q : '';
      const trimmed = rawQuery.trim();
      if (trimmed.length < 1 || trimmed.length > SEARCH_QUERY_MAX_LENGTH) {
        return res.status(400).json({
          error: `Search query must be between 1 and ${SEARCH_QUERY_MAX_LENGTH} characters.`,
          code: 'invalid',
        });
      }

      if (!opts.registry) {
        return res.status(503).json({
          error: 'The scholarly registry is unavailable right now. Please try again later.',
          code: 'registry-unavailable',
        });
      }

      const lookup = await opts.registry.search(trimmed, {
        timeoutMs: LOOKUP_TIMEOUT_MS,
        attempts: 1,
      });

      if (lookup.outcome === 'unreachable') {
        return res.status(503).json({
          error: 'The scholarly registry is unavailable right now. Please try again later.',
          code: 'registry-unavailable',
        });
      }

      const records: RegistryRecord[] =
        lookup.outcome === 'found'
          ? [lookup.record]
          : lookup.outcome === 'ambiguous'
            ? lookup.candidates.slice(0, SEARCH_RESULT_LIMIT)
            : [];

      if (records.length === 0) {
        const emptyResponse: LibrarySearchResponse = {
          query: trimmed,
          results: [],
          empty: true,
          message: SEARCH_EMPTY_MESSAGE,
        };
        return res.status(200).json(emptyResponse);
      }

      const results = records.map(toSearchResult);
      const response: LibrarySearchResponse = {
        query: trimmed,
        results,
        empty: false,
      };
      return res.status(200).json(response);
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to search the scholarly registry');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Duplicate dismissal route (task 8.10)                                    */
  /* ------------------------------------------------------------------------ */

  // Mark a pair of suspected-duplicate Library_Entries as "not duplicates"
  // (Requirement 3.7). Both entries must be owned by the signed-in Researcher;
  // missing or foreign entries receive the identical 404.
  router.post('/duplicates/dismiss', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }
      const rawA = readTrimmedString(body.entryA ?? body.a);
      const rawB = readTrimmedString(body.entryB ?? body.b);
      if (!rawA || !rawB || rawA === rawB) {
        return res.status(400).json({
          error: 'Provide two distinct library entry ids.',
          code: 'invalid',
        });
      }

      const dismissed = await store.dismissDuplicate(userId, rawA, rawB);
      if (!dismissed) return notFound(res);

      const [entryA, entryB] = rawA <= rawB ? [rawA, rawB] : [rawB, rawA];
      return res.status(200).json({ dismissed: true, entryA, entryB });
    } catch (error) {
      return sendLibraryError(res, error, 'Failed to dismiss suspected duplicate');
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Evidence_Item and Dimension_State routes (task 8.11)                     */
  /* ------------------------------------------------------------------------ */

  /** The 404 body used for a missing or foreign Evidence_Item (identical, Requirement 1.4). */
  function itemNotFound(res: express.Response): express.Response {
    return res.status(404).json({ error: 'Evidence item not found' });
  }

  // Manual Evidence_Item creation from a Source_Reader selection
  // (Requirements 10.3, 10.4, 10.5, 10.6, 11.10, 11.16, 12.13).
  // Stamps `itemKind: 'stated'`, `reviewStatus: 'accepted'`,
  // `confidence: 'supported'`, and researcher Extracted_Provenance, validates
  // the Passage_Anchor against stored Paper_Text, and sets the Dimension to `found`.
  router.post('/entries/:id/items', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = String(req.params.id);
      const entry = await store.get(userId, entryId);
      if (!entry) return notFound(res);

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      const rawDim = body.dimensionId ?? body.dimension;
      if (typeof rawDim !== 'string' || !VALID_DIMENSION_IDS.has(rawDim)) {
        return res.status(400).json({ error: 'Invalid dimension id.', code: 'invalid' });
      }
      const dimensionId = rawDim as DimensionId;

      if (typeof body.text !== 'string' || body.text.trim().length === 0) {
        return res.status(400).json({ error: 'Evidence item text cannot be empty.', code: 'invalid' });
      }
      const text = body.text;

      let variableRole: string | undefined;
      if ('variableRole' in body && body.variableRole !== undefined && body.variableRole !== null) {
        if (typeof body.variableRole !== 'string' || body.variableRole.trim().length === 0) {
          return res.status(400).json({ error: 'Field "variableRole" must be a non-empty string.', code: 'invalid' });
        }
        variableRole = body.variableRole.trim();
      }

      const anchorResult = parseItemAnchor(body.anchor, entry.id, dimensionId);
      if (!anchorResult.ok) {
        return res.status(400).json({ error: anchorResult.error, code: 'invalid' });
      }
      const anchor = anchorResult.anchor;

      const item: EvidenceItem = {
        id: crypto.randomUUID(),
        entryId: entry.id,
        dimensionId,
        text,
        itemKind: 'stated',
        confidence: 'supported',
        reviewStatus: 'accepted',
        ...(variableRole !== undefined ? { variableRole } : {}),
        anchor,
        provenance: anchor
          ? extractedProvenance(anchor, { by: 'researcher' })
          : researcherProvenance(),
      };

      const created = await store.addItem(userId, entry.id, item);
      if (!created) return notFound(res);
      return res.status(201).json(created);
    } catch (error) {
      return sendLibraryError(res, error, 'The evidence item was not saved.');
    }
  });

  // Accept every `candidate` Evidence_Item of a Dimension (or whole entry) as
  // one action, returning the undo token for `undo-accept-all` (Requirements
  // 12.8, 12.13). Registered before `/entries/:id/items/:itemId`.
  router.post('/entries/:id/items/accept-all', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = String(req.params.id);
      if (!(await store.owns(userId, entryId))) return notFound(res);

      let dimensionId: DimensionId | undefined;
      if (req.body !== undefined && req.body !== null) {
        if (typeof req.body !== 'object' || Array.isArray(req.body)) {
          return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
        }
        const body = req.body as Record<string, unknown>;
        const rawDim = body.dimensionId ?? body.dimension;
        if (rawDim !== undefined && rawDim !== null) {
          if (typeof rawDim !== 'string' || !VALID_DIMENSION_IDS.has(rawDim)) {
            return res.status(400).json({ error: 'Invalid dimension id.', code: 'invalid' });
          }
          dimensionId = rawDim as DimensionId;
        }
      }

      const token = await store.acceptAll(userId, entryId, dimensionId);
      if (!token) return notFound(res);
      return res.status(200).json(token);
    } catch (error) {
      return sendLibraryError(res, error, 'The accept-all change was not saved.');
    }
  });

  // Single-step undo of one `accept-all` action, returning each item accepted
  // by that action to `candidate` and restoring its prior acceptance time
  // (Requirements 12.8, 12.13). Registered before `/entries/:id/items/:itemId`.
  router.post('/entries/:id/items/undo-accept-all', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = String(req.params.id);
      if (!(await store.owns(userId, entryId))) return notFound(res);

      const parsed = parseAcceptAllToken(req.body, entryId);
      if (!parsed.ok) {
        return res.status(400).json({ error: parsed.error, code: 'invalid' });
      }

      const record = await store.undoAcceptAll(userId, parsed.token);
      if (!record) return notFound(res);
      return res.status(200).json(record);
    } catch (error) {
      return sendLibraryError(res, error, 'The undo accept-all change was not saved.');
    }
  });

  // Accept a `candidate` Evidence_Item, recording the acceptance time in its
  // Extracted_Provenance (Requirements 12.2, 12.13).
  router.post('/entries/:id/items/:itemId/accept', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const updated = await store.acceptItem(userId, String(req.params.id), String(req.params.itemId));
      if (!updated) return itemNotFound(res);
      return res.status(200).json(updated);
    } catch (error) {
      return sendLibraryError(res, error, 'The evidence item change was not saved.');
    }
  });

  // Reject an Evidence_Item: sets Review_Status to `rejected` while keeping the
  // item in the Evidence_Record (Requirements 12.3, 12.13).
  router.post('/entries/:id/items/:itemId/reject', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const updated = await store.rejectItem(userId, String(req.params.id), String(req.params.itemId));
      if (!updated) return itemNotFound(res);
      return res.status(200).json(updated);
    } catch (error) {
      return sendLibraryError(res, error, 'The evidence item change was not saved.');
    }
  });

  // Mark an `accepted` Evidence_Item as checked (`verified`). Refused for any
  // status other than `accepted` (Requirements 12.5, 12.13).
  router.post('/entries/:id/items/:itemId/verify', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const updated = await store.markVerified(userId, String(req.params.id), String(req.params.itemId));
      if (!updated) return itemNotFound(res);
      return res.status(200).json(updated);
    } catch (error) {
      return sendLibraryError(res, error, 'The evidence item change was not saved.');
    }
  });

  // Edit an Evidence_Item's text, itemKind, confidence, variableRole,
  // derivesFrom or anchor (Requirements 10.4, 10.6, 12.4, 12.6, 12.11, 12.13).
  // Rejects empty text, an invalid/non-matching anchor, or an interpretation
  // naming no stated item, leaving prior values unchanged; marks AI provenance
  // `edited: true`; returns a `verified` item to `accepted` on text/anchor edit.
  router.put('/entries/:id/items/:itemId', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = String(req.params.id);
      const itemId = String(req.params.itemId);

      const existing = await store.getItem(userId, entryId, itemId);
      if (!existing) return itemNotFound(res);

      const parsed = parseItemEdit(req.body, entryId, existing.dimensionId);
      if (!parsed.ok) {
        return res.status(400).json({ error: parsed.error, code: 'invalid' });
      }

      const updated = await store.editItem(userId, entryId, itemId, parsed.edit);
      if (!updated) return itemNotFound(res);
      return res.status(200).json(updated);
    } catch (error) {
      return sendLibraryError(res, error, 'The evidence item change was not saved.');
    }
  });

  // Set a Dimension's Dimension_State as Researcher-set, validated against its
  // items via `canSetDimensionState` (Requirements 12.7, 12.12, 12.13).
  router.put('/entries/:id/dimensions/:dim', parseJsonBody, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const entryId = String(req.params.id);
      if (!(await store.owns(userId, entryId))) return notFound(res);

      const rawDim = String(req.params.dim);
      if (!VALID_DIMENSION_IDS.has(rawDim)) {
        return res.status(400).json({ error: 'Invalid dimension id.', code: 'invalid' });
      }
      const dimensionId = rawDim as DimensionId;

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      if (typeof body.state !== 'string' || !VALID_DIMENSION_STATES.has(body.state)) {
        return res.status(400).json({
          error: 'Invalid dimension state. Expected found, absent, not-extractable, or not-applicable.',
          code: 'invalid',
        });
      }
      const state = body.state as DimensionState;

      let reason: string | undefined;
      if ('reason' in body && body.reason !== undefined && body.reason !== null) {
        if (typeof body.reason !== 'string') {
          return res.status(400).json({ error: 'Field "reason" must be a string or null.', code: 'invalid' });
        }
        if (body.reason.length > DIMENSION_REASON_MAX) {
          return res.status(400).json({
            error: `Reason must be at most ${DIMENSION_REASON_MAX} characters.`,
            code: 'invalid',
          });
        }
        reason = body.reason;
      }

      const record = await store.setDimensionState(userId, entryId, dimensionId, state, reason);
      if (!record) return notFound(res);
      return res.status(200).json(record);
    } catch (error) {
      return sendLibraryError(res, error, 'The dimension state change was not saved.');
    }
  });

  /** Resolve each inclusion's project title through the optional `projectTitles` dep. */
  async function withProjectTitles(userId: string, inclusions: ProjectInclusion[]): Promise<InclusionView[]> {
    if (inclusions.length === 0) return [];
    const titles = opts.projectTitles
      ? await opts.projectTitles(
          userId,
          inclusions.map((i) => i.projectId),
        )
      : {};
    return inclusions.map((inclusion) => ({
      ...inclusion,
      projectTitle: titles[inclusion.projectId] ?? null,
    }));
  }

  return router;
}

/* -------------------------------------------------------------------------- */
/* Project_Inclusion router: /api/projects/:pid/inclusions (task 8.10)        */
/* -------------------------------------------------------------------------- */

const VALID_INCLUSION_STATUSES: ReadonlySet<string> = new Set<InclusionStatus>([
  'candidate',
  'accepted',
  'rejected',
]);

const VALID_ORIGINS: ReadonlySet<string> = new Set<Origin>(['researcher', 'ai', 'import']);

const VALID_SOURCE_RELEVANCES: ReadonlySet<string> = new Set<SourceRelevance>([
  'high',
  'moderate',
  'low',
  'not-assessed',
]);

const INDEXING_FAILED_MESSAGE =
  'The source could not be added to project search. Retry indexing for this project.';

/**
 * `/api/projects/:pid/inclusions`: manage Project_Inclusions for one project
 * (Requirements 1.3–1.5, 1.12, 15.5–15.6, 15.12, 16.4, 16.7–16.8, 18.1–18.2,
 * 18.9, design D9).
 *
 * Mounted behind `requireUser` in `app.ts` with `mergeParams: true` so `:pid`
 * is read from `req.params.pid`. Every route verifies that the signed-in user
 * owns `:pid` (when `ownsProject` is wired) and owns the named Library_Entry,
 * returning identical 404 bodies for missing and foreign objects.
 */
export function createProjectInclusionsRouter(opts: LibraryRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = opts;
  const jsonBody = express.json({ limit: '1mb' });

  function parseJson(req: express.Request, res: express.Response, next: express.NextFunction): void {
    jsonBody(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: 'Invalid JSON request body.', code: 'invalid' });
        return;
      }
      next();
    });
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof LibraryError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.limit !== undefined ? { limit: error.limit } : {}),
      });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  async function ensureProjectOwned(
    res: express.Response,
    userId: string,
    projectId: string,
  ): Promise<boolean> {
    if (!opts.ownsProject) return true;
    if (await opts.ownsProject(userId, projectId)) return true;
    res.status(404).json({ error: 'Project not found' });
    return false;
  }

  /**
   * Index a `full-text` Library_Entry's highest Paper_Text version into one
   * project's search index (Requirements 18.1, 18.9). Never mutates the entry's
   * Content_State, Paper_Text, or Evidence_Record; on failure returns a
   * plain-language `indexError` so the inclusion can surface a per-inclusion
   * retry action.
   */
  async function indexEntryForProject(
    userId: string,
    projectId: string,
    entry: LibraryEntry,
  ): Promise<{ indexed: boolean; indexError?: string }> {
    if (!opts.index || entry.contentState !== 'full-text') {
      return { indexed: false };
    }
    const latest = await store.getLatestPaperText(userId, entry.id);
    if (!latest) return { indexed: false };

    const chunks = libraryChunks({
      entryId: entry.id,
      version: latest.version,
      title: entryTitle(entry),
      fullText: latest.fullText,
      blocks: latest.blocks,
    });

    try {
      await opts.index.syncLibraryEntry(userId, projectId, entry.id, chunks, null);
      return { indexed: true };
    } catch (err) {
      console.error('Failed to index library entry for project', err);
      return { indexed: false, indexError: INDEXING_FAILED_MESSAGE };
    }
  }

  /**
   * Remove all of a Library_Entry's passages from one project's search index
   * before reporting a status drop or removal as saved (Requirement 18.2).
   */
  async function removeEntryFromProjectIndex(
    userId: string,
    projectId: string,
    entryId: string,
  ): Promise<void> {
    if (!opts.index) return;
    await opts.index.syncLibraryEntry(userId, projectId, entryId, [], null);
  }

  /** Read `:pid` merged from the parent mount path `/api/projects/:pid/inclusions`. */
  function projectIdParam(req: express.Request): string {
    return String((req.params as Record<string, string | undefined>).pid ?? '');
  }

  // List the Researcher's Project_Inclusions for project `:pid`.
  router.get('/', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, userId, pid))) return;
      const inclusions = await store.listInclusions(userId, pid);
      // Members who are not the owner see accepted sources only: candidates and
      // rejected material stay personal until the owner accepts them.
      const actorId = (res.locals.actorId as string | undefined) ?? userId;
      return res.json(actorId === userId ? inclusions : inclusions.filter((item) => item.status === 'accepted'));
    } catch (error) {
      return sendError(res, error, 'Failed to list project inclusions');
    }
  });

  // Include a Library_Entry in project `:pid` (Requirements 1.5, 1.12, 15.12,
  // 16.7, 18.1, 18.9). Defaults to status `accepted`, origin `researcher`,
  // relevance `not-assessed`. Re-including an existing candidate/rejected
  // inclusion promotes it to `accepted` while keeping its Origin, reason and
  // relevance; an already-accepted inclusion is returned unchanged.
  router.post('/', parseJson, async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, userId, pid))) return;

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      const entryId = readTrimmedString(body.entryId);
      if (!entryId) {
        return res.status(400).json({ error: 'entryId is required.', code: 'invalid' });
      }

      const rawStatus = body.status === undefined ? 'accepted' : body.status;
      if (typeof rawStatus !== 'string' || !VALID_INCLUSION_STATUSES.has(rawStatus)) {
        return res.status(400).json({
          error: 'Invalid inclusion status. Expected candidate, accepted, or rejected.',
          code: 'invalid',
        });
      }
      const status = rawStatus as InclusionStatus;

      const rawOrigin = body.origin === undefined ? 'researcher' : body.origin;
      if (typeof rawOrigin !== 'string' || !VALID_ORIGINS.has(rawOrigin)) {
        return res.status(400).json({
          error: 'Invalid origin. Expected researcher, ai, or import.',
          code: 'invalid',
        });
      }
      const origin = rawOrigin as Origin;

      let reason: string | null | undefined;
      if (body.reason === undefined) {
        reason = undefined;
      } else if (body.reason === null) {
        reason = null;
      } else if (typeof body.reason === 'string') {
        reason = body.reason;
      } else {
        return res.status(400).json({ error: 'Field "reason" must be a string or null.', code: 'invalid' });
      }

      const entry = await store.get(userId, entryId);
      if (!entry) {
        return res.status(404).json({ error: 'Library entry not found' });
      }

      const before = await store.getInclusion(userId, pid, entryId);
      const inclusion = await store.include(userId, pid, entryId, {
        status,
        origin,
        ...(reason !== undefined ? { reason } : {}),
      });
      if (!inclusion) {
        return res.status(404).json({ error: 'Library entry not found' });
      }

      let job: IngestionJob | undefined;
      if (before?.status === 'candidate' && inclusion.status === 'accepted' && entry.contentState === 'metadata-only') {
        const started = await store.createJob(userId, { entryId: entry.id });
        if (started) {
          job = started;
          opts.scheduleTick?.();
        }
      }

      let indexError: string | undefined;
      const becameAccepted = (!before || before.status !== 'accepted') && inclusion.status === 'accepted';
      if (becameAccepted && entry.contentState === 'full-text') {
        const result = await indexEntryForProject(userId, pid, entry);
        if (result.indexError) indexError = result.indexError;
      }

      const response: InclusionResponse = {
        ...inclusion,
        ...(job ? { job } : {}),
        ...(indexError ? { indexError } : {}),
      };
      return res.status(before ? 200 : 201).json(response);
    } catch (error) {
      return sendError(res, error, 'Failed to include library entry in project');
    }
  });

  // Shared handler for `PUT /api/projects/:pid/inclusions/:entryId` and
  // `PUT /api/projects/:pid/inclusions` (body carries `entryId`). Updates
  // Inclusion_Status (accept/reject candidate) and/or Source_Relevance
  // (Requirements 15.5, 15.6, 15.12, 16.4, 16.8, 18.1, 18.2, 18.9).
  async function handleUpdateInclusion(
    req: express.Request,
    res: express.Response,
    paramEntryId?: string,
  ): Promise<express.Response | void> {
    try {
      const userId = res.locals.userId as string;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, userId, pid))) return;

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      const entryId = paramEntryId ? paramEntryId.trim() : readTrimmedString(body.entryId);
      if (!entryId) {
        return res.status(400).json({ error: 'entryId is required.', code: 'invalid' });
      }

      const hasStatus = 'status' in body && body.status !== undefined;
      const hasRelevance = 'relevance' in body && body.relevance !== undefined;
      if (!hasStatus && !hasRelevance) {
        return res.status(400).json({
          error: 'Provide status or relevance to update.',
          code: 'invalid',
        });
      }

      // Validate both fields before writing anything so an invalid value
      // leaves all previously stored values unchanged (Requirement 16.8).
      let nextStatus: InclusionStatus | undefined;
      if (hasStatus) {
        if (typeof body.status !== 'string' || !VALID_INCLUSION_STATUSES.has(body.status)) {
          return res.status(400).json({
            error: 'Invalid inclusion status. Expected candidate, accepted, or rejected.',
            code: 'invalid',
          });
        }
        nextStatus = body.status as InclusionStatus;
      }

      let nextRelevance: SourceRelevance | undefined;
      if (hasRelevance) {
        if (typeof body.relevance !== 'string' || !VALID_SOURCE_RELEVANCES.has(body.relevance)) {
          return res.status(400).json({
            error:
              'Invalid source relevance. Expected high, moderate, low, or not-assessed. The rating was not saved.',
            code: 'invalid',
          });
        }
        nextRelevance = body.relevance as SourceRelevance;
      }

      const before = await store.getInclusion(userId, pid, entryId);
      if (!before) {
        return res.status(404).json({ error: 'Project inclusion not found' });
      }
      const entry = await store.get(userId, entryId);
      if (!entry) {
        return res.status(404).json({ error: 'Project inclusion not found' });
      }

      // Transitioning away from `accepted`: remove all passages from the
      // project's search index before reporting the change as saved (Req 18.2).
      if (nextStatus !== undefined && before.status === 'accepted' && nextStatus !== 'accepted') {
        await removeEntryFromProjectIndex(userId, pid, entryId);
      }

      let current: ProjectInclusion = before;
      if (nextStatus !== undefined && nextStatus !== before.status) {
        const updated = await store.setInclusionStatus(userId, pid, entryId, nextStatus);
        if (!updated) {
          return res.status(404).json({ error: 'Project inclusion not found' });
        }
        current = updated;
      }

      if (nextRelevance !== undefined) {
        const updated = await store.setRelevance(userId, pid, entryId, nextRelevance);
        if (!updated) {
          return res.status(404).json({ error: 'Project inclusion not found' });
        }
        current = updated;
      }

      // Accepting a metadata-only candidate starts exactly one Ingestion_Job (Req 15.12).
      let job: IngestionJob | undefined;
      if (before.status === 'candidate' && current.status === 'accepted' && entry.contentState === 'metadata-only') {
        const started = await store.createJob(userId, { entryId: entry.id });
        if (started) {
          job = started;
          opts.scheduleTick?.();
        }
      }

      // Transitioning to `accepted` for a full-text entry indexes its highest
      // Paper_Text version for this project, with per-inclusion retry on failure
      // (Requirements 18.1, 18.9).
      let indexError: string | undefined;
      if (before.status !== 'accepted' && current.status === 'accepted' && entry.contentState === 'full-text') {
        const result = await indexEntryForProject(userId, pid, entry);
        if (result.indexError) indexError = result.indexError;
      }

      const response: InclusionResponse = {
        ...current,
        ...(job ? { job } : {}),
        ...(indexError ? { indexError } : {}),
      };
      return res.status(200).json(response);
    } catch (error) {
      return sendError(
        res,
        error,
        'The project inclusion update was not saved.',
      );
    }
  }

  router.put('/', parseJson, (req, res) => handleUpdateInclusion(req, res));
  router.put('/:entryId', parseJson, (req, res) => handleUpdateInclusion(req, res, String(req.params.entryId)));

  // Per-inclusion retry for search indexing when an outside-job index write
  // failed (Requirement 18.9). Leaves Content_State unchanged on failure.
  router.post('/:entryId/reindex', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, userId, pid))) return;

      const entryId = String(req.params.entryId);
      const inclusion = await store.getInclusion(userId, pid, entryId);
      if (!inclusion) {
        return res.status(404).json({ error: 'Project inclusion not found' });
      }
      if (inclusion.status !== 'accepted') {
        return res.status(409).json({
          error: 'Only accepted project inclusions can be indexed.',
          code: 'invalid',
        });
      }

      const entry = await store.get(userId, entryId);
      if (!entry) {
        return res.status(404).json({ error: 'Library entry not found' });
      }

      const result = await indexEntryForProject(userId, pid, entry);
      if (result.indexError) {
        return res.status(500).json({
          ...inclusion,
          indexed: false,
          indexError: result.indexError,
          error: result.indexError,
          code: 'index-failed',
        });
      }
      return res.status(200).json({ ...inclusion, indexed: result.indexed });
    } catch (error) {
      return sendError(res, error, 'Failed to reindex library entry for project');
    }
  });

  // Remove a Project_Inclusion, clearing its passages from the project search
  // index before reporting removal as saved (Requirement 18.2).
  router.delete('/:entryId', async (req, res) => {
    try {
      const userId = res.locals.userId as string;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, userId, pid))) return;

      const entryId = String(req.params.entryId);
      const existing = await store.getInclusion(userId, pid, entryId);
      if (!existing) {
        return res.status(404).json({ error: 'Project inclusion not found' });
      }

      await removeEntryFromProjectIndex(userId, pid, entryId);
      await store.removeInclusion(userId, pid, entryId);
      return res.status(200).json({ success: true, projectId: pid, entryId });
    } catch (error) {
      return sendError(res, error, 'Failed to remove project inclusion');
    }
  });

  return router;
}

/* -------------------------------------------------------------------------- */
/* Entry_Point helpers                                                        */
/* -------------------------------------------------------------------------- */

function entryTitle(entry: LibraryEntry): string {
  const title = typeof entry.metadata.title === 'string' ? entry.metadata.title.trim() : '';
  return title || 'Untitled source';
}

function duplicateNotice(entry: LibraryEntry): DuplicateNotice {
  const title = entryTitle(entry);
  return {
    id: entry.id,
    title,
    message: `This work is already in your library: "${title}".`,
  };
}

/** Keep only recognised Publication_Metadata fields from a search-result payload. */
function sanitiseSearchMetadata(raw: unknown): PublicationMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const title = typeof src.title === 'string' ? src.title.trim() : '';
  if (!title) return null;

  const out: PublicationMetadata = { title };
  if (Array.isArray(src.authors)) {
    const authors = src.authors
      .filter((a): a is string => typeof a === 'string' && a.trim() !== '')
      .map((a) => a.trim());
    if (authors.length > 0) out.authors = authors;
  }
  if (typeof src.year === 'number' && Number.isInteger(src.year)) out.year = src.year;
  for (const key of ['date', 'container', 'url', 'volume', 'issue', 'pages', 'kind'] as const) {
    if (typeof src[key] === 'string' && src[key].trim() !== '') out[key] = src[key].trim();
  }
  if (typeof src.doi === 'string') {
    const norm = normaliseDoi(src.doi);
    if (norm) out.doi = norm;
  }
  if (typeof src.openAccess === 'boolean') out.openAccess = src.openAccess;
  return out;
}

class UrlFetchError extends Error {
  constructor(
    readonly status: 400 | 413 | 415 | 502 | 504,
    readonly code: 'invalid' | 'too-large' | 'unsupported-media-type' | 'fetch-error' | 'timeout',
    message: string,
  ) {
    super(message);
    this.name = 'UrlFetchError';
  }
}

interface FetchedUrl {
  readonly bytes: Uint8Array;
  readonly mime: 'application/pdf' | 'text/html';
  readonly metadata: PublicationMetadata;
}

function isAbortOrTimeout(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) return true;
  return false;
}

/** Read a Response body up to `maxBytes`, returning `null` if it exceeds the cap. */
async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

/**
 * Fetch a URL Entry_Point through the Source_Reader's public-address checks
 * with a 30-second timeout and 25 MB limit, accepting HTML or PDF only
 * (Requirements 2.4, 2.5). Every rejection throws a {@link UrlFetchError}
 * naming the specific reason.
 */
async function fetchUrlForLibrary(
  rawUrl: string,
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<FetchedUrl> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new UrlFetchError(400, 'invalid', 'Provide a web address.');
  }
  if (trimmed.length > URL_MAX_LENGTH) {
    throw new UrlFetchError(
      400,
      'invalid',
      `The web address is longer than ${URL_MAX_LENGTH.toLocaleString('en-US')} characters.`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UrlFetchError(400, 'invalid', 'Only http and https web addresses are accepted.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UrlFetchError(400, 'invalid', 'Only http and https web addresses are accepted.');
  }

  const start = isFetchableUrl(trimmed);
  if (!start) {
    throw new UrlFetchError(
      400,
      'invalid',
      'That web address failed the public-address checks and cannot be fetched.',
    );
  }

  const signal = AbortSignal.timeout(timeoutMs);
  let url: URL = start;
  let res: Response | null = null;
  const cookies = new Map<string, string>();

  for (let hop = 0; hop <= MAX_URL_REDIRECTS; hop++) {
    try {
      res = await fetchImpl(url.href, {
        redirect: 'manual',
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml;q=0.9,application/pdf;q=0.8,*/*;q=0.1',
          'user-agent': 'Mozilla/5.0 (compatible; RootReader/1.0)',
          ...(cookies.size > 0
            ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
            : {}),
        },
      });
    } catch (err) {
      if (isAbortOrTimeout(err, signal)) {
        throw new UrlFetchError(504, 'timeout', 'The web address did not respond within 30 seconds.');
      }
      throw new UrlFetchError(502, 'fetch-error', 'The web address could not be reached.');
    }

    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const line of setCookies) {
      const pair = line.split(';')[0] ?? '';
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }

    if (res.status < 300 || res.status >= 400) break;
    const location = res.headers.get('location');
    let nextHref: string | null = null;
    if (location) {
      try {
        nextHref = new URL(location, url).href;
      } catch {
        nextHref = null;
      }
    }
    const target = nextHref ? isFetchableUrl(nextHref) : null;
    if (!target) {
      throw new UrlFetchError(
        400,
        'invalid',
        'The web address redirects to an address that failed the public-address checks.',
      );
    }
    url = target;
    res = null;
  }

  if (!res) {
    throw new UrlFetchError(502, 'fetch-error', 'The web address redirected too many times.');
  }
  if (!res.ok) {
    throw new UrlFetchError(
      502,
      'fetch-error',
      `The web address returned an error response (HTTP ${res.status}).`,
    );
  }

  const contentType = res.headers.get('content-type') ?? '';
  const rawMime = contentType.split(';')[0]!.trim().toLowerCase();
  const isPdfMime = rawMime === 'application/pdf';
  const isHtmlMime = rawMime === 'text/html' || rawMime === 'application/xhtml+xml';
  if (rawMime && !isPdfMime && !isHtmlMime) {
    throw new UrlFetchError(
      415,
      'unsupported-media-type',
      'The web address returned content that is neither HTML nor PDF.',
    );
  }

  const contentLength = Number(res.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > PDF_MAX_BYTES) {
    throw new UrlFetchError(413, 'too-large', 'The response exceeds the 25 MB size limit.');
  }

  let bytes: Uint8Array | null;
  try {
    bytes = await readBoundedBytes(res, PDF_MAX_BYTES);
  } catch (err) {
    if (isAbortOrTimeout(err, signal)) {
      throw new UrlFetchError(504, 'timeout', 'The web address did not respond within 30 seconds.');
    }
    throw new UrlFetchError(502, 'fetch-error', 'The web address response could not be read.');
  }

  if (bytes === null) {
    throw new UrlFetchError(413, 'too-large', 'The response exceeds the 25 MB size limit.');
  }
  if (bytes.byteLength === 0) {
    throw new UrlFetchError(
      415,
      'unsupported-media-type',
      'The web address returned content that is neither HTML nor PDF.',
    );
  }

  if (isPdfMime || (!rawMime && isPdf(bytes))) {
    if (!isPdf(bytes)) {
      throw new UrlFetchError(
        415,
        'unsupported-media-type',
        'The web address returned content that is neither HTML nor PDF.',
      );
    }
    return {
      bytes,
      mime: 'application/pdf',
      metadata: { url: url.href },
    };
  }

  if (isHtmlMime) {
    const charset = contentType.match(/charset=([\w-]+)/i)?.[1] ?? 'utf-8';
    let html: string;
    try {
      html = new TextDecoder(charset).decode(bytes);
    } catch {
      html = new TextDecoder('utf-8').decode(bytes);
    }
    const details = pageDetails(html, url);
    const metadata: PublicationMetadata = {
      title: details.title,
      url: url.href,
      kind: details.kind,
    };
    if (details.authors.length > 0) metadata.authors = [...details.authors];
    if (details.published) {
      metadata.date = details.published;
      const yearMatch = details.published.match(/^(\d{4})\b/);
      if (yearMatch) metadata.year = Number(yearMatch[1]);
    }
    if (details.siteName) metadata.container = details.siteName;
    if (details.doi) {
      const norm = normaliseDoi(details.doi);
      if (norm) metadata.doi = norm;
    }
    return { bytes, mime: 'text/html', metadata };
  }

  throw new UrlFetchError(
    415,
    'unsupported-media-type',
    'The web address returned content that is neither HTML nor PDF.',
  );
}

/* -------------------------------------------------------------------------- */
/* Verification, metadata edit and quality helpers                            */
/* -------------------------------------------------------------------------- */

const VALID_SOURCE_QUALITIES: ReadonlySet<string> = new Set<SourceQuality>([
  'high',
  'moderate',
  'low',
  'not-assessed',
]);

const EDITABLE_STRING_FIELDS = [
  'title',
  'date',
  'container',
  'url',
  'volume',
  'issue',
  'pages',
] as const;

const EDITABLE_METADATA_FIELDS = [
  ...EDITABLE_STRING_FIELDS,
  'authors',
  'year',
  'doi',
] as const;

type EditableMetadataField = (typeof EDITABLE_METADATA_FIELDS)[number];

/** A trimmed non-empty string, or `undefined`. */
function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * Read the stored Scholarly_Registry record for an entry: prefers the dedicated
 * `registryRecord` column, falling back to any legacy `metadata.registryRecord`
 * object written by earlier stages.
 */
function storedRegistryRecord(entry: LibraryEntry): PublicationMetadata | null {
  if (entry.registryRecord) return entry.registryRecord;
  const legacy = entry.metadata.registryRecord;
  if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
    return legacy as PublicationMetadata;
  }
  return null;
}

/**
 * Attach the latest verification decision (`diffs`, `missing`, `note`) onto
 * the entry's metadata object and remove any stale `metadata.registryRecord`
 * copy so the `registryRecord` column is the single source of truth.
 */
function withVerificationFields(
  meta: PublicationMetadata,
  decision: VerificationDecision,
): PublicationMetadata {
  const next: PublicationMetadata = { ...meta };
  delete next.registryRecord;
  next.verificationDiffs = decision.diffs;
  next.verificationMissing = decision.missing;
  if (decision.reason !== undefined) {
    next.verificationNote = decision.reason;
  } else {
    delete next.verificationNote;
  }
  return next;
}

type MetadataPatchResult =
  | { readonly ok: true; readonly patch: Partial<Record<EditableMetadataField, unknown>> }
  | { readonly ok: false; readonly error: string };

/**
 * Parse and validate a `PUT /entries/:id/metadata` body. Accepts either
 * top-level Publication_Metadata fields (`{ title, authors, year, ... }`) or a
 * `{ metadata: { ... } }` envelope. Clearing a field (`null`, `""`, or `[]`)
 * is allowed and recorded as `undefined` in the patch so it can be cleared and
 * marked as a Researcher_Set_Value.
 */
function parseMetadataPatch(raw: unknown): MetadataPatchResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  const hasTopLevel = EDITABLE_METADATA_FIELDS.some((f) => f in obj);
  const source =
    !hasTopLevel && obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : obj;

  const patch: Partial<Record<EditableMetadataField, unknown>> = {};
  let touched = 0;

  for (const field of EDITABLE_STRING_FIELDS) {
    if (!(field in source)) continue;
    touched++;
    const val = source[field];
    if (val === null) {
      patch[field] = undefined;
    } else if (typeof val === 'string') {
      const trimmed = val.trim();
      patch[field] = trimmed === '' ? undefined : trimmed;
    } else {
      return { ok: false, error: `Field "${field}" must be a string or null.` };
    }
  }

  if ('doi' in source) {
    touched++;
    const val = source.doi;
    if (val === null) {
      patch.doi = undefined;
    } else if (typeof val === 'string') {
      const trimmed = val.trim();
      patch.doi = trimmed === '' ? undefined : (normaliseDoi(trimmed) ?? trimmed);
    } else {
      return { ok: false, error: 'Field "doi" must be a string or null.' };
    }
  }

  if ('authors' in source) {
    touched++;
    const val = source.authors;
    if (val === null) {
      patch.authors = undefined;
    } else if (Array.isArray(val)) {
      const cleaned: string[] = [];
      for (const item of val) {
        if (typeof item !== 'string') {
          return { ok: false, error: 'Field "authors" must be an array of strings.' };
        }
        const trimmed = item.trim();
        if (trimmed !== '') cleaned.push(trimmed);
      }
      patch.authors = cleaned.length > 0 ? cleaned : undefined;
    } else {
      return { ok: false, error: 'Field "authors" must be an array of strings or null.' };
    }
  }

  if ('year' in source) {
    touched++;
    const val = source.year;
    if (val === null || val === '') {
      patch.year = undefined;
    } else if (typeof val === 'number' && Number.isInteger(val)) {
      patch.year = val;
    } else if (typeof val === 'string' && /^\d{4}$/.test(val.trim())) {
      patch.year = Number(val.trim());
    } else {
      return { ok: false, error: 'Field "year" must be a four-digit year or null.' };
    }
  }

  if (touched === 0) {
    return { ok: false, error: 'Provide at least one publication metadata field to update.' };
  }
  return { ok: true, patch };
}

/**
 * Apply a validated metadata patch onto `current`, recording every edited field
 * in `researcherSet` and removing it from `fromRegistry` (Requirement 7.7).
 */
function applyMetadataPatch(
  current: PublicationMetadata,
  patch: Partial<Record<EditableMetadataField, unknown>>,
): PublicationMetadata {
  const next: PublicationMetadata = { ...current };
  const researcherSet = new Set<string>(
    Array.isArray(current.researcherSet)
      ? current.researcherSet.filter((f): f is string => typeof f === 'string')
      : [],
  );
  const fromRegistry = new Set<string>(
    Array.isArray(current.fromRegistry)
      ? current.fromRegistry.filter((f): f is string => typeof f === 'string')
      : [],
  );

  for (const field of EDITABLE_METADATA_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === undefined) delete next[field];
    else next[field] = value;
    researcherSet.add(field);
    fromRegistry.delete(field);
  }

  if (researcherSet.size > 0) next.researcherSet = [...researcherSet];
  if (fromRegistry.size > 0) next.fromRegistry = [...fromRegistry];
  else delete next.fromRegistry;

  return next;
}

/* -------------------------------------------------------------------------- */
/* Reference import / export helpers                                          */
/* -------------------------------------------------------------------------- */

/**
 * Compute the 1-based file position of each readable record in `ParseResult.records`
 * by taking the complement of `skipped` positions in `1..entryCount`.
 */
function readableRecordPositions(entryCount: number, skipped: readonly SkippedEntry[]): number[] {
  const skippedPositions = new Set(skipped.map((s) => s.position));
  const positions: number[] = [];
  for (let pos = 1; pos <= entryCount; pos++) {
    if (!skippedPositions.has(pos)) positions.push(pos);
  }
  return positions;
}

/** Normalise the export format field (`bib` | `bibtex` | `biblatex` | `ris` | `endnote` | `enw` | `csl-json` | `csl` | `json`) to a ReferenceFormat. */
function parseExportFormat(raw: unknown): ReferenceFormat | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'bib' || lower === 'bibtex') return 'bibtex';
  if (lower === 'biblatex') return 'biblatex';
  if (lower === 'ris') return 'ris';
  if (lower === 'endnote' || lower === 'enw') return 'endnote';
  if (lower === 'csl-json' || lower === 'csl' || lower === 'json') return 'csl-json';
  return null;
}

/* -------------------------------------------------------------------------- */
/* Library_Search helpers                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Shape a Scholarly_Registry record into a Library_Search result (Requirement
 * 2.6): always includes `title`, `authors`, `year`, `container` and
 * `openAccess`, plus any optional citation metadata so the result can be
 * passed directly to `POST /api/library/entries` (`kind: 'search-result'`).
 */
function toSearchResult(record: RegistryRecord): LibrarySearchResult {
  const authors = Array.isArray(record.authors)
    ? record.authors
        .filter((a): a is string => typeof a === 'string' && a.trim() !== '')
        .map((a) => a.trim())
    : [];
  const year =
    typeof record.year === 'number' && Number.isInteger(record.year) ? record.year : null;
  const container =
    typeof record.container === 'string' && record.container.trim() !== ''
      ? record.container.trim()
      : null;

  const out: {
    title: string;
    authors: string[];
    year: number | null;
    container: string | null;
    openAccess: boolean;
    doi?: string;
    url?: string;
    date?: string;
    volume?: string;
    issue?: string;
    pages?: string;
    kind?: string;
  } = {
    title: typeof record.title === 'string' ? record.title.trim() : '',
    authors,
    year,
    container,
    openAccess: record.openAccess === true,
  };

  if (typeof record.doi === 'string' && record.doi.trim() !== '') {
    out.doi = normaliseDoi(record.doi) ?? record.doi.trim();
  }
  for (const key of ['url', 'date', 'volume', 'issue', 'pages', 'kind'] as const) {
    const val = record[key];
    if (typeof val === 'string' && val.trim() !== '') out[key] = val.trim();
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* Evidence_Item and Dimension_State helpers                                  */
/* -------------------------------------------------------------------------- */

const VALID_DIMENSION_IDS: ReadonlySet<string> = new Set<DimensionId>(DIMENSION_IDS);
const VALID_DIMENSION_STATES: ReadonlySet<string> = new Set<DimensionState>(DIMENSION_STATES);
const VALID_ITEM_KINDS: ReadonlySet<string> = new Set<ItemKind>(ITEM_KINDS);
const VALID_CONFIDENCES: ReadonlySet<string> = new Set<Confidence>(CONFIDENCES);

type ItemAnchorResult =
  | { readonly ok: true; readonly anchor: PassageAnchor | null }
  | { readonly ok: false; readonly error: string };

/**
 * Parse and validate an Evidence_Item's Passage_Anchor input (Requirements
 * 10.3, 10.4, 10.6). Outside `publication`, a missing or null anchor is
 * rejected with {@link ITEM_NO_BACKING_PASSAGE_ERROR}; a structurally invalid
 * anchor or one naming another entry is rejected with
 * {@link ANCHOR_MISMATCH_ERROR}.
 */
function parseItemAnchor(raw: unknown, entryId: string, dimensionId: DimensionId): ItemAnchorResult {
  if (raw === undefined || raw === null) {
    if (isMetadataOnlyDimension(dimensionId)) {
      return { ok: true, anchor: null };
    }
    return { ok: false, error: ITEM_NO_BACKING_PASSAGE_ERROR };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: ANCHOR_MISMATCH_ERROR };
  }
  const obj = raw as Record<string, unknown>;
  const candidate = {
    ...obj,
    libraryEntryId: obj.libraryEntryId === undefined ? entryId : obj.libraryEntryId,
  };
  if (candidate.libraryEntryId !== entryId) {
    return { ok: false, error: ANCHOR_MISMATCH_ERROR };
  }
  const parsed = passageAnchorSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, error: ANCHOR_MISMATCH_ERROR };
  }
  return { ok: true, anchor: parsed.data };
}

type ItemEditPatch = Partial<
  Pick<EvidenceItem, 'text' | 'itemKind' | 'confidence' | 'variableRole' | 'derivesFrom' | 'anchor'>
>;

type ItemEditResult =
  | { readonly ok: true; readonly edit: ItemEditPatch }
  | { readonly ok: false; readonly error: string };

/**
 * Parse and validate a `PUT /entries/:id/items/:itemId` body (Requirements
 * 10.4, 10.6, 12.4, 12.11). Rejects empty text, invalid enums, or a bad/missing
 * anchor outside `publication` before any store write occurs.
 */
function parseItemEdit(raw: unknown, entryId: string, dimensionId: DimensionId): ItemEditResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const body = raw as Record<string, unknown>;
  const edit: ItemEditPatch = {};
  let touched = 0;

  if ('text' in body) {
    touched++;
    if (typeof body.text !== 'string' || body.text.trim().length === 0) {
      return { ok: false, error: 'Evidence item text cannot be empty.' };
    }
    edit.text = body.text;
  }

  if ('itemKind' in body) {
    touched++;
    if (typeof body.itemKind !== 'string' || !VALID_ITEM_KINDS.has(body.itemKind)) {
      return { ok: false, error: 'Invalid item kind. Expected stated or interpretation.' };
    }
    edit.itemKind = body.itemKind as ItemKind;
  }

  if ('confidence' in body) {
    touched++;
    if (typeof body.confidence !== 'string' || !VALID_CONFIDENCES.has(body.confidence)) {
      return {
        ok: false,
        error: 'Invalid confidence. Expected supported, partially-supported, or uncertain.',
      };
    }
    edit.confidence = body.confidence as Confidence;
  }

  if ('variableRole' in body) {
    touched++;
    if (body.variableRole === null || body.variableRole === undefined) {
      edit.variableRole = undefined;
    } else if (typeof body.variableRole === 'string' && body.variableRole.trim().length > 0) {
      edit.variableRole = body.variableRole.trim();
    } else {
      return { ok: false, error: 'Field "variableRole" must be a non-empty string or null.' };
    }
  }

  if ('derivesFrom' in body) {
    touched++;
    if (body.derivesFrom === null || body.derivesFrom === undefined) {
      edit.derivesFrom = undefined;
    } else if (
      Array.isArray(body.derivesFrom) &&
      body.derivesFrom.every((id): id is string => typeof id === 'string' && id.trim().length > 0)
    ) {
      edit.derivesFrom = body.derivesFrom.map((id) => id.trim());
    } else {
      return { ok: false, error: 'Field "derivesFrom" must be an array of item ids or null.' };
    }
  }

  if ('anchor' in body) {
    touched++;
    const anchorResult = parseItemAnchor(body.anchor, entryId, dimensionId);
    if (!anchorResult.ok) {
      return { ok: false, error: anchorResult.error };
    }
    edit.anchor = anchorResult.anchor;
  }

  if (touched === 0) {
    return { ok: false, error: 'Provide at least one evidence item field to update.' };
  }
  return { ok: true, edit };
}

type AcceptAllTokenResult =
  | { readonly ok: true; readonly token: AcceptAllResult }
  | { readonly ok: false; readonly error: string };

/** Parse and validate the undo token body for `POST /entries/:id/items/undo-accept-all`. */
function parseAcceptAllToken(raw: unknown, entryId: string): AcceptAllTokenResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const envelope = raw as Record<string, unknown>;
  const src =
    envelope.token && typeof envelope.token === 'object' && !Array.isArray(envelope.token)
      ? (envelope.token as Record<string, unknown>)
      : envelope;

  if (src.entryId !== undefined && src.entryId !== entryId) {
    return { ok: false, error: 'Undo token does not match this library entry.' };
  }
  if (
    !Array.isArray(src.acceptedItemIds) ||
    !src.acceptedItemIds.every((id): id is string => typeof id === 'string' && id.length > 0)
  ) {
    return { ok: false, error: 'Undo token must include acceptedItemIds.' };
  }
  if (typeof src.acceptedAt !== 'string' || src.acceptedAt.trim().length === 0) {
    return { ok: false, error: 'Undo token must include acceptedAt.' };
  }
  if (!src.priorAcceptedAt || typeof src.priorAcceptedAt !== 'object' || Array.isArray(src.priorAcceptedAt)) {
    return { ok: false, error: 'Undo token must include priorAcceptedAt.' };
  }
  const priorAcceptedAt: Record<string, string | null> = {};
  for (const [key, val] of Object.entries(src.priorAcceptedAt as Record<string, unknown>)) {
    if (val !== null && typeof val !== 'string') {
      return { ok: false, error: 'Undo token priorAcceptedAt values must be strings or null.' };
    }
    priorAcceptedAt[key] = val;
  }

  return {
    ok: true,
    token: {
      entryId,
      acceptedItemIds: [...src.acceptedItemIds],
      acceptedAt: src.acceptedAt,
      priorAcceptedAt,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Observation dismissal router: /api/projects/:pid/observations (task 12.9)  */
/* -------------------------------------------------------------------------- */

const DISMISS_KEY_MAX = 500;
const DISMISS_FINGERPRINT_MAX = 1_000;

/**
 * `/api/projects/:pid/observations`: list and record dismissed Observations
 * for one project (Requirement 17.10, design D9).
 *
 * Mounted behind `requireUser` in `app.ts` with `mergeParams: true` so `:pid`
 * is read from `req.params.pid`. Every route verifies that the signed-in user
 * owns `:pid` (when `ownsProject` is wired), returning identical 404 bodies
 * for missing and foreign projects.
 */
export function createProjectObservationsRouter(opts: LibraryRouterOptions): express.Router {
  const router = express.Router({ mergeParams: true });
  const { store } = opts;
  const jsonBody = express.json({ limit: '64kb' });

  function parseJson(req: express.Request, res: express.Response, next: express.NextFunction): void {
    jsonBody(req, res, (err) => {
      if (err) {
        res.status(400).json({ error: 'Invalid JSON request body.', code: 'invalid' });
        return;
      }
      next();
    });
  }

  function projectIdParam(req: express.Request): string {
    return String((req.params as Record<string, string | undefined>).pid ?? '');
  }

  function sendError(res: express.Response, error: unknown, fallback: string): express.Response {
    if (error instanceof LibraryError) {
      return res.status(error.status).json({
        error: error.message,
        code: error.code,
        ...(error.limit !== undefined ? { limit: error.limit } : {}),
      });
    }
    console.error(fallback, error);
    return res.status(500).json({ error: fallback });
  }

  async function ensureProjectOwned(
    res: express.Response,
    userId: string,
    projectId: string,
  ): Promise<boolean> {
    if (!opts.ownsProject) return true;
    if (await opts.ownsProject(userId, projectId)) return true;
    res.status(404).json({ error: 'Project not found' });
    return false;
  }

  // List dismissed observations (key + fingerprint) for project `:pid`.
  router.get('/dismiss', async (req, res) => {
    try {
      const userId = (res.locals.actorId as string | undefined) ?? (res.locals.userId as string);
      const ownerId = (res.locals.ownerId as string | undefined) ?? userId;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, ownerId, pid))) return;
      return res.status(200).json(await store.listDismissedObservations(userId, pid));
    } catch (error) {
      return sendError(res, error, 'Failed to list dismissed observations');
    }
  });

  // Dismiss an observation for project `:pid`, persisting its key and fingerprint.
  router.post('/dismiss', parseJson, async (req, res) => {
    try {
      const userId = (res.locals.actorId as string | undefined) ?? (res.locals.userId as string);
      const ownerId = (res.locals.ownerId as string | undefined) ?? userId;
      const pid = projectIdParam(req);
      if (!(await ensureProjectOwned(res, ownerId, pid))) return;

      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        return res.status(400).json({ error: 'Request body must be a JSON object.', code: 'invalid' });
      }

      const key = readTrimmedString(body.key);
      if (!key || key.length > DISMISS_KEY_MAX) {
        return res.status(400).json({
          error: `Observation key must be a non-empty string of at most ${DISMISS_KEY_MAX} characters.`,
          code: 'invalid',
        });
      }

      const fingerprint = readTrimmedString(body.fingerprint);
      if (!fingerprint || fingerprint.length > DISMISS_FINGERPRINT_MAX) {
        return res.status(400).json({
          error: `Observation fingerprint must be a non-empty string of at most ${DISMISS_FINGERPRINT_MAX} characters.`,
          code: 'invalid',
        });
      }

      const saved = await store.dismissObservation(userId, pid, key, fingerprint);
      return res.status(200).json(saved);
    } catch (error) {
      return sendError(res, error, 'Failed to dismiss observation');
    }
  });

  return router;
}
