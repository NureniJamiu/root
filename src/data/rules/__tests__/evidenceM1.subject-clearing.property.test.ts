/**
 * Property test — Property 26: One issue per rule per subject, cleared when fixed (task 10.5).
 *
 * // Feature: evidence-library, Property 26: One issue per rule per subject, cleared when fixed
 *
 * Verifies Requirement 14.16 across all seven M1 rules:
 *   1. For any graph (including duplicate edges and multiple simultaneous
 *      violation conditions on the same card or connector), the rule engine
 *      emits at most one issue per `(ruleId, subject)` for every M1 rule.
 *   2. For each of the seven M1 rules (covering both card and connector
 *      subjects for `anchor-unresolved`), applying the targeted fix clears
 *      that exact `(ruleId, subject)` issue on the next evaluation.
 *
 * Validates: Requirements 14.16.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../anchor';
import { NODE_TYPE_IDS } from '../../model/nodeTypes';
import type { NodeTypeId } from '../../model/nodeTypes';
import type { Provenance } from '../../model/provenance';
import { RELATION_IDS } from '../../model/relations';
import type { RelationId } from '../../model/relations';
import type { GraphView, Issue, LibraryGraphView, LibraryInclusionStatus, RuleId } from '../../model/rules';
import type { Source } from '../../types';
import { runRules } from '../index';

const RUNS = { numRuns: 100 };

const M1_RULE_IDS: ReadonlySet<RuleId> = new Set<RuleId>([
  'evidence-edge-unanchored',
  'source-unresolved',
  'anchor-unresolved',
  'interpretation-underived',
  'theme-without-evidence',
  'finding-unsourced',
  'objective-without-evidence',
]);

type GraphNode = GraphView['nodes'][number];
type GraphEdge = GraphView['edges'][number];

function makeUuid(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeAnchor(libraryEntryId: string, version: number, quote = 'Quoted passage text'): PassageAnchor {
  return {
    libraryEntryId,
    version,
    page: 1,
    start: 0,
    end: Math.max(1, quote.length),
    quote,
  };
}

function researcherProv(): Provenance {
  return { origin: 'researcher', edited: false };
}

function extractedProv(anchor: PassageAnchor): Provenance {
  return {
    origin: 'extracted',
    anchor,
    extractor: { by: 'researcher' },
    edited: false,
  };
}

/**
 * Canonical subject key for an issue: connector id when `edgeIds` is non-empty,
 * otherwise the primary card id (`nodeIds[0]`).
 */
function subjectKey(issue: Issue): string {
  if (issue.edgeIds.length > 0) return `edge:${issue.edgeIds[0]}`;
  return `node:${issue.nodeIds[0]}`;
}

/** Assert every M1 rule emits at most one issue per `(ruleId, subject)`. */
function assertAtMostOnePerRulePerSubject(issues: readonly Issue[]): void {
  const seen = new Set<string>();
  for (const iss of issues) {
    if (!M1_RULE_IDS.has(iss.ruleId)) continue;
    const key = `${iss.ruleId}::${subjectKey(iss)}`;
    expect(seen.has(key), `duplicate M1 issue for ${key}`).toBe(false);
    seen.add(key);
  }
}

function countIssuesFor(issues: readonly Issue[], ruleId: RuleId, subject: string): number {
  return issues.filter((iss) => iss.ruleId === ruleId && subjectKey(iss) === subject).length;
}

function cloneLibrary(lib: LibraryGraphView): {
  inclusions: Map<string, LibraryInclusionStatus>;
  entries: Map<string, Set<number>>;
} {
  const inclusions = new Map<string, LibraryInclusionStatus>(lib.inclusions);
  const entries = new Map<string, Set<number>>();
  for (const [k, vs] of lib.entries) {
    entries.set(k, new Set<number>(vs));
  }
  return { inclusions, entries };
}

function withEdgeDirection(subject: string, object: string, reverse: boolean): { source: string; target: string } {
  return reverse ? { source: object, target: subject } : { source: subject, target: object };
}

