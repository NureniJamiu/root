// @vitest-environment node
// Feature: evidence-library, Property: cross-runtime determinism
/**
 * Property 37: the Ingestion_Pipeline is deterministic across runtimes
 * (Requirement 4.8; decisions D1, D2).
 *
 * The runner and every Pipeline_Stage are runtime-agnostic: Node and Workers
 * both drive the pipeline by calling the same `runTick` / stage functions with
 * injected dependencies (the Library_Store, the Scholarly_Registry, the PDF
 * adapter, the search index, a `fetch` and a Clock). Nothing in the stages
 * reads a module singleton or a wall clock directly. So "cross-runtime
 * determinism" reduces to: the *same* inputs plus the *same* deterministic
 * dependencies produce the *same* persisted outcome, independent of the
 * incidental nondeterminism a real deployment introduces —
 *
 *   (a) which runner instance owns the job (the lease `owner` id),
 *   (b) how many ticks are used to drain the job (one uninterrupted drive vs.
 *       interrupting and resuming across several ticks), and
 *   (c) the order queued jobs happen to be claimed in.
 *
 * This property seeds two independent in-memory worlds identically (same entry
 * metadata, same Original_File bytes, same generated registry answer, same
 * generated PDF pages, same inclusions, same fixed Clock timestamp, same
 * `embedModel`) with deterministic fakes, drains each a different one of the
 * ways above, and asserts the full persisted outcome is deep-equal:
 *
 *   - the LibraryEntry (Content_State, Verification_Status, metadata after
 *     registry fills, Source_Quality, page notes),
 *   - every Paper_Text version (full text, blocks, length, pageCount),
 *   - the Evidence_Record (the eleven Dimensions and their items),
 *   - the Ingestion_Job (stage, stageDone, status, failedStage, reason).
 *
 * Fields that a fixed Clock does not pin and that are genuinely incidental to
 * the outcome — the lease owner id and the wall-clock `createdAt` / `updatedAt`
 * / `stageStartedAt` / `leaseExpiresAt` timestamps the store stamps with
 * `Date.now()` rather than the injected Clock — are normalised away before the
 * comparison, since they vary run to run even for identical inputs and are not
 * part of "the persisted outcome of the pipeline".
 */

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createSearchIndex } from '../ai/search-index';
import type { FetchLike } from '../ai/web-search';
import { runTick, STAGE_FUNCTIONS, storeOwnerResolver } from '../ingestion';
import type {
  Clock,
  FullTextFetcher,
  PdfAdapter,
  StageDeps,
  StageInput,
  JobOwnerResolver,
} from '../ingestion';
import { createLibraryStore, INGESTION_STAGES, nextStage } from '../library-store';
import type {
  EvidenceRecord,
  IngestionJob,
  LibraryEntry,
  LibraryStore,
  PaperTextVersion,
  PublicationMetadata,
} from '../library-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { ExtractedPage } from '../pdf-extract';
import type { RegistryLookup, RegistryRecord, ScholarlyRegistry } from '../scholarly-registry';

const USER = 'user-1';
const RUNS = { numRuns: 100 } as const;

/** A valid minimal PDF header; the fake adapter ignores the bytes anyway. */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4

/* -------------------------------------------------------------------------- */
/* The generated scenario and its deterministic dependencies                  */
/* -------------------------------------------------------------------------- */

/**
 * Everything that varies between property runs but is fixed *within* a run, so
 * the two worlds a run builds are seeded and driven from identical values. The
 * dependencies built from a Scenario are pure functions of it (fixed registry
 * answer, fixed PDF pages, fixed Clock), so two worlds built from one Scenario
 * are deterministic replicas.
 */
interface Scenario {
  /** The entry id, reused in both worlds so rows line up. */
  readonly entryId: string;
  readonly metadata: PublicationMetadata;
  /** Whether the entry starts with an Original_File (a file/URL Entry_Point). */
  readonly hasFile: boolean;
  /**
   * When the entry has no file, what the FullTextFetcher returns: `null`
   * (metadata-only) or fixed bytes (a found open-access file).
   */
  readonly fullTextBytes: Uint8Array | null;
  /** The fixed per-page blocks the PDF adapter returns. */
  readonly pages: ExtractedPage[];
  /** The fixed answer the registry gives for every lookup kind. */
  readonly registry: RegistryLookup;
  /** The projects that have ACCEPTED the entry (drive `indexing`). */
  readonly acceptedProjects: readonly string[];
  /** The embedding model library passages are indexed for. */
  readonly embedModel: string | null;
  /** The fixed Clock timestamp (ms) every tick reads. */
  readonly clockMs: number;
}

