// @vitest-environment node
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PDFDocument } from 'pdf-lib';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../blob-store';
import { createRateLimiter, createSqlAiStore } from '../ai/ai-store';
import { createAiOcrAdapter } from '../ai/ocr';
import { readAiEnv } from '../ai/providers';
import { createSearchIndex } from '../ai/search-index';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';
import { pdfAdapter, processing, systemClock } from '../ingestion';
import type { StageDeps, StageInput } from '../ingestion';
import { createLibraryStore } from '../library-store';
import type { IngestionJob } from '../library-store';
import { OcrError } from '../ocr';
import type { OcrAdapter, OcrPageInput } from '../ocr';
import type { ExtractedPage } from '../pdf-extract';

const SCANNED_PDF = fileURLToPath(new URL('../../../e2e/fixtures/scanned-paper.pdf', import.meta.url));
const USER = 'user-1';

function fakePdf(pages: ExtractedPage[]): StageDeps['pdf'] {
  return { extractPages: async () => pages };
}

function setup(overrides: Partial<StageDeps> = {}) {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const blobs = sqliteBlobStore(sql);
  const store = createLibraryStore(sql, blobs);
  const deps: StageDeps = {
    store,
    blobs,
    registry: {
      lookupByDoi: async () => ({ outcome: 'not-found' }),
      lookupByTitle: async () => ({ outcome: 'not-found' }),
      search: async () => ({ outcome: 'not-found' }),
    },
    pdf: pdfAdapter,
    index: createSearchIndex(sql),
    fetch: (async () => new Response(null)) as StageDeps['fetch'],
    clock: systemClock,
    ...overrides,
  };
  return { sql, blobs, store, deps };
}

function inputFor(job: IngestionJob): StageInput {
  return { job: { ...job, stage: 'processing' }, userId: USER, context: { owner: 'runner-1', plan: 'free' } };
}

async function queueEntry(
  store: ReturnType<typeof createLibraryStore>,
  pdfBytes: Uint8Array,
  plan: 'free' | 'pro' = 'free',
) {
  const entry = await store.create(USER, plan, { origin: 'researcher', metadata: { title: 'Scanned paper' } });
  await store.putOriginal(USER, entry.id, pdfBytes, 'application/pdf');
  const job = (await store.createJob(USER, { entryId: entry.id }))!;
  return { entry, job };
}

function assertAnchorInvariant(paper: {
  readonly fullText: string;
  readonly blocks: readonly { start: number; end: number }[];
}) {
  for (const block of paper.blocks) {
    expect(block.start).toBeGreaterThanOrEqual(0);
    expect(block.end).toBeGreaterThan(block.start);
    expect(block.end).toBeLessThanOrEqual(paper.fullText.length);
  }
}

