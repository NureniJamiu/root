// @vitest-environment node
/**
 * Property test — Property 35: PDF upload gating predicate (task 8.4).
 *
 * // Feature: evidence-library, Property 35: PDF upload gating predicate
 *
 * For any uploaded file bytes, the Evidence_Library accepts the upload as a
 * content entry if and only if the length is between 1 and 26,214,400 bytes
 * and the content begins with the `%PDF-` signature, and otherwise rejects it
 * without creating or changing any Library_Entry, Project_Inclusion or
 * Ingestion_Job.
 *
 * Validates: Requirements 2.1, 2.2.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createLibraryRouter, isValidPdfUpload, PDF_GATE_ERROR, PDF_MAX_BYTES } from '../library-api';
import { createLibraryStore } from '../library-store';
import type { LibraryStore } from '../library-store';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

/* -------------------------------------------------------------------------- */
/* Independent reference predicate & signature constants                      */
/* -------------------------------------------------------------------------- */

const PDF_SIGNATURE = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"

/** Independent oracle for Property 35 (Requirements 2.1, 2.2). */
function expectedPdfGate(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 1 || bytes.byteLength > PDF_MAX_BYTES) return false;
  if (bytes.byteLength < PDF_SIGNATURE.byteLength) return false;
  for (let i = 0; i < PDF_SIGNATURE.byteLength; i++) {
    if (bytes[i] !== PDF_SIGNATURE[i]) return false;
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Test HTTP harness (one listening server, fresh app/store per property run) */
/* -------------------------------------------------------------------------- */

let currentApp: express.Express | null = null;
let server: http.Server;
let baseUrl = '';

/**
 * Single reusable backing buffer for 25 MB boundary checks so 100 property
 * runs never allocate gigabytes of temporary buffers.
 */
let sharedBoundaryBuf: Uint8Array | null = null;

beforeAll(async () => {
  sharedBoundaryBuf = new Uint8Array(PDF_MAX_BYTES + 128);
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
  sharedBoundaryBuf = null;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function mountStore(store: LibraryStore, scheduleTick: () => void): void {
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
      scheduleTick,
    }),
  );
  currentApp = app;
}

/* -------------------------------------------------------------------------- */
/* Store state snapshot (entries, inclusions, jobs, and table row counts)     */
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

async function snapshotStoreState(sql: Sql) {
  const entries = await sql.all<Record<string, unknown>>(
    'SELECT * FROM library_entry ORDER BY id',
  );
  const inclusions = await sql.all<Record<string, unknown>>(
    'SELECT * FROM project_inclusion ORDER BY projectId, entryId',
  );
  const jobs = await sql.all<Record<string, unknown>>(
    'SELECT * FROM ingestion_job ORDER BY id',
  );
  const counts: Record<string, number> = {};
  for (const table of LIBRARY_TABLES) {
    const row = await sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    counts[table] = row?.n ?? 0;
  }
  return { entries, inclusions, jobs, counts };
}

/** Seed one pre-existing entry + inclusion + job so rejections prove non-mutation. */
async function seedExistingState(store: LibraryStore, userId: string, projectId: string): Promise<void> {
  const seedPdf = new TextEncoder().encode('%PDF-1.7\n%seed-entry-do-not-collide-with-generated-payloads\n%%EOF\n');
  await store.createEntryWithJob(userId, 'pro', {
    origin: 'researcher',
    contentState: 'processing',
    metadata: { title: 'Existing Seeded Paper' },
    original: { bytes: seedPdf, mime: 'application/pdf' },
    projectId,
    inclusionOrigin: 'researcher',
  });
}

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

const NEAR_MISS_HEADERS: readonly Uint8Array[] = [
  new TextEncoder().encode('%PDF '),
  new TextEncoder().encode('%pdf-'),
  new TextEncoder().encode(' %PDF'),
  new TextEncoder().encode('\0%PDF'),
  new TextEncoder().encode('%PDF_'),
  new TextEncoder().encode('x%PDF'),
  new TextEncoder().encode('<!DOC'),
  new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]), // ZIP/DOCX magic
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]), // PNG magic
  new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00]),
];

const headerBytesArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant(PDF_SIGNATURE) },
  { weight: 4, arbitrary: fc.constantFrom(...NEAR_MISS_HEADERS) },
  { weight: 2, arbitrary: fc.uint8Array({ minLength: 5, maxLength: 5 }) },
);