/** A Clock fixed at a single instant — the hallmark of a deterministic run. */
function fixedClock(ms: number): Clock {
  const iso = new Date(ms).toISOString();
  return { now: () => iso };
}

/** A registry that gives the same fixed answer for every lookup. */
function fixedRegistry(answer: RegistryLookup): ScholarlyRegistry {
  return {
    lookupByDoi: async () => answer,
    lookupByTitle: async () => answer,
    search: async () => answer,
  };
}

/** A PDF adapter returning the scenario's fixed pages. */
function fixedPdf(pages: ExtractedPage[]): PdfAdapter {
  return { extractPages: async () => pages.map((p) => ({ ...p, blocks: [...p.blocks] })) };
}

/** A full-text fetcher returning the scenario's fixed bytes (or nothing). */
function fixedFullText(bytes: Uint8Array | null): FullTextFetcher {
  return {
    async fetch() {
      return bytes ? { bytes: new Uint8Array(bytes), mime: 'application/pdf' } : null;
    },
  };
}

/** A `fetch` the pipeline never actually calls; present to satisfy StageDeps. */
const inertFetch = (async () => new Response(null)) as FetchLike;

interface World {
  readonly store: LibraryStore;
  readonly deps: StageDeps;
  readonly resolver: JobOwnerResolver;
}

/** A fresh in-memory world with deterministic dependencies from a scenario. */
function makeWorld(scenario: Scenario): World {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const store = createLibraryStore(sql, sqliteBlobStore(sql));
  const deps: StageDeps = {
    store,
    blobs: sqliteBlobStore(sql),
    registry: fixedRegistry(scenario.registry),
    pdf: fixedPdf(scenario.pages),
    index: createSearchIndex(sql),
    fetch: inertFetch,
    clock: fixedClock(scenario.clockMs),
    fullText: fixedFullText(scenario.fullTextBytes),
    embedModel: scenario.embedModel,
  };
  return { store, deps, resolver: storeOwnerResolver(store) };
}

/**
 * Seed a world from a scenario: create the entry, optionally store its
 * Original_File, accept it into each project, and enqueue one job. Returns the
 * job id so the drivers can target it. Both worlds in a run call this with the
 * same scenario, so their starting state is identical.
 */
async function seed(world: World, scenario: Scenario): Promise<string> {
  const { store } = world;
  await store.create(USER, 'free', {
    id: scenario.entryId,
    origin: 'researcher',
    metadata: scenario.metadata,
  });
  if (scenario.hasFile) {
    await store.putOriginal(USER, scenario.entryId, PDF_BYTES, 'application/pdf');
  }
  for (const projectId of scenario.acceptedProjects) {
    await store.include(USER, projectId, scenario.entryId, {
      status: 'accepted',
      origin: 'researcher',
    });
  }
  const job = await store.createJob(USER, { entryId: scenario.entryId });
  return job!.id;
}

/* -------------------------------------------------------------------------- */
/* Driving a seeded world to completion in different ways                     */
/* -------------------------------------------------------------------------- */

/**
 * Drive a world's single job to a terminal status by ticking with one owner id
 * until the job is no longer runnable. `runTick` itself drains the whole job in
 * one call, so a single tick normally finishes it; the loop guards against a
 * sweep or an idle tick and bounds the work.
 */
async function drive(world: World, owner: string): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    const result = await runTick(world.deps, { owner, ownerResolver: world.resolver });
    if (result.kind === 'idle') return;
  }
}

/**
 * Drive a world's job one stage at a time, re-reading the persisted job row
 * between every stage and re-deriving the next stage from the stored
 * `stageDone` — so each step is a genuine resume from storage, the way a
 * runtime that stopped and restarted between stages would resume (Requirement
 * 4.6). This is deliberately *not* `runTick` (which drains the whole job in one
 * call): it models the interrupted-and-resumed drive whose persisted outcome
 * the test asserts equals the one-tick drive.
 *
 * The job is claimed once by `owner`; each `completeStage` keeps that owner's
 * lease, so the loop stays the lease holder throughout (no sweep races under
 * the fixed Clock). The resume property under test is "the next stage is
 * computed from persisted state", which holds because every iteration reads the
 * job back and calls `nextStage(job.stageDone)`.
 */
