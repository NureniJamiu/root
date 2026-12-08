// @vitest-environment node
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import { createSearchIndex } from '../ai/search-index';
import type { SearchIndex } from '../ai/search-index';
import { memoryBlobStore } from '../blob-store';
import {
  ANCHOR_MISMATCH_ERROR,
  createLibraryRouter,
  createProjectInclusionsRouter,
  createProjectObservationsRouter,
  ITEM_NO_BACKING_PASSAGE_ERROR,
  SEARCH_EMPTY_MESSAGE,
  SEARCH_QUERY_MAX_LENGTH,
} from '../library-api';
import type {
  EntrySummary,
  InclusionResponse,
  LibraryRouterOptions,
  LibrarySearchResponse,
  ReferenceImportResult,
} from '../library-api';
import { createLibraryStore, LIBRARY_LIMITS } from '../library-store';
import type { AcceptAllResult, EvidenceItem, EvidenceRecord } from '../library-store';
import { parseReferences, REFERENCE_MAX_BYTES, REFERENCE_MAX_ENTRIES } from '../reference-io';
import { LOOKUP_TIMEOUT_MS, SEARCH_RESULT_LIMIT } from '../scholarly-registry';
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
  const index = overrides.index ?? createSearchIndex(sql);
  const scheduleTick = vi.fn();
  const app = express();
  const authMiddleware: express.RequestHandler = (req, res, next) => {
    const userId = req.header('x-user');
    if (!userId) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = userId;
    next();
  };
  const routerOpts: LibraryRouterOptions = {
    store,
    index,
    defaultPlan: 'pro',
    scheduleTick,
    projectTitles: async (_userId, ids) => Object.fromEntries(ids.map((id) => [id, `Project ${id}`])),
    ...overrides,
  };
  app.use('/api/library', authMiddleware, createLibraryRouter(routerOpts));
  app.use('/api/projects/:pid/inclusions', authMiddleware, createProjectInclusionsRouter(routerOpts));
  app.use('/api/projects/:pid/observations', authMiddleware, createProjectObservationsRouter(routerOpts));
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = `${origin}/api/library`;
  const makeCall =
    (prefix: string) =>
    (
      path: string,
      init: {
        method?: string;
        body?: unknown;
        rawBody?: Uint8Array;
        contentType?: string;
        user?: string | null;
        headers?: Record<string, string>;
      } = {},
    ) =>
      fetch(`${prefix}${path}`, {
        method: init.method ?? (init.body === undefined && init.rawBody === undefined ? 'GET' : 'POST'),
        headers: {
          'content-type': init.contentType ?? (init.rawBody !== undefined ? 'application/pdf' : 'application/json'),
          ...(init.user === null ? {} : { 'x-user': init.user ?? 'user-1' }),
          ...(init.headers ?? {}),
        },
        ...(init.rawBody !== undefined
          ? { body: Buffer.from(init.rawBody) }
          : init.body === undefined
            ? {}
            : { body: JSON.stringify(init.body) }),
      });
  const call = makeCall(base);
  const callProject = (
    pid: string,
    subpath = '',
    init: Parameters<typeof call>[1] = {},
  ) => makeCall(`${origin}/api/projects/${pid}/inclusions`)(subpath, init);
  const callObservations = (
    pid: string,
    subpath = '/dismiss',
    init: Parameters<typeof call>[1] = {},
  ) => makeCall(`${origin}/api/projects/${pid}/observations`)(subpath, init);
  return { sql, store, index, call, callProject, callObservations, scheduleTick };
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

