/**
 * Deterministic statistical power and sample-size calculator.
 *
 * Provides closed-form, deterministic sample size targets and sensitivity
 * (minimum detectable effect size) calculations for common research designs:
 * - One-sample and two-sample means (t-tests, Cohen's d)
 * - One-sample and two-sample proportions (z-tests, Cohen's h)
 * - Bivariate correlation (Pearson r, Fisher's z transform)
 * - One-way analysis of variance (ANOVA, Cohen's f)
 * - Multiple linear regression (F-test, Cohen's f^2)
 *
 * Implements conventional effect size benchmarks and citations from:
 * - Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences
 *   (2nd ed.). Lawrence Erlbaum Associates.
 * - Faul, F., Erdfelder, E., Lang, A.-G., & Buchner, A. (2007). G*Power 3:
 *   A flexible statistical power analysis program for the social, behavioral,
 *   and biomedical sciences. Behavior Research Methods, 39(2), 175-191.
 *
 * Free of external dependencies and AI judgment.
 */

export type PowerDesign =
  | 't-test-two-sample'
  | 't-test-one-sample'
  | 'proportion-two-sample'
  | 'proportion-one-sample'
  | 'correlation'
  | 'anova-one-way'
  | 'regression-linear';

export type EffectSizePreset = 'small' | 'medium' | 'large';
export type TailOption = 'one-tailed' | 'two-tailed';

export interface PowerCalculationInput {
  readonly design: PowerDesign;
  readonly alpha?: number; // Default 0.05 (0 < alpha < 1)
  readonly power?: number; // Default 0.80 (0 < power < 1)
  readonly effectSize?: number; // When omitted, resolved from preset
  readonly effectSizePreset?: EffectSizePreset; // Default 'medium'
  readonly tails?: TailOption; // Default 'two-tailed'
  readonly attrition?: number; // Expected dropout rate (0 <= attrition < 1, default 0)
  readonly groups?: number; // For ANOVA (default 3, min 2)
  readonly predictors?: number; // For regression (default 1, min 1)
}

export interface PowerCalculationResult {
  readonly design: PowerDesign;
  readonly alpha: number;
  readonly power: number;
  readonly tails: TailOption;
  readonly effectSizeMetric: string;
  readonly effectSize: number;
  readonly effectSizePreset: EffectSizePreset | null;
  readonly attrition: number;
  readonly unadjustedSampleSize: number;
  readonly requiredSampleSize: number; // Adjusted for attrition: ceil(N / (1 - attrition))
  readonly sampleSizePerGroup: number | null;
  readonly groups: number | null;
  readonly minimumDetectableEffect: number;
  readonly formula: string;
  readonly reference: string;
  readonly assumptions: readonly string[];
}

export interface SensitivityInput {
  readonly design: PowerDesign;
  readonly sampleSize: number; // Total sample size
  readonly alpha?: number;
  readonly power?: number;
  readonly tails?: TailOption;
  readonly groups?: number;
  readonly predictors?: number;
}

export interface EffectSizeBenchmark {
  readonly metric: string;
  readonly small: number;
  readonly medium: number;
  readonly large: number;
  readonly citation: string;
}

/**
 * Standard effect size conventions from Cohen (1988).
 */
export const EFFECT_SIZE_BENCHMARKS: Readonly<Record<PowerDesign, EffectSizeBenchmark>> = {
  't-test-two-sample': {
    metric: "Cohen's d",
    small: 0.20,
    medium: 0.50,
    large: 0.80,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 25-27).",
  },
  't-test-one-sample': {
    metric: "Cohen's d",
    small: 0.20,
    medium: 0.50,
    large: 0.80,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 25-27).",
  },
  'proportion-two-sample': {
    metric: "Cohen's h",
    small: 0.20,
    medium: 0.50,
    large: 0.80,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 184-185).",
  },
  'proportion-one-sample': {
    metric: "Cohen's h",
    small: 0.20,
    medium: 0.50,
    large: 0.80,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 184-185).",
  },
  correlation: {
    metric: "Pearson's r",
    small: 0.10,
    medium: 0.30,
    large: 0.50,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 79-81).",
  },
  'anova-one-way': {
    metric: "Cohen's f",
    small: 0.10,
    medium: 0.25,
    large: 0.40,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 284-288).",
  },
  'regression-linear': {
    metric: "Cohen's f^2",
    small: 0.02,
    medium: 0.15,
    large: 0.35,
    citation: "Cohen, J. (1988). Statistical Power Analysis for the Behavioral Sciences (p. 412-414).",
  },
};

