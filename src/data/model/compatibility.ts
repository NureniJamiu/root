/**
 * The methodology compatibility map (#8b in `product-decisions.md` §7, §8b):
 * purely deterministic domain constraints connecting research paradigm,
 * study design, data-collection instruments, variable measurement scales, and
 * analytical techniques.
 *
 * The deterministic consistency rules (`src/data/rules/methodology.ts`) and the
 * server-side `ai.methodology` self-check guardrail both query this table so
 * incompatibilities are caught with zero hallucination. AI explains flags and
 * suggests alternatives; it never invents compatibility rules.
 */

import type { NodeFields } from './nodeTypes';

export type ApproachParadigm = NonNullable<NodeFields<'approach'>['paradigm']>;
export type DesignCategory = NonNullable<NodeFields<'design'>['category']>;
export type InstrumentKind = NonNullable<NodeFields<'instrument'>['kind']>;
export type AnalysisFamily = NonNullable<NodeFields<'analysis-technique'>['family']>;
export type VariableRole = NonNullable<NodeFields<'variable'>['role']>;
export type MeasurementLevel = NonNullable<NodeFields<'variable'>['measurementLevel']>;

/** Designs permitted under each research approach paradigm. */
export const APPROACH_DESIGN_COMPATIBILITY: Readonly<
  Record<ApproachParadigm, readonly DesignCategory[]>
> = {
  quantitative: [
    'experimental',
    'quasi-experimental',
    'correlational',
    'descriptive',
    'survey',
    'case-study',
    'other',
  ],
  qualitative: [
    'case-study',
    'phenomenological',
    'grounded-theory',
    'ethnographic',
    'descriptive',
    'other',
  ],
  mixed: [
    'experimental',
    'quasi-experimental',
    'correlational',
    'descriptive',
    'survey',
    'case-study',
    'phenomenological',
    'grounded-theory',
    'ethnographic',
    'mixed-sequential',
    'mixed-concurrent',
    'other',
  ],
};

const ALL_INSTRUMENT_KINDS: readonly InstrumentKind[] = [
  'questionnaire',
  'interview-guide',
  'observation-checklist',
  'rubric',
  'apparatus-protocol',
  'test-battery',
  'other',
];

const QUANT_INSTRUMENT_KINDS: readonly InstrumentKind[] = [
  'questionnaire',
  'observation-checklist',
  'rubric',
  'apparatus-protocol',
  'test-battery',
  'other',
];

const QUAL_INSTRUMENT_KINDS: readonly InstrumentKind[] = [
  'interview-guide',
  'observation-checklist',
  'rubric',
  'other',
];

/** Instruments compatible with each research design category. */
export const DESIGN_INSTRUMENT_COMPATIBILITY: Readonly<
  Record<DesignCategory, readonly InstrumentKind[]>
> = {
  experimental: QUANT_INSTRUMENT_KINDS,
  'quasi-experimental': QUANT_INSTRUMENT_KINDS,
  correlational: QUANT_INSTRUMENT_KINDS,
  survey: QUANT_INSTRUMENT_KINDS,
  descriptive: ALL_INSTRUMENT_KINDS,
  'case-study': ALL_INSTRUMENT_KINDS,
  phenomenological: QUAL_INSTRUMENT_KINDS,
  'grounded-theory': QUAL_INSTRUMENT_KINDS,
  ethnographic: QUAL_INSTRUMENT_KINDS,
  'mixed-sequential': ALL_INSTRUMENT_KINDS,
  'mixed-concurrent': ALL_INSTRUMENT_KINDS,
  other: ALL_INSTRUMENT_KINDS,
};

export interface LinkedVariableSpec {
  readonly role?: VariableRole | undefined;
  readonly measurementLevel?: MeasurementLevel | undefined;
}

export interface AnalysisCompatibilitySpec {
  /** Approach paradigms that may use this analysis family. */
  readonly paradigms: readonly ApproachParadigm[];
  /**
   * Measurement-scale check mode:
   * - `'all-variables'`: every non-control variable with a known level must be in `allowedLevels` (e.g. Pearson/Spearman).
   * - `'outcome-variable'`: any `dependent` variable must be in `allowedLevels`, and if no dependent role is set, at least one linked variable with a known level must be in `allowedLevels` (e.g. t-test, ANOVA, regression).
   * - `'categorical-any'`: at least one linked variable with a known level must be in `allowedLevels` (e.g. Chi-square requires nominal/ordinal categories).
   * - `'none'`: no measurement-level constraint (qualitative coding, descriptive, other).
   */
  readonly scaleCheck: 'all-variables' | 'outcome-variable' | 'categorical-any' | 'none';
  readonly allowedLevels?: readonly MeasurementLevel[];
  /** Human-readable requirement shown in deterministic hints. */
  readonly requirementHint: string;
}

export const ANALYSIS_COMPATIBILITY: Readonly<
  Record<AnalysisFamily, AnalysisCompatibilitySpec>