describe('/api/library/reference-import', () => {
  it('rejects bad extension, >5 MB file, >2,000 entries, and zero readable references without creating anything', async () => {
    const { store, call, scheduleTick } = await start();

    // Bad extension
    const badExt = await call('/reference-import', {
      body: { filename: 'papers.csv', content: '@article{a, title={Test}}' },
    });
    expect(badExt.status).toBe(400);
    const badExtBody = (await badExt.json()) as { error: string; code: string };
    expect(badExtBody.code).toBe('bad-extension');
    expect(badExtBody.error).toContain('.bib');
    expect(badExtBody.error).toContain('.ris');
    expect(badExtBody.error).toContain('5 MB');
    expect(badExtBody.error).toContain('2,000');

    // Over 5 MB
    const bigContent = `@article{big, title={${'a'.repeat(REFERENCE_MAX_BYTES + 10)}}}`;
    const tooLarge = await call('/reference-import', {
      body: { filename: 'big.bib', content: bigContent },
    });
    expect(tooLarge.status).toBe(413);
    const tooLargeBody = (await tooLarge.json()) as { error: string; code: string };
    expect(tooLargeBody.code).toBe('too-large');
    expect(tooLargeBody.error).toContain('5 MB');
    expect(tooLargeBody.error).toContain('.bib');
    expect(tooLargeBody.error).toContain('2,000');

    // Over 2,000 entries
    const manyEntries = Array.from(
      { length: REFERENCE_MAX_ENTRIES + 1 },
      (_, i) => `@article{k${i}, title={Paper ${i}}}`,
    ).join('\n');
    const tooMany = await call('/reference-import', {
      body: { filename: 'many.bib', content: manyEntries },
    });
    expect(tooMany.status).toBe(400);
    const tooManyBody = (await tooMany.json()) as { error: string; code: string };
    expect(tooManyBody.code).toBe('too-many-entries');
    expect(tooManyBody.error).toContain('2,000');
    expect(tooManyBody.error).toContain('5 MB');

    // No readable references (all missing title)
    const noReadable = await call('/reference-import', {
      body: { filename: 'broken.bib', content: '@article{x, author={Ada}}' },
    });
    expect(noReadable.status).toBe(400);
    const noReadableBody = (await noReadable.json()) as {
      error: string;
      code: string;
      added: number;
      matched: number;
      skipped: Array<{ position: number; line: number; reason: string }>;
      entryCount: number;
    };
    expect(noReadableBody.code).toBe('no-readable-references');
    expect(noReadableBody.added).toBe(0);
    expect(noReadableBody.matched).toBe(0);
    expect(noReadableBody.skipped).toHaveLength(1);
    expect(noReadableBody.entryCount).toBe(1);

    expect(await store.list('user-1')).toHaveLength(0);
    expect(await store.listJobs('user-1')).toHaveLength(0);
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('imports .bib references as import/metadata-only, matches existing & in-file DOIs, queues jobs only for DOI entries, and reports skipped', async () => {
    const { store, call, scheduleTick } = await start();

    // Pre-existing entry with DOI 10.1000/existing
    const existing = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Already Here', doi: '10.1000/existing', year: 2020 },
    });

    const bib = [
      '@article{newdoi, title={New Paper With DOI}, author={Ada Lovelace}, year={2024}, doi={https://doi.org/10.1000/NEW-1}}',
      '@article{dupInFile, title={Repeated In File}, doi={doi:10.1000/new-1}}',
      '@article{notitle, author={Missing Title Author}}',
      '@article{nodoi, title={Book Without DOI}, author={Grace Hopper}, year={2022}}',
      '@article{dupExisting, title={Matches Existing}, doi={10.1000/EXISTING}}',
    ].join('\n');

    const res = await call('/reference-import', {
      body: { filename: 'library.bib', content: bib },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReferenceImportResult;

    expect(body.incomplete).toBe(false);
    expect(body.firstUnprocessedPosition).toBeUndefined();
    expect(body.entryCount).toBe(5);
    expect(body.added).toBe(2);
    expect(body.matched).toBe(2);
    expect(body.skipped).toHaveLength(1);
    expect(body.added + body.matched + body.skipped.length).toBe(body.entryCount);
    expect(body.skipped[0]).toMatchObject({
      position: 3,
      line: 3,
      reason: expect.stringContaining('title'),
    });

    // Two new entries, both origin='import', contentState='metadata-only', dimensions not-extractable
    expect(body.entries).toHaveLength(2);
    for (const e of body.entries) {
      expect(e.origin).toBe('import');
      expect(e.contentState).toBe('metadata-only');
      const rec = await store.getRecord('user-1', e.id);
      const nonPub = rec!.dimensions.filter((d) => d.dimensionId !== 'publication');
      expect(nonPub.every((d) => d.state === 'not-extractable')).toBe(true);
    }

    // Only the new DOI entry gets a queued job; scheduleTick called once
    expect(body.jobs).toHaveLength(1);
    expect(body.jobs[0]!.status).toBe('queued');
    expect(body.jobs[0]!.entryId).toBe(body.entries[0]!.id);
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Existing entry was untouched
    const existingAfter = await store.get('user-1', existing.id);
    expect(existingAfter?.metadata.title).toBe('Already Here');
    expect(existingAfter?.contentState).toBe('full-text');
    expect(await store.list('user-1')).toHaveLength(3);
  });

  it('imports .ris via raw body with x-filename, does not call scheduleTick when no entries have a DOI, and bypasses Library_Limit', async () => {
    const { store, call, scheduleTick } = await start({ defaultPlan: 'free' });

    // Fill Free plan to its Library_Limit (50 content entries)
    for (let i = 0; i < LIBRARY_LIMITS.free; i++) {
      await store.create('user-1', 'free', {
        origin: 'researcher',
        contentState: 'full-text',
        metadata: { title: `Full ${i}` },
      });
    }

    const ris = ['TY  - JOUR', 'TI  - RIS Entry Without DOI', 'AU  - Turing, Alan', 'PY  - 1950', 'ER  - '].join('\n');
    const res = await call('/reference-import', {
      rawBody: new TextEncoder().encode(ris),
      contentType: 'application/x-research-info-systems',
      headers: { 'x-filename': 'refs.ris' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReferenceImportResult;
    expect(body.added).toBe(1);
    expect(body.matched).toBe(0);
    expect(body.skipped).toHaveLength(0);
    expect(body.jobs).toHaveLength(0);
    expect(scheduleTick).not.toHaveBeenCalled();
  });

  it('creates import-origin accepted inclusions when projectId is provided, preserving existing inclusion origin', async () => {
    const { store, call } = await start({
      ownsProject: async (userId, projectId) => userId === 'user-1' && projectId === 'proj-1',
    });

    const preExisting = await store.create('user-1', 'pro', {
      origin: 'ai',
      contentState: 'metadata-only',
      metadata: { title: 'AI Discovered', doi: '10.1000/ai-paper' },
    });
    await store.include('user-1', 'proj-1', preExisting.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Matches RQ',
    });

    // Foreign projectId is rejected with 404 before any entry is created
    const foreignRes = await call('/reference-import', {
      body: {
        filename: 'refs.bib',
        content: '@article{a, title={Should Not Exist}}',
        projectId: 'proj-foreign',
      },
    });
    expect(foreignRes.status).toBe(404);
    expect(await store.list('user-1')).toHaveLength(1);

    const bib = [
      '@article{existing, title={AI Discovered}, doi={10.1000/ai-paper}}',
      '@article{freshDoi, title={Fresh With DOI}, doi={10.1000/fresh-1}}',
      '@article{freshNoDoi, title={Fresh Without DOI}}',
    ].join('\n');

    const res = await call('/reference-import', {
      body: { filename: 'refs.bib', content: bib, projectId: 'proj-1' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReferenceImportResult;
    expect(body.added).toBe(2);
    expect(body.matched).toBe(1);

    // Existing AI candidate inclusion promoted to accepted while keeping origin 'ai'
    const incExisting = await store.getInclusion('user-1', 'proj-1', preExisting.id);
    expect(incExisting).toMatchObject({ status: 'accepted', origin: 'ai', reason: 'Matches RQ' });

    // Newly imported entries get accepted inclusions with origin 'import'
    for (const e of body.entries) {
      const inc = await store.getInclusion('user-1', 'proj-1', e.id);
      expect(inc).toMatchObject({ status: 'accepted', origin: 'import' });
    }
  });

  it('keeps created entries and reports incomplete + firstUnprocessedPosition when stopped early', async () => {
    const { store, call, scheduleTick } = await start();

    // Fail on the 2nd store.createEntryWithJob / store.create call
    const origCreate = store.create.bind(store);
    let createCalls = 0;
    vi.spyOn(store, 'create').mockImplementation(async (...args) => {
      createCalls++;
      if (createCalls === 2) throw new Error('Simulated storage write failure');
      return origCreate(...args);
    });

    const bib = [
      '@article{first, title={First With DOI}, doi={10.1000/first}}',
      '@article{skip2, author={No Title}}',
      '@article{third, title={Third No DOI}}',
      '@article{fourth, title={Fourth Fails Here}}',
      '@article{fifth, title={Fifth Never Reached}}',
    ].join('\n');

    const res = await call('/reference-import', {
      body: { filename: 'partial.bib', content: bib },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReferenceImportResult;

    expect(body.incomplete).toBe(true);
    expect(body.firstUnprocessedPosition).toBe(4);
    expect(body.added).toBe(2); // position 1 (DOI) and position 3 (no DOI)
    expect(body.matched).toBe(0);
    expect(body.skipped).toHaveLength(1); // position 2 (before position 4)
    expect(body.skipped[0]!.position).toBe(2);
    expect(body.added + body.matched + body.skipped.length).toBe(body.firstUnprocessedPosition! - 1);
    expect(body.entries).toHaveLength(2);
    expect(body.jobs).toHaveLength(1);
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Already-created entries are kept in the store
    expect(await store.list('user-1')).toHaveLength(2);
  });
});

describe('/api/library/reference-export', () => {
  it('refuses 0 entries, >2,000 entries, and invalid format with clear messages', async () => {
    const { call } = await start();

    const empty = await call('/reference-export', {
      body: { entryIds: [], format: 'bib' },
    });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toContain('1 to 2,000');

    const tooManyIds = Array.from({ length: REFERENCE_MAX_ENTRIES + 1 }, (_, i) => `id-${i}`);
    const tooMany = await call('/reference-export', {
      body: { entryIds: tooManyIds, format: 'ris' },
    });
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: string }).error).toContain('1 to 2,000');

    const badFormat = await call('/reference-export', {
      body: { entryIds: ['id-1'], format: 'csv' },
    });
    expect(badFormat.status).toBe(400);
  });

  it('exports owned entries in requested list order (including metadata-only) as .bib and .ris', async () => {
    const { store, call } = await start();
    const first = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: {
        title: 'First Paper',
        authors: ['Ada Lovelace'],
        year: 2021,
        container: 'Journal of Testing',
        doi: '10.1000/first',
      },
    });
    const second = await store.create('user-1', 'pro', {
      origin: 'import',
      contentState: 'metadata-only',
      metadata: {
        title: 'Second Metadata-Only Paper',
        authors: ['Grace Hopper'],
        year: 2023,
      },
    });

    // Request in reverse order [second, first] and verify list order is preserved
    const bibRes = await call('/reference-export', {
      body: { entryIds: [second.id, first.id], format: 'bib' },
    });
    expect(bibRes.status).toBe(200);
    expect(bibRes.headers.get('content-type')).toContain('application/x-bibtex');
    expect(bibRes.headers.get('content-disposition')).toContain('references.bib');
    const bibText = await bibRes.text();
    const parsedBib = parseReferences(bibText, 'bibtex');
    expect(parsedBib.skipped).toHaveLength(0);
    expect(parsedBib.records.map((r) => r.title)).toEqual(['Second Metadata-Only Paper', 'First Paper']);

    const risRes = await call('/reference-export', {
      body: { entryIds: [second.id, first.id], format: 'ris' },
    });
    expect(risRes.status).toBe(200);
    expect(risRes.headers.get('content-type')).toContain('application/x-research-info-systems');
    expect(risRes.headers.get('content-disposition')).toContain('references.ris');
    const risText = await risRes.text();
    const parsedRis = parseReferences(risText, 'ris');
    expect(parsedRis.skipped).toHaveLength(0);
    expect(parsedRis.records.map((r) => r.title)).toEqual(['Second Metadata-Only Paper', 'First Paper']);
  });

  it('returns identical 404 when any requested entry id is missing or foreign', async () => {
    const { store, call } = await start();
    const mine = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine' },
    });
    const foreign = await store.create('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Theirs' },
    });

    const missingRes = await call('/reference-export', {
      body: { entryIds: [mine.id, 'does-not-exist'], format: 'bib' },
    });
    const foreignRes = await call('/reference-export', {
      body: { entryIds: [mine.id, foreign.id], format: 'bib' },
    });
    expect(missingRes.status).toBe(404);
    expect(foreignRes.status).toBe(404);
    expect(await missingRes.json()).toEqual(await foreignRes.json());
  });
});