/* -------------------------------------------------------------------------- */
/* Statistical distributions                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Standard normal inverse cumulative distribution function (quantile function).
 * Uses rational approximation (Acklam's algorithm) accurate to < 1.15e-9.
 */
export function standardNormalQuantile(p: number): number {
  if (p <= 0 || p >= 1) {
    throw new RangeError(`Probability p must be in (0, 1), got ${p}`);
  }

  // Coefficients in rational approximations
  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    // Lower tail
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      ((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!
    ) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }

  if (p <= pHigh) {
    // Central region
    const q = p - 0.5;
    const r = q * q;
    return (
      (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q
    ) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  }

  // Upper tail
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
    ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  );
}

/* -------------------------------------------------------------------------- */
/* Main Calculator Functions                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Compute the required sample size and sensitivity for a given study design.
 */
export function calculatePowerAndSampleSize(
  input: PowerCalculationInput,
): PowerCalculationResult {
  const { design } = input;
  const alpha = input.alpha ?? 0.05;
  const power = input.power ?? 0.80;
  const tails = input.tails ?? 'two-tailed';
  const attrition = input.attrition ?? 0;
  const groups = input.groups !== undefined ? Math.max(2, Math.floor(input.groups)) : (design === 'anova-one-way' ? 3 : null);
  const predictors = input.predictors !== undefined ? Math.max(1, Math.floor(input.predictors)) : (design === 'regression-linear' ? 1 : null);

  if (alpha <= 0 || alpha >= 1) throw new RangeError(`alpha must be between 0 and 1, got ${alpha}`);
  if (power <= 0 || power >= 1) throw new RangeError(`power must be between 0 and 1, got ${power}`);
  if (attrition < 0 || attrition >= 1) throw new RangeError(`attrition must be in [0, 1), got ${attrition}`);

  const benchmark = EFFECT_SIZE_BENCHMARKS[design];
  let effectSize: number;
  let effectSizePreset: EffectSizePreset | null = null;

  if (input.effectSize !== undefined && Number.isFinite(input.effectSize) && input.effectSize > 0) {
    effectSize = input.effectSize;
  } else {
    effectSizePreset = input.effectSizePreset ?? 'medium';
    effectSize = benchmark[effectSizePreset];
  }

  const alphaEffective = tails === 'two-tailed' ? alpha / 2 : alpha;
  const zAlpha = standardNormalQuantile(1 - alphaEffective);
  const zBeta = standardNormalQuantile(power);
  const zSum = zAlpha + zBeta;

  let unadjustedN: number;
  let sampleSizePerGroup: number | null = null;
  let formula: string;
  let assumptions: string[];

  switch (design) {
    case 't-test-two-sample': {
      // n per group = 2 * (z_alpha + z_beta)^2 / d^2
      const nPerGroup = Math.ceil((2 * Math.pow(zSum, 2)) / Math.pow(effectSize, 2));
      sampleSizePerGroup = Math.max(2, nPerGroup);
      unadjustedN = sampleSizePerGroup * 2;
      formula = 'n_group = 2 * (z_(1-α/2) + z_(1-β))^2 / d^2; N = 2 * n_group';
      assumptions = [
        'Normal distribution in both populations',
        'Equal variance between groups',
        'Independent observations across and within groups',
        'Equal 1:1 allocation ratio between two groups',
      ];
      break;
    }
    case 't-test-one-sample': {
      // N = (z_alpha + z_beta)^2 / d^2
      unadjustedN = Math.max(3, Math.ceil(Math.pow(zSum, 2) / Math.pow(effectSize, 2)));
      formula = 'N = (z_(1-α/2) + z_(1-β))^2 / d^2';
      assumptions = [
        'Normal distribution of differences / population values',
        'Independent observations',
      ];
      break;
    }
    case 'proportion-two-sample': {
      // n per group = 2 * (z_alpha + z_beta)^2 / h^2
      const nPerGroup = Math.ceil((2 * Math.pow(zSum, 2)) / Math.pow(effectSize, 2));
      sampleSizePerGroup = Math.max(5, nPerGroup);
      unadjustedN = sampleSizePerGroup * 2;
      formula = 'n_group = 2 * (z_(1-α/2) + z_(1-β))^2 / h^2; N = 2 * n_group';
      assumptions = [
        'Independent Bernoulli trials',
        'Cohen\'s arcsine transformation h = 2*arcsin(sqrt(p1)) - 2*arcsin(sqrt(p2))',
        'Equal 1:1 allocation ratio',
      ];
      break;
    }
    case 'proportion-one-sample': {
      // N = (z_alpha + z_beta)^2 / h^2
      unadjustedN = Math.max(5, Math.ceil(Math.pow(zSum, 2) / Math.pow(effectSize, 2)));
      formula = 'N = (z_(1-α/2) + z_(1-β))^2 / h^2';
      assumptions = [
        'Independent binary observations',
        'Normal approximation to binomial distribution',
      ];
      break;
    }
    case 'correlation': {
      // Fisher z: z_r = 0.5 * ln((1 + r) / (1 - r))
      // N = 3 + ((z_alpha + z_beta) / z_r)^2
      const clampedR = Math.min(0.999, Math.max(0.001, effectSize));
      const zr = 0.5 * Math.log((1 + clampedR) / (1 - clampedR));
      unadjustedN = Math.max(4, Math.ceil(3 + Math.pow(zSum / zr, 2)));
      formula = 'z_r = 0.5 * ln((1+r)/(1-r)); N = 3 + ((z_(1-α/2) + z_(1-β)) / z_r)^2';
      assumptions = [
        'Bivariate normal distribution of the two continuous variables',
        'Linear relationship without severe outliers',
        'Independent pairs of observations',
      ];
      break;
    }
    case 'anova-one-way': {
      const k = groups ?? 3;
      // Total N = (z_alpha + z_beta)^2 / f^2 + k
      const rawN = Math.pow(zSum, 2) / Math.pow(effectSize, 2) + k;
      const nPerGroup = Math.max(2, Math.ceil(rawN / k));
      sampleSizePerGroup = nPerGroup;
      unadjustedN = nPerGroup * k;
      formula = 'N_total ≈ (z_(1-α) + z_(1-β))^2 / f^2 + k; n_group = ceil(N / k)';
      assumptions = [
        `Equal allocation across ${k} groups`,
        'Normally distributed residuals with homogeneous variances (homoscedasticity)',
        'Mutually independent samples',
      ];
      break;
    }
    case 'regression-linear': {
      const p = predictors ?? 1;
      // N = (z_alpha + z_beta)^2 / f^2 + p + 1
      const rawN = Math.pow(zSum, 2) / effectSize + p + 1;
      unadjustedN = Math.max(p + 5, Math.ceil(rawN));
      formula = 'N ≈ (z_(1-α) + z_(1-β))^2 / f^2 + p + 1; f^2 = R^2 / (1 - R^2)';
      assumptions = [
        `${p} linear predictor variable(s)`,
        'Normally distributed, homoscedastic and independent residuals',
        'No multicollinearity among predictors',
      ];
      break;
    }
  }

  // Adjust for attrition
  const requiredSampleSize = attrition > 0 ? Math.ceil(unadjustedN / (1 - attrition)) : unadjustedN;

  // Calculate sensitivity (MDE) based on the unadjusted sample size
  const mde = calculateSensitivity({
    design,
    sampleSize: unadjustedN,
    alpha,
    power,
    tails,
    ...(groups !== undefined && groups !== null ? { groups } : {}),
    ...(predictors !== undefined && predictors !== null ? { predictors } : {}),
  });

  return {
    design,
    alpha,
    power,
    tails,
    effectSizeMetric: benchmark.metric,
    effectSize,
    effectSizePreset,
    attrition,
    unadjustedSampleSize: unadjustedN,
    requiredSampleSize,
    sampleSizePerGroup,
    groups,
    minimumDetectableEffect: mde,
    formula,
    reference: benchmark.citation,
    assumptions,
  };
}

