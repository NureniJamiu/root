/**
 * Deterministic quantitative analysis catalog and methodology-gating
 * (`data-workspace-decisions.md` §4b, §5a, §0.2).
 *
 * A statistical test is only eligible when:
 *   1. the dataset columns it uses are mapped to Variable cards;
 *   2. every mapped Variable has a declared measurement level;
 *   3. the variable measurement levels satisfy the test's scale requirements;
 *   4. the project's approach paradigm is compatible with the test's family
 *      in the methodology compatibility map (`ANALYSIS_COMPATIBILITY`);
 *   5. when an Analysis technique card is chosen, its declared family matches
 *      the requested test and its linked approach is compatible.
 *
 * No variable names are inspected here. The browser uses this module to show
 * which tests fit and why; the server runs the exact same checks before a
 * Python calculation is allowed to start.
 */

import {
  ANALYSIS_COMPATIBILITY,
  checkAnalysisVariablesCompatibility,
  isAnalysisParadigmCompatible,
} from '../data/model/compatibility';
import type {
  AnalysisFamily,
  ApproachParadigm,
  LinkedVariableSpec,
  MeasurementLevel,
  VariableRole,
} from '../data/model/compatibility';
import type { Canvas, Node } from '../data/types';

export type QuantitativeTechnique =
  | 'descriptives'
  | 'cronbach-alpha'
  | 'pearson'
  | 'spearman'
  | 'welch-t'
  | 'paired-t'
  | 'mann-whitney'
  | 'wilcoxon'
  | 'anova'
  | 'kruskal-wallis'
  | 'chi-square'
  | 'linear-regression'
  | 'logistic-regression'
  | 'ordinal-regression'
  | 'moderation'
  | 'mediation'
  | 'efa'
  | 'cfa'
  | 'sem'
  | 'mixed-effects'
  | 'power';

export const ANALYSIS_COLUMN_ROLES = [
  'variable',
  'outcome',
  'predictor',
  'group',
  'item',
  'mediator',
  'moderator',
] as const;
export type AnalysisColumnRole = (typeof ANALYSIS_COLUMN_ROLES)[number];

export const POWER_TEST_IDS = ['two-sample-t', 'paired-t', 'correlation'] as const;
export type PowerTest = (typeof POWER_TEST_IDS)[number];

export const POWER_TESTS: Readonly<Record<PowerTest, string>> = {
  'two-sample-t': 'Two independent group means (Cohen’s d)',
  'paired-t': 'Paired / repeated measures (Cohen’s d)',
  correlation: 'Correlation (Pearson r)',
};

export interface AnalysisRunOptions {
  readonly alpha?: number;
  readonly factors?: number;
  readonly powerTest?: PowerTest;
  readonly effectSize?: number;
  readonly targetPower?: number;
}

export interface AnalysisColumnRoleCount {
  readonly role: AnalysisColumnRole;
  readonly min: number;
  readonly max: number;
}

export interface AnalysisTechniqueSpec {
  readonly id: QuantitativeTechnique;
  readonly label: string;
  readonly family: AnalysisFamily;
  /** Families an Analysis technique card may declare for this test. */
  readonly allowedCardFamilies: readonly AnalysisFamily[];
  readonly roles: readonly AnalysisColumnRoleCount[];
  /** Allowed levels for each role. */
  readonly levels: Partial<Record<AnalysisColumnRole, readonly MeasurementLevel[]>>;
  readonly minN: number;
  readonly description: string;
  /** Minimum rows per group for grouped tests (outcome + group). */
  readonly minPerGroup?: number;
  /** Whether the outcome must be numeric. */
  readonly numericRoles: readonly AnalysisColumnRole[];
  /** Required distinct non-empty outcome levels (e.g. binary logistic outcomes). */
  readonly outcomeValueCount?: { readonly min: number; readonly max: number };
  /** CFA / SEM items must declare a factor label in their column input. */
  readonly requiresFactors?: boolean;
  /** SEM outcome items must all load on a single outcome factor. */
  readonly singleOutcomeFactor?: boolean;
  /** Extra option controls the UI shows for this technique. */
  readonly optionFields?: readonly ('factors' | 'power')[];
}

const INTERVAL: readonly MeasurementLevel[] = ['interval', 'ratio'];
const ORDINAL_PLUS: readonly MeasurementLevel[] = ['ordinal', 'interval', 'ratio'];
const CATEGORICAL: readonly MeasurementLevel[] = ['nominal', 'ordinal'];
const ALL_LEVELS: readonly MeasurementLevel[] = ['nominal', 'ordinal', 'interval', 'ratio'];

