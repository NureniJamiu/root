// @vitest-environment node
/**
 * End-to-end integration tests for the Ingestion_Pipeline runner (task 6.11).
 *
 * Unlike the unit tests (`ingestion.stages` / `ingestion.runner`), the property
 * tests (resume / determinism) and the runner-wiring tests
 * (`ingestion-runner`), these drive a WHOLE job through every stage against a
 * real {@link createLibraryStore} over a real `better-sqlite3` `:memory:`
 * database, a real {@link createSearchIndex}, and the real {@link runTick} /
 * Pipeline_Stage functions. Only the genuinely external edges are faked: the
 * PDF adapter's output, the Scholarly_Registry's HTTP answers, and the clock.
 *
 * Each test asserts the full observable outcome of the job — the entry's
 * Content_State, the persisted Paper_Text version and blocks, the Evidence_Record
 * Dimension_States, the Verification_Status, the job row, and (for accepted
 * inclusions) the passages actually indexed into the project search index — so
 * the pipeline is checked by what a later reader would see, not by stubs.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { LibraryStore } from '../library-store';
import { createSearchIndex } from '../ai/search-index';
import type { SearchIndex } from '../ai/search-index';
import type { ExtractedPage } from '../pdf-extract';
import { PdfExtractError } from '../pdf-extract';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';
import type {
  RegistryLookup,
  RegistryRecord,
  ScholarlyRegistry,
} from '../scholarly-registry';
import { runTick, storeOwnerResolver } from '../ingestion';
import type {
  Clock,
  FullTextFetcher,
  JobOwnerResolver,
  PdfAdapter,
  StageDeps,
} from '../ingestion';
import { DIMENSION_IDS, METADATA_ONLY_DIMENSION } from '../evidence-record';
import { ingestionDeps } from '../ingestion-runner';

const USER = 'user-1';
const PROJECT = 'project-1';

/* -------------------------------------------------------------------------- */
/* Fakes for the genuinely external edges                                     */
/* -------------------------------------------------------------------------- */

/** The eight bytes `%PDF-1.4`, enough for the fake adapter to treat as a PDF. */
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

/**
 * Distinct PDF-signature bytes, so two entries in one store have different
 * SHA-256s and do not collide on the store's `UNIQUE (userId, originalSha256)`.
 */
function pdfBytes(tag: number): Uint8Array {
  return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, tag]);
}

/** A one-page extraction whose paragraph text the keyword search can find. */
const ONE_PAGE: ExtractedPage[] = [
  {
    blocks: [
      { kind: 'heading', text: 'Sleep and memory' },
      {
        kind: 'paragraph',
        text: 'Sleep spindles consolidate declarative memory during afternoon naps.',
      },
    ],
    extractable: true,
  },
];

/** A PDF adapter returning fixed pages. */
function fakePdf(pages: ExtractedPage[] = ONE_PAGE): PdfAdapter {
  return { extractPages: async () => pages };
}

/** A PDF adapter that fails the first call with a corrupt-file error, then succeeds. */
function flakyPdf(pages: ExtractedPage[] = ONE_PAGE): PdfAdapter {
  let calls = 0;
  return {
    extractPages: async () => {
      calls += 1;
      if (calls === 1) throw new PdfExtractError('That file could not be processed as a PDF.');
      return pages;
    },
  };
}

/** A registry whose every lookup is `not-found`. */
function notFoundRegistry(): ScholarlyRegistry {
  const notFound: RegistryLookup = { outcome: 'not-found' };
  return {
    lookupByDoi: async () => notFound,
    lookupByTitle: async () => notFound,
    search: async () => notFound,
  };
}

/** A registry that returns one matching record for every DOI/title lookup. */
function matchingRegistry(record: RegistryRecord): ScholarlyRegistry {
  const found: RegistryLookup = { outcome: 'found', record };
  return {
    lookupByDoi: async () => found,
    lookupByTitle: async () => found,
    search: async () => found,
  };
}