const boundaryLengthArb = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom(
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      PDF_MAX_BYTES - 1,
      PDF_MAX_BYTES,
      PDF_MAX_BYTES + 1,
      PDF_MAX_BYTES + 2,
      PDF_MAX_BYTES + 64,
    ),
  },
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 4096 }) },
  { weight: 3, arbitrary: fc.integer({ min: PDF_MAX_BYTES - 64, max: PDF_MAX_BYTES + 64 }) },
);

const filenameArb = fc.constantFrom(
  '',
  'paper.pdf',
  'PAPER.PDF',
  'notes.txt',
  'manuscript.docx',
  'archive.bin',
  'download',
  'preprint.tar.gz',
  'scan.png',
);

const nonJsonContentTypeArb = fc.constantFrom(
  'application/pdf',
  'application/octet-stream',
  'text/plain',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
);

const httpPayloadArb = fc.oneof(
  // Empty file (0 bytes)
  { weight: 2, arbitrary: fc.constant(new Uint8Array(0)) },
  // Short files (1–4 bytes, shorter than `%PDF-`)
  { weight: 2, arbitrary: fc.uint8Array({ minLength: 1, maxLength: 4 }) },
  // Valid `%PDF-` signature + arbitrary tail (0..1024 bytes)
  {
    weight: 4,
    arbitrary: fc.uint8Array({ minLength: 0, maxLength: 1024 }).map((tail) => {
      const out = new Uint8Array(PDF_SIGNATURE.byteLength + tail.byteLength);
      out.set(PDF_SIGNATURE, 0);
      out.set(tail, PDF_SIGNATURE.byteLength);
      return out;
    }),
  },
  // Near-miss header + arbitrary tail (0..1024 bytes)
  {
    weight: 4,
    arbitrary: fc
      .tuple(fc.constantFrom(...NEAR_MISS_HEADERS), fc.uint8Array({ minLength: 0, maxLength: 1024 }))
      .map(([header, tail]) => {
        const out = new Uint8Array(header.byteLength + tail.byteLength);
        out.set(header, 0);
        out.set(tail, header.byteLength);
        return out;
      }),
  },
  // Completely arbitrary bytes
  { weight: 2, arbitrary: fc.uint8Array({ minLength: 0, maxLength: 1024 }) },
);