export const ANALYSIS_TECHNIQUES: Readonly<Record<QuantitativeTechnique, AnalysisTechniqueSpec>> = {
  descriptives: {
    id: 'descriptives',
    label: 'Descriptive statistics & EDA',
    family: 'descriptive',
    allowedCardFamilies: ['descriptive'],
    roles: [{ role: 'variable', min: 1, max: 50 }],
    levels: { variable: ALL_LEVELS },
    minN: 1,
    description: 'Mean, SD, median, IQR, range and frequencies per selected variable.',
    numericRoles: ['variable'],
  },
  'cronbach-alpha': {
    id: 'cronbach-alpha',
    label: "Cronbach's alpha & item-total statistics",
    family: 'descriptive',
    allowedCardFamilies: ['descriptive'],
    roles: [{ role: 'item', min: 2, max: 30 }],
    levels: { item: ORDINAL_PLUS },
    minN: 2,
    description: 'Internal consistency for a multi-item scale, with item-total correlations.',
    numericRoles: ['item'],
  },
  pearson: {
    id: 'pearson',
    label: 'Pearson correlation',
    family: 'correlation-pearson',
    allowedCardFamilies: ['correlation-pearson'],
    roles: [{ role: 'variable', min: 2, max: 2 }],
    levels: { variable: INTERVAL },
    minN: 3,
    description: 'Linear association between two interval/ratio variables.',
    numericRoles: ['variable'],
  },
  spearman: {
    id: 'spearman',
    label: 'Spearman rank correlation',
    family: 'correlation-spearman',
    allowedCardFamilies: ['correlation-spearman'],
    roles: [{ role: 'variable', min: 2, max: 2 }],
    levels: { variable: ORDINAL_PLUS },
    minN: 3,
    description: 'Monotonic association between two ordinal, interval or ratio variables.',
    numericRoles: ['variable'],
  },
  'welch-t': {
    id: 'welch-t',
    label: 'Independent samples t-test (Welch)',
    family: 'parametric-comparison',
    allowedCardFamilies: ['parametric-comparison'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: INTERVAL, group: CATEGORICAL },
    minN: 4,
    minPerGroup: 2,
    description: 'Compare the mean of an interval/ratio outcome across two independent groups without assuming equal variance.',
    numericRoles: ['outcome'],
  },
  'paired-t': {
    id: 'paired-t',
    label: 'Paired samples t-test',
    family: 'parametric-comparison',
    allowedCardFamilies: ['parametric-comparison'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: INTERVAL, group: INTERVAL },
    minN: 3,
    description: 'Compare two paired interval/ratio measurements (for example before and after) row by row.',
    numericRoles: ['outcome', 'group'],
  },
  'mann-whitney': {
    id: 'mann-whitney',
    label: 'Mann-Whitney U test',
    family: 'non-parametric-comparison',
    allowedCardFamilies: ['non-parametric-comparison'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: ORDINAL_PLUS, group: CATEGORICAL },
    minN: 4,
    minPerGroup: 2,
    description: 'Non-parametric comparison of an ordinal or continuous outcome across two independent groups.',
    numericRoles: ['outcome'],
  },
  wilcoxon: {
    id: 'wilcoxon',
    label: 'Wilcoxon signed-rank test',
    family: 'non-parametric-comparison',
    allowedCardFamilies: ['non-parametric-comparison'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: ORDINAL_PLUS, group: ORDINAL_PLUS },
    minN: 3,
    description: 'Non-parametric comparison of two paired ordinal or continuous measurements row by row.',
    numericRoles: ['outcome', 'group'],
  },
  anova: {
    id: 'anova',
    label: 'One-way ANOVA',
    family: 'anova',
    allowedCardFamilies: ['anova'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: INTERVAL, group: CATEGORICAL },
    minN: 6,
    minPerGroup: 2,
    description: 'Compare the mean of an interval/ratio outcome across independent groups.',
    numericRoles: ['outcome'],
  },
  'kruskal-wallis': {
    id: 'kruskal-wallis',
    label: 'Kruskal-Wallis H test',
    family: 'non-parametric-comparison',
    allowedCardFamilies: ['non-parametric-comparison'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: ORDINAL_PLUS, group: CATEGORICAL },
    minN: 6,
    minPerGroup: 2,
    description: 'Non-parametric comparison of an ordinal or continuous outcome across independent groups.',
    numericRoles: ['outcome'],
  },
  'chi-square': {
    id: 'chi-square',
    label: 'Chi-square test of independence',
    family: 'chi-square',
    allowedCardFamilies: ['chi-square'],
    roles: [{ role: 'variable', min: 2, max: 2 }],
    levels: { variable: CATEGORICAL },
    minN: 4,
    description: 'Association between two categorical variables.',
    numericRoles: [],
  },
  'linear-regression': {
    id: 'linear-regression',
    label: 'Linear regression (OLS)',
    family: 'regression',
    allowedCardFamilies: ['regression'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 12 },
    ],
    levels: { outcome: INTERVAL, predictor: ORDINAL_PLUS },
    minN: 4,
    description: 'Ordinary least squares regression with coefficients, R², VIF and residual diagnostics.',
    numericRoles: ['outcome', 'predictor'],
  },
  'logistic-regression': {
    id: 'logistic-regression',
    label: 'Binary logistic regression',
    family: 'advanced-modeling',
    allowedCardFamilies: ['regression', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 12 },
    ],
    levels: { outcome: ALL_LEVELS, predictor: ORDINAL_PLUS },
    minN: 20,
    description:
      'Maximum-likelihood binary logistic regression with odds ratios, Wald tests, pseudo-R² and classification accuracy.',
    numericRoles: ['predictor'],
    outcomeValueCount: { min: 2, max: 2 },
  },
  'ordinal-regression': {
    id: 'ordinal-regression',
    label: 'Ordinal logistic regression (proportional odds)',
    family: 'advanced-modeling',
    allowedCardFamilies: ['regression', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 12 },
    ],
    levels: { outcome: ['ordinal'], predictor: ORDINAL_PLUS },
    minN: 30,
    description:
      'Cumulative-logit proportional odds model for ordinal outcomes with thresholds, odds ratios and model fit.',
    numericRoles: ['predictor'],
    outcomeValueCount: { min: 3, max: 10 },
  },
  moderation: {
    id: 'moderation',
    label: 'Moderation (interaction) analysis',
    family: 'advanced-modeling',
    allowedCardFamilies: ['regression', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 1 },
      { role: 'moderator', min: 1, max: 1 },
    ],
    levels: { outcome: INTERVAL, predictor: ORDINAL_PLUS, moderator: ORDINAL_PLUS },
    minN: 20,
    description:
      'OLS with a mean-centred interaction term, ΔR², and simple slopes at low, mean and high moderator values.',
    numericRoles: ['outcome', 'predictor', 'moderator'],
  },
  mediation: {
    id: 'mediation',
    label: 'Simple mediation analysis',
    family: 'advanced-modeling',
    allowedCardFamilies: ['regression', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 1 },
      { role: 'mediator', min: 1, max: 1 },
    ],
    levels: { outcome: ORDINAL_PLUS, predictor: ORDINAL_PLUS, mediator: ORDINAL_PLUS },
    minN: 20,
    description:
      'OLS path model (a, b, c′) with the indirect effect, Sobel test, seeded bootstrap CI and proportion mediated.',
    numericRoles: ['outcome', 'predictor', 'mediator'],
  },
  efa: {
    id: 'efa',
    label: 'Exploratory factor analysis (EFA)',
    family: 'factor-analysis',
    allowedCardFamilies: ['factor-analysis', 'advanced-modeling'],
    roles: [{ role: 'item', min: 3, max: 20 }],
    levels: { item: ORDINAL_PLUS },
    minN: 20,
    description:
      'Principal component extraction with varimax rotation, scree eigenvalues, KMO and Bartlett’s test of sphericity.',
    numericRoles: ['item'],
    optionFields: ['factors'],
  },
  cfa: {
    id: 'cfa',
    label: 'Confirmatory factor analysis (CFA)',
    family: 'factor-analysis',
    allowedCardFamilies: ['factor-analysis', 'advanced-modeling'],
    roles: [{ role: 'item', min: 4, max: 24 }],
    levels: { item: ORDINAL_PLUS },
    minN: 30,
    description:
      'Confirmatory measurement model from item factor labels with standardized loadings, AVE, omega and ML fit indices.',
    numericRoles: ['item'],
    requiresFactors: true,
  },
  sem: {
    id: 'sem',
    label: 'Structural equation modeling (two-stage latent factors)',
    family: 'factor-analysis',
    allowedCardFamilies: ['factor-analysis', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 2, max: 12 },
      { role: 'predictor', min: 2, max: 16 },
    ],
    levels: { outcome: ORDINAL_PLUS, predictor: ORDINAL_PLUS },
    minN: 30,
    description:
      'Two-stage latent-variable SEM: a measurement model from factor labels, then structural OLS paths onto the outcome factor with fit indices.',
    numericRoles: ['outcome', 'predictor'],
    requiresFactors: true,
    singleOutcomeFactor: true,
  },
  'mixed-effects': {
    id: 'mixed-effects',
    label: 'Linear mixed-effects model (random intercept)',
    family: 'advanced-modeling',
    allowedCardFamilies: ['regression', 'advanced-modeling'],
    roles: [
      { role: 'outcome', min: 1, max: 1 },
      { role: 'predictor', min: 1, max: 6 },
      { role: 'group', min: 1, max: 1 },
    ],
    levels: { outcome: INTERVAL, predictor: ORDINAL_PLUS, group: ALL_LEVELS },
    minN: 12,
    minPerGroup: 2,
    description:
      'Maximum-likelihood random-intercept model for repeated or clustered outcomes with fixed effects, ICC, logLik, AIC and BIC.',
    numericRoles: ['outcome', 'predictor'],
  },
  power: {
    id: 'power',
    label: 'Experimental power & sample-size planning',
    family: 'advanced-modeling',
    allowedCardFamilies: ['advanced-modeling', 'descriptive'],
    roles: [],
    levels: {},
    minN: 1,
    description:
      'A priori power calculation for t-tests or correlations: required sample size and achieved power at the current dataset size.',
    numericRoles: [],
    optionFields: ['power'],
  },
};

