/**
 * M3 deterministic interpretation-loop rules (`product-decisions.md` §8c, §10b,
 * §0.2):
 *   - `finding-uncompared`: a researcher-originated finding has no comparison
 *     (`consistent-with`, `conflicts-with`, `supports`, `contradicts`) to a
 *     library source or extracted finding (directly or via an `interpretation`).
 *   - `hypothesis-untested`: a hypothesis has no `supports` or `contradicts`
 *     connector from any finding once the project has researcher findings.
 *   - `conclusion-ignores-conflict`: a conclusion is backed by a finding that
 *     conflicts with literature, with no `interpretation` derived from that
 *     finding to address the tension.
 *
 * All three live in `OBSERVATION_ONLY_RULES` so legacy M0/M1 canvases raise no
 * unexpected card badges and each rule is gated against empty/legacy contexts.
 */

import { orient } from '../model/relations';
import type { RelationId } from '../model/relations';
import type { GraphView, Issue, Rule, RuleId } from '../model/rules';
import type { UUID } from '../types';
import { indexGraph, relationOf } from './graph';
import type { GraphIndex } from './graph';

type GraphNode = GraphView['nodes'][number];

const COMPARISON_RELATIONS: ReadonlySet<RelationId> = new Set<RelationId>([
  'consistent-with',
  'conflicts-with',
  'supports',
  'contradicts',
]);

const CONFLICT_RELATIONS: ReadonlySet<RelationId> = new Set<RelationId>([
  'conflicts-with',
  'contradicts',
]);

function issue(
  rule: { readonly id: RuleId; readonly version: number },
  nodeIds: readonly UUID[],
  label: string,
  hint: string,
): Issue {
  return { ruleId: rule.id, ruleVersion: rule.version, nodeIds, edgeIds: [], label, hint };
}

function isExtractedOrFromSource(node: GraphNode, idx: GraphIndex): boolean {
  if (node.provenance?.origin === 'extracted') return true;
  return idx.objectsOf(node.id, 'extracted-from').some((o) => idx.typeOf(o) === 'source');
}

/** True when `node` is a researcher-originated `finding` (not extracted from a library source). */
export function isResearcherFinding(node: GraphNode, idx: GraphIndex): boolean {
  return node.type === 'finding' && !isExtractedOrFromSource(node, idx);
}

/** True when `node` represents external literature (`source` card or extracted `finding`). */
export function isLiteratureNode(node: GraphNode, idx: GraphIndex): boolean {
  if (node.type === 'source') return true;
  return node.type === 'finding' && isExtractedOrFromSource(node, idx);
}

function hasComparisonToLiterature(
  g: GraphView,
  idx: GraphIndex,
  litIds: ReadonlySet<UUID>,
  relations: ReadonlySet<RelationId>,
): ReadonlySet<UUID> {
  const connected = new Set<UUID>();
  for (const e of g.edges) {
    const rel = relationOf(e);
    if (!relations.has(rel)) continue;
    const o = orient({ source: e.source, target: e.target, relationType: rel }, idx.typeOf);
    if (o === null) continue;
    if (litIds.has(o.object)) connected.add(o.subject);
    if (litIds.has(o.subject)) connected.add(o.object);
  }
  return connected;
}

