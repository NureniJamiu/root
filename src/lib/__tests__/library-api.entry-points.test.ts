// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createLibraryRouter, PDF_MAX_BYTES, URL_MAX_LENGTH } from '../library-api';
import type { DuplicateNotice, LibraryRouterOptions } from '../library-api';
import { createLibraryStore } from '../library-store';
import type { IngestionJob, LibraryEntry, LibraryStore } from '../library-store';
import type { ScholarlyRegistry } from '../scholarly-registry';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const USER = 'user-1';
const PROJECT = 'proj-1';
const VALID_PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');

function makeRegistry(overrides: Partial<ScholarlyRegistry> = {}): ScholarlyRegistry {
  return {
    lookupByDoi: vi.fn(async () => ({ outcome: 'not-found' as const })),
    lookupByTitle: vi.fn(async () => ({ outcome: 'not-found' as const })),
    search: vi.fn(async () => ({ outcome: 'not-found' as const })),
    ...overrides,
  };
}

async function start(overrides: Partial<LibraryRouterOptions> = {}) {
  const sql = memorySql();
  const store = createLibraryStore(sql, memoryBlobStore());
  const scheduleTick = vi.fn();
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
      ...overrides,
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library`;

  const postEntry = (init: {
    query?: string;
    body?: unknown;
    rawBody?: Uint8Array;
    contentType?: string;
    user?: string;
  }) =>
    fetch(`${base}/entries${init.query ? `?${init.query}` : ''}`, {
      method: 'POST',
      headers: {
        'content-type': init.contentType ?? (init.rawBody !== undefined ? 'application/pdf' : 'application/json'),
        'x-user': init.user ?? USER,
      },
      ...(init.rawBody !== undefined
        ? { body: Buffer.from(init.rawBody) }
        : { body: JSON.stringify(init.body) }),
    });

  return { store, postEntry, scheduleTick };
}

async function expectNothingCreated(
  store: LibraryStore,
  scheduleTick: ReturnType<typeof vi.fn>,
  projectId: string = PROJECT,
): Promise<void> {
  expect(await store.list(USER)).toEqual([]);
  expect(await store.listJobs(USER)).toEqual([]);
  expect(await store.listInclusions(USER, projectId)).toEqual([]);
  expect(scheduleTick).not.toHaveBeenCalled();
}

describe('POST /api/library/entries — DOI rejections and registry unavailability (Reqs 2.5, 2.12)', () => {
  it.each([
    ['empty string', ''],
    ['whitespace only', '   \t\n  '],
    ['missing 10. prefix', '11.1234/abc'],
    ['plain words', 'not-a-doi'],
    ['missing slash and suffix', '10.1234'],
    ['empty suffix after slash', '10.1234/'],
    ['prefixed empty suffix', 'https://doi.org/10.1234/'],
    ['doi: prefix with invalid shape', 'doi:invalid'],
  ])('rejects invalid DOI shape (%s) naming the DOI format reason and creates nothing', async (_label, doi) => {
    const registry = makeRegistry();
    const { store, postEntry, scheduleTick } = await start({ registry });

    const res = await postEntry({ body: { kind: 'doi', doi, projectId: PROJECT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/DOI/i);
    expect(body.error).toMatch(/10\./);
    expect(registry.lookupByDoi).not.toHaveBeenCalled();
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects a DOI with no Scholarly_Registry record (not-found) and creates nothing', async () => {
    const registry = makeRegistry({
      lookupByDoi: vi.fn(async () => ({ outcome: 'not-found' as const })),
    });
    const { store, postEntry, scheduleTick } = await start({ registry });

    const res = await postEntry({ body: { kind: 'doi', doi: '10.1234/does.not.exist', projectId: PROJECT } });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('not-found');
    expect(body.error).toMatch(/no scholarly registry record/i);
    expect(registry.lookupByDoi).toHaveBeenCalledTimes(1);
    await expectNothingCreated(store, scheduleTick);
  });

  it('returns the registry-unavailable message when the registry is unreachable or times out (Req 2.12)', async () => {
    const registry = makeRegistry({
      lookupByDoi: vi.fn(async () => ({ outcome: 'unreachable' as const, reason: 'timeout' })),
    });
    const { store, postEntry, scheduleTick } = await start({ registry });

    const res = await postEntry({ body: { kind: 'doi', doi: '10.1234/slow.paper', projectId: PROJECT } });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('registry-unavailable');
    expect(body.error).toMatch(/scholarly registry is unavailable/i);
    expect(body.error).toMatch(/try again/i);
    await expectNothingCreated(store, scheduleTick);
  });

  it('returns the registry-unavailable message when no registry client is configured (Req 2.12)', async () => {
    const { store, postEntry, scheduleTick } = await start();

    const res = await postEntry({ body: { kind: 'doi', doi: '10.1234/no.client', projectId: PROJECT } });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('registry-unavailable');
    expect(body.error).toMatch(/scholarly registry is unavailable/i);
    expect(body.error).toMatch(/try again/i);
    await expectNothingCreated(store, scheduleTick);
  });
});

describe('POST /api/library/entries — URL rejections (Req 2.5)', () => {
  it('rejects an empty URL and creates nothing', async () => {
    const fakeFetch = vi.fn();
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({ body: { kind: 'url', url: '   ', projectId: PROJECT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/web address/i);
    expect(fakeFetch).not.toHaveBeenCalled();
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects a URL longer than 2,048 characters and creates nothing', async () => {
    const fakeFetch = vi.fn();
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });
    const tooLong = `https://example.org/${'a'.repeat(URL_MAX_LENGTH)}`;
    expect(tooLong.length).toBeGreaterThan(URL_MAX_LENGTH);

    const res = await postEntry({ body: { kind: 'url', url: tooLong, projectId: PROJECT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/2,048/);
    expect(fakeFetch).not.toHaveBeenCalled();
    await expectNothingCreated(store, scheduleTick);
  });

  it.each([
    ['ftp', 'ftp://example.org/paper.pdf'],
    ['file', 'file:///etc/passwd'],
    ['javascript', 'javascript:alert(1)'],
    ['data', 'data:text/html,<h1>hi</h1>'],
    ['unparseable', 'not a valid url'],
  ])('rejects non-http(s) scheme (%s) naming http/https and creates nothing', async (_label, url) => {
    const fakeFetch = vi.fn();
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({ body: { kind: 'url', url, projectId: PROJECT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/http/i);
    expect(body.error).toMatch(/https/i);
    expect(fakeFetch).not.toHaveBeenCalled();
    await expectNothingCreated(store, scheduleTick);
  });

  it.each([
    ['loopback IPv4', 'http://127.0.0.1/paper'],
    ['localhost', 'http://localhost/paper'],
    ['RFC1918 10/8', 'http://10.0.0.5/paper'],
    ['RFC1918 192.168/16', 'http://192.168.1.10/paper'],
    ['link-local metadata', 'http://169.254.169.254/latest/meta-data/'],
    ['loopback IPv6', 'http://[::1]/paper'],
  ])('rejects private/local SSRF address (%s) naming public-address checks and creates nothing', async (_label, url) => {
    const fakeFetch = vi.fn();
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({ body: { kind: 'url', url, projectId: PROJECT } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/public-address/i);
    expect(fakeFetch).not.toHaveBeenCalled();
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects a redirect to a private address naming public-address checks and creates nothing', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1/internal' },
      }),
    );
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/redirect-to-private', projectId: PROJECT },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/redirect/i);
    expect(body.error).toMatch(/public-address/i);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects when the URL fetch times out naming the 30-second timeout and creates nothing', async () => {
    const fakeFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException('Timed out', 'TimeoutError'));
          return;
        }
        signal?.addEventListener('abort', () => {
          reject(signal.reason ?? new DOMException('Timed out', 'TimeoutError'));
        });
      });
    });
    const { store, postEntry, scheduleTick } = await start({
      fetch: fakeFetch,
      urlTimeoutMs: 30,
    });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/hangs', projectId: PROJECT },
    });
    expect(res.status).toBe(504);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('timeout');
    expect(body.error).toMatch(/30 seconds/i);
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects a response whose Content-Length exceeds 25 MB naming the 25 MB limit and creates nothing', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(VALID_PDF, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(PDF_MAX_BYTES + 1),
        },
      }),
    );
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/huge.pdf', projectId: PROJECT },
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('too-large');
    expect(body.error).toMatch(/25 MB/i);
    await expectNothingCreated(store, scheduleTick);
  });

  it('rejects a streamed response exceeding 25 MB without Content-Length and creates nothing', async () => {
    const chunkSize = 1024 * 1024; // 1 MiB
    const chunk = new Uint8Array(chunkSize);
    chunk.set(new TextEncoder().encode('%PDF-1.7\n'));
    let sent = 0;

    const fakeFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > PDF_MAX_BYTES) {
            controller.close();
            return;
          }
          sent += chunkSize;
          controller.enqueue(chunk);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    });
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/streamed-huge.pdf', projectId: PROJECT },
    });
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('too-large');
    expect(body.error).toMatch(/25 MB/i);
    await expectNothingCreated(store, scheduleTick);
  });

  it.each([
    ['text/plain', 'text/plain; charset=utf-8', 'just plain text'],
    ['image/png', 'image/png', 'fake png bytes'],
    ['application/json', 'application/json', '{"hello":"world"}'],
    ['mislabeled PDF without %PDF- signature', 'application/pdf', '<html>not a pdf</html>'],
  ])('rejects unsupported media type (%s) naming HTML/PDF and creates nothing', async (_label, contentType, payload) => {
    const fakeFetch = vi.fn(async () =>
      new Response(payload, {
        status: 200,
        headers: { 'content-type': contentType },
      }),
    );
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/asset', projectId: PROJECT },
    });
    expect(res.status).toBe(415);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('unsupported-media-type');
    expect(body.error).toMatch(/neither HTML nor PDF/i);
    await expectNothingCreated(store, scheduleTick);
  });

  it.each([403, 404, 500])('rejects non-2xx HTTP status (%i) naming the error response and creates nothing', async (status) => {
    const fakeFetch = vi.fn(async () => new Response('error', { status }));
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await postEntry({
      body: { kind: 'url', url: 'https://example.org/missing', projectId: PROJECT },
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('fetch-error');
    expect(body.error).toMatch(/error response/i);
    expect(body.error).toContain(`HTTP ${status}`);
    await expectNothingCreated(store, scheduleTick);
  });
});