export const QUANTITATIVE_TECHNIQUES = Object.keys(ANALYSIS_TECHNIQUES) as QuantitativeTechnique[];

export function isQuantitativeTechnique(value: unknown): value is QuantitativeTechnique {
  return typeof value === 'string' && value in ANALYSIS_TECHNIQUES;
}

export interface DatasetColumnBinding {
  readonly name: string;
  readonly variableNodeId: string | null;
  readonly ordinal?: number;
  readonly inferredType?: 'numeric' | 'text' | 'empty';
}

export interface AnalysisColumnInput {
  readonly column: string;
  readonly role: AnalysisColumnRole;
  /** CFA / SEM latent factor label this item loads on. */
  readonly factor?: string | undefined;
}

export interface ResolvedAnalysisColumn {
  readonly column: string;
  readonly role: AnalysisColumnRole;
  readonly variableNodeId: string;
  readonly variableTitle: string;
  readonly measurementLevel: MeasurementLevel;
  readonly roleOnVariable?: VariableRole | undefined;
  readonly factor?: string | undefined;
}

export interface ColumnValueSummary {
  readonly distinct: number;
}

export const FACTOR_LABEL_MAX = 40;
export const FACTORS_MAX = 8;

/**
 * Validate the extra technique options deterministically. Returns every reason
 * the options are unusable, so the UI and server agree before any script runs.
 */