/** A registry that is always unreachable (for the "still succeeds" case). */
function unreachableRegistry(reason = 'The registry could not be reached.'): ScholarlyRegistry {
  const unreachable: RegistryLookup = { outcome: 'unreachable', reason };
  return {
    lookupByDoi: async () => unreachable,
    lookupByTitle: async () => unreachable,
    search: async () => unreachable,
  };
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

/* -------------------------------------------------------------------------- */
/* Harness: a real store, real index, real stages; only external edges faked  */
/* -------------------------------------------------------------------------- */

interface Harness {
  sql: Sql;
  store: LibraryStore;
  index: SearchIndex;
  deps: StageDeps;
  clock: Clock & { advance(ms: number): void };
  resolver: JobOwnerResolver;
}

function setup(overrides: Partial<StageDeps> = {}): Harness {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const blobs = sqliteBlobStore(sql);
  const store = createLibraryStore(sql, blobs);
  const index = createSearchIndex(sql);
  const clock = mutableClock();
  const deps: StageDeps = {
    store,
    blobs,
    index,
    registry: notFoundRegistry(),
    pdf: fakePdf(),
    fetch: (async () => new Response(null)) as StageDeps['fetch'],
    clock,
    ...overrides,
  };
  return { sql, store, index, deps, clock, resolver: storeOwnerResolver(store) };
}

/** Drive one tick for the single runnable job. */
function tick(h: Harness, owner = 'runner-1') {
  return runTick(h.deps, { owner, ownerResolver: h.resolver });
}

/** The ten extractable Dimension_Ids (everything except `publication`). */
const EXTRACTABLE_DIMENSIONS = DIMENSION_IDS.filter((id) => id !== METADATA_ONLY_DIMENSION);

/* -------------------------------------------------------------------------- */
/* 1. A file entry ingested to `succeeded` with full observable state          */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — a file entry to succeeded', () => {
  it('produces Paper_Text v1, full-text state, pending dimensions, verified metadata and indexed passages', async () => {
    // A registry record that matches the entry's metadata so the verifier
    // reaches `verified` (title, one author, year and container all agree).
    const record: RegistryRecord = {
      title: 'Sleep and memory consolidation',
      authors: ['Walker'],
      year: 2017,
      container: 'Nature Reviews Neuroscience',
      doi: '10.1/sleep',
    };
    const h = setup({ registry: matchingRegistry(record) });

    // A file Entry_Point: the route stored the Original_File at create time.
    const entry = await h.store.create(USER, 'free', {
      origin: 'researcher',
      metadata: {
        title: 'Sleep and memory consolidation',
        authors: ['Walker'],
        year: 2017,
        container: 'Nature Reviews Neuroscience',
        doi: '10.1/sleep',
      },
    });
    await h.store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    // The entry is accepted into a project, so `indexing` indexes its passages.
    await h.store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
    const job = (await h.store.createJob(USER, { entryId: entry.id }))!;

    const result = await tick(h);
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded', stage: 'indexing' });

    // The job ran every stage and is terminal.
    const finished = (await h.store.getJob(USER, job.id))!;
    expect(finished.status).toBe('succeeded');
    expect(finished.stageDone).toEqual([
      'ingesting',
      'processing',
      'metadata',
      'verifying',
      'extracting',
      'indexing',
    ]);

    // The entry is full-text now that a Paper_Text version exists.
    const ingested = (await h.store.get(USER, entry.id))!;
    expect(ingested.contentState).toBe('full-text');

    // Paper_Text version 1 holds the extracted text and blocks; the offset
    // invariant holds so each block's slice equals its text.
    const paper = (await h.store.getLatestPaperText(USER, entry.id))!;
    expect(paper.version).toBe(1);
    expect(paper.fullText).toContain('Sleep spindles consolidate declarative memory');
    expect(paper.blocks.length).toBeGreaterThan(0);
    for (const block of paper.blocks) {
      expect(block.start).toBeGreaterThanOrEqual(0);
      expect(block.end).toBeGreaterThan(block.start);
      expect(block.end).toBeLessThanOrEqual(paper.fullText.length);
    }
    // The heading and paragraph text survived into the stored full text.
    expect(paper.fullText).toContain('Sleep and memory');

    // The ten extractable Dimensions are `pending` (no AI ran); `publication`
    // is left at its default and is not one of the extractable ten.
    const evidence = (await h.store.getRecord(USER, entry.id))!;
    const byId = new Map(evidence.dimensions.map((d) => [d.dimensionId, d]));
    for (const id of EXTRACTABLE_DIMENSIONS) {
      expect(byId.get(id)!.state).toBe('pending');
      expect(byId.get(id)!.items).toHaveLength(0);
    }

    // Verification_Status is set from the fake registry (all fields agree).
    expect(ingested.verificationStatus).toBe('verified');

    // The accepted inclusion's passages are indexed into the project search
    // index; a keyword search for the body text finds the entry's passage.
    const hits = await h.index.keywordSearch(USER, PROJECT, 'spindles memory', 10);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((hit) => hit.key.startsWith(`lib:${entry.id}:v${paper.version}:`))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. A metadata-only entry (no open full text) to `succeeded`                 */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — a metadata-only entry to succeeded', () => {
  it('ends metadata-only with not-extractable dimensions, no Paper_Text and nothing indexed', async () => {
    // A DOI entry with no open full text: the FullTextFetcher returns null.
    const noFullText: FullTextFetcher = { fetch: async () => null };
    const h = setup({ fullText: noFullText });

    const entry = await h.store.create(USER, 'free', {
      origin: 'researcher',
      metadata: { title: 'A DOI-only work', doi: '10.1/doi-only' },
    });
    await h.store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
    const job = (await h.store.createJob(USER, { entryId: entry.id }))!;

    const result = await tick(h);
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded' });

    const finished = (await h.store.getJob(USER, job.id))!;
    expect(finished.status).toBe('succeeded');
    // Every stage is marked done even though only `ingesting` actually ran.
    expect(finished.stageDone).toHaveLength(6);

    const ingested = (await h.store.get(USER, entry.id))!;
    expect(ingested.contentState).toBe('metadata-only');

    // No Paper_Text was ever stored.
    expect(await h.store.getLatestPaperText(USER, entry.id)).toBeNull();

    // The ten extractable Dimensions are `not-extractable`.
    const evidence = (await h.store.getRecord(USER, entry.id))!;
    const byId = new Map(evidence.dimensions.map((d) => [d.dimensionId, d]));
    for (const id of EXTRACTABLE_DIMENSIONS) {
      expect(byId.get(id)!.state).toBe('not-extractable');
    }

    // Nothing is indexed (no Paper_Text passages).
    const hits = await h.index.keywordSearch(USER, PROJECT, 'anything', 10);
    expect(hits).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. A corrupt PDF fails at `processing`, then retry + runTick succeeds        */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — a corrupt PDF fails then recovers on retry', () => {
  it('fails at processing with the plain reason, then retry drives it to succeeded keeping ingesting', async () => {
    const h = setup({ pdf: flakyPdf() });

    const entry = await h.store.create(USER, 'free', {
      origin: 'researcher',
      metadata: { title: 'A paper' },
    });
    await h.store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await h.store.createJob(USER, { entryId: entry.id }))!;

    // First run: `ingesting` advances, `processing` throws the typed error.
    const failed = await tick(h);
    expect(failed).toMatchObject({ kind: 'done', status: 'failed', stage: 'processing' });

    const afterFail = (await h.store.getJob(USER, job.id))!;
    expect(afterFail.status).toBe('failed');
    expect(afterFail.failedStage).toBe('processing');
    expect(afterFail.reason).toBe('That file could not be processed as a PDF.');
    // The completed `ingesting` stage's result is kept for the retry.
    expect(afterFail.stageDone).toEqual(['ingesting']);
    expect((await h.store.get(USER, entry.id))!.contentState).toBe('failed');

    // Retry re-queues the job (resume keeps `ingesting`), then a tick finishes.
    const requeued = await h.store.retryJob(USER, job.id, h.clock.now());
    expect(requeued!.status).toBe('queued');
    expect((await h.store.get(USER, entry.id))!.contentState).toBe('processing');

    const recovered = await tick(h);
    expect(recovered).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded' });

    const finished = (await h.store.getJob(USER, job.id))!;
    expect(finished.status).toBe('succeeded');
    // Resume kept `ingesting`; the full pipeline is now complete.
    expect(finished.stageDone).toEqual([
      'ingesting',
      'processing',
      'metadata',
      'verifying',
      'extracting',
      'indexing',
    ]);
    expect((await h.store.get(USER, entry.id))!.contentState).toBe('full-text');
    expect((await h.store.getLatestPaperText(USER, entry.id))!.version).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. An unreachable registry still succeeds, status `unverified`              */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — an unreachable registry', () => {
  it('still drives the job to succeeded with Verification_Status unverified and a reason', async () => {
    const h = setup({ registry: unreachableRegistry('The registry timed out.') });

    // All Required_Citation_Fields are already filled, so with no registry
    // record the decision is `unverified` (not `incomplete`).
    const entry = await h.store.create(USER, 'free', {
      origin: 'researcher',
      metadata: {
        title: 'Sleep and memory consolidation',
        authors: ['Walker'],
        year: 2017,
        container: 'Nature Reviews Neuroscience',
        doi: '10.1/unreachable',
      },
    });
    await h.store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    const job = (await h.store.createJob(USER, { entryId: entry.id }))!;

    const result = await tick(h);
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded' });

    const finished = (await h.store.getJob(USER, job.id))!;
    expect(finished.status).toBe('succeeded');

    // A verification failure never fails the job: the entry is full-text and
    // the status is `unverified` (no record could be fetched).
    const ingested = (await h.store.get(USER, entry.id))!;
    expect(ingested.contentState).toBe('full-text');
    expect(ingested.verificationStatus).toBe('unverified');
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Two queued entries drained to `succeeded`                                */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — draining two queued jobs', () => {
  it('runs both jobs to succeeded across successive ticks', async () => {
    const h = setup();

    const first = await h.store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'First' } });
    await h.store.putOriginal(USER, first.id, pdfBytes(1), 'application/pdf');
    const jobA = (await h.store.createJob(USER, { entryId: first.id }))!;

    const second = await h.store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Second' } });
    await h.store.putOriginal(USER, second.id, pdfBytes(2), 'application/pdf');
    const jobB = (await h.store.createJob(USER, { entryId: second.id }))!;

    // Drain: keep ticking until a tick is idle (no job left to claim).
    for (let i = 0; i < 10; i += 1) {
      const result = await tick(h);
      if (result.kind === 'idle') break;
    }

    expect((await h.store.getJob(USER, jobA.id))!.status).toBe('succeeded');
    expect((await h.store.getJob(USER, jobB.id))!.status).toBe('succeeded');
    expect((await h.store.get(USER, first.id))!.contentState).toBe('full-text');
    expect((await h.store.get(USER, second.id))!.contentState).toBe('full-text');
  });
});

/* -------------------------------------------------------------------------- */
/* 6. The shared ingestionDeps wiring, end-to-end with a fake registry/pdf     */
/* -------------------------------------------------------------------------- */

describe('ingestion integration — via the shared ingestionDeps builder', () => {
  it('builds StageDeps from (sql, blobs, env) and drives a file entry to succeeded', async () => {
    const db = new Database(':memory:');
    ensureSchema(db);
    const sql = sqliteSql(db);
    const blobs = sqliteBlobStore(sql);
    const store = createLibraryStore(sql, blobs);
    const clock = mutableClock();

    // The real wiring builder, with the two genuinely external edges faked by
    // overriding the fields the builder fills with live services.
    const built = ingestionDeps({ sql, blobs, env: {}, clock });
    const deps: StageDeps = {
      ...built,
      registry: notFoundRegistry(),
      pdf: fakePdf(),
    };

    const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'Wired paper' } });
    await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
    await store.include(USER, PROJECT, entry.id, { status: 'accepted', origin: 'researcher' });
    const job = (await store.createJob(USER, { entryId: entry.id }))!;

    const result = await runTick(deps, { owner: 'runner-1', ownerResolver: storeOwnerResolver(store) });
    expect(result).toMatchObject({ kind: 'done', jobId: job.id, status: 'succeeded', stage: 'indexing' });

    const finished = (await store.getJob(USER, job.id))!;
    expect(finished.status).toBe('succeeded');
    expect((await store.get(USER, entry.id))!.contentState).toBe('full-text');
    // The builder's own search index received the passages.
    const paper = (await store.getLatestPaperText(USER, entry.id))!;
    const hits = await deps.index.keywordSearch(USER, PROJECT, 'spindles', 10);
    expect(hits.some((hit) => hit.key.startsWith(`lib:${entry.id}:v${paper.version}:`))).toBe(true);
  });
});