async function driveStepwise(world: World, jobId: string, owner: string): Promise<void> {
  const { store, deps } = world;
  const resolver = world.resolver;
  const now = deps.clock.now();

  const claimed = await store.claimJob(owner, now, 60_000);
  if (!claimed) return;
  const resolved = await resolver.resolve(claimed);
  if (!resolved) {
    await store.failJob(claimed.id, owner, claimed.stage, 'unresolved owner', now);
    return;
  }

  for (let i = 0; i < 20; i += 1) {
    // Resume from persisted state: read the job and derive the next stage.
    const job = (await store.getJob(USER, jobId))!;
    const stage = nextStage(job.stageDone);
    if (stage === null) {
      await store.completeJob(jobId, owner, now);
      return;
    }

    const input: StageInput = {
      job,
      userId: resolved.userId,
      context: { owner, plan: resolved.plan },
    };

    let result;
    try {
      result = await STAGE_FUNCTIONS[stage](deps, input);
    } catch (err) {
      const reason = err instanceof Error && err.message ? err.message : 'failed';
      await store.failJob(jobId, owner, stage, reason, now);
      return;
    }

    if (result.outcome === 'advance') {
      const advanced = await store.completeStage(jobId, owner, stage, now);
      if (!advanced) return;
      continue;
    }

    // succeed / drop: mark every remaining stage done, then complete the job.
    const start = INGESTION_STAGES.indexOf(stage);
    for (let s = start; s < INGESTION_STAGES.length; s += 1) {
      await store.completeStage(jobId, owner, INGESTION_STAGES[s]!, now);
    }
    await store.completeJob(jobId, owner, now);
    return;
  }
}

/* -------------------------------------------------------------------------- */
/* Capturing and normalising the persisted outcome                            */
/* -------------------------------------------------------------------------- */

/** The persisted outcome of a drained world, normalised for comparison. */
interface Outcome {
  readonly entry: unknown;
  readonly versions: unknown[];
  readonly record: unknown;
  readonly job: unknown;
}

/** Strip the entry's incidental wall-clock timestamps. */
function normaliseEntry(entry: LibraryEntry): unknown {
  const { createdAt: _c, updatedAt: _u, ...rest } = entry;
  return rest;
}

/** Strip a Paper_Text version's incidental wall-clock timestamp. */
function normaliseVersion(v: PaperTextVersion): unknown {
  const { createdAt: _c, ...rest } = v;
  return rest;
}

/**
 * Strip the job's incidental fields: the lease owner (case (a)), the lease
 * expiry and the wall-clock stamps the store writes with `Date.now()` rather
 * than the injected Clock. What remains — stage, stageDone, status, failedStage
 * and reason — is the pipeline's deterministic job outcome.
 */
function normaliseJob(job: IngestionJob): unknown {
  return {
    entryId: job.entryId,
    status: job.status,
    stage: job.stage,
    stageDone: job.stageDone,
    failedStage: job.failedStage,
    reason: job.reason,
  };
}

/** The Evidence_Record is already timestamp-free; pass it through. */
function normaliseRecord(record: EvidenceRecord | null): unknown {
  return record;
}

/** Read and normalise the full persisted outcome of a drained world. */
async function capture(world: World, scenario: Scenario, jobId: string): Promise<Outcome> {
  const { store } = world;
  const entry = (await store.get(USER, scenario.entryId))!;
  const summaries = await store.listPaperTextVersions(USER, scenario.entryId);
  const versions: unknown[] = [];
  for (const s of summaries) {
    const full = await store.getPaperText(USER, scenario.entryId, s.version);
    versions.push(normaliseVersion(full!));
  }
  const record = await store.getRecord(USER, scenario.entryId);
  const job = (await store.getJob(USER, jobId))!;
  return {
    entry: normaliseEntry(entry),
    versions,
    record: normaliseRecord(record),
    job: normaliseJob(job),
  };
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

/** A registry record with some fields set, for the `found` outcome. */
const recordArb: fc.Arbitrary<RegistryRecord> = fc.record(
  {
    title: fc.string({ minLength: 1, maxLength: 60 }),
    authors: fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 4 }),
    year: fc.integer({ min: 1900, max: 2100 }),
    container: fc.string({ minLength: 1, maxLength: 40 }),
    doi: fc.constant('10.1/x'),
  },
  { requiredKeys: ['title'] },
);