describe('GET /api/library/search (Library_Search)', () => {
  function mockRegistry(searchImpl: ScholarlyRegistry['search']): ScholarlyRegistry {
    return {
      lookupByDoi: vi.fn(async () => ({ outcome: 'not-found' as const })),
      lookupByTitle: vi.fn(async () => ({ outcome: 'not-found' as const })),
      search: vi.fn(searchImpl),
    };
  }

  it('rejects unauthenticated requests with 401', async () => {
    const { call } = await start();
    expect((await call('/search?q=climate', { user: null })).status).toBe(401);
  });

  it('rejects missing, empty, whitespace-only, and >300-character queries with 400', async () => {
    const registry = mockRegistry(async () => ({ outcome: 'not-found' }));
    const { call } = await start({ registry });

    for (const path of [
      '/search',
      '/search?q=',
      '/search?q=%20%20%20',
      `/search?q=${'a'.repeat(SEARCH_QUERY_MAX_LENGTH + 1)}`,
    ]) {
      const res = await call(path);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; code: string };
      expect(body.code).toBe('invalid');
      expect(body.error).toContain('1');
      expect(body.error).toContain(String(SEARCH_QUERY_MAX_LENGTH));
    }
    expect(registry.search).not.toHaveBeenCalled();
  });

  it('accepts boundary queries of 1 and 300 characters (trimmed) and passes the 15s timeout', async () => {
    const registry = mockRegistry(async () => ({
      outcome: 'found',
      record: {
        title: 'Quantum Networks',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        year: 2024,
        date: '2024-05-01',
        container: 'Journal of Computing',
        doi: '10.1000/qn.1',
        url: 'https://doi.org/10.1000/qn.1',
        volume: '12',
        issue: '3',
        pages: '10-25',
        kind: 'article',
        openAccess: true,
      },
    }));
    const { call } = await start({ registry });

    const oneChar = await call('/search?q=%20x%20');
    expect(oneChar.status).toBe(200);
    const oneBody = (await oneChar.json()) as LibrarySearchResponse;
    expect(oneBody).toEqual({
      query: 'x',
      empty: false,
      results: [
        {
          title: 'Quantum Networks',
          authors: ['Ada Lovelace', 'Grace Hopper'],
          year: 2024,
          date: '2024-05-01',
          container: 'Journal of Computing',
          doi: '10.1000/qn.1',
          url: 'https://doi.org/10.1000/qn.1',
          volume: '12',
          issue: '3',
          pages: '10-25',
          kind: 'article',
          openAccess: true,
        },
      ],
    });
    expect(registry.search).toHaveBeenCalledWith('x', {
      timeoutMs: LOOKUP_TIMEOUT_MS,
      attempts: 1,
    });

    const maxQuery = 'q'.repeat(SEARCH_QUERY_MAX_LENGTH);
    const maxRes = await call(`/search?q=%20${maxQuery}%20`);
    expect(maxRes.status).toBe(200);
    const maxBody = (await maxRes.json()) as LibrarySearchResponse;
    expect(maxBody.query).toBe(maxQuery);
    expect(maxBody.results).toHaveLength(1);
  });

  it('caps results at 25 and normalises missing optional fields', async () => {
    const candidates = Array.from({ length: 30 }, (_, i) => ({
      title: `Work ${i + 1}`,
      ...(i % 2 === 0
        ? { authors: [`Author ${i + 1}`], year: 2020 + (i % 5), container: 'Nature', openAccess: true }
        : {}),
    }));
    const registry = mockRegistry(async () => ({
      outcome: 'ambiguous',
      candidates,
    }));
    const { call } = await start({ registry });

    const res = await call('/search?q=ecology');
    expect(res.status).toBe(200);
    const body = (await res.json()) as LibrarySearchResponse;
    expect(body.empty).toBe(false);
    expect(body.results).toHaveLength(SEARCH_RESULT_LIMIT);
    expect(body.results[0]).toEqual({
      title: 'Work 1',
      authors: ['Author 1'],
      year: 2020,
      container: 'Nature',
      openAccess: true,
    });
    expect(body.results[1]).toEqual({
      title: 'Work 2',
      authors: [],
      year: null,
      container: null,
      openAccess: false,
    });
    expect(body.results[24]!.title).toBe('Work 25');
  });

  it('returns 200 with empty flag and message when no works match', async () => {
    const registry = mockRegistry(async () => ({ outcome: 'not-found' }));
    const { call } = await start({ registry });

    const res = await call('/search?q=zzzxxyy-no-match');
    expect(res.status).toBe(200);
    const body = (await res.json()) as LibrarySearchResponse;
    expect(body).toEqual({
      query: 'zzzxxyy-no-match',
      results: [],
      empty: true,
      message: SEARCH_EMPTY_MESSAGE,
    });
  });

  it('returns 503 with registry-unavailable message when registry is missing or unreachable', async () => {
    const { store: storeNoReg, call: callNoReg } = await start();
    const resNoReg = await callNoReg('/search?q=networks');
    expect(resNoReg.status).toBe(503);
    const bodyNoReg = (await resNoReg.json()) as { error: string; code: string };
    expect(bodyNoReg.code).toBe('registry-unavailable');
    expect(bodyNoReg.error.toLowerCase()).toContain('unavailable');
    expect(bodyNoReg.error.toLowerCase()).toContain('try again');
    expect(await storeNoReg.list('user-1')).toHaveLength(0);
    expect(await storeNoReg.listJobs('user-1')).toHaveLength(0);

    const unreachable = mockRegistry(async () => ({
      outcome: 'unreachable',
      reason: 'The scholarly registry did not respond in time.',
    }));
    const { store, call } = await start({ registry: unreachable });
    const res = await call('/search?q=networks');
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe('registry-unavailable');
    expect(body.error.toLowerCase()).toContain('unavailable');
    expect(body.error.toLowerCase()).toContain('try again');
    expect(await store.list('user-1')).toHaveLength(0);
    expect(await store.listJobs('user-1')).toHaveLength(0);
  });
});

