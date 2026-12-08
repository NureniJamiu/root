/**
 * Unit tests for the 7 M1 deterministic evidence rules (Requirement 14).
 *
 * Covers firing and non-firing cases for every M1 rule, connector orientation
 * in both drawn directions via `orient()`, deleted entries and versions for
 * `anchor-unresolved`, absence of `graph.library`, and cross-rule interactions
 * (`extracted-from` for Req 14.10, `contradicts` for Req 14.11).
 */

import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../anchor';
import { aiProvenance, extractedProvenance, researcherProvenance } from '../../model/provenance';
import type { Provenance } from '../../model/provenance';
import { orient } from '../../model/relations';
import type { RelationId } from '../../model/relations';
import { OBSERVATION_ONLY_RULES } from '../../model/rules';
import type { GraphView, LibraryGraphView, LibraryInclusionStatus, RuleId } from '../../model/rules';
import type { NodeType, Source, UUID } from '../../types';
import { runRules } from '..';

const ENTRY_1 = '11111111-1111-4111-8111-111111111111';
const ENTRY_MISSING = '22222222-2222-4222-8222-222222222222';

const NODE_SRC = '00000000-0000-4000-8000-000000000001';
const NODE_THM = '00000000-0000-4000-8000-000000000002';
const NODE_FND = '00000000-0000-4000-8000-000000000003';
const NODE_INT = '00000000-0000-4000-8000-000000000004';
const NODE_OBJ = '00000000-0000-4000-8000-000000000005';
const NODE_RQ = '00000000-0000-4000-8000-000000000006';
const NODE_CON = '00000000-0000-4000-8000-000000000007';

const EDGE_1 = '10000000-0000-4000-8000-000000000001';

const TS = '2026-01-01T00:00:00.000Z';

function makeAnchor(overrides: Partial<PassageAnchor> = {}): PassageAnchor {
  return {
    libraryEntryId: ENTRY_1,
    version: 1,
    page: 1,
    start: 0,
    end: 12,
    quote: 'sample quote',
    ...overrides,
  };
}

function makeLibrary(
  entries: ReadonlyArray<readonly [string, readonly number[]]>,
  inclusions: ReadonlyArray<readonly [string, LibraryInclusionStatus]>,
): LibraryGraphView {
  return {
    entries: new Map(entries.map(([id, versions]) => [id, new Set(versions)])),
    inclusions: new Map(inclusions),
  };
}

interface TestNode {
  readonly id: UUID;
  readonly type: NodeType;
  readonly title?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly source?: Source;
  readonly provenance?: Provenance;
}

interface TestEdge {
  readonly id?: UUID;
  readonly source: UUID;
  readonly target: UUID;
  readonly relationType: RelationId;
  readonly anchor?: PassageAnchor;
}

function makeGraph(
  nodes: readonly TestNode[],
  edges: readonly TestEdge[] = [],
  library?: LibraryGraphView,
): GraphView {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title ?? n.type,
      fields: n.fields,
      source: n.source,
      provenance: n.provenance ?? researcherProvenance(),
    })),
    edges,
    library,
  };
}

function issuesForRule(g: GraphView, ruleId: RuleId) {
  return runRules(g).filter((i) => i.ruleId === ruleId);
}

