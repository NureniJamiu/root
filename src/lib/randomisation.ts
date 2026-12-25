/**
 * Deterministic randomisation, allocation concealment, and participant-flow builder.
 *
 * Provides:
 * - Representation of trial arms, allocation ratios, randomisation methods (simple, block, stratified),
 *   and allocation concealment mechanisms (CONSORT 2010 item 8a, 8b, 9, 10).
 * - Deterministic, seeded sequence generation with CSV/text export for reproducibility.
 * - CONSORT-style participant flow accounting (enrolled, excluded, allocated, lost, analysed).
 * - Structural methodology rule checks flagging missing randomisation or concealment for experimental designs.
 *
 * Free of external dependencies and AI judgment.
 */

export type RandomisationMethod = 'simple' | 'block' | 'stratified';

export type ConcealmentMethod =
  | 'central-service'
  | 'sequentially-numbered-sealed-opaque-envelopes'
  | 'pharmacy-controlled'
  | 'web-based-system'
  | 'other'
  | 'none';

export interface TrialArm {
  readonly id: string;
  readonly name: string;
  readonly ratio: number; // e.g. 1 for 1:1, 2 for 2:1
  readonly description?: string;
}

export interface StratificationFactor {
  readonly name: string;
  readonly levels: readonly string[];
}

export interface RandomisationPlan {
  readonly method: RandomisationMethod;
  readonly arms: readonly TrialArm[];
  readonly concealment: ConcealmentMethod;
  readonly seed: number;
  readonly totalTarget: number;
  readonly blockSize?: number; // For block randomisation (multiple of total ratio sum)
  readonly strata?: readonly StratificationFactor[]; // For stratified randomisation
}

export interface RandomisationAssignment {
  readonly sequenceNumber: number; // 1-based
  readonly armId: string;
  readonly armName: string;
  readonly stratumLabel?: string;
  readonly blockNumber?: number;
}

export interface ParticipantFlowCounts {
  readonly enrolled: number;
  readonly excluded?: {
    readonly notMeetingCriteria?: number;
    readonly declinedConsent?: number;
    readonly otherReasons?: number;
  };
  readonly randomised: number;
  readonly allocated: Readonly<Record<string, number>>; // armId -> count
  readonly lostToFollowUp?: Readonly<Record<string, number>>; // armId -> count
  readonly discontinued?: Readonly<Record<string, number>>; // armId -> count
  readonly analysed: Readonly<Record<string, number>>; // armId -> count
}