export function validateAnalysisOptions(
  technique: QuantitativeTechnique,
  options: AnalysisRunOptions | undefined,
  itemCount = 0,
): string[] {
  const reasons: string[] = [];
  const spec = ANALYSIS_TECHNIQUES[technique];
  if (!spec.optionFields) {
    if (technique === 'power' && !options) return ['Power planning needs a test, effect size and target power.'];
    return reasons;
  }
  if (spec.optionFields.includes('factors')) {
    if (options?.factors !== undefined) {
      if (!Number.isInteger(options.factors) || options.factors < 1 || options.factors > 10) {
        reasons.push('The number of factors must be a whole number from 1 to 10.');
      } else if (itemCount > 0 && options.factors > itemCount) {
        reasons.push(`Cannot extract ${options.factors} factors from ${itemCount} items.`);
      }
    }
  }
  if (spec.optionFields.includes('power')) {
    const test = options?.powerTest;
    if (!test || !(test in POWER_TESTS)) {
      reasons.push('Choose the power test to plan for (two-sample t, paired t or correlation).');
    }
    const effect = options?.effectSize;
    if (typeof effect !== 'number' || !Number.isFinite(effect)) {
      reasons.push('Provide a planned effect size (Cohen’s d or Pearson r).');
    } else if (effect <= 0) {
      reasons.push('The planned effect size must be greater than zero.');
    } else if (effect > 0.99 && test !== 'paired-t' && test !== 'two-sample-t') {
      reasons.push('For a correlation, Pearson r must be between 0.01 and 0.99.');
    } else if (effect > 5) {
      reasons.push('Cohen’s d must be a realistic value between 0.01 and 5.');
    } else if (test === 'correlation' && effect >= 1) {
      reasons.push('For a correlation, Pearson r must be between 0.01 and 0.99.');
    }
    const power = options?.targetPower;
    if (typeof power !== 'number' || !Number.isFinite(power)) {
      reasons.push('Provide a target statistical power (for example 0.80).');
    } else if (power < 0.5 || power > 0.999) {
      reasons.push('Target power must be between 0.5 and 0.999.');
    }
  }
  return reasons;
}

export type AnalysisGateResult =
  | {
      readonly ok: true;
      readonly spec: AnalysisTechniqueSpec;
      readonly columns: readonly ResolvedAnalysisColumn[];
      readonly approachNodeIds: readonly string[];
      readonly paradigms: readonly ApproachParadigm[];
    }
  | { readonly ok: false; readonly spec: AnalysisTechniqueSpec; readonly reasons: readonly string[] };

