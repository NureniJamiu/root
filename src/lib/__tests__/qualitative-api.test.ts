// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createDatasetStore } from '../dataset-store';
import { createQualitativeRouter } from '../qualitative-api';
import type { QualitativeAuditEvent } from '../qualitative-api';
import { createQualitativeStore } from '../qualitative-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const TRANSCRIPT = [
  'Interviewer: How do you handle shift handoffs?',
  'P1: We lose track when shifts change.',
  'P2: The checklist helps a lot.',
  'P1: Sometimes the checklist is ignored.',
].join('\n');

const LINES = [
  'How do you handle shift handoffs?',
  'We lose track when shifts change.',
  'The checklist helps a lot.',
  'Sometimes the checklist is ignored.',
];

function canvasJson() {
  return JSON.stringify({
    id: 'p1',
    schemaVersion: 3,
    title: 'Qualitative study',
    updatedAt: '2026-12-19T00:00:00.000Z',
    nodes: [
      { id: 'inst', type: 'instrument', title: 'Interview guide', body: '', position: { x: 0, y: 0 }, fields: { kind: 'interview-guide' }, images: [] },
      { id: 'obj1', type: 'objective', title: 'Understand handoffs', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
      { id: 'rq1', type: 'research-question', title: 'How do handoffs fail?', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    ],
    edges: [],
  });
}

async function start() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES ('p1', 'owner', 'Qualitative study', ?, 3, '', '')",
    canvasJson(),
  );
  const datasets = createDatasetStore(sql, memoryBlobStore(), { now: () => '2026-12-19T10:00:00.000Z' });
  const dataset = await datasets.create('owner', 'p1', 'actor', {
    title: 'Interview 1',
    fileName: 'interview.txt',
    bytes: new TextEncoder().encode(TRANSCRIPT),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  const store = createQualitativeStore(sql, datasets, { now: () => '2026-12-19T12:00:00.000Z' });
  const audit: Array<{ projectId: string; actorId: string; event: QualitativeAuditEvent }> = [];
  const app = express();
  app.use('/api/projects/:pid/qualitative', (req, res, next) => {
    const user = req.header('x-user');
    if (!user) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = user;
    res.locals.actorId = user;
    res.locals.ownerId = 'owner';
    next();
  });
  app.use(
    '/api/projects/:pid/qualitative',
    createQualitativeRouter({
      store,
      audit: (projectId, actorId, event) => {
        audit.push({ projectId, actorId, event });
      },
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (
    path: string,
    init: { method?: string; body?: unknown; user?: string | null } = {},
  ): Promise<Response> =>
    fetch(`${origin}/api/projects/p1/qualitative${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': 'application/json',
        ...(init.user === null ? {} : { 'x-user': init.user ?? 'actor' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const codeInput = (rowIndex: number, phrase: string, label: string) => {
    const text = LINES[rowIndex]!;
    const startOffset = text.indexOf(phrase);
    return {
      datasetId: dataset.id,
      rowIndex,
      startOffset,
      endOffset: startOffset + phrase.length,
      quote: phrase,
      label,
    };
  };
  return { call, audit, datasetId: dataset.id, store, sql, codeInput, origin, datasets };
}

describe('/api/projects/:pid/qualitative', () => {
  it('creates span-anchored codes, verifies exact quotes and rejects bad spans', async () => {
    const { call, audit, datasetId, codeInput } = await start();
    expect((await call('', { user: null })).status).toBe(401);
    expect(await (await call('')).json()).toEqual({ codes: [], themes: [] });

    const created = await call('/codes', { body: codeInput(1, 'lose track', 'Coordination breakdown') });
    expect(created.status).toBe(201);
    const code = (await created.json()) as {
      id: string;
      status: string;
      origin: string;
      quote: string;
      speaker: string | null;
      lineLabel: string | null;
      datasetVersionNumber: number;
      dataSha256: string;
    };
    expect(code).toMatchObject({
      status: 'accepted',
      origin: 'researcher',
      quote: 'lose track',
      speaker: 'P1',
      lineLabel: '2',
      datasetVersionNumber: 1,
    });
    expect(code.dataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(audit[0]?.event).toMatchObject({ action: 'code.created', objectKind: 'qualitative_code', objectId: code.id });

    const mismatch = await call('/codes', {
      body: { ...codeInput(1, 'lose track', 'Wrong'), quote: 'lose track!' },
    });
    expect(mismatch.status).toBe(422);
    expect((await mismatch.json()) as { code: string }).toMatchObject({ code: 'span-mismatch' });

    const outOfBounds = await call('/codes', {
      body: { ...codeInput(1, 'lose track', 'Bad'), endOffset: 999 },
    });
    expect(outOfBounds.status).toBe(422);

    const listed = (await (await call(`?datasetId=${datasetId}&versionNumber=1`)).json()) as {
      codes: Array<{ id: string; label: string }>;
    };
    expect(listed.codes).toHaveLength(1);
    expect(listed.codes[0]).toMatchObject({ id: code.id, label: 'Coordination breakdown' });
  });

  it('keeps AI candidates behind human acceptance and supports rename, reject and merge', async () => {
    const { call, store, datasetId, codeInput, audit } = await start();
    const accepted = (await (await call('/codes', { body: codeInput(1, 'lose track', 'Coordination breakdown') })).json()) as { id: string };
    const other = (await (await call('/codes', { body: codeInput(3, 'ignored', 'Checklist bypass') })).json()) as { id: string };

    const ai = await store.createAiCandidates('owner', 'p1', 'ai', {
      datasetId,
      aiModel: 'mock-model',
      proposals: [
        { ...codeInput(2, 'checklist helps', 'Checklist support'), notes: '' },
        { rowIndex: 2, startOffset: 0, endOffset: 4, quote: 'NOT!', label: 'Bad span' },
      ],
    });
    expect(ai.codes).toHaveLength(1);
    expect(ai.discardedCount).toBe(1);
    const candidate = ai.codes[0]!;
    expect(candidate).toMatchObject({ status: 'candidate', origin: 'ai', aiModel: 'mock-model' });

    const beforeAccept = (await (await call('/themes', {
      body: {
        datasetId,
        title: 'Checklist',
        codeIds: [candidate.id],
      },
    })).json()) as { code: string; error: string };
    expect(beforeAccept.code).toBe('not-accepted');

    const acceptedCand = await call(`/codes/${candidate.id}/accept`, { method: 'POST', body: {} });
    expect(acceptedCand.status).toBe(200);
    expect((await acceptedCand.json()) as { status: string }).toMatchObject({ status: 'accepted' });
    expect(audit.at(-1)?.event.action).toBe('code.accepted');

    const renamed = await call(`/codes/${candidate.id}`, {
      method: 'PATCH',
      body: { label: 'Checklist as support', notes: 'Mentioned with emphasis' },
    });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()) as { label: string; notes: string }).toMatchObject({
      label: 'Checklist as support',
      notes: 'Mentioned with emphasis',
    });

    const rejected = await call(`/codes/${other.id}/reject`, { method: 'POST', body: {} });
    expect(rejected.status).toBe(200);
    expect((await rejected.json()) as { status: string }).toMatchObject({ status: 'rejected' });

    // A rejected code cannot be grouped into a theme.
    const rejectedTheme = await call('/themes', {
      body: { datasetId, title: 'Bad', codeIds: [other.id] },
    });
    expect(rejectedTheme.status).toBe(422);

    // Merging a rejected code into an accepted one keeps themes valid.
    const merged = await call(`/codes/${other.id}/merge`, {
      body: { targetCodeId: accepted.id },
    });
    expect(merged.status).toBe(200);
    expect((await merged.json()) as { status: string; mergedIntoId: string }).toMatchObject({
      status: 'merged',
      mergedIntoId: accepted.id,
    });
    expect((await call(`/codes/${other.id}/accept`, { method: 'POST', body: {} })).status).toBe(409);
  });

  it('builds themes with sub-themes, objective/RQ links, contrasting views and negative cases', async () => {
    const { call, datasetId, codeInput } = await start();
    const c1 = (await (await call('/codes', { body: codeInput(1, 'lose track', 'Coordination breakdown') })).json()) as { id: string };
    const c2 = (await (await call('/codes', { body: codeInput(3, 'checklist is ignored', 'Checklist bypass') })).json()) as { id: string };
    const c3 = (await (await call('/codes', { body: codeInput(2, 'checklist helps', 'Checklist support') })).json()) as { id: string };

    const parentRes = await call('/themes', {
      body: {
        datasetId,
        title: 'Handoff fragility',
        description: 'Continuity breaks when informal routines fail.',
        codeIds: [c1.id, c2.id],
        objectiveNodeIds: ['obj1'],
        researchQuestionNodeIds: ['rq1'],
        contrastingPerspective: 'Checklists are experienced as both support and constraint.',
        negativeCaseCodeIds: [c3.id],
      },
    });
    expect(parentRes.status).toBe(201);
    const parent = (await parentRes.json()) as {
      id: string;
      status: string;
      codeIds: string[];
      negativeCaseCodeIds: string[];
      contrastingPerspective: string;
      objectiveNodeIds: string[];
    };
    expect(parent).toMatchObject({
      status: 'accepted',
      codeIds: [c1.id, c2.id],
      negativeCaseCodeIds: [c3.id],
      contrastingPerspective: 'Checklists are experienced as both support and constraint.',
      objectiveNodeIds: ['obj1'],
    });

    const subRes = await call('/themes', {
      body: {
        datasetId,
        title: 'Informal memory',
        codeIds: [c1.id],
        parentThemeId: parent.id,
      },
    });
    expect(subRes.status).toBe(201);
    const sub = (await subRes.json()) as { id: string; parentThemeId: string };
    expect(sub.parentThemeId).toBe(parent.id);

    const cycle = await call(`/themes/${parent.id}`, {
      method: 'PATCH',
      body: { parentThemeId: sub.id },
    });
    expect(cycle.status).toBe(422);

    const edited = await call(`/themes/${sub.id}`, {
      method: 'PATCH',
      body: {
        title: 'Informal memory of handoffs',
        codeIds: [c1.id, c3.id],
        contrastingPerspective: 'Some shifts keep a written log.',
      },
    });
    expect(edited.status).toBe(200);
    expect((await edited.json()) as { title: string; codeIds: string[] }).toMatchObject({
      title: 'Informal memory of handoffs',
      codeIds: [c1.id, c3.id],
    });

    const badLink = await call('/themes', {
      body: { datasetId, title: 'Bad link', codeIds: [c1.id], objectiveNodeIds: ['rq1'] },
    });
    expect(badLink.status).toBe(422);

    const rejected = await call(`/themes/${sub.id}/reject`, { method: 'POST', body: {} });
    expect(rejected.status).toBe(200);
    expect((await rejected.json()) as { status: string }).toMatchObject({ status: 'rejected' });
    expect((await call(`/themes/${sub.id}`, { method: 'PATCH', body: { title: 'No' } })).status).toBe(409);
    const reaccepted = await call(`/themes/${sub.id}/accept`, { method: 'POST', body: {} });
    expect(reaccepted.status).toBe(200);
    expect((await reaccepted.json()) as { status: string }).toMatchObject({ status: 'accepted' });
  });

  it('removes codes and themes when a project is purged', async () => {
    const { call, sql, codeInput } = await start();
    const created = (await (await call('/codes', { body: codeInput(1, 'lose track', 'Coordination breakdown') })).json()) as { id: string };
    const store = createQualitativeStore(sql, createDatasetStore(sql, memoryBlobStore()));
    const statements = store.removeProjectStatements('p1');
    await sql.batch(statements);
    const remaining = (await (await call('')).json()) as { codes: unknown[] };
    expect(remaining.codes).toEqual([]);
    expect(created.id).toBeTruthy();
  });

  it('returns clear errors for non-transcript datasets and unknown ids', async () => {
    const { call, datasets } = await start();
    const csv = await datasets.create('owner', 'p1', 'actor', {
      title: 'Survey',
      fileName: 'data.csv',
      bytes: new TextEncoder().encode('id,score\na,1\nb,2\n'),
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
    });
    const res = await call('/codes', {
      body: { datasetId: csv.id, rowIndex: 0, startOffset: 0, endOffset: 1, quote: 'a', label: 'Nope' },
    });
    expect(res.status).toBe(422);
    expect((await res.json()) as { code: string }).toMatchObject({ code: 'not-transcript' });

    expect((await call('/codes/nope/accept')).status).toBe(404);
    expect((await call('/themes/nope/reject')).status).toBe(404);
    expect((await call('/codes', { body: { datasetId: 'missing' } })).status).toBe(400);
  });
});
