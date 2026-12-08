// Feature: evidence-library, Property 24: Rule-engine parity across callers

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { PassageAnchor } from '../../anchor';
import type { NodeTypeId } from '../../model/nodeTypes';
import type { Provenance } from '../../model/provenance';
import { RELATIONS } from '../../model/relations';
import type { RelationId } from '../../model/relations';
import type { GraphView, Issue, LibraryGraphView, LibraryInclusionStatus, RuleId } from '../../model/rules';
import { issuesByNode, runRules } from '..';
import { ruleIssues } from '../../../lib/ai/features';

/** Server gap-check cap per rule (mirrors `RULE_ISSUES_PER_RULE_MAX` in `src/lib/ai/features.ts`). */
const SERVER_PER_RULE_CAP = 8;

const NODE_TYPES: readonly NodeTypeId[] = [
  'source',
  'theme',
  'interpretation',
  'finding',
  'objective',
  'research-question',
  'conclusion',
  'question',
  'variable',
  'problem',
  'hypothesis',
  'topic',
];

const ALL_RELATIONS: readonly RelationId[] = Object.keys(RELATIONS) as RelationId[];
const INCLUSION_STATUSES: readonly LibraryInclusionStatus[] = ['candidate', 'accepted', 'rejected'];

const ENTRY_POOL: readonly string[] = [
  '11111111-1111-4111-8111-000000000001',
  '11111111-1111-4111-8111-000000000002',
  '11111111-1111-4111-8111-000000000003',
  '11111111-1111-4111-8111-000000000004',
  '11111111-1111-4111-8111-000000000005',
];

const DELETED_ENTRY_ID = '99999999-9999-4999-8999-000000000099';

function makeNodeId(index: number): string {
  return `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function makeEdgeId(index: number): string {
  return `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

const arbAnchor: fc.Arbitrary<PassageAnchor> = fc.record({
  libraryEntryId: fc.constantFrom(...ENTRY_POOL, DELETED_ENTRY_ID),
  version: fc.integer({ min: 1, max: 3 }),
  page: fc.integer({ min: 1, max: 10 }),
  start: fc.integer({ min: 0, max: 100 }),
  end: fc.integer({ min: 101, max: 200 }),
  quote: fc.constantFrom('Quoted passage.', 'Another finding from the text.'),
});

const arbProvenance: fc.Arbitrary<Provenance | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant<Provenance>({ origin: 'researcher', edited: false }),
  fc.constant<Provenance>({
    origin: 'ai',
    ai: { feature: 'ai.map', model: 'test-model', acceptedAt: '2025-01-01T00:00:00.000Z' },
    edited: false,
  }),
  arbAnchor.map<Provenance>((anchor) => ({
    origin: 'extracted',
    anchor,
    extractor: { by: 'researcher' },
    edited: false,
  })),
);

const arbLibrary: fc.Arbitrary<LibraryGraphView> = fc
  .tuple(
    // Which entries exist in the library and which Paper_Text versions each holds.
    fc.array(
      fc.tuple(
        fc.boolean(),
        fc.uniqueArray(fc.integer({ min: 1, max: 3 }), { minLength: 0, maxLength: 3 }),
      ),
      { minLength: ENTRY_POOL.length, maxLength: ENTRY_POOL.length },
    ),
    // Project inclusion status (or absent) for each entry.
    fc.array(fc.option(fc.constantFrom(...INCLUSION_STATUSES), { nil: undefined }), {
      minLength: ENTRY_POOL.length,
      maxLength: ENTRY_POOL.length,
    }),
  )
  .map(([entrySpecs, inclusionSpecs]) => {
    const entries = new Map<string, ReadonlySet<number>>();
    const inclusions = new Map<string, LibraryInclusionStatus>();
    for (let i = 0; i < ENTRY_POOL.length; i++) {
      const id = ENTRY_POOL[i]!;
      const [exists, versions] = entrySpecs[i]!;
      if (exists) entries.set(id, new Set(versions));
      const status = inclusionSpecs[i];
      if (status !== undefined) inclusions.set(id, status);
    }
    return { inclusions, entries };
  });

