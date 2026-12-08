// @vitest-environment node
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createLibraryStore } from '../library-store';
import type { LibraryStore, IngestionJob } from '../library-store';
import { createSearchIndex } from '../ai/search-index';
import type { ExtractedPage } from '../pdf-extract';
import { PdfExtractError } from '../pdf-extract';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import type { Sql } from '../sql';
import type { RegistryLookup, ScholarlyRegistry } from '../scholarly-registry';
import {
  StageError,
  ingesting,
  processing,
  metadata,
  verifying,
  extracting,
  indexing,
  noopFullTextFetcher,
  systemClock,
} from '../ingestion';
import type { PdfAdapter, StageDeps, StageInput, FullTextFetcher, EvidenceExtractor } from '../ingestion';

const USER = 'user-1';

/** A registry whose answers are fixed per call kind. */
function fakeRegistry(answers: {
  doi?: RegistryLookup;
  title?: RegistryLookup;
  search?: RegistryLookup;
}): ScholarlyRegistry {
  const notFound: RegistryLookup = { outcome: 'not-found' };
  return {
    lookupByDoi: async () => answers.doi ?? notFound,
    lookupByTitle: async () => answers.title ?? notFound,
    search: async () => answers.search ?? notFound,
  };
}

/** A PDF adapter returning fixed pages, or throwing a typed error. */
function fakePdf(pages: ExtractedPage[] | PdfExtractError): PdfAdapter {
  return {
    extractPages: async () => {
      if (pages instanceof PdfExtractError) throw pages;
      return pages;
    },
  };
}

function setup(overrides: Partial<StageDeps> = {}): { sql: Sql; store: LibraryStore; deps: StageDeps } {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const store = createLibraryStore(sql, sqliteBlobStore(sql));
  const deps: StageDeps = {
    store,
    blobs: sqliteBlobStore(sql),
    registry: fakeRegistry({}),
    pdf: fakePdf([]),
    index: createSearchIndex(sql),
    fetch: (async () => new Response(null)) as StageDeps['fetch'],
    clock: systemClock,
    ...overrides,
  };
  return { sql, store, deps };
}

function inputFor(job: IngestionJob, stage: IngestionJob['stage']): StageInput {
  return { job: { ...job, stage }, userId: USER, context: { owner: 'runner-1', plan: 'free' } };
}

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4

const onePage: ExtractedPage[] = [
  { blocks: [{ kind: 'paragraph', text: 'Sleep spindles consolidate memory during naps.' }], extractable: true },
];

