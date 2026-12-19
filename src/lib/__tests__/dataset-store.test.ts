// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createDatasetStore, DatasetError } from '../dataset-store';
import { memorySql } from './memory-sql';

const enc = (text: string) => new TextEncoder().encode(text);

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
        fields: {
          responseFormat: 'likert',
          scalePoints: '5',
          options: ['1', '2', '3', '4', '5'],
          required: true,
          validationMin: 1,
          validationMax: 5,
        },
        images: [],
      },
      { id: 'v1', type: 'variable', title: 'Trust', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'ordinal', role: 'dependent' }, images: [] },
      { id: 'v2', type: 'variable', title: 'Notes', body: '', position: { x: 0, y: 0 }, fields: { measurementLevel: 'nominal', role: 'independent' }, images: [] },
      { id: 'obj1', type: 'objective', title: 'Evaluate trust', body: '', position: { x: 0, y: 0 }, fields: {}, images: [] },
    ],
    edges: [
      { id: 'e1', source: 'inst', target: 'item1', relationType: 'contains-item', sourceSide: 'right', targetSide: 'left' },
      { id: 'e2', source: 'item1', target: 'v1', relationType: 'measures', sourceSide: 'right', targetSide: 'left' },
      { id: 'e3', source: 'item1', target: 'obj1', relationType: 'addresses', sourceSide: 'right', targetSide: 'left' },
    ],
  });
}

async function setup() {
  const sql = memorySql();
  const blobs = memoryBlobStore();
  await sql.run(
    "INSERT INTO project (id, userId, title, canvas, nodeCount, createdAt, updatedAt) VALUES ('p1', 'owner', 'Course study', ?, 5, '', '')",
    canvasJson(),
  );
  const store = createDatasetStore(sql, blobs, { now: () => '2026-12-19T10:00:00.000Z' });
  return { sql, blobs, store };
}

const CSV = 'id,trust\np1,5\np2,9\np3,Maybe\np3,5\np4,\n';

async function upload(store: ReturnType<typeof createDatasetStore>, csv = CSV) {
  return store.create('owner', 'p1', 'actor', {
    title: 'Survey responses',
    description: 'Week 1 export',
    fileName: 'responses.csv',
    bytes: enc(csv),
    instrumentNodeId: 'inst',
    objectiveNodeIds: ['obj1'],
  });
}

