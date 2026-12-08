// @vitest-environment node
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import { createSearchIndex } from '../ai/search-index';
import { memoryBlobStore } from '../blob-store';
import {
  ANCHOR_MISMATCH_ERROR,
  createLibraryRouter,
  createProjectInclusionsRouter,
  ITEM_NO_BACKING_PASSAGE_ERROR,
} from '../library-api';
import type { InclusionResponse, LibraryRouterOptions } from '../library-api';
import { createLibraryStore } from '../library-store';
import type { EvidenceItem, SourceRelevance } from '../library-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const SAMPLE_TEXT =
  'Page one reports a 28% drop in fatigue across cohorts.\nPage two details the control protocol.';

async function start(overrides: Partial<LibraryRouterOptions> = {}) {
  const sql = memorySql();
  const store = overrides.store ?? createLibraryStore(sql, memoryBlobStore());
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
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const makeCall =
    (prefix: string) =>
    (
      path: string,
      init: {
        method?: string;
        body?: unknown;
        user?: string | null;
      } = {},
    ) =>
      fetch(`${prefix}${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: {
          'content-type': 'application/json',
          ...(init.user === null ? {} : { 'x-user': init.user ?? 'user-1' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });

  const call = makeCall(`${origin}/api/library`);
  const callProject = (pid: string, subpath = '', init: Parameters<typeof call>[1] = {}) =>
    makeCall(`${origin}/api/projects/${pid}/inclusions`)(subpath, init);

  return { store, index, call, callProject, scheduleTick };
}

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
  const split = text.indexOf('\n');
  const blocks =
    split > 0
      ? [
          { kind: 'paragraph' as const, page: 1, start: 0, end: split, extractable: true },
          { kind: 'paragraph' as const, page: 2, start: split + 1, end: text.length, extractable: true },
        ]
      : [{ kind: 'paragraph' as const, page: 1, start: 0, end: text.length, extractable: true }];
  await store.addPaperTextVersion(userId, entry.id, text, blocks, split > 0 ? 2 : 1);
  return entry;
}

function makeAnchor(
  entryId: string,
  text: string,
  start: number,
  end: number,
  page = 1,
  version = 1,
): PassageAnchor {
  return {
    libraryEntryId: entryId,
    version,
    page,
    start,
    end,
    quote: text.slice(start, end),
  };
}

function makeAiCandidate(
  entryId: string,
  anchor: PassageAnchor,
  text = 'Fatigue fell by 28% across cohorts',
  dimensionId: EvidenceItem['dimensionId'] = 'findings',
): EvidenceItem {
  return {
    id: crypto.randomUUID(),
    entryId,
    dimensionId,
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

describe('Evidence_Item route validation: empty text, bad anchors, and backing passages (Reqs 10.4, 10.6, 12.11)', () => {
  it('rejects empty and whitespace-only edits with 400 and preserves prior text, anchor, reviewStatus, and provenance', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const anchor = makeAnchor(entry.id, SAMPLE_TEXT, 0, 54, 1, 1);
    const item = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, anchor, 'Original finding')))!;
    await store.acceptItem('user-1', entry.id, item.id);
    const verified = (await store.markVerified('user-1', entry.id, item.id))!;

    for (const badText of ['', '   ', '\t\n  ']) {
      const res = await call(`/entries/${entry.id}/items/${item.id}`, {
        method: 'PUT',
        body: { text: badText },
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error.toLowerCase()).toContain('empty');

      const stored = await store.getItem('user-1', entry.id, item.id);
      expect(stored).toEqual(verified);
      expect(stored?.text).toBe('Original finding');
      expect(stored?.anchor).toEqual(anchor);
      expect(stored?.reviewStatus).toBe('verified');
      expect(stored?.provenance).toEqual(verified.provenance);
      expect(stored?.provenance.edited).toBe(false);
    }
  });

  it('rejects bad anchors on create (out-of-bounds offsets, quote mismatch, wrong page, missing version)', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const valid = makeAnchor(entry.id, SAMPLE_TEXT, 0, 20, 1, 1);

    const badAnchors: Array<{ label: string; anchor: Record<string, unknown> }> = [
      {
        label: 'end offset out of bounds',
        anchor: { ...valid, end: SAMPLE_TEXT.length + 50 },
      },
      {
        label: 'negative start offset',
        anchor: { ...valid, start: -1 },
      },
      {
        label: 'start >= end',
        anchor: { ...valid, start: 20, end: 20 },
      },
      {
        label: 'quote mismatch',
        anchor: { ...valid, quote: 'This quote is not in the paper.' },
      },
      {
        label: 'wrong page',
        anchor: { ...valid, page: 2 },
      },
      {
        label: 'missing Paper_Text version',
        anchor: { ...valid, version: 99 },
      },
      {
        label: 'other entry id',
        anchor: { ...valid, libraryEntryId: crypto.randomUUID() },
      },
    ];

    for (const { label, anchor } of badAnchors) {
      const res = await call(`/entries/${entry.id}/items`, {
        body: { dimensionId: 'findings', text: `Claim (${label})`, anchor },
      });
      expect(res.status, label).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error.toLowerCase(), label).toContain('passage does not match the paper text');
    }

    // Nothing was stored and the findings dimension remains in its prior state.
    const record = await store.getRecord('user-1', entry.id);
    const findings = record!.dimensions.find((d) => d.dimensionId === 'findings')!;
    expect(findings.items).toEqual([]);
    expect(findings.state).toBe('pending');
    expect(ANCHOR_MISMATCH_ERROR.toLowerCase()).toContain('passage does not match the paper text');
  });

  it('rejects bad anchors on edit (out-of-bounds offsets, quote mismatch, wrong page, missing version) and keeps prior values', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const valid = makeAnchor(entry.id, SAMPLE_TEXT, 0, 54, 1, 1);
    const item = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, valid, 'Kept finding')))!;
    await store.acceptItem('user-1', entry.id, item.id);
    const before = (await store.markVerified('user-1', entry.id, item.id))!;

    const badAnchors: Array<{ label: string; anchor: Record<string, unknown> }> = [
      { label: 'end offset out of bounds', anchor: { ...valid, end: SAMPLE_TEXT.length + 10 } },
      { label: 'quote mismatch', anchor: { ...valid, quote: 'Fabricated quote text' } },
      { label: 'wrong page', anchor: { ...valid, page: 2 } },
      { label: 'missing version', anchor: { ...valid, version: 42 } },
    ];

    for (const { label, anchor } of badAnchors) {
      const res = await call(`/entries/${entry.id}/items/${item.id}`, {
        method: 'PUT',
        body: { text: 'Should not be saved', anchor },
      });
      expect(res.status, label).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error.toLowerCase(), label).toContain('passage does not match the paper text');

      const stored = await store.getItem('user-1', entry.id, item.id);
      expect(stored, label).toEqual(before);
    }
  });

  it('rejects anchorless items outside publication with ITEM_NO_BACKING_PASSAGE_ERROR on create and edit, while allowing publication', async () => {
    const { store, call } = await start();
    const entry = await seedEntryWithText(store);
    const valid = makeAnchor(entry.id, SAMPLE_TEXT, 0, 20, 1, 1);

    // Create without anchor outside `publication`.
    const missingAnchor = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'methodology', text: 'Randomised trial' },
    });
    expect(missingAnchor.status).toBe(400);
    expect(((await missingAnchor.json()) as { error: string }).error).toBe(ITEM_NO_BACKING_PASSAGE_ERROR);

    const nullAnchor = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'findings', text: 'Unsupported claim', anchor: null },
    });
    expect(nullAnchor.status).toBe(400);
    expect(((await nullAnchor.json()) as { error: string }).error).toBe(ITEM_NO_BACKING_PASSAGE_ERROR);

    // Edit clearing anchor outside `publication` is also rejected and keeps prior item intact.
    const existing = (await store.addItem('user-1', entry.id, makeAiCandidate(entry.id, valid, 'Keep anchor')))!;
    const clearAnchor = await call(`/entries/${entry.id}/items/${existing.id}`, {
      method: 'PUT',
      body: { anchor: null },
    });
    expect(clearAnchor.status).toBe(400);
    expect(((await clearAnchor.json()) as { error: string }).error).toBe(ITEM_NO_BACKING_PASSAGE_ERROR);
    expect(await store.getItem('user-1', entry.id, existing.id)).toEqual(existing);

    // `publication` dimension accepts anchorless items (Req 10.3).
    const pubRes = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'publication', text: 'Published in 2024' },
    });
    expect(pubRes.status).toBe(201);
    const pubItem = (await pubRes.json()) as EvidenceItem;
    expect(pubItem.anchor).toBeNull();
    expect(pubItem.dimensionId).toBe('publication');
  });
});

describe('Failed store writes preserve previous values and return 500 (Reqs 12.13, 16.8)', () => {
  it('returns 500 and preserves prior values on failed item create, edit, accept, reject, verify, accept-all, undo-accept-all, and dimension-state writes', async () => {
    const sql = memorySql();
    const realStore = createLibraryStore(sql, memoryBlobStore());
    const entry = await seedEntryWithText(realStore);
    const a1 = makeAnchor(entry.id, SAMPLE_TEXT, 0, 25, 1, 1);
    const a2 = makeAnchor(entry.id, SAMPLE_TEXT, 26, 54, 1, 1);

    const candidate = (await realStore.addItem('user-1', entry.id, makeAiCandidate(entry.id, a1, 'Candidate item')))!;
    const acceptedRaw = (await realStore.addItem('user-1', entry.id, makeAiCandidate(entry.id, a2, 'Accepted item')))!;
    await realStore.acceptItem('user-1', entry.id, acceptedRaw.id);
    await realStore.setDimensionState('user-1', entry.id, 'limitations', 'absent', 'None reported');

    const beforeRecord = await realStore.getRecord('user-1', entry.id);

    const failingStore: typeof realStore = {
      ...realStore,
      addItem: async () => {
        throw new Error('D1 write failed');
      },
      editItem: async () => {
        throw new Error('D1 write failed');
      },
      acceptItem: async () => {
        throw new Error('D1 write failed');
      },
      rejectItem: async () => {
        throw new Error('D1 write failed');
      },
      markVerified: async () => {
        throw new Error('D1 write failed');
      },
      acceptAll: async () => {
        throw new Error('D1 write failed');
      },
      undoAcceptAll: async () => {
        throw new Error('D1 write failed');
      },
      setDimensionState: async () => {
        throw new Error('D1 write failed');
      },
    };
    const { call } = await start({ store: failingStore });

    const createRes = await call(`/entries/${entry.id}/items`, {
      body: { dimensionId: 'findings', text: a1.quote, anchor: a1 },
    });
    expect(createRes.status).toBe(500);
    expect(((await createRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const editRes = await call(`/entries/${entry.id}/items/${acceptedRaw.id}`, {
      method: 'PUT',
      body: { text: 'Attempted edit' },
    });
    expect(editRes.status).toBe(500);
    expect(((await editRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const acceptRes = await call(`/entries/${entry.id}/items/${candidate.id}/accept`, { method: 'POST' });
    expect(acceptRes.status).toBe(500);
    expect(((await acceptRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const rejectRes = await call(`/entries/${entry.id}/items/${candidate.id}/reject`, { method: 'POST' });
    expect(rejectRes.status).toBe(500);
    expect(((await rejectRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const verifyRes = await call(`/entries/${entry.id}/items/${acceptedRaw.id}/verify`, { method: 'POST' });
    expect(verifyRes.status).toBe(500);
    expect(((await verifyRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const acceptAllRes = await call(`/entries/${entry.id}/items/accept-all`, {
      body: { dimensionId: 'findings' },
    });
    expect(acceptAllRes.status).toBe(500);
    expect(((await acceptAllRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const undoRes = await call(`/entries/${entry.id}/items/undo-accept-all`, {
      body: {
        entryId: entry.id,
        acceptedItemIds: [candidate.id],
        acceptedAt: '2026-01-01T00:00:00.000Z',
        priorAcceptedAt: { [candidate.id]: null },
      },
    });
    expect(undoRes.status).toBe(500);
    expect(((await undoRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    const dimRes = await call(`/entries/${entry.id}/dimensions/limitations`, {
      method: 'PUT',
      body: { state: 'not-applicable' },
    });
    expect(dimRes.status).toBe(500);
    expect(((await dimRes.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    expect(await realStore.getRecord('user-1', entry.id)).toEqual(beforeRecord);
  });

  it('returns 500 and preserves prior values on failed inclusion create and update writes', async () => {
    const sql = memorySql();
    const realStore = createLibraryStore(sql, memoryBlobStore());
    const entry = await realStore.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Inclusion Resilience Paper' },
    });
    const entry2 = await realStore.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Unincluded Paper' },
    });
    await realStore.include('user-1', 'proj-1', entry.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Relevant to RQ1',
    });
    await realStore.setRelevance('user-1', 'proj-1', entry.id, 'moderate');
    const beforeInclusion = await realStore.getInclusion('user-1', 'proj-1', entry.id);

    const failingStore: typeof realStore = {
      ...realStore,
      include: async () => {
        throw new Error('storage unavailable');
      },
      setInclusionStatus: async () => {
        throw new Error('storage unavailable');
      },
      setRelevance: async () => {
        throw new Error('storage unavailable');
      },
    };
    const { callProject } = await start({ store: failingStore });

    // Failed POST /api/projects/:pid/inclusions
    const createInc = await callProject('proj-1', '', { body: { entryId: entry2.id } });
    expect(createInc.status).toBe(500);
    expect(await realStore.getInclusion('user-1', 'proj-1', entry2.id)).toBeNull();

    // Failed PUT status update
    const statusUpdate = await callProject('proj-1', `/${entry.id}`, {
      method: 'PUT',
      body: { status: 'accepted' },
    });
    expect(statusUpdate.status).toBe(500);
    expect(((await statusUpdate.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    // Failed PUT relevance update
    const relUpdate = await callProject('proj-1', `/${entry.id}`, {
      method: 'PUT',
      body: { relevance: 'high' },
    });
    expect(relUpdate.status).toBe(500);
    expect(((await relUpdate.json()) as { error: string }).error.toLowerCase()).toContain('not saved');

    expect(await realStore.getInclusion('user-1', 'proj-1', entry.id)).toEqual(beforeInclusion);
  });
});

describe('Project_Inclusion idempotence and Source_Relevance validation (Reqs 1.12, 16.1, 16.4, 16.8)', () => {
  it('makes including the same entry in the same project twice idempotent and preserves origin, relevance, and reason', async () => {
    const { store, callProject } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'ai',
      metadata: { title: 'Reusable Evidence Paper' },
    });

    // Seed an accepted inclusion with non-default origin, reason, and relevance.
    const first = await callProject('proj-1', '', {
      body: { entryId: entry.id, status: 'accepted', origin: 'ai', reason: 'Addresses objective 1' },
    });
    expect(first.status).toBe(201);
    const rated = await callProject('proj-1', `/${entry.id}`, {
      method: 'PUT',
      body: { relevance: 'high' },
    });
    expect(rated.status).toBe(200);
    const expected = (await store.getInclusion('user-1', 'proj-1', entry.id))!;

    // Including the same entry again in proj-1 is idempotent: 200, one row, all fields preserved.
    const second = await callProject('proj-1', '', {
      body: { entryId: entry.id, origin: 'researcher', reason: 'Should not overwrite' },
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as InclusionResponse;
    expect(secondBody).toMatchObject({
      projectId: 'proj-1',
      entryId: entry.id,
      status: 'accepted',
      origin: 'ai',
      reason: 'Addresses objective 1',
      relevance: 'high',
    });
    expect(await store.listInclusions('user-1', 'proj-1')).toEqual([expected]);

    // Re-including a `rejected` or `candidate` inclusion promotes it to `accepted` without creating a second row,
    // preserving origin, reason, and relevance (Req 1.12).
    await store.include('user-1', 'proj-2', entry.id, {
      status: 'rejected',
      origin: 'ai',
      reason: 'Initial discovery reason',
    });
    await store.setRelevance('user-1', 'proj-2', entry.id, 'low');

    const promoted = await callProject('proj-2', '', {
      body: { entryId: entry.id, origin: 'researcher' },
    });
    expect(promoted.status).toBe(200);
    expect(await promoted.json()).toMatchObject({
      projectId: 'proj-2',
      entryId: entry.id,
      status: 'accepted',
      origin: 'ai',
      reason: 'Initial discovery reason',
      relevance: 'low',
    });
    expect(await store.listInclusions('user-1', 'proj-2')).toHaveLength(1);
  });

  it('rejects invalid relevance values with 400 leaving prior relevance and status unchanged, and accepts all valid relevance values independently of quality', async () => {
    const { store, callProject } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Quality vs Relevance Paper' },
    });
    await store.setQuality('user-1', entry.id, 'high');
    await store.include('user-1', 'proj-1', entry.id, { status: 'candidate', origin: 'ai', reason: 'Match' });
    await store.setRelevance('user-1', 'proj-1', entry.id, 'moderate');
    await store.include('user-1', 'proj-2', entry.id, { status: 'accepted', origin: 'researcher' });
    await store.setRelevance('user-1', 'proj-2', entry.id, 'low');

    const beforeProj1 = (await store.getInclusion('user-1', 'proj-1', entry.id))!;

    // Invalid relevance values (including combined with a valid status change) are rejected atomically.
    const invalidPayloads: Array<Record<string, unknown>> = [
      { relevance: 'very-high' },
      { relevance: '' },
      { relevance: 'HIGH' },
      { relevance: 5 },
      { relevance: null },
      { status: 'accepted', relevance: 'bogus' },
    ];

    for (const payload of invalidPayloads) {
      const res = await callProject('proj-1', `/${entry.id}`, {
        method: 'PUT',
        body: payload,
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error.toLowerCase()).toContain('not saved');
      expect(await store.getInclusion('user-1', 'proj-1', entry.id)).toEqual(beforeProj1);
    }

    // All four valid relevance values succeed independently of entry `sourceQuality` and other projects.
    const validRelevances: SourceRelevance[] = ['high', 'moderate', 'low', 'not-assessed'];
    for (const relevance of validRelevances) {
      const res = await callProject('proj-1', `/${entry.id}`, {
        method: 'PUT',
        body: { relevance },
      });
      expect(res.status).toBe(200);
      const updated = (await res.json()) as InclusionResponse;
      expect(updated.relevance).toBe(relevance);
      expect(updated.status).toBe('candidate');
      expect((await store.get('user-1', entry.id))?.sourceQuality).toBe('high');
      expect((await store.getInclusion('user-1', 'proj-2', entry.id))?.relevance).toBe('low');
    }
  });
});
