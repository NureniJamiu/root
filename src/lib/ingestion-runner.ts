/**
 * Wiring the leased Ingestion_Pipeline runner (decision D1; `ingestion.ts`)
 * into the two deployment runtimes so queued jobs actually run (Requirements
 * 1.11, 4.1, 4.8).
 *
 * The runner itself is a single, runtime-agnostic unit of work — `runTick`
 * (`ingestion.ts`) sweeps stalled jobs, claims one, and drives it to a terminal
 * status. What differs between the Node server and the Cloudflare Worker is
 * only *how* that tick is scheduled:
 *
 *   - **Node (`server.ts`):** an in-process `setInterval` loop ticks the runner
 *     every few seconds, in the same process as the API, off the request
 *     thread. See {@link startIngestionLoop}.
 *   - **Cloudflare Workers (`src/worker.ts`):** a Worker cannot hold a
 *     persistent loop open across invocations, so a Cron Trigger drives a
 *     `scheduled` handler that runs ticks until no job is claimable or a time
 *     budget ends, and a request may also schedule a tick through
 *     `ctx.waitUntil`. See {@link runUntilIdle}.
 *
 * So the two runtimes never drift (Requirement 4.8, Property 37), **both build
 * the same {@link StageDeps} through one helper**, {@link ingestionDeps}. The
 * only runtime-specific inputs are the `Sql`, the `BlobStore` and the settings
 * map; everything else (the Library_Store, the Scholarly_Registry, the search
 * index, the PDF adapter and the clock) is constructed identically here. The
 * Node server and the Worker therefore wire the runner from the same code, and
 * the runner's store is the same `Sql`-backed Library_Store the request path
 * uses (`src/lib/app.ts` builds its `library` from `createLibraryStore(sql,
 * blobs)` the same way), so a job the API queues is the job the runner picks up.
 */

import { randomUUID } from 'node:crypto';

import type { BlobStore } from './blob-store';
import { createRateLimiter, createSqlAiStore } from './ai/ai-store';
import type { AiStore, RateLimiter } from './ai/ai-store';
import { createAiEvidenceExtractor } from './ai/extract-persist';
import type { AiEvidenceExtractorOptions } from './ai/extract-persist';
import { createAiOcrAdapter } from './ai/ocr';
import { isPlan } from './ai/plans';
import { readAiEnv } from './ai/providers';
import type { FetchLike } from './ai/web-search';
import { createSearchIndex } from './ai/search-index';
import {
  pdfAdapter,
  runTick,
  storeOwnerResolver,
  systemClock,
} from './ingestion';
import type {
  Clock,
  EvidenceExtractor,
  JobOwner,
  JobOwnerResolver,
  RunTickOptions,
  StageDeps,
  TickResult,
} from './ingestion';
import { createLibraryStore } from './library-store';
import type { IngestionJob, LibraryStore } from './library-store';
import type { OcrAdapter } from './ocr';
import { createScholarlyRegistry, readRegistryEnv } from './scholarly-registry';
import type { Sql } from './sql';

/* -------------------------------------------------------------------------- */
/* The shared StageDeps builder                                               */
/* -------------------------------------------------------------------------- */

/** Settings a runtime hands the deps builder (its `process.env` / Worker vars). */
export type RunnerEnv = Readonly<Record<string, string | undefined>>;

/** What a runtime supplies that the deps builder cannot construct itself. */
export interface IngestionDepsInput {
  /** The database both the request path and the runner share. */
  readonly sql: Sql;
  /** Where Original_Files and Paper_Text bodies live (R2 on Workers, SQLite on Node). */
  readonly blobs: BlobStore;
  /** Settings: `process.env` on Node, the Worker's vars and secrets on Workers. */
  readonly env: RunnerEnv;
  /** `fetch` for the registry and open-access lookups; defaults to the global. */
  readonly fetch?: FetchLike;
  /** The clock the stages read; defaults to {@link systemClock}. */
  readonly clock?: Clock;
  /** Swappable for tests: overrides the default AI evidence extractor. */
  readonly extractor?: EvidenceExtractor;
  /** Swappable for tests: overrides the default OCR adapter. */
  readonly ocr?: OcrAdapter;
  /**
   * Per-minute AI request limiter shared with the `/api/ai` routes. Defaults
   * to an in-process limiter matching the Worker binding (10 a minute).
   */
  readonly limiter?: RateLimiter;
  /** Swappable for tests / E2E_MOCKS: overrides the LanguageModel builder for `ai.extract` and `ai.ocr`. */
  readonly buildModel?: AiEvidenceExtractorOptions['buildModel'];
}

/**
 * Build the {@link StageDeps} the Pipeline_Stages expect, identically for both
 * runtimes. The Library_Store is `createLibraryStore(sql, blobs)` — the same
 * construction `src/lib/app.ts` uses for the request path — so the runner's
 * store and the API's store are one store over one `Sql`. Wires the real AI
 * evidence extractor (`ai.extract`) into `extracting` and the real OCR adapter
 * (`ai.ocr`) into `processing` unless overridden.
 */
