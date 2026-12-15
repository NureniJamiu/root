import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../anchor';
import { NODE_TYPES } from '../../model/nodeTypes';
import { RELATIONS, isRelationAllowed, orient } from '../../model/relations';
import type { RelationPair } from '../../model/relations';
import { OBSERVATION_ONLY_RULES, RULE_IDS, RULE_META } from '../../model/rules';
import type { GraphView } from '../../model/rules';
import { badgeIssuesByNode, runRules } from '../index';

const anchor1: PassageAnchor = {
  libraryEntryId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  page: 3,
  start: 10,
  end: 45,
  quote: 'Async handoffs reduced defects by 12%.',
};

const researcherProv = { origin: 'researcher' as const, edited: false };
const extractedProv = { origin: 'extracted' as const, anchor: anchor1, extractor: { by: 'researcher' as const }, edited: false };

describe('M3 vocabulary, RULE_META, and interpretation rules', () => {
  test('RULE_META covers every RuleId exhaustively and M3 rules are observation-only', () => {
    for (const id of RULE_IDS) {
      expect(RULE_META[id]).toBeDefined();
      expect(['error', 'needs-human-judgment']).toContain(RULE_META[id].severity);
    }
    expect(OBSERVATION_ONLY_RULES.has('finding-uncompared')).toBe(true);
    expect(OBSERVATION_ONLY_RULES.has('hypothesis-untested')).toBe(true);
    expect(OBSERVATION_ONLY_RULES.has('conclusion-ignores-conflict')).toBe(true);
    expect(RULE_META['conclusion-ignores-conflict'].severity).toBe('needs-human-judgment');
    expect(NODE_TYPES.interpretation.stages).toContain('interpretation');
    expect(NODE_TYPES.interpretation.ai).toContain('ai.interpret');
  });

  test('consistent-with and conflicts-with validity pairs and orientation', () => {
    expect(isRelationAllowed('consistent-with', 'finding', 'finding')).toBe(true);
    expect(isRelationAllowed('consistent-with', 'finding', 'source')).toBe(true);
    expect(isRelationAllowed('consistent-with', 'source', 'finding')).toBe(true);
    expect(isRelationAllowed('consistent-with', 'interpretation', 'source')).toBe(true);
    expect(isRelationAllowed('conflicts-with', 'finding', 'source')).toBe(true);
    expect(isRelationAllowed('conflicts-with', 'topic', 'source')).toBe(false);

    const o = orient(
      { source: 's1', target: 'f1', relationType: 'conflicts-with' },
      (id) => (id === 's1' ? 'source' : 'finding'),
    );
    expect(o).toEqual({ subject: 'f1', object: 's1', reversed: true });
    expect((RELATIONS['consistent-with'].pairs as readonly RelationPair[]).some((p) => p.default === true)).toBe(false);
    expect((RELATIONS['conflicts-with'].pairs as readonly RelationPair[]).some((p) => p.default === true)).toBe(false);
  });

  test('evidenceEdgeUnanchored flags unanchored consistent-with/conflicts-with to source and clears when anchored', () => {
    const unanchored: GraphView = {
      nodes: [
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
        { id: 's1', type: 'source', title: 'Paper A', fields: { libraryEntryId: anchor1.libraryEntryId }, provenance: researcherProv },
      ],
      edges: [{ id: 'e1', source: 'f1', target: 's1', relationType: 'consistent-with' }],
    };
    const issues = runRules(unanchored).filter((i) => i.ruleId === 'evidence-edge-unanchored');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.edgeIds).toEqual(['e1']);

    const anchored: GraphView = {
      ...unanchored,
      edges: [{ id: 'e1', source: 'f1', target: 's1', relationType: 'consistent-with', anchor: anchor1 }],
    };
    expect(runRules(anchored).filter((i) => i.ruleId === 'evidence-edge-unanchored')).toHaveLength(0);
  });

  test('finding-uncompared is gated when no literature exists and clears once compared', () => {
    const noLit: GraphView = {
      nodes: [{ id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv }],
      edges: [],
    };
    expect(runRules(noLit).filter((i) => i.ruleId === 'finding-uncompared')).toHaveLength(0);

    const withLit: GraphView = {
      nodes: [
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
        { id: 'f2', type: 'finding', title: 'Extracted finding', provenance: extractedProv },
      ],
      edges: [],
    };
    expect(runRules(withLit).filter((i) => i.ruleId === 'finding-uncompared')).toHaveLength(1);
    // Observation-only: never appears as a card badge.
    expect(badgeIssuesByNode(withLit).get('f1')?.some((i) => i.ruleId === 'finding-uncompared') ?? false).toBe(false);

    const compared: GraphView = {
      ...withLit,
      edges: [{ id: 'e1', source: 'f1', target: 'f2', relationType: 'consistent-with' }],
    };
    expect(runRules(compared).filter((i) => i.ruleId === 'finding-uncompared')).toHaveLength(0);
  });

  test('finding-uncompared also clears when an interpretation derived from the finding links to literature', () => {
    const g: GraphView = {
      nodes: [
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
        { id: 'i1', type: 'interpretation', title: 'Reading', provenance: researcherProv },
        { id: 's1', type: 'source', title: 'Paper A', fields: { libraryEntryId: anchor1.libraryEntryId }, provenance: researcherProv },
      ],
      edges: [
        { id: 'e1', source: 'i1', target: 'f1', relationType: 'derived-from' },
        { id: 'e2', source: 'i1', target: 's1', relationType: 'conflicts-with', anchor: anchor1 },
      ],
    };
    expect(runRules(g).filter((i) => i.ruleId === 'finding-uncompared')).toHaveLength(0);
  });

  test('hypothesis-untested fires only when researcher findings exist and clears when linked', () => {
    const noFinding: GraphView = {
      nodes: [{ id: 'h1', type: 'hypothesis', title: 'H1', provenance: researcherProv }],
      edges: [],
    };
    expect(runRules(noFinding).filter((i) => i.ruleId === 'hypothesis-untested')).toHaveLength(0);

    const untested: GraphView = {
      nodes: [
        { id: 'h1', type: 'hypothesis', title: 'H1', provenance: researcherProv },
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
      ],
      edges: [],
    };
    expect(runRules(untested).filter((i) => i.ruleId === 'hypothesis-untested')).toHaveLength(1);

    const tested: GraphView = {
      ...untested,
      edges: [{ id: 'e1', source: 'f1', target: 'h1', relationType: 'contradicts' }],
    };
    expect(runRules(tested).filter((i) => i.ruleId === 'hypothesis-untested')).toHaveLength(0);
  });

  test('conclusion-ignores-conflict fires when backed by conflicted finding without interpretation and clears when interpreted', () => {
    const unaddressed: GraphView = {
      nodes: [
        { id: 'c1', type: 'conclusion', title: 'C1', provenance: researcherProv },
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
        { id: 's1', type: 'source', title: 'Paper A', fields: { libraryEntryId: anchor1.libraryEntryId }, provenance: researcherProv },
      ],
      edges: [
        { id: 'e1', source: 'f1', target: 'c1', relationType: 'supports' },
        { id: 'e2', source: 'f1', target: 's1', relationType: 'conflicts-with', anchor: anchor1 },
      ],
    };
    const issues = runRules(unaddressed).filter((i) => i.ruleId === 'conclusion-ignores-conflict');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.nodeIds).toEqual(['c1', 'f1']);

    const addressed: GraphView = {
      nodes: [
        ...unaddressed.nodes,
        { id: 'i1', type: 'interpretation', title: 'Tension reading', provenance: researcherProv },
      ],
      edges: [
        ...unaddressed.edges,
        { id: 'e3', source: 'i1', target: 'f1', relationType: 'derived-from' },
      ],
    };
    expect(runRules(addressed).filter((i) => i.ruleId === 'conclusion-ignores-conflict')).toHaveLength(0);
  });

  test('conflicts-with does not count as backing for conclusion-unbacked', () => {
    const g: GraphView = {
      nodes: [
        { id: 'c1', type: 'conclusion', title: 'C1', provenance: researcherProv },
        { id: 'f1', type: 'finding', title: 'Local finding', provenance: researcherProv },
      ],
      edges: [{ id: 'e1', source: 'f1', target: 'c1', relationType: 'conflicts-with' }],
    };
    expect(runRules(g).filter((i) => i.ruleId === 'conclusion-unbacked')).toHaveLength(1);
  });
});