describe('evidence-edge-unanchored (Req 14.2, 14.15)', () => {
  const EVIDENCE_RELATIONS: readonly RelationId[] = ['supports', 'contradicts', 'notes-limitation'];

  test.each(EVIDENCE_RELATIONS)(
    'fires for unanchored Source→Theme %s connector drawn in either direction',
    (relationType) => {
      const nodes: TestNode[] = [
        { id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } },
        { id: NODE_THM, type: 'theme' },
      ];
      const typeOf = (id: UUID) => nodes.find((n) => n.id === id)?.type;

      const forwardEdge: TestEdge = { id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType };
      const reverseEdge: TestEdge = { id: EDGE_1, source: NODE_THM, target: NODE_SRC, relationType };

      expect(orient(forwardEdge, typeOf)).toEqual({ subject: NODE_SRC, object: NODE_THM, reversed: false });
      expect(orient(reverseEdge, typeOf)).toEqual({ subject: NODE_SRC, object: NODE_THM, reversed: true });

      const forwardIssues = issuesForRule(makeGraph(nodes, [forwardEdge]), 'evidence-edge-unanchored');
      const reverseIssues = issuesForRule(makeGraph(nodes, [reverseEdge]), 'evidence-edge-unanchored');

      for (const issues of [forwardIssues, reverseIssues]) {
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({
          ruleId: 'evidence-edge-unanchored',
          ruleVersion: 1,
          nodeIds: [NODE_SRC, NODE_THM],
          edgeIds: [EDGE_1],
          label: 'No passage anchor',
        });
      }
    },
  );

  test.each(EVIDENCE_RELATIONS)(
    'does not fire for anchored Source→Theme %s connector in either direction',
    (relationType) => {
      const nodes: TestNode[] = [
        { id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } },
        { id: NODE_THM, type: 'theme' },
      ];
      const anchor = makeAnchor();

      const forward = makeGraph(nodes, [{ id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType, anchor }]);
      const reverse = makeGraph(nodes, [{ id: EDGE_1, source: NODE_THM, target: NODE_SRC, relationType, anchor }]);

      expect(issuesForRule(forward, 'evidence-edge-unanchored')).toEqual([]);
      expect(issuesForRule(reverse, 'evidence-edge-unanchored')).toEqual([]);
    },
  );

  test('does not fire for non-evidence relations, non-source subjects, or invalid relations', () => {
    const related = makeGraph(
      [
        { id: NODE_SRC, type: 'source' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType: 'related-to' }],
    );
    const findingSupportsTheme = makeGraph(
      [
        { id: NODE_FND, type: 'finding' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_FND, target: NODE_THM, relationType: 'supports' }],
    );
    // Source→Conclusion is not allowed for `supports` (relation-invalid).
    const invalidRelation = makeGraph(
      [
        { id: NODE_SRC, type: 'source' },
        { id: NODE_CON, type: 'conclusion' },
      ],
      [{ id: EDGE_1, source: NODE_SRC, target: NODE_CON, relationType: 'supports' }],
    );

    expect(issuesForRule(related, 'evidence-edge-unanchored')).toEqual([]);
    expect(issuesForRule(findingSupportsTheme, 'evidence-edge-unanchored')).toEqual([]);
    expect(issuesForRule(invalidRelation, 'evidence-edge-unanchored')).toEqual([]);
  });
});

describe('source-unresolved (Req 14.3)', () => {
  test('returns no issues when graph.library is absent', () => {
    const g = makeGraph([
      { id: NODE_SRC, type: 'source', fields: {} },
      { id: NODE_FND, type: 'source', fields: { libraryEntryId: ENTRY_MISSING } },
    ]);
    expect(issuesForRule(g, 'source-unresolved')).toEqual([]);
  });

  test('fires when libraryEntryId is empty, deleted, absent from inclusions, candidate, or rejected', () => {
    const library = makeLibrary(
      [[ENTRY_1, [1]]],
      [[ENTRY_1, 'candidate']],
    );

    const empty = makeGraph([{ id: NODE_SRC, type: 'source', fields: {} }], [], library);
    const deleted = makeGraph([{ id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_MISSING } }], [], library);
    const candidate = makeGraph([{ id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } }], [], library);
    const rejected = makeGraph(
      [{ id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } }],
      [],
      makeLibrary([[ENTRY_1, [1]]], [[ENTRY_1, 'rejected']]),
    );
    const notIncluded = makeGraph(
      [{ id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } }],
      [],
      makeLibrary([[ENTRY_1, [1]]], []),
    );

    for (const g of [empty, deleted, candidate, rejected, notIncluded]) {
      expect(issuesForRule(g, 'source-unresolved')).toEqual([
        expect.objectContaining({
          ruleId: 'source-unresolved',
          ruleVersion: 1,
          nodeIds: [NODE_SRC],
          edgeIds: [],
          label: 'Source unresolved',
        }),
      ]);
    }
  });

  test('does not fire when libraryEntryId exists and inclusion is accepted', () => {
    const library = makeLibrary([[ENTRY_1, [1]]], [[ENTRY_1, 'accepted']]);
    const g = makeGraph([{ id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } }], [], library);
    expect(issuesForRule(g, 'source-unresolved')).toEqual([]);
  });
});

