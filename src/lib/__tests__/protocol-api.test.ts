// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { createProtocolRouter } from '../protocol-api';
import type { ProtocolAuditEvent } from '../protocol-api';
import { createProtocolStore, evaluateProtocolAudit } from '../protocol-store';
import type { ProtocolAuditInput } from '../protocol-store';
import { createDatasetStore } from '../dataset-store';
import { memoryBlobStore } from '../blob-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

function condition(name: string, role: 'experimental' | 'control' | 'other', plannedN: number | null = null) {
  return { name, role, treatmentNodeId: null, plannedN };
}

function trial(subjectCode: string, conditionName: string, trialIndex: number, sequence: number) {
  return { subjectCode, conditionName, trialIndex, sequence };
}

function baseInput(overrides: Partial<ProtocolAuditInput> = {}): ProtocolAuditInput {
  return {
    design: 'between',
    conditions: [condition('Checklist', 'experimental'), condition('Control', 'control')],
    trials: [
      trial('S1', 'Checklist', 1, 1),
      trial('S2', 'Control', 1, 2),
      trial('S3', 'Control', 1, 3),
      trial('S4', 'Checklist', 1, 4),
    ],
    randomizationNodeId: 'rand',
    randomization: { id: 'rand', method: 'block' },
    ...overrides,
  };
}

function check(audit: ReturnType<typeof evaluateProtocolAudit>, code: string) {
  return audit.checks.find((entry) => entry.code === code);
}

describe('evaluateProtocolAudit', () => {
  it('passes a balanced randomized between-subjects log planned to equal allocation', () => {
    const audit = evaluateProtocolAudit(
      baseInput({
        conditions: [condition('Checklist', 'experimental', 2), condition('Control', 'control', 2)],
      }),
    );
    expect(audit.ok).toBe(true);
    expect(audit.subjectCount).toBe(4);
    expect(audit.trialCount).toBe(4);
    expect(audit.randomization).toMatchObject({
      linkedNodeId: 'rand',
      method: 'block',
      assignmentOrder: ['Checklist', 'Control', 'Control', 'Checklist'],
      runs: 3,
      expectedRuns: 3,
      maxRun: 2,
      balanced: true,
      predictable: false,
    });
    expect(check(audit, 'randomization-link')).toMatchObject({ passed: true });
    expect(check(audit, 'condition-balance')).toMatchObject({ passed: true });
  });

  it('flags within-subject incomplete cells, trial gaps, duplicates and unknown conditions', () => {
    const audit = evaluateProtocolAudit({
      design: 'within',
      conditions: [condition('A', 'experimental'), condition('B', 'control')],
      trials: [
        trial('S1', 'A', 1, 1),
        trial('S1', 'A', 1, 2),
        trial('S1', 'B', 1, 3),
        trial('S1', 'A', 3, 4),
        trial('S2', 'A', 1, 5),
        trial('S2', 'C', 2, 6),
      ],
      randomization: null,
    });
    expect(audit.ok).toBe(false);
    expect(audit.duplicateTrials).toEqual([{ subjectCode: 'S1', conditionName: 'A', trialIndex: 1 }]);
    expect(audit.unknownConditions).toEqual(['C']);
    expect(audit.incompleteSubjects).toEqual([{ subjectCode: 'S2', missingConditions: ['B'] }]);
    expect(check(audit, 'duplicate-trials')).toMatchObject({ passed: false, severity: 'error' });
    expect(check(audit, 'unknown-condition')).toMatchObject({ passed: false, severity: 'error' });
    expect(check(audit, 'within-subjects-completeness')).toMatchObject({ passed: false });
    expect(check(audit, 'trial-sequence-gaps')).toMatchObject({ passed: false });
    expect(check(audit, 'randomization-link')).toMatchObject({ passed: false });
  });

  it('flags between-subjects crossover, imbalance and predictable assignment order', () => {
    const audit = evaluateProtocolAudit({
      design: 'between',
      conditions: [condition('A', 'experimental'), condition('B', 'control')],
      trials: [
        trial('S1', 'A', 1, 1),
        trial('S2', 'B', 1, 2),
        trial('S3', 'B', 1, 3),
        trial('S4', 'B', 1, 4),
        trial('S1', 'B', 2, 5),
      ],
      randomizationNodeId: 'rand',
      randomization: { id: 'rand', method: 'simple' },
    });
    expect(audit.ok).toBe(false);
    expect(check(audit, 'between-subjects-crossover')).toMatchObject({ passed: false });
    expect(check(audit, 'condition-balance')).toMatchObject({ passed: false });
    expect(check(audit, 'randomization-balance')).toMatchObject({ passed: false });
    expect(audit.randomization.assignmentOrder).toEqual(['A', 'B', 'B', 'B']);
    expect(audit.randomization.maxRun).toBe(3);
    expect(audit.randomization.predictable).toBe(true);
    expect(check(audit, 'randomization-predictability')).toMatchObject({ passed: false });
  });

  it('refuses a linked randomization card with method none or missing', () => {
    const none = evaluateProtocolAudit(
      baseInput({ randomization: { id: 'rand', method: 'none' } }),
    );
    expect(check(none, 'randomization-link')).toMatchObject({ passed: false });

    const unlinked = evaluateProtocolAudit(
      baseInput({ randomizationNodeId: null, randomization: null }),
    );
    expect(check(unlinked, 'randomization-link')).toMatchObject({ passed: false });

    const missingCard = evaluateProtocolAudit(
      baseInput({ randomizationNodeId: 'gone', randomization: null }),
    );
    expect(check(missingCard, 'randomization-link')?.message).toContain('no longer on the canvas');
  });
});

