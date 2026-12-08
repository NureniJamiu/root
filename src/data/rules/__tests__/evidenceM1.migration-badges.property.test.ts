/**
 * Property 33: Migration preserves issues and keeps the two rules off badges.
 *
 * // Feature: evidence-library, Property 33: Migration preserves issues and keeps the two rules off badges
 *
 * For any canvas with a schema version below 3 (legacy `parentId`, v1, or v2),
 * migrating to v3 via `migrateCanvas` preserves the exact `runRules` issue set
 * (matched on `ruleId`, `ruleVersion`, `nodeIds`, `edgeIds`), both with and
 * without a `LibraryGraphView`, and neither `badgeIssuesByNode` nor
 * `badgeIssuesByEdge` ever includes `finding-unsourced`,
 * `objective-without-evidence`, or any other rule in `OBSERVATION_ONLY_RULES`.
 *
 * Validates: Requirements 19.8
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { arbCanvas, arbRichCanvas, toV1, toV2 } from '../../__tests__/arbitraries';
import type { NodeTypeId } from '../../model/nodeTypes';
import type { RelationId } from '../../model/relations';
import {
  OBSERVATION_ONLY_RULES,
  type GraphView,
  type Issue,
  type LibraryGraphView,
  type LibraryInclusionStatus,
  type RuleId,
} from '../../model/rules';
import { CANVAS_SCHEMA_VERSION, canvasSchema, migrateCanvas, migrateLegacyCanvas } from '../../schema';
import type { Canvas } from '../../types';
import { badgeIssuesByEdge, badgeIssuesByNode, graphWithLibrary, runRules } from '../index';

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
 * Convert a v1-shaped canvas into a legacy `parentId` canvas (no `edges` array,
 * no `schemaVersion`, at most one parent per node).
 */
function toLegacy(c: Canvas): Record<string, unknown> {
  const v1 = toV1(c) as Record<string, unknown> & {
    nodes: Record<string, unknown>[];
    edges: Array<{
      source: string;
      target: string;
      sourceSide: string;
      targetSide: string;
      sourcePinned: boolean;
      targetPinned: boolean;
    }>;
  };
  const incomingByTarget = new Map<string, (typeof v1.edges)[number]>();
  for (const e of v1.edges) {
    if (!incomingByTarget.has(e.target)) {
      incomingByTarget.set(e.target, e);
    }
  }
  const { edges: _edges, ...rest } = v1;
  return {
    ...rest,
    nodes: v1.nodes.map((node) => {
      const parentEdge = incomingByTarget.get(node.id as string);
      if (!parentEdge) {
        return { ...node, parentId: null };
      }
      return {
        ...node,
        parentId: parentEdge.source,
        sourceSide: parentEdge.sourceSide,
        targetSide: parentEdge.targetSide,
        sourcePinned: parentEdge.sourcePinned,
        targetPinned: parentEdge.targetPinned,
      };
    }),
  };
}

/**
 * A pre-v3 canvas along with its raw stored form and the pre-v3 `GraphView`
 * that represents it before migration to v3.
 */
interface PreV3Case {
  readonly kind: 'legacy' | 'v1' | 'v2';
  readonly raw: Record<string, unknown>;
  readonly preV3Graph: GraphView;
}

const arbLegacyCase: fc.Arbitrary<PreV3Case> = arbCanvas.map((c) => {
  const raw = toLegacy(c);
  // Resolve legacy `parentId` links into edges so `runRules` can inspect the pre-v3 graph.
  const preV3Graph = migrateLegacyCanvas(raw) as unknown as GraphView;
  return { kind: 'legacy', raw, preV3Graph };
});

const arbV1Case: fc.Arbitrary<PreV3Case> = arbCanvas.map((c) => {
  const raw = toV1(c);
  return { kind: 'v1', raw, preV3Graph: raw as unknown as GraphView };
});

/**
 * A schema v2 (M0) canvas covering all nine M0 node types, M0 fields, M0
 * relations, and M0 provenance (including `researcher` on `objective` and
 * `research-question` nodes so `objective-without-evidence` fires alongside
 * `finding-unsourced`).
 */