describe('anchor-unresolved (Req 14.4)', () => {
  test('returns no issues when graph.library is absent', () => {
    const anchor = makeAnchor({ libraryEntryId: ENTRY_MISSING, version: 99 });
    const g = makeGraph(
      [
        { id: NODE_SRC, type: 'source' },
        { id: NODE_THM, type: 'theme' },
        { id: NODE_FND, type: 'finding', provenance: extractedProvenance(anchor, { by: 'researcher' }) },
      ],
      [{ id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType: 'supports', anchor }],
    );
    expect(issuesForRule(g, 'anchor-unresolved')).toEqual([]);
  });

  test('fires on card Extracted_Provenance for a deleted entry or missing version', () => {
    const library = makeLibrary([[ENTRY_1, [2]]], [[ENTRY_1, 'accepted']]);

    const deletedEntry = makeGraph(
      [
        {
          id: NODE_FND,
          type: 'finding',
          provenance: extractedProvenance(makeAnchor({ libraryEntryId: ENTRY_MISSING, version: 1 }), { by: 'researcher' }),
        },
      ],
      [],
      library,
    );
    const missingVersion = makeGraph(
      [
        {
          id: NODE_INT,
          type: 'interpretation',
          provenance: extractedProvenance(makeAnchor({ libraryEntryId: ENTRY_1, version: 1 }), { by: 'researcher' }),
        },
      ],
      [],
      library,
    );

    expect(issuesForRule(deletedEntry, 'anchor-unresolved')).toEqual([
      expect.objectContaining({
        ruleId: 'anchor-unresolved',
        ruleVersion: 1,
        nodeIds: [NODE_FND],
        edgeIds: [],
        label: 'Passage unavailable',
      }),
    ]);
    expect(issuesForRule(missingVersion, 'anchor-unresolved')).toEqual([
      expect.objectContaining({
        ruleId: 'anchor-unresolved',
        ruleVersion: 1,
        nodeIds: [NODE_INT],
        edgeIds: [],
        label: 'Passage unavailable',
      }),
    ]);
  });

  test('fires on edge anchor for a deleted entry or missing version', () => {
    const library = makeLibrary([[ENTRY_1, [2]]], [[ENTRY_1, 'accepted']]);
    const nodes: TestNode[] = [
      { id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } },
      { id: NODE_THM, type: 'theme' },
    ];

    const deletedEntry = makeGraph(
      nodes,
      [
        {
          id: EDGE_1,
          source: NODE_SRC,
          target: NODE_THM,
          relationType: 'supports',
          anchor: makeAnchor({ libraryEntryId: ENTRY_MISSING, version: 1 }),
        },
      ],
      library,
    );
    const missingVersion = makeGraph(
      nodes,
      [
        {
          id: EDGE_1,
          source: NODE_THM,
          target: NODE_SRC,
          relationType: 'supports',
          anchor: makeAnchor({ libraryEntryId: ENTRY_1, version: 1 }),
        },
      ],
      library,
    );

    for (const g of [deletedEntry, missingVersion]) {
      expect(issuesForRule(g, 'anchor-unresolved')).toEqual([
        expect.objectContaining({
          ruleId: 'anchor-unresolved',
          ruleVersion: 1,
          nodeIds: [NODE_SRC, NODE_THM],
          edgeIds: [EDGE_1],
          label: 'Passage unavailable',
        }),
      ]);
    }
  });

  test('does not fire when card and edge anchors resolve to existing entry and version', () => {
    const library = makeLibrary([[ENTRY_1, [1, 2]]], [[ENTRY_1, 'accepted']]);
    const anchor = makeAnchor({ libraryEntryId: ENTRY_1, version: 2 });
    const g = makeGraph(
      [
        { id: NODE_SRC, type: 'source', fields: { libraryEntryId: ENTRY_1 } },
        { id: NODE_THM, type: 'theme' },
        { id: NODE_FND, type: 'finding', provenance: extractedProvenance(anchor, { by: 'researcher' }) },
      ],
      [{ id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType: 'supports', anchor }],
      library,
    );
    expect(issuesForRule(g, 'anchor-unresolved')).toEqual([]);
  });
});

