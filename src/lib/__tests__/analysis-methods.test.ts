// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { Canvas, Edge, Node } from '../../data/types';
import { evaluateAnalysisGate, techniqueAvailability } from '../analysis-methods';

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

function canvas(nodes: Node[], edges: Edge[] = []): Canvas {
  return {
    id: 'p1',
    schemaVersion: 3,
    title: 'Project',
    nodes,
    edges,
    updatedAt: '2026-12-19T00:00:00.000Z',
  } as unknown as Canvas;
}

const quantBase = (): Canvas =>
  canvas([
    node('approach', 'approach', { paradigm: 'quantitative' }),
    node('score', 'variable', { measurementLevel: 'ratio', role: 'dependent' }),
    node('group', 'variable', { measurementLevel: 'nominal', role: 'independent' }),
    node('age', 'variable', { measurementLevel: 'interval', role: 'independent' }),
    node('notes', 'variable', { measurementLevel: 'nominal', role: 'independent' }),
    node('technique', 'analysis-technique', { family: 'parametric-comparison' }),
  ]);

describe('evaluateAnalysisGate', () => {
  it('allows a compatible Welch t-test with mapped variables and approach', () => {
    const result = evaluateAnalysisGate({
      canvas: quantBase(),
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'score', variableNodeId: 'score', inferredType: 'numeric' },
        { name: 'group', variableNodeId: 'group', inferredType: 'text' },
      ],
      technique: 'welch-t',
      columns: [
        { column: 'score', role: 'outcome' },
        { column: 'group', role: 'group' },
      ],
      analysisTechniqueNodeId: 'technique',
      rowCount: 10,
      groupCounts: { A: 5, B: 5 },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.spec.family).toBe('parametric-comparison');
      expect(result.paradigms).toEqual(['quantitative']);
      expect(result.columns.map((c) => c.column)).toEqual(['score', 'group']);
    }
  });

  it('refuses unmapped columns and missing measurement levels', () => {
    const result = evaluateAnalysisGate({
      canvas: canvas([
        node('approach', 'approach', { paradigm: 'quantitative' }),
        node('v1', 'variable', { measurementLevel: 'interval' }),
        node('v2', 'variable', {}),
      ]),
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'a', variableNodeId: 'v1', inferredType: 'numeric' },
        { name: 'b', variableNodeId: 'v2', inferredType: 'numeric' },
        { name: 'c', variableNodeId: null, inferredType: 'numeric' },
      ],
      technique: 'pearson',
      columns: [
        { column: 'a', role: 'variable' },
        { column: 'b', role: 'variable' },
      ],
      rowCount: 10,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.join(' ')).toMatch(/measurement level/);
    }

    const unmapped = evaluateAnalysisGate({
      canvas: quantBase(),
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'score', variableNodeId: 'score', inferredType: 'numeric' },
        { name: 'mystery', variableNodeId: null, inferredType: 'numeric' },
      ],
      technique: 'pearson',
      columns: [
        { column: 'score', role: 'variable' },
        { column: 'mystery', role: 'variable' },
      ],
      rowCount: 10,
    });
    expect(unmapped.ok).toBe(false);
    if (!unmapped.ok) expect(unmapped.reasons.join(' ')).toMatch(/not mapped to a Variable/);
  });

  it('uses declared measurement levels, never variable names', () => {
    // A variable named "notes" can still be used for Pearson when declared interval.
    const numericTitle = canvas([
      node('approach', 'approach', { paradigm: 'quantitative' }),
      node('v1', 'variable', { measurementLevel: 'interval' }),
      node('v2', 'variable', { measurementLevel: 'ratio' }),
    ]);
    const ok = evaluateAnalysisGate({
      canvas: numericTitle,
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'notes', variableNodeId: 'v1', inferredType: 'numeric' },
        { name: 'score', variableNodeId: 'v2', inferredType: 'numeric' },
      ],
      technique: 'pearson',
      columns: [
        { column: 'notes', role: 'variable' },
        { column: 'score', role: 'variable' },
      ],
      rowCount: 10,
    });
    expect(ok.ok).toBe(true);

    // A variable named "age" is refused for Pearson when declared nominal.
    const nominalTitle = canvas([
      node('approach', 'approach', { paradigm: 'quantitative' }),
      node('v1', 'variable', { measurementLevel: 'interval' }),
      node('v2', 'variable', { measurementLevel: 'nominal' }),
    ]);
    const refused = evaluateAnalysisGate({
      canvas: nominalTitle,
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'age', variableNodeId: 'v1', inferredType: 'numeric' },
        { name: 'score', variableNodeId: 'v2', inferredType: 'numeric' },
      ],
      technique: 'pearson',
      columns: [
        { column: 'age', role: 'variable' },
        { column: 'score', role: 'variable' },
      ],
      rowCount: 10,
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reasons.join(' ')).toMatch(/nominal/);
  });

  it('refuses techniques incompatible with the approach paradigm', () => {
    const qual = canvas([
      node('approach', 'approach', { paradigm: 'qualitative' }),
      node('v1', 'variable', { measurementLevel: 'ratio' }),
      node('g', 'variable', { measurementLevel: 'nominal' }),
    ]);
    const result = evaluateAnalysisGate({
      canvas: qual,
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'score', variableNodeId: 'v1', inferredType: 'numeric' },
        { name: 'group', variableNodeId: 'g', inferredType: 'text' },
      ],
      technique: 'welch-t',
      columns: [
        { column: 'score', role: 'outcome' },
        { column: 'group', role: 'group' },
      ],
      rowCount: 10,
      groupCounts: { A: 5, B: 5 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(' ')).toMatch(/not compatible/);
  });

  it('enforces technique card family, row counts and group counts', () => {
    const mismatch = evaluateAnalysisGate({
      canvas: quantBase(),
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'score', variableNodeId: 'score', inferredType: 'numeric' },
        { name: 'group', variableNodeId: 'group', inferredType: 'text' },
      ],
      technique: 'welch-t',
      columns: [
        { column: 'score', role: 'outcome' },
        { column: 'group', role: 'group' },
      ],
      // quantBase's card declares parametric-comparison, which matches welch-t;
      // use chi-square instead to force the mismatch.
      analysisTechniqueNodeId: 'technique',
      rowCount: 3,
      groupCounts: { A: 1, B: 2 },
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      const text = mismatch.reasons.join(' ');
      expect(text).toMatch(/at least 4 rows/);
      expect(text).toMatch(/Each group needs at least 2/);
    }

    const familyMismatch = evaluateAnalysisGate({
      canvas: quantBase(),
      datasetKind: 'tabular',
      datasetColumns: [
        { name: 'score', variableNodeId: 'score', inferredType: 'numeric' },
      ],
      technique: 'descriptives',
      columns: [{ column: 'score', role: 'variable' }],
      analysisTechniqueNodeId: 'technique',
      rowCount: 10,
    });
    expect(familyMismatch.ok).toBe(false);
    if (!familyMismatch.ok) expect(familyMismatch.reasons.join(' ')).toMatch(/declares "parametric-comparison"/);
  });

  it('refuses transcript datasets for quantitative tests', () => {
    const result = evaluateAnalysisGate({
      canvas: quantBase(),
      datasetKind: 'transcript',
      datasetColumns: [{ name: 'text', variableNodeId: 'score', inferredType: 'text' }],
      technique: 'descriptives',
      columns: [{ column: 'text', role: 'variable' }],
      rowCount: 10,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reasons.join(' ')).toMatch(/tabular/);
  });
});

describe('techniqueAvailability', () => {
  it('reports availability from mapping and approach', () => {
    const availability = techniqueAvailability(quantBase(), 'tabular', [
      { name: 'score', variableNodeId: 'score', inferredType: 'numeric' },
      { name: 'group', variableNodeId: 'group', inferredType: 'text' },
    ]);
    expect(availability.descriptives.available).toBe(true);
    expect(availability['welch-t'].available).toBe(true);
    expect(availability.pearson.available).toBe(false);
    expect(availability['chi-square'].available).toBe(false);
  });
});
