// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createLibraryRouter } from '../library-api';
import type { LibraryRouterOptions } from '../library-api';
import { createLibraryStore, LIBRARY_LIMITS } from '../library-store';
import type { ScholarlyRegistry } from '../scholarly-registry';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/**
 * Build the Library router behind a stand-in for `app.ts`'s `requireUser`: the
 * middleware reads the signed-in user from an `x-user` header (null when it is
 * absent) exactly as the real mount puts the owner on `res.locals.userId`.
 */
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
      projectTitles: async (_userId, ids) => Object.fromEntries(ids.map((id) => [id, `Project ${id}`])),
      ...overrides,
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library`;
  const call = (
    path: string,
    init: {
      method?: string;
      body?: unknown;
      rawBody?: Uint8Array;
      contentType?: string;
      user?: string | null;
    } = {},
  ) =>
    fetch(`${base}${path}`, {
      method: init.method ?? (init.body === undefined && init.rawBody === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': init.contentType ?? (init.rawBody !== undefined ? 'application/pdf' : 'application/json'),
        ...(init.user === null ? {} : { 'x-user': init.user ?? 'user-1' }),
      },
      ...(init.rawBody !== undefined
        ? { body: Buffer.from(init.rawBody) }
        : init.body === undefined
          ? {}
          : { body: JSON.stringify(init.body) }),
    });
  return { store, call, scheduleTick };
}

describe('/api/library read routes', () => {
  it('rejects an unauthenticated request with 401', async () => {
    const { call } = await start();
    expect((await call('/entries', { user: null })).status).toBe(401);
    expect((await call('/entries/anything', { user: null })).status).toBe(401);
  });

  it('lists only the signed-in Researcher’s entries', async () => {
    const { store, call } = await start();
    const mine = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine' },
    });
    await store.create('user-2', 'pro', { origin: 'researcher', metadata: { title: 'Theirs' } });

    const res = await call('/entries', { user: 'user-1' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string; jobStatus: unknown; jobStage: unknown }>;
    expect(body.map((e) => e.id)).toEqual([mine.id]);
    // No job has been enqueued, so the summary carries nulls, not stale data.
    expect(body[0]).toMatchObject({ jobStatus: null, jobStage: null });
  });

  it('returns the same 404 for a missing entry and a foreign one', async () => {
    const { store, call } = await start();
    const foreign = await store.create('user-2', 'pro', { origin: 'researcher', metadata: { title: 'Theirs' } });

    const missing = await call('/entries/does-not-exist', { user: 'user-1' });
    const notOwned = await call(`/entries/${foreign.id}`, { user: 'user-1' });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
  });

  it('returns an owned entry with its dimensions and inclusions', async () => {
    const { store, call } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine', doi: '10.1/x' },
    });
    await store.include('user-1', 'proj-1', entry.id, { status: 'accepted', origin: 'researcher' });

    const res = await call(`/entries/${entry.id}`, { user: 'user-1' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      id: string;
      dimensions: unknown[];
      inclusions: Array<{ projectId: string; projectTitle: string | null }>;
    };
    expect(body.id).toBe(entry.id);
    expect(Array.isArray(body.dimensions)).toBe(true);
    expect(body.inclusions).toEqual([
      expect.objectContaining({ projectId: 'proj-1', projectTitle: 'Project proj-1' }),
    ]);
  });
});

describe('POST /api/library/entries (Entry_Points)', () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.7\nhello world');

  it('accepts a PDF upload, writes entry + queued job + inclusion, and calls scheduleTick', async () => {
    const { store, call, scheduleTick } = await start();
    const res = await call('/entries?projectId=proj-1&title=My+Paper', {
      rawBody: pdfBytes,
      contentType: 'application/octet-stream',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      entry: { id: string; contentState: string; origin: string; sourceQuality: string; originalMime: string };
      job: { id: string; status: string; stage: string; stageDone: string[] };
      inclusion: { projectId: string; status: string; origin: string };
    };
    expect(body.entry).toMatchObject({
      contentState: 'processing',
      origin: 'researcher',
      sourceQuality: 'not-assessed',
      originalMime: 'application/pdf',
    });
    expect(body.job).toMatchObject({ status: 'queued', stage: 'ingesting', stageDone: [] });
    expect(body.inclusion).toMatchObject({ projectId: 'proj-1', status: 'accepted', origin: 'researcher' });
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Uploading the exact same bytes again reuses the existing entry with a duplicate notice.
    const dup = await call('/entries?projectId=proj-2', { rawBody: pdfBytes });
    expect(dup.status).toBe(200);
    const dupBody = (await dup.json()) as {
      entry: { id: string };
      duplicate: { id: string; title: string; message: string };
      inclusion: { projectId: string; status: string; origin: string };
    };
    expect(dupBody.entry.id).toBe(body.entry.id);
    expect(dupBody.duplicate).toMatchObject({ id: body.entry.id, title: 'My Paper' });
    expect(dupBody.inclusion).toMatchObject({ projectId: 'proj-2', status: 'accepted', origin: 'researcher' });
    expect(scheduleTick).toHaveBeenCalledTimes(1);
    expect(await store.list('user-1')).toHaveLength(1);
  });

  it('creates a DOI entry from the registry and reuses existing entries by Normalised_DOI', async () => {
    const registry: ScholarlyRegistry = {
      lookupByDoi: vi.fn(async () => ({
        outcome: 'found' as const,
        record: {
          title: 'A Study of Things',
          authors: ['Ada Lovelace'],
          year: 2024,
          container: 'Journal of Tests',
          doi: '10.1234/abc.1',
        },
      })),
      lookupByTitle: vi.fn(async () => ({ outcome: 'not-found' as const })),
      search: vi.fn(async () => ({ outcome: 'not-found' as const })),
    };
    const { store, call, scheduleTick } = await start({ registry });

    const res = await call('/entries', {
      body: { kind: 'doi', doi: 'https://doi.org/10.1234/ABC.1', projectId: 'proj-1' },
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as {
      entry: { id: string; metadata: { title: string; doi: string } };
      job: { status: string };
    };
    expect(created.entry.metadata.title).toBe('A Study of Things');
    expect(created.entry.metadata.doi).toBe('10.1234/abc.1');
    expect(created.job.status).toBe('queued');
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Pre-existing AI candidate inclusion becomes accepted while keeping its Origin.
    await store.include('user-1', 'proj-2', created.entry.id, { status: 'candidate', origin: 'ai', reason: 'match' });
    const dup = await call('/entries', {
      body: { kind: 'doi', doi: 'doi:10.1234/abc.1', projectId: 'proj-2' },
    });
    expect(dup.status).toBe(200);
    const dupBody = (await dup.json()) as {
      duplicate: { id: string; title: string };
      inclusion: { status: string; origin: string };
    };
    expect(dupBody.duplicate).toMatchObject({ id: created.entry.id, title: 'A Study of Things' });
    expect(dupBody.inclusion).toMatchObject({ status: 'accepted', origin: 'ai' });
  });

  it('fetches an HTML URL through public-address checks and creates entry + queued job', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(
        '<!doctype html><html><head><title>Web Article</title><meta name="citation_author" content="Grace Hopper"></head><body><p>Body text that is long enough to read.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      ),
    );
    const { call, scheduleTick } = await start({ fetch: fakeFetch });

    const res = await call('/entries', { body: { kind: 'url', url: 'https://example.org/paper' } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      entry: { originalMime: string; metadata: { title: string; authors: string[] } };
      job: { status: string };
    };
    expect(body.entry.originalMime).toBe('text/html');
    expect(body.entry.metadata.title).toBe('Web Article');
    expect(body.entry.metadata.authors).toEqual(['Grace Hopper']);
    expect(body.job.status).toBe('queued');
    expect(scheduleTick).toHaveBeenCalledTimes(1);
  });

  it('attaches a fetched URL file to a metadata-only DOI duplicate (Requirement 3.6)', async () => {
    const fakeFetch = vi.fn(async () =>
      new Response(
        '<!doctype html><html><head><title>Meta Paper</title><meta name="citation_doi" content="10.5555/meta.1"></head><body><p>Full text content here for testing.</p></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      ),
    );
    const { store, call, scheduleTick } = await start({ fetch: fakeFetch });
    const existing = await store.create('user-1', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Meta Paper', doi: '10.5555/meta.1' },
    });

    const res = await call('/entries', { body: { kind: 'url', url: 'https://example.org/meta-paper' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entry: { id: string; contentState: string; originalMime: string };
      job: { status: string };
      duplicate: { id: string; title: string };
    };
    expect(body.entry.id).toBe(existing.id);
    expect(body.entry.contentState).toBe('processing');
    expect(body.entry.originalMime).toBe('text/html');
    expect(body.job.status).toBe('queued');
    expect(body.duplicate).toMatchObject({ id: existing.id, title: 'Meta Paper' });
    expect(scheduleTick).toHaveBeenCalledTimes(1);
  });

  it('creates a search-result entry and enforces Library_Limit with the limit number', async () => {
    const { store, call, scheduleTick } = await start({ defaultPlan: 'free' });
    const res = await call('/entries', {
      body: {
        kind: 'search-result',
        metadata: { title: 'Search Hit', authors: ['Alan Turing'], year: 1950, doi: '10.9999/turing' },
      },
    });
    expect(res.status).toBe(201);
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Fill up to the Free Library_Limit (50 content entries).
    for (let i = 1; i < LIBRARY_LIMITS.free; i++) {
      await store.create('user-1', 'free', { origin: 'researcher', metadata: { title: `Paper ${i}` } });
    }
    const refused = await call('/entries', {
      body: { kind: 'search-result', metadata: { title: 'Over Limit Paper' } },
    });
    expect(refused.status).toBe(409);
    const err = (await refused.json()) as { code: string; limit: number; error: string };
    expect(err.code).toBe('limit');
    expect(err.limit).toBe(LIBRARY_LIMITS.free);
    expect(err.error).toContain(String(LIBRARY_LIMITS.free));
  });
});