describe('Duplicate flags and POST /api/library/duplicates/dismiss (task 8.10)', () => {
  it('flags suspected duplicates in GET /entries and respects differing DOIs', async () => {
    const { store, call } = await start();
    const a = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Neural Scaling Laws!', year: 2024 },
    });
    const b = await store.create('user-1', 'pro', {
      origin: 'import',
      metadata: { title: 'neural scaling laws', year: 2024 },
    });
    const distinctDoi1 = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Different Works', year: 2023, doi: '10.1000/one' },
    });
    const distinctDoi2 = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Different Works', year: 2023, doi: '10.1000/two' },
    });

    const res = await call('/entries');
    expect(res.status).toBe(200);
    const list = (await res.json()) as EntrySummary[];
    const byId = new Map(list.map((e) => [e.id, e]));
    expect(byId.get(a.id)?.suspectedDuplicateIds).toEqual([b.id]);
    expect(byId.get(b.id)?.suspectedDuplicateIds).toEqual([a.id]);
    expect(byId.get(distinctDoi1.id)?.suspectedDuplicateIds).toEqual([]);
    expect(byId.get(distinctDoi2.id)?.suspectedDuplicateIds).toEqual([]);
  });

  it('dismisses a suspected-duplicate pair and re-flags only after title or year changes', async () => {
    const { store, call } = await start();
    const a = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Shared Title', year: 2022 },
    });
    const b = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Shared Title', year: 2022 },
    });

    const dismiss = await call('/duplicates/dismiss', { body: { entryA: b.id, entryB: a.id } });
    expect(dismiss.status).toBe(200);
    const dismissBody = (await dismiss.json()) as { dismissed: boolean; entryA: string; entryB: string };
    expect(dismissBody.dismissed).toBe(true);
    expect([dismissBody.entryA, dismissBody.entryB].sort()).toEqual([a.id, b.id].sort());

    const afterDismiss = (await (await call('/entries')).json()) as EntrySummary[];
    for (const entry of afterDismiss) expect(entry.suspectedDuplicateIds).toEqual([]);

    // Updating year on both entries changes the snapshot so the pair flags again.
    await store.update('user-1', a.id, { metadata: { title: 'Shared Title', year: 2023 } });
    await store.update('user-1', b.id, { metadata: { title: 'Shared Title', year: 2023 } });
    const afterChange = (await (await call('/entries')).json()) as EntrySummary[];
    const byId = new Map(afterChange.map((e) => [e.id, e]));
    expect(byId.get(a.id)?.suspectedDuplicateIds).toEqual([b.id]);
    expect(byId.get(b.id)?.suspectedDuplicateIds).toEqual([a.id]);
  });

  it('returns identical 404 for missing or foreign entries and 400 for invalid dismiss payloads', async () => {
    const { store, call } = await start();
    const mine = await store.create('user-1', 'pro', { origin: 'researcher', metadata: { title: 'Mine', year: 2024 } });
    const foreign = await store.create('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine', year: 2024 },
    });

    expect((await call('/duplicates/dismiss', { body: { entryA: mine.id, entryB: mine.id } })).status).toBe(400);
    expect((await call('/duplicates/dismiss', { body: { entryA: mine.id } })).status).toBe(400);

    const missing = await call('/duplicates/dismiss', { body: { entryA: mine.id, entryB: 'missing-id' } });
    const notOwned = await call('/duplicates/dismiss', { body: { entryA: mine.id, entryB: foreign.id } });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
  });
});

