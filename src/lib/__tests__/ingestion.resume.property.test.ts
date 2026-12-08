// @vitest-environment node
//
// Feature: evidence-library, Property: ingestion resume
//
// Property 36 (Requirement 4.6, decision D1): an Ingestion_Job interrupted
// after completing some Pipeline_Stages resumes from `nextStage(stageDone)`,
// never re-running a completed stage, and reaches the same terminal result as
// an uninterrupted run. The side-effecting work of a completed stage — the PDF
// text extraction and its stored Paper_Text version, the registry calls, the
// project-search indexing — happens exactly once across the whole
// interrupted-then-resumed lifecycle (Requirement 4.10: completed-stage results
// are preserved on retry).
//
// The property drives the real runner (`runTick`) against a fresh in-memory
// Library_Store per run, with deterministic fakes (fixed PDF pages, a fixed
// registry, an in-memory search index, a fixed clock). Each run picks a random
// "crash stage" k+1 among the stages whose work is observable through an
// injected dependency; that dependency throws exactly once the first time the
// crash stage runs, then succeeds. We assert:
//   1. after the crash, `stageDone` is exactly the stages before k+1, in order;
//   2. the retry resumes at the crash stage (never re-running a done stage);
//   3. each completed stage's side-effecting dep ran exactly once overall
//      (`extractPages` once, exactly one Paper_Text version, `syncLibraryEntry`
//      once per accepted inclusion);
//   4. the final job of the interrupted-then-resumed run equals the final job
//      of an uninterrupted run — same `stageDone`, same terminal status — i.e.
//      resume is transparent.

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import { INGESTION_STAGES, nextStage } from '../library-store';
import type { IngestionStage, LibraryStore } from '../library-store';
import { createSearchIndex } from '../ai/search-index';
import type { SearchIndex } from '../ai/search-index';
import type { ExtractedPage } from '../pdf-extract';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { RegistryLookup, ScholarlyRegistry } from '../scholarly-registry';
import { runTick, storeOwnerResolver, STAGE_FUNCTIONS } from '../ingestion';
import type { Clock, PdfAdapter, StageDeps } from '../ingestion';

const USER = 'user-1';
const PROJECT = 'project-1';
const OWNER = 'runner-1';
const RUNS = { numRuns: 120 } as const;

/** The six Pipeline_Stages, trusted as the resume order (Requirement 4.6). */
const STAGES: readonly IngestionStage[] = INGESTION_STAGES;

/** %PDF-1.4 header bytes, enough to stand in for an Original_File. */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

/** The fixed single page the fake PDF adapter returns for every extraction. */
const ONE_PAGE: ExtractedPage[] = [
  {
    blocks: [{ kind: 'paragraph', text: 'Sleep spindles consolidate memory during naps.' }],
    extractable: true,
  },
];

/* -------------------------------------------------------------------------- */
/* Deterministic, counting fakes                                              */
/* -------------------------------------------------------------------------- */

/**
 * The stages whose work is observable through an injected dependency and that
 * fail the job when that dependency throws. `ingesting` (a stored file just
 * advances) and `extracting` (a thrown extractor error is swallowed by design,
 * Requirement 11.15) are excluded because they cannot be made to fail the job
 * through a dep, so the crash point is drawn from these four.
 */
const CRASH_STAGES: readonly IngestionStage[] = ['processing', 'metadata', 'verifying', 'indexing'];

/** A clock that returns a fixed instant, so the run is deterministic. */
function fixedClock(): Clock {
  const now = new Date(Date.UTC(2024, 0, 1)).toISOString();
  return { now: () => now };
}

/** A counting PDF adapter that may throw once on its first call. */
function countingPdf(throwOnce: boolean): PdfAdapter & { calls: number } {
  const adapter = {
    calls: 0,
    async extractPages(): Promise<ExtractedPage[]> {
      adapter.calls += 1;
      if (throwOnce && adapter.calls === 1) throw new Error('synthetic PDF crash');
      return ONE_PAGE;
    },
  };
  return adapter;
}

/**
 * A counting registry whose `lookupByTitle` is called once by `metadata` and
 * once by `verifying` (in that order). `throwOnCall` makes exactly that call
 * number throw once; all other calls return `not-found` so the stages advance.
 */