/**
 * Calculate the sensitivity (minimum detectable effect size) for an achieved sample size.
 */
export function calculateSensitivity(input: SensitivityInput): number {
  const { design, sampleSize } = input;
  const alpha = input.alpha ?? 0.05;
  const power = input.power ?? 0.80;
  const tails = input.tails ?? 'two-tailed';
  const groups = input.groups !== undefined ? Math.max(2, Math.floor(input.groups)) : 3;
  const predictors = input.predictors !== undefined ? Math.max(1, Math.floor(input.predictors)) : 1;

  if (sampleSize <= 0) return NaN;

  const alphaEffective = tails === 'two-tailed' ? alpha / 2 : alpha;
  const zAlpha = standardNormalQuantile(1 - alphaEffective);
  const zBeta = standardNormalQuantile(power);
  const zSum = zAlpha + zBeta;

  switch (design) {
    case 't-test-two-sample': {
      // sampleSize is total N; n per group = N / 2
      const nGroup = Math.max(1, sampleSize / 2);
      // d = sqrt(2 * (z_alpha + z_beta)^2 / nGroup)
      return Math.sqrt((2 * Math.pow(zSum, 2)) / nGroup);
    }
    case 't-test-one-sample': {
      return Math.sqrt(Math.pow(zSum, 2) / Math.max(1, sampleSize));
    }
    case 'proportion-two-sample': {
      const nGroup = Math.max(1, sampleSize / 2);
      return Math.sqrt((2 * Math.pow(zSum, 2)) / nGroup);
    }
    case 'proportion-one-sample': {
      return Math.sqrt(Math.pow(zSum, 2) / Math.max(1, sampleSize));
    }
    case 'correlation': {
      if (sampleSize <= 3) return 1.0;
      // z_r = (z_alpha + z_beta) / sqrt(N - 3)
      const zr = zSum / Math.sqrt(sampleSize - 3);
      // r = tanh(zr)
      return Math.tanh(zr);
    }
    case 'anova-one-way': {
      if (sampleSize <= groups) return 1.0;
      return Math.sqrt(Math.pow(zSum, 2) / (sampleSize - groups));
    }
    case 'regression-linear': {
      if (sampleSize <= predictors + 1) return 1.0;
      return Math.pow(zSum, 2) / (sampleSize - predictors - 1);
    }
  }
}