describe('interpretation-underived (Req 14.5, 14.15)', () => {
  test('fires when an interpretation has no derived-from connector to a finding', () => {
    const alone = makeGraph([{ id: NODE_INT, type: 'interpretation' }]);
    const onlyRelated = makeGraph(
      [
        { id: NODE_INT, type: 'interpretation' },
        { id: NODE_FND, type: 'finding' },
      ],
      [{ id: EDGE_1, source: NODE_INT, target: NODE_FND, relationType: 'related-to' }],
    );
    const invalidTarget = makeGraph(
      [
        { id: NODE_INT, type: 'interpretation' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_INT, target: NODE_THM, relationType: 'derived-from' }],
    );

    for (const g of [alone, onlyRelated, invalidTarget]) {
      expect(issuesForRule(g, 'interpretation-underived')).toEqual([
        expect.objectContaining({
          ruleId: 'interpretation-underived',
          ruleVersion: 1,
          nodeIds: [NODE_INT],
          edgeIds: [],
          label: 'No backing finding',
        }),
      ]);
    }
  });

  test('does not fire when derived from a finding in either drawn direction', () => {
    const nodes: TestNode[] = [
      { id: NODE_INT, type: 'interpretation' },
      { id: NODE_FND, type: 'finding' },
    ];
    const forward = makeGraph(nodes, [{ id: EDGE_1, source: NODE_INT, target: NODE_FND, relationType: 'derived-from' }]);
    const reverse = makeGraph(nodes, [{ id: EDGE_1, source: NODE_FND, target: NODE_INT, relationType: 'derived-from' }]);

    expect(issuesForRule(forward, 'interpretation-underived')).toEqual([]);
    expect(issuesForRule(reverse, 'interpretation-underived')).toEqual([]);
  });
});

