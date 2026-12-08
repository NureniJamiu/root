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

describe('POST /api/library/entries/:id/attach', () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.7\nattached document body');

  it('attaches a PDF to a metadata-only entry keeping id, metadata, quality and inclusions', async () => {
    const { store, call, scheduleTick } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Paywalled Study', authors: ['Ada Lovelace'], year: 2024 },
    });
    await store.setQuality('user-1', entry.id, 'high');
    await store.include('user-1', 'proj-1', entry.id, { status: 'accepted', origin: 'import' });

    const res = await call(`/entries/${entry.id}/attach`, { rawBody: pdfBytes });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entry: {
        id: string;
        contentState: string;
        sourceQuality: string;
        originalMime: string;
        originalSha256: string;
        metadata: { title: string; authors: string[]; year: number };
      };
      job: { id: string; entryId: string; status: string; stage: string };
    };
    expect(body.entry.id).toBe(entry.id);
    expect(body.entry.contentState).toBe('processing');
    expect(body.entry.sourceQuality).toBe('high');
    expect(body.entry.originalMime).toBe('application/pdf');
    expect(body.entry.originalSha256).toBeTruthy();
    expect(body.entry.metadata).toEqual(entry.metadata);
    expect(body.job).toMatchObject({ entryId: entry.id, status: 'queued', stage: 'ingesting' });
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Original bytes and inclusions are intact.
    const original = await store.readOriginal('user-1', entry.id);
    expect(original?.bytes).toEqual(pdfBytes);
    const inclusions = await store.projectsIncluding('user-1', entry.id);
    expect(inclusions).toHaveLength(1);
    expect(inclusions[0]).toMatchObject({ projectId: 'proj-1', status: 'accepted', origin: 'import' });
  });

  it('rejects attaching to non-metadata-only entries and leaves them unchanged', async () => {
    const { store, call, scheduleTick } = await start();
    const processing = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'processing',
      metadata: { title: 'Already Processing' },
    });
    const fullText = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Already Full Text' },
    });

    for (const target of [processing, fullText]) {
      const res = await call(`/entries/${target.id}/attach`, { rawBody: pdfBytes });
      expect(res.status).toBe(409);
      expect(await store.getJobForEntry('user-1', target.id)).toBeNull();
    }
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('rejects non-PDF files keeping metadata-only state and Dimension_States unchanged', async () => {
    const { store, call, scheduleTick } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Meta Only' },
    });
    await store.setMetadataOnlyRecord('user-1', entry.id);

    const res = await call(`/entries/${entry.id}/attach`, {
      rawBody: new TextEncoder().encode('<html>not a pdf</html>'),
      contentType: 'text/html',
    });
    expect(res.status).toBe(400);
    const err = (await res.json()) as { error: string };
    expect(err.error).toMatch(/PDF/i);
    expect(err.error).toMatch(/25 MB/i);

    const after = (await store.get('user-1', entry.id))!;
    expect(after.contentState).toBe('metadata-only');
    expect(after.originalSha256).toBeNull();
    expect(await store.getJobForEntry('user-1', entry.id)).toBeNull();
    const record = (await store.getRecord('user-1', entry.id))!;
    expect(record.dimensions.find((d) => d.dimensionId === 'findings')?.state).toBe('not-extractable');
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('enforces Library_Limit on attach, stating the limit and keeping metadata-only state', async () => {
    const { store, call, scheduleTick } = await start({ defaultPlan: 'free' });
    for (let i = 0; i < LIBRARY_LIMITS.free; i++) {
      await store.create('user-1', 'free', { origin: 'researcher', metadata: { title: `Full ${i}` } });
    }
    const metaOnly = await store.create('user-1', 'free', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Extra Meta' },
    });
    await store.setMetadataOnlyRecord('user-1', metaOnly.id);

    const res = await call(`/entries/${metaOnly.id}/attach`, { rawBody: pdfBytes });
    expect(res.status).toBe(409);
    const err = (await res.json()) as { code: string; limit: number; error: string };
    expect(err.code).toBe('limit');
    expect(err.limit).toBe(LIBRARY_LIMITS.free);
    expect(err.error).toContain(String(LIBRARY_LIMITS.free));
    expect((await store.get('user-1', metaOnly.id))!.contentState).toBe('metadata-only');
    expect(await store.getJobForEntry('user-1', metaOnly.id)).toBeNull();
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('reuses an existing entry when attaching a PDF with a duplicate SHA-256', async () => {
    const { store, call, scheduleTick } = await start();
    const existing = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'processing',
      metadata: { title: 'Original Upload' },
      original: { bytes: pdfBytes, mime: 'application/pdf' },
    });
    const metaOnly = await store.create('user-1', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Duplicate Target' },
    });

    const res = await call(`/entries/${metaOnly.id}/attach`, { rawBody: pdfBytes });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entry: { id: string };
      duplicate: { id: string; title: string };
    };
    expect(body.entry.id).toBe(existing.entry.id);
    expect(body.duplicate).toMatchObject({ id: existing.entry.id, title: 'Original Upload' });
    expect((await store.get('user-1', metaOnly.id))!.contentState).toBe('metadata-only');
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('returns identical 404 for missing and foreign entries', async () => {
    const { store, call } = await start();
    const foreign = await store.create('user-2', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: { title: 'Theirs' },
    });
    const missing = await call('/entries/no-such-id/attach', { rawBody: pdfBytes });
    const notOwned = await call(`/entries/${foreign.id}/attach`, { rawBody: pdfBytes });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
    expect((await store.get('user-2', foreign.id))!.contentState).toBe('metadata-only');
  });
});