/**
 * Determine a recommended minimum sample size for an analysis technique family
 * using standard power assumptions (alpha = 0.05, power = 0.80, medium effect size).
 */
export function getRecommendedSampleTargetForTechnique(
  techniqueFamily: string,
): { target: number; reason: string } {
  switch (techniqueFamily) {
    case 't-test': {
      const res = calculatePowerAndSampleSize({ design: 't-test-two-sample', effectSizePreset: 'medium' });
      return {
        target: res.requiredSampleSize,
        reason: `Two-sample t-test requires N=${res.requiredSampleSize} for 80% power at medium effect d=0.50 (Cohen, 1988).`,
      };
    }
    case 'anova': {
      const res = calculatePowerAndSampleSize({ design: 'anova-one-way', groups: 3, effectSizePreset: 'medium' });
      return {
        target: res.requiredSampleSize,
        reason: `One-way ANOVA (3 groups) requires N=${res.requiredSampleSize} for 80% power at medium effect f=0.25 (Cohen, 1988).`,
      };
    }
    case 'correlation': {
      const res = calculatePowerAndSampleSize({ design: 'correlation', effectSizePreset: 'medium' });
      return {
        target: res.requiredSampleSize,
        reason: `Bivariate correlation requires N=${res.requiredSampleSize} for 80% power at medium effect r=0.30 (Cohen, 1988).`,
      };
    }
    case 'regression': {
      const res = calculatePowerAndSampleSize({ design: 'regression-linear', predictors: 3, effectSizePreset: 'medium' });
      return {
        target: res.requiredSampleSize,
        reason: `Multiple regression (3 predictors) requires N=${res.requiredSampleSize} for 80% power at medium effect f²=0.15 (Cohen, 1988).`,
      };
    }
    case 'chi2': {
      const res = calculatePowerAndSampleSize({ design: 'proportion-two-sample', effectSizePreset: 'medium' });
      return {
        target: res.requiredSampleSize,
        reason: `Two-proportion / Chi-square test requires N=${res.requiredSampleSize} for 80% power at medium effect h=0.50 (Cohen, 1988).`,
      };
    }
    default:
      return { target: 30, reason: 'General heuristic recommendation of at least 30 observations.' };
  }
}
