// @vitest-environment node
/**
 * Verification tests for Task 16.1: server-side E2E mocks (`src/lib/e2e-mocks.ts`)
 * and fixtures (`e2e/fixtures/sample-paper.pdf`, `e2e/fixtures/sample-reference.bib`).
 *
 * Validates Requirement 20.1: deterministic Scholarly_Registry + AI mocks with
 * zero real outbound requests, 2-page PDF text-layer extraction, DOI verification,
 * grounded `findings` extraction passing `resolveAnchor`, and BibTeX metadata-only
 * ingestion.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { resolveAnchor } from '../../data/anchor';
import { createSqlAiStore } from '../ai/ai-store';
import { sqliteBlobStore } from '../blob-store';
import {
  createE2eBuildModel,
  createE2eRegistryFetch,
  E2E_METADATA_ONLY_DOI,
  E2E_METADATA_ONLY_TITLE,
  E2E_PAPER_DOI,
  E2E_PAPER_TITLE,
  e2eMockEnv,
  e2eMocksEnabled,
} from '../e2e-mocks';
import { codeTranscript } from '../ai/code';
import { ANCHORED_DIMENSION_IDS, dimensionOf } from '../evidence-record';
import { runTick } from '../ingestion';
import { aiPlanOwnerResolver, ingestionDeps } from '../ingestion-runner';
import { createLibraryStore } from '../library-store';
import { extractPaperTextFromPdf, extractPdfPages } from '../pdf-extract';
import { parseReferenceFile } from '../reference-io';
import { ensureSchema } from '../schema';
import { createScholarlyRegistry, readRegistryEnv } from '../scholarly-registry';
import { sqliteSql } from '../sql';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PDF_FIXTURE = path.join(ROOT, 'e2e', 'fixtures', 'sample-paper.pdf');
const BIB_FIXTURE = path.join(ROOT, 'e2e', 'fixtures', 'sample-reference.bib');

describe('e2e fixtures', () => {
  it('sample-paper.pdf extracts 2 readable pages containing the fixture DOI', async () => {
    const bytes = new Uint8Array(fs.readFileSync(PDF_FIXTURE));
    const pages = await extractPdfPages(bytes);
    expect(pages).toHaveLength(2);
    expect(pages[0]!.extractable).toBe(true);
    expect(pages[1]!.extractable).toBe(true);
    expect(pages[0]!.blocks.length).toBeGreaterThan(0);
    expect(pages[1]!.blocks.length).toBeGreaterThan(0);

    const paper = await extractPaperTextFromPdf(bytes);
    expect(paper.pageCount).toBe(2);
    expect(paper.notExtractablePages).toEqual([]);
    expect(paper.fullText).toContain(E2E_PAPER_DOI);
    expect(paper.fullText).toContain(E2E_PAPER_TITLE);
    expect(paper.fullText).toContain('recalled 42 percent more primary findings');
    expect(paper.fullText).toContain('reduced citation verification errors by 68 percent');
  });

  it('sample-reference.bib parses into 1 reference with the metadata-only fixture DOI', () => {
    const text = fs.readFileSync(BIB_FIXTURE, 'utf8');
    const parsed = parseReferenceFile('sample-reference.bib', text);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.records[0]!.title).toBe(E2E_METADATA_ONLY_TITLE);
    expect(parsed.records[0]!.doi).toBe(E2E_METADATA_ONLY_DOI);
  });
});

describe('e2e mocks (E2E_MOCKS=1)', () => {
  it('AI mock proposes span-anchored codes from the transcript prompt block', async () => {
    const model = createE2eBuildModel()(
      {
        id: 'google:gemini-3.8-flash',
        provider: 'google',
        model: 'gemini-3.8-flash',
        label: 'Mock',
        description: '',
        tier: 'standard',
        price: null,
      },
      'e2e-mock-key',
      {} as never,
    );
    const rows = [
      { rowIndex: 0, line: '1', speaker: 'Interviewer', text: 'How do you handle shift handoffs?', startMs: null, endMs: null },
      { rowIndex: 1, line: '2', speaker: 'P1', text: 'We lose track when shifts change.', startMs: null, endMs: null },
      { rowIndex: 2, line: '3', speaker: 'P2', text: 'The checklist helps a lot.', startMs: null, endMs: null },
      { rowIndex: 3, line: '4', speaker: 'P1', text: 'Sometimes the checklist is ignored.', startMs: null, endMs: null },
    ];
    const result = await codeTranscript(model, {
      projectTitle: 'Handoffs',
      datasetTitle: 'Interview',
      datasetVersionNumber: 1,
      rows,
    });
    expect(result.output.codes.map((c) => c.label)).toEqual([
      'Coordination breakdown',
      'Checklist support',
      'Checklist bypass',
      'Workload pressure',
    ]);
    for (const code of result.output.codes) {
      const row = rows[code.rowIndex]!;
      expect(row.text.slice(code.startOffset, code.endOffset)).toBe(code.quote);
    }
  });

  it('e2eMocksEnabled is true only when E2E_MOCKS=1 and not production', () => {
    expect(e2eMocksEnabled({ E2E_MOCKS: '1' })).toBe(true);
    expect(e2eMocksEnabled({ E2E_MOCKS: '1', NODE_ENV: 'development' })).toBe(true);
    expect(e2eMocksEnabled({ E2E_MOCKS: '1', NODE_ENV: 'production' })).toBe(false);
    expect(e2eMocksEnabled({ E2E_MOCKS: '0' })).toBe(false);
    expect(e2eMocksEnabled({})).toBe(false);
  });

  it('registry mock verifies sample-paper DOI, marks BibTeX DOI non-OA, and blocks unknown URLs', async () => {
    const fetchMock = createE2eRegistryFetch();
    const registry = createScholarlyRegistry(readRegistryEnv({}), fetchMock);

    const paperLookup = await registry.lookupByDoi(E2E_PAPER_DOI);
    expect(paperLookup.outcome).toBe('found');
    if (paperLookup.outcome === 'found') {
      expect(paperLookup.record.title).toBe(E2E_PAPER_TITLE);
      expect(paperLookup.record.doi).toBe(E2E_PAPER_DOI);
      expect(paperLookup.record.openAccess).toBe(true);
    }

    const bibLookup = await registry.lookupByDoi(E2E_METADATA_ONLY_DOI);
    expect(bibLookup.outcome).toBe('found');
    if (bibLookup.outcome === 'found') {
      expect(bibLookup.record.title).toBe(E2E_METADATA_ONLY_TITLE);
      expect(bibLookup.record.openAccess).toBe(false);
    }

    const unknownLookup = await registry.lookupByDoi('10.9999/does-not-exist');
    expect(unknownLookup.outcome).toBe('not-found');

    const blocked = await fetchMock('https://example.com/should-not-hit-network');
    expect(blocked.status).toBe(404);
  });

  it('drives sample-paper.pdf and sample-reference.bib end-to-end through ingestionDeps with zero external requests', async () => {
    const db = new Database(':memory:');
    ensureSchema(db);
    const sql = sqliteSql(db);
    const blobs = sqliteBlobStore(sql);
    const env = e2eMockEnv({ NODE_ENV: 'development' });
    const deps = ingestionDeps({
      sql,
      blobs,
      env,
      fetch: createE2eRegistryFetch(),
      buildModel: createE2eBuildModel(),
    });
    const store = createLibraryStore(sql, blobs);
    const ownerResolver = aiPlanOwnerResolver(store, createSqlAiStore(sql), 'pro');

    const userId = 'e2e-user-1';
    const pdfBytes = new Uint8Array(fs.readFileSync(PDF_FIXTURE));
    const createdPdf = await store.createEntryWithJob(userId, 'pro', {
      origin: 'researcher',
      contentState: 'processing',
      metadata: {},
      original: { bytes: pdfBytes, mime: 'application/pdf' },
    });

    const tick1 = await runTick(deps, { owner: 'e2e-runner', ownerResolver });
    expect(tick1).toEqual({
      kind: 'done',
      jobId: createdPdf.job.id,
      stage: 'indexing',
      status: 'succeeded',
      swept: [],
    });

    const pdfEntry = await store.get(userId, createdPdf.entry.id);
    expect(pdfEntry?.contentState).toBe('full-text');
    expect(pdfEntry?.verificationStatus).toBe('verified');
    expect(pdfEntry?.metadata.title).toBe(E2E_PAPER_TITLE);
    expect(pdfEntry?.metadata.doi).toBe(E2E_PAPER_DOI);

    const paperText = await store.getLatestPaperText(userId, createdPdf.entry.id);
    expect(paperText).not.toBeNull();
    expect(paperText!.pageCount).toBe(2);

    const record = await store.getRecord(userId, createdPdf.entry.id);
    expect(record).not.toBeNull();
    const findings = dimensionOf(record!, 'findings');
    expect(findings).toBeDefined();
    expect(findings!.state).toBe('found');
    expect(findings!.items.length).toBeGreaterThanOrEqual(2);
    for (const item of findings!.items) {
      expect(item.reviewStatus).toBe('candidate');
      expect(['supported', 'partially-supported', 'uncertain']).toContain(item.confidence);
      expect(item.anchor).not.toBeNull();
      const resolution = resolveAnchor(paperText!, item.anchor!);
      expect(resolution.resolved).toBe(true);
    }

    // Now ingest the BibTeX entry (no Original_File -> metadata-only, succeeded).
    const bibText = fs.readFileSync(BIB_FIXTURE, 'utf8');
    const parsed = parseReferenceFile('sample-reference.bib', bibText);
    const createdBib = await store.createEntryWithJob(userId, 'pro', {
      origin: 'researcher',
      contentState: 'processing',
      metadata: parsed.records[0]!,
    });

    const tick2 = await runTick(deps, { owner: 'e2e-runner', ownerResolver });
    expect(tick2.kind).toBe('done');
    if (tick2.kind === 'done') {
      expect(tick2.status).toBe('succeeded');
    }

    const bibEntry = await store.get(userId, createdBib.entry.id);
    expect(bibEntry?.contentState).toBe('metadata-only');
    expect(bibEntry?.metadata.title).toBe(E2E_METADATA_ONLY_TITLE);

    const bibRecord = await store.getRecord(userId, createdBib.entry.id);
    for (const dimId of ANCHORED_DIMENSION_IDS) {
      expect(dimensionOf(bibRecord!, dimId)?.state).toBe('not-extractable');
    }
  });
});