describe('POST /api/library/entries/:id/verify & PUT /api/library/entries/:id/metadata', () => {
  it('verifies via DOI, fills empties, keeps Researcher_Set_Values, and records diffs', async () => {
    const registry: ScholarlyRegistry = {
      lookupByDoi: vi.fn(async () => ({
        outcome: 'found' as const,
        record: {
          title: 'Canonical Registry Title',
          authors: ['Ada Lovelace'],
          year: 2024,
          container: 'Journal of Computing',
          doi: '10.1234/verify.1',
        },
      })),
      lookupByTitle: vi.fn(async () => ({ outcome: 'not-found' as const })),
      search: vi.fn(async () => ({ outcome: 'not-found' as const })),
    };
    const { store, call } = await start({ registry });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: {
        title: 'My Custom Title',
        doi: '10.1234/verify.1',
        researcherSet: ['title'],
      },
    });
    await store.setQuality('user-1', entry.id, 'moderate');

    const res = await call(`/entries/${entry.id}/verify`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(registry.lookupByDoi).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as {
      entry: {
        verificationStatus: string;
        sourceQuality: string;
        registryRecord: { title: string; container: string };
        metadata: {
          title: string;
          authors: string[];
          year: number;
          container: string;
          researcherSet: string[];
          fromRegistry: string[];
          verificationDiffs: Array<{ field: string; entryValue: string; registryValue: string }>;
        };
      };
      verification: { status: string; diffs: Array<{ field: string }> };
    };
    // Researcher-set title was preserved; empty authors/year/container were filled from registry.
    expect(body.entry.metadata.title).toBe('My Custom Title');
    expect(body.entry.metadata.authors).toEqual(['Ada Lovelace']);
    expect(body.entry.metadata.year).toBe(2024);
    expect(body.entry.metadata.container).toBe('Journal of Computing');
    expect(body.entry.metadata.researcherSet).toEqual(['title']);
    expect(body.entry.metadata.fromRegistry).toEqual(expect.arrayContaining(['authors', 'year', 'container']));
    expect(body.entry.registryRecord).toMatchObject({ title: 'Canonical Registry Title', container: 'Journal of Computing' });
    expect(body.entry.verificationStatus).toBe('mismatch');
    expect(body.verification.diffs).toEqual([
      { field: 'title', entryValue: 'My Custom Title', registryValue: 'Canonical Registry Title' },
    ]);
    // Source_Quality must not be altered by verification (Requirement 16.6).
    expect(body.entry.sourceQuality).toBe('moderate');

    // Now the researcher resolves the mismatch via PUT /metadata WITHOUT calling the registry.
    const editRes = await call(`/entries/${entry.id}/metadata`, {
      method: 'PUT',
      body: { title: 'Canonical Registry Title' },
    });
    expect(editRes.status).toBe(200);
    expect(registry.lookupByDoi).toHaveBeenCalledTimes(1);
    expect(registry.lookupByTitle).not.toHaveBeenCalled();

    const edited = (await editRes.json()) as {
      entry: {
        verificationStatus: string;
        metadata: { title: string; researcherSet: string[]; verificationDiffs: unknown[] };
      };
      verification: { status: string; diffs: unknown[] };
    };
    expect(edited.entry.verificationStatus).toBe('verified');
    expect(edited.entry.metadata.title).toBe('Canonical Registry Title');
    expect(edited.entry.metadata.researcherSet).toContain('title');
    expect(edited.entry.metadata.verificationDiffs).toEqual([]);
    expect(edited.verification).toEqual({ status: 'verified', diffs: [], missing: [] });
  });

  it('replaces stored registryRecord and sets unverified when retry finds no record', async () => {
    const registry: ScholarlyRegistry = {
      lookupByDoi: vi.fn(async () => ({ outcome: 'not-found' as const })),
      lookupByTitle: vi.fn(async () => ({ outcome: 'ambiguous' as const, candidates: [] })),
      search: vi.fn(async () => ({ outcome: 'not-found' as const })),
    };
    const { store, call } = await start({ registry });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      verificationStatus: 'mismatch',
      metadata: {
        title: 'Ambiguous Paper',
        authors: ['Grace Hopper'],
        year: 2023,
        container: 'Proceedings of Tests',
      },
    });
    await store.update('user-1', entry.id, {
      registryRecord: { title: 'Old Record', authors: ['Someone'], year: 2020, container: 'Old' },
    });

    const res = await call(`/entries/${entry.id}/verify`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(registry.lookupByTitle).toHaveBeenCalledTimes(1);
    const body = (await res.json()) as {
      entry: {
        verificationStatus: string;
        registryRecord: null;
        metadata: { verificationNote?: string };
      };
      verification: { status: string; reason?: string };
    };
    expect(body.entry.verificationStatus).toBe('unverified');
    expect(body.entry.registryRecord).toBeNull();
    expect(body.entry.metadata.verificationNote).toBeTruthy();
    expect(body.verification.status).toBe('unverified');
  });

  it('re-checks Required_Citation_Fields on metadata edit without a stored registryRecord', async () => {
    const registry: ScholarlyRegistry = {
      lookupByDoi: vi.fn(async () => ({ outcome: 'not-found' as const })),
      lookupByTitle: vi.fn(async () => ({ outcome: 'not-found' as const })),
      search: vi.fn(async () => ({ outcome: 'not-found' as const })),
    };
    const { store, call } = await start({ registry });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      verificationStatus: 'incomplete',
      metadata: { title: 'Draft Paper', authors: ['Alan Turing'], year: 1950 },
    });

    // Adding the missing container completes required fields -> stays `unverified` (no registry record).
    const completeRes = await call(`/entries/${entry.id}/metadata`, {
      method: 'PUT',
      body: { container: 'Mind' },
    });
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      entry: { verificationStatus: string; metadata: { researcherSet: string[] } };
      verification: { status: string; missing: string[] };
    };
    expect(completeBody.entry.verificationStatus).toBe('unverified');
    expect(completeBody.entry.metadata.researcherSet).toContain('container');
    expect(completeBody.verification.missing).toEqual([]);

    // Clearing container transitions back to `incomplete` naming `container`.
    const clearRes = await call(`/entries/${entry.id}/metadata`, {
      method: 'PUT',
      body: { container: null },
    });
    expect(clearRes.status).toBe(200);
    const clearBody = (await clearRes.json()) as {
      entry: { verificationStatus: string };
      verification: { status: string; missing: string[] };
    };
    expect(clearBody.entry.verificationStatus).toBe('incomplete');
    expect(clearBody.verification.missing).toEqual(['container']);
    expect(registry.lookupByDoi).not.toHaveBeenCalled();
    expect(registry.lookupByTitle).not.toHaveBeenCalled();
  });

  it('rejects invalid metadata edits and returns identical 404 for missing/foreign entries', async () => {
    const { store, call } = await start();
    const mine = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine' },
    });
    const foreign = await store.create('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Theirs' },
    });

    expect((await call(`/entries/${mine.id}/metadata`, { method: 'PUT', body: {} })).status).toBe(400);
    expect((await call(`/entries/${mine.id}/metadata`, { method: 'PUT', body: { year: 'abc' } })).status).toBe(400);
    expect((await store.get('user-1', mine.id))!.metadata.title).toBe('Mine');

    const missingVerify = await call('/entries/missing/verify', { method: 'POST' });
    const foreignVerify = await call(`/entries/${foreign.id}/verify`, { method: 'POST' });
    expect(missingVerify.status).toBe(404);
    expect(foreignVerify.status).toBe(404);
    expect(await missingVerify.json()).toEqual(await foreignVerify.json());

    const missingMeta = await call('/entries/missing/metadata', { method: 'PUT', body: { title: 'X' } });
    const foreignMeta = await call(`/entries/${foreign.id}/metadata`, { method: 'PUT', body: { title: 'X' } });
    expect(missingMeta.status).toBe(404);
    expect(foreignMeta.status).toBe(404);
    expect(await missingMeta.json()).toEqual(await foreignMeta.json());
  });
});

