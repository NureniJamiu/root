// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { createAnalysisRouter } from '../analysis-api';
import type { AnalysisAuditEvent } from '../analysis-api';
import { unavailableAnalysisRunner } from '../analysis-methods';
import type { AnalysisRunner } from '../analysis-methods';
import { createNodeAnalysisRunner } from '../analysis-runner-node';
import { createAnalysisStore } from '../analysis-store';
import { memoryBlobStore } from '../blob-store';
import { createDatasetStore } from '../dataset-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const CSV = 'score,group\n1,A\n2,A\n2,A\n3,A\n5,B\n6,B\n6,B\n7,B\n';

function canvasJson() {
  return JSON.stringify({
    id: 'p1',
    schemaVersion: 3,
    title: 'Course study',
    updatedAt: '2026-12-19T00:00:00.000Z',
    nodes: [
      { id: 'approach', type: 'approach', title: 'Quant', body: '', position: { x: 0, y: 0 }, fields: { paradigm: 'quantitative' }, images: [] },
      { id: 'inst', type: 'instrument', title: 'Survey', body: '', position: { x: 0, y: 0 }, fields: { kind: 'questionnaire' }, images: [] },
      { id: 'v1', type: 'variable', title: 'Score', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'ratio', role: 'dependent' }, images: [] },
      { id: 'v2', type: 'variable', title: 'Group', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'nominal', role: 'independent' }, images: [] },
      { id: 'tech', type: 'analysis-technique', title: 'Welch', body: '', position: { x: 0, y: 0 }, fields: { family: 'parametric-comparison' }, images: [] },
      { id: 'obj1', type: 'objective', title: 'Compare groups', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    ],
    edges: [],
  });
}

