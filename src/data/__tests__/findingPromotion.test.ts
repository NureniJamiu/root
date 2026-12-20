import { describe, expect, test } from 'vitest';

import {
  canvasSchema,
  emptyCanvas,
  promoteAnalysisFinding,
  promoteThemeFinding,
  researcherProvenance,
} from '../index';
import type { Canvas, Node } from '../index';

const NOW = '2026-12-19T10:00:00.000Z';
const RQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DS_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const DS_2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const RESULT_1 = '11111111-1111-4111-8111-111111111111';
const THEME_1 = '22222222-2222-4222-8222-222222222222';
const OBJ = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function node(id: string, type: Node['type'], title: string, x = 100): Node {
  return {
    id,
    type,
    title,
    body: '',
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x, y: 100 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function baseCanvas(): Canvas {
  return {
    ...emptyCanvas(),
    nodes: [
      node(OBJ, 'objective', 'Understand handoffs'),
      node(RQ, 'research-question', 'How do handoffs fail?', 500),
    ],
    edges: [],
  };
}

const SHA = 'a'.repeat(64);

describe('findingPromotion', () => {
  test('promotes an analysis result to a researcher Finding with traceability fields', () => {
    const canvas = baseCanvas();
    const out = promoteAnalysisFinding(canvas, {
      id: RESULT_1,
      title: 'Welch t-test',
      technique: 'welch-t',
      family: 'parametric-comparison',
      datasetId: DS_1,
      datasetVersionNumber: 2,
      dataSha256: SHA,
      summary: 'Group B scored higher than Group A.',
      warnings: ['Normality could not be established.'],
    });

    expect(out.canvas.nodes).toHaveLength(3);
    const finding = out.canvas.nodes[2]!;
    expect(finding.type).toBe('finding');
    expect(finding.title).toBe('Welch t-test');
    expect(finding.body).toContain('Group B scored higher');
    expect(finding.body).toContain('Normality could not be established.');
    expect(finding.provenance).toEqual({ origin: 'researcher', edited: false });
    expect(finding.fields).toMatchObject({
      datasetId: DS_1,
      datasetVersionNumber: 2,
      dataSha256: SHA,
      analysisResultId: RESULT_1,
    });
    expect(() => canvasSchema.parse(out.canvas)).not.toThrow();
  });

  test('promotes a theme with contrasting perspective and answers linked research questions', () => {
    const canvas = baseCanvas();
    const out = promoteThemeFinding(canvas, {
      id: THEME_1,
      title: 'Handoff fragility',
      description: 'Warm handoffs break down under time pressure.',
      datasetId: DS_2,
      datasetVersionNumber: 1,
      dataSha256: SHA,
      contrastingPerspective: 'Some teams keep a written checklist that works.',
      researchQuestionNodeIds: [RQ, 'missing-node'],
      objectiveNodeIds: [OBJ],
    });

    const finding = out.canvas.nodes.find((n) => n.id === out.nodeId)!;
    expect(finding.type).toBe('finding');
    expect(finding.body).toContain('Warm handoffs break down');
    expect(finding.body).toContain('written checklist');
    expect(finding.fields).toMatchObject({
      datasetId: DS_2,
      datasetVersionNumber: 1,
      dataSha256: SHA,
      qualitativeThemeId: THEME_1,
    });
    // Only the real RQ is linked with an `answers` edge.
    expect(out.edgeIds).toHaveLength(1);
    const edge = out.canvas.edges[0]!;
    expect(edge).toMatchObject({ source: finding.id, target: RQ, relationType: 'answers' });
    expect(out.canvas.edges).toHaveLength(1);
    expect(() => canvasSchema.parse(out.canvas)).not.toThrow();
  });

  test('places a finding beside an anchor node without overlapping existing cards', () => {
    const canvas = baseCanvas();
    const out = promoteAnalysisFinding(
      canvas,
      {
        id: '33333333-3333-4333-8333-333333333333',
        title: 'Descriptives',
        technique: 'descriptives',
        family: 'descriptive',
        datasetId: DS_1,
        datasetVersionNumber: 1,
        dataSha256: SHA,
        summary: 'Mean score 4.2.',
      },
      { anchorNodeId: RQ },
    );
    const finding = out.canvas.nodes.find((n) => n.id === out.nodeId)!;
    expect(finding.position.x).not.toBe(canvas.nodes.find((n) => n.id === RQ)!.position.x);
  });
});
