// Feature: evidence-library, Property 27: AI Observation citation dropping

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { PassageAnchor } from '../../../data/anchor';
import type { RelationId } from '../../../data/model/relations';
import type { ReviewStatus } from '../../evidence-record';
import type { InclusionStatus } from '../../library-store';
import type {
  ObserveConnectorProposal,
  ObserveItem,
  ObserveThemeProposal,
} from '../contracts';
import {
  anchorKey,
  dropUncitedObservations,
  validObservationAnchorKeys,
} from '../observe-validate';
import type {
  ObserveEvidenceItemInput,
  ObserveEvidenceState,
  ObserveInclusionInput,
} from '../observe-validate';

/* -------------------------------------------------------------------------- */
/* Helpers & Fixtures                                                         */
/* -------------------------------------------------------------------------- */

function uuidFor(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const ENTRY_IDS = Array.from({ length: 8 }, (_, i) => uuidFor('11111111', i + 1));
const UNINCLUDED_ENTRY_ID = uuidFor('99999999', 1);
const FABRICATED_ENTRY_IDS = Array.from({ length: 4 }, (_, i) => uuidFor('eeeeeeee', i + 1));

const INCLUSION_STATUSES: readonly InclusionStatus[] = ['accepted', 'candidate', 'rejected'];
const REVIEW_STATUSES: readonly ReviewStatus[] = ['candidate', 'accepted', 'verified', 'rejected'];
const SAMPLE_RELATIONS: readonly (RelationId | null)[] = [
  'supports',
  'contradicts',
  'addresses',
  'notes-limitation',
  'derived-from',
  'extracted-from',
  'related-to',
  null,
];

const QUOTES = [
  'Treatment reduced symptom scores by 35 percent.',
  'Sample size was 120 participants across three clinics.',
  'Follow-up lasted six weeks with minimal attrition.',
  'No significant difference appeared in the control arm.',
  'Subgroup analysis suggested stronger effects in older cohorts.',
  'Measurement relied on self-reported questionnaires.',
] as const;

/**
 * Independent reference predicate for Property 27 / Requirement 17.6:
 * an anchor is valid iff it matches an `accepted` or `verified` Evidence_Item
 * belonging to an `accepted` Project_Inclusion whose `anchor.libraryEntryId`
 * matches the item's `entryId`.
 */
function referenceValidAnchorKeys(state: ObserveEvidenceState): Set<string> {
  const acceptedEntryIds = new Set(
    state.inclusions.filter((inc) => inc.status === 'accepted').map((inc) => inc.entryId),
  );
  const keys = new Set<string>();
  for (const item of state.items) {
    if (
      acceptedEntryIds.has(item.entryId) &&
      (item.reviewStatus === 'accepted' || item.reviewStatus === 'verified') &&
      item.anchor !== null &&
      item.anchor.libraryEntryId === item.entryId
    ) {
      keys.add(anchorKey(item.anchor));
    }
  }
  return keys;
}

/* -------------------------------------------------------------------------- */
/* Generators                                                                 */
/* -------------------------------------------------------------------------- */

const inclusionStatusArb = fc.constantFrom<InclusionStatus>(...INCLUSION_STATUSES);
const reviewStatusArb = fc.constantFrom<ReviewStatus>(...REVIEW_STATUSES);

function anchorForEntryArb(entryId: string): fc.Arbitrary<PassageAnchor> {
  return fc
    .record({
      version: fc.integer({ min: 1, max: 4 }),
      page: fc.integer({ min: 1, max: 20 }),
      start: fc.integer({ min: 0, max: 2000 }),
      len: fc.integer({ min: 1, max: 120 }),
      quote: fc.constantFrom(...QUOTES),
    })
    .map(({ version, page, start, len, quote }) => ({
      libraryEntryId: entryId,
      version,
      page,
      start,
      end: start + len,
      quote,
    }));
}

const fabricatedAnchorArb: fc.Arbitrary<PassageAnchor> = fc
  .constantFrom(...FABRICATED_ENTRY_IDS, ...ENTRY_IDS)
  .chain((entryId) => anchorForEntryArb(entryId));

type AnchorMutation = 'entryId' | 'version' | 'page' | 'start' | 'end' | 'quote';

const mutationArb = fc.constantFrom<AnchorMutation>(
  'entryId',
  'version',
  'page',
  'start',
  'end',
  'quote',
);

function mutateAnchor(anchor: PassageAnchor, field: AnchorMutation): PassageAnchor {
  switch (field) {
    case 'entryId':
      return {
        ...anchor,
        libraryEntryId:
          anchor.libraryEntryId === UNINCLUDED_ENTRY_ID
            ? FABRICATED_ENTRY_IDS[0]!
            : UNINCLUDED_ENTRY_ID,
      };
    case 'version':
      return { ...anchor, version: anchor.version + 1 };
    case 'page':
      return { ...anchor, page: anchor.page + 1 };
    case 'start':
      return { ...anchor, start: anchor.start + 1, end: Math.max(anchor.end, anchor.start + 2) };
    case 'end':
      return { ...anchor, end: anchor.end + 1 };
    case 'quote':
      return { ...anchor, quote: `${anchor.quote} [mutated]` };
  }
}

/**
 * Generates a project `ObserveEvidenceState` with inclusions spanning
 * `'accepted' | 'candidate' | 'rejected'` and items spanning
 * `'candidate' | 'accepted' | 'verified' | 'rejected'`, including items with
 * null anchors, mismatched `anchor.libraryEntryId`, and entries without any
 * inclusion.
 */
const evidenceStateArb: fc.Arbitrary<ObserveEvidenceState> = fc
  .record({
    includedCount: fc.integer({ min: 0, max: ENTRY_IDS.length }),
    statuses: fc.array(inclusionStatusArb, {
      minLength: ENTRY_IDS.length,
      maxLength: ENTRY_IDS.length,
    }),
    itemCount: fc.integer({ min: 0, max: 18 }),
  })
  .chain(({ includedCount, statuses, itemCount }) => {
    const inclusions: ObserveInclusionInput[] = ENTRY_IDS.slice(0, includedCount).map(
      (entryId, idx) => ({
        entryId,
        status: statuses[idx]!,
      }),
    );

    const candidateEntryIds = [...ENTRY_IDS.slice(0, Math.max(1, includedCount)), UNINCLUDED_ENTRY_ID];

    const itemArb: fc.Arbitrary<ObserveEvidenceItemInput> = fc
      .record({
        entryId: fc.constantFrom(...candidateEntryIds),
        reviewStatus: reviewStatusArb,
        anchorMode: fc.constantFrom<'matching' | 'null' | 'mismatched'>(
          'matching',
          'matching',
          'matching',
          'null',
          'mismatched',
        ),
      })
      .chain(({ entryId, reviewStatus, anchorMode }) => {
        if (anchorMode === 'null') {
          return fc.constant<ObserveEvidenceItemInput>({ entryId, reviewStatus, anchor: null });
        }
        const anchorEntryId =
          anchorMode === 'matching'
            ? entryId
            : ENTRY_IDS.find((id) => id !== entryId) ?? FABRICATED_ENTRY_IDS[0]!;
        return anchorForEntryArb(anchorEntryId).map<ObserveEvidenceItemInput>((anchor) => ({
          entryId,
          reviewStatus,
          anchor,
        }));
      });

    return fc.array(itemArb, { minLength: itemCount, maxLength: itemCount }).map((items) => ({
      inclusions,
      items,
    }));
  });

/**
 * Categorizes anchors from `state` so observations can deliberately mix:
 * - valid anchors (accepted/verified item of accepted inclusion),
 * - unaccepted-item anchors (candidate/rejected item of accepted inclusion),
 * - unaccepted-inclusion anchors (accepted/verified item of candidate/rejected inclusion),
 * - fabricated anchors, and
 * - single-field mutations of valid anchors.
 */
function buildAnchorPoolArb(state: ObserveEvidenceState): fc.Arbitrary<PassageAnchor> {
  const acceptedEntries = new Set(
    state.inclusions.filter((inc) => inc.status === 'accepted').map((inc) => inc.entryId),
  );
  const nonAcceptedEntries = new Set(
    state.inclusions.filter((inc) => inc.status !== 'accepted').map((inc) => inc.entryId),
  );

  const validAnchors: PassageAnchor[] = [];
  const invalidReviewOnAccepted: PassageAnchor[] = [];
  const validReviewOnNonAccepted: PassageAnchor[] = [];
  const otherItemAnchors: PassageAnchor[] = [];

  for (const item of state.items) {
    if (!item.anchor) continue;
    const isAcceptedInc = acceptedEntries.has(item.entryId);
    const isNonAcceptedInc = nonAcceptedEntries.has(item.entryId);
    const isCitableReview =
      item.reviewStatus === 'accepted' || item.reviewStatus === 'verified';

    if (isAcceptedInc && isCitableReview && item.anchor.libraryEntryId === item.entryId) {
      validAnchors.push(item.anchor);
    } else if (isAcceptedInc && !isCitableReview) {
      invalidReviewOnAccepted.push(item.anchor);
    } else if (isNonAcceptedInc && isCitableReview) {
      validReviewOnNonAccepted.push(item.anchor);
    } else {
      otherItemAnchors.push(item.anchor);
    }
  }

  const branches: fc.Arbitrary<PassageAnchor>[] = [fabricatedAnchorArb];
  if (validAnchors.length > 0) {
    // Weight valid anchors and mutated-valid anchors so mixed and valid-only cases occur frequently.
    branches.push(fc.constantFrom(...validAnchors));
    branches.push(fc.constantFrom(...validAnchors));
    branches.push(
      fc
        .tuple(fc.constantFrom(...validAnchors), mutationArb)
        .map(([anchor, field]) => mutateAnchor(anchor, field)),
    );
  }
  if (invalidReviewOnAccepted.length > 0) {
    branches.push(fc.constantFrom(...invalidReviewOnAccepted));
  }
  if (validReviewOnNonAccepted.length > 0) {
    branches.push(fc.constantFrom(...validReviewOnNonAccepted));
  }
  if (otherItemAnchors.length > 0) {
    branches.push(fc.constantFrom(...otherItemAnchors));
  }

  return fc.oneof(...branches);
}

const themeArb: fc.Arbitrary<ObserveThemeProposal> = fc.record(
  {
    key: fc.integer({ min: 1, max: 10 }).map((n) => `t${n}`),
    title: fc.constantFrom('Convergent efficacy', 'Methodological gap', 'Sample heterogeneity'),
    body: fc.constantFrom('Synthesized across multiple studies.', 'Requires further replication.'),
  },
  { requiredKeys: ['key', 'title'] },
);

function connectorArb(anchorArb: fc.Arbitrary<PassageAnchor>): fc.Arbitrary<ObserveConnectorProposal> {
  return fc
    .record({
      source: fc.constantFrom('card-1', 'card-2', 't1', 't2'),
      target: fc.constantFrom('card-2', 'card-3', 't1', 't2'),
      relation: fc.option(fc.constantFrom(...SAMPLE_RELATIONS), { nil: undefined }),
      hasAnchor: fc.boolean(),
    })
    .chain(({ source, target, relation, hasAnchor }) => {
      if (!hasAnchor) {
        return fc.constant<ObserveConnectorProposal>(
          relation === undefined ? { source, target } : { source, target, relation },
        );
      }
      return anchorArb.map<ObserveConnectorProposal>((anchor) =>
        relation === undefined ? { source, target, anchor } : { source, target, relation, anchor },
      );
    });
}

function observationArb(anchorArb: fc.Arbitrary<PassageAnchor>): fc.Arbitrary<ObserveItem> {
  return fc.record(
    {
      title: fc.integer({ min: 1, max: 100 }).map((n) => `Observation ${n}`),
      text: fc.constantFrom(
        'Two accepted papers report consistent positive outcomes.',
        'Studies diverge on intervention duration and sample framing.',
        'Evidence points toward an unaddressed methodological limitation.',
      ),
      citedAnchors: fc.array(anchorArb, { minLength: 1, maxLength: 6 }),
      themes: fc.array(themeArb, { minLength: 0, maxLength: 3 }),
      connectors: fc.array(connectorArb(anchorArb), { minLength: 0, maxLength: 4 }),
    },
    { requiredKeys: ['title', 'text', 'citedAnchors'] },
  );
}

const scenarioArb = evidenceStateArb.chain((evidenceState) => {
  const anchorArb = buildAnchorPoolArb(evidenceState);
  return fc
    .array(observationArb(anchorArb), { minLength: 0, maxLength: 10 })
    .map((observations) => ({ evidenceState, observations }));
});

/* -------------------------------------------------------------------------- */
/* Property 27: AI Observation citation dropping                              */
/* -------------------------------------------------------------------------- */

describe('Property 27: AI Observation citation dropping (Requirement 17.6)', () => {
  it(
    'keeps only valid citations and connectors, drops observations left with zero valid citations, and never mutates inputs',
    () => {
      fc.assert(
        fc.property(scenarioArb, ({ evidenceState, observations }) => {
          const observationsBefore = structuredClone(observations);
          const stateBefore = structuredClone(evidenceState);

          const validKeys = validObservationAnchorKeys(evidenceState);
          const expectedValidKeys = referenceValidAnchorKeys(evidenceState);
          expect(validKeys).toEqual(expectedValidKeys);

          const result = dropUncitedObservations(observations, evidenceState);

          // 1. Every surviving observation has >= 1 cited anchor, and every surviving
          //    cited anchor and connector anchor is in validObservationAnchorKeys.
          for (const obs of result) {
            expect(obs.citedAnchors.length).toBeGreaterThanOrEqual(1);
            for (const anchor of obs.citedAnchors) {
              expect(validKeys.has(anchorKey(anchor))).toBe(true);
            }
            if (obs.connectors !== undefined) {
              for (const conn of obs.connectors) {
                if (conn.anchor !== undefined) {
                  expect(validKeys.has(anchorKey(conn.anchor))).toBe(true);
                }
              }
            }
          }

          // 2. Exact survival / dropping and citation/connector filtering semantics.
          const expected: ObserveItem[] = [];
          for (const obs of observations) {
            const keptCitations = obs.citedAnchors.filter((a) => validKeys.has(anchorKey(a)));
            if (keptCitations.length === 0) continue;

            if (obs.connectors !== undefined) {
              const keptConnectors = obs.connectors.filter(
                (c) => c.anchor === undefined || validKeys.has(anchorKey(c.anchor)),
              );
              expected.push({ ...obs, citedAnchors: keptCitations, connectors: keptConnectors });
            } else {
              expected.push({ ...obs, citedAnchors: keptCitations });
            }
          }
          expect(result).toEqual(expected);

          // 3. Idempotence: filtering surviving observations again produces the exact same output.
          expect(dropUncitedObservations(result, evidenceState)).toEqual(result);

          // 4. Inputs are never mutated.
          expect(observations).toEqual(observationsBefore);
          expect(evidenceState).toEqual(stateBefore);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'drops every observation when no accepted inclusion has an accepted or verified anchored item',
    () => {
      const noValidStateArb: fc.Arbitrary<ObserveEvidenceState> = evidenceStateArb.map((state) => {
        const acceptedEntries = new Set(
          state.inclusions.filter((inc) => inc.status === 'accepted').map((inc) => inc.entryId),
        );
        return {
          inclusions: state.inclusions,
          items: state.items.map((item) => {
            if (
              acceptedEntries.has(item.entryId) &&
              (item.reviewStatus === 'accepted' || item.reviewStatus === 'verified')
            ) {
              return { ...item, reviewStatus: 'candidate' as const };
            }
            return item;
          }),
        };
      });

      const emptyValidScenarioArb = noValidStateArb.chain((evidenceState) => {
        const anchorArb = buildAnchorPoolArb(evidenceState);
        return fc
          .array(observationArb(anchorArb), { minLength: 1, maxLength: 8 })
          .map((observations) => ({ evidenceState, observations }));
      });

      fc.assert(
        fc.property(emptyValidScenarioArb, ({ evidenceState, observations }) => {
          expect(validObservationAnchorKeys(evidenceState).size).toBe(0);
          expect(dropUncitedObservations(observations, evidenceState)).toEqual([]);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'drops any observation whose only citation is a single-field mutation of a valid anchor',
    () => {
      const singleValidAnchorArb = fc.record({
        entryId: fc.constantFrom(...ENTRY_IDS),
        reviewStatus: fc.constantFrom<ReviewStatus>('accepted', 'verified'),
        mutation: mutationArb,
      }).chain(({ entryId, reviewStatus, mutation }) =>
        anchorForEntryArb(entryId).map((validAnchor) => ({
          evidenceState: {
            inclusions: [{ entryId, status: 'accepted' as const }],
            items: [{ entryId, reviewStatus, anchor: validAnchor }],
          } satisfies ObserveEvidenceState,
          validAnchor,
          mutatedAnchor: mutateAnchor(validAnchor, mutation),
        })),
      );

      fc.assert(
        fc.property(singleValidAnchorArb, ({ evidenceState, validAnchor, mutatedAnchor }) => {
          // Sanity: the mutation must actually change the canonical anchor key.
          expect(anchorKey(mutatedAnchor)).not.toBe(anchorKey(validAnchor));

          const obsWithOnlyMutated: ObserveItem = {
            title: 'Mutated citation',
            text: 'Cites a slightly altered anchor.',
            citedAnchors: [mutatedAnchor],
            connectors: [
              {
                source: 'card-1',
                target: 't1',
                relation: 'supports',
                anchor: validAnchor,
              },
            ],
          };

          // Even when a connector carries a valid anchor, an observation with zero
          // surviving `citedAnchors` must be dropped entirely.
          expect(dropUncitedObservations([obsWithOnlyMutated], evidenceState)).toEqual([]);

          // When paired with the valid anchor, only the valid anchor survives.
          const obsWithBoth: ObserveItem = {
            title: 'Mixed citations',
            text: 'Cites one valid anchor and one mutated anchor.',
            citedAnchors: [mutatedAnchor, validAnchor],
            connectors: [
              { source: 'card-1', target: 't1', relation: 'supports', anchor: mutatedAnchor },
              { source: 'card-1', target: 't2', relation: 'supports', anchor: validAnchor },
              { source: 'card-2', target: 't2', relation: 'related-to' },
            ],
          };

          const surviving = dropUncitedObservations([obsWithBoth], evidenceState);
          expect(surviving).toHaveLength(1);
          expect(surviving[0]!.citedAnchors).toEqual([validAnchor]);
          expect(surviving[0]!.connectors).toEqual([
            { source: 'card-1', target: 't2', relation: 'supports', anchor: validAnchor },
            { source: 'card-2', target: 't2', relation: 'related-to' },
          ]);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