describe('processing — OCR for scanned PDF pages', () => {
  it('reads image-only pages from the scanned fixture, maps text to original pages and keeps offsets exact', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const seenInputs: OcrPageInput[] = [];
    let runningSeenAtStart: unknown = null;
    let progressSeenBeforeSecond: unknown = null;
    let storeRef: ReturnType<typeof createLibraryStore> | null = null;

    const ocr: OcrAdapter = {
      async recognizePage(input) {
        if (seenInputs.length === 0) {
          const entry = await storeRef!.get(USER, input.entryId);
          runningSeenAtStart = JSON.parse(entry!.pageNotes!).ocr;
        } else if (input.pageNumber === 2) {
          const entry = await storeRef!.get(USER, input.entryId);
          progressSeenBeforeSecond = JSON.parse(entry!.pageNotes!).ocr;
        }
        seenInputs.push(input);
        if (input.pageNumber === 1) {
          return 'First scanned page heading\n\nCoastal wet-\nlands retain sediment.';
        }
        return 'Second scanned page text about salinity.';
      },
    };

    const { store, deps } = setup({ ocr });
    storeRef = store;
    const { entry, job } = await queueEntry(store, fixture);

    await expect(processing(deps, inputFor(job))).resolves.toEqual({ outcome: 'advance' });

    expect(seenInputs.map((i) => i.pageNumber)).toEqual([1, 2]);
    for (const seen of seenInputs) {
      expect(seen.entryId).toBe(entry.id);
      expect(seen.userId).toBe(USER);
      expect(seen.pageBytes).toBeInstanceOf(Uint8Array);
      const loaded = await PDFDocument.load(seen.pageBytes);
      expect(loaded.getPageCount()).toBe(1);
      expect(seen.signal).toBeInstanceOf(AbortSignal);
    }

    // Notice while running and progress after the first page.
    expect(runningSeenAtStart).toMatchObject({ status: 'running', pages: [1, 2] });
    expect(progressSeenBeforeSecond).toMatchObject({
      status: 'running',
      pages: [1, 2],
      recognizedPages: [1],
    });

    const paper = (await store.getLatestPaperText(USER, entry.id))!;
    expect(paper.pageCount).toBe(2);
    expect(paper.blocks.map((b) => b.page)).toEqual([1, 1, 2]);
    expect(paper.blocks.map((b) => paper.fullText.slice(b.start, b.end))).toEqual([
      'First scanned page heading',
      'Coastal wetlands retain sediment.',
      'Second scanned page text about salinity.',
    ]);
    expect(paper.fullText).toContain('Coastal wetlands retain sediment.');
    expect(paper.fullText).toContain('Second scanned page text about salinity.');
    assertAnchorInvariant(paper);

    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('full-text');
    expect(JSON.parse(after.pageNotes!)).toMatchObject({
      notExtractablePages: [],
      ocr: {
        status: 'completed',
        pages: [1, 2],
        recognizedPages: [1, 2],
      },
    });
    const record = (await store.getRecord(USER, entry.id))!;
    const nonPub = record.dimensions.filter((d) => d.dimensionId !== 'publication');
    expect(nonPub.every((d) => d.state === 'pending')).toBe(true);
  });

  it('falls back to metadata-only with a failure notice when OCR cannot read an all-scanned PDF', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const ocr: OcrAdapter = {
      recognizePage: async () => {
        throw new OcrError('failed', 'The OCR model is unavailable.');
      },
    };
    const { store, deps } = setup({ ocr });
    const { entry, job } = await queueEntry(store, fixture);

    const result = await processing(deps, inputFor(job));
    expect(result).toMatchObject({ outcome: 'succeed' });
    expect(result.outcome === 'succeed' && result.reason).toContain('The OCR model is unavailable.');

    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(JSON.parse(after.pageNotes!)).toMatchObject({
      notExtractablePages: [1, 2],
      ocr: {
        status: 'failed',
        pages: [1, 2],
        failedPages: [1, 2],
        reason: 'The OCR model is unavailable.',
      },
    });
    expect(await store.getLatestPaperText(USER, entry.id)).toBeNull();
    const record = (await store.getRecord(USER, entry.id))!;
    for (const dim of record.dimensions) {
      if (dim.dimensionId === 'publication') continue;
      expect(dim.state).toBe('not-extractable');
      expect(dim.items).toEqual([]);
    }
  });

  it('keeps readable text pages when OCR fails on scanned pages in a mixed PDF', async () => {
    const pages: ExtractedPage[] = [
      { blocks: [{ kind: 'paragraph', text: 'Typed page one text.' }], extractable: true },
      { blocks: [], extractable: false },
    ];
    const ocr: OcrAdapter = {
      recognizePage: async () => {
        throw new OcrError('plan', 'Your plan does not include OCR for scanned PDFs.');
      },
    };
    const { store, deps } = setup({ pdf: fakePdf(pages), ocr });
    const { entry, job } = await queueEntry(store, new Uint8Array(fs.readFileSync(SCANNED_PDF)));

    await expect(processing(deps, inputFor(job))).resolves.toEqual({ outcome: 'advance' });

    const paper = (await store.getLatestPaperText(USER, entry.id))!;
    expect(paper.blocks.map((b) => b.page)).toEqual([1]);
    expect(paper.fullText).toBe('Typed page one text.');
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('full-text');
    expect(JSON.parse(after.pageNotes!)).toMatchObject({
      notExtractablePages: [2],
      ocr: {
        status: 'limited',
        pages: [2],
        failedPages: [2],
        reason: 'Your plan does not include OCR for scanned PDFs.',
      },
    });
  });

  it('caps OCR at 20 pages and records a limited notice for the remaining scanned pages', async () => {
    const pages: ExtractedPage[] = Array.from({ length: 21 }, () => ({ blocks: [], extractable: false }));
    const called: number[] = [];
    const ocr: OcrAdapter = {
      recognizePage: async ({ pageNumber }) => {
        called.push(pageNumber);
        return `Recognised page ${pageNumber}.`;
      },
    };
    const { store, deps } = setup({ pdf: fakePdf(pages), ocr });
    const blank = await PDFDocument.create();
    for (let i = 0; i < 21; i += 1) blank.addPage();
    const { entry, job } = await queueEntry(store, await blank.save());

    await expect(processing(deps, inputFor(job))).resolves.toEqual({ outcome: 'advance' });
    expect(called).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    const paper = (await store.getLatestPaperText(USER, entry.id))!;
    expect(paper.blocks.map((b) => b.page)).toEqual(called);
    expect(paper.blocks.map((b) => paper.fullText.slice(b.start, b.end))).toEqual(
      called.map((n) => `Recognised page ${n}.`),
    );
    assertAnchorInvariant(paper);
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('full-text');
    expect(JSON.parse(after.pageNotes!)).toMatchObject({
      notExtractablePages: [21],
      ocr: {
        status: 'limited',
        pages: called,
        recognizedPages: called,
        reason: expect.stringContaining('at most 20'),
      },
    });
  });

  it('records a timeout failure and falls back to metadata-only for an all-scanned PDF', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const ocr: OcrAdapter = {
      recognizePage: async () => {
        throw new OcrError('timeout', 'Text recognition (OCR) timed out on page 1.');
      },
    };
    const { store, deps } = setup({ ocr });
    const { entry, job } = await queueEntry(store, fixture);

    const result = await processing(deps, inputFor(job));
    expect(result.outcome).toBe('succeed');
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(JSON.parse(after.pageNotes!).ocr).toMatchObject({
      status: 'failed',
      failedPages: [1, 2],
      reason: 'Text recognition (OCR) timed out on page 1.',
    });
  });

  it('falls back to metadata-only when the real adapter is refused by plan, with zero model calls', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const { sql, store, deps: baseDeps } = setup();
    const aiStore = createSqlAiStore(sql);
    let buildModelCalls = 0;
    const ocr = createAiOcrAdapter({
      aiStore,
      env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
      defaultPlan: 'free',
      limiter: createRateLimiter(100, 60_000),
      planAllows: () => false,
      buildModel: () => {
        buildModelCalls += 1;
        return new MockLanguageModelV4({});
      },
    });
    const deps: StageDeps = { ...baseDeps, ocr };
    const { entry, job } = await queueEntry(store, fixture);

    const result = await processing(deps, inputFor(job));
    expect(result.outcome).toBe('succeed');
    expect(buildModelCalls).toBe(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(JSON.parse(after.pageNotes!).ocr).toMatchObject({
      status: 'limited',
      pages: [1, 2],
      reason: expect.stringContaining('plan does not include OCR'),
    });
  });

  it('falls back to metadata-only when the per-minute rate limiter refuses OCR', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const { sql, store, deps: baseDeps } = setup();
    const aiStore = createSqlAiStore(sql);
    let buildModelCalls = 0;
    const ocr = createAiOcrAdapter({
      aiStore,
      env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
      defaultPlan: 'free',
      limiter: { take: async () => false },
      buildModel: () => {
        buildModelCalls += 1;
        return new MockLanguageModelV4({});
      },
    });
    const deps: StageDeps = { ...baseDeps, ocr };
    const { entry, job } = await queueEntry(store, fixture);

    const result = await processing(deps, inputFor(job));
    expect(result.outcome).toBe('succeed');
    expect(buildModelCalls).toBe(0);
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(JSON.parse(after.pageNotes!).ocr).toMatchObject({
      status: 'limited',
      pages: [1, 2],
      reason: expect.stringContaining('Too many AI requests'),
    });
  });

  it('records an unavailable notice when no OCR adapter is configured', async () => {
    const fixture = new Uint8Array(fs.readFileSync(SCANNED_PDF));
    const { store, deps } = setup();
    const { entry, job } = await queueEntry(store, fixture);

    const result = await processing(deps, inputFor(job));
    expect(result.outcome).toBe('succeed');
    const after = (await store.get(USER, entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(JSON.parse(after.pageNotes!).ocr).toMatchObject({
      status: 'unavailable',
      pages: [1, 2],
      failedPages: [1, 2],
      reason: expect.stringContaining('not set up'),
    });
  });
});
