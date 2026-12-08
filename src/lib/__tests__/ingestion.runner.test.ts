// @vitest-environment node
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { LibraryStore } from '../library-store';
import { createSearchIndex } from '../ai/search-index';
import type { ExtractedPage } from '../pdf-extract';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';
import type { RegistryLookup, ScholarlyRegistry } from '../scholarly-registry';
import {
  runTick,
  LEASE_MS,
  storeOwnerResolver,
  StageError,
} from '../ingestion';
import type {
  Clock,
  FullTextFetcher,
  PdfAdapter,
  StageDeps,
  StageFn,
  JobOwnerResolver,
} from '../ingestion';
import * as ingestion from '../ingestion';

const USER = 'user-1';

/** A registry whose answers are fixed per call kind. */
function fakeRegistry(): ScholarlyRegistry {
  const notFound: RegistryLookup = { outcome: 'not-found' };
  return {
    lookupByDoi: async () => notFound,
    lookupByTitle: async () => notFound,
    search: async () => notFound,
  };
}

/** A PDF adapter returning fixed pages. */
function fakePdf(pages: ExtractedPage[]): PdfAdapter {
  return { extractPages: async () => pages };
}

/** A clock whose "now" the test can advance. */
function mutableClock(startMs = Date.UTC(2024, 0, 1)): Clock & { advance(ms: number): void } {
  let ms = startMs;
  return {
    now: () => new Date(ms).toISOString(),
    advance: (by: number) => {
      ms += by;
    },
  };
}

const onePage: ExtractedPage[] = [
  { blocks: [{ kind: 'paragraph', text: 'Sleep spindles consolidate memory during naps.' }], extractable: true },
];

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4

function setup(overrides: Partial<StageDeps> = {}): {
  sql: Sql;
  store: LibraryStore;
  deps: StageDeps;
  clock: Clock & { advance(ms: number): void };
  resolver: JobOwnerResolver;
} {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const store = createLibraryStore(sql, sqliteBlobStore(sql));
  const clock = mutableClock();
  const deps: StageDeps = {
    store,
    blobs: sqliteBlobStore(sql),
    registry: fakeRegistry(),
    pdf: fakePdf(onePage),
    index: createSearchIndex(sql),
    fetch: (async () => new Response(null)) as StageDeps['fetch'],
    clock,
    ...overrides,
  };
  return { sql, store, deps, clock, resolver: storeOwnerResolver(store) };
}