describe('Property 26: One issue per rule per subject, cleared when fixed', () => {
  test(
    'arbitrary graphs with duplicate edges and multiple bad conditions emit at most one issue per (ruleId, subject)',
    () => {
      const entryIds = [makeUuid('e0000001', 1), makeUuid('e0000001', 2), makeUuid('e0000001', 3)];
      const inclusionStatusArb = fc.constantFrom<LibraryInclusionStatus>('candidate', 'accepted', 'rejected');
      const nodeTypeArb = fc.constantFrom<NodeTypeId>(...NODE_TYPE_IDS);
      const relationArb = fc.constantFrom<RelationId>(...RELATION_IDS);

      const graphArb: fc.Arbitrary<GraphView> = fc
        .record({
          nodeSpecs: fc.array(
            fc.record({
              type: nodeTypeArb,
              provKind: fc.constantFrom<'none' | 'researcher' | 'extracted'>('none', 'researcher', 'extracted'),
              entryChoice: fc.constantFrom<'empty' | 'ws' | 'e0' | 'e1' | 'e2' | 'missing'>(
                'empty',
                'ws',
                'e0',
                'e1',
                'e2',
                'missing',
              ),
              version: fc.integer({ min: 1, max: 3 }),
              sourceKind: fc.constantFrom<'none' | 'empty' | 'valid'>('none', 'empty', 'valid'),
            }),
            { minLength: 2, maxLength: 14 },
          ),
          edgeSpecs: fc.array(
            fc.record({
              sourceIdx: fc.nat(20),
              targetIdx: fc.nat(20),
              relationType: relationArb,
              hasAnchor: fc.boolean(),
              entryChoice: fc.constantFrom<'e0' | 'e1' | 'e2' | 'missing'>('e0', 'e1', 'e2', 'missing'),
              version: fc.integer({ min: 1, max: 3 }),
              duplicateCount: fc.integer({ min: 1, max: 3 }),
            }),
            { minLength: 0, maxLength: 20 },
          ),
          includeLibrary: fc.boolean(),
          inclusions: fc.array(fc.option(inclusionStatusArb, { nil: undefined }), { minLength: 3, maxLength: 3 }),
          entryVersions: fc.array(fc.subarray([1, 2, 3]), { minLength: 3, maxLength: 3 }),
        })
        .map(({ nodeSpecs, edgeSpecs, includeLibrary, inclusions, entryVersions }) => {
          const resolveEntryId = (choice: string): string => {
            if (choice === 'e0') return entryIds[0]!;
            if (choice === 'e1') return entryIds[1]!;
            if (choice === 'e2') return entryIds[2]!;
            if (choice === 'ws') return '   ';
            if (choice === 'missing') return makeUuid('e9999999', 99);
            return '';
          };

          const nodes: GraphNode[] = nodeSpecs.map((spec, i) => {
            const id = makeUuid('a0000000', i + 1);
            const entryId = resolveEntryId(spec.entryChoice);
            const anchorEntryId = entryId.trim().length > 0 ? entryId : makeUuid('e9999999', 98);
            const provenance: Provenance | undefined =
              spec.provKind === 'researcher'
                ? researcherProv()
                : spec.provKind === 'extracted'
                  ? extractedProv(makeAnchor(anchorEntryId, spec.version))
                  : undefined;
            const source: Source | undefined =
              spec.sourceKind === 'valid'
                ? { kind: 'article', title: `Citation ${i}` }
                : spec.sourceKind === 'empty'
                  ? { kind: 'article', title: '   ' }
                  : undefined;
            const fields =
              spec.type === 'source' && spec.entryChoice !== 'empty'
                ? { libraryEntryId: entryId }
                : {};
            return {
              id,
              type: spec.type,
              title: `Card ${i}`,
              fields,
              source,
              provenance,
            };
          });

          const edges: GraphEdge[] = [];
          let edgeCounter = 1;
          for (const spec of edgeSpecs) {
            const s = nodes[spec.sourceIdx % nodes.length]!.id;
            const t = nodes[spec.targetIdx % nodes.length]!.id;
            const anchor = spec.hasAnchor ? makeAnchor(resolveEntryId(spec.entryChoice), spec.version) : undefined;
            for (let d = 0; d < spec.duplicateCount; d += 1) {
              edges.push({
                id: makeUuid('b0000000', edgeCounter++),
                source: s,
                target: t,
                relationType: spec.relationType,
                anchor,
              });
            }
          }

          let library: LibraryGraphView | undefined;
          if (includeLibrary) {
            const incMap = new Map<string, LibraryInclusionStatus>();
            const entMap = new Map<string, Set<number>>();
            for (let i = 0; i < entryIds.length; i += 1) {
              const id = entryIds[i]!;
              const status = inclusions[i];
              if (status !== undefined) incMap.set(id, status);
              if (entryVersions[i]!.length > 0) {
                entMap.set(id, new Set(entryVersions[i]));
              }
            }
            library = { inclusions: incMap, entries: entMap };
          }

          return { nodes, edges, library };
        });

      fc.assert(
        fc.property(graphArb, (graph) => {
          const issues = runRules(graph);
          assertAtMostOnePerRulePerSubject(issues);
        }),
        RUNS,
      );
    },
    30_000,
  );

  test(
    'each of the 7 M1 rules emits one issue per violating subject and clears when its targeted fix is applied',
    () => {
      const scenarioArb = fc.record({
        // 1. evidence-edge-unanchored config
        unanchoredRel: fc.constantFrom<'supports' | 'contradicts' | 'notes-limitation'>(
          'supports',
          'contradicts',
          'notes-limitation',
        ),
        unanchoredReverse: fc.boolean(),
        unanchoredExtraNoiseEdges: fc.integer({ min: 0, max: 3 }),

        // 2. source-unresolved config (includes multiple simultaneous bad conditions)
        sourceBadMode: fc.constantFrom<
          | 'empty-id'
          | 'whitespace-id'
          | 'missing-entry'
          | 'absent-inclusion'
          | 'candidate-inclusion'
          | 'rejected-inclusion'
          | 'missing-entry-and-rejected'
        >(
          'empty-id',
          'whitespace-id',
          'missing-entry',
          'absent-inclusion',
          'candidate-inclusion',
          'rejected-inclusion',
          'missing-entry-and-rejected',
        ),

        // 3a. anchor-unresolved (card) config
        badCardType: fc.constantFrom<'finding' | 'variable' | 'interpretation'>('finding', 'variable', 'interpretation'),
        badCardMissingKind: fc.constantFrom<'entry' | 'version'>('entry', 'version'),
        badCardVersion: fc.integer({ min: 2, max: 5 }),

        // 3b. anchor-unresolved (connector) config
        badEdgeMissingKind: fc.constantFrom<'entry' | 'version'>('entry', 'version'),
        badEdgeVersion: fc.integer({ min: 2, max: 5 }),
        badEdgeReverse: fc.boolean(),

        // 4. interpretation-underived config
        interpNoiseEdges: fc.integer({ min: 0, max: 3 }),
        interpFixReverse: fc.boolean(),

        // 5. theme-without-evidence config
        themeNoiseEdges: fc.integer({ min: 0, max: 3 }),
        themeFixRel: fc.constantFrom<'supports' | 'contradicts'>('supports', 'contradicts'),
        themeFixSubject: fc.constantFrom<'source' | 'finding' | 'interpretation'>(
          'source',
          'finding',
          'interpretation',
        ),
        themeFixReverse: fc.boolean(),

        // 6. finding-unsourced config
        findingEmptySource: fc.boolean(),
        findingNoiseEdges: fc.integer({ min: 0, max: 3 }),
        findingFixMode: fc.constantFrom<'source-field' | 'extracted-from'>('source-field', 'extracted-from'),
        findingFixReverse: fc.boolean(),

        // 7. objective-without-evidence config
        framingType: fc.constantFrom<'objective' | 'research-question'>('objective', 'research-question'),
        framingNoiseEdges: fc.integer({ min: 0, max: 3 }),
        framingFixSubject: fc.constantFrom<'theme' | 'source'>('theme', 'source'),
        framingFixReverse: fc.boolean(),
      });

      fc.assert(
        fc.property(scenarioArb, (s) => {
          // Library entries
          const validEntryId = makeUuid('e0000001', 1);
          const sourceBadEntryId = makeUuid('e0000002', 2);
          const cardAnchorEntryId = makeUuid('e0000003', 3);
          const edgeAnchorEntryId = makeUuid('e0000004', 4);

          const inclusions = new Map<string, LibraryInclusionStatus>([[validEntryId, 'accepted']]);
          const entries = new Map<string, Set<number>>([[validEntryId, new Set([1])]]);

          // Configure source-unresolved library state
          if (s.sourceBadMode === 'absent-inclusion') {
            entries.set(sourceBadEntryId, new Set([1]));
          } else if (s.sourceBadMode === 'candidate-inclusion') {
            entries.set(sourceBadEntryId, new Set([1]));
            inclusions.set(sourceBadEntryId, 'candidate');
          } else if (s.sourceBadMode === 'rejected-inclusion') {
            entries.set(sourceBadEntryId, new Set([1]));
            inclusions.set(sourceBadEntryId, 'rejected');
          } else if (s.sourceBadMode === 'missing-entry-and-rejected') {
            // Entry absent AND inclusion rejected — two bad conditions on one card
            inclusions.set(sourceBadEntryId, 'rejected');
          }

          // Configure anchor-unresolved library state
          if (s.badCardMissingKind === 'version') {
            entries.set(cardAnchorEntryId, new Set([1]));
          }
          if (s.badEdgeMissingKind === 'version') {
            entries.set(edgeAnchorEntryId, new Set([1]));
          }

          const cardBadAnchor = makeAnchor(cardAnchorEntryId, s.badCardVersion, 'Card passage');
          const edgeBadAnchor = makeAnchor(edgeAnchorEntryId, s.badEdgeVersion, 'Edge passage');
          const validAnchor = makeAnchor(validEntryId, 1, 'Valid passage');

          // Node ids
          const helperSourceId = makeUuid('a0000001', 1);
          const helperThemeId = makeUuid('a0000001', 2);
          const helperFindingId = makeUuid('a0000001', 3);
          const helperInterpId = makeUuid('a0000001', 4);
          const helperConclusionId = makeUuid('a0000001', 5);
          const helperHypothesisId = makeUuid('a0000001', 6);

          const badSourceId = makeUuid('a0000002', 1);
          const badAnchorCardId = makeUuid('a0000002', 2);
          const badInterpId = makeUuid('a0000002', 3);
          const badThemeId = makeUuid('a0000002', 4);
          const badFindingId = makeUuid('a0000002', 5);
          const badFramingId = makeUuid('a0000002', 6);

          const badSourceFields: Record<string, unknown> =
            s.sourceBadMode === 'empty-id'
              ? {}
              : s.sourceBadMode === 'whitespace-id'
                ? { libraryEntryId: '   ' }
                : { libraryEntryId: sourceBadEntryId };

          const baseNodes: GraphNode[] = [
            // Helpers (clean/valid subjects used for wiring fixes and noise)
            {
              id: helperSourceId,
              type: 'source',
              title: 'Valid Source',
              fields: { libraryEntryId: validEntryId },
              provenance: researcherProv(),
            },
            {
              id: helperThemeId,
              type: 'theme',
              title: 'Helper Theme',
              provenance: researcherProv(),
            },
            {
              id: helperFindingId,
              type: 'finding',
              title: 'Helper Finding',
              source: { kind: 'article', title: 'Helper Citation' },
              provenance: researcherProv(),
            },
            {
              id: helperInterpId,
              type: 'interpretation',
              title: 'Helper Interp',
              provenance: researcherProv(),
            },
            {
              id: helperConclusionId,
              type: 'conclusion',
              title: 'Helper Conclusion',
              provenance: researcherProv(),
            },
            {
              id: helperHypothesisId,
              type: 'hypothesis',
              title: 'Helper Hypothesis',
              provenance: researcherProv(),
            },
            // Violating subjects
            {
              id: badSourceId,
              type: 'source',
              title: 'Unresolved Source',
              fields: badSourceFields,
              provenance: researcherProv(),
            },
            {
              id: badAnchorCardId,
              type: s.badCardType,
              title: 'Unresolved Anchor Card',
              provenance: extractedProv(cardBadAnchor),
            },
            {
              id: badInterpId,
              type: 'interpretation',
              title: 'Underived Interp',
              provenance: researcherProv(),
            },
            {
              id: badThemeId,
              type: 'theme',
              title: 'Unevidenced Theme',
              provenance: researcherProv(),
            },
            {
              id: badFindingId,
              type: 'finding',
              title: 'Unsourced Finding',
              source: s.findingEmptySource ? { kind: 'article', title: '   ', url: 'not-a-url' } : undefined,
              provenance: researcherProv(),
            },
            {
              id: badFramingId,
              type: s.framingType,
              title: 'Unevidenced Framing',
              provenance: researcherProv(),
            },
          ];

          const baseEdges: GraphEdge[] = [];
          let edgeSeq = 1;
          const nextEdgeId = () => makeUuid('b0000001', edgeSeq++);

          // 1. Violating edge for `evidence-edge-unanchored`
          const unanchoredEdgeId = nextEdgeId();
          const unanchoredObjectId = s.unanchoredRel === 'notes-limitation' ? helperFindingId : helperThemeId;
          baseEdges.push({
            id: unanchoredEdgeId,
            ...withEdgeDirection(helperSourceId, unanchoredObjectId, s.unanchoredReverse),
            relationType: s.unanchoredRel,
            // anchor intentionally omitted
          });
          // Add duplicate non-evidence / anchored edges between same endpoints
          for (let i = 0; i < s.unanchoredExtraNoiseEdges; i += 1) {
            baseEdges.push({
              id: nextEdgeId(),
              ...withEdgeDirection(helperSourceId, unanchoredObjectId, i % 2 === 0),
              relationType: 'related-to',
            });
          }

          // 3b. Violating edge for `anchor-unresolved` (connector)
          const badAnchorEdgeId = nextEdgeId();
          baseEdges.push({
            id: badAnchorEdgeId,
            ...withEdgeDirection(helperSourceId, helperThemeId, s.badEdgeReverse),
            relationType: 'supports',
            anchor: edgeBadAnchor,
          });

          // 4. Duplicate non-qualifying edges on `badInterpId`
          for (let i = 0; i < s.interpNoiseEdges; i += 1) {
            baseEdges.push({
              id: nextEdgeId(),
              source: badInterpId,
              target: i % 2 === 0 ? helperThemeId : helperConclusionId,
              relationType: i % 2 === 0 ? 'related-to' : 'derived-from', // derived-from -> conclusion is invalid
            });
          }

          // 5. Duplicate non-qualifying edges on `badThemeId` (`related-to` does not count)
          for (let i = 0; i < s.themeNoiseEdges; i += 1) {
            baseEdges.push({
              id: nextEdgeId(),
              source: helperSourceId,
              target: badThemeId,
              relationType: 'related-to',
            });
          }

          // 6. Duplicate non-qualifying edges on `badFindingId` (non-source + invalid relation to source)
          for (let i = 0; i < s.findingNoiseEdges; i += 1) {
            baseEdges.push({
              id: nextEdgeId(),
              source: badFindingId,
              target: i % 2 === 0 ? helperConclusionId : helperSourceId,
              relationType: 'supports', // supports(finding -> source) is invalid, ignored by orient()
            });
          }

          // 7. Duplicate non-qualifying edges on `badFramingId`
          for (let i = 0; i < s.framingNoiseEdges; i += 1) {
            baseEdges.push({
              id: nextEdgeId(),
              source: i % 2 === 0 ? helperThemeId : helperHypothesisId,
              target: badFramingId,
              relationType: i % 2 === 0 ? 'related-to' : 'addresses',
            });
          }

          const baseGraph: GraphView = {
            nodes: baseNodes,
            edges: baseEdges,
            library: { inclusions, entries },
          };

          // --- Phase 1: Verify all 7 rules fire at most once per subject ---
          const beforeIssues = runRules(baseGraph);
          assertAtMostOnePerRulePerSubject(beforeIssues);

          expect(countIssuesFor(beforeIssues, 'evidence-edge-unanchored', `edge:${unanchoredEdgeId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'source-unresolved', `node:${badSourceId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'anchor-unresolved', `node:${badAnchorCardId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'anchor-unresolved', `edge:${badAnchorEdgeId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'interpretation-underived', `node:${badInterpId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'theme-without-evidence', `node:${badThemeId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'finding-unsourced', `node:${badFindingId}`)).toBe(1);
          expect(countIssuesFor(beforeIssues, 'objective-without-evidence', `node:${badFramingId}`)).toBe(1);

          // --- Phase 2: Apply each targeted fix independently and assert that exact issue clears ---

          // Fix 1: anchor the unanchored evidence edge
          {
            const fixed: GraphView = {
              nodes: baseNodes,
              edges: baseEdges.map((e) => (e.id === unanchoredEdgeId ? { ...e, anchor: validAnchor } : e)),
              library: baseGraph.library,
            };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'evidence-edge-unanchored', `edge:${unanchoredEdgeId}`)).toBe(0);
          }

          // Fix 2: resolve the source card (valid libraryEntryId + entry exists + accepted inclusion)
          {
            const lib = cloneLibrary(baseGraph.library!);
            lib.entries.set(sourceBadEntryId, new Set([1]));
            lib.inclusions.set(sourceBadEntryId, 'accepted');
            const fixed: GraphView = {
              nodes: baseNodes.map((n) =>
                n.id === badSourceId ? { ...n, fields: { libraryEntryId: sourceBadEntryId } } : n,
              ),
              edges: baseEdges,
              library: lib,
            };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'source-unresolved', `node:${badSourceId}`)).toBe(0);
          }

          // Fix 3a: add missing entry/version for card's passage anchor
          {
            const lib = cloneLibrary(baseGraph.library!);
            const vs = lib.entries.get(cardAnchorEntryId) ?? new Set<number>();
            vs.add(s.badCardVersion);
            lib.entries.set(cardAnchorEntryId, vs);
            const fixed: GraphView = { nodes: baseNodes, edges: baseEdges, library: lib };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'anchor-unresolved', `node:${badAnchorCardId}`)).toBe(0);
          }

          // Fix 3b: add missing entry/version for connector's passage anchor
          {
            const lib = cloneLibrary(baseGraph.library!);
            const vs = lib.entries.get(edgeAnchorEntryId) ?? new Set<number>();
            vs.add(s.badEdgeVersion);
            lib.entries.set(edgeAnchorEntryId, vs);
            const fixed: GraphView = { nodes: baseNodes, edges: baseEdges, library: lib };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'anchor-unresolved', `edge:${badAnchorEdgeId}`)).toBe(0);
          }

          // Fix 4: add a `derived-from` connector from the interpretation to a finding
          {
            const fixed: GraphView = {
              nodes: baseNodes,
              edges: [
                ...baseEdges,
                {
                  id: makeUuid('b0000009', 1),
                  ...withEdgeDirection(badInterpId, helperFindingId, s.interpFixReverse),
                  relationType: 'derived-from',
                },
              ],
              library: baseGraph.library,
            };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'interpretation-underived', `node:${badInterpId}`)).toBe(0);
          }

          // Fix 5: add a `supports` or `contradicts` connector to the theme
          {
            const subjId =
              s.themeFixSubject === 'source'
                ? helperSourceId
                : s.themeFixSubject === 'finding'
                  ? helperFindingId
                  : helperInterpId;
            const fixed: GraphView = {
              nodes: baseNodes,
              edges: [
                ...baseEdges,
                {
                  id: makeUuid('b0000009', 2),
                  ...withEdgeDirection(subjId, badThemeId, s.themeFixReverse),
                  relationType: s.themeFixRel,
                  anchor: s.themeFixSubject === 'source' ? validAnchor : undefined,
                },
              ],
              library: baseGraph.library,
            };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'theme-without-evidence', `node:${badThemeId}`)).toBe(0);
          }

          // Fix 6: add a `source` citation record or `extracted-from` connector to the finding
          {
            const fixed: GraphView =
              s.findingFixMode === 'source-field'
                ? {
                    nodes: baseNodes.map((n) =>
                      n.id === badFindingId
                        ? { ...n, source: { kind: 'article' as const, title: 'Recorded Source' } }
                        : n,
                    ),
                    edges: baseEdges,
                    library: baseGraph.library,
                  }
                : {
                    nodes: baseNodes,
                    edges: [
                      ...baseEdges,
                      {
                        id: makeUuid('b0000009', 3),
                        ...withEdgeDirection(badFindingId, helperSourceId, s.findingFixReverse),
                        relationType: 'extracted-from',
                      },
                    ],
                    library: baseGraph.library,
                  };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'finding-unsourced', `node:${badFindingId}`)).toBe(0);
          }

          // Fix 7: add an `addresses` connector from a theme or source to the objective / research-question
          {
            const subjId = s.framingFixSubject === 'theme' ? helperThemeId : helperSourceId;
            const fixed: GraphView = {
              nodes: baseNodes,
              edges: [
                ...baseEdges,
                {
                  id: makeUuid('b0000009', 4),
                  ...withEdgeDirection(subjId, badFramingId, s.framingFixReverse),
                  relationType: 'addresses',
                },
              ],
              library: baseGraph.library,
            };
            const after = runRules(fixed);
            assertAtMostOnePerRulePerSubject(after);
            expect(countIssuesFor(after, 'objective-without-evidence', `node:${badFramingId}`)).toBe(0);
          }
        }),
        RUNS,
      );
    },
    30_000,
  );
});