const PROJECT_1 = 'p1';
const CANVAS = JSON.stringify({
  id: PROJECT_1,
  schemaVersion: 3,
  title: 'Protocol study',
  updatedAt: '2026-12-19T00:00:00.000Z',
  nodes: [
    { id: 'approach', type: 'approach', title: 'Experiment', body: '', position: { x: 0, y: 0 }, fields: { paradigm: 'quantitative' }, images: [] },
    { id: 'inst', type: 'instrument', title: 'Apparatus log', body: '', position: { x: 0, y: 0 }, fields: { kind: 'apparatus-protocol' }, images: [] },
    { id: 'obj1', type: 'objective', title: 'Test the checklist', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    { id: 'design1', type: 'design', title: 'RCT design', body: '', position: { x: 0, y: 0 }, fields: { kind: 'experimental' }, images: [] },
    { id: 'tr1', type: 'treatment', title: 'Checklist condition', body: '', position: { x: 0, y: 0 }, fields: { kind: 'experimental' }, images: [] },
    { id: 'tr2', type: 'treatment', title: 'Control condition', body: '', position: { x: 0, y: 0 }, fields: { kind: 'control' }, images: [] },
    { id: 'rand1', type: 'randomization', title: 'Block randomization', body: '', position: { x: 0, y: 0 }, fields: { method: 'block' }, images: [] },
  ],
  edges: [],
});

async function start() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES (?, 'owner', 'Protocol study', ?, 7, '', '')",
    PROJECT_1,
    CANVAS,
  );
  const datasets = createDatasetStore(sql, memoryBlobStore(), {
    now: () => '2026-12-19T10:00:00.000Z',
  });
  const dataset = await datasets.create('owner', PROJECT_1, 'actor', {
    title: 'Trials CSV',
    fileName: 'trials.csv',
    bytes: new TextEncoder().encode('subject,outcome\nS1,4\n'),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  const store = createProtocolStore(sql, {
    datasets,
    now: () => '2026-12-19T11:00:00.000Z',
  });
  const audit: Array<{ projectId: string; actorId: string; event: ProtocolAuditEvent }> = [];
  const app = express();
  app.use('/api/projects/:pid/protocols', (_req, res, next) => {
    res.locals.userId = 'owner';
    res.locals.actorId = 'actor';
    res.locals.ownerId = 'owner';
    next();
  });
  app.use(
    '/api/projects/:pid/protocols',
    createProtocolRouter({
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
  const call = async (path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> =>
    fetch(`${origin}/api/projects/${PROJECT_1}/protocols${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json' },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { call, audit, datasetId: dataset.id, sql, store };
}

describe('/api/projects/:pid/protocols', () => {
  it('creates a linked protocol log, logs trials and exposes deterministic audit results', async () => {
    const { call, audit, datasetId } = await start();
    const created = await call('', {
      body: {
        title: 'Checklist intervention pilot',
        description: 'Lab trial log',
        design: 'between',
        datasetId,
        instrumentNodeId: 'inst',
        objectiveNodeIds: ['obj1'],
        designNodeId: 'design1',
        randomizationNodeId: 'rand1',
      },
    });
    expect(created.status).toBe(201);
    const protocol = (await created.json()) as {
      id: string;
      title: string;
      datasetId: string;
      objectiveNodeIds: string[];
      design: string;
      conditions: unknown[];
      audit: { ok: boolean; checks: Array<{ code: string; passed: boolean }> };
    };
    expect(protocol).toMatchObject({
      title: 'Checklist intervention pilot',
      design: 'between',
      datasetId,
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
      designNodeId: 'design1',
      randomizationNodeId: 'rand1',
    });
    expect(protocol.conditions).toEqual([]);
    expect(protocol.audit.ok).toBe(false);

    const conditions = await call(`/${protocol.id}/conditions`, {
      method: 'PUT',
      body: {
        conditions: [
          { name: 'Checklist', role: 'experimental', treatmentNodeId: 'tr1', plannedN: 2 },
          { name: 'Control', role: 'control', treatmentNodeId: 'tr2', plannedN: 2 },
        ],
      },
    });
    expect(conditions.status).toBe(200);
    const withConditions = (await conditions.json()) as {
      conditions: Array<{ name: string; plannedN: number; treatmentNodeId: string }>;
    };
    expect(withConditions.conditions.map((c) => c.name)).toEqual(['Checklist', 'Control']);
    expect(withConditions.conditions[0]).toMatchObject({ plannedN: 2, treatmentNodeId: 'tr1' });

    const rows = [
      { subjectCode: 'S1', trialIndex: 1, conditionName: 'Checklist', outcome: 8, notes: 'smooth' },
      { subjectCode: 'S2', trialIndex: 1, conditionName: 'Control', outcome: 4 },
      { subjectCode: 'S3', trialIndex: 1, conditionName: 'Control', outcome: 5 },
      { subjectCode: 'S4', trialIndex: 1, conditionName: 'Checklist', outcome: 7 },
    ];
    let detail: {
      audit: { ok: boolean; checks: Array<{ code: string; passed: boolean }>; randomization: { method: string; balanced: boolean } };
      trials: Array<{ id: string; sequence: number; subjectCode: string }>;
      conditions: unknown[];
    } | null = null;
    for (const row of rows) {
      const res = await call(`/${protocol.id}/trials`, { body: row });
      expect(res.status).toBe(201);
      detail = (await res.json()) as typeof detail;
    }
    expect(detail!.trials.map((t) => t.sequence)).toEqual([1, 2, 3, 4]);
    expect(detail!.audit.ok).toBe(true);
    expect(detail!.audit.randomization).toMatchObject({ method: 'block', balanced: true });

    // Duplicate subject × condition × trial is flagged and removable.
    const duplicate = await call(`/${protocol.id}/trials`, { body: rows[0] });
    expect(duplicate.status).toBe(201);
    const dup = (await duplicate.json()) as {
      trials: Array<{ id: string }>;
      audit: { ok: boolean; duplicateTrials: unknown[] };
    };
    expect(dup.audit.ok).toBe(false);
    expect(dup.audit.duplicateTrials).toHaveLength(1);
    const lastTrialId = dup.trials[dup.trials.length - 1]!.id;
    const removed = await call(`/${protocol.id}/trials/${lastTrialId}`, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as { audit: { ok: boolean } }).audit.ok).toBe(true);

    // Unknown condition and removing a referenced condition are refused.
    const unknown = await call(`/${protocol.id}/trials`, {
      body: { subjectCode: 'S5', trialIndex: 1, conditionName: 'Ghost' },
    });
    expect(unknown.status).toBe(422);
    const removeCondition = await call(`/${protocol.id}/conditions`, {
      method: 'PUT',
      body: {
        conditions: [{ name: 'Checklist', role: 'experimental', treatmentNodeId: 'tr1', plannedN: 2 }],
      },
    });
    expect(removeCondition.status).toBe(409);

    const csv = await call(`/${protocol.id}/trials.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text.split('\n')[0]).toBe(
      'sequence,subjectCode,trialIndex,conditionName,outcome,outcomeLabel,recordedAt,notes',
    );
    expect(text).toContain('1,S1,1,Checklist,8,,,smooth');

    const list = (await (await call('')).json()) as Array<{
      id: string;
      conditionCount: number;
      trialCount: number;
      ok: boolean;
    }>;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: protocol.id,
      conditionCount: 2,
      trialCount: 4,
      ok: true,
    });
    expect(audit.map((entry) => entry.event.action)).toEqual([
      'protocol.created',
      'protocol.conditions-updated',
      'protocol.trial-logged',
      'protocol.trial-logged',
      'protocol.trial-logged',
      'protocol.trial-logged',
      'protocol.trial-logged',
      'protocol.trial-removed',
    ]);
  });

  it('validates canvas/dataset links and deletes protocol logs with their rows', async () => {
    const { call, sql } = await start();
    const badDesign = await call('', {
      body: { title: 'Bad', design: 'between', designNodeId: 'inst' },
    });
    expect(badDesign.status).toBe(422);
    expect(((await badDesign.json()) as { error: string }).error).toContain('design card');

    const badDataset = await call('', {
      body: { title: 'Bad', design: 'between', datasetId: 'missing' },
    });
    expect(badDataset.status).toBe(422);

    const created = await call('', { body: { title: 'Within log', design: 'within' } });
    const protocol = (await created.json()) as { id: string };
    await call(`/${protocol.id}/conditions`, {
      method: 'PUT',
      body: { conditions: [{ name: 'A', role: 'experimental' }, { name: 'B', role: 'control' }] },
    });
    const partial = await call(`/${protocol.id}/trials`, {
      body: { subjectCode: 'S1', trialIndex: 1, conditionName: 'A' },
    });
    const detail = (await partial.json()) as {
      audit: { ok: boolean; incompleteSubjects: Array<{ subjectCode: string; missingConditions: string[] }> };
    };
    expect(detail.audit.ok).toBe(false);
    expect(detail.audit.incompleteSubjects).toEqual([{ subjectCode: 'S1', missingConditions: ['B'] }]);

    const deleted = await call(`/${protocol.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);
    const trials = await sql.first<{ count: number }>(
      'SELECT COUNT(*) AS count FROM protocol_trial WHERE protocolId = ?',
      protocol.id,
    );
    expect(trials?.count).toBe(0);
    const conditions = await sql.first<{ count: number }>(
      'SELECT COUNT(*) AS count FROM protocol_condition WHERE protocolId = ?',
      protocol.id,
    );
    expect(conditions?.count).toBe(0);
    const missing = await call(`/${protocol.id}`);
    expect(missing.status).toBe(404);
  });
});