function arbGraphViewWithLibrary(opts: { maxNodes: number; maxEdges: number }): fc.Arbitrary<GraphView> {
  return fc
    .tuple(
      arbLibrary,
      fc.array(
        fc.record({
          type: fc.constantFrom(...NODE_TYPES),
          title: fc.constantFrom('Card title', 'Evidence claim', ''),
          libraryEntryChoice: fc.constantFrom(...ENTRY_POOL, DELETED_ENTRY_ID, '', undefined),
          hasSourceCitation: fc.boolean(),
          provenance: arbProvenance,
        }),
        { minLength: 1, maxLength: opts.maxNodes },
      ),
    )
    .chain(([library, nodeSpecs]) => {
      const nodeCount = nodeSpecs.length;
      const nodes: GraphView['nodes'] = nodeSpecs.map((spec, i) => ({
        id: makeNodeId(i),
        type: spec.type,
        title: spec.title,
        fields:
          spec.type === 'source' && spec.libraryEntryChoice !== undefined
            ? { libraryEntryId: spec.libraryEntryChoice }
            : {},
        source: spec.type === 'finding' && spec.hasSourceCitation ? { kind: 'article' as const, title: 'Cited study' } : undefined,
        provenance: spec.provenance,
      }));

      const arbEdges = fc.array(
        fc.record({
          sourceIdx: fc.integer({ min: 0, max: nodeCount - 1 }),
          targetIdx: fc.integer({ min: 0, max: nodeCount - 1 }),
          relationType: fc.constantFrom(...ALL_RELATIONS),
          anchor: fc.option(arbAnchor, { nil: undefined }),
        }),
        { minLength: 0, maxLength: opts.maxEdges },
      );

      return arbEdges.map((edgeSpecs): GraphView => {
        const edges: GraphView['edges'] = edgeSpecs
          .filter((e) => e.sourceIdx !== e.targetIdx)
          .map((e, i) => ({
            id: makeEdgeId(i),
            source: makeNodeId(e.sourceIdx),
            target: makeNodeId(e.targetIdx),
            relationType: e.relationType,
            anchor: e.anchor,
          }));
        return { nodes, edges, library };
      });
    });
}

/** Deep-clone a GraphView into fresh object/Map/Set identities so WeakMap caching is bypassed. */
function cloneGraphView(g: GraphView, opts: { omitEdgeIds?: boolean } = {}): GraphView {
  return {
    nodes: g.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      fields: n.fields !== undefined ? { ...n.fields } : undefined,
      source: n.source !== undefined ? { ...n.source } : undefined,
      provenance:
        n.provenance === undefined
          ? undefined
          : n.provenance.origin === 'extracted'
            ? { ...n.provenance, anchor: { ...n.provenance.anchor } }
            : { ...n.provenance },
    })),
    edges: g.edges.map((e) => ({
      ...(opts.omitEdgeIds ? {} : { id: e.id }),
      source: e.source,
      target: e.target,
      relationType: e.relationType,
      anchor: e.anchor !== undefined ? { ...e.anchor } : undefined,
    })),
    library:
      g.library === undefined
        ? undefined
        : {
            inclusions: new Map(g.library.inclusions),
            entries: new Map([...g.library.entries].map(([id, versions]) => [id, new Set(versions)])),
          },
  };
}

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

function capPerRule(issues: readonly Issue[], maxPerRule: number): Issue[] {
  const counts = new Map<RuleId, number>();
  return issues.filter((issue) => {
    const next = (counts.get(issue.ruleId) ?? 0) + 1;
    counts.set(issue.ruleId, next);
    return next <= maxPerRule;
  });
}

