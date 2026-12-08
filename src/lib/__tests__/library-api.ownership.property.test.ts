// @vitest-environment node
/**
 * Property test — Property 34: Ownership returns not-found and never mutates
 * (task 8.2).
 *
 * // Feature: evidence-library, Property 34: Ownership returns not-found and never mutates
 *
 * For any object (Library_Entry, Original_File, Paper_Text, Evidence_Item or
 * Project_Inclusion) and any signed-in Researcher who does not own it, a
 * request naming the object returns the same response as for a non-existent
 * object and leaves the object unchanged.
 *
 * Validates: Requirements 1.3, 1.4, 5.11.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import { memoryBlobStore } from '../blob-store';
import { ANCHORED_DIMENSION_IDS, CONFIDENCES, pendingRecord } from '../evidence-record';
import type { Confidence, DimensionId, EvidenceItem } from '../evidence-record';
import { createLibraryRouter } from '../library-api';
import { createLibraryStore } from '../library-store';
import type {
  AcceptAllResult,
  InclusionStatus,
  LibraryStore,
  Origin,
  PaperTextBlock,
  SourceQuality,
  SourceRelevance,
} from '../library-store';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

/* -------------------------------------------------------------------------- */
/* Test HTTP harness (one listening server, fresh app/store per property run) */
/* -------------------------------------------------------------------------- */