export function ingestionDeps(input: IngestionDepsInput): StageDeps {
  const fetchImpl: FetchLike = input.fetch ?? ((url, init) => fetch(url, init));
  const isProduction = input.env.NODE_ENV === 'production';
  const defaultPlan = isPlan(input.env.AI_DEFAULT_PLAN)
    ? input.env.AI_DEFAULT_PLAN
    : isProduction
      ? 'free'
      : 'pro';
  const aiStore = createSqlAiStore(input.sql);
  const aiEnv = readAiEnv(input.env);
  const keySecret = input.env.AI_KEY_SECRET || input.env.BETTER_AUTH_SECRET || 'root-development-only-secret';
  const limiter = input.limiter ?? createRateLimiter(10, 60_000);
  const extractor =
    input.extractor ??
    createAiEvidenceExtractor({
      aiStore,
      env: aiEnv,
      keySecret,
      defaultPlan,
      ...(input.buildModel ? { buildModel: input.buildModel } : {}),
    });
  const ocr =
    input.ocr ??
    createAiOcrAdapter({
      aiStore,
      env: aiEnv,
      keySecret,
      defaultPlan,
      limiter,
      ...(input.buildModel ? { buildModel: input.buildModel } : {}),
    });
  return {
    store: createLibraryStore(input.sql, input.blobs),
    blobs: input.blobs,
    registry: createScholarlyRegistry(readRegistryEnv(input.env), fetchImpl),
    index: createSearchIndex(input.sql),
    pdf: pdfAdapter,
    fetch: fetchImpl,
    clock: input.clock ?? systemClock,
    extractor,
    ocr,
  };
}

/* -------------------------------------------------------------------------- */
/* Owner resolution with the Researcher's real Plan                           */
/* -------------------------------------------------------------------------- */

/**
 * Resolve a job's owning Researcher from the Library_Store and their Plan from
 * the AI store, so a Pro Researcher's higher Library_Limit applies when a stage
 * gates a content entry (Requirements 1.9, 5.9). The store-only
 * {@link storeOwnerResolver} treats every owner as Free; this resolver is what
 * a runtime that has the AI store (both do) should use. A Researcher with no
 * recorded plan falls back to `defaultPlan`.
 */