describe('/api/projects/:pid/inclusions (task 8.10)', () => {
  const ownedProjects: Record<string, Set<string>> = {
    'user-1': new Set(['proj-1', 'proj-2']),
    'user-2': new Set(['proj-other']),
  };
  const ownsProject = async (userId: string, projectId: string) =>
    ownedProjects[userId]?.has(projectId) ?? false;

  it('lists, creates, deduplicates and promotes inclusions with ownership enforcement', async () => {
    const { store, callProject } = await start({ ownsProject });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Paper One' },
    });
    const foreignEntry = await store.create('user-2', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Foreign Paper' },
    });

    // Missing and foreign projects return identical 404.
    const missingProj = await callProject('proj-missing');
    const foreignProj = await callProject('proj-other');
    expect(missingProj.status).toBe(404);
    expect(foreignProj.status).toBe(404);
    expect(await missingProj.json()).toEqual(await foreignProj.json());

    // Missing and foreign entries return identical 404 on POST.
    const missingEntryRes = await callProject('proj-1', '', { body: { entryId: 'no-such-entry' } });
    const foreignEntryRes = await callProject('proj-1', '', { body: { entryId: foreignEntry.id } });
    expect(missingEntryRes.status).toBe(404);
    expect(foreignEntryRes.status).toBe(404);
    expect(await missingEntryRes.json()).toEqual(await foreignEntryRes.json());

    // First include creates with default status `accepted`, origin `researcher`, relevance `not-assessed`.
    const created = await callProject('proj-1', '', { body: { entryId: entry.id } });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as InclusionResponse;
    expect(createdBody).toMatchObject({
      projectId: 'proj-1',
      entryId: entry.id,
      status: 'accepted',
      origin: 'researcher',
      relevance: 'not-assessed',
    });

    // Second include is idempotent (200, no duplicate row).
    const again = await callProject('proj-1', '', { body: { entryId: entry.id } });
    expect(again.status).toBe(200);
    const listed = (await (await callProject('proj-1')).json()) as InclusionResponse[];
    expect(listed).toHaveLength(1);

    // Promoting a candidate via POST preserves Origin, reason and relevance.
    await store.include('user-1', 'proj-2', entry.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Matches research question',
    });
    const promoted = await callProject('proj-2', '', { body: { entryId: entry.id } });
    expect(promoted.status).toBe(200);
    expect(await promoted.json()).toMatchObject({
      projectId: 'proj-2',
      entryId: entry.id,
      status: 'accepted',
      origin: 'ai',
      reason: 'Matches research question',
      relevance: 'not-assessed',
    });
  });

  it('accepts/rejects candidates, starts one job for metadata-only candidate, and validates relevance', async () => {
    const { store, callProject, scheduleTick } = await start({ ownsProject });
    const metaEntry = await store.create('user-1', 'pro', {
      origin: 'ai',
      contentState: 'metadata-only',
      metadata: { title: 'Paywalled Paper', doi: '10.1000/meta' },
    });
    await store.include('user-1', 'proj-1', metaEntry.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Relevant to objective',
    });
    await store.include('user-1', 'proj-2', metaEntry.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Relevant to proj-2',
    });

    // Rejecting in proj-2 keeps Origin, reason and entry in library (Req 15.6).
    const rejected = await callProject('proj-2', `/${metaEntry.id}`, {
      method: 'PUT',
      body: { status: 'rejected' },
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({
      status: 'rejected',
      origin: 'ai',
      reason: 'Relevant to proj-2',
    });
    expect(await store.get('user-1', metaEntry.id)).not.toBeNull();
    expect(scheduleTick).not.toHaveBeenCalled();

    // Accepting metadata-only candidate in proj-1 starts exactly one Ingestion_Job (Req 15.5, 15.12).
    const accepted = await callProject('proj-1', `/${metaEntry.id}`, {
      method: 'PUT',
      body: { status: 'accepted' },
    });
    expect(accepted.status).toBe(200);
    const acceptedBody = (await accepted.json()) as InclusionResponse;
    expect(acceptedBody).toMatchObject({
      status: 'accepted',
      origin: 'ai',
      reason: 'Relevant to objective',
      relevance: 'not-assessed',
    });
    expect(acceptedBody.job).toMatchObject({ entryId: metaEntry.id, status: 'queued' });
    expect(scheduleTick).toHaveBeenCalledTimes(1);

    // Accepting an already-accepted inclusion does NOT start a second job.
    const acceptedAgain = await callProject('proj-1', '', {
      method: 'PUT',
      body: { entryId: metaEntry.id, status: 'accepted', relevance: 'high' },
    });
    expect(acceptedAgain.status).toBe(200);
    const againBody = (await acceptedAgain.json()) as InclusionResponse;
    expect(againBody.relevance).toBe('high');
    expect(againBody.job).toBeUndefined();
    expect(await store.listJobs('user-1')).toHaveLength(1);

    // Relevance change leaves other project's relevance and entry's Source_Quality unchanged (Req 16.4).
    expect((await store.getInclusion('user-1', 'proj-2', metaEntry.id))?.relevance).toBe('not-assessed');
    expect((await store.get('user-1', metaEntry.id))?.sourceQuality).toBe('not-assessed');

    // Invalid relevance is rejected with 400 and leaves prior value unchanged (Req 16.8).
    const badRel = await callProject('proj-1', `/${metaEntry.id}`, {
      method: 'PUT',
      body: { relevance: 'not-a-valid-level' },
    });
    expect(badRel.status).toBe(400);
    expect((await store.getInclusion('user-1', 'proj-1', metaEntry.id))?.relevance).toBe('high');
  });

  it('syncs library passages to the search index on accept and removes them on reject/delete', async () => {
    const { store, index, callProject } = await start({ ownsProject });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Photosynthesis Study' },
    });
    const text = 'Chlorophyll absorbs blue and red photons efficiently.';
    await store.addPaperTextVersion(
      'user-1',
      entry.id,
      text,
      [{ kind: 'paragraph', page: 1, start: 0, end: text.length, extractable: true }],
      1,
    );

    // Including as accepted indexes the entry's passages into proj-1 search (Req 18.1).
    const inc = await callProject('proj-1', '', { body: { entryId: entry.id } });
    expect(inc.status).toBe(201);
    const hitsAfterAccept = await index.keywordSearch('user-1', 'proj-1', 'chlorophyll photons', 10);
    expect(hitsAfterAccept).toHaveLength(1);
    expect(hitsAfterAccept[0]!.key).toBe(`lib:${entry.id}:v1:0`);

    // Changing status away from accepted removes passages before response returns (Req 18.2).
    const rej = await callProject('proj-1', `/${entry.id}`, {
      method: 'PUT',
      body: { status: 'rejected' },
    });
    expect(rej.status).toBe(200);
    expect(await index.keywordSearch('user-1', 'proj-1', 'chlorophyll photons', 10)).toEqual([]);

    // Re-accepting re-indexes; DELETE removes passages again.
    const reAccept = await callProject('proj-1', `/${entry.id}`, {
      method: 'PUT',
      body: { status: 'accepted' },
    });
    expect(reAccept.status).toBe(200);
    expect(await index.keywordSearch('user-1', 'proj-1', 'chlorophyll', 10)).toHaveLength(1);

    const del = await callProject('proj-1', `/${entry.id}`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    expect(await index.keywordSearch('user-1', 'proj-1', 'chlorophyll', 10)).toEqual([]);
  });

  it('keeps Content_State unchanged and offers per-inclusion retry when indexing fails (Req 18.9)', async () => {
    let shouldFail = true;
    const realSql = memorySql();
    const realIndex = createSearchIndex(realSql);
    const flakyIndex: SearchIndex = {
      ...realIndex,
      syncLibraryEntry: async (userId, projectId, entryId, chunks, embedModel) => {
        if (shouldFail) throw new Error('disk full');
        return realIndex.syncLibraryEntry(userId, projectId, entryId, chunks, embedModel);
      },
    };
    const { store, callProject } = await start({ ownsProject, index: flakyIndex });
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Resilient Indexing Paper' },
    });
    const text = 'Quantum coherence persists in biological complexes.';
    await store.addPaperTextVersion(
      'user-1',
      entry.id,
      text,
      [{ kind: 'paragraph', page: 1, start: 0, end: text.length, extractable: true }],
      1,
    );

    const res = await callProject('proj-1', '', { body: { entryId: entry.id } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as InclusionResponse;
    expect(body.status).toBe('accepted');
    expect(body.indexError).toBeTruthy();
    // Content_State stays `full-text` (outside-job indexing failure must not set `failed`).
    expect((await store.get('user-1', entry.id))?.contentState).toBe('full-text');
    expect(await realIndex.keywordSearch('user-1', 'proj-1', 'quantum coherence', 10)).toEqual([]);

    // Retrying while still failing returns 500 and keeps Content_State unchanged.
    const failedRetry = await callProject('proj-1', `/${entry.id}/reindex`, { method: 'POST' });
    expect(failedRetry.status).toBe(500);
    expect((await store.get('user-1', entry.id))?.contentState).toBe('full-text');

    // Once the index recovers, per-inclusion retry succeeds and indexes the passages.
    shouldFail = false;
    const okRetry = await callProject('proj-1', `/${entry.id}/reindex`, { method: 'POST' });
    expect(okRetry.status).toBe(200);
    const okBody = (await okRetry.json()) as { indexed: boolean };
    expect(okBody.indexed).toBe(true);
    expect(await realIndex.keywordSearch('user-1', 'proj-1', 'quantum coherence', 10)).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Evidence_Item and Dimension_State routes (task 8.11)                       */
/* -------------------------------------------------------------------------- */

describe('/api/library/entries/:id/items and dimensions routes', () => {
  const SAMPLE_TEXT = 'The intervention reduced fatigue by 28% across all three cohorts.';

  async function seedEntryWithText(
    store: ReturnType<typeof createLibraryStore>,
    userId = 'user-1',
    text = SAMPLE_TEXT,
  ) {
    const entry = await store.create(userId, 'pro', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Clinical Study' },
    });
    await store.addPaperTextVersion(
      userId,
      entry.id,
      text,
      [{ kind: 'paragraph', page: 1, start: 0, end: text.length, extractable: true }],
      1,
    );
    return entry;
  }

  function makeAnchor(entryId: string, text: string, start: number, end: number): PassageAnchor {
    return {
      libraryEntryId: entryId,
      version: 1,
      page: 1,
      start,
      end,
      quote: text.slice(start, end),
    };
  }

  function makeAiCandidate(entryId: string, anchor: PassageAnchor, text = 'Fatigue fell by 28%'): EvidenceItem {
    return {
      id: crypto.randomUUID(),
      entryId,
      dimensionId: 'findings',
      text,
      itemKind: 'stated',
      confidence: 'supported',
      reviewStatus: 'candidate',
      anchor,
      provenance: extractedProvenance(anchor, {
        by: 'ai',
        ai: { feature: 'ai.extract', model: 'gemini-2.5-flash', acceptedAt: '2024-01-01T00:00:00.000Z' },
      }),
    };
  }

  it('creates a manual stated item with researcher provenance and sets the dimension to found (Reqs 11.10, 11.16)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const anchor = makeAnchor(entry.id, SAMPLE_TEXT, 0, 39);

    const res = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'findings', text: anchor.quote, anchor },
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as EvidenceItem;
    expect(created).toMatchObject({
      entryId: entry.id,
      dimensionId: 'findings',
      text: anchor.quote,
      itemKind: 'stated',
      confidence: 'supported',
      reviewStatus: 'accepted',
      anchor,
      provenance: {
        origin: 'extracted',
        anchor,
        extractor: { by: 'researcher' },
        edited: false,
      },
    });

    const record = await store.getRecord('user-1', entry.id);
    expect(record!.dimensions.find((d) => d.dimensionId === 'findings')!.state).toBe('found');
  });

  it('rejects anchorless and non-matching items with matching messages and stores nothing (Reqs 10.4, 10.6)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);

    // Anchorless outside `publication` (Req 10.4).
    const noAnchor = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'findings', text: 'Unsupported claim' },
    });
    expect(noAnchor.status).toBe(400);
    expect((await noAnchor.json()).error).toBe(ITEM_NO_BACKING_PASSAGE_ERROR);

    // Wrong quote (Req 10.6).
    const badQuote = await call(`/entries/${entry.id}/items`, {
      body: {
        dimensionId: 'findings',
        text: 'Drifted quote',
        anchor: { ...makeAnchor(entry.id, SAMPLE_TEXT, 0, 16), quote: 'Completely wrong' },
      },
    });
    expect(badQuote.status).toBe(400);
    expect(((await badQuote.json()).error as string).toLowerCase()).toContain('passage does not match the paper text');

    // Wrong page (Req 10.6).
    const badPage = await call(`/entries/${entry.id}/items`, {
      body: {
        dimensionId: 'findings',
        text: 'Wrong page',
        anchor: { ...makeAnchor(entry.id, SAMPLE_TEXT, 0, 16), page: 2 },
      },
    });
    expect(badPage.status).toBe(400);
    expect(((await badPage.json()).error as string).toLowerCase()).toContain('passage does not match the paper text');

    // Empty text.
    const emptyText = await call(`/entries/${entry.id}/items`, {
      body: {
        dimensionId: 'findings',
        text: '   ',
        anchor: makeAnchor(entry.id, SAMPLE_TEXT, 0, 16),
      },
    });
    expect(emptyText.status).toBe(400);

    // Nothing was stored.
    const record = await store.getRecord('user-1', entry.id);
    expect(record!.dimensions.find((d) => d.dimensionId === 'findings')!.items).toEqual([]);
  });

  it('handles accept, reject, and mark verified with status checks (Reqs 12.2, 12.3, 12.5)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const a1 = makeAnchor(entry.id, SAMPLE_TEXT, 0, 39);
    const a2 = makeAnchor(entry.id, SAMPLE_TEXT, 40, SAMPLE_TEXT.length);
    const c1 = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, a1, 'First')))!;
    const c2 = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, a2, 'Second')))!;

    // Verify before accept is refused (Req 12.5).
    const earlyVerify = await call(`/entries/${entry.id}/items/${c1.id}/verify`, { method: 'POST' });
    expect(earlyVerify.status).toBe(400);

    // Accept records acceptance time and preserves text/kind/confidence/anchor (Req 12.2).
    const acc = await call(`/entries/${entry.id}/items/${c1.id}/accept`, { method: 'POST' });
    expect(acc.status).toBe(200);
    const accepted = (await acc.json()) as EvidenceItem;
    expect(accepted.reviewStatus).toBe('accepted');
    expect(accepted.text).toBe('First');
    expect(
      accepted.provenance.origin === 'extracted' &&
        accepted.provenance.extractor.by === 'ai' &&
        accepted.provenance.extractor.ai.acceptedAt,
    ).not.toBe('2024-01-01T00:00:00.000Z');

    // Mark verified succeeds from `accepted` (Req 12.5).
    const ver = await call(`/entries/${entry.id}/items/${c1.id}/verify`, { method: 'POST' });
    expect(ver.status).toBe(200);
    expect(((await ver.json()) as EvidenceItem).reviewStatus).toBe('verified');

    // Reject keeps the item in the record with status `rejected` (Req 12.3).
    const rej = await call(`/entries/${entry.id}/items/${c2.id}/reject`, { method: 'POST' });
    expect(rej.status).toBe(200);
    expect(((await rej.json()) as EvidenceItem).reviewStatus).toBe('rejected');
    expect((await store.getItem('user-1', entry.id, c2.id))?.reviewStatus).toBe('rejected');
  });

  it('edits items, marks AI provenance edited, downgrades verified on text/anchor edit, and rejects invalid edits (Reqs 12.4, 12.6, 12.11)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const a1 = makeAnchor(entry.id, SAMPLE_TEXT, 0, 39);
    const a2 = makeAnchor(entry.id, SAMPLE_TEXT, 40, SAMPLE_TEXT.length);
    const item = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, a1, 'Original text')))!;
    await store.acceptItem('user-1', entry.id, item.id);
    await store.markVerified('user-1', entry.id, item.id);

    // Editing confidence alone keeps `verified` and marks AI provenance `edited: true` (Reqs 12.4, 12.6).
    const confRes = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { confidence: 'partially-supported' },
    });
    expect(confRes.status).toBe(200);
    const afterConf = (await confRes.json()) as EvidenceItem;
    expect(afterConf.reviewStatus).toBe('verified');
    expect(afterConf.confidence).toBe('partially-supported');
    expect(afterConf.provenance.edited).toBe(true);

    // Editing text on a `verified` item returns it to `accepted` (Req 12.6).
    const textRes = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { text: 'Refined statement' },
    });
    expect(textRes.status).toBe(200);
    const afterText = (await textRes.json()) as EvidenceItem;
    expect(afterText.reviewStatus).toBe('accepted');
    expect(afterText.text).toBe('Refined statement');

    // Re-verify, then edit anchor -> returns to `accepted`.
    await store.markVerified('user-1', entry.id, item.id);
    const anchorRes = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { anchor: a2 },
    });
    expect(anchorRes.status).toBe(200);
    const afterAnchor = (await anchorRes.json()) as EvidenceItem;
    expect(afterAnchor.reviewStatus).toBe('accepted');
    expect(afterAnchor.anchor).toEqual(a2);

    // Invalid edits (empty text, bad anchor, interpretation without stated root) leave prior values unchanged (Req 12.11).
    const emptyEdit = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { text: '' },
    });
    expect(emptyEdit.status).toBe(400);

    const badAnchorEdit = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { anchor: { ...a1, quote: 'Mismatch' } },
    });
    expect(badAnchorEdit.status).toBe(400);
    expect(((await badAnchorEdit.json()).error as string).toLowerCase()).toContain('passage does not match the paper text');

    const interpEdit = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { itemKind: 'interpretation' },
    });
    expect(interpEdit.status).toBe(400);

    const unchanged = await store.getItem('user-1', entry.id, item.id);
    expect(unchanged).toEqual(afterAnchor);
  });

  it('supports accept-all and single-step undo accept-all (Req 12.8)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const a1 = makeAnchor(entry.id, SAMPLE_TEXT, 0, 20);
    const a2 = makeAnchor(entry.id, SAMPLE_TEXT, 21, 39);
    const c1 = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, a1, 'One')))!;
    const c2 = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, a2, 'Two')))!;
    const before = await store.getRecord('user-1', entry.id);

    const accAll = await call(`/entries/${entry.id}/items/accept-all`, {
      body: { dimensionId: 'findings' },
    });
    expect(accAll.status).toBe(200);
    const token = (await accAll.json()) as AcceptAllResult;
    expect(token.acceptedItemIds.sort()).toEqual([c1.id, c2.id].sort());

    const afterAccept = await store.getRecord('user-1', entry.id);
    expect(
      afterAccept!.dimensions
        .find((d) => d.dimensionId === 'findings')!
        .items.every((i) => i.reviewStatus === 'accepted'),
    ).toBe(true);

    const undo = await call(`/entries/${entry.id}/items/undo-accept-all`, {
      body: token,
    });
    expect(undo.status).toBe(200);
    const afterUndo = (await undo.json()) as EvidenceRecord;
    expect(afterUndo).toEqual(before);
  });

  it('sets Dimension_State with setByResearcher and rejects inconsistent states (Reqs 12.7, 12.12)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);

    // Setting `found` when dimension has no items is refused (Req 12.12).
    const badFound = await call(`/entries/${entry.id}/dimensions/limitations`, {
      method: 'PUT',
      body: { state: 'found' },
    });
    expect(badFound.status).toBe(400);

    // Setting `absent` with reason succeeds and marks `setByResearcher: true` (Req 12.7).
    const setAbsent = await call(`/entries/${entry.id}/dimensions/limitations`, {
      method: 'PUT',
      body: { state: 'absent', reason: 'Paper does not discuss limitations.' },
    });
    expect(setAbsent.status).toBe(200);
    const rec = (await setAbsent.json()) as EvidenceRecord;
    expect(rec.dimensions.find((d) => d.dimensionId === 'limitations')).toMatchObject({
      state: 'absent',
      setByResearcher: true,
      reason: 'Paper does not discuss limitations.',
    });

    // Adding an accepted item makes `absent` inconsistent (Req 12.12).
    const anchor = makeAnchor(entry.id, SAMPLE_TEXT, 0, 20);
    const addRes = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'limitations', text: anchor.quote, anchor },
    });
    expect(addRes.status).toBe(201);

    const conflict = await call(`/entries/${entry.id}/dimensions/limitations`, {
      method: 'PUT',
      body: { state: 'absent' },
    });
    expect(conflict.status).toBe(400);
    const stillFound = await store.getRecord('user-1', entry.id);
    expect(stillFound!.dimensions.find((d) => d.dimensionId === 'limitations')!.state).toBe('found');
  });

  it('returns identical 404 bodies for missing and foreign entries/items (Req 1.4)', async () => {
    const { store, call } = await start();
    const foreign = await seedEntryWithText(store, 'user-2');
    const foreignItem = (await store.addItem(
      'user-2',
      foreign.id,
      makeAiCandidate(foreign.id, makeAnchor(foreign.id, SAMPLE_TEXT, 0, 20)),
    ))!;

    const missingId = crypto.randomUUID();
    const missingItemId = crypto.randomUUID();

    // POST /items
    const pMissing = await call(`/entries/${missingId}/items`, {
      body: { dimensionId: 'findings', text: 'x', anchor: makeAnchor(missingId, SAMPLE_TEXT, 0, 5) },
    });
    const pForeign = await call(`/entries/${foreign.id}/items`, {
      body: { dimensionId: 'findings', text: 'x', anchor: makeAnchor(foreign.id, SAMPLE_TEXT, 0, 5) },
    });
    expect(pMissing.status).toBe(404);
    expect(pForeign.status).toBe(404);
    expect(await pMissing.json()).toEqual(await pForeign.json());

    // POST /items/:itemId/accept
    const aMissing = await call(`/entries/${missingId}/items/${missingItemId}/accept`, { method: 'POST' });
    const aForeign = await call(`/entries/${foreign.id}/items/${foreignItem.id}/accept`, { method: 'POST' });
    expect(aMissing.status).toBe(404);
    expect(aForeign.status).toBe(404);
    expect(await aMissing.json()).toEqual(await aForeign.json());

    // PUT /dimensions/:dim
    const dMissing = await call(`/entries/${missingId}/dimensions/findings`, {
      method: 'PUT',
      body: { state: 'absent' },
    });
    const dForeign = await call(`/entries/${foreign.id}/dimensions/findings`, {
      method: 'PUT',
      body: { state: 'absent' },
    });
    expect(dMissing.status).toBe(404);
    expect(dForeign.status).toBe(404);
    expect(await dMissing.json()).toEqual(await dForeign.json());
  });

  it('returns an error without mutating prior stored values when a store write fails (Req 12.13)', async () => {
    const sql = memorySql();
    const realStore = createLibraryStore(sql, memoryBlobStore());
    const entry = await seedEntryWithText(realStore);
    const item = (await realStore.addItem(
      'user-1',
      entry.id,
      makeAiCandidate(entry.id, makeAnchor(entry.id, SAMPLE_TEXT, 0, 20), 'Kept text'),
    ))!;
    const before = await realStore.getRecord('user-1', entry.id);

    const failingStore: typeof realStore = {
      ...realStore,
      acceptItem: async () => {
        throw new Error('storage offline');
      },
      editItem: async () => {
        throw new Error('storage offline');
      },
      setDimensionState: async () => {
        throw new Error('storage offline');
      },
    };
    const { call } = await start({ store: failingStore });

    const acc = await call(`/entries/${entry.id}/items/${item.id}/accept`, { method: 'POST' });
    expect(acc.status).toBe(500);
    expect(((await acc.json()).error as string).toLowerCase()).toContain('not saved');

    const edit = await call(`/entries/${entry.id}/items/${item.id}`, {
      method: 'PUT',
      body: { text: 'New text' },
    });
    expect(edit.status).toBe(500);
    expect(((await edit.json()).error as string).toLowerCase()).toContain('not saved');

    const dim = await call(`/entries/${entry.id}/dimensions/limitations`, {
      method: 'PUT',
      body: { state: 'absent' },
    });
    expect(dim.status).toBe(500);
    expect(((await dim.json()).error as string).toLowerCase()).toContain('not saved');

    expect(await realStore.getRecord('user-1', entry.id)).toEqual(before);
    // Keep ANCHOR_MISMATCH_ERROR referenced and verified.
    expect(ANCHOR_MISMATCH_ERROR.toLowerCase()).toContain('passage does not match the paper text');
  });
});

