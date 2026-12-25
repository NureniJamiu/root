import { describe, expect, it } from 'vitest';
import {
  calculatePowerAndSampleSize,
  calculateSensitivity,
  EFFECT_SIZE_BENCHMARKS,
  getRecommendedSampleTargetForTechnique,
  standardNormalQuantile,
} from '../power-calculator';

describe('standardNormalQuantile', () => {
  it('computes accurate quantiles for standard normal distribution', () => {
    // Median is 0
    expect(standardNormalQuantile(0.5)).toBeCloseTo(0, 6);

    // Standard two-sided alpha=0.05 critical value: z_0.975 ≈ 1.95996
    expect(standardNormalQuantile(0.975)).toBeCloseTo(1.95996, 4);

    // One-sided alpha=0.05 critical value: z_0.95 ≈ 1.64485
    expect(standardNormalQuantile(0.95)).toBeCloseTo(1.64485, 4);

    // Power 0.80 critical value: z_0.80 ≈ 0.84162
    expect(standardNormalQuantile(0.80)).toBeCloseTo(0.84162, 4);

    // Power 0.90 critical value: z_0.90 ≈ 1.28155
    expect(standardNormalQuantile(0.90)).toBeCloseTo(1.28155, 4);

    // Symmetry: z_p = -z_(1-p)
    expect(standardNormalQuantile(0.025)).toBeCloseTo(-1.95996, 4);
    expect(standardNormalQuantile(0.05)).toBeCloseTo(-1.64485, 4);
  });

  it('throws RangeError for values out of (0, 1)', () => {
    expect(() => standardNormalQuantile(0)).toThrow(RangeError);
    expect(() => standardNormalQuantile(1)).toThrow(RangeError);
    expect(() => standardNormalQuantile(-0.1)).toThrow(RangeError);
    expect(() => standardNormalQuantile(1.1)).toThrow(RangeError);
  });
});

describe('calculatePowerAndSampleSize', () => {
  describe('two-sample t-test', () => {
    it('calculates sample size for medium effect size (d=0.5, alpha=0.05, power=0.80)', () => {
      const res = calculatePowerAndSampleSize({
        design: 't-test-two-sample',
        alpha: 0.05,
        power: 0.80,
        effectSizePreset: 'medium',
      });

      expect(res.design).toBe('t-test-two-sample');
      expect(res.effectSize).toBe(0.50);
      expect(res.effectSizeMetric).toBe("Cohen's d");
      expect(res.sampleSizePerGroup).toBe(63);
      expect(res.unadjustedSampleSize).toBe(126);
      expect(res.requiredSampleSize).toBe(126);
      expect(res.minimumDetectableEffect).toBeCloseTo(0.50, 2);
      expect(res.reference).toContain('Cohen, J. (1988)');
      expect(res.assumptions.length).toBeGreaterThan(0);
    });

    it('handles custom effect size and attrition adjustments', () => {
      const res = calculatePowerAndSampleSize({
        design: 't-test-two-sample',
        effectSize: 0.50,
        attrition: 0.20, // 20% expected dropout
      });

      // 126 / (1 - 0.20) = 157.5 -> 158
      expect(res.unadjustedSampleSize).toBe(126);
      expect(res.requiredSampleSize).toBe(158);
      expect(res.attrition).toBe(0.20);
    });

    it('calculates small and large presets correctly', () => {
      const small = calculatePowerAndSampleSize({
        design: 't-test-two-sample',
        effectSizePreset: 'small',
      });
      // d=0.20 -> 393 per group, total 786
      expect(small.sampleSizePerGroup).toBe(393);
      expect(small.requiredSampleSize).toBe(786);

      const large = calculatePowerAndSampleSize({
        design: 't-test-two-sample',
        effectSizePreset: 'large',
      });
      // d=0.80 -> 25 per group, total 50
      expect(large.sampleSizePerGroup).toBe(25);
      expect(large.requiredSampleSize).toBe(50);
    });
  });

  describe('bivariate correlation', () => {
    it('calculates sample size for Pearson r (r=0.30, alpha=0.05, power=0.80)', () => {
      const res = calculatePowerAndSampleSize({
        design: 'correlation',
        alpha: 0.05,
        power: 0.80,
        effectSizePreset: 'medium',
      });

      expect(res.effectSize).toBe(0.30);
      expect(res.effectSizeMetric).toBe("Pearson's r");
      // Published reference: N ≈ 85
      expect(res.requiredSampleSize).toBe(85);
      expect(res.minimumDetectableEffect).toBeCloseTo(0.30, 2);
    });

    it('calculates large correlation preset (r=0.50)', () => {
      const res = calculatePowerAndSampleSize({
        design: 'correlation',
        effectSizePreset: 'large',
      });
      // Published reference: N ≈ 29-30
      expect(res.requiredSampleSize).toBe(30);
    });
  });

  describe('one-way ANOVA', () => {
    it('calculates sample size for k=3 groups with medium effect f=0.25', () => {
      const res = calculatePowerAndSampleSize({
        design: 'anova-one-way',
        groups: 3,
        effectSizePreset: 'medium',
      });

      expect(res.effectSize).toBe(0.25);
      expect(res.effectSizeMetric).toBe("Cohen's f");
      expect(res.groups).toBe(3);
      expect(res.sampleSizePerGroup).toBeDefined();
      expect(res.requiredSampleSize).toBeGreaterThan(0);
      expect(res.requiredSampleSize % 3).toBe(0);
    });
  });

  describe('multiple linear regression', () => {
    it('calculates sample size for 3 predictors with medium f^2=0.15', () => {
      const res = calculatePowerAndSampleSize({
        design: 'regression-linear',
        predictors: 3,
        effectSizePreset: 'medium',
      });

      expect(res.effectSize).toBe(0.15);
      expect(res.effectSizeMetric).toBe("Cohen's f^2");
      // N ≈ (2.80158)^2 / 0.15 + 3 + 1 ≈ 52.3 + 4 = 57
      expect(res.requiredSampleSize).toBe(57);
    });
  });

  describe('input validation', () => {
    it('rejects invalid alpha, power, and attrition parameters', () => {
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', alpha: -0.05 })).toThrow(RangeError);
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', alpha: 1.05 })).toThrow(RangeError);
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', power: 0 })).toThrow(RangeError);
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', power: 1 })).toThrow(RangeError);
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', attrition: 1.0 })).toThrow(RangeError);
      expect(() => calculatePowerAndSampleSize({ design: 't-test-two-sample', attrition: -0.1 })).toThrow(RangeError);
    });
  });
});