export function aiPlanOwnerResolver(
  store: LibraryStore,
  ai: AiStore,
  defaultPlan: JobOwner['plan'] = 'free',
): JobOwnerResolver {
  return {
    async resolve(job: IngestionJob): Promise<JobOwner | null> {
      const userId = await store.jobOwner(job.id);
      if (userId === null) return null;
      const plan = (await ai.getPlan(userId)) ?? defaultPlan;
      return { userId, plan };
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Node: the in-process interval loop                                         */
/* -------------------------------------------------------------------------- */

/** How often the Node loop ticks the runner when it is idle. */
export const DEFAULT_LOOP_INTERVAL_MS = 3_000;

/** The env flag that turns the Node loop off (tests, dev, a dedicated runner). */
export const RUNNER_ENV_FLAG = 'INGESTION_RUNNER';

/**
 * Whether the Node loop should run for this environment. Off when
 * `INGESTION_RUNNER=off` (case-insensitive) and off under the test runner
 * (`NODE_ENV=test` or Vitest's `VITEST`), so unit and e2e runs never spin a
 * background loop. On otherwise.
 */
export function ingestionLoopEnabled(env: RunnerEnv): boolean {
  if ((env[RUNNER_ENV_FLAG] ?? '').trim().toLowerCase() === 'off') return false;
  if ((env.NODE_ENV ?? '').trim().toLowerCase() === 'test') return false;
  if (env.VITEST) return false;
  return true;
}

/** Options for {@link startIngestionLoop} beyond the deps. */
export interface IngestionLoopOptions {
  /** The runner instance id (the lease owner); a per-process uuid by default. */
  readonly owner?: string;
  /** How often to tick, in milliseconds; defaults to {@link DEFAULT_LOOP_INTERVAL_MS}. */
  readonly intervalMs?: number;
  /** Resolves a job's owner and Plan; defaults to the store-only resolver. */
  readonly ownerResolver?: JobOwnerResolver;
  /** Called with a bad tick's error so a host can log it; errors never stop the loop. */
  readonly onError?: (error: unknown) => void;
}

/** A started loop, with a way to stop it (used by tests and graceful shutdown). */
export interface IngestionLoop {
  /** The lease owner this loop ticks as. */
  readonly owner: string;
  /** Stop the loop; no further ticks start after this returns. */
  stop(): void;
}

/**
 * Start the in-process Node runner loop (decision D1, Requirement 4.1).
 *
 * A `setInterval` ticks {@link runTick} every {@link IngestionLoopOptions.intervalMs}.
 * The loop is careful in three ways the design calls for:
 *
 *  - **No overlap.** A guard skips a scheduled tick while the previous tick is
 *    still running, so a slow stage never has two ticks of the same process
 *    racing. (The store's lease already stops *different* processes from
 *    double-claiming; this guard stops *this* process from starting a second
 *    tick on top of its own.)
 *  - **Errors never kill the loop.** A thrown tick is caught, handed to
 *    `onError` (for logging) and swallowed, so one bad tick cannot stop every
 *    later job from running. `runTick` already turns a stage failure into a
 *    `failed` job rather than a throw, so a throw here is an unexpected
 *    infrastructure error, not a job failure.
 *  - **Stable owner per process.** The lease owner defaults to a per-process
 *    uuid, so `sweepStalled` can tell this process's leases from another's.
 *
 * Returns an {@link IngestionLoop} whose `stop()` clears the interval. The
 * interval is `unref`'d so it never keeps a process alive on its own.
 *
 * The caller decides whether to start the loop at all — on Node that is
 * `server.ts`, gated by {@link ingestionLoopEnabled} so tests and
 * `INGESTION_RUNNER=off` runs never start it.
 */
export function startIngestionLoop(
  deps: StageDeps,
  options: IngestionLoopOptions = {},
): IngestionLoop {
  const owner = options.owner ?? randomUUID();
  const intervalMs = options.intervalMs ?? DEFAULT_LOOP_INTERVAL_MS;
  const tickOptions: RunTickOptions = {
    owner,
    ...(options.ownerResolver ? { ownerResolver: options.ownerResolver } : {}),
  };

  let running = false;
  const tick = async (): Promise<void> => {
    // Skip if the previous tick is still running: never overlap this process's
    // own ticks.
    if (running) return;
    running = true;
    try {
      await runTick(deps, tickOptions);
    } catch (error) {
      // A bad tick must never stop the loop; log it and carry on.
      options.onError?.(error);
    } finally {
      running = false;
    }
  };

  const handle = setInterval(() => {
    void tick();
  }, intervalMs);
  // Don't let the loop alone keep the process alive.
  handle.unref?.();

  return {
    owner,
    stop() {
      clearInterval(handle);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Workers: run ticks until idle within a time budget                         */
/* -------------------------------------------------------------------------- */

/** The default wall-clock budget a `scheduled` invocation spends running ticks. */
export const DEFAULT_TICK_BUDGET_MS = 60_000;

/** The most ticks one `scheduled` invocation runs, a backstop on the budget. */
export const DEFAULT_MAX_TICKS = 50;

/** Options for {@link runUntilIdle}. */
export interface RunUntilIdleOptions extends RunTickOptions {
  /** The wall-clock budget in ms; defaults to {@link DEFAULT_TICK_BUDGET_MS}. */
  readonly budgetMs?: number;
  /** The most ticks to run; defaults to {@link DEFAULT_MAX_TICKS}. */
  readonly maxTicks?: number;
  /** A monotonic clock in ms for the budget; defaults to `Date.now`. */
  readonly nowMs?: () => number;
}

/** What {@link runUntilIdle} did across its ticks. */
export interface RunUntilIdleResult {
  /** How many ticks ran. */
  readonly ticks: number;
  /** How many of those claimed and finished a job (the rest were idle). */
  readonly jobsRun: number;
}

/**
 * Drive the runner until no job is claimable or the time budget ends — the body
 * of the Worker `scheduled`/`ctx.waitUntil` handler (decision D1). A single
 * `scheduled` invocation keeps ticking so a backlog of queued jobs drains in
 * one Cron run rather than one job per minute, while the budget and tick cap
 * keep it inside the Worker's wall-clock limit. Each tick is bounded (one
 * stage's work per claimed job progression) and persists progress, so stopping
 * at the budget never loses work: the next Cron run resumes.
 *
 * Stops when a tick returns `idle` (nothing left to claim), the elapsed time
 * reaches `budgetMs`, or `maxTicks` ticks have run. A thrown tick propagates to
 * the caller (the Worker handler logs it); unlike the Node loop this is a
 * single invocation, so there is no loop to protect.
 */
export async function runUntilIdle(
  deps: StageDeps,
  options: RunUntilIdleOptions,
): Promise<RunUntilIdleResult> {
  const budgetMs = options.budgetMs ?? DEFAULT_TICK_BUDGET_MS;
  const maxTicks = options.maxTicks ?? DEFAULT_MAX_TICKS;
  const nowMs = options.nowMs ?? (() => Date.now());
  const tickOptions: RunTickOptions = {
    owner: options.owner,
    ...(options.leaseMs !== undefined ? { leaseMs: options.leaseMs } : {}),
    ...(options.ownerResolver ? { ownerResolver: options.ownerResolver } : {}),
  };

  const start = nowMs();
  let ticks = 0;
  let jobsRun = 0;
  while (ticks < maxTicks && nowMs() - start < budgetMs) {
    const result: TickResult = await runTick(deps, tickOptions);
    ticks += 1;
    if (result.kind === 'idle') break;
    jobsRun += 1;
  }
  return { ticks, jobsRun };
}

/** Re-exported for a runtime that wants the store-only resolver explicitly. */
export { storeOwnerResolver };