const arbV2Case: fc.Arbitrary<PreV3Case> = arbRichCanvas.chain((base) =>
  fc
    .record({
      nodeSpecs: fc.array(
        arbM0NodeType.chain((type) => arbM0Fields(type).map((fields) => ({ type, fields }))),
        { minLength: base.nodes.length, maxLength: base.nodes.length },
      ),
      relations: fc.array(arbM0Relation, { minLength: base.edges.length, maxLength: base.edges.length }),
    })
    .map(({ nodeSpecs, relations }): PreV3Case => {
      const v2Canvas: Canvas = {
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
      const raw = toV2(v2Canvas);
      return { kind: 'v2', raw, preV3Graph: raw as unknown as GraphView };
    }),
);

const arbPreV3Case: fc.Arbitrary<PreV3Case> = fc.oneof(arbLegacyCase, arbV1Case, arbV2Case);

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

interface IssueSignature {
  readonly ruleId: RuleId;
  readonly ruleVersion: number;
  readonly nodeIds: readonly string[];
  readonly edgeIds: readonly string[];
}

function signatureOf(issue: Issue): IssueSignature {
  return {
    ruleId: issue.ruleId,
    ruleVersion: issue.ruleVersion,
    nodeIds: [...issue.nodeIds],
    edgeIds: [...issue.edgeIds],
  };
}

function sortSignatures(sigs: readonly IssueSignature[]): IssueSignature[] {
  return [...sigs].sort((a, b) =>
    `${a.ruleId}|${a.ruleVersion}|${a.nodeIds.join(',')}|${a.edgeIds.join(',')}`.localeCompare(
      `${b.ruleId}|${b.ruleVersion}|${b.nodeIds.join(',')}|${b.edgeIds.join(',')}`,
    ),
  );
}

function assertNoObservationOnlyBadges(graph: GraphView): void {
  for (const issues of badgeIssuesByNode(graph).values()) {
    for (const issue of issues) {
      expect(issue.ruleId).not.toBe('finding-unsourced');
      expect(issue.ruleId).not.toBe('objective-without-evidence');
      expect(OBSERVATION_ONLY_RULES.has(issue.ruleId)).toBe(false);
    }
  }
  for (const issues of badgeIssuesByEdge(graph).values()) {
    for (const issue of issues) {
      expect(issue.ruleId).not.toBe('finding-unsourced');
      expect(issue.ruleId).not.toBe('objective-without-evidence');
      expect(OBSERVATION_ONLY_RULES.has(issue.ruleId)).toBe(false);
    }
  }
}

describe('Property 33: Migration preserves issues and keeps the two rules off badges', () => {
  // Feature: evidence-library, Property 33: Migration preserves issues and keeps the two rules off badges
  test(
    'legacy, v1, and v2 canvases keep identical rule issue sets after migrateCanvas (without and with library) and exclude observation-only rules from badges',
    () => {
      fc.assert(
        fc.property(arbPreV3Case, arbLibraryGraphView, ({ raw, preV3Graph }, library) => {
          const migrated = migrateCanvas(raw) as Canvas;
          expect(migrated.schemaVersion).toBe(CANVAS_SCHEMA_VERSION);
          expect(canvasSchema.safeParse(raw).success).toBe(true);

          // 1. Equal issue sets without a library map.
          const beforeIssues = runRules(preV3Graph);
          const afterIssues = runRules(migrated);
          expect(sortSignatures(afterIssues.map(signatureOf))).toEqual(
            sortSignatures(beforeIssues.map(signatureOf)),
          );

          // 2. Equal issue sets with a library map attached via graphWithLibrary.
          const beforeWithLib = graphWithLibrary(preV3Graph, library);
          const afterWithLib = graphWithLibrary(migrated, library);
          const beforeLibIssues = runRules(beforeWithLib);
          const afterLibIssues = runRules(afterWithLib);
          expect(sortSignatures(afterLibIssues.map(signatureOf))).toEqual(
            sortSignatures(beforeLibIssues.map(signatureOf)),
          );

          // 3. Observation-only rules never appear on card or connector badges.
          assertNoObservationOnlyBadges(preV3Graph);
          assertNoObservationOnlyBadges(migrated);
          assertNoObservationOnlyBadges(beforeWithLib);
          assertNoObservationOnlyBadges(afterWithLib);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  // Feature: evidence-library, Property 33: Migration preserves issues and keeps the two rules off badges
  test(
    'v2 canvases that actively trigger finding-unsourced and objective-without-evidence preserve those issues in runRules while keeping them off all badges',
    () => {
      const arbTriggeringV2 = arbV2Case.filter(({ preV3Graph }) => preV3Graph.nodes.length >= 2).map(({ raw }) => {
        const nodes = (raw.nodes as Array<Record<string, unknown>>).map((n, idx) => {
          if (idx === 0) {
            const { source: _s, ...rest } = n;
            return {
              ...rest,
              type: 'finding',
              fields: {},
              provenance: { origin: 'researcher', edited: false },
            };
          }
          if (idx === 1) {
            return {
              ...n,
              type: 'objective',
              fields: {},
              provenance: { origin: 'researcher', edited: false },
            };
          }
          return n;
        });
        return { ...raw, nodes };
      });

      fc.assert(
        fc.property(arbTriggeringV2, arbLibraryGraphView, (rawV2, library) => {
          const preV3 = rawV2 as unknown as GraphView;
          const migrated = migrateCanvas(rawV2) as Canvas;

          const beforeIssues = runRules(preV3);
          const afterIssues = runRules(migrated);

          // Both observation-only rules actually fire in runRules (non-vacuous check).
          expect(afterIssues.some((i) => i.ruleId === 'finding-unsourced')).toBe(true);
          expect(afterIssues.some((i) => i.ruleId === 'objective-without-evidence')).toBe(true);

          // Issue sets are identical before and after migration (with and without library).
          expect(sortSignatures(afterIssues.map(signatureOf))).toEqual(
            sortSignatures(beforeIssues.map(signatureOf)),
          );
          expect(sortSignatures(runRules(graphWithLibrary(migrated, library)).map(signatureOf))).toEqual(
            sortSignatures(runRules(graphWithLibrary(preV3, library)).map(signatureOf)),
          );

          // Neither rule ever appears in badgeIssuesByNode or badgeIssuesByEdge.
          assertNoObservationOnlyBadges(migrated);
          assertNoObservationOnlyBadges(graphWithLibrary(migrated, library));
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