const LEVELS: readonly MeasurementLevel[] = ['nominal', 'ordinal', 'interval', 'ratio'];

function levelOf(node: Node | undefined): MeasurementLevel | undefined {
  const value = node?.fields?.measurementLevel;
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value)
    ? (value as MeasurementLevel)
    : undefined;
}

function roleOf(node: Node | undefined): VariableRole | undefined {
  const value = node?.fields?.role;
  return typeof value === 'string' ? (value as VariableRole) : undefined;
}

function familyOf(node: Node | undefined): AnalysisFamily | undefined {
  const value = node?.fields?.family;
  return typeof value === 'string' && value in ANALYSIS_COMPATIBILITY ? (value as AnalysisFamily) : undefined;
}

function paradigmOf(node: Node | undefined): ApproachParadigm | undefined {
  const value = node?.fields?.paradigm;
  return value === 'quantitative' || value === 'qualitative' || value === 'mixed' ? value : undefined;
}

/** Approach cards relevant to a requested Analysis technique card (or the sole approach). */
export function approachesFor(
  canvas: Canvas,
  analysisTechniqueNodeId?: string | null,
): Node[] {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const approaches = canvas.nodes.filter((n) => n.type === 'approach');
  if (approaches.length === 0) return [];
  if (!analysisTechniqueNodeId) {
    return approaches.length === 1 ? approaches : [];
  }
  const technique = byId.get(analysisTechniqueNodeId);
  if (!technique || technique.type !== 'analysis-technique') return [];
  const directIds = new Set<string>();
  const designIds = new Set<string>();
  for (const edge of canvas.edges) {
    const other = edge.source === technique.id ? edge.target : edge.target === technique.id ? edge.source : null;
    if (!other) continue;
    const type = byId.get(other)?.type;
    if (type === 'approach') directIds.add(other);
    if (type === 'design') designIds.add(other);
  }
  if (directIds.size > 0) {
    return [...directIds].map((id) => byId.get(id)).filter((n): n is Node => n !== undefined);
  }
  const viaDesign = new Set<string>();
  for (const designId of designIds) {
    for (const edge of canvas.edges) {
      const other = edge.source === designId ? edge.target : edge.target === designId ? edge.source : null;
      if (other && byId.get(other)?.type === 'approach') viaDesign.add(other);
    }
  }
  if (viaDesign.size > 0) {
    return [...viaDesign].map((id) => byId.get(id)).filter((n): n is Node => n !== undefined);
  }
  return approaches.length === 1 ? approaches : [];
}

/**
 * Deterministic gate for one requested quantitative analysis. Returns every
 * reason the request is refused so the UI can explain all fixes at once.
 */