export interface ConsortFlowSummary {
  readonly enrolled: number;
  readonly excludedTotal: number;
  readonly randomised: number;
  readonly arms: ReadonlyArray<{
    readonly armId: string;
    readonly armName: string;
    readonly allocated: number;
    readonly lostToFollowUp: number;
    readonly discontinued: number;
    readonly analysed: number;
    readonly retentionRate: number; // analysed / allocated
  }>;
  readonly isComplete: boolean;
  readonly discrepancies: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Seeded Pseudo-Random Number Generator (Mulberry32)                         */
/* -------------------------------------------------------------------------- */

export function createSeededRng(seed: number): () => number {
  let s = Math.floor(seed) >>> 0;
  return function next(): number {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic Fisher-Yates shuffle in-place using a seeded RNG.
 */
export function shuffleWithRng<T>(array: T[], rng: () => number): T[] {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const temp = array[i]!;
    array[i] = array[j]!;
    array[j] = temp;
  }
  return array;
}

/* -------------------------------------------------------------------------- */
/* Sequence Generation                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Generate a deterministic randomisation assignment sequence from a plan.
 */
export function generateRandomisationSequence(
  plan: RandomisationPlan,
): readonly RandomisationAssignment[] {
  if (plan.arms.length < 2) {
    throw new Error('A randomisation plan must include at least two trial arms.');
  }
  if (plan.totalTarget <= 0) {
    throw new Error('Total target sample size must be positive.');
  }

  const rng = createSeededRng(plan.seed);
  const ratioSum = plan.arms.reduce((sum, a) => sum + Math.max(1, Math.floor(a.ratio)), 0);

  // Arm selection pool representing the ratio
  const armPool: TrialArm[] = [];
  for (const arm of plan.arms) {
    const count = Math.max(1, Math.floor(arm.ratio));
    for (let i = 0; i < count; i++) armPool.push(arm);
  }

  const armMap = new Map(plan.arms.map((a) => [a.id, a]));

  if (plan.method === 'simple') {
    const assignments: RandomisationAssignment[] = [];
    for (let i = 1; i <= plan.totalTarget; i++) {
      const idx = Math.floor(rng() * armPool.length);
      const chosen = armPool[idx]!;
      assignments.push({
        sequenceNumber: i,
        armId: chosen.id,
        armName: chosen.name,
      });
    }
    return assignments;
  }

  if (plan.method === 'block') {
    const rawBlockSize = plan.blockSize && plan.blockSize >= ratioSum ? plan.blockSize : ratioSum * 2;
    // Multiplier of ratio sum
    const multiplier = Math.max(1, Math.round(rawBlockSize / ratioSum));
    const effectiveBlockSize = ratioSum * multiplier;

    const assignments: RandomisationAssignment[] = [];
    let blockNum = 1;

    while (assignments.length < plan.totalTarget) {
      // Build one balanced block
      const currentBlock: TrialArm[] = [];
      for (let m = 0; m < multiplier; m++) {
        for (const arm of armPool) currentBlock.push(arm);
      }
      shuffleWithRng(currentBlock, rng);

      for (const arm of currentBlock) {
        if (assignments.length >= plan.totalTarget) break;
        assignments.push({
          sequenceNumber: assignments.length + 1,
          armId: arm.id,
          armName: arm.name,
          blockNumber: blockNum,
        });
      }
      blockNum++;
    }
    return assignments;
  }

  if (plan.method === 'stratified') {
    // Generate Cartesian product of strata combinations
    const strataList: Array<{ label: string; factorMap: Record<string, string> }> = [];
    if (!plan.strata || plan.strata.length === 0) {
      strataList.push({ label: 'Overall', factorMap: {} });
    } else {
      function buildCombinations(
        index: number,
        current: Record<string, string>,
      ) {
        if (index >= plan.strata!.length) {
          const label = Object.entries(current)
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
          strataList.push({ label, factorMap: { ...current } });
          return;
        }
        const factor = plan.strata![index]!;
        for (const lvl of factor.levels) {
          current[factor.name] = lvl;
          buildCombinations(index + 1, current);
          delete current[factor.name];
        }
      }
      buildCombinations(0, {});
    }

    const assignments: RandomisationAssignment[] = [];
    const perStratumTarget = Math.max(2, Math.ceil(plan.totalTarget / strataList.length));
    let seq = 1;

    for (const stratum of strataList) {
      // Each stratum gets its own permuted block randomisation
      const subPlan: RandomisationPlan = {
        method: 'block',
        arms: plan.arms,
        concealment: plan.concealment,
        seed: plan.seed + seq * 17,
        totalTarget: perStratumTarget,
        blockSize: plan.blockSize,
      };
      const subSeq = generateRandomisationSequence(subPlan);
      for (const item of subSeq) {
        if (assignments.length >= plan.totalTarget) break;
        assignments.push({
          sequenceNumber: seq++,
          armId: item.armId,
          armName: item.armName,
          stratumLabel: stratum.label,
          blockNumber: item.blockNumber,
        });
      }
      if (assignments.length >= plan.totalTarget) break;
    }

    return assignments;
  }

  throw new Error(`Unsupported randomisation method: ${plan.method}`);
}

/* -------------------------------------------------------------------------- */
/* Export Reproducibility Sequence                                            */
/* -------------------------------------------------------------------------- */

/**
 * Format generated assignments into a CSV file for protocol preregistration or trial master file.
 */
export function exportRandomisationSequenceAsCsv(
  assignments: readonly RandomisationAssignment[],
  plan: Pick<RandomisationPlan, 'method' | 'concealment' | 'seed'>,
): string {
  const lines: string[] = [
    '# ROOT RESEARCH STUDIO - REPRODUCIBLE RANDOMISATION SEQUENCE',
    '# PLANNING AID ONLY - NOT FOR DIRECT CLINICAL DISPENSING WITHOUT PHARMACY VERIFICATION',
    `# Method: ${plan.method}; Concealment: ${plan.concealment}; Seed: ${plan.seed}`,
    `# Generated: ${new Date().toISOString()}`,
    'SequenceNumber,ArmId,ArmName,Stratum,BlockNumber',
  ];

  for (const a of assignments) {
    const row = [
      a.sequenceNumber,
      `"${a.armId}"`,
      `"${a.armName}"`,
      a.stratumLabel ? `"${a.stratumLabel}"` : '""',
      a.blockNumber ?? '',
    ].join(',');
    lines.push(row);
  }

  return lines.join('\n') + '\n';
}

/* -------------------------------------------------------------------------- */
/* CONSORT Participant Flow Accounting                                        */
/* -------------------------------------------------------------------------- */

/**
 * Summarize and validate participant flow numbers according to CONSORT 2010 guidelines.
 */
export function summarizeParticipantFlow(
  flow: ParticipantFlowCounts,
  arms: readonly TrialArm[],
): ConsortFlowSummary {
  const excludedTotal =
    (flow.excluded?.notMeetingCriteria ?? 0) +
    (flow.excluded?.declinedConsent ?? 0) +
    (flow.excluded?.otherReasons ?? 0);

  const discrepancies: string[] = [];

  if (flow.enrolled < flow.randomised + excludedTotal) {
    discrepancies.push(
      `Enrolled (${flow.enrolled}) is less than randomised (${flow.randomised}) + excluded (${excludedTotal}).`,
    );
  }

  let allocatedSum = 0;
  const armSummaries = arms.map((arm) => {
    const allocated = flow.allocated[arm.id] ?? 0;
    allocatedSum += allocated;
    const lost = flow.lostToFollowUp?.[arm.id] ?? 0;
    const discontinued = flow.discontinued?.[arm.id] ?? 0;
    const analysed = flow.analysed[arm.id] ?? 0;

    if (analysed > allocated) {
      discrepancies.push(
        `Arm "${arm.name}": analysed (${analysed}) exceeds allocated count (${allocated}).`,
      );
    }

    const accounted = analysed + lost + discontinued;
    if (allocated > 0 && accounted !== allocated) {
      discrepancies.push(
        `Arm "${arm.name}": allocated (${allocated}) does not match analysed (${analysed}) + lost (${lost}) + discontinued (${discontinued}) = ${accounted}.`,
      );
    }

    const retentionRate = allocated > 0 ? analysed / allocated : 0;

    return {
      armId: arm.id,
      armName: arm.name,
      allocated,
      lostToFollowUp: lost,
      discontinued,
      analysed,
      retentionRate,
    };
  });

  if (allocatedSum !== flow.randomised) {
    discrepancies.push(
      `Sum of allocated participants across arms (${allocatedSum}) does not equal total randomised (${flow.randomised}).`,
    );
  }

  const isComplete = discrepancies.length === 0 && flow.randomised > 0;

  return {
    enrolled: flow.enrolled,
    excludedTotal,
    randomised: flow.randomised,
    arms: armSummaries,
    isComplete,
    discrepancies,
  };
}

/* -------------------------------------------------------------------------- */
/* Methodology Rule Validation                                                */
/* -------------------------------------------------------------------------- */

/**
 * Evaluate whether an experimental or quasi-experimental study design complies with
 * randomisation and allocation concealment requirements (CONSORT items 8-10).
 */
export function checkRandomisationRequirements(
  designCategory: string | undefined,
  randomisationPlan?: RandomisationPlan,
): { required: boolean; missing: readonly string[] } {
  if (designCategory !== 'experimental') {
    return { required: false, missing: [] };
  }

  const missing: string[] = [];

  if (!randomisationPlan) {
    missing.push('Experimental designs require a defined randomisation procedure (CONSORT 2010 Item 8a).');
    missing.push('Experimental designs require an allocation concealment mechanism (CONSORT 2010 Item 9).');
    return { required: true, missing };
  }

  if (randomisationPlan.arms.length < 2) {
    missing.push('Experimental randomisation requires at least two comparative trial arms.');
  }

  if (randomisationPlan.concealment === 'none') {
    missing.push('Allocation concealment is set to none; unconcealed allocation risks selection bias.');
  }

  return {
    required: true,
    missing,
  };
}
