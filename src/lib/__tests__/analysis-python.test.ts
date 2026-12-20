// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { AnalysisExecutionInput, QuantitativeTechnique } from '../analysis-methods';
import { buildAnalysisScript, executeAnalysisScript } from '../analysis-python';
import { createNodeAnalysisRunner } from '../analysis-runner-node';

const meta = {
  projectId: 'project-1',
  datasetId: 'dataset-1',
  datasetVersionNumber: 2,
  dataSha256: 'a'.repeat(64),
  title: 'Test analysis',
};

const runner = createNodeAnalysisRunner();

function input(
  technique: QuantitativeTechnique,
  columns: AnalysisExecutionInput['columns'],
  rows: AnalysisExecutionInput['rows'],
): AnalysisExecutionInput {
  return { technique, columns, rows, options: { alpha: 0.05 } };
}

async function run(technique: QuantitativeTechnique, execution: AnalysisExecutionInput) {
  const script = buildAnalysisScript(meta, execution);
  expect(script).toContain(meta.dataSha256);
  expect(script).toContain(meta.datasetVersionNumber.toString());
  return executeAnalysisScript(runner, script, technique);
}

function statValue(
  result: Awaited<ReturnType<typeof executeAnalysisScript>>,
  id: string,
): number | string | null {
  return result.result.statistics.find((s) => s.id === id)?.value ?? null;
}