describe('dataset store', () => {
  it('stores an immutable source blob and a parsed version 1', async () => {
    const { store, blobs } = await setup();
    const created = await upload(store);
    expect(created.title).toBe('Survey responses');
    expect(created.kind).toBe('tabular');
    expect(created.sourceFormat).toBe('csv');
    expect(created.sourceFileName).toBe('responses.csv');
    expect(created.objectiveNodeIds).toEqual(['obj1']);
    expect(created.latestVersion).toBe(1);
    expect(created.rowCount).toBe(5);
    expect(created.columnCount).toBe(2);
    expect(created.mappedColumnCount).toBe(0);
    expect(created.columns.map((c) => [c.name, c.inferredType])).toEqual([
      ['id', 'text'],
      ['trust', 'text'],
    ]);
    expect(created.versions).toHaveLength(1);
    expect(created.versions[0]).toMatchObject({ versionNumber: 1, parentVersionNumber: null, rowCount: 5 });

    const source = await store.readSource('owner', 'p1', created.id);
    expect(new TextDecoder().decode(source.bytes)).toBe(CSV);
    expect(source.fileName).toBe('responses.csv');
    expect(blobs.keys()).toEqual([
      `projects/p1/datasets/${created.id}/source`,
      `projects/p1/datasets/${created.id}/versions/v1.json`,
    ]);

    const list = await store.list('owner', 'p1');
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(created.id);

    const v1 = await store.getVersion('owner', 'p1', created.id, 1);
    expect(v1.table.rows).toHaveLength(5);
    // No mapping yet: missing value and duplicate ID are flagged deterministically.
    expect(v1.flags.map((f) => f.code)).toContain('missing-value');
    expect(v1.flags.map((f) => f.code)).toContain('duplicate-id');
    expect(v1.flags.every((f) => f.disposition === 'pending')).toBe(true);
    expect(v1.transformationLog).toEqual([]);
  });

  it('requires a collecting instrument and at least one objective from the canvas', async () => {
    const { store } = await setup();
    const base = {
      title: 'Bad upload',
      fileName: 'data.csv',
      bytes: enc(CSV),
      instrumentNodeId: 'inst',
      objectiveNodeIds: ['obj1'],
    };
    await expect(store.create('owner', 'p1', 'actor', { ...base, instrumentNodeId: 'v1' })).rejects.toThrow(
      DatasetError,
    );
    await expect(store.create('owner', 'p1', 'actor', { ...base, objectiveNodeIds: [] })).rejects.toThrow(
      /at least one objective/,
    );
    await expect(store.create('owner', 'p1', 'actor', { ...base, objectiveNodeIds: ['v1'] })).rejects.toThrow(
      /objective cards/,
    );
    await expect(store.create('owner', 'p1', 'actor', { ...base, fileName: 'data.pdf' })).rejects.toThrow(
      /\.csv/,
    );
  });

  it('maps columns to Variable nodes and derives flags from the instrument items', async () => {
    const { store } = await setup();
    const created = await upload(store);
    const mapped = await store.updateColumns('owner', 'p1', created.id, {
      columns: [
        { name: 'id', variableNodeId: null },
        { name: 'trust', variableNodeId: 'v1' },
      ],
    });
    expect(mapped.mappedColumnCount).toBe(1);
    expect(mapped.columns.find((c) => c.name === 'trust')?.variableNodeId).toBe('v1');

    const v1 = await store.getVersion('owner', 'p1', created.id, 1);
    const trustFlags = v1.flags.filter((f) => f.columnName === 'trust');
    expect(trustFlags.map((f) => `${f.code}:${f.value}`)).toEqual([
      'out-of-range:9',
      'invalid-value:Maybe',
      'missing-value:',
    ]);
    expect(new Set(v1.flags.map((f) => f.id)).size).toBe(v1.flags.length);

    await expect(
      store.updateColumns('owner', 'p1', created.id, {
        columns: [
          { name: 'id', variableNodeId: null },
          { name: 'trust', variableNodeId: 'nope' },
        ],
      }),
    ).rejects.toThrow(/Variable cards/);
    await expect(
      store.updateColumns('owner', 'p1', created.id, {
        columns: [{ name: 'trust', variableNodeId: 'v1' }],
      }),
    ).rejects.toThrow(/every dataset column/);
  });

  it('records ignore, exclude and transform dispositions without altering the source or source version', async () => {
    const { store, blobs } = await setup();
    const created = await upload(store);
    await store.updateColumns('owner', 'p1', created.id, {
      columns: [
        { name: 'id', variableNodeId: null },
        { name: 'trust', variableNodeId: 'v1' },
      ],
    });
    const v1 = await store.getVersion('owner', 'p1', created.id, 1);
    const missingFlag = v1.flags.find((f) => f.code === 'missing-value' && f.columnName === 'trust')!;
    const invalidFlag = v1.flags.find((f) => f.code === 'invalid-value')!;
    const rangeFlag = v1.flags.find((f) => f.code === 'out-of-range')!;

    const ignored = await store.disposeFlag('owner', 'p1', created.id, 1, missingFlag.id, 'actor', {
      action: 'ignore',
      note: 'Missing by design',
    });
    expect(ignored.disposition).toBe('ignore');
    expect(ignored.flag.disposition).toBe('ignore');
    expect(ignored.flag.note).toBe('Missing by design');
    expect(ignored.version.versionNumber).toBe(1);
    expect(ignored.version.transformationLog).toEqual([
      expect.objectContaining({ type: 'flag-ignored', flagId: missingFlag.id, note: 'Missing by design' }),
    ]);

    const excluded = await store.disposeFlag('owner', 'p1', created.id, 1, invalidFlag.id, 'actor', {
      action: 'exclude',
      note: 'Invalid entry',
    });
    expect(excluded.disposition).toBe('exclude');
    expect(excluded.version.versionNumber).toBe(2);
    expect(excluded.version.parentVersionNumber).toBe(1);
    expect(excluded.version.rowCount).toBe(4);
    expect(excluded.version.table.rows.map((r) => r.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(excluded.version.transformationLog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'exclude-rows', rowIndexes: [2] }),
        expect.objectContaining({
          type: 'flag-excluded',
          flagId: invalidFlag.id,
          sourceVersionNumber: 1,
          resolvedVersionNumber: 2,
        }),
      ]),
    );
    expect(excluded.version.flags.some((f) => f.code === 'invalid-value')).toBe(false);

    // Source version keeps its data; only the disposition and log changed.
    const v1After = await store.getVersion('owner', 'p1', created.id, 1);
    expect(v1After.table.rows).toHaveLength(5);
    expect(v1After.table.rows[2]!.trust).toBe('Maybe');
    expect(v1After.flags.find((f) => f.id === invalidFlag.id)).toMatchObject({
      disposition: 'exclude',
      resolvedVersionNumber: 2,
    });
    expect(v1After.flags.find((f) => f.id === missingFlag.id)?.disposition).toBe('ignore');

    // Re-resolving an exclude/transform flag is refused; ignore can be upgraded.
    await expect(
      store.disposeFlag('owner', 'p1', created.id, 1, invalidFlag.id, 'actor', { action: 'ignore' }),
    ).rejects.toThrow(DatasetError);

    const transformed = await store.disposeFlag('owner', 'p1', created.id, 1, rangeFlag.id, 'actor', {
      action: 'transform',
      value: '4',
      note: 'Likert value supplied by respondent',
    });
    expect(transformed.disposition).toBe('transform');
    expect(transformed.version.versionNumber).toBe(3);
    expect(transformed.version.parentVersionNumber).toBe(1);
    expect(transformed.version.table.rows[1]!.trust).toBe('4');
    expect(transformed.version.transformationLog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'transform-cell',
          rowIndex: 1,
          column: 'trust',
          previousValue: '9',
          value: '4',
        }),
        expect.objectContaining({
          type: 'flag-transformed',
          flagId: rangeFlag.id,
          resolvedVersionNumber: 3,
        }),
      ]),
    );
    expect(transformed.version.flags.some((f) => f.code === 'out-of-range')).toBe(false);

    // Uploaded raw bytes and earlier version blobs are untouched.
    const source = await store.readSource('owner', 'p1', created.id);
    expect(new TextDecoder().decode(source.bytes)).toBe(CSV);
    expect(blobs.keys()).toEqual([
      `projects/p1/datasets/${created.id}/source`,
      `projects/p1/datasets/${created.id}/versions/v1.json`,
      `projects/p1/datasets/${created.id}/versions/v2.json`,
      `projects/p1/datasets/${created.id}/versions/v3.json`,
    ]);
  });

  it('derives explicit working copies and validates operations', async () => {
    const { store } = await setup();
    const created = await upload(store);
    const derived = await store.deriveVersion('owner', 'p1', created.id, 'actor', {
      baseVersion: 1,
      label: 'Cleaned copy',
      operations: [
        { type: 'transform-cell', rowIndex: 1, column: 'trust', value: '4' },
        { type: 'exclude-rows', rowIndexes: [4] },
      ],
    });
    expect(derived.label).toBe('Cleaned copy');
    expect(derived.versionNumber).toBe(2);
    expect(derived.table.rows).toHaveLength(4);
    expect(derived.table.rows[1]!.trust).toBe('4');
    expect(derived.transformationLog.map((e) => e.type)).toEqual(['transform-cell', 'exclude-rows']);

    await expect(
      store.deriveVersion('owner', 'p1', created.id, 'actor', {
        operations: [{ type: 'exclude-rows', rowIndexes: [99] }],
      }),
    ).rejects.toThrow(/Row 100 does not exist/);
    await expect(
      store.deriveVersion('owner', 'p1', created.id, 'actor', {
        operations: [{ type: 'transform-cell', rowIndex: 0, column: 'missing', value: 'x' }],
      }),
    ).rejects.toThrow(/Column "missing"/);
  });

  it('does not expose another user’s dataset and plans project deletion rows', async () => {
    const { store, sql } = await setup();
    const created = await upload(store);
    await expect(store.get('someone-else', 'p1', created.id)).rejects.toThrow(/Dataset not found/);
    await expect(store.getVersion('someone-else', 'p1', created.id, 1)).rejects.toThrow(/Dataset not found/);

    await sql.batch(store.removeProjectStatements('p1'));
    expect(await sql.all('SELECT * FROM data_set')).toEqual([]);
    expect(await sql.all('SELECT * FROM dataset_version')).toEqual([]);
    expect(await sql.all('SELECT * FROM dataset_column')).toEqual([]);
    expect(await sql.all('SELECT * FROM dataset_flag')).toEqual([]);
  });
});
