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

import express from 'express';

import type { AiStore } from './ai/ai-store';
import type { Plan } from './ai/plans';
import type { SearchIndex } from './ai/search-index';
import { LibraryError } from './library-store';
import type { IngestionJob, LibraryEntry, LibraryStore, ProjectInclusion } from './library-store';
import type { ScholarlyRegistry } from './scholarly-registry';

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
}

/** A Library_Entry summary for the list view: the entry plus its job progress. */
interface EntrySummary extends LibraryEntry {
  /** The most recent Ingestion_Job's status, or `null` when the entry has none. */
  jobStatus: IngestionJob['status'] | null;
  /** The job's current Pipeline_Stage, or `null` when the entry has no job. */
  jobStage: IngestionJob['stage'] | null;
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
  // Silences "declared but never read" until the limit-bearing routes (8.3,
  // 8.6) land; those call `planFor` to size the Library_Limit refusal.
  void planFor;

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
  // recent Ingestion_Job's status and stage so the Library_View can poll
  // progress (Requirements 1.3, 4.2, design D9).
  router.get('/entries', async (_req, res) => {
    try {
      const userId = res.locals.userId as string;
      const [entries, jobs] = await Promise.all([store.list(userId), store.listJobs(userId)]);
      // listJobs is newest first, so the first job seen for an entry is its most recent.
      const latest = new Map<string, IngestionJob>();
      for (const job of jobs) if (!latest.has(job.entryId)) latest.set(job.entryId, job);
      const summaries: EntrySummary[] = entries.map((entry) => {
        const job = latest.get(entry.id) ?? null;
        return { ...entry, jobStatus: job?.status ?? null, jobStage: job?.stage ?? null };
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