describe('Phase 1 Python analysis scripts', () => {
  it('runs descriptive statistics with frequencies', async () => {
    const out = await run(
      'descriptives',
      input(
        'descriptives',
        [{ name: 'score', role: 'variable', measurementLevel: 'ratio' }],
        [{ score: '1' }, { score: '2' }, { score: '2' }, { score: '' }, { score: '5' }],
      ),
    );
    expect(statValue(out, 'score_mean')).toBeCloseTo(2.5, 5);
    expect(statValue(out, 'score_median')).toBe(2);
    expect(out.result.tables.some((t) => t.id === 'freq_score')).toBe(true);
  });

  it("computes Cronbach's alpha and item-total statistics", async () => {
    const out = await run(
      'cronbach-alpha',
      input(
        'cronbach-alpha',
        [
          { name: 'i1', role: 'item', measurementLevel: 'ordinal' },
          { name: 'i2', role: 'item', measurementLevel: 'ordinal' },
          { name: 'i3', role: 'item', measurementLevel: 'ordinal' },
        ],
        [
          { i1: '1', i2: '1', i3: '2' },
          { i1: '2', i2: '2', i3: '2' },
          { i1: '3', i2: '3', i3: '3' },
          { i1: '4', i2: '4', i3: '4' },
          { i1: '5', i2: '5', i3: '4' },
        ],
      ),
    );
    const alpha = statValue(out, 'cronbach_alpha');
    expect(typeof alpha).toBe('number');
    expect(alpha as number).toBeGreaterThan(0.8);
    expect(out.result.tables[0]?.rows).toHaveLength(3);
  });

  it('computes Pearson and Spearman correlations', async () => {
    const rows = [
      { x: '1', y: '2' },
      { x: '2', y: '4' },
      { x: '3', y: '5' },
      { x: '4', y: '8' },
      { x: '5', y: '11' },
    ];
    const pearson = await run(
      'pearson',
      input(
        'pearson',
        [
          { name: 'x', role: 'variable', measurementLevel: 'interval' },
          { name: 'y', role: 'variable', measurementLevel: 'ratio' },
        ],
        rows,
      ),
    );
    expect(statValue(pearson, 'r') as number).toBeGreaterThan(0.95);
    expect(statValue(pearson, 'n')).toBe(5);
    expect(typeof statValue(pearson, 'ci_low')).toBe('number');

    const spearman = await run(
      'spearman',
      input(
        'spearman',
        [
          { name: 'x', role: 'variable', measurementLevel: 'ordinal' },
          { name: 'y', role: 'variable', measurementLevel: 'ordinal' },
        ],
        rows,
      ),
    );
    expect(statValue(spearman, 'r')).toBe(1);
  });

  const grouped = [
    { group: 'A', score: '1' },
    { group: 'A', score: '2' },
    { group: 'A', score: '2' },
    { group: 'A', score: '3' },
    { group: 'B', score: '5' },
    { group: 'B', score: '6' },
    { group: 'B', score: '6' },
    { group: 'B', score: '7' },
  ];

  it('runs Welch t-test and Mann-Whitney U', async () => {
    const welch = await run(
      'welch-t',
      input(
        'welch-t',
        [
          { name: 'score', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        grouped,
      ),
    );
    expect(statValue(welch, 't') as number).toBeLessThan(0);
    expect(statValue(welch, 'p') as number).toBeLessThan(0.05);
    expect(welch.assumptions.some((a) => a.id === 'homogeneity')).toBe(true);

    const mw = await run(
      'mann-whitney',
      input(
        'mann-whitney',
        [
          { name: 'score', role: 'outcome', measurementLevel: 'ordinal' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        grouped,
      ),
    );
    expect(statValue(mw, 'p') as number).toBeLessThan(0.05);
  });

  it('runs paired t-test and Wilcoxon signed-rank', async () => {
    const rows = [
      { before: '10', after: '8' },
      { before: '12', after: '9' },
      { before: '9', after: '8' },
      { before: '14', after: '11' },
      { before: '11', after: '10' },
      { before: '13', after: '10' },
    ];
    const paired = await run(
      'paired-t',
      input(
        'paired-t',
        [
          { name: 'before', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'after', role: 'group', measurementLevel: 'ratio' },
        ],
        rows,
      ),
    );
    expect(statValue(paired, 'mean_diff') as number).toBeGreaterThan(0);
    expect(statValue(paired, 'p') as number).toBeLessThan(0.05);

    const wilcoxon = await run(
      'wilcoxon',
      input(
        'wilcoxon',
        [
          { name: 'before', role: 'outcome', measurementLevel: 'ordinal' },
          { name: 'after', role: 'group', measurementLevel: 'ordinal' },
        ],
        rows,
      ),
    );
    expect(statValue(wilcoxon, 'w_pos') as number).toBe(21);
  });

  it('runs ANOVA and Kruskal-Wallis for three groups', async () => {
    const rows = [
      ...grouped,
      { group: 'C', score: '9' },
      { group: 'C', score: '10' },
      { group: 'C', score: '10' },
      { group: 'C', score: '11' },
    ];
    const anova = await run(
      'anova',
      input(
        'anova',
        [
          { name: 'score', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        rows,
      ),
    );
    expect(statValue(anova, 'f') as number).toBeGreaterThan(10);
    expect(statValue(anova, 'p') as number).toBeLessThan(0.05);

    const kw = await run(
      'kruskal-wallis',
      input(
        'kruskal-wallis',
        [
          { name: 'score', role: 'outcome', measurementLevel: 'ordinal' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        rows,
      ),
    );
    expect(statValue(kw, 'h') as number).toBeGreaterThan(5);
  });

  it('runs chi-square with contingency counts and assumption warnings', async () => {
    const rows = [
      { a: 'yes', b: 'x' },
      { a: 'yes', b: 'x' },
      { a: 'yes', b: 'y' },
      { a: 'no', b: 'y' },
      { a: 'no', b: 'y' },
      { a: 'no', b: 'y' },
    ];
    const out = await run(
      'chi-square',
      input(
        'chi-square',
        [
          { name: 'a', role: 'variable', measurementLevel: 'nominal' },
          { name: 'b', role: 'variable', measurementLevel: 'nominal' },
        ],
        rows,
      ),
    );
    expect(statValue(out, 'chi2') as number).toBeGreaterThan(0);
    expect(statValue(out, 'n')).toBe(6);
    const assumption = out.assumptions.find((a) => a.id === 'expected_counts');
    expect(assumption?.passed).toBe(false);
  });

  it('runs linear regression with coefficients, VIF and diagnostics', async () => {
    const rows = [
      { y: '10', x1: '1', x2: '2' },
      { y: '14', x1: '2', x2: '1' },
      { y: '19', x1: '3', x2: '4' },
      { y: '22', x1: '4', x2: '3' },
      { y: '27', x1: '5', x2: '6' },
      { y: '31', x1: '6', x2: '5' },
      { y: '36', x1: '7', x2: '8' },
    ];
    const out = await run(
      'linear-regression',
      input(
        'linear-regression',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'x1', role: 'predictor', measurementLevel: 'ratio' },
          { name: 'x2', role: 'predictor', measurementLevel: 'interval' },
        ],
        rows,
      ),
    );
    expect(statValue(out, 'r2') as number).toBeGreaterThan(0.95);
    expect(statValue(out, 'beta_x1') as number).toBeGreaterThan(0);
    expect(out.result.tables.some((t) => t.id === 'coefficients')).toBe(true);
    expect(out.result.tables.some((t) => t.id === 'vif')).toBe(true);
  });

  it('returns a readable error for insufficient data', async () => {
    const script = buildAnalysisScript(
      meta,
      input(
        'welch-t',
        [
          { name: 'score', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        [{ group: 'A', score: '1' }],
      ),
    );
    await expect(executeAnalysisScript(runner, script, 'welch-t')).rejects.toThrow(/at least two groups/);
  });
});