describe('theme-without-evidence (Req 14.6, 14.11, 14.15)', () => {
  const EVIDENCE_RELATIONS: readonly RelationId[] = ['supports', 'contradicts', 'notes-limitation'];

  test('fires for a theme with no evidence relation or only a related-to connector', () => {
    const alone = makeGraph([{ id: NODE_THM, type: 'theme' }]);
    const related = makeGraph(
      [
        { id: NODE_SRC, type: 'source' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType: 'related-to' }],
    );
    // Conclusion→Theme `supports` is invalid and must not count (Req 14.15).
    const invalidEdge = makeGraph(
      [
        { id: NODE_CON, type: 'conclusion' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_CON, target: NODE_THM, relationType: 'supports' }],
    );

    for (const g of [alone, related, invalidEdge]) {
      expect(issuesForRule(g, 'theme-without-evidence')).toEqual([
        expect.objectContaining({
          ruleId: 'theme-without-evidence',
          ruleVersion: 1,
          nodeIds: [NODE_THM],
          edgeIds: [],
          label: 'No evidence',
        }),
      ]);
    }
  });

  test.each(EVIDENCE_RELATIONS)(
    'does not fire for Source→Theme %s connector drawn in either direction',
    (relationType) => {
      const nodes: TestNode[] = [
        { id: NODE_SRC, type: 'source' },
        { id: NODE_THM, type: 'theme' },
      ];
      const typeOf = (id: UUID) => nodes.find((n) => n.id === id)?.type;
      const forwardEdge: TestEdge = { id: EDGE_1, source: NODE_SRC, target: NODE_THM, relationType };
      const reverseEdge: TestEdge = { id: EDGE_1, source: NODE_THM, target: NODE_SRC, relationType };

      expect(orient(forwardEdge, typeOf)).toEqual({ subject: NODE_SRC, object: NODE_THM, reversed: false });
      expect(orient(reverseEdge, typeOf)).toEqual({ subject: NODE_SRC, object: NODE_THM, reversed: true });

      expect(issuesForRule(makeGraph(nodes, [forwardEdge]), 'theme-without-evidence')).toEqual([]);
      expect(issuesForRule(makeGraph(nodes, [reverseEdge]), 'theme-without-evidence')).toEqual([]);
    },
  );

  test('contradicts satisfies theme-without-evidence while NOT satisfying conclusion-unbacked (Req 14.11)', () => {
    const themeGraph = makeGraph(
      [
        { id: NODE_FND, type: 'finding' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_FND, target: NODE_THM, relationType: 'contradicts' }],
    );
    const conclusionGraph = makeGraph(
      [
        { id: NODE_FND, type: 'finding' },
        { id: NODE_CON, type: 'conclusion' },
      ],
      [{ id: EDGE_1, source: NODE_FND, target: NODE_CON, relationType: 'contradicts' }],
    );

    expect(issuesForRule(themeGraph, 'theme-without-evidence')).toEqual([]);
    expect(issuesForRule(conclusionGraph, 'conclusion-unbacked')).toEqual([
      expect.objectContaining({
        ruleId: 'conclusion-unbacked',
        nodeIds: [NODE_CON],
      }),
    ]);
  });
});

describe('finding-unsourced (Req 14.7, 14.10, 14.15)', () => {
  test('is classified as observation-only', () => {
    expect(OBSERVATION_ONLY_RULES.has('finding-unsourced')).toBe(true);
  });

  test('fires when a finding has no Extracted_Provenance, no citation record, and no connector to a source', () => {
    const bare = makeGraph([{ id: NODE_FND, type: 'finding' }]);
    const blankSource = makeGraph([{ id: NODE_FND, type: 'finding', source: { kind: 'article', authors: ['   '], title: '' } }]);
    // Invalid relation between finding and source must not satisfy the rule (Req 14.15).
    const invalidEdge = makeGraph(
      [
        { id: NODE_FND, type: 'finding' },
        { id: NODE_SRC, type: 'source' },
      ],
      [{ id: EDGE_1, source: NODE_FND, target: NODE_SRC, relationType: 'answers' }],
    );

    for (const g of [bare, blankSource, invalidEdge]) {
      expect(issuesForRule(g, 'finding-unsourced')).toEqual([
        expect.objectContaining({
          ruleId: 'finding-unsourced',
          ruleVersion: 1,
          nodeIds: [NODE_FND],
          edgeIds: [],
          label: 'No source',
        }),
      ]);
    }
  });

  test('does not fire when finding has Extracted_Provenance, a non-empty source citation, or a valid connector to a source', () => {
    const extracted = makeGraph([
      {
        id: NODE_FND,
        type: 'finding',
        provenance: extractedProvenance(makeAnchor(), { by: 'researcher' }),
      },
    ]);
    const cited = makeGraph([
      {
        id: NODE_FND,
        type: 'finding',
        source: { kind: 'article', authors: ['Smith'], published: '2024' },
      },
    ]);
    const relatedToSource = makeGraph(
      [
        { id: NODE_FND, type: 'finding' },
        { id: NODE_SRC, type: 'source' },
      ],
      [{ id: EDGE_1, source: NODE_FND, target: NODE_SRC, relationType: 'related-to' }],
    );

    expect(issuesForRule(extracted, 'finding-unsourced')).toEqual([]);
    expect(issuesForRule(cited, 'finding-unsourced')).toEqual([]);
    expect(issuesForRule(relatedToSource, 'finding-unsourced')).toEqual([]);
  });

  test('extracted-from satisfies finding-unsourced while NOT satisfying finding-dangling (Req 14.10)', () => {
    const nodes: TestNode[] = [
      { id: NODE_FND, type: 'finding' },
      { id: NODE_SRC, type: 'source' },
    ];
    const forward = makeGraph(nodes, [{ id: EDGE_1, source: NODE_FND, target: NODE_SRC, relationType: 'extracted-from' }]);
    const reverse = makeGraph(nodes, [{ id: EDGE_1, source: NODE_SRC, target: NODE_FND, relationType: 'extracted-from' }]);

    for (const g of [forward, reverse]) {
      expect(issuesForRule(g, 'finding-unsourced')).toEqual([]);
      expect(issuesForRule(g, 'finding-dangling')).toEqual([
        expect.objectContaining({
          ruleId: 'finding-dangling',
          nodeIds: [NODE_FND],
        }),
      ]);
    }
  });
});

