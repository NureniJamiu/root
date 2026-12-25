import { describe, expect, it } from 'vitest';
import {
  checkRandomisationRequirements,
  createSeededRng,
  exportRandomisationSequenceAsCsv,
  generateRandomisationSequence,
  summarizeParticipantFlow,
  type ParticipantFlowCounts,
  type RandomisationPlan,
  type TrialArm,
} from '../randomisation';

describe('createSeededRng', () => {
  it('produces identical pseudo-random sequences for the same seed', () => {
    const rng1 = createSeededRng(12345);
    const rng2 = createSeededRng(12345);

    const seq1 = [rng1(), rng1(), rng1(), rng1()];
    const seq2 = [rng2(), rng2(), rng2(), rng2()];

    expect(seq1).toEqual(seq2);
  });

  it('produces distinct sequences for different seeds', () => {
    const rng1 = createSeededRng(12345);
    const rng2 = createSeededRng(54321);

    expect(rng1()).not.toBe(rng2());
  });
});

describe('generateRandomisationSequence', () => {
  const arms: TrialArm[] = [
    { id: 'arm-a', name: 'Treatment A', ratio: 1 },
    { id: 'arm-b', name: 'Control Placebo', ratio: 1 },
  ];

  it('generates reproducible simple randomisation sequences', () => {
    const plan: RandomisationPlan = {
      method: 'simple',
      arms,
      concealment: 'central-service',
      seed: 42,
      totalTarget: 20,
    };

    const seq1 = generateRandomisationSequence(plan);
    const seq2 = generateRandomisationSequence(plan);

    expect(seq1).toHaveLength(20);
    expect(seq1).toEqual(seq2);
    expect(seq1[0]!.sequenceNumber).toBe(1);
    expect(seq1[19]!.sequenceNumber).toBe(20);
    expect(['arm-a', 'arm-b']).toContain(seq1[0]!.armId);
  });

  it('generates balanced permuted blocks in block randomisation', () => {
    const plan: RandomisationPlan = {
      method: 'block',
      arms,
      concealment: 'sequentially-numbered-sealed-opaque-envelopes',
      seed: 999,
      totalTarget: 12,
      blockSize: 4, // 2 A's and 2 B's per block
    };

    const seq = generateRandomisationSequence(plan);
    expect(seq).toHaveLength(12);

    // Each block of 4 should have exactly 2 of arm-a and 2 of arm-b
    for (let b = 0; b < 3; b++) {
      const block = seq.slice(b * 4, (b + 1) * 4);
      const countA = block.filter((x) => x.armId === 'arm-a').length;
      const countB = block.filter((x) => x.armId === 'arm-b').length;
      expect(countA).toBe(2);
      expect(countB).toBe(2);
      expect(block[0]!.blockNumber).toBe(b + 1);
    }
  });

  it('generates stratified randomisation with stratum labels', () => {
    const plan: RandomisationPlan = {
      method: 'stratified',
      arms,
      concealment: 'web-based-system',
      seed: 101,
      totalTarget: 16,
      strata: [
        { name: 'Site', levels: ['Site1', 'Site2'] },
      ],
      blockSize: 4,
    };

    const seq = generateRandomisationSequence(plan);
    expect(seq).toHaveLength(16);
    expect(seq.some((x) => x.stratumLabel?.includes('Site=Site1'))).toBe(true);
    expect(seq.some((x) => x.stratumLabel?.includes('Site=Site2'))).toBe(true);
  });

  it('throws for invalid plans', () => {
    expect(() =>
      generateRandomisationSequence({
        method: 'simple',
        arms: [{ id: 'solo', name: 'Solo', ratio: 1 }],
        concealment: 'none',
        seed: 1,
        totalTarget: 10,
      }),
    ).toThrow('at least two trial arms');

    expect(() =>
      generateRandomisationSequence({
        method: 'simple',
        arms,
        concealment: 'none',
        seed: 1,
        totalTarget: 0,
      }),
    ).toThrow('Total target sample size must be positive');
  });
});

