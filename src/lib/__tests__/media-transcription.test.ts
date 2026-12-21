// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createAiRouter } from '../ai/routes';
import { createRateLimiter, createSqlAiStore } from '../ai/ai-store';
import { deriveKeyFromSecret } from '../ai/keys';
import { readAiEnv } from '../ai/providers';
import { usage } from '../ai/__tests__/mock';
import { createDatasetRouter } from '../dataset-api';
import type { DatasetAuditEvent } from '../dataset-api';
import { createDatasetStore, DatasetError } from '../dataset-store';
import { createQualitativeStore } from '../qualitative-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const PROJECT_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const enc = (text: string) => new TextEncoder().encode(text);
const WAV = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
  0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00,
]);
const SRT = [
  '1',
  '00:00:00,000 --> 00:00:02,400',
  'P1: Welcome to the session.',
  '',
  '2',
  '00:00:02,500 --> 00:00:05,400',
  'P2: Thanks. Let us walk through the checklist.',
  '',
].join('\n');

function canvasJson() {
  return JSON.stringify({
    id: PROJECT_1,
    schemaVersion: 3,
    title: 'Handoff study',
    updatedAt: '2026-12-19T00:00:00.000Z',
    nodes: [
      { id: 'inst', type: 'instrument', title: 'Interview guide', body: '', position: { x: 0, y: 0 }, fields: { kind: 'interview-guide' }, images: [] },
      { id: 'obj1', type: 'objective', title: 'Understand handoffs', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    ],
    edges: [],
  });
}

async function setupProject() {
  const sql = memorySql();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES (?, 'owner', 'Handoff study', ?, 2, '', '')",
    PROJECT_1,
    canvasJson(),
  );
  const blobs = memoryBlobStore();
  const datasets = createDatasetStore(sql, blobs, { now: () => '2026-12-19T10:00:00.000Z' });
  return { sql, blobs, datasets };
}