export function evaluateAnalysisGate(input: {
  readonly canvas: Canvas;
  readonly datasetKind: 'tabular' | 'transcript' | 'media';
  readonly datasetColumns: readonly DatasetColumnBinding[];
  readonly technique: QuantitativeTechnique;
  readonly columns: readonly AnalysisColumnInput[];
  readonly analysisTechniqueNodeId?: string | null;
  readonly rowCount: number;
  /** Group count per grouped test, when the caller already inspected the table. */
  readonly groupCounts?: Readonly<Record<string, number>> | undefined;
  /** Distinct non-empty value counts per column, when the caller inspected the table. */
  readonly columnSummary?: Readonly<Record<string, ColumnValueSummary>> | undefined;
  /** Technique-specific options (alpha, factor count, power inputs). */
  readonly options?: AnalysisRunOptions | undefined;
}): AnalysisGateResult {
  const spec = ANALYSIS_TECHNIQUES[input.technique];
  const reasons: string[] = [];

  if (input.datasetKind !== 'tabular') {
    reasons.push('Quantitative tests require a tabular dataset (CSV or Excel). Use qualitative coding for transcripts.');
  }

  const datasetColumns = new Map(input.datasetColumns.map((c) => [c.name, c]));
  const byId = new Map(input.canvas.nodes.map((n) => [n.id, n]));

  // Role counts.
  for (const need of spec.roles) {
    const count = input.columns.filter((c) => c.role === need.role).length;
    if (count < need.min || count > need.max) {
      const range = need.min === need.max ? `${need.min}` : `${need.min}–${need.max}`;
      reasons.push(
        `${spec.label} needs ${range} column${need.max === 1 ? '' : 's'} with role "${need.role}" (received ${count}).`,
      );
    }
  }
  const knownRoles = new Set(spec.roles.map((r) => r.role));
  for (const col of input.columns) {
    if (!knownRoles.has(col.role)) {
      reasons.push(`Role "${col.role}" does not apply to ${spec.label}.`);
    }
  }

  const seenColumns = new Set<string>();
  const resolved: ResolvedAnalysisColumn[] = [];
  for (const selected of input.columns) {
    if (seenColumns.has(selected.column)) {
      reasons.push(`Column "${selected.column}" was selected more than once.`);
      continue;
    }
    seenColumns.add(selected.column);
    const binding = datasetColumns.get(selected.column);
    if (!binding) {
      reasons.push(`Column "${selected.column}" is not in this dataset version.`);
      continue;
    }
    if (!binding.variableNodeId) {
      reasons.push(`Column "${selected.column}" is not mapped to a Variable card. Map it before running a test.`);
      continue;
    }
    const variable = byId.get(binding.variableNodeId);
    if (!variable || variable.type !== 'variable') {
      reasons.push(`Column "${selected.column}" is mapped to a missing Variable card.`);
      continue;
    }
    const level = levelOf(variable);
    if (!level) {
      reasons.push(`Variable "${variable.title.trim() || 'Untitled'}" needs a measurement level before a test can be chosen.`);
      continue;
    }
    const allowed = spec.levels[selected.role];
    if (allowed && !allowed.includes(level)) {
      reasons.push(
        `Column "${selected.column}" (${level}) cannot be the "${selected.role}" for ${spec.label}; it requires ${allowed.join(', ')}.`,
      );
    }
    if (spec.numericRoles.includes(selected.role) && binding.inferredType && binding.inferredType !== 'numeric') {
      reasons.push(`Column "${selected.column}" must contain numeric values for ${spec.label}.`);
    }
    const factor = selected.factor?.trim();
    if (spec.requiresFactors) {
      if (!factor) {
        reasons.push(`Column "${selected.column}" needs a factor label for ${spec.label}.`);
      } else if (factor.length > FACTOR_LABEL_MAX) {
        reasons.push(`Factor labels can be at most ${FACTOR_LABEL_MAX} characters.`);
      }
    }
    resolved.push({
      column: selected.column,
      role: selected.role,
      variableNodeId: variable.id,
      variableTitle: variable.title.trim() || 'Untitled variable',
      measurementLevel: level,
      ...(roleOf(variable) ? { roleOnVariable: roleOf(variable) } : {}),
      ...(factor ? { factor } : {}),
    });
  }

  // Binary / ordinal outcome cardinality, inspected from the actual table.
  if (spec.outcomeValueCount) {
    const outcome = input.columns.find((c) => c.role === 'outcome');
    if (outcome) {
      const summary = input.columnSummary?.[outcome.column];
      if (summary) {
        const { min, max } = spec.outcomeValueCount;
        if (summary.distinct < min || summary.distinct > max) {
          const range = min === max ? `${min}` : `${min}–${max}`;
          reasons.push(
            `${spec.label} needs an outcome column with ${range} distinct non-empty values; "${outcome.column}" has ${summary.distinct}.`,
          );
        }
      }
    }
  }

  if (spec.requiresFactors) {
    const factorCounts = new Map<string, number>();
    for (const col of resolved) {
      if (!col.factor) continue;
      factorCounts.set(col.factor, (factorCounts.get(col.factor) ?? 0) + 1);
    }
    if (factorCounts.size > FACTORS_MAX) {
      reasons.push(`${spec.label} supports at most ${FACTORS_MAX} factors in one model.`);
    }
    for (const [factor, count] of factorCounts) {
      if (count < 2) {
        reasons.push(`Factor "${factor}" needs at least two items; it has ${count}.`);
      }
    }
    if (spec.singleOutcomeFactor) {
      const outcomeFactors = new Set(
        resolved.filter((c) => c.role === 'outcome' && c.factor).map((c) => c.factor as string),
      );
      if (outcomeFactors.size > 1) {
        reasons.push(`${spec.label} needs all outcome items to load on one outcome factor.`);
      }
    }
  }

  for (const reason of validateAnalysisOptions(input.technique, input.options, resolved.filter((c) => c.role === 'item').length)) {
    reasons.push(reason);
  }

  // Optional Analysis technique card family check.
  let explicitTechnique: Node | undefined;
  if (input.analysisTechniqueNodeId) {
    explicitTechnique = byId.get(input.analysisTechniqueNodeId);
    if (!explicitTechnique || explicitTechnique.type !== 'analysis-technique') {
      reasons.push('The selected Analysis technique card is not on this canvas.');
    } else {
      const cardFamily = familyOf(explicitTechnique);
      if (cardFamily && !spec.allowedCardFamilies.includes(cardFamily)) {
        reasons.push(
          `The Analysis technique card "${explicitTechnique.title.trim() || 'Untitled'}" declares "${cardFamily}", which does not match ${spec.label}.`,
        );
      }
    }
  }

  // Methodology compatibility map: paradigm + measurement scales.
  const approachNodes = approachesFor(input.canvas, explicitTechnique?.id);
  const paradigms = approachNodes
    .map((n) => paradigmOf(n))
    .filter((p): p is ApproachParadigm => p !== undefined);
  const linkedVars: LinkedVariableSpec[] = resolved.map((c) => ({
    ...(c.roleOnVariable ? { role: c.roleOnVariable } : {}),
    measurementLevel: c.measurementLevel,
  }));
  const compatibility = ANALYSIS_COMPATIBILITY[spec.family];
  for (const paradigm of paradigms) {
    if (!isAnalysisParadigmCompatible(spec.family, paradigm)) {
      reasons.push(
        `${spec.label} belongs to the "${spec.family}" family, which is not compatible with the project's "${paradigm}" approach.`,
      );
      break;
    }
  }
  // Also verify via the shared scale helper so the rule engine and the worker
  // use exactly the same measurement-level compatibility contract.
  if (resolved.length > 0) {
    const scale = checkAnalysisVariablesCompatibility(spec.family, linkedVars);
    if (!scale.ok) reasons.push(scale.reason);
  }
  if (compatibility.scaleCheck === 'none' || !compatibility.allowedLevels) {
    // no extra scale rule beyond the per-role table above
  }

  // Sample size checks.
  if (input.rowCount < spec.minN) {
    reasons.push(`${spec.label} needs at least ${spec.minN} rows; this version has ${input.rowCount}.`);
  }
  if (input.groupCounts) {
    for (const count of Object.values(input.groupCounts)) {
      if (spec.minPerGroup && count < spec.minPerGroup) {
        reasons.push(`Each group needs at least ${spec.minPerGroup} rows for ${spec.label}.`);
        break;
      }
    }
    if (input.technique === 'welch-t' || input.technique === 'mann-whitney') {
      const groups = Object.keys(input.groupCounts).length;
      if (groups !== 2) {
        reasons.push(`${spec.label} compares exactly two groups; this column has ${groups}. Use ANOVA or Kruskal-Wallis for more groups.`);
      }
    }
    if ((input.technique === 'anova' || input.technique === 'kruskal-wallis') && Object.keys(input.groupCounts).length < 2) {
      reasons.push(`${spec.label} needs at least two groups in the grouping column.`);
    }
    if (input.technique === 'mixed-effects' && Object.keys(input.groupCounts).length < 3) {
      reasons.push(`${spec.label} needs at least three clusters (for example participants or sites) in the grouping column.`);
    }
  }

  if (reasons.length > 0) return { ok: false, spec, reasons };
  return {
    ok: true,
    spec,
    columns: resolved,
    approachNodeIds: approachNodes.map((n) => n.id),
    paradigms,
  };
}

