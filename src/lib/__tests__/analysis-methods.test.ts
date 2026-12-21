// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { Canvas, Node } from '../../data/types';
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

function canvas(nodes: Node[], edges: Canvas['edges'] = []): Canvas {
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

  describe('advanced quantitative modeling', () => {
    const advancedCanvas = () =>
      canvas([
        node('approach', 'approach', { paradigm: 'quantitative' }),
        node('ybin', 'variable', { measurementLevel: 'nominal', role: 'dependent' }),
        node('yord', 'variable', { measurementLevel: 'ordinal', role: 'dependent' }),
        node('x', 'variable', { measurementLevel: 'ratio', role: 'independent' }),
        node('z', 'variable', { measurementLevel: 'interval', role: 'independent' }),
        node('m', 'variable', { measurementLevel: 'ratio', role: 'independent' }),
        node('i1', 'variable', { measurementLevel: 'interval' }),
        node('i2', 'variable', { measurementLevel: 'interval' }),
        node('i3', 'variable', { measurementLevel: 'interval' }),
        node('i4', 'variable', { measurementLevel: 'interval' }),
        node('grp', 'variable', { measurementLevel: 'nominal' }),
      ]);

    const advancedColumns = [
      { name: 'ybin', variableNodeId: 'ybin', inferredType: 'text' as const },
      { name: 'yord', variableNodeId: 'yord', inferredType: 'numeric' as const },
      { name: 'x', variableNodeId: 'x', inferredType: 'numeric' as const },
      { name: 'z', variableNodeId: 'z', inferredType: 'numeric' as const },
      { name: 'm', variableNodeId: 'm', inferredType: 'numeric' as const },
      { name: 'i1', variableNodeId: 'i1', inferredType: 'numeric' as const },
      { name: 'i2', variableNodeId: 'i2', inferredType: 'numeric' as const },
      { name: 'i3', variableNodeId: 'i3', inferredType: 'numeric' as const },
      { name: 'i4', variableNodeId: 'i4', inferredType: 'numeric' as const },
      { name: 'grp', variableNodeId: 'grp', inferredType: 'text' as const },
    ];

    it('requires a binary outcome for logistic regression and ordinal levels for ordinal regression', () => {
      const threeLevels = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'logistic-regression',
        columns: [
          { column: 'ybin', role: 'outcome' },
          { column: 'x', role: 'predictor' },
        ],
        rowCount: 30,
        columnSummary: { ybin: { distinct: 3 } },
      });
      expect(threeLevels.ok).toBe(false);
      if (!threeLevels.ok) expect(threeLevels.reasons.join(' ')).toMatch(/2 distinct non-empty values/);

      const binary = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'logistic-regression',
        columns: [
          { column: 'ybin', role: 'outcome' },
          { column: 'x', role: 'predictor' },
        ],
        rowCount: 30,
        columnSummary: { ybin: { distinct: 2 } },
      });
      expect(binary.ok).toBe(true);

      const ordinalWrongLevel = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'ordinal-regression',
        columns: [
          { column: 'ybin', role: 'outcome' },
          { column: 'x', role: 'predictor' },
        ],
        rowCount: 40,
        columnSummary: { ybin: { distinct: 3 } },
      });
      expect(ordinalWrongLevel.ok).toBe(false);
      if (!ordinalWrongLevel.ok) expect(ordinalWrongLevel.reasons.join(' ')).toMatch(/ordinal/);

      const ordinalOk = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'ordinal-regression',
        columns: [
          { column: 'yord', role: 'outcome' },
          { column: 'x', role: 'predictor' },
        ],
        rowCount: 40,
        columnSummary: { yord: { distinct: 3 } },
      });
      expect(ordinalOk.ok).toBe(true);
    });

    it('validates moderation and mediation roles', () => {
      const missingModerator = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'moderation',
        columns: [
          { column: 'yord', role: 'outcome' },
          { column: 'x', role: 'predictor' },
        ],
        rowCount: 30,
      });
      expect(missingModerator.ok).toBe(false);
      if (!missingModerator.ok) expect(missingModerator.reasons.join(' ')).toMatch(/moderator/);

      const mediation = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'mediation',
        columns: [
          { column: 'yord', role: 'outcome' },
          { column: 'x', role: 'predictor' },
          { column: 'm', role: 'mediator' },
        ],
        rowCount: 30,
      });
      expect(mediation.ok).toBe(true);
    });

    it('requires factor labels for CFA and SEM and at least two items per factor', () => {
      const missingLabels = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'cfa',
        columns: [
          { column: 'i1', role: 'item' },
          { column: 'i2', role: 'item' },
          { column: 'i3', role: 'item' },
          { column: 'i4', role: 'item' },
        ],
        rowCount: 40,
      });
      expect(missingLabels.ok).toBe(false);
      if (!missingLabels.ok) expect(missingLabels.reasons.join(' ')).toMatch(/factor label/);

      const singletonFactor = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'cfa',
        columns: [
          { column: 'i1', role: 'item', factor: 'A' },
          { column: 'i2', role: 'item', factor: 'A' },
          { column: 'i3', role: 'item', factor: 'B' },
          { column: 'i4', role: 'item', factor: 'C' },
        ],
        rowCount: 40,
      });
      expect(singletonFactor.ok).toBe(false);
      if (!singletonFactor.ok) {
        expect(singletonFactor.reasons.join(' ')).toMatch(/Factor "B" needs at least two items/);
        expect(singletonFactor.reasons.join(' ')).toMatch(/Factor "C" needs at least two items/);
      }

      const splitOutcome = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'sem',
        columns: [
          { column: 'i1', role: 'outcome', factor: 'A' },
          { column: 'i2', role: 'outcome', factor: 'B' },
          { column: 'i3', role: 'predictor', factor: 'C' },
          { column: 'i4', role: 'predictor', factor: 'C' },
        ],
        rowCount: 40,
      });
      expect(splitOutcome.ok).toBe(false);
      if (!splitOutcome.ok) expect(splitOutcome.reasons.join(' ')).toMatch(/single outcome factor|one outcome factor/);
    });

    it('requires at least three clusters for mixed-effects models', () => {
      const tooFew = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'mixed-effects',
        columns: [
          { column: 'm', role: 'outcome' },
          { column: 'x', role: 'predictor' },
          { column: 'grp', role: 'group' },
        ],
        rowCount: 20,
        groupCounts: { A: 10, B: 10 },
      });
      expect(tooFew.ok).toBe(false);
      if (!tooFew.ok) expect(tooFew.reasons.join(' ')).toMatch(/at least three clusters/);

      const ok = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'mixed-effects',
        columns: [
          { column: 'm', role: 'outcome' },
          { column: 'x', role: 'predictor' },
          { column: 'grp', role: 'group' },
        ],
        rowCount: 20,
        groupCounts: { A: 6, B: 7, C: 7 },
      });
      expect(ok.ok).toBe(true);
    });

    it('validates EFA factor counts and power planning options', () => {
      const tooManyFactors = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'efa',
        columns: [
          { column: 'i1', role: 'item' },
          { column: 'i2', role: 'item' },
          { column: 'i3', role: 'item' },
          { column: 'i4', role: 'item' },
        ],
        rowCount: 40,
        options: { alpha: 0.05, factors: 5 },
      });
      expect(tooManyFactors.ok).toBe(false);
      if (!tooManyFactors.ok) expect(tooManyFactors.reasons.join(' ')).toMatch(/Cannot extract 5 factors from 4 items/);

      const missingPower = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'power',
        columns: [],
        rowCount: 40,
      });
      expect(missingPower.ok).toBe(false);
      if (!missingPower.ok) expect(missingPower.reasons.join(' ')).toMatch(/power test/i);

      const badEffect = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'power',
        columns: [],
        rowCount: 40,
        options: { powerTest: 'correlation', effectSize: 1.2, targetPower: 0.8 },
      });
      expect(badEffect.ok).toBe(false);
      if (!badEffect.ok) expect(badEffect.reasons.join(' ')).toMatch(/Pearson r/);

      const powerOk = evaluateAnalysisGate({
        canvas: advancedCanvas(),
        datasetKind: 'tabular',
        datasetColumns: advancedColumns,
        technique: 'power',
        columns: [],
        rowCount: 40,
        options: { powerTest: 'two-sample-t', effectSize: 0.5, targetPower: 0.8 },
      });
      expect(powerOk.ok).toBe(true);
    });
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
    expect(availability['logistic-regression'].available).toBe(true);
    expect(availability.mediation.available).toBe(false);
    expect(availability.efa.available).toBe(false);
    expect(availability.power.available).toBe(true);
  });
});