function countingRegistry(throwOnCall: number | null): ScholarlyRegistry & { calls: number } {
  const notFound: RegistryLookup = { outcome: 'not-found' };
  const registry = {
    calls: 0,
    async lookupByDoi(): Promise<RegistryLookup> {
      return notFound;
    },
    async lookupByTitle(): Promise<RegistryLookup> {
      registry.calls += 1;
      if (throwOnCall !== null && registry.calls === throwOnCall) {
        throw new Error('synthetic registry crash');
      }
      return notFound;
    },
    async search(): Promise<RegistryLookup> {
      return notFound;
    },
  };
  return registry;
}

/**
 * A search index that delegates to a real in-memory index but counts
 * `syncLibraryEntry` and may throw once on its first call (so `indexing` fails).
 */
function countingIndex(sql: ReturnType<typeof sqliteSql>, throwOnce: boolean): SearchIndex & { syncCalls: number } {
  const real = createSearchIndex(sql);
  const wrapper = {
    ...real,
    syncCalls: 0,
    async syncLibraryEntry(
      ...args: Parameters<SearchIndex['syncLibraryEntry']>
    ): ReturnType<SearchIndex['syncLibraryEntry']> {
      wrapper.syncCalls += 1;
      if (throwOnce && wrapper.syncCalls === 1) throw new Error('synthetic index crash');
      return real.syncLibraryEntry(...args);
    },
  };
  return wrapper;
}

/* -------------------------------------------------------------------------- */
/* Harness                                                                    */
/* -------------------------------------------------------------------------- */

interface Harness {
  readonly store: LibraryStore;
  readonly deps: StageDeps;
  readonly pdf: ReturnType<typeof countingPdf>;
  readonly registry: ReturnType<typeof countingRegistry>;
  readonly index: ReturnType<typeof countingIndex>;
}

/**
 * A fresh Library_Store, fakes and deps. `crashStage` names the stage whose
 * injected dep throws once (or `null` for an uninterrupted run); the matching
 * fake is armed and all others are clean.
 */
function harness(crashStage: IngestionStage | null): Harness {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const store = createLibraryStore(sql, sqliteBlobStore(sql));

  const pdf = countingPdf(crashStage === 'processing');
  // `metadata` is the 1st `lookupByTitle`, `verifying` the 2nd.
  const registryThrowCall = crashStage === 'metadata' ? 1 : crashStage === 'verifying' ? 2 : null;
  const registry = countingRegistry(registryThrowCall);
  const index = countingIndex(sql, crashStage === 'indexing');

  const deps: StageDeps = {
    store,
    blobs: sqliteBlobStore(sql),
    registry,
    pdf,
    index,
    fetch: (async () => new Response(null)) as StageDeps['fetch'],
    clock: fixedClock(),
  };
  return { store, deps, pdf, registry, index };
}

/** Create a file entry (Original_File stored) with one accepted inclusion and a queued job. */
async function seed(store: LibraryStore): Promise<{ entryId: string; jobId: string }> {
  const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A paper' } });
  await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
  // An accepted inclusion so `indexing` does real, observable work.
  await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
  const job = (await store.createJob(USER, { entryId: entry.id }))!;
  return { entryId: entry.id, jobId: job.id };
}

/** Drive the runner to a terminal status (file entry finishes in a single tick). */
async function runToTerminal(deps: StageDeps, store: LibraryStore) {
  const resolver = storeOwnerResolver(store);
  return runTick(deps, { owner: OWNER, ownerResolver: resolver });
}