/** Basic availability of a technique for a dataset mapping (no column selection yet). */
export function techniqueAvailability(
  canvas: Canvas,
  datasetKind: 'tabular' | 'transcript' | 'media',
  datasetColumns: readonly DatasetColumnBinding[],
): Record<QuantitativeTechnique, { readonly available: boolean; readonly reason?: string }> {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const mapped = datasetColumns
    .map((c) => (c.variableNodeId ? byId.get(c.variableNodeId) : undefined))
    .filter((n): n is Node => n !== undefined && n.type === 'variable')
    .map((n) => ({ level: levelOf(n), role: roleOf(n) }))
    .filter((v): v is { level: MeasurementLevel; role: VariableRole | undefined } => v.level !== undefined);
  const approaches = approachesFor(canvas);
  const paradigms = approaches.map((n) => paradigmOf(n)).filter((p): p is ApproachParadigm => p !== undefined);

  const out = {} as Record<QuantitativeTechnique, { available: boolean; reason?: string }>;
  for (const id of QUANTITATIVE_TECHNIQUES) {
    const spec = ANALYSIS_TECHNIQUES[id];
    let reason: string | undefined;
    if (datasetKind !== 'tabular') reason = 'Needs a tabular dataset.';
    else if (paradigms.some((p) => !isAnalysisParadigmCompatible(spec.family, p))) {
      reason = `Not compatible with the project's approach.`;
    } else if (id === 'power') {
      // Power planning needs no column mapping; it runs against the selected dataset version.
      reason = undefined;
    } else if (mapped.length === 0) {
      reason = 'Map at least one column to a Variable with a measurement level.';
    } else {
      const levels = mapped.map((m) => m.level);
      const hasNumeric = (allowed: readonly MeasurementLevel[]) => levels.some((l) => allowed.includes(l));
      const countNumeric = (allowed: readonly MeasurementLevel[]) =>
        levels.filter((l) => allowed.includes(l)).length;
      if (id === 'descriptives' && mapped.length < 1) reason = 'Needs a mapped Variable.';
      if (id === 'cronbach-alpha' && countNumeric(ORDINAL_PLUS) < 2) reason = 'Needs at least two ordinal/interval/ratio variables.';
      if ((id === 'pearson' || id === 'spearman') && countNumeric(spec.levels.variable ?? []) < 2) {
        reason = id === 'pearson' ? 'Needs two interval/ratio variables.' : 'Needs two ordinal, interval or ratio variables.';
      }
      if (
        ['welch-t', 'paired-t', 'mann-whitney', 'wilcoxon', 'anova', 'kruskal-wallis', 'linear-regression', 'mixed-effects'].includes(id) &&
        (!hasNumeric(spec.levels.outcome ?? []) || !hasNumeric(spec.levels.group ?? spec.levels.predictor ?? []))
      ) {
        reason = 'Needs an eligible outcome variable and a grouping/predictor variable.';
      }
      if (id === 'chi-square' && countNumeric(CATEGORICAL) < 2) reason = 'Needs two nominal or ordinal variables.';
      if (['logistic-regression', 'ordinal-regression'].includes(id)) {
        if (countNumeric(ORDINAL_PLUS) < 1 || countNumeric(CATEGORICAL) < 1) {
          reason = 'Needs a categorical outcome and a numeric predictor variable.';
        }
      }
      if (id === 'moderation') {
        if (
          countNumeric(INTERVAL) < 1 ||
          countNumeric(ORDINAL_PLUS) < 3
        ) {
          reason = 'Needs an interval/ratio outcome and two numeric predictor/moderator variables.';
        }
      }
      if (id === 'mediation') {
        if (countNumeric(spec.levels.outcome ?? []) < 1 || countNumeric(ORDINAL_PLUS) < 3) {
          reason = 'Needs three numeric variables: predictor, mediator and outcome.';
        }
      }
      if (id === 'efa' && countNumeric(ORDINAL_PLUS) < 3) {
        reason = 'Needs at least three ordinal/interval/ratio item variables.';
      }
      if ((id === 'cfa' || id === 'sem') && countNumeric(ORDINAL_PLUS) < 4) {
        reason = 'Needs at least four ordinal/interval/ratio item variables.';
      }
    }
    out[id] = reason ? { available: false, reason } : { available: true };
  }
  return out;
}