async function uploadMedia(datasets: ReturnType<typeof createDatasetStore>) {
  return datasets.create('owner', PROJECT_1, 'owner', {
    title: 'Shift handoff audio',
    fileName: 'session.wav',
    bytes: WAV,
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
}

describe('media datasets and transcript derivation', () => {
  it('stores media as an immutable source and derives numbered transcript versions', async () => {
    const { datasets, blobs } = await setupProject();
    const media = await uploadMedia(datasets);
    expect(media.kind).toBe('media');
    expect(media.sourceFormat).toBe('audio');
    expect(media.sourceMime).toBe('audio/wav');
    expect(media.latestVersion).toBeNull();
    expect(media.rowCount).toBeNull();
    expect(media.versions).toEqual([]);
    expect(media.columns).toEqual([]);
    expect(new Uint8Array((await blobs.get(media.sourceBlobKey))!.bytes)).toEqual(WAV);

    const v1 = await datasets.importTranscriptSidecar('owner', PROJECT_1, media.id, 'owner', {
      fileName: 'session.srt',
      bytes: enc(SRT),
    });
    expect(v1.versionNumber).toBe(1);
    expect(v1.parentVersionNumber).toBeNull();
    expect(v1.table.columns).toEqual(['line', 'speaker', 'text', 'startMs', 'endMs']);
    expect(v1.table.rows).toEqual([
      { line: '1', speaker: 'P1', text: 'Welcome to the session.', startMs: '0', endMs: '2400' },
      {
        line: '2',
        speaker: 'P2',
        text: 'Thanks. Let us walk through the checklist.',
        startMs: '2500',
        endMs: '5400',
      },
    ]);
    expect(v1.transformationLog[0]).toMatchObject({
      type: 'transcript-imported',
      fileName: 'session.srt',
      rows: 2,
    });

    const afterSidecar = await datasets.get('owner', PROJECT_1, media.id);
    expect(afterSidecar.latestVersion).toBe(1);
    expect(afterSidecar.columns.map((c) => c.name)).toEqual([
      'line',
      'speaker',
      'text',
      'startMs',
      'endMs',
    ]);

    const v2 = await datasets.createTranscriptVersion(
      'owner',
      PROJECT_1,
      media.id,
      'owner',
      {
        segments: [
          { speaker: 'Speaker 1', text: 'Welcome.', startMs: 0, endMs: 2400 },
          { speaker: 'Speaker 2', text: 'Thanks.', startMs: 2500, endMs: 5400 },
        ],
        log: { type: 'transcript-created', source: 'ai', model: 'test:model' },
      },
    );
    expect(v2.versionNumber).toBe(2);
    expect(v2.parentVersionNumber).toBe(1);
    expect(v2.table.rows.map((r) => r.startMs)).toEqual(['0', '2500']);
    expect(v2.columns.map((c) => c.name)).toHaveLength(5);
    expect(v2.transformationLog).toEqual([
      expect.objectContaining({ type: 'transcript-created', source: 'ai', model: 'test:model' }),
    ]);

    // The original upload stays byte-for-byte identical.
    const source = await datasets.readSource('owner', PROJECT_1, media.id);
    expect(source.mime).toBe('audio/wav');
    expect(source.fileName).toBe('session.wav');
    expect(source.bytes).toEqual(WAV);
  });

  it('rejects invalid timestamps, sidecars for non-media datasets and non-sidecar files', async () => {
    const { datasets } = await setupProject();
    const media = await uploadMedia(datasets);
    await expect(
      datasets.createTranscriptVersion('owner', PROJECT_1, media.id, 'owner', {
        segments: [{ speaker: 'P1', text: 'Backwards', startMs: 900, endMs: 500 }],
        log: { type: 'transcript-created' },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid' });
    await expect(
      datasets.createTranscriptVersion('owner', PROJECT_1, media.id, 'owner', {
        segments: [
          { speaker: 'P1', text: 'Second', startMs: 500, endMs: 800 },
          { speaker: 'P2', text: 'First', startMs: 100, endMs: 400 },
        ],
        log: { type: 'transcript-created' },
      }),
    ).rejects.toBeInstanceOf(DatasetError);
    await expect(
      datasets.importTranscriptSidecar('owner', PROJECT_1, media.id, 'owner', {
        fileName: 'notes.txt',
        bytes: enc('not a timed sidecar'),
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      datasets.importTranscriptSidecar('owner', PROJECT_1, media.id, 'owner', {
        fileName: 'broken.srt',
        bytes: enc('1\n00:00:02,000 --> 00:00:01,000\nBackwards.\n'),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const csv = await datasets.create('owner', PROJECT_1, 'owner', {
      title: 'Scores',
      fileName: 'scores.csv',
      bytes: enc('id,score\n1,4\n'),
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
    });
    await expect(
      datasets.importTranscriptSidecar('owner', PROJECT_1, csv.id, 'owner', {
        fileName: 'session.srt',
        bytes: enc(SRT),
      }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/audio or video/i) });
  });
});

async function startDatasetApi() {
  const { sql, blobs } = await setupProject();
  const store = createDatasetStore(sql, blobs, { now: () => '2026-12-19T10:00:00.000Z' });
  const audit: DatasetAuditEvent[] = [];
  const app = express();
  app.use((_req, res, next) => {
    res.locals.userId = 'owner';
    res.locals.actorId = 'owner';
    res.locals.ownerId = 'owner';
    next();
  });
  app.use(
    '/api/projects/:pid/datasets',
    createDatasetRouter({
      store,
      audit: (_projectId, _actorId, event) => {
        audit.push(event);
      },
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${origin}/api/projects/${PROJECT_1}/datasets${path}`, init);
  return { call, audit };
}

describe('/api/projects/:pid/datasets media routes', () => {
  it('streams media inline with byte ranges and imports transcript sidecars', async () => {
    const { call, audit } = await startDatasetApi();
    const createdRes = await call('', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Shift handoff audio',
        fileName: 'session.wav',
        fileBase64: Buffer.from(WAV).toString('base64'),
        instrumentNodeId: 'inst',
        objectiveNodeIds: ['obj1'],
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      id: string;
      kind: string;
      sourceFormat: string;
      latestVersion: number | null;
      versions: unknown[];
    };
    expect(created).toMatchObject({
      kind: 'media',
      sourceFormat: 'audio',
      latestVersion: null,
      versions: [],
    });

    const full = await call(`/${created.id}/media`);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('audio/wav');
    expect(full.headers.get('content-disposition')).toContain('inline');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe(String(WAV.byteLength));
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(WAV);

    const partial = await call(`/${created.id}/media`, { headers: { Range: 'bytes=0-3' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-3/${WAV.byteLength}`);
    expect(partial.headers.get('content-length')).toBe('4');
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(WAV.slice(0, 4));

    const openEnded = await call(`/${created.id}/media`, { headers: { Range: 'bytes=16-' } });
    expect(openEnded.status).toBe(206);
    expect(openEnded.headers.get('content-range')).toBe(`bytes 16-19/${WAV.byteLength}`);
    expect(new Uint8Array(await openEnded.arrayBuffer())).toEqual(WAV.slice(16));

    const suffix = await call(`/${created.id}/media`, { headers: { Range: 'bytes=-4' } });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe(`bytes 16-19/${WAV.byteLength}`);

    const badRange = await call(`/${created.id}/media`, { headers: { Range: 'bytes=99-200' } });
    expect(badRange.status).toBe(416);
    expect(badRange.headers.get('content-range')).toBe(`bytes */${WAV.byteLength}`);

    const imported = await call(`/${created.id}/transcript`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'session.srt',
        fileBase64: Buffer.from(SRT).toString('base64'),
      }),
    });
    expect(imported.status).toBe(201);
    const version = (await imported.json()) as {
      versionNumber: number;
      table: { rows: Array<Record<string, string>> };
      columns: Array<{ name: string }>;
    };
    expect(version.versionNumber).toBe(1);
    expect(version.table.rows[0]).toMatchObject({
      speaker: 'P1',
      text: 'Welcome to the session.',
      startMs: '0',
      endMs: '2400',
    });
    expect(version.columns.map((c) => c.name)).toEqual([
      'line',
      'speaker',
      'text',
      'startMs',
      'endMs',
    ]);
    expect(audit.at(-1)).toMatchObject({
      action: 'dataset.transcript-imported',
      objectId: created.id,
      metadata: { version: 1, fileName: 'session.srt', rows: 2, timedRows: 2 },
    });
  });
});

function containsAudioFilePart(value: unknown, seen = new Set<unknown>()): boolean {
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  const record = value as Record<string, unknown>;
  if (record.type === 'file' && record.mediaType === 'audio/wav') return true;
  return Object.values(record).some((child) => containsAudioFilePart(child, seen));
}

async function startAiApi() {
  const { sql, datasets } = await setupProject();
  const qualitative = createQualitativeStore(sql, datasets, {
    now: () => '2026-12-19T12:00:00.000Z',
  });
  const media = await uploadMedia(datasets);
  const csv = await datasets.create('owner', PROJECT_1, 'owner', {
    title: 'Scores',
    fileName: 'scores.csv',
    bytes: enc('id,score\n1,4\n2,5\n'),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
  let capturedPrompt: unknown = null;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      capturedPrompt = options.prompt;
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              summary: 'Two speakers discuss the handoff checklist.',
              segments: [
                { speaker: 'Speaker 2', text: 'Thanks.', startMs: 2500, endMs: 5400 },
                { speaker: 'Invalid', text: 'Dropped', startMs: 6000, endMs: 5000 },
                { speaker: 'Speaker 1', text: 'Welcome.', startMs: 0, endMs: 2400 },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop', raw: undefined },
        usage: usage(120, 40),
        warnings: [],
      };
    },
  });
  const app = express();
  app.use((_req, res, next) => {
    res.locals.userId = 'owner';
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
      qualitative,
      loadProject: async (_u, pid) =>
        pid === PROJECT_1
          ? {
              title: 'Handoff study',
              canvas: { title: 'Handoff study', nodes: [], edges: [] },
              graph: { nodes: [], edges: [] },
              documents: [],
            }
          : null,
      buildModel: () => model,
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
  return {
    call,
    datasets,
    qualitative,
    mediaId: media.id,
    csvId: csv.id,
    prompt: () => capturedPrompt,
  };
}

describe('POST /api/ai/transcribe', () => {
  it('sends media to the model, validates timestamps and stores a diarized transcript version', async () => {
    const { call, datasets, qualitative, mediaId, csvId, prompt } = await startAiApi();
    const res = await call('/transcribe', {
      projectId: PROJECT_1,
      datasetId: mediaId,
      guidance: 'Label speakers clearly',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      datasetVersionNumber: number;
      dataSha256: string;
      summary: string;
      rows: number;
      discardedCount: number;
      durationMs: number;
      segments: Array<{ speaker: string; text: string; startMs: number; endMs: number }>;
      model: { id: string };
      allowance: { used: number };
    };
    expect(body.datasetVersionNumber).toBe(1);
    expect(body.dataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.summary).toContain('handoff checklist');
    expect(body.rows).toBe(2);
    expect(body.discardedCount).toBe(1);
    expect(body.durationMs).toBe(5400);
    expect(body.segments).toEqual([
      { speaker: 'Speaker 1', text: 'Welcome.', startMs: 0, endMs: 2400 },
      { speaker: 'Speaker 2', text: 'Thanks.', startMs: 2500, endMs: 5400 },
    ]);
    expect(body.model.id).toBeTruthy();
    expect(body.allowance.used).toBe(1);
    expect(containsAudioFilePart(prompt())).toBe(true);
    expect(JSON.stringify(prompt())).toContain('session.wav');

    const detail = await datasets.get('owner', PROJECT_1, mediaId);
    expect(detail.latestVersion).toBe(1);
    expect(detail.kind).toBe('media');
    const version = await datasets.getVersion('owner', PROJECT_1, mediaId, 1);
    expect(version.table.rows[0]).toMatchObject({
      line: '1',
      speaker: 'Speaker 1',
      text: 'Welcome.',
      startMs: '0',
      endMs: '2400',
    });
    expect(version.table.rows[1]).toMatchObject({
      line: '2',
      speaker: 'Speaker 2',
      text: 'Thanks.',
      startMs: '2500',
      endMs: '5400',
    });
    expect(version.transformationLog[0]).toMatchObject({
      type: 'transcript-created',
      source: 'ai',
      segmentCount: 2,
      discardedCount: 1,
      guidance: 'Label speakers clearly',
    });

    // Timed span anchors flow onto coded spans for media transcript versions.
    const code = await qualitative.createCode('owner', PROJECT_1, 'owner', {
      datasetId: mediaId,
      versionNumber: 1,
      rowIndex: 0,
      startOffset: 0,
      endOffset: 8,
      quote: 'Welcome.',
      label: 'Opening',
    });
    expect(code.startMs).toBe(0);
    expect(code.endMs).toBe(2400);

    const notMedia = await call('/transcribe', { projectId: PROJECT_1, datasetId: csvId });
    expect(notMedia.status).toBe(422);
    expect(((await notMedia.json()) as { error: string }).error).toMatch(/audio or video/i);

    const missing = await call('/transcribe', { projectId: PROJECT_1, datasetId: 'missing' });
    expect(missing.status).toBe(404);
  });
});
