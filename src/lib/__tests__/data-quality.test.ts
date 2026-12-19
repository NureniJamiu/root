// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { Canvas, Edge, Node } from '../../data/types';
import { computeQualityFlags, flagFingerprint, inferColumnType } from '../data-quality';
import type { DatasetTable } from '../dataset-parse';

function node(id: string, type: Node['type'], fields: Record<string, unknown> = {}): Node {
  return {
    id,
    type,
    title: id,
    body: '',
    position: { x: 0, y: 0 },
    fields,
    images: [],
  } as unknown as Node;
}

function edge(source: string, target: string, relationType: Edge['relationType']): Edge {
  return {
    id: `${source}-${target}-${relationType}`,
    source,
    target,
    relationType,
    sourceSide: 'right',
    targetSide: 'left',
  } as unknown as Edge;
}

function canvas(nodes: Node[], edges: Edge[]): Canvas {
  return {
    id: 'p1',
    schemaVersion: 3,
    title: 'Project',
    nodes,
    edges,
    updatedAt: '2026-12-19T00:00:00.000Z',
  } as unknown as Canvas;
}

const baseCanvas = canvas(
  [
    node('inst', 'instrument', { kind: 'questionnaire' }),
    node('item1', 'instrument-item', {
      responseFormat: 'likert',
      scalePoints: '5',
      options: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'],
      required: true,
      validationMin: 1,
      validationMax: 5,
    }),
    node('item2', 'instrument-item', {
      responseFormat: 'open-ended',
      maxLength: 5,
    }),
    node('v1', 'variable', { measurementLevel: 'ordinal', role: 'dependent' }),
    node('v2', 'variable', { measurementLevel: 'nominal', role: 'independent' }),
    node('obj', 'objective'),
    node('sample', 'sample', { targetSize: '20 participants' }),
    node('analysis', 'analysis-technique', { family: 'parametric-comparison' }),
  ],
  [
    edge('inst', 'item1', 'contains-item'),
    edge('inst', 'item2', 'contains-item'),
    edge('item1', 'v1', 'measures'),
    edge('item2', 'v2', 'measures'),
    edge('item1', 'obj', 'addresses'),
  ],
);

describe('deterministic data-quality checks', () => {
  it('infers column types', () => {
    const table: DatasetTable = {
      columns: ['id', 'score', 'empty'],
      rows: [
        { id: 'a', score: '3', empty: '' },
        { id: 'b', score: '4.5', empty: 'NA' },
      ],
    };
    expect(inferColumnType(table, 'id')).toBe('text');
    expect(inferColumnType(table, 'score')).toBe('numeric');
    expect(inferColumnType(table, 'empty')).toBe('empty');
  });

  it('flags missingness, duplicate rows/IDs, invalid/out-of-range values, zero variance and outliers', () => {
    const table: DatasetTable = {
      columns: ['id', 'trust', 'note', 'group', 'score'],
      rows: [
        { id: 'p1', trust: 'Strongly agree', note: 'ok', group: 'A', score: '2' },
        { id: 'p1', trust: 'Strongly agree', note: 'ok', group: 'A', score: '2' },
        { id: 'p2', trust: '9', note: 'too long', group: 'A', score: '3' },
        { id: 'p3', trust: 'Maybe', note: '', group: 'A', score: '4' },
        { id: 'p4', trust: '', note: 'ok', group: 'A', score: '5' },
        { id: 'p5', trust: '4', note: 'ok', group: 'A', score: '6' },
        { id: 'p6', trust: '1', note: 'ok', group: 'A', score: '7' },
        { id: 'p7', trust: '999', note: 'ok', group: 'A', score: '100' },
      ],
    };
    const flags = computeQualityFlags(table, baseCanvas, {
      instrumentNodeId: 'inst',
      variableByColumn: new Map([
        ['id', null],
        ['trust', 'v1'],
        ['note', 'v2'],
        ['group', null],
        ['score', null],
      ]),
    });
    const codes = new Set(flags.map((f) => f.code));
    expect(codes).toEqual(
      new Set([
        'missing-value',
        'duplicate-row',
        'duplicate-id',
        'invalid-value',
        'out-of-range',
        'zero-variance',
        'outlier',
        'insufficient-sample-size',
      ]),
    );

    // Missing values are reported, never modified.
    expect(table.rows[4]!.trust).toBe('');
    expect(flags.filter((f) => f.code === 'missing-value').map((f) => `${f.columnName}:${f.rowIndex}`)).toEqual([
      'note:3',
      'trust:4',
    ]);
    // Duplicate rows are both flagged and point at the first row.
    expect(flags.filter((f) => f.code === 'duplicate-row')).toHaveLength(2);
    expect(flags.filter((f) => f.code === 'duplicate-id').map((f) => f.rowIndex)).toEqual([0, 1]);
    // "Maybe" is outside the instrument-item's allowed options.
    expect(flags.find((f) => f.code === 'invalid-value' && f.columnName === 'trust')?.message).toContain('Maybe');
    // 9 and 999 are outside the 1–5 Likert range.
    expect(flags.filter((f) => f.code === 'out-of-range' && f.columnName === 'trust').map((f) => f.value)).toEqual([
      '9',
      '999',
    ]);
    // Note exceeds maxLength 5.
    expect(flags.filter((f) => f.code === 'out-of-range' && f.columnName === 'note').map((f) => f.rowIndex)).toEqual([
      2,
    ]);
    // Group is constant across every row.
    expect(flags.filter((f) => f.code === 'zero-variance').map((f) => f.columnName)).toEqual(['group']);
    // Sample target (20) and parametric comparison minimum (30) are both below.
    expect(flags.filter((f) => f.code === 'insufficient-sample-size')).toHaveLength(2);

    // Re-running produces the same fingerprints in the same order.
    const again = computeQualityFlags(table, baseCanvas, {
      instrumentNodeId: 'inst',
      variableByColumn: new Map([
        ['id', null],
        ['trust', 'v1'],
        ['note', 'v2'],
        ['group', null],
        ['score', null],
      ]),
    });
    expect(again).toEqual(flags);
    expect(flagFingerprint({ code: 'outlier', columnName: 'score', rowIndex: 7, value: '100' })).toBe(
      flags.find((f) => f.code === 'outlier')!.fingerprint,
    );
  });

  it('flags stray non-numeric values in mostly-numeric unmapped columns', () => {
    const table: DatasetTable = {
      columns: ['age'],
      rows: [{ age: '21' }, { age: '22' }, { age: '23' }, { age: '24' }, { age: 'abc' }],
    };
    const flags = computeQualityFlags(table, canvas([], []), {
      instrumentNodeId: 'missing-instrument',
      variableByColumn: new Map(),
    });
    expect(flags.filter((f) => f.code === 'invalid-value')).toEqual([
      expect.objectContaining({ columnName: 'age', rowIndex: 4, value: 'abc' }),
    ]);
  });
});
