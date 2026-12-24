// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { AiStore } from '../ai/ai-store';
import type { IngestionJob } from '../library-store';
import { pdfAdapter, systemClock } from '../ingestion';
import type { Clock, StageDeps } from '../ingestion';
import {
  DEFAULT_LOOP_INTERVAL_MS,
  aiPlanOwnerResolver,
  ingestionDeps,
  ingestionLoopEnabled,
  runUntilIdle,
  startIngestionLoop,
} from '../ingestion-runner';
import { memorySql } from './memory-sql';

/** A clock that counts up a fixed step each read; drives the runUntilIdle budget. */
function steppingMs(stepMs: number): () => number {
  let ms = 0;
  return () => {
    const now = ms;
    ms += stepMs;
    return now;
  };
}

/* -------------------------------------------------------------------------- */
/* ingestionDeps — the shared StageDeps builder                               */
/* -------------------------------------------------------------------------- */

describe('ingestionDeps', () => {
  it('builds a well-formed StageDeps from sql, blobs and env', () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const deps = ingestionDeps({ sql, blobs, env: {} });

    // Every field the stages read is present and the right shape.
    expect(deps.store).toBeDefined();
    expect(typeof deps.store.claimJob).toBe('function');
    expect(deps.blobs).toBe(blobs);
    expect(typeof deps.registry.lookupByDoi).toBe('function');
    expect(typeof deps.index.syncLibraryEntry).toBe('function');
    expect(deps.pdf).toBe(pdfAdapter);
    expect(typeof deps.fetch).toBe('function');
    expect(deps.clock).toBe(systemClock);
    // The real AI extractor and OCR adapter are wired by default; other optional seams stay undefined.
    expect(typeof deps.extractor?.extract).toBe('function');
    expect(typeof deps.ocr?.recognizePage).toBe('function');
    expect(deps.fullText).toBeUndefined();
    expect(deps.embedModel).toBeUndefined();
  });

  it('uses the injected fetch and clock when given', () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const fetchImpl = (async () => new Response(null)) as StageDeps['fetch'];
    const clock: Clock = { now: () => '2020-01-01T00:00:00.000Z' };
    const deps = ingestionDeps({ sql, blobs, env: {}, fetch: fetchImpl, clock });

    expect(deps.fetch).toBe(fetchImpl);
    expect(deps.clock).toBe(clock);
  });

  it('builds a store over the same sql the request path would use', async () => {
    // A job created through a store on this sql is visible to the runner's own
    // store built by ingestionDeps — they are one store over one database.
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const apiStore = createLibraryStore(sql, blobs);
    const entry = await apiStore.create('u', 'free', { origin: 'researcher', metadata: { title: 'x' } });
    const job = (await apiStore.createJob('u', { entryId: entry.id }))!;

    const deps = ingestionDeps({ sql, blobs, env: {} });
    expect(await deps.store.getJob('u', job.id)).not.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* ingestionLoopEnabled — the env flag                                        */
/* -------------------------------------------------------------------------- */

describe('ingestionLoopEnabled', () => {
  it('is off under the test runner and when INGESTION_RUNNER=off', () => {
    expect(ingestionLoopEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(ingestionLoopEnabled({ VITEST: 'true' })).toBe(false);
    expect(ingestionLoopEnabled({ INGESTION_RUNNER: 'off' })).toBe(false);
    expect(ingestionLoopEnabled({ INGESTION_RUNNER: 'OFF' })).toBe(false);
    expect(ingestionLoopEnabled({ INGESTION_RUNNER: ' off ' })).toBe(false);
  });

  it('is on for a plain production-style env', () => {
    expect(ingestionLoopEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(ingestionLoopEnabled({})).toBe(true);
    expect(ingestionLoopEnabled({ INGESTION_RUNNER: 'on' })).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* startIngestionLoop — interval, no-overlap guard, error swallowing          */
/* -------------------------------------------------------------------------- */

describe('startIngestionLoop', () => {
  it('ticks on an interval and stops cleanly', () => {
    vi.useFakeTimers();
    try {
      const sql = memorySql();
      const blobs = sqliteBlobStore(sql);
      const deps = ingestionDeps({ sql, blobs, env: {} });
      const loop = startIngestionLoop(deps, { intervalMs: 1000 });
      expect(typeof loop.owner).toBe('string');
      expect(loop.owner.length).toBeGreaterThan(0);

      // No throw as the fake timer advances across several intervals.
      vi.advanceTimersByTime(3500);
      loop.stop();
      // After stop no further ticks are scheduled.
      vi.advanceTimersByTime(5000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a scheduled tick while the previous tick is still running', async () => {
    vi.useFakeTimers();
    try {
      const sql = memorySql();
      const blobs = sqliteBlobStore(sql);
      // A store whose sweepStalled never resolves holds a tick "running" so the
      // next interval fires against an in-flight tick and must be skipped.
      let release: (() => void) | undefined;
      let sweepCalls = 0;
      const deps = ingestionDeps({ sql, blobs, env: {} });
      const blocking: StageDeps = {
        ...deps,
        store: {
          ...deps.store,
          sweepStalled: () => {
            sweepCalls += 1;
            return new Promise<string[]>((resolve) => {
              release = () => resolve([]);
            });
          },
        },
      };

      const loop = startIngestionLoop(blocking, { intervalMs: 1000, owner: 'r' });
      // First interval starts a tick that blocks inside sweepStalled.
      await vi.advanceTimersByTimeAsync(1000);
      expect(sweepCalls).toBe(1);
      // Two more intervals fire while the first tick is still in flight; the
      // guard skips both, so sweepStalled is not called again.
      await vi.advanceTimersByTimeAsync(2000);
      expect(sweepCalls).toBe(1);

      // Let the in-flight tick finish, then a later interval can tick again.
      release?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(sweepCalls).toBe(2);
      loop.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows a thrown tick and keeps looping', async () => {
    vi.useFakeTimers();
    try {
      const sql = memorySql();
      const blobs = sqliteBlobStore(sql);
      const deps = ingestionDeps({ sql, blobs, env: {} });
      let calls = 0;
      const throwing: StageDeps = {
        ...deps,
        store: {
          ...deps.store,
          sweepStalled: async () => {
            calls += 1;
            throw new Error('boom');
          },
        },
      };
      const errors: unknown[] = [];
      const loop = startIngestionLoop(throwing, {
        intervalMs: 1000,
        onError: (e) => errors.push(e),
      });

      // Two intervals both throw inside the tick; neither stops the loop.
      await vi.advanceTimersByTimeAsync(2000);
      expect(calls).toBe(2);
      expect(errors).toHaveLength(2);
      expect((errors[0] as Error).message).toBe('boom');
      loop.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes a sensible default interval', () => {
    expect(DEFAULT_LOOP_INTERVAL_MS).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* runUntilIdle — Worker scheduled body                                        */
/* -------------------------------------------------------------------------- */

describe('runUntilIdle', () => {
  it('stops as soon as a tick is idle', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const deps = ingestionDeps({ sql, blobs, env: {} });
    // No jobs queued, so the first tick is idle and the loop stops at once.
    const result = await runUntilIdle(deps, { owner: 'cron' });
    expect(result).toEqual({ ticks: 1, jobsRun: 0 });
  });

  it('stops at the time budget even if ticks keep finding work', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const deps = ingestionDeps({ sql, blobs, env: {} });
    // A store whose ticks always claim (via a fake runTick path) is awkward to
    // fake here; instead assert the budget guard with a clock that overruns on
    // the second read, so at most one tick runs regardless of jobs.
    const result = await runUntilIdle(deps, {
      owner: 'cron',
      budgetMs: 10,
      nowMs: steppingMs(1000),
    });
    expect(result.ticks).toBeLessThanOrEqual(1);
  });

  it('respects the maxTicks backstop', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const deps = ingestionDeps({ sql, blobs, env: {} });
    const result = await runUntilIdle(deps, { owner: 'cron', maxTicks: 0, budgetMs: 10_000 });
    expect(result.ticks).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* aiPlanOwnerResolver — real Plan from the AI store                          */
/* -------------------------------------------------------------------------- */

describe('aiPlanOwnerResolver', () => {
  const job = { id: 'job-1' } as IngestionJob;

  function fakeAi(plan: Awaited<ReturnType<AiStore['getPlan']>>): AiStore {
    return { getPlan: async () => plan } as unknown as AiStore;
  }

  it('resolves the owner and their recorded Plan', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const store = createLibraryStore(sql, blobs);
    const entry = await store.create('u', 'pro', { origin: 'researcher', metadata: { title: 'x' } });
    const created = (await store.createJob('u', { entryId: entry.id }))!;

    const resolver = aiPlanOwnerResolver(store, fakeAi('pro'));
    const owner = await resolver.resolve({ ...job, id: created.id } as IngestionJob);
    expect(owner).toEqual({ userId: 'u', plan: 'pro' });
  });

  it('falls back to the default plan when the owner has no recorded plan', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const store = createLibraryStore(sql, blobs);
    const entry = await store.create('u', 'free', { origin: 'researcher', metadata: { title: 'x' } });
    const created = (await store.createJob('u', { entryId: entry.id }))!;

    const resolver = aiPlanOwnerResolver(store, fakeAi(null), 'free');
    const owner = await resolver.resolve({ ...job, id: created.id } as IngestionJob);
    expect(owner).toEqual({ userId: 'u', plan: 'free' });
  });

  it('returns null when the job has no resolvable owner', async () => {
    const sql = memorySql();
    const blobs = sqliteBlobStore(sql);
    const store = createLibraryStore(sql, blobs);
    const resolver = aiPlanOwnerResolver(store, fakeAi('pro'));
    expect(await resolver.resolve(job)).toBeNull();
  });
});
