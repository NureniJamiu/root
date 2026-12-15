import { describe, expect, test } from 'vitest';

import {
  STAGE_IDS,
  aiProvenance,
  buildReadinessReport,
  emptyCanvas,
  extractedProvenance,
  researcherProvenance,
} from '../index';
import type { Canvas, Edge, Node, PassageAnchor } from '../index';

const NOW = '2026-12-01T00:00:00.000Z';

const anchor1: PassageAnchor = {
  libraryEntryId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  page: 2,
  start: 0,
  end: 20,
  quote: 'Quoted passage text.',
};

function makeNode(overrides: Partial<Node> & { id: string; type: Node['type']; title: string }): Node {
  return {
    body: '',
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeEdge(overrides: Partial<Edge> & { id: string; source: string; target: string }): Edge {
  return {
    sourceSide: 'right',
    targetSide: 'left',
    sourcePinned: false,
    targetPinned: false,
    relationType: 'related-to',
    provenance: researcherProvenance(),
    ...overrides,
  };
}

describe('buildReadinessReport', () => {
  test('rolls up all 8 stages, three-way severity counts, provenance, dismissals, and carries no numeric score', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      title: 'Test study',
      nodes: [
        makeNode({ id: 'n1', type: 'objective', title: 'Obj 1', provenance: researcherProvenance() }),
        makeNode({
          id: 'n2',
          type: 'finding',
          title: 'Local finding',
          provenance: { ...aiProvenance({ feature: 'ai.capture', model: 'Gemini', acceptedAt: NOW }), edited: true },
        }),
        makeNode({
          id: 'n3',
          type: 'finding',
          title: 'Ext finding',
          provenance: extractedProvenance(anchor1, { by: 'ai', ai: { feature: 'ai.extract', model: 'Gemini', acceptedAt: NOW } }),
        }),
      ],
      edges: [
        makeEdge({ id: 'e1', source: 'n2', target: 'n3', relationType: 'consistent-with' }),
        makeEdge({ id: 'e2', source: 'n2', target: 'n3', relationType: 'conflicts-with' }),
      ],
    };

    const report = buildReadinessReport({
      canvas,
      deterministicItems: [
        {
          key: 'rule:objective-without-rq:n1:',
          fingerprint: 'fp1',
          kind: 'rule',
          severity: 'error',
          stage: 'problem',
          ruleId: 'objective-without-rq',
          ruleVersion: 1,
          title: 'No research question: Obj 1',
          description: 'Missing RQ.',
          nodeIds: ['n1'],
          edgeIds: [],
          entryIds: [],
        },
        {
          key: 'conflict:e2',
          fingerprint: 'fp2',
          kind: 'conflict',
          severity: 'needs-human-judgment',
          stage: 'interpretation',
          title: 'Literature conflict: Local finding ↔ Ext finding',
          description: 'Conflict.',
          nodeIds: ['n2', 'n3'],
          edgeIds: ['e2'],
          entryIds: [],
          anchors: [{ label: 'Ext finding', anchor: anchor1 }],
        },
        {
          key: 'rule:finding-dangling:n2:',
          fingerprint: 'fp3',
          kind: 'rule',
          severity: 'error',
          stage: 'literature',
          ruleId: 'finding-dangling',
          ruleVersion: 1,
          title: 'Dismissed rule',
          description: 'Dismissed.',
          nodeIds: ['n2'],
          edgeIds: [],
          entryIds: [],
        },
      ],
      aiItems: [
        {
          key: 'ai:review:0',
          fingerprint: 'fp-ai-1',
          severity: 'weakness',
          stage: 'interpretation',
          aiKind: 'claim-mismatch',
          title: 'Claim mismatch',
          description: 'Passage does not establish causality.',
          nodeIds: ['n2'],
          entryIds: [anchor1.libraryEntryId],
          docRefs: [],
          anchors: [{ label: 'Source', anchor: anchor1 }],
        },
        {
          key: 'ai:review:1',
          fingerprint: 'fp-ai-2',
          severity: 'needs-human-judgment',
          stage: 'methodology',
          aiKind: 'judgment',
          title: 'Sample size adequacy',
          description: 'Supervisor should confirm N=30 suffices.',
          nodeIds: [],
          entryIds: [],
          docRefs: [],
          anchors: [],
        },
      ],
      dismissed: {
        'rule:finding-dangling:n2:': 'fp3',
      },
      libraryStats: {
        acceptedSources: 2,
        metadataOnlySources: 1,
        incompleteCitations: 0,
      },
    });

    expect(report.stages.map((s) => s.stage)).toEqual(STAGE_IDS);
    expect(report.counts).toEqual({
      error: 1,
      weakness: 1,
      needsHumanJudgment: 2,
      dismissed: 1,
    });
    expect(report.activeItems).toHaveLength(4);
    expect(report.items).toHaveLength(5);

    const problemStage = report.stages.find((s) => s.stage === 'problem')!;
    expect(problemStage.counts).toEqual({ error: 1, weakness: 0, needsHumanJudgment: 0 });
    const interpStage = report.stages.find((s) => s.stage === 'interpretation')!;
    expect(interpStage.counts).toEqual({ error: 0, weakness: 1, needsHumanJudgment: 1 });

    expect(report.provenance).toEqual({
      totalNodes: 3,
      byOrigin: { researcher: 1, ai: 1, extracted: 1, import: 0, unrecorded: 0 },
      aiEdited: 1,
      acceptedSources: 2,
      metadataOnlySources: 1,
      incompleteCitations: 0,
      consistentLinks: 1,
      conflictLinks: 1,
      contradictionLinks: 0,
    });

    // No score out of 100 or percentage anywhere on the report object.
    expect('score' in report).toBe(false);
    expect('percentage' in report).toBe(false);
  });
});