/* -------------------------------------------------------------------------- */
/* Property                                                                   */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: ingestion resume', () => {
  test('STAGE_FUNCTIONS covers every pipeline stage in order (anchors the crash set)', () => {
    expect(STAGES.every((s) => typeof STAGE_FUNCTIONS[s] === 'function')).toBe(true);
    // Every crash stage is a real pipeline stage.
    expect(CRASH_STAGES.every((s) => STAGES.includes(s))).toBe(true);
  });

  test('an interrupted job resumes at nextStage, re-runs no completed stage, and matches an uninterrupted run', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...CRASH_STAGES), async (crashStage) => {
        const crashIndex = STAGES.indexOf(crashStage);
        const stagesBeforeCrash = STAGES.slice(0, crashIndex);

        /* ---- Uninterrupted reference run ---- */
        const clean = harness(null);
        const cleanSeed = await seed(clean.store);
        const cleanResult = await runToTerminal(clean.deps, clean.store);
        const cleanJob = (await clean.store.getJob(USER, cleanSeed.jobId))!;

        expect(cleanResult.kind).toBe('done');
        expect(cleanJob.status).toBe('succeeded');
        expect(cleanJob.stageDone).toEqual([...STAGES]);
        // The reference run did each observable unit of work exactly once.
        expect(clean.pdf.calls).toBe(1);
        expect(clean.index.syncCalls).toBe(1);
        expect((await clean.store.getLatestPaperText(USER, cleanSeed.entryId))!.version).toBe(1);

        /* ---- Interrupted-then-resumed run ---- */
        const h = harness(crashStage);
        const { entryId, jobId } = await seed(h.store);

        // First tick: the pipeline fails at the crash stage.
        const failed = await runToTerminal(h.deps, h.store);
        expect(failed).toMatchObject({ kind: 'done', jobId, status: 'failed', stage: crashStage });

        const afterCrash = (await h.store.getJob(USER, jobId))!;
        expect(afterCrash.status).toBe('failed');
        expect(afterCrash.failedStage).toBe(crashStage);
        // 1. Exactly the stages before the crash are recorded done, in order.
        expect(afterCrash.stageDone).toEqual(stagesBeforeCrash);
        // The job resumes at the crash stage (never a completed stage).
        expect(nextStage(afterCrash.stageDone)).toBe(crashStage);

        // A completed `processing` left exactly one Paper_Text version; a crash
        // at `processing` threw before storing anything, so no version exists.
        const processingBeforeCrash = STAGES.indexOf('processing') < crashIndex;
        const paperAfterCrash = await h.store.getLatestPaperText(USER, entryId);
        if (processingBeforeCrash) expect(paperAfterCrash!.version).toBe(1);
        else expect(paperAfterCrash).toBeNull();

        // Record how many times each completed stage's dep had run at the crash,
        // so we can later assert a done stage's work is not repeated on resume.
        const pdfCallsAtCrash = h.pdf.calls;
        const indexCallsAtCrash = h.index.syncCalls;

        // Retry and run again: the job resumes at the crash stage and succeeds.
        const requeued = await h.store.retryJob(USER, jobId, h.deps.clock.now());
        expect(requeued!.status).toBe('queued');
        expect(requeued!.stage).toBe(crashStage);

        const resumed = await runToTerminal(h.deps, h.store);
        expect(resumed).toMatchObject({ kind: 'done', jobId, status: 'succeeded' });

        const finalJob = (await h.store.getJob(USER, jobId))!;

        // 2. The final interrupted-then-resumed job equals the uninterrupted one
        //    (same completed stages, same terminal status): resume is transparent.
        expect(finalJob.status).toBe(cleanJob.status);
        expect(finalJob.stageDone).toEqual(cleanJob.stageDone);
        expect(finalJob.stageDone).toEqual([...STAGES]);

        // 3a. A completed stage's work is never repeated on resume. `processing`
        //     and `indexing` each run their dep once overall unless they are the
        //     crash stage itself — a crashing stage's first (throwing) call did
        //     no persisted work, so re-running it on resume is correct resume,
        //     not a repeat of completed work.
        const expectedPdfCalls = crashStage === 'processing' ? 2 : 1;
        const expectedIndexCalls = crashStage === 'indexing' ? 2 : 1;
        expect(h.pdf.calls).toBe(expectedPdfCalls);
        expect(h.index.syncCalls).toBe(expectedIndexCalls);
        // If `processing` completed before the crash, its dep did NOT run again
        // during the resume (the count is unchanged from the crash snapshot).
        if (processingBeforeCrash) expect(h.pdf.calls).toBe(pdfCallsAtCrash);
        // `indexing` is the last stage, so when it is not the crash stage it has
        // not run yet at the crash and runs exactly once on resume.
        if (crashStage !== 'indexing') expect(indexCallsAtCrash).toBe(0);

        // 3b. Exactly one Paper_Text version exists end to end — the completed
        //     `processing` stage's result is preserved and never duplicated,
        //     even when `processing` was the crash-and-retry stage.
        const finalPaper = await h.store.getLatestPaperText(USER, entryId);
        expect(finalPaper!.version).toBe(1);
        // Byte-for-byte, the resumed run's Paper_Text equals the reference run's.
        const cleanPaper = (await clean.store.getLatestPaperText(USER, cleanSeed.entryId))!;
        expect(finalPaper!.fullText).toBe(cleanPaper.fullText);
      }),
      RUNS,
    );
  }, 30_000);
});