describe('Property 24: Rule-engine parity across callers', () => {
  it(
    'produces identical issue sets (ruleId, ruleVersion, nodeIds, edgeIds) across independent client and server invocations',
    () => {
      fc.assert(
        fc.property(arbGraphViewWithLibrary({ maxNodes: 14, maxEdges: 24 }), (graph) => {
          const clientGraph = cloneGraphView(graph);
          const serverGraph = cloneGraphView(graph);

          // Snapshot library maps to verify pure evaluation does not mutate them.
          const inclusionsBefore = [...(clientGraph.library?.inclusions.entries() ?? [])];
          const entriesBefore = [...(clientGraph.library?.entries.entries() ?? [])].map(([k, v]) => [k, [...v]]);

          // Client badge path: runRules + issuesByNode.
          const clientIssues = runRules(clientGraph);
          const groupedClientIssues = [...issuesByNode(clientGraph).values()].flat();

          // Independent invocation on a separate GraphView clone (bypasses WeakMap cache).
          const independentIssues = runRules(serverGraph);

          expect(independentIssues.map(signatureOf)).toEqual(clientIssues.map(signatureOf));
          expect(sortSignatures(groupedClientIssues.map(signatureOf))).toEqual(
            sortSignatures(clientIssues.map(signatureOf)),
          );

          // Server gap-check path: ruleIssues(serverGraph) (capped at 8 issues per rule).
          const serverReview = ruleIssues(serverGraph);
          const cappedClient = capPerRule(clientIssues, SERVER_PER_RULE_CAP);

          expect(
            serverReview.map((r) => ({
              ruleId: r.ruleId,
              ruleVersion: r.ruleVersion,
              nodeIds: r.sources.map((s) => (s.kind === 'idea' ? s.ideaId : '')),
            })),
          ).toEqual(
            cappedClient.map((i) => ({
              ruleId: i.ruleId,
              ruleVersion: i.ruleVersion,
              nodeIds: [...i.nodeIds],
            })),
          );

          // Library maps are untouched by rule evaluation.
          expect([...(clientGraph.library?.inclusions.entries() ?? [])]).toEqual(inclusionsBefore);
          expect([...(clientGraph.library?.entries.entries() ?? [])].map(([k, v]) => [k, [...v]])).toEqual(
            entriesBefore,
          );
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'matches 1-to-1 with server gap-check when no rule exceeds the per-rule cap and agrees when edge ids are omitted',
    () => {
      fc.assert(
        fc.property(arbGraphViewWithLibrary({ maxNodes: 4, maxEdges: 4 }), (graph) => {
          const withIds = cloneGraphView(graph);
          const withoutEdgeIds = cloneGraphView(graph, { omitEdgeIds: true });

          const clientIssues = runRules(withIds);
          const promptIssues = runRules(withoutEdgeIds);
          const serverReview = ruleIssues(cloneGraphView(graph));

          // With at most 4 nodes and 4 edges (4 + 4 = 8), even rules that inspect both
          // nodes and edges (e.g. stale-anchor, excluded-source-citation) cannot exceed
          // the 8-per-rule cap.
          expect(
            serverReview.map((r) => ({
              ruleId: r.ruleId,
              ruleVersion: r.ruleVersion,
              nodeIds: r.sources.map((s) => (s.kind === 'idea' ? s.ideaId : '')),
            })),
          ).toEqual(
            clientIssues.map((i) => ({
              ruleId: i.ruleId,
              ruleVersion: i.ruleVersion,
              nodeIds: [...i.nodeIds],
            })),
          );

          // Prompt-style GraphView (without edge ids) still matches on ruleId, ruleVersion, nodeIds.
          expect(
            promptIssues.map((i) => ({
              ruleId: i.ruleId,
              ruleVersion: i.ruleVersion,
              nodeIds: [...i.nodeIds],
            })),
          ).toEqual(
            clientIssues.map((i) => ({
              ruleId: i.ruleId,
              ruleVersion: i.ruleVersion,
              nodeIds: [...i.nodeIds],
            })),
          );
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