describe('runTick', () => {
  it('returns idle when no job is runnable', async () => {
    const { deps, resolver } = setup();
    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(result).toEqual({ kind: 'idle', swept: [] });
  });

  it('drives a file entry through every stage to succeeded in one tick', async () => {
    const { store, deps, resolver } = setup();
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded', stage: 'indexing' });

    const finished = await store.getJob(USER, job.id);
    expect(finished!.status).toBe('succeeded');
    expect(finished!.stageDone).toEqual([
      'ingesting',
      'processing',
      'metadata',
      'verifying',
      'extracting',
      'indexing',
    ]);
    // The Paper_Text a completed stage produced is present and untouched.
    expect((await store.getLatestPaperText(USER, entry.id))!.version).toBe(1);
  });

  it('resumes a retried job from nextStage without re-running completed stages', async () => {
    // Fail at `processing` first, then make the PDF adapter succeed and retry;
    // `ingesting` (already done) must not run again.
    let extractCalls = 0;
    const flakyPdf: PdfAdapter = {
      extractPages: async () => {
        extractCalls += 1;
        if (extractCalls === 1) throw new StageError('processing', 'bad file');
        return onePage;
      },
    };
    const { store, deps, resolver } = setup({ pdf: flakyPdf });
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    const failed = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(failed).toMatchObject({ kind: 'done', status: 'failed', stage: 'processing' });
    expect((await store.getJob(USER, job.id))!.stageDone).toEqual(['ingesting']);

    await store.retryJob(USER, job.id, deps.clock.now());
    const retried = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(retried).toMatchObject({ kind: 'done', status: 'succeeded' });
    // `ingesting` ran once overall (before the first failure); the retry started
    // at `processing`.
    expect((await store.getJob(USER, job.id))!.stageDone).toHaveLength(6);
  });

  it('completes a metadata-only entry early via the succeed outcome', async () => {
    // A DOI entry with no open full text goes metadata-only at `ingesting`.
    const noFile: FullTextFetcher = { fetch: async () => null };
    const { store, deps, resolver } = setup({ fullText: noFile });
    const entry = await store.create(USER, 'free', {
      origin: 'researcher',
      metadata: { title: 'A paper', doi: '10.1/x' },
    });
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded' });

    const finished = await store.getJob(USER, job.id);
    expect(finished!.status).toBe('succeeded');
    // Every stage is marked done even though only `ingesting` ran.
    expect(finished!.stageDone).toHaveLength(6);
    expect((await store.get(USER, entry.id))!.contentState).toBe('metadata-only');
  });

  it('fails the job (not the tick) when a stage throws a StageError', async () => {
    const badPdf: PdfAdapter = {
      extractPages: async () => {
        throw new StageError('processing', 'That file could not be processed as a PDF.');
      },
    };
    const { store, deps, resolver } = setup({ pdf: badPdf });
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    // One tick runs `ingesting` (advance) then `processing`, which fails.
    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });

    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'failed', stage: 'processing' });
    const failed = await store.getJob(USER, job.id);
    expect(failed!.status).toBe('failed');
    expect(failed!.failedStage).toBe('processing');
    expect(failed!.reason).toBe('That file could not be processed as a PDF.');
    // The completed `ingesting` stage's result is kept for a later retry.
    expect(failed!.stageDone).toContain('ingesting');
    expect((await store.get(USER, entry.id))!.contentState).toBe('failed');
  });

  it('catches an unexpected (non-StageError) throw and fails the job without escaping the tick', async () => {
    // A registry that throws a plain Error during the `metadata` stage.
    const registry: ScholarlyRegistry = {
      lookupByDoi: async () => {
        throw new Error('registry exploded');
      },
      lookupByTitle: async () => ({ outcome: 'not-found' }),
      search: async () => ({ outcome: 'not-found' }),
    };
    const { store, deps, resolver } = setup({ registry });
    const entry = await store.create(USER, 'free', {
      origin: 'researcher',
      metadata: { title: 'A paper', doi: '10.1/x' },
    });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    // The tick drives ingesting → processing → metadata (which throws).
    const result = await runTick(deps, { owner: 'r', ownerResolver: resolver });

    expect(result).toMatchObject({ kind: 'done', status: 'failed', stage: 'metadata' });
    const failed = await store.getJob(USER, job.id);
    expect(failed!.status).toBe('failed');
    expect(failed!.reason).toBe('registry exploded');
    // Earlier stages' results survive the failure.
    expect(failed!.stageDone).toEqual(['ingesting', 'processing']);
  });

  it('two concurrent ticks never both drive the same job', async () => {
    const { store, deps, resolver } = setup();
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    // Two runners tick against the one job. Only one may claim it; the other
    // finds nothing runnable and returns idle.
    const [a, b] = await Promise.all([
      runTick(deps, { owner: 'runner-a', ownerResolver: resolver }),
      runTick(deps, { owner: 'runner-b', ownerResolver: resolver }),
    ]);
    const kinds = [a.kind, b.kind].sort();
    expect(kinds).toEqual(['done', 'idle']);
    // Exactly one run finished the job; it is succeeded once.
    expect((await store.getJob(USER, job.id))!.status).toBe('succeeded');
  });

  it('sweeps a stalled job to failed "interrupted" before claiming', async () => {
    const { store, deps, clock, resolver } = setup();
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    // A different runner claims the job and then stops (its stage never finishes).
    await store.claimJob('dead-runner', clock.now(), LEASE_MS);
    // Advance past the 15-minute stall window and the lease.
    clock.advance(16 * 60 * 1000);

    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: resolver });
    expect(result.kind).toBe('idle');
    expect(result.swept).toContain(job.id);
    const swept = await store.getJob(USER, job.id);
    expect(swept!.status).toBe('failed');
    expect(swept!.reason).toBe('interrupted');
  });

  it('fails a job whose owner cannot be resolved rather than running a stage', async () => {
    const { store, deps } = setup();
    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await store.createJob(USER, { entryId: entry.id }))!;
    const nullResolver: JobOwnerResolver = { resolve: async () => null };

    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: nullResolver });
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'failed' });
    expect((await store.getJob(USER, job.id))!.status).toBe('failed');
  });

  // Keep a reference to the stage registry so a future stub-based test can use
  // it; the type is exported for the runtime wiring in task 6.10.
  it('exposes STAGE_FUNCTIONS for every pipeline stage', () => {
    const fns: Record<string, StageFn> = ingestion.STAGE_FUNCTIONS;
    expect(Object.keys(fns).sort()).toEqual(
      ['extracting', 'indexing', 'ingesting', 'metadata', 'processing', 'verifying'],
    );
  });
});