function hasAcceptedLibraryInclusion(g: GraphView): boolean {
  if (!g.library) return false;
  for (const status of g.library.inclusions.values()) {
    if (status === 'accepted') return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* 1. finding-uncompared                                                      */
/* -------------------------------------------------------------------------- */

const FINDING_UNCOMPARED = { id: 'finding-uncompared', version: 1 } as const;

export const findingUncompared: Rule = {
  ...FINDING_UNCOMPARED,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    const litIds = new Set<UUID>();
    const researcherFindings: GraphNode[] = [];
    for (const n of g.nodes) {
      if (isLiteratureNode(n, idx)) litIds.add(n.id);
      if (isResearcherFinding(n, idx)) researcherFindings.push(n);
    }

    if (researcherFindings.length === 0) return [];
    if (litIds.size === 0 && !hasAcceptedLibraryInclusion(g)) return [];

    const linkedToLit = hasComparisonToLiterature(g, idx, litIds, COMPARISON_RELATIONS);
    const comparedViaInterpretation = new Set<UUID>();
    for (const n of g.nodes) {
      if (n.type !== 'interpretation' || !linkedToLit.has(n.id)) continue;
      for (const fId of idx.objectsOf(n.id, 'derived-from')) {
        comparedViaInterpretation.add(fId);
      }
    }

    return researcherFindings
      .filter((f) => !linkedToLit.has(f.id) && !comparedViaInterpretation.has(f.id))
      .map((f) =>
        issue(
          FINDING_UNCOMPARED,
          [f.id],
          'Not compared with literature',
          'This finding has not been linked to accepted literature yet. Compare it using consistent with or conflicts with.',
        ),
      );
  },
};

/* -------------------------------------------------------------------------- */
/* 2. hypothesis-untested                                                     */
/* -------------------------------------------------------------------------- */

const HYPOTHESIS_UNTESTED = { id: 'hypothesis-untested', version: 1 } as const;

export const hypothesisUntested: Rule = {
  ...HYPOTHESIS_UNTESTED,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    const hasResearcherFinding = g.nodes.some((n) => isResearcherFinding(n, idx));
    if (!hasResearcherFinding) return [];

    return g.nodes
      .filter((n) => n.type === 'hypothesis')
      .filter((h) => {
        const supported = idx.subjectsOf(h.id, 'supports').some((id) => idx.typeOf(id) === 'finding');
        const contradicted = idx.subjectsOf(h.id, 'contradicts').some((id) => idx.typeOf(id) === 'finding');
        return !supported && !contradicted;
      })
      .map((h) =>
        issue(
          HYPOTHESIS_UNTESTED,
          [h.id],
          'Untested hypothesis',
          'Your project has findings, but none are linked as supporting or contradicting this hypothesis yet.',
        ),
      );
  },
};

/* -------------------------------------------------------------------------- */
/* 3. conclusion-ignores-conflict                                             */
/* -------------------------------------------------------------------------- */

const CONCLUSION_IGNORES_CONFLICT = { id: 'conclusion-ignores-conflict', version: 1 } as const;

export const conclusionIgnoresConflict: Rule = {
  ...CONCLUSION_IGNORES_CONFLICT,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    const litIds = new Set<UUID>();
    for (const n of g.nodes) {
      if (isLiteratureNode(n, idx)) litIds.add(n.id);
    }
    if (litIds.size === 0) return [];

    const conflictedByLit = hasComparisonToLiterature(g, idx, litIds, CONFLICT_RELATIONS);
    const conflictedFindings = new Set<UUID>(
      g.nodes.filter((n) => isResearcherFinding(n, idx) && conflictedByLit.has(n.id)).map((n) => n.id),
    );
    if (conflictedFindings.size === 0) return [];

    const hasInterpretation = (findingId: UUID): boolean =>
      idx.subjectsOf(findingId, 'derived-from').some((id) => idx.typeOf(id) === 'interpretation');

    const out: Issue[] = [];
    for (const c of g.nodes) {
      if (c.type !== 'conclusion') continue;
      // Direct or transitive backing findings (mirrors conclusionUnbacked traversal without crossing contradictions).
      const passes = (id: UUID) => id === c.id || idx.typeOf(id) === 'conclusion' || idx.typeOf(id) === 'question' || idx.typeOf(id) === 'research-question';
      const reachable = [c.id, ...idx.reach(c.id, passes, idx.backing)];
      const backingFindingIds = new Set<UUID>();
      for (const nodeId of reachable) {
        for (const neighbor of idx.backing(nodeId)) {
          if (conflictedFindings.has(neighbor)) backingFindingIds.add(neighbor);
        }
      }
      const unaddressed = [...backingFindingIds].filter((fId) => !hasInterpretation(fId));
      if (unaddressed.length === 0) continue;
      out.push(
        issue(
          CONCLUSION_IGNORES_CONFLICT,
          [c.id, ...unaddressed],
          'Conflicting literature unaddressed',
          'A finding backing this conclusion conflicts with literature, but no interpretation discusses the tension. Add an interpretation derived from the finding.',
        ),
      );
    }
    return out;
  },
};