/* -------------------------------------------------------------------------- */
/* Property 35                                                                */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property 35: PDF upload gating predicate', () => {
  test('isValidPdfUpload accepts iff length is 1..26,214,400 bytes and bytes begin with %PDF-', () => {
    fc.assert(
      fc.property(boundaryLengthArb, headerBytesArb, (length, header) => {
        const buf = sharedBoundaryBuf!;
        // Write header bytes (up to length) into the shared buffer without allocating 25 MB per run.
        const copyLen = Math.min(length, header.byteLength);
        for (let i = 0; i < copyLen; i++) {
          buf[i] = header[i]!;
        }
        const view = buf.subarray(0, length);

        const actual = isValidPdfUpload(view);
        const expected = expectedPdfGate(view);
        expect(actual).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });

  test('POST /api/library/entries accepts iff %PDF- within size limits regardless of filename/MIME, and rejections leave entries, inclusions and jobs unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.uuid(),
        fc.option(fc.uuid(), { nil: undefined }),
        filenameArb,
        nonJsonContentTypeArb,
        httpPayloadArb,
        async (userId, seedProjectId, uploadProjectId, filename, contentType, payload) => {
          const sql = memorySql();
          const blobs = memoryBlobStore();
          const store = createLibraryStore(sql, blobs);
          let ticks = 0;
          mountStore(store, () => {
            ticks += 1;
          });

          await seedExistingState(store, userId, seedProjectId);
          const before = await snapshotStoreState(sql);

          const headers: Record<string, string> = {
            'x-user': userId,
            'content-type': contentType,
          };
          if (filename) headers['x-filename'] = filename;
          if (uploadProjectId) headers['x-project-id'] = uploadProjectId;

          const res = await fetch(`${baseUrl}/entries`, {
            method: 'POST',
            headers,
            body: payload,
          });
          const body = (await res.json()) as Record<string, unknown>;
          const shouldAccept = expectedPdfGate(payload);

          if (shouldAccept) {
            expect(res.status).toBe(201);
            const entry = body.entry as { id: string; origin: string; contentState: string };
            const job = body.job as { id: string; entryId: string; status: string };
            expect(entry.origin).toBe('researcher');
            expect(entry.contentState).toBe('processing');
            expect(job.entryId).toBe(entry.id);
            expect(job.status).toBe('queued');
            expect(ticks).toBe(1);

            const storedEntry = await store.get(userId, entry.id);
            expect(storedEntry).not.toBeNull();
            expect(storedEntry?.contentState).toBe('processing');

            const storedJob = await store.getJob(userId, job.id);
            expect(storedJob?.status).toBe('queued');

            if (uploadProjectId) {
              const inclusion = await store.getInclusion(userId, uploadProjectId, entry.id);
              expect(inclusion?.status).toBe('accepted');
              expect(inclusion?.origin).toBe('researcher');
            }
          } else {
            expect(res.status).toBe(400);
            expect(body.code).toBe('invalid');
            expect(body.error).toBe(PDF_GATE_ERROR);
            expect(String(body.error)).toMatch(/pdf/i);
            expect(String(body.error)).toMatch(/25\s*mb/i);
            expect(ticks).toBe(0);

            const after = await snapshotStoreState(sql);
            expect(after).toEqual(before);
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 30_000);

  test('POST /api/library/entries enforces exact 0 B, 25 MB, and 25 MB + 1 B boundaries without mutating state on rejection', async () => {
    const cases: Array<{
      label: string;
      length: number;
      withPdfSig: boolean;
      expectedStatus: number;
      accepted: boolean;
    }> = [
      { label: '0 bytes', length: 0, withPdfSig: false, expectedStatus: 400, accepted: false },
      { label: 'exactly 25 MB with %PDF-', length: PDF_MAX_BYTES, withPdfSig: true, expectedStatus: 201, accepted: true },
      { label: 'exactly 25 MB without %PDF-', length: PDF_MAX_BYTES, withPdfSig: false, expectedStatus: 400, accepted: false },
      { label: '25 MB + 1 byte with %PDF-', length: PDF_MAX_BYTES + 1, withPdfSig: true, expectedStatus: 413, accepted: false },
      { label: '25 MB + 1 byte without %PDF-', length: PDF_MAX_BYTES + 1, withPdfSig: false, expectedStatus: 413, accepted: false },
    ];

    const buf = sharedBoundaryBuf!;

    for (const c of cases) {
      const sql = memorySql();
      const blobs = memoryBlobStore();
      const store = createLibraryStore(sql, blobs);
      let ticks = 0;
      mountStore(store, () => {
        ticks += 1;
      });

      const userId = 'boundary-user';
      const projectId = 'boundary-project';
      await seedExistingState(store, userId, projectId);
      const before = await snapshotStoreState(sql);

      if (c.length > 0) {
        if (c.withPdfSig) {
          buf.set(PDF_SIGNATURE, 0);
        } else {
          buf.set(NEAR_MISS_HEADERS[0]!, 0);
        }
      }
      const payload = buf.subarray(0, c.length);

      const res = await fetch(`${baseUrl}/entries`, {
        method: 'POST',
        headers: {
          'x-user': userId,
          'content-type': 'application/octet-stream',
          'x-filename': 'boundary-upload.bin',
          'x-project-id': projectId,
        },
        body: payload,
      });
      const body = (await res.json()) as Record<string, unknown>;

      expect(res.status, c.label).toBe(c.expectedStatus);
      if (c.accepted) {
        const entry = body.entry as { id: string; origin: string; contentState: string };
        const job = body.job as { status: string };
        expect(entry.origin, c.label).toBe('researcher');
        expect(entry.contentState, c.label).toBe('processing');
        expect(job.status, c.label).toBe('queued');
        expect(ticks, c.label).toBe(1);
      } else {
        expect(body.error, c.label).toBe(PDF_GATE_ERROR);
        expect(String(body.error), c.label).toMatch(/pdf/i);
        expect(String(body.error), c.label).toMatch(/25\s*mb/i);
        expect(ticks, c.label).toBe(0);
        const after = await snapshotStoreState(sql);
        expect(after, c.label).toEqual(before);
      }
    }
  }, 30_000);
});
