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
  options: AnalysisExecutionInput['options'] = { alpha: 0.05 },
): AnalysisExecutionInput {
  return { technique, columns, rows, options };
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

  it('runs binary logistic and ordinal regressions', async () => {
    const logisticRows = Array.from({ length: 60 }, (_, i) => {
      const x = (i % 12) + 1;
      const u = ((i * 37 + 11) % 97) / 97;
      const probability = 1 / (1 + Math.exp(-0.9 * (x - 6.5)));
      return { y: u < probability ? '1' : '0', x: String(x) };
    });
    const logistic = await run(
      'logistic-regression',
      input(
        'logistic-regression',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'nominal' },
          { name: 'x', role: 'predictor', measurementLevel: 'ratio' },
        ],
        logisticRows,
      ),
    );
    expect(statValue(logistic, 'n')).toBe(60);
    expect(statValue(logistic, 'events') as number).toBeGreaterThan(5);
    expect(statValue(logistic, 'accuracy') as number).toBeGreaterThan(0.6);
    const logisticTable = logistic.result.tables.find((t) => t.id === 'coefficients');
    expect(logisticTable?.rows).toHaveLength(2);
    expect(logisticTable?.rows[1]?.[1] as number).toBeGreaterThan(0);

    const ordinalRows = Array.from({ length: 48 }, (_, i) => {
      const x = (i % 12) + 1;
      const noise = ((i * 11) % 7) - 3;
      const latent = (x - 6.5) * 0.8 + noise * 0.35;
      const y = latent < -1 ? '1' : latent < 1 ? '2' : '3';
      return { y, x: String(x) };
    });
    const ordinal = await run(
      'ordinal-regression',
      input(
        'ordinal-regression',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'ordinal' },
          { name: 'x', role: 'predictor', measurementLevel: 'ratio' },
        ],
        ordinalRows,
      ),
    );
    expect(statValue(ordinal, 'n')).toBe(48);
    expect(statValue(ordinal, 'levels')).toBe(3);
    expect(ordinal.result.tables.some((t) => t.id === 'thresholds')).toBe(true);
  });

  it('runs moderation with interaction and simple slopes', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => {
      const x = (i % 10) + 1;
      const z = Math.floor(i / 10) + 1;
      const noise = (((i * 13) % 7) - 3) * 0.2;
      const y = 2 * x + 0.5 * z + 0.9 * x * z + noise;
      return { x: String(x), z: String(z), y: y.toFixed(2) };
    });
    const out = await run(
      'moderation',
      input(
        'moderation',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'x', role: 'predictor', measurementLevel: 'ratio' },
          { name: 'z', role: 'moderator', measurementLevel: 'interval' },
        ],
        rows,
      ),
    );
    expect(statValue(out, 'delta_r2') as number).toBeGreaterThan(0.05);
    expect(statValue(out, 'interaction_b') as number).toBeGreaterThan(0);
    expect(out.result.tables.some((t) => t.id === 'simple_slopes')).toBe(true);
  });

  it('runs mediation with indirect effect and bootstrap interval', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => {
      const x = (i % 12) + 1;
      const noise = ((i * 7) % 5) - 2;
      const m = 0.8 * x + noise * 0.3;
      const y = 0.9 * m + 0.15 * x + noise * 0.2;
      return { x: String(x), m: m.toFixed(3), y: y.toFixed(3) };
    });
    const out = await run(
      'mediation',
      input(
        'mediation',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'x', role: 'predictor', measurementLevel: 'ratio' },
          { name: 'm', role: 'mediator', measurementLevel: 'ratio' },
        ],
        rows,
      ),
    );
    expect(statValue(out, 'indirect') as number).toBeGreaterThan(0);
    expect(statValue(out, 'bootstrap_ci_low') as number).toBeGreaterThan(0);
    expect(Number.isFinite(statValue(out, 'proportion_mediated') as number)).toBe(true);
  });

  it('runs EFA with KMO, Bartlett and varimax simple structure', async () => {
    const hash = (i: number, k: number) => {
      const value = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
      return (value - Math.floor(value) - 0.5) * 0.4;
    };
    const rows = Array.from({ length: 80 }, (_, i) => {
      const f1 = Math.sin(i * 1.7) * 1.3;
      const f2 = Math.cos(i * 2.3) * 1.3;
      const item = (base: number, k: number) => (4 + base + hash(i, k)).toFixed(3);
      return {
        a1: item(f1, 1),
        a2: item(f1, 2),
        a3: item(f1, 3),
        b1: item(f2, 4),
        b2: item(f2, 5),
        b3: item(f2, 6),
      };
    });
    const out = await run(
      'efa',
      input(
        'efa',
        ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'].map((name) => ({
          name,
          role: 'item' as const,
          measurementLevel: 'interval' as const,
        })),
        rows,
        { alpha: 0.05, factors: 2 },
      ),
    );
    expect(statValue(out, 'factors')).toBe(2);
    expect(statValue(out, 'kmo') as number).toBeGreaterThan(0.5);
    const loadings = out.result.tables.find((t) => t.id === 'loadings');
    expect(loadings?.rows).toHaveLength(6);
    const dominant = (loadings?.rows ?? []).map((row) =>
      Math.abs(row[1] as number) >= Math.abs(row[2] as number) ? 1 : 2,
    );
    expect(new Set(dominant.slice(0, 3)).size).toBe(1);
    expect(new Set(dominant.slice(3)).size).toBe(1);
    expect(dominant[0]).not.toBe(dominant[3]);
  });

  const latentRows = (() => {
    const rows: Array<Record<string, string>> = [];
    const hash = (i: number, k: number) => {
      const value = Math.sin(i * 17.13 + k * 53.71) * 24634.6345;
      return (value - Math.floor(value) - 0.5) * 0.4;
    };
    for (let i = 0; i < 80; i += 1) {
      const g = Math.sin(i * 1.1) * 1.3;
      const h = Math.cos(i * 0.7) * 1.3;
      const n = (k: number) => hash(i, k);
      rows.push({
        y1: (4 + g + n(0)).toFixed(3),
        y2: (4 + g * 0.95 + n(1)).toFixed(3),
        y3: (4 + g * 1.05 + n(2)).toFixed(3),
        x1: (4 + h + n(3)).toFixed(3),
        x2: (4 + h * 0.95 + n(4)).toFixed(3),
        x3: (4 + h * 1.05 + n(5)).toFixed(3),
      });
    }
    return rows;
  })();

  it('runs CFA with factor labels, loadings and fit indices', async () => {
    const out = await run(
      'cfa',
      input(
        'cfa',
        [
          { name: 'y1', role: 'item', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'y2', role: 'item', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'y3', role: 'item', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'x1', role: 'item', measurementLevel: 'interval', factor: 'Predictor' },
          { name: 'x2', role: 'item', measurementLevel: 'interval', factor: 'Predictor' },
          { name: 'x3', role: 'item', measurementLevel: 'interval', factor: 'Predictor' },
        ],
        latentRows,
      ),
    );
    expect(statValue(out, 'n')).toBe(80);
    expect(statValue(out, 'factors')).toBe(2);
    expect(typeof statValue(out, 'cfi')).toBe('number');
    expect(out.result.tables.some((t) => t.id === 'loadings')).toBe(true);
    expect(out.result.tables.some((t) => t.id === 'reliability')).toBe(true);
  });

  it('runs two-stage SEM from factor labels to structural paths', async () => {
    const out = await run(
      'sem',
      input(
        'sem',
        [
          { name: 'y1', role: 'outcome', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'y2', role: 'outcome', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'y3', role: 'outcome', measurementLevel: 'interval', factor: 'Outcome' },
          { name: 'x1', role: 'predictor', measurementLevel: 'interval', factor: 'Predictor' },
          { name: 'x2', role: 'predictor', measurementLevel: 'interval', factor: 'Predictor' },
          { name: 'x3', role: 'predictor', measurementLevel: 'interval', factor: 'Predictor' },
        ],
        latentRows,
      ),
    );
    expect(statValue(out, 'n')).toBe(80);
    expect(statValue(out, 'outcome_factor')).toBe('Outcome');
    expect(statValue(out, 'r2') as number).toBeGreaterThanOrEqual(0);
    expect(out.result.tables.some((t) => t.id === 'structural_paths')).toBe(true);
  });

  it('runs linear mixed-effects model with random intercept', async () => {
    const rows: Array<Record<string, string>> = [];
    for (let cluster = 1; cluster <= 6; cluster += 1) {
      const offset = ((cluster * 5) % 4) - 1.5;
      for (let trial = 1; trial <= 6; trial += 1) {
        const noise = ((((cluster * 3 + trial * 7) % 5) - 2) * 0.1);
        const y = 1.2 * trial + offset + noise;
        rows.push({ group: `P${cluster}`, x: String(trial), y: y.toFixed(3) });
      }
    }
    const out = await run(
      'mixed-effects',
      input(
        'mixed-effects',
        [
          { name: 'y', role: 'outcome', measurementLevel: 'ratio' },
          { name: 'x', role: 'predictor', measurementLevel: 'interval' },
          { name: 'group', role: 'group', measurementLevel: 'nominal' },
        ],
        rows,
      ),
    );
    expect(statValue(out, 'n')).toBe(36);
    expect(statValue(out, 'clusters')).toBe(6);
    expect(statValue(out, 'tau2') as number).toBeGreaterThan(0);
    expect(statValue(out, 'icc') as number).toBeGreaterThan(0);
    expect(statValue(out, 'icc') as number).toBeLessThan(1);
  });

  it('plans power and sample size without any selected columns', async () => {
    const out = await run(
      'power',
      input('power', [], Array.from({ length: 40 }, () => ({})), {
        alpha: 0.05,
        powerTest: 'two-sample-t',
        effectSize: 0.5,
        targetPower: 0.8,
      }),
    );
    expect(statValue(out, 'test')).toBe('two-sample-t');
    expect(statValue(out, 'required') as number).toBeGreaterThan(60);
    expect(statValue(out, 'required') as number).toBeLessThan(70);
    expect(statValue(out, 'required_total')).toBe((statValue(out, 'required') as number) * 2);
    expect(statValue(out, 'available_n')).toBe(40);
    expect(statValue(out, 'achieved_power') as number).toBeGreaterThan(0.3);
    expect(statValue(out, 'achieved_power') as number).toBeLessThan(0.8);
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