let currentApp: express.Express | null = null;
let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (!currentApp) {
      res.statusCode = 500;
      res.end('No app mounted');
      return;
    }
    currentApp(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}/api/library`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function mountStore(store: LibraryStore): void {
  const app = express();
  app.use('/api/library', (req, res, next) => {
    const userId = req.header('x-user');
    if (!userId) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = userId;
    next();
  });
  app.use(
    '/api/library',
    createLibraryRouter({
      store,
      defaultPlan: 'pro',
      projectTitles: async (_userId, ids) => Object.fromEntries(ids.map((id) => [id, `Project ${id}`])),
    }),
  );
  currentApp = app;
}

interface HttpSnapshot {
  status: number;
  contentType: string | null;
  body: string;
}

async function callApi(path: string, userId: string, method = 'GET'): Promise<HttpSnapshot> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'x-user': userId },
  });
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    body: await res.text(),
  };
}

/* -------------------------------------------------------------------------- */
/* Store state snapshot                                                       */
/* -------------------------------------------------------------------------- */

const LIBRARY_TABLES = [
  'library_entry',
  'paper_text',
  'evidence_item',
  'evidence_dimension',
  'project_inclusion',
  'ingestion_job',
  'duplicate_dismissed',
] as const;

async function snapshotOwnerState(
  sql: Sql,
  store: LibraryStore,
  owner: string,
  entryId: string,
  projectId: string,
  jobId: string,
  versionCount: number,
) {
  const entry = await store.get(owner, entryId);
  const original = await store.readOriginal(owner, entryId);
  const paperTexts = await Promise.all(
    Array.from({ length: versionCount }, (_, i) => store.getPaperText(owner, entryId, i + 1)),
  );
  const record = await store.getRecord(owner, entryId);
  const inclusion = await store.getInclusion(owner, projectId, entryId);
  const job = await store.getJob(owner, jobId);
  const counts: Record<string, number> = {};
  for (const table of LIBRARY_TABLES) {
    const row = await sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = row?.n ?? 0;
  }
  return {
    entry,
    original: original
      ? { bytes: Array.from(original.bytes), mime: original.mime, sha256: original.sha256 }
      : null,
    paperTexts,
    record,
    inclusion,
    job,
    counts,
  };
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

const originArb = fc.constantFrom<Origin>('researcher', 'ai', 'import');
const qualityArb = fc.constantFrom<SourceQuality>('high', 'moderate', 'low', 'not-assessed');
const inclusionStatusArb = fc.constantFrom<InclusionStatus>('candidate', 'accepted', 'rejected');
const relevanceArb = fc.constantFrom<SourceRelevance>('high', 'moderate', 'low', 'not-assessed');
const dimensionIdArb = fc.constantFrom<DimensionId>(...ANCHORED_DIMENSION_IDS);
const confidenceArb = fc.constantFrom<Confidence>(...CONFIDENCES);
const reviewStatusArb = fc.constantFrom<'candidate' | 'accepted'>('candidate', 'accepted');
const mimeArb = fc.constantFrom('application/pdf', 'text/html');

const nonEmptyTextArb = fc
  .string({ minLength: 8, maxLength: 80 })
  .filter((s) => s.trim().length > 0);

const scenarioArb = fc
  .record({
    owner: fc.uuid(),
    other: fc.uuid(),
    missingEntryId: fc.uuid(),
    missingProjectId: fc.uuid(),
    missingItemId: fc.uuid(),
    missingJobId: fc.uuid(),
    projectId: fc.uuid(),
    itemId: fc.uuid(),
    origin: originArb,
    title: nonEmptyTextArb,
    year: fc.integer({ min: 1950, max: 2030 }),
    doiSuffix: fc.stringMatching(/^[a-z0-9]{4,12}$/),
    quality: qualityArb,
    originalBytes: fc.uint8Array({ minLength: 5, maxLength: 128 }),
    originalMime: mimeArb,
    paperTextBodies: fc.array(nonEmptyTextArb, { minLength: 1, maxLength: 3 }),
    dimensionId: dimensionIdArb,
    itemText: nonEmptyTextArb,
    confidence: confidenceArb,
    reviewStatus: reviewStatusArb,
    inclusionStatus: inclusionStatusArb,
    inclusionOrigin: originArb,
    relevance: relevanceArb,
    reason: fc.option(nonEmptyTextArb, { nil: null }),
  })
  .filter(
    (s) =>
      s.owner !== s.other &&
      s.missingProjectId !== s.projectId &&
      s.missingItemId !== s.itemId,
  );

/* -------------------------------------------------------------------------- */
/* Property 34                                                                */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property 34: Ownership returns not-found and never mutates', () => {
  test('non-owner requests match missing-id responses and leave the store unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const sql = memorySql();
        const blobs = memoryBlobStore();
        const store = createLibraryStore(sql, blobs);
        mountStore(store);

        const doi = `10.1234/${s.doiSuffix}`;
        const metadata = { title: s.title, year: s.year, doi };

        // 1. Create owner's objects of every kind: entry, original, Paper_Text,
        //    Evidence_Item, Project_Inclusion, and Ingestion_Job.
        const entry = await store.create(s.owner, 'pro', {
          origin: s.origin,
          metadata,
        });
        await store.setQuality(s.owner, entry.id, s.quality);

        const sha256 = await store.putOriginal(s.owner, entry.id, s.originalBytes, s.originalMime);
        expect(sha256).not.toBeNull();

        for (const body of s.paperTextBodies) {
          const blocks: PaperTextBlock[] = [
            { kind: 'paragraph', page: 1, start: 0, end: body.length, extractable: true },
          ];
          const pt = await store.addPaperTextVersion(s.owner, entry.id, body, blocks, 1);
          expect(pt).not.toBeNull();
        }
        const latestVer = s.paperTextBodies.length;
        const latestBody = s.paperTextBodies[latestVer - 1]!;

        const anchor: PassageAnchor = {
          libraryEntryId: entry.id,
          version: latestVer,
          page: 1,
          start: 0,
          end: latestBody.length,
          quote: latestBody,
        };
        const item: EvidenceItem = {
          id: s.itemId,
          entryId: entry.id,
          dimensionId: s.dimensionId,
          text: s.itemText,
          itemKind: 'stated',
          confidence: s.confidence,
          reviewStatus: s.reviewStatus,
          anchor,
          provenance: extractedProvenance(anchor, { by: 'researcher' }),
        };
        expect(await store.addItem(s.owner, entry.id, item)).not.toBeNull();

        const inclusion = await store.include(s.owner, s.projectId, entry.id, {
          status: s.inclusionStatus,
          origin: s.inclusionOrigin,
          reason: s.reason,
        });
        expect(inclusion).not.toBeNull();
        await store.setRelevance(s.owner, s.projectId, entry.id, s.relevance);

        const job = await store.createJob(s.owner, { entryId: entry.id });
        expect(job).not.toBeNull();

        // Ensure missing IDs do not collide with generated entry/job IDs.
        const missingEntryId = s.missingEntryId === entry.id ? `${s.missingEntryId}-x` : s.missingEntryId;
        const missingJobId = s.missingJobId === job!.id ? `${s.missingJobId}-x` : s.missingJobId;

        const before = await snapshotOwnerState(sql, store, s.owner, entry.id, s.projectId, job!.id, latestVer);

        /* -- HTTP API ownership checks ------------------------------------ */

        // List endpoint returns no entries belonging to owner.
        const listRes = await callApi('/entries', s.other, 'GET');
        expect(listRes.status).toBe(200);
        expect(JSON.parse(listRes.body)).toEqual([]);

        // Mounted detail route: exact identical 404 response for foreign vs missing.
        const foreignDetail = await callApi(`/entries/${entry.id}`, s.other, 'GET');
        const missingDetail = await callApi(`/entries/${missingEntryId}`, s.other, 'GET');
        expect(foreignDetail.status).toBe(404);
        expect(missingDetail.status).toBe(404);
        expect(foreignDetail.contentType).toBe(missingDetail.contentType);
        expect(foreignDetail.body).toBe(missingDetail.body);

        // Original, text and delete routes: 404 for both foreign and missing;
        // when JSON (mounted), bodies must be byte-identical.
        for (const [suffix, method] of [
          ['/original', 'GET'],
          [`/text?version=${latestVer}`, 'GET'],
          ['', 'DELETE'],
        ] as const) {
          const foreignRes = await callApi(`/entries/${entry.id}${suffix}`, s.other, method);
          const missingRes = await callApi(`/entries/${missingEntryId}${suffix}`, s.other, method);
          expect(foreignRes.status).toBe(404);
          expect(missingRes.status).toBe(404);
          if (foreignRes.contentType?.includes('application/json')) {
            expect(missingRes.contentType).toBe(foreignRes.contentType);
            expect(foreignRes.body).toBe(missingRes.body);
          }
        }

        /* -- Store-level ownership checks: Library_Entry ------------------ */

        expect(await store.get(s.other, entry.id)).toEqual(await store.get(s.other, missingEntryId));
        expect(await store.get(s.other, entry.id)).toBeNull();

        expect(await store.owns(s.other, entry.id)).toBe(await store.owns(s.other, missingEntryId));
        expect(await store.owns(s.other, entry.id)).toBe(false);

        expect(await store.list(s.other)).toEqual([]);
        expect(await store.findByDoi(s.other, doi)).toBeNull();
        expect(await store.findBySha256(s.other, sha256!)).toBeNull();
        expect(await store.findDuplicates(s.other, metadata)).toEqual([]);

        expect(await store.update(s.other, entry.id, { metadata: { title: 'Hijacked' } })).toEqual(
          await store.update(s.other, missingEntryId, { metadata: { title: 'Hijacked' } }),
        );
        expect(await store.setQuality(s.other, entry.id, 'low')).toEqual(
          await store.setQuality(s.other, missingEntryId, 'low'),
        );
        expect(await store.deleteEntry(s.other, entry.id)).toBe(await store.deleteEntry(s.other, missingEntryId));
        expect(await store.deleteEntry(s.other, entry.id)).toBe(false);
        expect(await store.dismissDuplicate(s.other, entry.id, missingEntryId)).toBe(
          await store.dismissDuplicate(s.other, missingEntryId, s.missingProjectId),
        );

        /* -- Store-level ownership checks: Original_File ------------------ */

        expect(await store.readOriginal(s.other, entry.id)).toEqual(
          await store.readOriginal(s.other, missingEntryId),
        );
        expect(await store.readOriginal(s.other, entry.id)).toBeNull();

        const forgedBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
        expect(await store.putOriginal(s.other, entry.id, forgedBytes, 'application/pdf')).toEqual(
          await store.putOriginal(s.other, missingEntryId, forgedBytes, 'application/pdf'),
        );
        expect(await store.putOriginal(s.other, entry.id, forgedBytes, 'application/pdf')).toBeNull();

        /* -- Store-level ownership checks: Paper_Text --------------------- */

        expect(await store.latestVersion(s.other, entry.id)).toEqual(
          await store.latestVersion(s.other, missingEntryId),
        );
        expect(await store.getPaperText(s.other, entry.id, latestVer)).toEqual(
          await store.getPaperText(s.other, missingEntryId, latestVer),
        );
        expect(await store.getLatestPaperText(s.other, entry.id)).toEqual(
          await store.getLatestPaperText(s.other, missingEntryId),
        );
        expect(await store.listPaperTextVersions(s.other, entry.id)).toEqual(
          await store.listPaperTextVersions(s.other, missingEntryId),
        );
        const forgedBlocks: PaperTextBlock[] = [
          { kind: 'paragraph', page: 1, start: 0, end: 6, extractable: true },
        ];
        expect(await store.addPaperTextVersion(s.other, entry.id, 'forged', forgedBlocks, 1)).toEqual(
          await store.addPaperTextVersion(s.other, missingEntryId, 'forged', forgedBlocks, 1),
        );

        /* -- Store-level ownership checks: Evidence_Item & Evidence_Record - */

        expect(await store.getRecord(s.other, entry.id)).toEqual(await store.getRecord(s.other, missingEntryId));
        expect(await store.putRecord(s.other, entry.id, pendingRecord(entry.id))).toEqual(
          await store.putRecord(s.other, missingEntryId, pendingRecord(missingEntryId)),
        );
        expect(await store.ensurePendingDimensions(s.other, entry.id)).toEqual(
          await store.ensurePendingDimensions(s.other, missingEntryId),
        );
        expect(await store.setMetadataOnlyRecord(s.other, entry.id)).toEqual(
          await store.setMetadataOnlyRecord(s.other, missingEntryId),
        );
        expect(await store.addItem(s.other, entry.id, item)).toEqual(
          await store.addItem(s.other, missingEntryId, { ...item, entryId: missingEntryId }),
        );
        expect(await store.getItem(s.other, entry.id, s.itemId)).toEqual(
          await store.getItem(s.other, missingEntryId, s.missingItemId),
        );
        expect(await store.acceptItem(s.other, entry.id, s.itemId)).toEqual(
          await store.acceptItem(s.other, missingEntryId, s.missingItemId),
        );
        expect(await store.rejectItem(s.other, entry.id, s.itemId)).toEqual(
          await store.rejectItem(s.other, missingEntryId, s.missingItemId),
        );
        expect(await store.markVerified(s.other, entry.id, s.itemId)).toEqual(
          await store.markVerified(s.other, missingEntryId, s.missingItemId),
        );
        expect(await store.setReviewStatus(s.other, entry.id, s.itemId, 'rejected')).toEqual(
          await store.setReviewStatus(s.other, missingEntryId, s.missingItemId, 'rejected'),
        );
        expect(await store.editItem(s.other, entry.id, s.itemId, { text: 'hijacked' })).toEqual(
          await store.editItem(s.other, missingEntryId, s.missingItemId, { text: 'hijacked' }),
        );
        expect(await store.acceptAll(s.other, entry.id)).toEqual(await store.acceptAll(s.other, missingEntryId));
        const forgedToken: AcceptAllResult = {
          entryId: entry.id,
          acceptedItemIds: [s.itemId],
          acceptedAt: new Date().toISOString(),
          priorAcceptedAt: { [s.itemId]: null },
        };
        const missingToken: AcceptAllResult = { ...forgedToken, entryId: missingEntryId };
        expect(await store.undoAcceptAll(s.other, forgedToken)).toEqual(
          await store.undoAcceptAll(s.other, missingToken),
        );
        expect(await store.setDimensionState(s.other, entry.id, s.dimensionId, 'absent')).toEqual(
          await store.setDimensionState(s.other, missingEntryId, s.dimensionId, 'absent'),
        );

        /* -- Store-level ownership checks: Project_Inclusion -------------- */

        expect(await store.getInclusion(s.other, s.projectId, entry.id)).toEqual(
          await store.getInclusion(s.other, s.missingProjectId, missingEntryId),
        );
        expect(await store.listInclusions(s.other, s.projectId)).toEqual(
          await store.listInclusions(s.other, s.missingProjectId),
        );
        expect(await store.projectsIncluding(s.other, entry.id)).toEqual(
          await store.projectsIncluding(s.other, missingEntryId),
        );
        expect(
          await store.include(s.other, s.projectId, entry.id, { status: 'accepted', origin: 'researcher' }),
        ).toEqual(
          await store.include(s.other, s.missingProjectId, missingEntryId, {
            status: 'accepted',
            origin: 'researcher',
          }),
        );
        expect(await store.setInclusionStatus(s.other, s.projectId, entry.id, 'rejected')).toEqual(
          await store.setInclusionStatus(s.other, s.missingProjectId, missingEntryId, 'rejected'),
        );
        expect(await store.setRelevance(s.other, s.projectId, entry.id, 'low')).toEqual(
          await store.setRelevance(s.other, s.missingProjectId, missingEntryId, 'low'),
        );
        expect(await store.removeInclusion(s.other, s.projectId, entry.id)).toBe(
          await store.removeInclusion(s.other, s.missingProjectId, missingEntryId),
        );
        await sql.batch(store.inclusionRemovalStatements(s.other, s.projectId));

        /* -- Store-level ownership checks: Ingestion_Job ------------------ */

        expect(await store.createJob(s.other, { entryId: entry.id })).toEqual(
          await store.createJob(s.other, { entryId: missingEntryId }),
        );
        expect(await store.getJob(s.other, job!.id)).toEqual(await store.getJob(s.other, missingJobId));
        expect(await store.getJobForEntry(s.other, entry.id)).toEqual(
          await store.getJobForEntry(s.other, missingEntryId),
        );
        expect(await store.listJobs(s.other)).toEqual([]);
        expect(await store.jobsByIds(s.other, [job!.id])).toEqual(await store.jobsByIds(s.other, [missingJobId]));
        expect(await store.retryJob(s.other, job!.id, new Date().toISOString())).toEqual(
          await store.retryJob(s.other, missingJobId, new Date().toISOString()),
        );

        /* -- Store immutability check ------------------------------------- */

        const after = await snapshotOwnerState(sql, store, s.owner, entry.id, s.projectId, job!.id, latestVer);
        expect(after).toEqual(before);
      }),
      { numRuns: 100 },
    );
  }, 30_000);
});
