import { describe, expect, it } from 'vitest';
import {
  calculateCohenKappa,
  calculateCronbachAlpha,
  calculateMcDonaldOmega,
  generateInstrumentCodebookMarkdown,
  reverseScore,
  scoreDataset,
  scoreParticipant,
} from '../instrument-scoring';
import type {
  InstrumentScoringKey,
  ParticipantItemResponse,
} from '../instrument-scoring';
import {
  instrumentExportFileName,
  instrumentToCodebook,
} from '../../editor/export/instrumentExport';
import type { ExportedInstrumentModel } from '../../editor/export/instrumentExport';

describe('instrument-scoring', () => {
  describe('reverseScore', () => {
    it('correctly reverse-codes values on a standard 1-5 Likert scale', () => {
      expect(reverseScore(1, 1, 5)).toBe(5);
      expect(reverseScore(2, 1, 5)).toBe(4);
      expect(reverseScore(3, 1, 5)).toBe(3);
      expect(reverseScore(4, 1, 5)).toBe(2);
      expect(reverseScore(5, 1, 5)).toBe(1);
    });

    it('correctly reverse-codes values on custom ranges (e.g. 0-10 or 1-7)', () => {
      expect(reverseScore(0, 0, 10)).toBe(10);
      expect(reverseScore(7, 0, 10)).toBe(3);
      expect(reverseScore(10, 0, 10)).toBe(0);

      expect(reverseScore(1, 1, 7)).toBe(7);
      expect(reverseScore(4, 1, 7)).toBe(4);
      expect(reverseScore(7, 1, 7)).toBe(1);
    });

    it('throws on out-of-range or invalid inputs', () => {
      expect(() => reverseScore(0, 1, 5)).toThrow(RangeError);
      expect(() => reverseScore(6, 1, 5)).toThrow(RangeError);
      expect(() => reverseScore(3, 5, 1)).toThrow(RangeError);
      expect(() => reverseScore(NaN, 1, 5)).toThrow(TypeError);
    });
  });

  describe('scoreParticipant and scoreDataset', () => {
    const key: InstrumentScoringKey = {
      instrumentId: 'inst-1',
      items: [
        { itemId: 'q1', reverse: false, minScore: 1, maxScore: 5, subscaleId: 'sub1' },
        { itemId: 'q2', reverse: true, minScore: 1, maxScore: 5, subscaleId: 'sub1' },
        { itemId: 'q3', reverse: false, minScore: 1, maxScore: 5, subscaleId: 'sub2' },
        { itemId: 'q4', reverse: true, minScore: 1, maxScore: 5, subscaleId: 'sub2' },
      ],
      subscales: [
        { id: 'sub1', name: 'Trust Factor', itemIds: ['q1', 'q2'], aggregation: 'sum' },
        { id: 'sub2', name: 'Cohesion Factor', itemIds: ['q3', 'q4'], aggregation: 'mean' },
      ],
      totalAggregation: 'sum',
    };

    it('scores participant with reversed items and subscales', () => {
      const resp: ParticipantItemResponse = {
        participantId: 'p1',
        responses: {
          q1: 4, // 4
          q2: 2, // reversed: 1+5-2 = 4
          q3: 5, // 5
          q4: 1, // reversed: 1+5-1 = 5
        },
      };

      const scored = scoreParticipant(resp, key);
      expect(scored.participantId).toBe('p1');
      expect(scored.itemScores.q1).toBe(4);
      expect(scored.itemScores.q2).toBe(4);
      expect(scored.itemScores.q3).toBe(5);
      expect(scored.itemScores.q4).toBe(5);

      // Subscale 1 sum = 4 + 4 = 8
      expect(scored.subscaleScores.sub1).toBe(8);
      // Subscale 2 mean = (5 + 5) / 2 = 5
      expect(scored.subscaleScores.sub2).toBe(5);
      // Total sum = 4 + 4 + 5 + 5 = 18
      expect(scored.totalScore).toBe(18);
      expect(scored.completedItems).toBe(4);
      expect(scored.missingItems).toBe(0);
    });

    it('handles missing items gracefully', () => {
      const resp: ParticipantItemResponse = {
        participantId: 'p2',
        responses: {
          q1: 3,
          q2: null,
          q3: 4,
          q4: undefined,
        },
      };

      const scored = scoreParticipant(resp, key);
      expect(scored.itemScores.q1).toBe(3);
      expect(scored.itemScores.q2).toBeNull();
      expect(scored.itemScores.q3).toBe(4);
      expect(scored.itemScores.q4).toBeNull();
      expect(scored.subscaleScores.sub1).toBe(3); // only q1 available
      expect(scored.subscaleScores.sub2).toBe(4);
      expect(scored.totalScore).toBe(7);
      expect(scored.completedItems).toBe(2);
      expect(scored.missingItems).toBe(2);
    });

    it('scores full dataset and produces summary statistics', () => {
      const dataset: ParticipantItemResponse[] = [
        { participantId: 'p1', responses: { q1: 5, q2: 1, q3: 5, q4: 1 } }, // 5, 5, 5, 5 => tot 20
        { participantId: 'p2', responses: { q1: 3, q2: 3, q3: 3, q4: 3 } }, // 3, 3, 3, 3 => tot 12
        { participantId: 'p3', responses: { q1: 1, q2: 5, q3: 1, q4: 5 } }, // 1, 1, 1, 1 => tot 4
      ];

      const res = scoreDataset(dataset, key);
      expect(res.participants).toHaveLength(3);
      expect(res.summary.sampleSize).toBe(3);
      expect(res.summary.totalScoreMean).toBe(12);
      expect(res.summary.totalScoreSd).toBeCloseTo(8, 2);
      expect(res.summary.subscaleSummaries.sub1?.validCount).toBe(3);
    });
  });

  describe('calculateCronbachAlpha', () => {
    it('computes accurate Cronbach alpha for a known high-consistency scale', () => {
      // 5 participants, 4 items with high agreement
      const matrix = [
        [1, 2, 2, 1],
        [2, 3, 3, 2],
        [3, 4, 4, 3],
        [4, 5, 5, 4],
        [5, 5, 5, 5],
      ];

      const res = calculateCronbachAlpha(matrix, {
        itemIds: ['i1', 'i2', 'i3', 'i4'],
        instrumentId: 'scale-test',
      });

      expect(res.metric).toBe('cronbach-alpha');
      expect(res.numberOfItems).toBe(4);
      expect(res.sampleSize).toBe(5);
      // High internal consistency: alpha > 0.90
      expect(res.alpha).toBeGreaterThan(0.90);
      expect(res.interpretation).toBe('Excellent');
      expect(res.itemStatistics).toHaveLength(4);
      expect(res.itemStatistics[0]!.itemRestCorrelation).toBeGreaterThan(0.8);
      expect(res.confidenceInterval95[0]).toBeLessThanOrEqual(res.alpha);
      expect(res.confidenceInterval95[1]).toBeGreaterThanOrEqual(res.alpha);
      expect(res.provenance.software).toContain('Root MVP');
    });

    it('rejects matrices with insufficient rows or columns', () => {
      expect(() => calculateCronbachAlpha([[1, 2, 3]])).toThrow(RangeError);
      expect(() => calculateCronbachAlpha([[1], [2]])).toThrow(RangeError);
    });
  });

  describe('calculateMcDonaldOmega', () => {
    it('computes McDonald omega total for unidimensional responses', () => {
      const matrix = [
        [1, 2, 2, 1],
        [2, 3, 3, 2],
        [3, 4, 4, 3],
        [4, 5, 5, 4],
        [5, 5, 5, 5],
      ];

      const res = calculateMcDonaldOmega(matrix, {
        itemIds: ['i1', 'i2', 'i3', 'i4'],
      });

      expect(res.metric).toBe('mcdonald-omega');
      expect(res.numberOfItems).toBe(4);
      expect(res.sampleSize).toBe(5);
      expect(res.omega).toBeGreaterThan(0.90);
      expect(res.interpretation).toBe('Excellent');
      expect(res.factorLoadings.i1).toBeGreaterThan(0.5);
      expect(res.uniqueVariances.i1).toBeLessThan(0.5);
      expect(res.totalVariance).toBeGreaterThan(0);
    });
  });

  describe('calculateCohenKappa', () => {
    it('reproduces Cohen (1960) canonical benchmark agreement dataset exactly', () => {
      // Cohen (1960) landmark 3-category example with N=100 units:
      // Category 1: 20 concordant, 5 rater1=1/rater2=2, 5 rater1=1/rater2=3 (row1: 30)
      // Category 2: 5 rater1=2/rater2=1, 30 concordant, 5 rater1=2/rater2=3 (row2: 40)
      // Category 3: 5 rater1=3/rater2=1, 5 rater1=3/rater2=2, 20 concordant (row3: 30)
      // Total concordant = 20 + 30 + 20 = 70 => Po = 0.70
      // Row totals: [30, 40, 30], Col totals: [30, 40, 30]
      // Pe = (30*30 + 40*40 + 30*30) / 10000 = (900 + 1600 + 900) / 10000 = 0.34
      // Kappa = (0.70 - 0.34) / (1 - 0.34) = 0.36 / 0.66 = 0.54545...
      const r1: number[] = [];
      const r2: number[] = [];

      const addPairs = (cat1: number, cat2: number, count: number) => {
        for (let i = 0; i < count; i++) {
          r1.push(cat1);
          r2.push(cat2);
        }
      };

      addPairs(1, 1, 20);
      addPairs(1, 2, 5);
      addPairs(1, 3, 5);

      addPairs(2, 1, 5);
      addPairs(2, 2, 30);
      addPairs(2, 3, 5);

      addPairs(3, 1, 5);
      addPairs(3, 2, 5);
      addPairs(3, 3, 20);

      const res = calculateCohenKappa(r1, r2, { categories: [1, 2, 3] });

      expect(res.metric).toBe('cohen-kappa');
      expect(res.sampleSize).toBe(100);
      expect(res.observedAgreement).toBeCloseTo(0.70, 4);
      expect(res.expectedAgreement).toBeCloseTo(0.34, 4);
      expect(res.kappa).toBeCloseTo(0.5455, 4);
      expect(res.interpretation).toBe('Moderate');
      expect(res.standardError).toBeGreaterThan(0);
      expect(res.zScore).toBeGreaterThan(0);
      expect(res.pValue).toBeLessThan(0.001);
      expect(res.confidenceInterval95[0]).toBeLessThan(res.kappa);
      expect(res.confidenceInterval95[1]).toBeGreaterThan(res.kappa);
    });

    it('computes weighted kappa with linear and quadratic weighting', () => {
      const r1 = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5];
      const r2 = [1, 2, 3, 4, 4, 1, 3, 3, 4, 5]; // close agreement

      const unweighted = calculateCohenKappa(r1, r2, { weighting: 'unweighted' });
      const linear = calculateCohenKappa(r1, r2, { weighting: 'linear' });
      const quadratic = calculateCohenKappa(r1, r2, { weighting: 'quadratic' });

      expect(unweighted.weighting).toBe('unweighted');
      expect(linear.weighting).toBe('linear');
      expect(quadratic.weighting).toBe('quadratic');

      // Partial credit for near misses means quadratic >= linear >= unweighted
      expect(quadratic.kappa).toBeGreaterThanOrEqual(linear.kappa);
      expect(linear.kappa).toBeGreaterThanOrEqual(unweighted.kappa);
    });

    it('returns perfect agreement (kappa = 1) for identical ratings', () => {
      const r = ['A', 'B', 'C', 'A', 'B', 'C'];
      const res = calculateCohenKappa(r, r);
      expect(res.kappa).toBe(1);
      expect(res.interpretation).toBe('Almost perfect');
    });
  });

  describe('Codebook Generation and Instrument Export', () => {
    const sampleModel: ExportedInstrumentModel = {
      schemaVersion: 1,
      projectTitle: 'Organizational Research Study',
      exportedAt: '2026-12-27T00:00:00.000Z',
      instrument: {
        id: 'inst-99',
        title: 'Workplace Climate Inventory',
        kind: 'questionnaire',
        notes: 'Administer at mid-year review.',
      },
      items: [
        {
          number: 1,
          id: 'item-1',
          prompt: 'I feel valued by my team members.',
          responseFormat: 'likert',
          scalePoints: '5',
          options: ['Strongly Disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly Agree'],
          required: true,
          measuresVariables: [{ id: 'var-1', title: 'Perceived Value', measurementLevel: 'ordinal' }],
          addressesObjectives: [{ id: 'obj-1', title: 'Assess team climate' }],
          addressesQuestions: [],
          notes: '',
        },
        {
          number: 2,
          id: 'item-2',
          prompt: 'I feel isolated when working remotely.',
          responseFormat: 'likert',
          scalePoints: '5',
          options: ['Strongly Disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly Agree'],
          required: true,
          measuresVariables: [{ id: 'var-2', title: 'Isolation', measurementLevel: 'ordinal' }],
          addressesObjectives: [],
          addressesQuestions: [],
          notes: '',
        },
      ],
    };

    const scoringKey: InstrumentScoringKey = {
      instrumentId: 'inst-99',
      items: [
        { itemId: 'item-1', reverse: false, subscaleId: 'belonging' },
        { itemId: 'item-2', reverse: true, subscaleId: 'belonging' },
      ],
      subscales: [
        { id: 'belonging', name: 'Sense of Belonging', itemIds: ['item-1', 'item-2'], aggregation: 'mean' },
      ],
    };

    it('generates a complete Markdown codebook with reverse coding and subscale specifications', () => {
      const codebook = generateInstrumentCodebookMarkdown(sampleModel, scoringKey);
      expect(codebook).toContain('# Codebook & Scoring Guide: Workplace Climate Inventory');
      expect(codebook).toContain('Workplace Climate Inventory');
      expect(codebook).toContain('| 1 | I feel valued by my team members. |');
      expect(codebook).toContain('Yes (reversed)');
      expect(codebook).toContain('Sense of Belonging');
      expect(codebook).toContain('## Subscales & Aggregation Rules');
    });

    it('exports codebook via instrumentToCodebook and respects file name conventions', () => {
      const md = instrumentToCodebook(sampleModel, scoringKey);
      expect(md).toContain('# Codebook & Scoring Guide: Workplace Climate Inventory');
      expect(instrumentExportFileName('Workplace Climate Inventory', 'codebook')).toBe(
        'Workplace Climate Inventory.md',
      );
    });
  });
});