describe('objective-without-evidence (Req 14.8, 14.15)', () => {
  test('is classified as observation-only', () => {
    expect(OBSERVATION_ONLY_RULES.has('objective-without-evidence')).toBe(true);
  });

  test('fires for researcher-origin objective or research-question with no addressing theme or source', () => {
    const objAlone = makeGraph([{ id: NODE_OBJ, type: 'objective', provenance: researcherProvenance() }]);
    const rqAlone = makeGraph([{ id: NODE_RQ, type: 'research-question', provenance: researcherProvenance() }]);
    const onlyRelated = makeGraph(
      [
        { id: NODE_OBJ, type: 'objective', provenance: researcherProvenance() },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_THM, target: NODE_OBJ, relationType: 'related-to' }],
    );

    expect(issuesForRule(objAlone, 'objective-without-evidence')).toEqual([
      expect.objectContaining({
        ruleId: 'objective-without-evidence',
        ruleVersion: 1,
        nodeIds: [NODE_OBJ],
        edgeIds: [],
        label: 'No evidence',
      }),
    ]);
    expect(issuesForRule(rqAlone, 'objective-without-evidence')).toEqual([
      expect.objectContaining({
        ruleId: 'objective-without-evidence',
        ruleVersion: 1,
        nodeIds: [NODE_RQ],
        edgeIds: [],
        label: 'No evidence',
      }),
    ]);
    expect(issuesForRule(onlyRelated, 'objective-without-evidence')).toHaveLength(1);
  });

  test('does not fire when addressed by a theme or source in either direction, or when provenance is not researcher', () => {
    const themeForward = makeGraph(
      [
        { id: NODE_OBJ, type: 'objective' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_THM, target: NODE_OBJ, relationType: 'addresses' }],
    );
    const themeReverse = makeGraph(
      [
        { id: NODE_OBJ, type: 'objective' },
        { id: NODE_THM, type: 'theme' },
      ],
      [{ id: EDGE_1, source: NODE_OBJ, target: NODE_THM, relationType: 'addresses' }],
    );
    const sourceAddressesRq = makeGraph(
      [
        { id: NODE_RQ, type: 'research-question' },
        { id: NODE_SRC, type: 'source' },
      ],
      [{ id: EDGE_1, source: NODE_RQ, target: NODE_SRC, relationType: 'addresses' }],
    );
    const aiObjective = makeGraph([
      {
        id: NODE_OBJ,
        type: 'objective',
        provenance: aiProvenance({ feature: 'ai.map', model: 'test-model', acceptedAt: TS }),
      },
    ]);

    expect(issuesForRule(themeForward, 'objective-without-evidence')).toEqual([]);
    expect(issuesForRule(themeReverse, 'objective-without-evidence')).toEqual([]);
    expect(issuesForRule(sourceAddressesRq, 'objective-without-evidence')).toEqual([]);
    expect(issuesForRule(aiObjective, 'objective-without-evidence')).toEqual([]);
  });
});
