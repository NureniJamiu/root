// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySql } from '../../__tests__/memory-sql';
import { memoryBlobStore } from '../../blob-store';
import { createDatasetStore } from '../../dataset-store';
import type { DatasetVersionDetail } from '../../dataset-store';
import { createRateLimiter, createSqlAiStore } from '../ai-store';
import { validateQueryPlan } from '../query';
import { deriveKeyFromSecret } from '../keys';
import { readAiEnv } from '../providers';
import { createAiRouter } from '../routes';
import { jsonModel } from './mock';
import type { QueryPlanOutput } from '../contracts';

const PROJECT_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const CSV = 'id,score,group\np1,1,A\np2,2,A\np3,2,A\np4,3,A\np5,5,B\np6,6,B\np7,6,B\np8,7,B\n';

const canvas = {
  id: PROJECT_1,
  schemaVersion: 3,
  title: 'Team trust',
  updatedAt: '2026-12-19T00:00:00.000Z',
  nodes: [
    { id: 'approach', type: 'approach', title: 'Quantitative approach', body: '', position: { x: 0, y: 0 }, fields: { paradigm: 'quantitative' }, images: [] },
    { id: 'inst', type: 'instrument', title: 'Trust survey', body: '', position: { x: 0, y: 0 }, fields: { kind: 'questionnaire' }, images: [] },
    { id: 'obj1', type: 'objective', title: 'Compare trust across teams', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    { id: 'vscore', type: 'variable', title: 'Trust score', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'ratio', role: 'dependent' }, images: [] },
    { id: 'vgroup', type: 'variable', title: 'Team group', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'nominal', role: 'independent' }, images: [] },
  ],
  edges: [],
} as unknown as Parameters<typeof validateQueryPlan>[1]['canvas'];

const columns = [
  { name: 'score', variableNodeId: 'vscore', ordinal: 1, inferredType: 'numeric' as const },
  { name: 'group', variableNodeId: 'vgroup', ordinal: 2, inferredType: 'text' as const },
];

function version(rows: number): DatasetVersionDetail {
  return {
    table: {
      columns: ['score', 'group'],
      rows: Array.from({ length: rows }, (_, i) => ({ score: String(i), group: i % 2 ? 'B' : 'A' })),
    },
    columns: columns.map((c) => ({ ...c })),
    versionNumber: 1,
    rowCount: rows,
    columnCount: 2,
  } as unknown as DatasetVersionDetail;
}

function plan(overrides: Partial<QueryPlanOutput> = {}): QueryPlanOutput {
  return {
    technique: 'welch-t',
    columns: [
      { column: 'score', role: 'outcome' },
      { column: 'group', role: 'group' },
    ],
    rationale: 'Compare the mean trust score across groups.',
    cautions: ['Check variance assumptions.'],
    ...overrides,
  };
}

describe('ai.query deterministic plan validation', () => {
  it('accepts a gate-passing plan and fills a deterministic fallback title', () => {
    const { plan: normalized, gate } = validateQueryPlan(plan(), {
      canvas,
      datasetKind: 'tabular',
      datasetColumns: columns,
      version: version(8),
      datasetTitle: 'Scores',
      query: 'Compare trust across teams',
    });
    expect(gate).toEqual({ ok: true, reasons: [] });
    expect(normalized).toMatchObject({
      technique: 'welch-t',
      techniqueLabel: 'Independent samples t-test (Welch)',
      title: 'Independent samples t-test (Welch) — Scores (v1)',
      alpha: 0.05,
      rationale: 'Compare the mean trust score across groups.',
      cautions: ['Check variance assumptions.'],
    });
  });

  it('refuses invented columns, unknown techniques and wrong measurement levels', () => {
    const invented = validateQueryPlan(
      plan({ columns: [{ column: 'nope', role: 'outcome' }, { column: 'group', role: 'group' }] }),
      {
        canvas,
        datasetKind: 'tabular',
        datasetColumns: columns,
        version: version(8),
        datasetTitle: 'Scores',
        query: 'q',
      },
    );
    expect(invented.gate.ok).toBe(false);
    expect(invented.gate.reasons.join(' ')).toContain('Column "nope" is not in this dataset version.');

    const unknown = validateQueryPlan(plan({ technique: 'magic-test' }), {
      canvas,
      datasetKind: 'tabular',
      datasetColumns: columns,
      version: version(8),
      datasetTitle: 'Scores',
      query: 'q',
    });
    expect(unknown.gate.ok).toBe(false);
    expect(unknown.plan.techniqueLabel).toBeNull();
    expect(unknown.gate.reasons.join(' ')).toContain('Unknown analysis technique "magic-test".');

    const wrongLevel = validateQueryPlan(
      plan({ columns: [{ column: 'score', role: 'outcome' }, { column: 'score', role: 'group' }] }),
      {
        canvas,
        datasetKind: 'tabular',
        datasetColumns: columns,
        version: version(8),
        datasetTitle: 'Scores',
        query: 'q',
      },
    );
    expect(wrongLevel.gate.ok).toBe(false);
    expect(wrongLevel.gate.reasons.join(' ')).toContain('was selected more than once');

    const tooSmall = validateQueryPlan(plan(), {
      canvas,
      datasetKind: 'tabular',
      datasetColumns: columns,
      version: version(2),
      datasetTitle: 'Scores',
      query: 'q',
    });
    expect(tooSmall.gate.ok).toBe(false);
    expect(tooSmall.gate.reasons.join(' ')).toContain('needs at least 4 rows');
  });

  it('refuses non-tabular datasets through the shared gate', () => {
    const out = validateQueryPlan(plan(), {
      canvas,
      datasetKind: 'transcript',
      datasetColumns: columns,
      version: version(8),
      datasetTitle: 'Interview',
      query: 'q',
    });
    expect(out.gate.ok).toBe(false);
    expect(out.gate.reasons.join(' ')).toContain('require a tabular dataset');
  });
});