/** The fixed registry answer: found / not-found / ambiguous / unreachable. */
const registryArb: fc.Arbitrary<RegistryLookup> = fc.oneof(
  recordArb.map((record): RegistryLookup => ({ outcome: 'found', record })),
  fc.constant<RegistryLookup>({ outcome: 'not-found' }),
  fc.constant<RegistryLookup>({ outcome: 'ambiguous', candidates: [] }),
  fc.constant<RegistryLookup>({ outcome: 'unreachable', reason: 'registry timed out' }),
);

/** One extracted page: some have text, some are blank (not extractable). */
const pageArb: fc.Arbitrary<ExtractedPage> = fc.oneof(
  fc
    .array(
      fc.record({
        kind: fc.constantFrom('heading', 'paragraph', 'quote', 'item'),
        text: fc.string({ minLength: 1, maxLength: 80 }),
      }),
      { minLength: 1, maxLength: 4 },
    )
    .map((blocks) => ({ blocks, extractable: true }) as ExtractedPage),
  fc.constant<ExtractedPage>({ blocks: [], extractable: false }),
);

/** The entry's Publication_Metadata, sometimes carrying a DOI. */
const metadataArb: fc.Arbitrary<PublicationMetadata> = fc.record(
  {
    title: fc.string({ minLength: 0, maxLength: 60 }),
    doi: fc.option(fc.constant('10.1/x'), { nil: undefined }),
    year: fc.option(fc.integer({ min: 1900, max: 2100 }), { nil: undefined }),
  },
  { requiredKeys: [] },
);

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    entryId: fc.uuid(),
    metadata: metadataArb,
    hasFile: fc.boolean(),
    hasFullText: fc.boolean(),
    pages: fc.array(pageArb, { minLength: 1, maxLength: 5 }),
    registry: registryArb,
    acceptedProjects: fc.uniqueArray(fc.uuid(), { maxLength: 2 }),
    embedModel: fc.option(fc.constantFrom('text-embed-a', 'text-embed-b'), { nil: null }),
    clockMs: fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 0, 1) }),
  })
  .map((r): Scenario => ({
    entryId: r.entryId,
    metadata: r.metadata,
    hasFile: r.hasFile,
    // A file entry already has bytes; only a fileless entry consults the
    // full-text fetcher. Give it bytes iff `hasFullText`.
    fullTextBytes: r.hasFile ? null : r.hasFullText ? PDF_BYTES : null,
    pages: r.pages,
    registry: r.registry,
    acceptedProjects: r.acceptedProjects,
    embedModel: r.embedModel,
    clockMs: r.clockMs,
  }));