export interface AnalysisStatistic {
  readonly id: string;
  readonly label: string;
  readonly value: number | string | null;
  readonly method?: string;
}

export interface AnalysisTable {
  readonly id: string;
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<ReadonlyArray<string | number | null>>;
}

export interface AnalysisResultPayload {
  readonly summary: string;
  readonly statistics: readonly AnalysisStatistic[];
  readonly tables: readonly AnalysisTable[];
  readonly warnings: readonly string[];
}

export interface AssumptionCheck {
  readonly id: string;
  readonly label: string;
  /** true = met, false = questionable/violated, null = not applicable or informational. */
  readonly passed: boolean | null;
  readonly detail: string;
  readonly statistic?: number | null;
  readonly pValue?: number | null;
}

export const ASSUMPTIONS_MARKER = '__ROOT_ASSUMPTIONS__';

export interface AnalysisExecutionInput {
  readonly technique: QuantitativeTechnique;
  readonly columns: ReadonlyArray<{
    readonly name: string;
    readonly role: AnalysisColumnRole;
    readonly measurementLevel: MeasurementLevel;
    readonly factor?: string;
  }>;
  readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
  readonly options: {
    readonly alpha: number;
    readonly factors?: number;
    readonly powerTest?: PowerTest;
    readonly effectSize?: number;
    readonly targetPower?: number;
  };
}

export interface AnalysisRunnerRequest {
  readonly script: string;
  readonly inputJson: string;
  readonly timeoutMs?: number;
}

export interface AnalysisRunnerResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export interface AnalysisRunner {
  readonly available: boolean;
  run(request: AnalysisRunnerRequest): Promise<AnalysisRunnerResult>;
}

export class AnalysisRunnerError extends Error {
  constructor(
    readonly code: 'unavailable' | 'timeout' | 'failed' | 'invalid-output',
    message: string,
  ) {
    super(message);
    this.name = 'AnalysisRunnerError';
  }
}

export function unavailableAnalysisRunner(): AnalysisRunner {
  return {
    available: false,
    async run() {
      throw new AnalysisRunnerError(
        'unavailable',
        'Native Python compute is not available on this server. Import an external result or run the Node API server.',
      );
    },
  };
}