> = {
  descriptive: {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: 'Descriptive statistics require quantitative or mixed data.',
  },
  'parametric-comparison': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'outcome-variable',
    allowedLevels: ['interval', 'ratio'],
    requirementHint:
      'Parametric group comparisons (e.g. t-tests) require a quantitative/mixed approach and an interval or ratio outcome variable.',
  },
  'non-parametric-comparison': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'outcome-variable',
    allowedLevels: ['ordinal', 'interval', 'ratio'],
    requirementHint:
      'Non-parametric group comparisons (e.g. Mann-Whitney, Kruskal-Wallis) require at least an ordinal outcome variable.',
  },
  'correlation-pearson': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'all-variables',
    allowedLevels: ['interval', 'ratio'],
    requirementHint:
      'Pearson correlation requires a quantitative/mixed approach and interval or ratio measurement on correlated variables.',
  },
  'correlation-spearman': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'all-variables',
    allowedLevels: ['ordinal', 'interval', 'ratio'],
    requirementHint:
      'Spearman rank correlation requires ordinal, interval or ratio variables (not nominal categories).',
  },
  regression: {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'outcome-variable',
    allowedLevels: ['interval', 'ratio'],
    requirementHint:
      'Linear regression requires a quantitative/mixed approach and an interval or ratio dependent variable.',
  },
  'advanced-modeling': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint:
      'Advanced modeling requires a quantitative or mixed-methods approach; each technique checks its own variable measurement levels.',
  },
  'factor-analysis': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint:
      'Factor analysis and SEM require a quantitative or mixed-methods approach and ordinal or continuous item variables.',
  },
  anova: {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'outcome-variable',
    allowedLevels: ['interval', 'ratio'],
    requirementHint:
      'ANOVA requires a quantitative/mixed approach and an interval or ratio dependent variable.',
  },
  'chi-square': {
    paradigms: ['quantitative', 'mixed'],
    scaleCheck: 'categorical-any',
    allowedLevels: ['nominal', 'ordinal'],
    requirementHint:
      'Chi-square tests require categorical (nominal or ordinal) variables.',
  },
  'thematic-coding': {
    paradigms: ['qualitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: 'Thematic coding applies to qualitative or mixed-methods inquiries.',
  },
  'content-analysis': {
    paradigms: ['qualitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: 'Content analysis applies to qualitative or mixed-methods textual/observational data.',
  },
  'grounded-coding': {
    paradigms: ['qualitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: 'Grounded-theory coding requires a qualitative or mixed-methods approach.',
  },
  'discourse-analysis': {
    paradigms: ['qualitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: 'Discourse analysis requires a qualitative or mixed-methods approach.',
  },
  other: {
    paradigms: ['quantitative', 'qualitative', 'mixed'],
    scaleCheck: 'none',
    requirementHint: '',
  },
};

export function isApproachDesignCompatible(
  paradigm: ApproachParadigm | undefined,
  category: DesignCategory | undefined,
): boolean {
  if (!paradigm || !category) return true;
  return APPROACH_DESIGN_COMPATIBILITY[paradigm].includes(category);
}

export function isDesignInstrumentCompatible(
  category: DesignCategory | undefined,
  kind: InstrumentKind | undefined,
): boolean {
  if (!category || !kind) return true;
  return DESIGN_INSTRUMENT_COMPATIBILITY[category].includes(kind);
}

export function isAnalysisParadigmCompatible(
  family: AnalysisFamily | undefined,
  paradigm: ApproachParadigm | undefined,
): boolean {
  if (!family || !paradigm) return true;
  return ANALYSIS_COMPATIBILITY[family].paradigms.includes(paradigm);
}

/**
 * Check whether `family` is compatible with the measurement levels of the
 * variables linked to the analysis technique. Variables without a specified
 * `measurementLevel` are treated as unknown (never fabricated into errors).
 */
export function checkAnalysisVariablesCompatibility(
  family: AnalysisFamily | undefined,
  variables: readonly LinkedVariableSpec[],
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!family) return { ok: true };
  const spec = ANALYSIS_COMPATIBILITY[family];
  const allowed = spec.allowedLevels;
  if (spec.scaleCheck === 'none' || !allowed) return { ok: true };

  const nonControl = variables.filter((v) => v.role !== 'control');
  const withLevel = nonControl.filter(
    (v): v is LinkedVariableSpec & { readonly measurementLevel: MeasurementLevel } =>
      v.measurementLevel !== undefined,
  );
  if (withLevel.length === 0) return { ok: true };

  if (spec.scaleCheck === 'all-variables') {
    const bad = withLevel.find((v) => !allowed.includes(v.measurementLevel));
    if (bad) {
      return {
        ok: false,
        reason: `${spec.requirementHint} Linked variable uses '${bad.measurementLevel}' measurement.`,
      };
    }
    return { ok: true };
  }

  if (spec.scaleCheck === 'outcome-variable') {
    const dependents = withLevel.filter((v) => v.role === 'dependent');
    if (dependents.length > 0) {
      const bad = dependents.find((v) => !allowed.includes(v.measurementLevel));
      if (bad) {
        return {
          ok: false,
          reason: `${spec.requirementHint} Dependent variable uses '${bad.measurementLevel}' measurement.`,
        };
      }
      return { ok: true };
    }
    // No variable explicitly marked dependent: at least one linked variable with a level must qualify.
    const anyQualifies = withLevel.some((v) => allowed.includes(v.measurementLevel));
    if (!anyQualifies) {
      return {
        ok: false,
        reason: `${spec.requirementHint} None of the linked variables has ${allowed.join(' or ')} measurement.`,
      };
    }
    return { ok: true };
  }

  if (spec.scaleCheck === 'categorical-any') {
    const anyCategorical = withLevel.some((v) => allowed.includes(v.measurementLevel));
    if (!anyCategorical) {
      return {
        ok: false,
        reason: `${spec.requirementHint} Linked variables are all continuous (${withLevel.map((v) => v.measurementLevel).join(', ')}).`,
      };
    }
  }

  return { ok: true };
}