describe('PUT /api/library/entries/:id/quality', () => {
  it('accepts valid Source_Quality values and leaves Project_Inclusion relevance unchanged', async () => {
    const { store, call } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Rated Paper' },
    });
    await store.include('user-1', 'proj-1', entry.id, { status: 'accepted', origin: 'researcher' });
    await store.setRelevance('user-1', 'proj-1', entry.id, 'low');

    for (const quality of ['high', 'moderate', 'low', 'not-assessed'] as const) {
      const res = await call(`/entries/${entry.id}/quality`, { method: 'PUT', body: { quality } });
      expect(res.status).toBe(200);
      const updated = (await res.json()) as { sourceQuality: string };
      expect(updated.sourceQuality).toBe(quality);
    }

    const inclusion = await store.getInclusion('user-1', 'proj-1', entry.id);
    expect(inclusion?.relevance).toBe('low');
  });

  it('rejects invalid Source_Quality values keeping the prior value unchanged', async () => {
    const { store, call } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Keep Prior' },
    });
    await store.setQuality('user-1', entry.id, 'high');

    for (const badBody of [{ quality: 'excellent' }, { quality: 5 }, { quality: null }, {}]) {
      const res = await call(`/entries/${entry.id}/quality`, { method: 'PUT', body: badBody });
      expect(res.status).toBe(400);
      const err = (await res.json()) as { error: string };
      expect(err.error).toMatch(/not saved/i);
      expect((await store.get('user-1', entry.id))!.sourceQuality).toBe('high');
    }
  });

  it('returns identical 404 for missing and foreign entries', async () => {
    const { store, call } = await start();
    const foreign = await store.create('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Theirs' },
    });
    const missing = await call('/entries/missing/quality', { method: 'PUT', body: { quality: 'high' } });
    const notOwned = await call(`/entries/${foreign.id}/quality`, { method: 'PUT', body: { quality: 'high' } });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
    expect((await store.get('user-2', foreign.id))!.sourceQuality).toBe('not-assessed');
  });
});