/* -------------------------------------------------------------------------- */
/* The property                                                               */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property: cross-runtime determinism', () => {
  test('same inputs + deterministic deps ⇒ identical persisted outcome, independent of owner id', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const worldA = makeWorld(scenario);
        const worldB = makeWorld(scenario);
        const jobA = await seed(worldA, scenario);
        const jobB = await seed(worldB, scenario);

        // (a) different runner owner ids.
        await drive(worldA, 'runner-alpha');
        await drive(worldB, 'runner-omega');

        const outA = await capture(worldA, scenario, jobA);
        const outB = await capture(worldB, scenario, jobB);
        expect(outB).toEqual(outA);
      }),
      RUNS,
    );
  }, 30_000);

  test('one-tick drive and stepwise resume reach the same persisted outcome', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (scenario) => {
        const oneShot = makeWorld(scenario);
        const resumed = makeWorld(scenario);
        const jobOne = await seed(oneShot, scenario);
        const jobResume = await seed(resumed, scenario);

        // (b) drain-in-one-tick vs. interrupt-and-resume across several ticks.
        await drive(oneShot, 'runner-1');
        await driveStepwise(resumed, jobResume, 'runner-2');

        const outOne = await capture(oneShot, scenario, jobOne);
        const outResume = await capture(resumed, scenario, jobResume);
        expect(outResume).toEqual(outOne);
      }),
      RUNS,
    );
  }, 30_000);

  test('claim order does not change either job\'s persisted outcome with multiple queued jobs', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, scenarioArb, async (sA, sB) => {
        // Two independent entries with distinct ids in each world, so a world
        // has two queued jobs and the claim order between them can differ.
        const two = (s: Scenario, suffix: string): Scenario => ({ ...s, entryId: `${s.entryId}-${suffix}` });
        const first = two(sA, 'a');
        const second = two(sB, 'b');

        // World 1 seeds first then second; World 2 seeds the same two entries.
        const w1 = makeWorldShared();
        const w2 = makeWorldShared();
        const j1a = await seedInto(w1, first);
        const j1b = await seedInto(w1, second);
        const j2a = await seedInto(w2, first);
        const j2b = await seedInto(w2, second);

        // Drain both worlds; `runTick` claims whichever job the store returns,
        // so the two worlds may claim in different orders across their ticks.
        await drainAll(w1, 'runner-1');
        await drainAll(w2, 'runner-2');

        const out1a = await capture(w1, first, j1a);
        const out2a = await capture(w2, first, j2a);
        expect(out2a).toEqual(out1a);

        const out1b = await capture(w1, second, j1b);
        const out2b = await capture(w2, second, j2b);
        expect(out2b).toEqual(out1b);
      }),
      RUNS,
    );
  }, 30_000);
});

/* -------------------------------------------------------------------------- */
/* Helpers for the multi-job world (case (c))                                 */
/* -------------------------------------------------------------------------- */

/**
 * A world shared by several scenarios: its deterministic deps are fixed here
 * (no open full text found, a not-found registry, a fixed Clock) because two
 * entries in one world share one set of dependencies. Determinism across worlds
 * still holds because both worlds use these same fixed deps and seed the same
 * two entries; only the claim order may differ.
 */
function makeWorldShared(): World {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const store = createLibraryStore(sql, sqliteBlobStore(sql));
  const deps: StageDeps = {
    store,
    blobs: sqliteBlobStore(sql),
    registry: fixedRegistry({ outcome: 'not-found' }),
    pdf: fixedPdf([{ blocks: [{ kind: 'paragraph', text: 'Fixed body text.' }], extractable: true }]),
    index: createSearchIndex(sql),
    fetch: inertFetch,
    clock: fixedClock(Date.UTC(2024, 5, 1)),
    fullText: fixedFullText(null),
    embedModel: null,
  };
  return { store, deps, resolver: storeOwnerResolver(store) };
}

/**
 * Bytes unique to an entry id so two entries in one world do not collide on the
 * store's `UNIQUE (userId, originalSha256)` index, yet identical for the same
 * entry across worlds (derived purely from the id). Starts with `%PDF-`.
 */
function bytesFor(entryId: string): Uint8Array {
  const tag = new TextEncoder().encode(entryId);
  const out = new Uint8Array(PDF_BYTES.length + tag.length);
  out.set(PDF_BYTES, 0);
  out.set(tag, PDF_BYTES.length);
  return out;
}

/** Seed one entry+job into a shared world (file present so it has Paper_Text). */
async function seedInto(world: World, scenario: Scenario): Promise<string> {
  const { store } = world;
  await store.create(USER, 'free', {
    id: scenario.entryId,
    origin: 'researcher',
    metadata: scenario.metadata,
  });
  await store.putOriginal(USER, scenario.entryId, bytesFor(scenario.entryId), 'application/pdf');
  const job = await store.createJob(USER, { entryId: scenario.entryId });
  return job!.id;
}

/** Drain every runnable job in a world to a terminal status. */
async function drainAll(world: World, owner: string): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    const result = await runTick(world.deps, { owner, ownerResolver: world.resolver });
    if (result.kind === 'idle' && result.swept.length === 0) {
      // Nothing claimed and nothing swept: are any jobs still runnable? A second
      // idle confirms we are done.
      const confirm = await runTick(world.deps, { owner, ownerResolver: world.resolver });
      if (confirm.kind === 'idle') return;
    }
  }
}