describe('exportRandomisationSequenceAsCsv', () => {
  it('formats CSV output with metadata header and sequence rows', () => {
    const arms: TrialArm[] = [
      { id: 'arm-1', name: 'Intervention', ratio: 1 },
      { id: 'arm-2', name: 'Control', ratio: 1 },
    ];
    const plan: RandomisationPlan = {
      method: 'block',
      arms,
      concealment: 'central-service',
      seed: 777,
      totalTarget: 4,
      blockSize: 4,
    };
    const seq = generateRandomisationSequence(plan);
    const csv = exportRandomisationSequenceAsCsv(seq, plan);

    expect(csv).toContain('SequenceNumber,ArmId,ArmName,Stratum,BlockNumber');
    expect(csv).toContain('PLANNING AID ONLY');
    expect(csv).toContain('"arm-1"');
    expect(csv).toContain('"arm-2"');
    expect(csv.split('\n').length).toBeGreaterThan(5);
  });
});

describe('summarizeParticipantFlow', () => {
  const arms: TrialArm[] = [
    { id: 'arm-a', name: 'Intervention', ratio: 1 },
    { id: 'arm-b', name: 'Control', ratio: 1 },
  ];

  it('produces CONSORT-compliant summary when flow is consistent', () => {
    const flow: ParticipantFlowCounts = {
      enrolled: 120,
      excluded: {
        notMeetingCriteria: 15,
        declinedConsent: 5,
        otherReasons: 0,
      },
      randomised: 100,
      allocated: { 'arm-a': 50, 'arm-b': 50 },
      lostToFollowUp: { 'arm-a': 2, 'arm-b': 3 },
      discontinued: { 'arm-a': 3, 'arm-b': 2 },
      analysed: { 'arm-a': 45, 'arm-b': 45 },
    };

    const summary = summarizeParticipantFlow(flow, arms);
    expect(summary.isComplete).toBe(true);
    expect(summary.discrepancies).toHaveLength(0);
    expect(summary.excludedTotal).toBe(20);
    expect(summary.arms[0]!.retentionRate).toBe(0.9); // 45 / 50
    expect(summary.arms[1]!.retentionRate).toBe(0.9);
  });

  it('detects discrepancies in participant accounting', () => {
    const inconsistentFlow: ParticipantFlowCounts = {
      enrolled: 50,
      randomised: 60, // Exceeds enrolled
      allocated: { 'arm-a': 30, 'arm-b': 20 }, // Sum is 50, not 60
      analysed: { 'arm-a': 35, 'arm-b': 20 }, // 35 exceeds 30
    };

    const summary = summarizeParticipantFlow(inconsistentFlow, arms);
    expect(summary.isComplete).toBe(false);
    expect(summary.discrepancies.length).toBeGreaterThan(0);
  });
});

describe('checkRandomisationRequirements', () => {
  it('flags missing randomisation and concealment for experimental designs', () => {
    const res = checkRandomisationRequirements('experimental', undefined);
    expect(res.required).toBe(true);
    expect(res.missing.length).toBeGreaterThan(0);
  });

  it('is satisfied when a valid plan with concealment is provided', () => {
    const plan: RandomisationPlan = {
      method: 'block',
      arms: [
        { id: 'a', name: 'A', ratio: 1 },
        { id: 'b', name: 'B', ratio: 1 },
      ],
      concealment: 'central-service',
      seed: 123,
      totalTarget: 100,
    };
    const res = checkRandomisationRequirements('experimental', plan);
    expect(res.required).toBe(true);
    expect(res.missing).toHaveLength(0);
  });

  it('does not require randomisation for non-experimental designs', () => {
    const res = checkRandomisationRequirements('correlational', undefined);
    expect(res.required).toBe(false);
    expect(res.missing).toHaveLength(0);
  });
});