describe('GET /api/library/jobs & POST /api/library/jobs/:id/retry', () => {
  it('polls jobs scoped to the signed-in user by ?ids= and drops foreign/unknown ids', async () => {
    const { store, call } = await start();
    const mine1 = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'One' },
    });
    const mine2 = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Two' },
    });
    const foreign = await store.createEntryWithJob('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Foreign' },
    });

    const allRes = await call('/jobs');
    expect(allRes.status).toBe(200);
    const allJobs = (await allRes.json()) as Array<{ id: string }>;
    expect(allJobs.map((j) => j.id).sort()).toEqual([mine1.job.id, mine2.job.id].sort());

    const filteredRes = await call(`/jobs?ids=${mine1.job.id},${foreign.job.id},does-not-exist`);
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as Array<{ id: string }>;
    expect(filtered.map((j) => j.id)).toEqual([mine1.job.id]);
  });

  it('retries a failed job resuming from its failed stage and calls scheduleTick', async () => {
    const { store, call, scheduleTick } = await start();
    const { entry, job } = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Retry Me' },
    });
    const now = new Date().toISOString();
    await store.claimJob('runner-1', now, 60_000);
    await store.completeStage(job.id, 'runner-1', 'ingesting', now);
    await store.failJob(job.id, 'runner-1', 'processing', 'Could not read PDF', now);

    const res = await call(`/jobs/${job.id}/retry`, { method: 'POST' });
    expect(res.status).toBe(200);
    const retried = (await res.json()) as {
      id: string;
      status: string;
      stage: string;
      stageDone: string[];
      failedStage: string | null;
      reason: string | null;
    };
    expect(retried).toMatchObject({
      id: job.id,
      status: 'queued',
      stage: 'processing',
      stageDone: ['ingesting'],
      failedStage: null,
      reason: null,
    });
    expect((await store.get('user-1', entry.id))!.contentState).toBe('processing');
    expect(scheduleTick).toHaveBeenCalledTimes(1);
  });

  it('refuses retrying queued, running, and succeeded jobs with "already in progress or finished"', async () => {
    const { store, call, scheduleTick } = await start();
    const now = new Date().toISOString();

    const queued = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Queued' },
    });

    const running = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Running' },
    });
    // Claim queued first (oldest), then claim running.
    const claimed1 = await store.claimJob('runner-1', now, 60_000);
    expect(claimed1?.id).toBe(queued.job.id);
    await store.completeJob(queued.job.id, 'runner-1', now); // queued.job is now `succeeded`
    const claimed2 = await store.claimJob('runner-1', now, 60_000);
    expect(claimed2?.id).toBe(running.job.id); // running.job is now `running`

    const stillQueued = await store.createEntryWithJob('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Still Queued' },
    });

    for (const target of [
      { id: stillQueued.job.id, expectedStatus: 'queued' },
      { id: running.job.id, expectedStatus: 'running' },
      { id: queued.job.id, expectedStatus: 'succeeded' },
    ]) {
      const res = await call(`/jobs/${target.id}/retry`, { method: 'POST' });
      expect(res.status).toBe(409);
      const err = (await res.json()) as { error: string };
      expect(err.error).toContain('already in progress or finished');
      expect((await store.getJob('user-1', target.id))!.status).toBe(target.expectedStatus);
    }
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('returns identical 404 for missing and foreign job retries', async () => {
    const { store, call } = await start();
    const foreign = await store.createEntryWithJob('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Foreign Job' },
    });

    const missing = await call('/jobs/does-not-exist/retry', { method: 'POST' });
    const notOwned = await call(`/jobs/${foreign.job.id}/retry`, { method: 'POST' });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
  });
});