describe('calculateSensitivity', () => {
  it('computes minimum detectable effect for achieved sample sizes', () => {
    // For two-sample t-test with N=128 (64 per group), MDE ≈ 0.495 ≈ 0.50
    const mde = calculateSensitivity({
      design: 't-test-two-sample',
      sampleSize: 128,
      alpha: 0.05,
      power: 0.80,
    });
    expect(mde).toBeCloseTo(0.50, 1);
  });

  it('shows sensitivity improves (smaller MDE) with larger sample size', () => {
    const mdeSmallN = calculateSensitivity({
      design: 't-test-two-sample',
      sampleSize: 50,
    });
    const mdeLargeN = calculateSensitivity({
      design: 't-test-two-sample',
      sampleSize: 500,
    });
    expect(mdeLargeN).toBeLessThan(mdeSmallN);
  });
});

describe('EFFECT_SIZE_BENCHMARKS', () => {
  it('defines valid conventions for all supported designs', () => {
    const designs: Array<keyof typeof EFFECT_SIZE_BENCHMARKS> = [
      't-test-two-sample',
      't-test-one-sample',
      'proportion-two-sample',
      'proportion-one-sample',
      'correlation',
      'anova-one-way',
      'regression-linear',
    ];

    for (const d of designs) {
      const benchmark = EFFECT_SIZE_BENCHMARKS[d];
      expect(benchmark.small).toBeLessThan(benchmark.medium);
      expect(benchmark.medium).toBeLessThan(benchmark.large);
      expect(benchmark.citation).toContain('Cohen, J. (1988)');
    }
  });
});

describe('getRecommendedSampleTargetForTechnique', () => {
  it('returns valid targets and citations for analysis techniques', () => {
    const tTest = getRecommendedSampleTargetForTechnique('t-test');
    expect(tTest.target).toBe(126);
    expect(tTest.reason).toContain('t-test');

    const anova = getRecommendedSampleTargetForTechnique('anova');
    expect(anova.target).toBeGreaterThan(0);
    expect(anova.reason).toContain('ANOVA');

    const correlation = getRecommendedSampleTargetForTechnique('correlation');
    expect(correlation.target).toBe(85);
    expect(correlation.reason).toContain('correlation');

    const regression = getRecommendedSampleTargetForTechnique('regression');
    expect(regression.target).toBe(57);
    expect(regression.reason).toContain('regression');
  });
});