describe('ingestion stages', () => {
  describe('ingesting', () => {
    it('confirms and advances when a file entry already has an Original_File', async () => {
      const { store, deps } = setup();
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await ingesting(deps, inputFor(job, 'ingesting'))).toEqual({ outcome: 'advance' });
    });

    it('goes metadata-only and succeeds when no open full text is found', async () => {
      const { store, deps } = setup({ fullText: noopFullTextFetcher });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A', doi: '10.1/x' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      const result = await ingesting(deps, inputFor(job, 'ingesting'));
      expect(result.outcome).toBe('succeed');
      const after = await store.get(USER, entry.id);
      expect(after!.contentState).toBe('metadata-only');
      const record = await store.getRecord(USER, entry.id);
      const nonPub = record!.dimensions.filter((d) => d.dimensionId !== 'publication');
      expect(nonPub.every((d) => d.state === 'not-extractable')).toBe(true);
    });

    it('stores fetched bytes and advances for a DOI entry with open full text', async () => {
      const fullText: FullTextFetcher = { fetch: async () => ({ bytes: PDF_BYTES, mime: 'application/pdf' }) };
      const { store, deps } = setup({ fullText });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A', doi: '10.1/x' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await ingesting(deps, inputFor(job, 'ingesting'))).toEqual({ outcome: 'advance' });
      const after = await store.get(USER, entry.id);
      expect(after!.originalSha256).not.toBeNull();
      expect(after!.contentState).toBe('processing');
    });

    it('drops the job when fetched bytes duplicate an existing entry by SHA-256', async () => {
      const fullText: FullTextFetcher = { fetch: async () => ({ bytes: PDF_BYTES, mime: 'application/pdf' }) };
      const { store, deps } = setup({ fullText });
      const first = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'First' } });
      await store.putOriginal(USER, first.id, PDF_BYTES, 'application/pdf');
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A', doi: '10.1/x' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect((await ingesting(deps, inputFor(job, 'ingesting'))).outcome).toBe('drop');
    });
  });

  describe('processing', () => {
    it('stores a Paper_Text version, seeds dimensions pending and lifts to full-text', async () => {
      const { store, deps } = setup({ pdf: fakePdf(onePage) });
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await processing(deps, inputFor(job, 'processing'))).toEqual({ outcome: 'advance' });
      const latest = await store.getLatestPaperText(USER, entry.id);
      expect(latest!.version).toBe(1);
      expect(latest!.fullText).toContain('Sleep spindles');
      const after = await store.get(USER, entry.id);
      expect(after!.contentState).toBe('full-text');
      const record = await store.getRecord(USER, entry.id);
      const nonPub = record!.dimensions.filter((d) => d.dimensionId !== 'publication');
      expect(nonPub.every((d) => d.state === 'pending')).toBe(true);
    });

    it('fails with a plain-language reason on a corrupt PDF', async () => {
      const { store, deps } = setup({ pdf: fakePdf(new PdfExtractError('x', 'That file could not be processed as a PDF.')) });
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      await expect(processing(deps, inputFor(job, 'processing'))).rejects.toMatchObject({
        stage: 'processing',
        reason: 'That file could not be processed as a PDF.',
      });
    });

    it('records not-extractable pages in the page notes', async () => {
      const blankThenText: ExtractedPage[] = [
        { blocks: [], extractable: false },
        { blocks: [{ kind: 'paragraph', text: 'Real text on page two.' }], extractable: true },
      ];
      const { store, deps } = setup({ pdf: fakePdf(blankThenText) });
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      await processing(deps, inputFor(job, 'processing'));
      const after = await store.get(USER, entry.id);
      expect(JSON.parse(after!.pageNotes!)).toMatchObject({ notExtractablePages: [1] });
    });
  });

  describe('metadata', () => {
    it('fills only empty fields from the registry without overwriting set values', async () => {
      const registry = fakeRegistry({
        doi: { outcome: 'found', record: { title: 'Registry title', container: 'Journal X', year: 2020 } },
      });
      const { store, deps } = setup({ registry });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'My title', doi: '10.1/x', researcherSet: ['title'] },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await metadata(deps, inputFor(job, 'metadata'))).toEqual({ outcome: 'advance' });
      const after = await store.get(USER, entry.id);
      expect(after!.metadata.title).toBe('My title'); // researcher-set, untouched
      expect(after!.metadata.container).toBe('Journal X'); // was empty, filled
    });

    it('drops a DOI duplicate of an existing entry', async () => {
      const { store, deps } = setup();
      const existing = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'First', doi: '10.1000/dup' },
      });
      void existing;
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'Second', doi: '10.1000/DUP' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect((await metadata(deps, inputFor(job, 'metadata'))).outcome).toBe('drop');
    });
  });

  describe('verifying', () => {
    it('sets verified when every compared field matches', async () => {
      const registry = fakeRegistry({
        doi: {
          outcome: 'found',
          record: { title: 'A paper', authors: ['Jane Doe'], year: 2021, container: 'Journal' },
        },
      });
      const { store, deps } = setup({ registry });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A paper', authors: ['Jane Doe'], year: 2021, container: 'Journal', doi: '10.1/x' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      await verifying(deps, inputFor(job, 'verifying'));
      expect((await store.get(USER, entry.id))!.verificationStatus).toBe('verified');
    });

    it('sets unverified and advances when the registry is unreachable', async () => {
      const registry = fakeRegistry({ doi: { outcome: 'unreachable', reason: 'timed out' } });
      const { store, deps } = setup({ registry });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        metadata: { title: 'A paper', authors: ['Jane Doe'], year: 2021, container: 'Journal', doi: '10.1/x' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await verifying(deps, inputFor(job, 'verifying'))).toEqual({ outcome: 'advance' });
      expect((await store.get(USER, entry.id))!.verificationStatus).toBe('unverified');
    });
  });

  describe('extracting', () => {
    it('skips a metadata-only entry and advances (no extractor call)', async () => {
      let called = false;
      const extractor: EvidenceExtractor = { extract: async () => { called = true; } };
      const { store, deps } = setup({ extractor });
      const entry = await store.create(USER, 'free', {
        origin: 'researcher',
        contentState: 'metadata-only',
        metadata: { title: 'A' },
      });
      const job = (await store.createJob(USER, { entryId: entry.id }))!;

      expect(await extracting(deps, inputFor(job, 'extracting'))).toEqual({ outcome: 'advance' });
      expect(called).toBe(false);
    });

    it('advances even when the extractor throws (extraction failure is non-fatal)', async () => {
      const extractor: EvidenceExtractor = { extract: async () => { throw new Error('model error'); } };
      const { store, deps } = setup({ extractor, pdf: fakePdf(onePage) });
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;
      await processing(deps, inputFor(job, 'processing'));

      expect(await extracting(deps, inputFor(job, 'extracting'))).toEqual({ outcome: 'advance' });
    });
  });

  describe('indexing', () => {
    it('indexes passages for an accepted inclusion and is a no-op without one', async () => {
      const { sql, store, deps } = setup({ pdf: fakePdf(onePage) });
      const entry = await store.create(USER, 'free', { origin: 'researcher', metadata: { title: 'A' } });
      await store.putOriginal(USER, entry.id, PDF_BYTES, 'application/pdf');
      const job = (await store.createJob(USER, { entryId: entry.id }))!;
      await processing(deps, inputFor(job, 'processing'));

      // No accepted inclusion yet: indexing stores nothing.
      await indexing(deps, inputFor(job, 'indexing'));
      expect(await deps.index.keywordSearch(USER, 'proj-1', 'spindles', 5)).toEqual([]);

      // Accept the entry into a project, then index.
      await store.include(USER, 'proj-1', entry.id, { status: 'accepted', origin: 'researcher' });
      expect(await indexing(deps, inputFor(job, 'indexing'))).toEqual({ outcome: 'advance' });
      expect(await deps.index.keywordSearch(USER, 'proj-1', 'spindles', 5)).not.toEqual([]);
      void sql;
    });
  });

  it('StageError carries the stage and reason', () => {
    const err = new StageError('processing', 'bad file');
    expect(err.stage).toBe('processing');
    expect(err.reason).toBe('bad file');
  });
});
