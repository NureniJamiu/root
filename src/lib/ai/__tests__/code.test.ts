// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySql } from '../../__tests__/memory-sql';
import { memoryBlobStore } from '../../blob-store';
import { createDatasetStore } from '../../dataset-store';
import { createQualitativeStore } from '../../qualitative-store';
import { createRateLimiter, createSqlAiStore } from '../ai-store';
import { validateCodeOutput } from '../code';
import { deriveKeyFromSecret } from '../keys';
import { readAiEnv } from '../providers';
import { createAiRouter } from '../routes';
import { jsonModel } from './mock';

const PROJECT_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const LINES = [
  'How do you handle shift handoffs?',
  'We lose track when shifts change.',
  'The checklist helps a lot.',
  'Sometimes the checklist is ignored.',
];
const TRANSCRIPT = [
  'Interviewer: How do you handle shift handoffs?',
  'P1: We lose track when shifts change.',
  'P2: The checklist helps a lot.',
  'P1: Sometimes the checklist is ignored.',
].join('\n');

function span(rowIndex: number, phrase: string) {
  const text = LINES[rowIndex]!;
  const startOffset = text.indexOf(phrase);
  return {
    rowIndex,
    startOffset,
    endOffset: startOffset + phrase.length,
    quote: phrase,
  };
}

describe('ai.code validator', () => {
  it('keeps only exact spans and drops duplicates, unknown rows and altered quotes', () => {
    const rows = LINES.map((text, rowIndex) => ({ rowIndex, line: null, speaker: null, text, startMs: null, endMs: null }));
    const valid = span(1, 'lose track');
    const out = validateCodeOutput(
      {
        summary: 'Coordination is fragile.',
        codes: [
          { ...valid, label: 'Coordination breakdown' },
          { ...valid, label: 'Coordination breakdown' },
          { ...span(2, 'checklist helps'), quote: 'checklist helps!', label: 'Checklist support' },
          { rowIndex: 99, startOffset: 0, endOffset: 3, quote: 'abc', label: 'Unknown row' },
          { ...span(3, 'ignored'), label: 'Checklist bypass', notes: 'Mentioned with frustration.' },
        ],
      },
      rows,
    );
    expect(out.codes.map((c) => c.label)).toEqual(['Coordination breakdown', 'Checklist bypass']);
    expect(out.codes[1]?.notes).toBe('Mentioned with frustration.');
    expect(out.discardedCount).toBe(3);
  });
});

async function start() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES (?, 'user-1', 'Handoffs', ?, 0, '', '')",
    PROJECT_1,
    JSON.stringify({
      id: PROJECT_1,
      schemaVersion: 3,
      title: 'Handoffs',
      updatedAt: '2026-12-19T00:00:00.000Z',
      nodes: [
        { id: 'inst', type: 'instrument', title: 'Interview guide', body: '', position: { x: 0, y: 0 }, fields: { kind: 'interview-guide' }, images: [] },
        { id: 'obj1', type: 'objective', title: 'Understand handoffs', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
      ],
      edges: [],
    }),
  );
  const datasets = createDatasetStore(sql, memoryBlobStore(), {
    now: () => '2026-12-19T10:00:00.000Z',
  });
  const transcript = await datasets.create('user-1', PROJECT_1, 'user-1', {
    title: 'Interview 1',
    fileName: 'interview.txt',
    bytes: new TextEncoder().encode(TRANSCRIPT),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  const qualitative = createQualitativeStore(sql, datasets, {
    now: () => '2026-12-19T12:00:00.000Z',
  });

  const codes = [
    { ...span(1, 'lose track'), label: 'Coordination breakdown', notes: 'Shifts change without a shared record.' },
    { ...span(2, 'checklist helps'), label: 'Checklist support' },
    { ...span(3, 'ignored'), quote: 'ignored!', label: 'Bad quote' },
  ];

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
      qualitative,
      loadProject: async (_u, pid) =>
        pid === PROJECT_1
          ? {
              title: 'Handoffs',
              canvas: { title: 'Handoffs', nodes: [], edges: [] },
              graph: { nodes: [], edges: [] },
              documents: [],
            }
          : null,
      buildModel: () => jsonModel({ summary: 'Coordination is fragile.', codes }),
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
  return { call, transcriptId: transcript.id, datasets, qualitative };
}

describe('POST /api/ai/code', () => {
  it('returns verified span-anchored candidates behind human acceptance', async () => {
    const { call, transcriptId, qualitative } = await start();
    const res = await call('/code', { projectId: PROJECT_1, datasetId: transcriptId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      summary: string;
      datasetVersionNumber: number;
      dataSha256: string;
      discardedCount: number;
      codedRows: number;
      totalRows: number;
      codes: Array<{
        id: string;
        status: string;
        origin: string;
        aiModel: string | null;
        rowIndex: number;
        quote: string;
        label: string;
        speaker: string | null;
      }>;
    };
    expect(body.summary).toBe('Coordination is fragile.');
    expect(body.datasetVersionNumber).toBe(1);
    expect(body.dataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.discardedCount).toBe(1);
    expect(body.codedRows).toBe(2);
    expect(body.totalRows).toBe(4);
    expect(body.codes).toHaveLength(2);
    expect(body.codes[0]).toMatchObject({
      status: 'candidate',
      origin: 'ai',
      rowIndex: 1,
      quote: 'lose track',
      label: 'Coordination breakdown',
      speaker: 'P1',
    });
    expect(body.codes[0]?.aiModel).toBeTruthy();

    const listed = await qualitative.list('user-1', PROJECT_1, { datasetId: transcriptId });
    expect(listed.codes).toHaveLength(2);
    expect(listed.codes.every((c) => c.status === 'candidate')).toBe(true);
  });

  it('accepts an explicit row selection and refuses non-transcript datasets', async () => {
    const { call, transcriptId, datasets } = await start();
    const selected = await call('/code', {
      projectId: PROJECT_1,
      datasetId: transcriptId,
      rowIndexes: [2],
      guidance: 'Focus on tools',
    });
    expect(selected.status).toBe(200);

    const csv = await datasets.create('user-1', PROJECT_1, 'user-1', {
      title: 'Survey',
      fileName: 'data.csv',
      bytes: new TextEncoder().encode('id,score\na,1\n'),
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
    });
    const notTranscript = await call('/code', { projectId: PROJECT_1, datasetId: csv.id });
    expect(notTranscript.status).toBe(422);

    const missing = await call('/code', { projectId: PROJECT_1, datasetId: 'missing' });
    expect(missing.status).toBe(404);

    const unknownProject = await call('/code', { projectId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', datasetId: transcriptId });
    expect(unknownProject.status).toBe(404);
  });
});
