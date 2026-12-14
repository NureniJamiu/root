import { beforeEach, describe, expect, test } from 'vitest';

import type { MethodologyCandidateEdge, MethodologyCandidateNode } from '../../lib/ai/contracts';
import { addNode, canvasActions, emptyCanvas, useCanvasStore } from '../index';

describe('node-by-node methodology candidate acceptance (§7b)', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
  });

  test('accepts candidates one by one with AI rationale provenance, wires ready edges, and supports single-step undo', () => {
    const seeded = addNode(emptyCanvas(), {
      position: { x: 100, y: 100 },
      type: 'objective',
      title: 'Measure study habits',
    });
    const objId = seeded.nodes[0]!.id;
    canvasActions.loadCanvas(seeded);

    const candInst: MethodologyCandidateNode = {
      key: 'm_inst',
      type: 'instrument',
      title: 'Student Questionnaire',
      body: '15-item structured questionnaire.',
      fields: { kind: 'questionnaire' },
      rationale: {
        justification: 'Standardised questionnaire scales efficiently across cohorts.',
        ruledOut: [{ option: 'Unstructured interviews', reason: 'Cannot quantify prevalence across 200 students.' }],
      },
    };

    const candItem: MethodologyCandidateNode = {
      key: 'm_item',
      type: 'instrument-item',
      title: 'Weekly hours spent reviewing lecture notes',
      body: '',
      fields: { responseFormat: 'numeric', required: true },
      rationale: {
        justification: 'Directly quantifies study time for Objective 1.',
        ruledOut: [{ option: 'Binary yes/no', reason: 'Loses continuous distribution.' }],
      },
    };

    const edges: MethodologyCandidateEdge[] = [
      { from: 'm_inst', to: 'm_item', relationType: 'contains-item' },
      { from: 'm_item', to: objId, relationType: 'addresses' },
    ];

    const acceptedByKey = new Map<string, string>();

    // 1. Accept the instrument first: m_item is not accepted yet, so no dangling edge is created!
    const res1 = canvasActions.acceptMethodologyNode({
      candidate: candInst,
      edges,
      acceptedByKey,
      model: 'Claude Sonnet',
      editedBeforeAccept: false,
    });
    expect(res1).not.toBeNull();
    acceptedByKey.set('m_inst', res1!.nodeId);

    let canvas = useCanvasStore.getState().canvas;
    expect(canvas.nodes).toHaveLength(2);
    expect(canvas.edges).toHaveLength(0);
    const placedInst = canvas.nodes.find((n) => n.id === res1!.nodeId)!;
    expect(placedInst.provenance).toMatchObject({
      origin: 'ai',
      edited: false,
      ai: {
        feature: 'ai.methodology',
        model: 'Claude Sonnet',
        rationale: candInst.rationale,
      },
    });

    // 2. Accept the item (edited inline before accepting): wires BOTH m_inst -> m_item AND m_item -> objId!
    const res2 = canvasActions.acceptMethodologyNode({
      candidate: { ...candItem, title: 'Edited: Weekly study hours' },
      edges,
      acceptedByKey,
      model: 'Claude Sonnet',
      editedBeforeAccept: true,
    });
    expect(res2).not.toBeNull();
    expect(res2!.addedEdgeIds).toHaveLength(2);

    canvas = useCanvasStore.getState().canvas;
    expect(canvas.nodes).toHaveLength(3);
    expect(canvas.edges).toHaveLength(2);
    const placedItem = canvas.nodes.find((n) => n.id === res2!.nodeId)!;
    expect(placedItem.provenance.edited).toBe(true);
    expect(canvas.edges.map((e) => e.relationType).sort()).toEqual(['addresses', 'contains-item']);

    // 3. Single undo removes candItem and both its connectors cleanly.
    canvasActions.undo();
    canvas = useCanvasStore.getState().canvas;
    expect(canvas.nodes).toHaveLength(2);
    expect(canvas.edges).toHaveLength(0);
  });
});