describe('/api/projects/:pid/observations/dismiss (Req 17.10)', () => {
  it('lists empty initially, persists dismissed key + fingerprint, and updates fingerprint on re-dismiss', async () => {
    const owned = new Map<string, string>([['proj-1', 'user-1']]);
    const { callObservations, sql, store } = await start({
      ownsProject: async (userId, pid) => owned.get(pid) === userId,
    });

    const empty = await callObservations('proj-1', '/dismiss');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual([]);

    const first = await callObservations('proj-1', '/dismiss', {
      body: { key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v1' },
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v1' });

    const second = await callObservations('proj-1', '/dismiss', {
      body: { key: 'ai:obs-1', fingerprint: 'fp-a1' },
    });
    expect(second.status).toBe(200);

    const listed = await callObservations('proj-1', '/dismiss');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([
      { key: 'ai:obs-1', fingerprint: 'fp-a1' },
      { key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v1' },
    ]);

    // Re-dismissing the same key updates its fingerprint (after item change).
    const updated = await callObservations('proj-1', '/dismiss', {
      body: { key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v2' },
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v2' });

    const afterUpdate = await callObservations('proj-1', '/dismiss');
    expect(await afterUpdate.json()).toEqual([
      { key: 'ai:obs-1', fingerprint: 'fp-a1' },
      { key: 'rule:finding-unsourced:node-1', fingerprint: 'fp-v2' },
    ]);

    // Deleting the project clears its dismissed observations via inclusionRemovalStatements.
    await sql.batch(store.inclusionRemovalStatements('user-1', 'proj-1'));
    expect(await store.listDismissedObservations('user-1', 'proj-1')).toEqual([]);
  });

  it('validates key and fingerprint on POST', async () => {
    const { callObservations } = await start({
      ownsProject: async (userId, pid) => userId === 'user-1' && pid === 'proj-1',
    });

    const missingKey = await callObservations('proj-1', '/dismiss', { body: { fingerprint: 'fp-1' } });
    expect(missingKey.status).toBe(400);

    const blankKey = await callObservations('proj-1', '/dismiss', { body: { key: '   ', fingerprint: 'fp-1' } });
    expect(blankKey.status).toBe(400);

    const missingFp = await callObservations('proj-1', '/dismiss', { body: { key: 'k1' } });
    expect(missingFp.status).toBe(400);
  });

  it('returns identical 404 responses for missing and foreign projects', async () => {
    const owned = new Map<string, string>([['foreign-proj', 'user-2']]);
    const { callObservations } = await start({
      ownsProject: async (userId, pid) => owned.get(pid) === userId,
    });

    const getMissing = await callObservations('no-such-proj', '/dismiss', { user: 'user-1' });
    const getForeign = await callObservations('foreign-proj', '/dismiss', { user: 'user-1' });
    expect(getMissing.status).toBe(404);
    expect(getForeign.status).toBe(404);
    expect(await getMissing.json()).toEqual(await getForeign.json());

    const postMissing = await callObservations('no-such-proj', '/dismiss', {
      user: 'user-1',
      body: { key: 'k1', fingerprint: 'fp1' },
    });
    const postForeign = await callObservations('foreign-proj', '/dismiss', {
      user: 'user-1',
      body: { key: 'k1', fingerprint: 'fp1' },
    });
    expect(postMissing.status).toBe(404);
    expect(postForeign.status).toBe(404);
    expect(await postMissing.json()).toEqual(await postForeign.json());
  });
});

