// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createDatasetRouter } from '../dataset-api';
import type { DatasetAuditEvent } from '../dataset-api';
import { createDatasetStore } from '../dataset-store';
import type { DatasetVersionDetail } from '../dataset-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const CSV = 'id,trust\np1,5\np2,9\np3,Maybe\np3,5\np4,\n';

function canvasJson() {
  return JSON.stringify({
    id: 'p1',
    schemaVersion: 3,
    title: 'Course study',
    updatedAt: '2026-12-19T00:00:00.000Z',
    nodes: [
      { id: 'inst', type: 'instrument', title: 'Survey', body: '', position: { x: 0, y: 0 }, fields: { kind: 'questionnaire' }, images: [] },
      {
        id: 'item1',
        type: 'instrument-item',
        title: 'Trust rating',
        body: '',
        position: { x: 0, y: 0 },
        fields: { responseFormat: 'likert', scalePoints: '5', options: ['1', '2', '3', '4', '5'], validationMin: 1, validationMax: 5 },
        images: [],
      },
      { id: 'v1', type: 'variable', title: 'Trust', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'ordinal', role: 'dependent' }, images: [] },
      { id: 'obj1', type: 'objective', title: 'Evaluate trust', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    ],
    edges: [
      { id: 'e1', source: 'inst', target: 'item1', relationType: 'contains-item', sourceSide: 'right', targetSide: 'left' },
      { id: 'e2', source: 'item1', target: 'v1', relationType: 'measures', sourceSide: 'right', targetSide: 'left' },
      { id: 'e3', source: 'item1', target: 'obj1', relationType: 'addresses', sourceSide: 'right', targetSide: 'left' },
    ],
  });
}

