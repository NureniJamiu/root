import { describe, expect, test } from 'vitest';

import type { GraphView, RuleId } from '../../model/rules';
import { badgeIssuesFor, runRules } from '../index';

function makeGraph(
  nodes: Array<{ id: string; type: GraphView['nodes'][number]['type']; fields?: Record<string, unknown> }>,
  edges: Array<{ source: string; target: string; relationType: GraphView['edges'][number]['relationType'] }>,
): GraphView {
  return {
    nodes: nodes.map((n) => ({ id: n.id, type: n.type, title: n.id, fields: n.fields ?? {} })),
    edges: edges.map((e, i) => ({ id: `e-${i}`, ...e })),
  };
}

const byRule = (g: GraphView, ruleId: RuleId) => runRules(g).filter((i) => i.ruleId === ruleId);

describe('M2 deterministic methodology rules', () => {
  test('methodology-approach-design-mismatch flags qualitative approach + experimental design and clears when compatible', () => {
    const mismatch = makeGraph(
      [
        { id: 'ap', type: 'approach', fields: { paradigm: 'qualitative' } },
        { id: 'de', type: 'design', fields: { category: 'experimental' } },
      ],
      [{ source: 'ap', target: 'de', relationType: 'uses-design' }],
    );
    expect(byRule(mismatch, 'methodology-approach-design-mismatch')).toHaveLength(1);
    expect(badgeIssuesFor(mismatch, 'de').map((i) => i.ruleId)).toContain('methodology-approach-design-mismatch');

    const compatible = makeGraph(
      [
        { id: 'ap', type: 'approach', fields: { paradigm: 'qualitative' } },
        { id: 'de', type: 'design', fields: { category: 'phenomenological' } },
      ],
      [{ source: 'ap', target: 'de', relationType: 'uses-design' }],
    );
    expect(byRule(compatible, 'methodology-approach-design-mismatch')).toEqual([]);
  });

  test('methodology-design-instrument-mismatch flags phenomenological design + questionnaire', () => {
    const mismatch = makeGraph(
      [
        { id: 'de', type: 'design', fields: { category: 'phenomenological' } },
        { id: 'in', type: 'instrument', fields: { kind: 'questionnaire' } },
      ],
      [{ source: 'de', target: 'in', relationType: 'collects-with' }],
    );
    expect(byRule(mismatch, 'methodology-design-instrument-mismatch')).toHaveLength(1);

    const viaProcedure = makeGraph(
      [
        { id: 'de', type: 'design', fields: { category: 'phenomenological' } },
        { id: 'pr', type: 'procedure', fields: { mode: 'self-administered' } },
        { id: 'in', type: 'instrument', fields: { kind: 'questionnaire' } },
      ],
      [
        { source: 'de', target: 'pr', relationType: 'collects-with' },
        { source: 'pr', target: 'in', relationType: 'collects-with' },
      ],
    );
    expect(byRule(viaProcedure, 'methodology-design-instrument-mismatch')).toHaveLength(1);

    const fixed = makeGraph(
      [
        { id: 'de', type: 'design', fields: { category: 'phenomenological' } },
        { id: 'in', type: 'instrument', fields: { kind: 'interview-guide' } },
      ],
      [{ source: 'de', target: 'in', relationType: 'collects-with' }],
    );
    expect(byRule(fixed, 'methodology-design-instrument-mismatch')).toEqual([]);
  });

  test('methodology-analysis-mismatch flags qualitative + Pearson correlation AND nominal variable + Pearson correlation', () => {
    const qualPearson = makeGraph(
      [
        { id: 'ap', type: 'approach', fields: { paradigm: 'qualitative' } },
        { id: 'de', type: 'design', fields: { category: 'case-study' } },
        { id: 'an', type: 'analysis-technique', fields: { family: 'correlation-pearson' } },
      ],
      [
        { source: 'ap', target: 'de', relationType: 'uses-design' },
        { source: 'de', target: 'an', relationType: 'analyzes-with' },
      ],
    );
    expect(byRule(qualPearson, 'methodology-analysis-mismatch')).toHaveLength(1);

    const nominalPearson = makeGraph(
      [
        { id: 'ap', type: 'approach', fields: { paradigm: 'quantitative' } },
        { id: 'v1', type: 'variable', fields: { role: 'independent', measurementLevel: 'nominal' } },
        { id: 'v2', type: 'variable', fields: { role: 'dependent', measurementLevel: 'ratio' } },
        { id: 'an', type: 'analysis-technique', fields: { family: 'correlation-pearson' } },
      ],
      [
        { source: 'v1', target: 'an', relationType: 'analyzes-with' },
        { source: 'v2', target: 'an', relationType: 'analyzes-with' },
      ],
    );
    expect(byRule(nominalPearson, 'methodology-analysis-mismatch')).toHaveLength(1);

    // ANOVA with nominal IV + ratio DV passes!
    const anovaOk = makeGraph(
      [
        { id: 'ap', type: 'approach', fields: { paradigm: 'quantitative' } },
        { id: 'v1', type: 'variable', fields: { role: 'independent', measurementLevel: 'nominal' } },
        { id: 'v2', type: 'variable', fields: { role: 'dependent', measurementLevel: 'ratio' } },
        { id: 'an', type: 'analysis-technique', fields: { family: 'anova' } },
      ],
      [
        { source: 'v1', target: 'an', relationType: 'analyzes-with' },
        { source: 'v2', target: 'an', relationType: 'analyzes-with' },
      ],
    );
    expect(byRule(anovaOk, 'methodology-analysis-mismatch')).toEqual([]);
  });

  test('instrument traceability rules: instrument-without-items, instrument-item-unlinked, objective-without-instrument-item', () => {
    const unlinked = makeGraph(
      [
        { id: 'obj1', type: 'objective' },
        { id: 'obj2', type: 'objective' },
        { id: 'v1', type: 'variable' },
        { id: 'inst', type: 'instrument', fields: { kind: 'questionnaire' } },
        { id: 'item1', type: 'instrument-item' },
      ],
      [{ source: 'inst', target: 'item1', relationType: 'contains-item' }],
    );
    expect(byRule(unlinked, 'instrument-without-items')).toEqual([]);
    expect(byRule(unlinked, 'instrument-item-unlinked').map((i) => i.nodeIds[0])).toEqual(['item1']);
    expect(byRule(unlinked, 'objective-without-instrument-item').map((i) => i.nodeIds[0])).toEqual(['obj1', 'obj2']);

    // Empty instrument triggers instrument-without-items.
    const emptyInst = makeGraph([{ id: 'inst', type: 'instrument' }], []);
    expect(byRule(emptyInst, 'instrument-without-items')).toHaveLength(1);

    // Every item requires both measures --> Variable and addresses --> Objective/RQ.
    const partiallyLinked = makeGraph(
      [
        { id: 'obj1', type: 'objective' },
        { id: 'v1', type: 'variable' },
        { id: 'inst', type: 'instrument', fields: { kind: 'questionnaire' } },
        { id: 'item1', type: 'instrument-item' },
        { id: 'item2', type: 'instrument-item' },
      ],
      [
        { source: 'inst', target: 'item1', relationType: 'contains-item' },
        { source: 'inst', target: 'item2', relationType: 'contains-item' },
        { source: 'item1', target: 'obj1', relationType: 'addresses' },
        { source: 'item2', target: 'v1', relationType: 'measures' },
      ],
    );
    expect(byRule(partiallyLinked, 'instrument-item-unlinked').map((i) => i.nodeIds[0])).toEqual(['item1', 'item2']);

    // Linking item1 -> addresses -> obj1 plus measures -> v1 and item2 to both clears everything.
    const linked = makeGraph(
      [
        { id: 'obj1', type: 'objective' },
        { id: 'obj2', type: 'objective' },
        { id: 'v1', type: 'variable' },
        { id: 'inst', type: 'instrument', fields: { kind: 'questionnaire' } },
        { id: 'item1', type: 'instrument-item' },
        { id: 'item2', type: 'instrument-item' },
      ],
      [
        { source: 'inst', target: 'item1', relationType: 'contains-item' },
        { source: 'inst', target: 'item2', relationType: 'contains-item' },
        { source: 'item1', target: 'obj1', relationType: 'addresses' },
        { source: 'item1', target: 'v1', relationType: 'measures' },
        { source: 'obj2', target: 'v1', relationType: 'involves' },
        { source: 'item2', target: 'obj2', relationType: 'addresses' },
        { source: 'item2', target: 'v1', relationType: 'measures' },
      ],
    );
    expect(byRule(linked, 'instrument-item-unlinked')).toEqual([]);
    expect(byRule(linked, 'objective-without-instrument-item')).toEqual([]);
  });

  test('experimental-missing-control requires both a control condition/variable and randomization', () => {
    const incomplete = makeGraph([{ id: 'de', type: 'design', fields: { category: 'experimental' } }], []);
    expect(byRule(incomplete, 'experimental-missing-control')).toHaveLength(1);

    const complete = makeGraph(
      [
        { id: 'de', type: 'design', fields: { category: 'experimental' } },
        { id: 'tr1', type: 'treatment', fields: { kind: 'experimental' } },
        { id: 'tr2', type: 'treatment', fields: { kind: 'control' } },
        { id: 'rn', type: 'randomization', fields: { method: 'block' } },
      ],
      [
        { source: 'de', target: 'tr1', relationType: 'applies-treatment' },
        { source: 'de', target: 'tr2', relationType: 'applies-treatment' },
        { source: 'rn', target: 'de', relationType: 'assigns' },
      ],
    );
    expect(byRule(complete, 'experimental-missing-control')).toEqual([]);
  });
});
