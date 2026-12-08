/**
 * Property 25: M0 canvases raise no M1 badges and the same M0 issues.
 *
 * Validates: Requirements 14.13
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { arbRichCanvas, toV2 } from '../../__tests__/arbitraries';
import type { NodeTypeId } from '../../model/nodeTypes';
import type { RelationId } from '../../model/relations';
import {
  OBSERVATION_ONLY_RULES,
  type GraphView,
  type LibraryGraphView,
  type LibraryInclusionStatus,
  type Rule,
  type RuleId,
} from '../../model/rules';
import { migrateCanvas } from '../../schema';
import type { Canvas } from '../../types';
import { conclusionOpenQuestion, conclusionUnbacked, findingDangling } from '../evidence';
import { hypothesisWithoutVariable, objectiveOffProblem, objectiveWithoutRq, rqWithoutObjective } from '../framing';
import { issuesByNode, runRules } from '../index';
import { relationInvalid } from '../relations';

/** The nine M0 node types (General + Problem framing; excludes M1 Evidence types). */
const M0_NODE_TYPES: readonly NodeTypeId[] = [
  'topic',
  'question',
  'finding',
  'conclusion',
  'problem',
  'objective',
  'research-question',
  'hypothesis',
  'variable',
];

/** The seven M0 relations (excludes M1 `notes-limitation`, `derived-from`, `extracted-from`). */
const M0_RELATIONS: readonly RelationId[] = [
  'related-to',
  'addresses',
  'refines',
  'involves',
  'answers',
  'supports',
  'contradicts',
];

/** The eight M0 rules, in the same order they appear in `RULES`. */
const M0_RULES: readonly Rule[] = [
  conclusionUnbacked,
  conclusionOpenQuestion,
  findingDangling,
  rqWithoutObjective,
  objectiveWithoutRq,
  objectiveOffProblem,
  hypothesisWithoutVariable,
  relationInvalid,
];

const M0_RULE_IDS: ReadonlySet<RuleId> = new Set(M0_RULES.map((r) => r.id));

const arbM0NodeType = fc.constantFrom<NodeTypeId>(...M0_NODE_TYPES);
const arbM0Relation = fc.constantFrom<RelationId>(...M0_RELATIONS);

const arbM0Fields = (type: NodeTypeId): fc.Arbitrary<Record<string, unknown>> => {
  switch (type) {
    case 'objective':
      return fc.record({ scope: fc.constantFrom('general', 'specific') }, { requiredKeys: [] });
    case 'hypothesis':
      return fc.record(
        {
          form: fc.constantFrom('null', 'alternative'),
          direction: fc.constantFrom('directional', 'non-directional'),
        },
        { requiredKeys: [] },
      );
    case 'variable':
      return fc.record(
        {
          role: fc.constantFrom('independent', 'dependent', 'control', 'moderator', 'mediator', 'other'),
          measurementLevel: fc.constantFrom('nominal', 'ordinal', 'interval', 'ratio'),
        },
        { requiredKeys: [] },
      );
    default:
      return fc.constant({});
  }
};

/**
 * Generates an M0 canvas: schema v2 migrated to v3, containing only M0 node
 * types, M0 relations, M0 provenance (no `extracted`), no `libraryEntryId`,
 * and no connector `anchor`.
 */
const arbM0Canvas: fc.Arbitrary<Canvas> = arbRichCanvas.chain((base) =>
  fc
    .record({
      nodeSpecs: fc.array(
        arbM0NodeType.chain((type) => arbM0Fields(type).map((fields) => ({ type, fields }))),
        { minLength: base.nodes.length, maxLength: base.nodes.length },
      ),
      relations: fc.array(arbM0Relation, { minLength: base.edges.length, maxLength: base.edges.length }),
    })
    .map(({ nodeSpecs, relations }): Canvas => {
      const m0: Canvas = {
        ...base,
        nodes: base.nodes.map((n, i) => {
          const spec = nodeSpecs[i]!;
          return {
            ...n,
            type: spec.type,
            fields: spec.fields,
          };
        }),
        edges: base.edges.map((e, i) => {
          const { anchor: _anchor, ...rest } = e;
          return {
            ...rest,
            relationType: relations[i]!,
          };
        }),
      };
      // Pass through v2→v3 migration so the canvas mirrors a migrated M0 canvas.
      return migrateCanvas(toV2(m0)) as Canvas;
    }),
);

const arbInclusionStatus: fc.Arbitrary<LibraryInclusionStatus> = fc.constantFrom(
  'candidate',
  'accepted',
  'rejected',
);

const arbLibraryGraphView: fc.Arbitrary<LibraryGraphView> = fc
  .array(
    fc.record({
      entryId: fc.uuid(),
      versions: fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 0, maxLength: 3 }),
      inclusion: fc.option(arbInclusionStatus, { nil: undefined }),
    }),
    { minLength: 0, maxLength: 6 },
  )
  .map((rows): LibraryGraphView => {
    const entries = new Map<string, ReadonlySet<number>>();
    const inclusions = new Map<string, LibraryInclusionStatus>();
    for (const row of rows) {
      entries.set(row.entryId, new Set(row.versions));
      if (row.inclusion !== undefined) {
        inclusions.set(row.entryId, row.inclusion);
      }
    }
    return { entries, inclusions };
  });

function assertM0Compatibility(graph: GraphView): void {
  const allIssues = runRules(graph);
  const badgeIssues = allIssues.filter((i) => !OBSERVATION_ONLY_RULES.has(i.ruleId));
  const m0Issues = M0_RULES.flatMap((rule) => rule.run(graph));

  // 1. Zero M1 badge issues are raised (every non-observation-only issue is an M0 rule).
  for (const issue of badgeIssues) {
    expect(M0_RULE_IDS.has(issue.ruleId)).toBe(true);
  }

  // 2. The M0 issue set (and the entire badge issue set) matches running only the M0 rules.
  expect(badgeIssues).toEqual(m0Issues);
  expect(allIssues.filter((i) => M0_RULE_IDS.has(i.ruleId))).toEqual(m0Issues);

  // Per-node badge view also contains no M1 badge issues.
  for (const nodeIssues of issuesByNode(graph).values()) {
    for (const issue of nodeIssues) {
      if (!OBSERVATION_ONLY_RULES.has(issue.ruleId)) {
        expect(M0_RULE_IDS.has(issue.ruleId)).toBe(true);
      }
    }
  }
}

describe('M1 rules M0 canvas compatibility (Property 25)', () => {
  // Feature: evidence-library, Property 25: M0 canvases raise no M1 badges and the same M0 issues
  test(
    'M0 canvases without a library map raise no M1 badges and the exact same M0 issues',
    () => {
      fc.assert(
        fc.property(arbM0Canvas, (canvas) => {
          assertM0Compatibility(canvas);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  // Feature: evidence-library, Property 25: M0 canvases raise no M1 badges and the same M0 issues
  test(
    'M0 canvases with a library map still raise no M1 badges and the exact same M0 issues',
    () => {
      fc.assert(
        fc.property(arbM0Canvas, arbLibraryGraphView, (canvas, library) => {
          const graph: GraphView = {
            nodes: canvas.nodes,
            edges: canvas.edges,
            library,
          };
          assertM0Compatibility(graph);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