async function start(options: { runner?: AnalysisRunner; csv?: string } = {}) {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES ('p1', 'owner', 'Course study', ?, 6, '', '')",
    canvasJson(),
  );
  const datasets = createDatasetStore(sql, memoryBlobStore(), { now: () => '2026-12-19T10:00:00.000Z' });
  const dataset = await datasets.create('owner', 'p1', 'actor', {
    title: 'Scores',
    fileName: 'scores.csv',
    bytes: new TextEncoder().encode(options.csv ?? CSV),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  await datasets.updateColumns('owner', 'p1', dataset.id, {
    columns: [
      { name: 'score', variableNodeId: 'v1' },
      { name: 'group', variableNodeId: 'v2' },
    ],
  });

  const store = createAnalysisStore(sql, datasets, {
    runner: options.runner ?? createNodeAnalysisRunner(),
    now: () => '2026-12-19T11:00:00.000Z',
  });
  const audit: Array<{ projectId: string; actorId: string; event: AnalysisAuditEvent }> = [];
  const app = express();
  app.use('/api/projects/:pid/analyses', (req, res, next) => {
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
    '/api/projects/:pid/analyses',
    createAnalysisRouter({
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
    fetch(`${origin}/api/projects/p1/analyses${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': 'application/json',
        ...(init.user === null ? {} : { 'x-user': init.user ?? 'actor' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { call, audit, datasetId: dataset.id, sql };
}

describe('/api/projects/:pid/analyses', () => {
  it('runs a methodology-gated Welch t-test, stores results and exposes the exact script', async () => {
    const { call, audit, datasetId } = await start();
    expect((await call('', { user: null })).status).toBe(401);
    expect((await call('')).status).toBe(200);

    const ran = await call('/run', {
      body: {
        datasetId,
        technique: 'welch-t',
        columns: [
          { column: 'score', role: 'outcome' },
          { column: 'group', role: 'group' },
        ],
        analysisTechniqueNodeId: 'tech',
      },
    });
    expect(ran.status).toBe(201);
    const result = (await ran.json()) as {
      id: string;
      technique: string;
      family: string;
      source: string;
      tool: string;
      datasetVersionNumber: number;
      dataSha256: string;
      script: string;
      scriptVersion: string;
      result: { statistics: Array<{ id: string; value: number | null }> };
      assumptions: Array<{ id: string }>;
    };
    expect(result).toMatchObject({
      technique: 'welch-t',
      family: 'parametric-comparison',
      source: 'native',
      tool: 'python-phase1',
      datasetVersionNumber: 1,
      scriptVersion: 'root-python-phase2-1',
    });
    expect(result.dataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.script).toContain(result.dataSha256);
    expect(result.script).toContain('welch-t');
    expect(result.result.statistics.find((s) => s.id === 'p')?.value).toBeLessThan(0.05);
    expect(result.assumptions.length).toBeGreaterThan(0);
    expect(audit[0]?.event).toMatchObject({ action: 'analysis.ran', objectKind: 'analysis_result', objectId: result.id });

    const list = (await (await call('')).json()) as Array<{ id: string; title: string; dataSha256: string }>;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: result.id, dataSha256: result.dataSha256 });
    const filtered = (await (await call(`?datasetId=${datasetId}&versionNumber=1`)).json()) as unknown[];
    expect(filtered).toHaveLength(1);
    expect(((await (await call(`?datasetId=${datasetId}&versionNumber=2`)).json()) as unknown[])).toHaveLength(0);

    const detail = (await (await call(`/${result.id}`)).json()) as { script: string };
    expect(detail.script).toBe(result.script);

    const script = await call(`/${result.id}/script`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toContain('text/x-python');
    expect(await script.text()).toBe(result.script);
  });

  it('refuses tests that fail the deterministic methodology gate and never runs them', async () => {
    const { call, datasetId } = await start();
    const refused = await call('/run', {
      body: {
        datasetId,
        technique: 'pearson',
        columns: [
          { column: 'score', role: 'variable' },
          { column: 'group', role: 'variable' },
        ],
      },
    });
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { code: string; reasons: string[] };
    expect(body.code).toBe('gate-refused');
    expect(body.reasons.join(' ')).toMatch(/nominal/);

    const badTechnique = await call('/run', {
      body: { datasetId, technique: 'not-a-real-test', columns: [{ column: 'score', role: 'variable' }] },
    });
    expect(badTechnique.status).toBe(400);
  });

  it('plans power with no selected columns and stores its options in the script', async () => {
    const { call, datasetId } = await start();
    const res = await call('/run', {
      body: {
        datasetId,
        technique: 'power',
        columns: [],
        powerTest: 'two-sample-t',
        effectSize: 0.5,
        targetPower: 0.8,
      },
    });
    expect(res.status).toBe(201);
    const result = (await res.json()) as {
      technique: string;
      script: string;
      parameters: Record<string, unknown>;
      result: { statistics: Array<{ id: string; value: number | string | null }> };
    };
    expect(result.technique).toBe('power');
    expect(result.script).toContain('two-sample-t');
    expect(result.parameters).toMatchObject({ powerTest: 'two-sample-t', effectSize: 0.5, targetPower: 0.8 });
    const required = result.result.statistics.find((s) => s.id === 'required_total')?.value;
    expect(required).toBeGreaterThan(100);
    expect(required).toBeLessThan(150);
  });

  it('stores accepted conversational plan provenance in result parameters', async () => {
    const { call, datasetId } = await start();
    const res = await call('/run', {
      body: {
        datasetId,
        technique: 'welch-t',
        columns: [
          { column: 'score', role: 'outcome' },
          { column: 'group', role: 'group' },
        ],
        conversational: {
          query: 'Compare trust scores across team groups',
          rationale: 'Welch test compares group means without equal variance.',
          cautions: ['Check group sizes.'],
        },
      },
    });
    expect(res.status).toBe(201);
    const result = (await res.json()) as {
      parameters: { conversational?: unknown };
      script: string;
    };
    expect(result.parameters.conversational).toEqual({
      query: 'Compare trust scores across team groups',
      rationale: 'Welch test compares group means without equal variance.',
      cautions: ['Check group sizes.'],
    });
    expect(result.script).toContain('welch-t');
  });

  it('runs binary logistic regression through the API', async () => {
    const rows = ['score,group'];
    for (const score of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
      rows.push(`${score},low`);
    }
    for (const score of [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
      rows.push(`${score},high`);
    }
    const { call, datasetId } = await start({ csv: `${rows.join('\n')}\n` });
    const res = await call('/run', {
      body: {
        datasetId,
        technique: 'logistic-regression',
        columns: [
          { column: 'group', role: 'outcome' },
          { column: 'score', role: 'predictor' },
        ],
      },
    });
    expect(res.status).toBe(201);
    const result = (await res.json()) as {
      technique: string;
      family: string;
      result: { statistics: Array<{ id: string; value: number | string | null }> };
    };
    expect(result.technique).toBe('logistic-regression');
    expect(result.family).toBe('advanced-modeling');
    const accuracy = result.result.statistics.find((s) => s.id === 'accuracy')?.value as number;
    expect(accuracy).toBeGreaterThan(0.5);
  });

  it('refuses logistic regression when the outcome is not binary or the sample is too small', async () => {
    const { call, datasetId } = await start();
    const refused = await call('/run', {
      body: {
        datasetId,
        technique: 'logistic-regression',
        columns: [
          { column: 'group', role: 'outcome' },
          { column: 'score', role: 'predictor' },
        ],
      },
    });
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { reasons: string[] };
    expect(body.reasons.join(' ')).toMatch(/at least 20 rows/);
  });

  it('imports external R/SPSS/Python results with artifacts and provenance', async () => {
    const { call, audit, datasetId } = await start();
    const imported = await call('/import', {
      body: {
        datasetId,
        title: 'SPSS regression output',
        technique: 'linear-regression',
        tool: 'SPSS',
        parameters: { enter: 'simultaneous' },
        script: 'REGRESSION /MISSING LISTWISE.',
        result: {
          summary: 'R² = .64; satisfaction predicts retention.',
          statistics: [{ id: 'r2', label: 'R²', value: 0.64 }],
          tables: [
            {
              id: 'coefficients',
              title: 'Coefficients',
              columns: ['Term', 'B', 'p'],
              rows: [['Satisfaction', 0.4, 0.001]],
            },
          ],
          warnings: [],
        },
        assumptions: [{ label: 'Residual normality', passed: true, detail: 'Q-Q inspected.' }],
        artifacts: [
          { name: 'residuals.png', kind: 'plot', mime: 'image/png', content: 'iVBORw0KGgo=' },
        ],
      },
    });
    expect(imported.status).toBe(201);
    const result = (await imported.json()) as {
      id: string;
      source: string;
      tool: string;
      family: string;
      script: string;
      artifacts: Array<{ name: string; kind: string }>;
      result: { tables: unknown[] };
    };
    expect(result).toMatchObject({
      source: 'external',
      tool: 'SPSS',
      family: 'regression',
      script: 'REGRESSION /MISSING LISTWISE.',
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.result.tables).toHaveLength(1);
    expect(audit.at(-1)?.event.action).toBe('analysis.imported');
    expect((await call(`/${result.id}/script`)).status).toBe(200);
  });

  it('reports native compute as unavailable on runtimes without Python', async () => {
    const { call, datasetId } = await start({ runner: unavailableAnalysisRunner() });
    const res = await call('/run', {
      body: {
        datasetId,
        technique: 'descriptives',
        columns: [{ column: 'score', role: 'variable' }],
      },
    });
    expect(res.status).toBe(503);
    expect((await res.json()) as { code: string }).toMatchObject({ code: 'runner-unavailable' });
  });

  it('returns 404 for unknown results and datasets', async () => {
    const { call, datasetId } = await start();
    expect((await call('/missing')).status).toBe(404);
    const res = await call('/run', {
      body: { datasetId: 'missing', technique: 'descriptives', columns: [{ column: 'score', role: 'variable' }] },
    });
    expect(res.status).toBe(404);
    expect((await call('/import', { body: { datasetId } })).status).toBe(400);
  });
});