describe('POST /api/library/entries — duplicate notice content (Req 3.3)', () => {
  it('returns a duplicate notice with existing entry id and title on SHA-256 match (file upload)', async () => {
    const { store, postEntry, scheduleTick } = await start();

    const first = await postEntry({
      query: `title=${encodeURIComponent('Replication Study')}`,
      rawBody: VALID_PDF,
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { entry: LibraryEntry; job: IngestionJob };
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    const dup = await postEntry({ rawBody: VALID_PDF });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as {
      entry: LibraryEntry;
      job: IngestionJob | null;
      duplicate: DuplicateNotice;
    };
    expect(body.entry.id).toBe(created.entry.id);
    expect(body.job?.id).toBe(created.job.id);
    expect(body.duplicate).toEqual({
      id: created.entry.id,
      title: 'Replication Study',
      message: expect.stringMatching(/already in your library.*Replication Study/i),
    });
    expect(await store.list(USER)).toHaveLength(1);
    expect(await store.listJobs(USER)).toHaveLength(1);
    expect(scheduleTick).toHaveBeenCalledTimes(1);
  });

  it('returns a duplicate notice with existing entry id and title on SHA-256 match (URL fetch)', async () => {
    const html = '<!doctype html><html><head><title>Fetched Paper</title></head><body><p>Identical content.</p></body></html>';
    const fakeFetch = vi.fn(async () =>
      new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });

    const first = await postEntry({ body: { kind: 'url', url: 'https://example.org/a' } });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { entry: LibraryEntry };

    const dup = await postEntry({ body: { kind: 'url', url: 'https://example.org/b' } });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as { entry: LibraryEntry; duplicate: DuplicateNotice };
    expect(body.entry.id).toBe(created.entry.id);
    expect(body.duplicate).toEqual({
      id: created.entry.id,
      title: 'Fetched Paper',
      message: expect.stringMatching(/already in your library.*Fetched Paper/i),
    });
    expect(await store.list(USER)).toHaveLength(1);
    expect(await store.listJobs(USER)).toHaveLength(1);
    expect(scheduleTick).toHaveBeenCalledTimes(1);
  });

  it('returns a duplicate notice with existing entry id and title on Normalised_DOI match (DOI Entry_Point)', async () => {
    const registry = makeRegistry();
    const { store, postEntry, scheduleTick } = await start({ registry });

    const existing = await store.create(USER, 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Canonical DOI Paper', doi: '10.5555/norm.1' },
    });

    const dup = await postEntry({
      body: { kind: 'doi', doi: 'https://dx.doi.org/10.5555/NORM.1' },
    });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as { entry: LibraryEntry; duplicate: DuplicateNotice };
    expect(body.entry.id).toBe(existing.id);
    expect(body.duplicate).toEqual({
      id: existing.id,
      title: 'Canonical DOI Paper',
      message: expect.stringMatching(/already in your library.*Canonical DOI Paper/i),
    });
    expect(registry.lookupByDoi).not.toHaveBeenCalled();
    expect(await store.list(USER)).toHaveLength(1);
    expect(await store.listJobs(USER)).toHaveLength(0);
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('returns a duplicate notice with existing entry id and title on Normalised_DOI match (search-result Entry_Point)', async () => {
    const { store, postEntry, scheduleTick } = await start();

    const existing = await store.create(USER, 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Existing Search Paper', doi: '10.7777/search.9' },
    });

    const dup = await postEntry({
      body: {
        kind: 'search-result',
        metadata: { title: 'Different Display Title', doi: 'DOI:10.7777/SEARCH.9', year: 2024 },
      },
    });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as { entry: LibraryEntry; duplicate: DuplicateNotice };
    expect(body.entry.id).toBe(existing.id);
    expect(body.duplicate).toEqual({
      id: existing.id,
      title: 'Existing Search Paper',
      message: expect.stringMatching(/already in your library.*Existing Search Paper/i),
    });
    expect(await store.list(USER)).toHaveLength(1);
    expect(await store.listJobs(USER)).toHaveLength(0);
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('falls back to "Untitled source" in the duplicate notice when the existing entry has no title', async () => {
    const { postEntry } = await start();

    const first = await postEntry({ rawBody: VALID_PDF });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { entry: LibraryEntry };

    const dup = await postEntry({ rawBody: VALID_PDF });
    expect(dup.status).toBe(200);
    const body = (await dup.json()) as { duplicate: DuplicateNotice };
    expect(body.duplicate).toEqual({
      id: created.entry.id,
      title: 'Untitled source',
      message: expect.stringMatching(/already in your library.*Untitled source/i),
    });
  });
});

describe('POST /api/library/entries — response returned before any Pipeline_Stage runs (Req 4.1)', () => {
  async function assertQueuedBeforeAnyStage(
    store: LibraryStore,
    scheduleTick: ReturnType<typeof vi.fn>,
    res: Response,
  ) {
    expect(res.status).toBe(201);
    const body = (await res.json()) as { entry: LibraryEntry; job: IngestionJob };

    expect(body.entry.contentState).toBe('processing');
    expect(body.job.status).toBe('queued');
    expect(body.job.stage).toBe('ingesting');
    expect(body.job.stageDone).toEqual([]);
    expect(body.job.leaseOwner).toBeNull();
    expect(body.job.stageStartedAt).toBeNull();
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Verify persisted state confirms no stage ran synchronously during the POST handler.
    const persistedJob = await store.getJobForEntry(USER, body.entry.id);
    expect(persistedJob).toMatchObject({
      id: body.job.id,
      status: 'queued',
      stage: 'ingesting',
      stageDone: [],
      leaseOwner: null,
    });
    expect(await store.listPaperTextVersions(USER, body.entry.id)).toEqual([]);
  }

  it('returns queued before any stage runs for a PDF file upload', async () => {
    const { store, postEntry, scheduleTick } = await start();
    const res = await postEntry({ rawBody: VALID_PDF });
    await assertQueuedBeforeAnyStage(store, scheduleTick, res);
  });

  it('returns queued before any stage runs for a DOI Entry_Point', async () => {
    const registry = makeRegistry({
      lookupByDoi: vi.fn(async () => ({
        outcome: 'found' as const,
        record: {
          title: 'Queued DOI Paper',
          authors: ['Ada Lovelace'],
          year: 2025,
          container: 'Test Journal',
          doi: '10.1234/queued.1',
        },
      })),
    });
    const { store, postEntry, scheduleTick } = await start({ registry });
    const res = await postEntry({ body: { kind: 'doi', doi: '10.1234/queued.1' } });
    await assertQueuedBeforeAnyStage(store, scheduleTick, res);
  });

  it('returns queued before any stage runs for a URL Entry_Point', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(
        '<!doctype html><html><head><title>Queued URL Paper</title></head><body><p>Body text.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      ),
    );
    const { store, postEntry, scheduleTick } = await start({ fetch: fakeFetch });
    const res = await postEntry({ body: { kind: 'url', url: 'https://example.org/queued' } });
    await assertQueuedBeforeAnyStage(store, scheduleTick, res);
  });

  it('returns queued before any stage runs for a search-result Entry_Point', async () => {
    const { store, postEntry, scheduleTick } = await start();
    const res = await postEntry({
      body: {
        kind: 'search-result',
        metadata: { title: 'Queued Search Result', year: 2025 },
      },
    });
    await assertQueuedBeforeAnyStage(store, scheduleTick, res);
  });
});
