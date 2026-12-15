import { describe, expect, test } from 'vitest';

import {
  applyComparisonProposal,
  applyInterpretationProposal,
  emptyCanvas,
  researcherProvenance,
} from '../index';
import type { Canvas, Node, PassageAnchor } from '../index';

const NOW = '2026-12-15T10:00:00.000Z';
const ENTRY_1 = '11111111-1111-4111-8111-111111111111';
const FINDING_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SOURCE_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const anchor1: PassageAnchor = {
  libraryEntryId: ENTRY_1,
  version: 1,
  page: 3,
  start: 0,
  end: 30,
  quote: 'Handoffs improved accuracy 18%.',
};

function makeNode(overrides: Partial<Node> & { id: string; type: Node['type']; title: string }): Node {
  return {
    body: '',
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x: 100, y: 100 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('interpretationProposals', () => {
  test('applyComparisonProposal creates source card if absent, connects with anchor and ai.interpret provenance', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      nodes: [makeNode({ id: FINDING_1, type: 'finding', title: 'Local finding' })],
      edges: [],
    };

    const res = applyComparisonProposal(
      canvas,
      {
        key: 'c1',
        findingId: FINDING_1,
        relation: 'consistent-with',
        libraryEntryId: ENTRY_1,
        citedAnchor: anchor1,
        explanation: 'Matches Smith et al.',
      },
      {
        modelLabel: 'Gemini Pro',
        acceptedAt: NOW,
        sourceEntry: { id: ENTRY_1, metadata: { title: 'Smith 2024' } },
      },
    );

    expect(res.createdSourceNodeId).toBeDefined();
    expect(res.canvas.nodes).toHaveLength(2);
    expect(res.canvas.edges).toHaveLength(1);
    const edge = res.canvas.edges[0]!;
    expect(edge.relationType).toBe('consistent-with');
    expect(edge.anchor).toEqual(anchor1);
    expect(edge.provenance).toEqual({
      origin: 'ai',
      ai: { feature: 'ai.interpret', model: 'Gemini Pro', acceptedAt: NOW },
      edited: false,
    });
  });

  test('applyComparisonProposal reuses existing source card on canvas', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      nodes: [
        makeNode({ id: FINDING_1, type: 'finding', title: 'Local finding' }),
        makeNode({
          id: SOURCE_1,
          type: 'source',
          title: 'Smith 2024',
          fields: { libraryEntryId: ENTRY_1 },
          position: { x: 500, y: 100 },
        }),
      ],
      edges: [],
    };

    const res = applyComparisonProposal(
      canvas,
      {
        key: 'c2',
        findingId: FINDING_1,
        relation: 'conflicts-with',
        targetNodeId: SOURCE_1,
        libraryEntryId: ENTRY_1,
        citedAnchor: anchor1,
        explanation: 'Differs in direction.',
      },
      { modelLabel: 'Gemini Pro', acceptedAt: NOW },
    );

    expect(res.createdSourceNodeId).toBeUndefined();
    expect(res.targetNodeId).toBe(SOURCE_1);
    expect(res.canvas.nodes).toHaveLength(2);
    expect(res.canvas.edges[0]!.relationType).toBe('conflicts-with');
  });

  test('applyInterpretationProposal places interpretation card with edited tracking and derived-from edge', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      nodes: [makeNode({ id: FINDING_1, type: 'finding', title: 'Local finding' })],
      edges: [],
    };

    const res = applyInterpretationProposal(
      canvas,
      {
        key: 'i1',
        title: 'Edited interpretation title',
        body: 'Refined reasoning.',
        derivedFromFindingIds: [FINDING_1],
        citedAnchors: [anchor1],
        rationale: {
          justification: 'Explains tension.',
          ruledOut: [{ option: 'Ignore conflict', reason: 'Material difference in sample.' }],
        },
      },
      { modelLabel: 'Gemini Pro', acceptedAt: NOW, edited: true },
    );

    expect(res.canvas.nodes).toHaveLength(2);
    const placed = res.canvas.nodes.find((n) => n.id === res.nodeId)!;
    expect(placed.type).toBe('interpretation');
    expect(placed.provenance).toMatchObject({
      origin: 'ai',
      edited: true,
      ai: { feature: 'ai.interpret', model: 'Gemini Pro' },
    });
    expect(res.canvas.edges).toHaveLength(1);
    expect(res.canvas.edges[0]!.relationType).toBe('derived-from');
    expect(res.canvas.edges[0]!.source).toBe(res.nodeId);
    expect(res.canvas.edges[0]!.target).toBe(FINDING_1);
  });
});