async function start() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES ('p1', 'owner', 'Course study', ?, 4, '', '')",
    canvasJson(),
  );
  const store = createDatasetStore(sql, memoryBlobStore(), { now: () => '2026-12-19T10:00:00.000Z' });
  const audit: Array<{ projectId: string; actorId: string; event: DatasetAuditEvent }> = [];
  const app = express();
  app.use('/api/projects/:pid/datasets', (req, res, next) => {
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
    '/api/projects/:pid/datasets',
    createDatasetRouter({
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
    fetch(`${origin}/api/projects/p1/datasets${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': 'application/json',
        ...(init.user === null ? {} : { 'x-user': init.user ?? 'actor' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { call, audit };
}

async function upload(call: Awaited<ReturnType<typeof start>>['call']) {
  const res = await call('', {
    body: {
      title: 'Survey responses',
      description: 'Week 1',
      fileName: 'responses.csv',
      fileBase64: Buffer.from(CSV).toString('base64'),
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
    },
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

describe('/api/projects/:pid/datasets', () => {
  it('uploads immutable data, lists it and downloads the original file', async () => {
    const { call, audit } = await start();
    expect((await call('', { user: null })).status).toBe(401);
    expect((await call('')).status).toBe(200);
    const created = await upload(call);
    expect(audit[0]).toMatchObject({
      projectId: 'p1',
      actorId: 'actor',
      event: { action: 'dataset.uploaded', objectKind: 'dataset', objectId: created.id },
    });

    const list = (await (await call('')).json()) as Array<{ id: string; title: string }>;
    expect(list).toEqual([expect.objectContaining({ id: created.id, title: 'Survey responses' })]);

    const detail = (await (await call(`/${created.id}`)).json()) as {
      columns: Array<{ name: string }>;
      versions: Array<{ versionNumber: number }>;
    };
    expect(detail.columns.map((c) => c.name)).toEqual(['id', 'trust']);
    expect(detail.versions.map((v) => v.versionNumber)).toEqual([1]);

    const source = await call(`/${created.id}/source`);
    expect(source.status).toBe(200);
    expect(source.headers.get('content-disposition')).toContain('responses.csv');
    expect(await source.text()).toBe(CSV);
  });

  it('maps columns, refreshes the deterministic report and derives working copies', async () => {
    const { call, audit } = await start();
    const created = await upload(call);

    const mapped = await call(`/${created.id}/columns`, {
      method: 'PUT',
      body: {
        columns: [
          { name: 'id', variableNodeId: null },
          { name: 'trust', variableNodeId: 'v1' },
        ],
      },
    });
    expect(mapped.status).toBe(200);
    expect(audit.at(-1)?.event.action).toBe('dataset.mapping-updated');

    const v1 = (await (await call(`/${created.id}/versions/1`)).json()) as DatasetVersionDetail;
    const rangeFlag = v1.flags.find((f) => f.code === 'out-of-range')!;
    expect(rangeFlag).toBeDefined();

    const disposition = await call(`/${created.id}/versions/1/flags/${rangeFlag.id}/disposition`, {
      method: 'POST',
      body: { action: 'transform', value: '4', note: 'Corrected from paper form' },
    });
    expect(disposition.status).toBe(200);
    const resolved = (await disposition.json()) as {
      disposition: string;
      flag: { disposition: string; resolvedVersionNumber: number };
      version: DatasetVersionDetail;
    };
    expect(resolved.disposition).toBe('transform');
    expect(resolved.flag).toMatchObject({ disposition: 'transform', resolvedVersionNumber: 2 });
    expect(resolved.version.versionNumber).toBe(2);
    expect(resolved.version.table.rows[1]!.trust).toBe('4');
    expect(resolved.version.parentVersionNumber).toBe(1);
    expect(audit.at(-1)?.event.action).toBe('dataset.flag-disposed');

    const ignored = await call(`/${created.id}/versions/1/flags/${v1.flags.find((f) => f.code === 'missing-value')!.id}/disposition`, {
      method: 'POST',
      body: { action: 'ignore' },
    });
    expect(ignored.status).toBe(200);

    const derived = await call(`/${created.id}/versions`, {
      method: 'POST',
      body: {
        baseVersion: 1,
        label: 'Dropped duplicate',
        operations: [{ type: 'exclude-rows', rowIndexes: [3] }],
      },
    });
    expect(derived.status).toBe(200);
    const derivedBody = (await derived.json()) as DatasetVersionDetail;
    expect(derivedBody.versionNumber).toBe(3);
    expect(derivedBody.rowCount).toBe(4);
    expect(audit.at(-1)?.event.action).toBe('dataset.version-created');

    const versions = (await (await call(`/${created.id}`)).json()) as {
      latestVersion: number;
      rowCount: number;
      mappedColumnCount: number;
    };
    expect(versions).toMatchObject({ latestVersion: 3, rowCount: 4, mappedColumnCount: 1 });
  });

  it('returns clear 4xx responses for invalid uploads, versions and flags', async () => {
    const { call } = await start();
    expect((await call('', { body: { title: 'No file' } })).status).toBe(400);
    expect(
      (
        await call('', {
          body: {
            title: 'Bad base64',
            fileName: 'data.csv',
            fileBase64: '***',
            instrumentNodeId: 'inst',
            objectiveNodeIds: ['obj1'],
          },
        })
      ).status,
    ).toBe(400);
    expect((await call('/missing')).status).toBe(404);
    const created = await upload(call);
    expect((await call(`/${created.id}/versions/abc`)).status).toBe(404);
    expect((await call(`/${created.id}/versions/99`)).status).toBe(404);
    expect(
      (
        await call(`/${created.id}/versions/1/flags/nope/disposition`, {
          method: 'POST',
          body: { action: 'ignore' },
        })
      ).status,
    ).toBe(404);
    const v1 = (await (await call(`/${created.id}/versions/1`)).json()) as DatasetVersionDetail;
    const flag = v1.flags.find((f) => f.code === 'duplicate-id')!;
    expect(
      (
        await call(`/${created.id}/versions/1/flags/${flag.id}/disposition`, {
          method: 'POST',
          body: { action: 'transform' },
        })
      ).status,
    ).toBe(400);
  });
});