async function start() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES (?, 'user-1', 'Team trust', ?, 5, '', '')",
    PROJECT_1,
    JSON.stringify(canvas),
  );
  const datasets = createDatasetStore(sql, memoryBlobStore(), {
    now: () => '2026-12-19T10:00:00.000Z',
  });
  const dataset = await datasets.create('user-1', PROJECT_1, 'user-1', {
    title: 'Scores',
    fileName: 'scores.csv',
    bytes: new TextEncoder().encode(CSV),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  await datasets.updateColumns('user-1', PROJECT_1, dataset.id, {
    columns: [
      { name: 'id', variableNodeId: null },
      { name: 'score', variableNodeId: 'vscore' },
      { name: 'group', variableNodeId: 'vgroup' },
    ],
  });
  const transcript = await datasets.create('user-1', PROJECT_1, 'user-1', {
    title: 'Interview',
    fileName: 'notes.txt',
    bytes: new TextEncoder().encode('P1: We lose track.\n'),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });

  const app = express();
  app.use((_req, res, next) => {
    res.locals.userId = 'user-1';
    next();
  });
  app.use(
    '/api/ai',
    createAiRouter({
      store: createSqlAiStore(memorySql()),
      env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
      cryptoKey: await deriveKeyFromSecret('test'),
      defaultPlan: 'free',
      limiter: createRateLimiter(100, 60_000),
      datasets,
      loadProject: async (_u, pid) =>
        pid === PROJECT_1
          ? {
              title: 'Team trust',
              canvas: { title: 'Team trust', nodes: [], edges: [] },
              graph: {
                nodes: canvas.nodes.map((n) => ({
                  id: n.id,
                  type: n.type,
                  title: n.title,
                  fields: n.fields,
                })),
                edges: [],
              },
              documents: [],
            }
          : null,
      buildModel: () => jsonModel(plan({ title: 'Trust by team group' })),
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body: unknown): Promise<Response> =>
    fetch(`${origin}/api/ai${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { call, datasetId: dataset.id, transcriptId: transcript.id };
}

describe('POST /api/ai/query-plan', () => {
  it('returns a validated inspectable plan behind human acceptance without running anything', async () => {
    const { call, datasetId } = await start();
    const res = await call('/query-plan', {
      projectId: PROJECT_1,
      datasetId,
      query: 'Compare trust scores across team groups',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      datasetVersionNumber: number;
      dataSha256: string;
      datasetTitle: string;
      query: string;
      plan: { technique: string; techniqueLabel: string; title: string; columns: unknown[]; cautions: string[] };
      gate: { ok: boolean; reasons: string[] };
      model: { id: string };
      allowance: { used: number };
    };
    expect(body.datasetVersionNumber).toBe(1);
    expect(body.datasetTitle).toBe('Scores');
    expect(body.query).toBe('Compare trust scores across team groups');
    expect(body.dataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.plan).toMatchObject({
      technique: 'welch-t',
      techniqueLabel: 'Independent samples t-test (Welch)',
      title: 'Trust by team group',
    });
    expect(body.plan.columns).toHaveLength(2);
    expect(body.gate).toEqual({ ok: true, reasons: [] });
    expect(body.model.id).toBeTruthy();
    expect(body.allowance.used).toBe(1);
  });

  it('reports gate reasons for non-tabular data and rejects malformed requests', async () => {
    const { call, datasetId, transcriptId } = await start();
    const transcript = await call('/query-plan', {
      projectId: PROJECT_1,
      datasetId: transcriptId,
      query: 'Code this transcript',
    });
    expect(transcript.status).toBe(200);
    const body = (await transcript.json()) as { gate: { ok: boolean; reasons: string[] } };
    expect(body.gate.ok).toBe(false);
    expect(body.gate.reasons.join(' ')).toContain('require a tabular dataset');

    const empty = await call('/query-plan', { projectId: PROJECT_1, datasetId, query: '   ' });
    expect(empty.status).toBe(400);
    const missing = await call('/query-plan', {
      projectId: PROJECT_1,
      datasetId: 'missing',
      query: 'Compare scores',
    });
    expect(missing.status).toBe(404);
    const unknownProject = await call('/query-plan', {
      projectId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      datasetId,
      query: 'Compare scores',
    });
    expect(unknownProject.status).toBe(404);
  });
});
