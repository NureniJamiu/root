import { beforeEach, describe, expect, it } from 'vitest';

import type { EvidenceItem } from '../../lib/evidence-record';
import { extractedProvenance } from '../model';
import { emptyCanvas } from '../mutators';
import type { PlaceableLibraryEntry } from '../placement';
import { canvasActions, useCanvasStore } from '../store';

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const FINDING_1_ID = '22222222-2222-4222-8222-222222222222';
const FINDING_2_ID = '33333333-3333-4333-8333-333333333333';
const VARIABLE_ID = '44444444-4444-4444-8444-444444444444';
const INTERP_ID = '55555555-5555-4555-8555-555555555555';

function makeAnchor(start: number, end: number, quote: string) {
  return {
    libraryEntryId: ENTRY_ID,
    version: 1,
    page: 2,
    start,
    end,
    quote,
  };
}

function makeFinding(
  id: string,
  text: string,
  reviewStatus: EvidenceItem['reviewStatus'] = 'accepted',
  start = 0,
): EvidenceItem {
  const anchor = makeAnchor(start, start + text.length, text);
  return {
    id,
    entryId: ENTRY_ID,
    dimensionId: 'findings',
    text,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus,
    anchor,
    provenance: extractedProvenance(anchor, { by: 'researcher' }),
  };
}

function makeVariable(
  id: string,
  text: string,
  variableRole?: string,
  reviewStatus: EvidenceItem['reviewStatus'] = 'verified',
): EvidenceItem {
  const anchor = makeAnchor(100, 100 + text.length, text);
  return {
    id,
    entryId: ENTRY_ID,
    dimensionId: 'variables',
    text,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus,
    ...(variableRole ? { variableRole } : {}),
    anchor,
    provenance: extractedProvenance(anchor, {
      by: 'ai',
      ai: { feature: 'ai.extract', model: 'gpt-4o', acceptedAt: '2026-01-01T00:00:00.000Z' },
    }),
  };
}

function makeInterpretation(
  id: string,
  text: string,
  derivesFrom: string[],
  reviewStatus: EvidenceItem['reviewStatus'] = 'accepted',
): EvidenceItem {
  const anchor = makeAnchor(200, 200 + text.length, text);
  return {
    id,
    entryId: ENTRY_ID,
    dimensionId: 'findings',
    text,
    itemKind: 'interpretation',
    confidence: 'partially-supported',
    reviewStatus,
    derivesFrom,
    anchor,
    provenance: extractedProvenance(anchor, { by: 'researcher' }),
  };
}

function makeEntry(items: EvidenceItem[] = []): PlaceableLibraryEntry {
  return {
    id: ENTRY_ID,
    metadata: {
      title: 'Sleep and Memory Consolidation',
      authors: ['Walker, Matthew', 'Stickgold, Robert'],
      year: 2024,
      container: 'Nature Neuroscience',
      volume: '27',
      issue: '4',
      pages: '110-124',
      doi: '10.1038/s41593-024-00001-x',
    },
    items,
  };
}

const getCanvas = () => useCanvasStore.getState().canvas;
const getSelection = () => useCanvasStore.getState().selection;

describe('canvasActions — Evidence Library placement', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
  });

  describe('placeSourceEntry', () => {
    it('adds one Source_Card with researcher provenance, libraryEntryId, and citationFromMetadata', () => {
      const entry = makeEntry();
      const beforeSnapshot = structuredClone(entry);

      const res = canvasActions.placeSourceEntry(entry, { inclusionStatus: 'accepted' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.created).toBe(true);
      expect(res.addedNodeIds).toEqual([res.nodeId]);
      expect(res.addedEdgeIds).toEqual([]);

      const nodes = getCanvas().nodes;
      expect(nodes).toHaveLength(1);
      const card = nodes[0]!;
      expect(card.id).toBe(res.nodeId);
      expect(card.type).toBe('source');
      expect(card.provenance).toEqual({ origin: 'researcher', edited: false });
      expect(card.fields).toEqual({ libraryEntryId: ENTRY_ID });
      expect(card.title).toBe('Sleep and Memory Consolidation');
      expect(card.source).toEqual({
        kind: 'article',
        title: 'Sleep and Memory Consolidation',
        authors: ['Walker, Matthew', 'Stickgold, Robert'],
        published: '2024',
        container: 'Nature Neuroscience',
        doi: '10.1038/s41593-024-00001-x',
      });
      expect(getSelection().nodeId).toBe(card.id);
      // Library record untouched
      expect(entry).toEqual(beforeSnapshot);
    });

    it('selects the existing Source_Card without duplicating or adding an undo step', () => {
      const entry = makeEntry();
      const first = canvasActions.placeSourceEntry(entry);
      expect(first.ok && first.created).toBe(true);
      if (!first.ok) return;

      canvasActions.select(null);
      const before = getCanvas();
      const second = canvasActions.placeSourceEntry(entry);

      expect(second).toEqual({
        ok: true,
        nodeId: first.nodeId,
        created: false,
        addedNodeIds: [],
        addedEdgeIds: [],
      });
      expect(getCanvas()).toBe(before);
      expect(getSelection().nodeId).toBe(first.nodeId);

      // One undo removes the original placement (proving the second call added no undo step)
      canvasActions.undo();
      expect(getCanvas().nodes).toHaveLength(0);
    });

    it('refuses placement when inclusionStatus is not accepted', () => {
      const entry = makeEntry();
      for (const status of ['candidate', 'rejected', null] as const) {
        const res = canvasActions.placeSourceEntry(entry, { inclusionStatus: status });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.reason).toBe('inclusion-not-accepted');
      }
      expect(getCanvas().nodes).toHaveLength(0);
    });
  });

  describe('placeEvidenceItem — findings & variables', () => {
    it('adds missing Source_Card, finding card with Extracted_Provenance, and extracted-from connector in one undo step', () => {
      const finding = makeFinding(FINDING_1_ID, 'Slow-wave sleep improves recall by 24%.');
      const entry = makeEntry([finding]);
      const entrySnapshot = structuredClone(entry);
      const findingSnapshot = structuredClone(finding);

      const res = canvasActions.placeEvidenceItem(finding, entry, { inclusionStatus: 'accepted' });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.created).toBe(true);
      expect(res.addedNodeIds).toHaveLength(2);
      expect(res.addedEdgeIds).toHaveLength(1);

      const c = getCanvas();
      expect(c.nodes).toHaveLength(2);
      expect(c.edges).toHaveLength(1);

      const sourceCard = c.nodes.find((n) => n.type === 'source')!;
      const findingCard = c.nodes.find((n) => n.type === 'finding')!;
      const edge = c.edges[0]!;

      expect(sourceCard.fields).toEqual({ libraryEntryId: ENTRY_ID });
      expect(findingCard.id).toBe(res.nodeId);
      expect(findingCard.title).toBe(finding.text);
      expect(findingCard.provenance).toEqual(finding.provenance);
      expect(edge.source).toBe(findingCard.id);
      expect(edge.target).toBe(sourceCard.id);
      expect(edge.relationType).toBe('extracted-from');
      expect(edge.provenance).toEqual({ origin: 'researcher', edited: false });
      expect(getSelection().nodeId).toBe(findingCard.id);

      // One undo removes both cards and the connector
      canvasActions.undo();
      expect(getCanvas().nodes).toHaveLength(0);
      expect(getCanvas().edges).toHaveLength(0);

      // One redo restores all of them
      canvasActions.redo();
      expect(getCanvas().nodes).toHaveLength(2);
      expect(getCanvas().edges).toHaveLength(1);

      // Library records completely unchanged
      expect(entry).toEqual(entrySnapshot);
      expect(finding).toEqual(findingSnapshot);
    });

    it('places a variable item with its variable role and reuses an existing Source_Card', () => {
      const variable = makeVariable(VARIABLE_ID, 'Sleep duration (hours)', 'independent', 'verified');
      const entry = makeEntry([variable]);

      const sourceRes = canvasActions.placeSourceEntry(entry);
      expect(sourceRes.ok).toBe(true);

      const varRes = canvasActions.placeEvidenceItem(variable, entry);
      expect(varRes.ok && varRes.created).toBe(true);
      if (!varRes.ok) return;

      const c = getCanvas();
      expect(c.nodes).toHaveLength(2);
      const varCard = c.nodes.find((n) => n.id === varRes.nodeId)!;
      expect(varCard.type).toBe('variable');
      expect(varCard.fields).toEqual({ role: 'independent' });
      expect(c.edges).toHaveLength(1);
      expect(c.edges[0]!.relationType).toBe('extracted-from');

      // Undo removes only the variable card + connector; Source_Card remains
      canvasActions.undo();
      expect(getCanvas().nodes).toHaveLength(1);
      expect(getCanvas().nodes[0]!.type).toBe('source');
      expect(getCanvas().edges).toHaveLength(0);
    });

    it('refuses candidate or rejected items without mutating canvas', () => {
      const candidate = makeFinding(FINDING_1_ID, 'Unreviewed finding', 'candidate');
      const rejected = makeFinding(FINDING_2_ID, 'Rejected finding', 'rejected');
      const entry = makeEntry([candidate, rejected]);

      const r1 = canvasActions.placeEvidenceItem(candidate, entry);
      const r2 = canvasActions.placeEvidenceItem(rejected, entry);
      expect(r1.ok).toBe(false);
      expect(r2.ok).toBe(false);
      if (!r1.ok) expect(r1.reason).toBe('item-not-accepted');
      if (!r2.ok) expect(r2.reason).toBe('item-not-accepted');
      expect(getCanvas().nodes).toHaveLength(0);
    });

    it('selects the existing Evidence_Card on re-placement without adding duplicates or undo steps', () => {
      const finding = makeFinding(FINDING_1_ID, 'Repeated placement test');
      const entry = makeEntry([finding]);

      const first = canvasActions.placeEvidenceItem(finding, entry);
      expect(first.ok && first.created).toBe(true);
      if (!first.ok) return;

      canvasActions.select(null);
      const before = getCanvas();
      const second = canvasActions.placeEvidenceItem(finding, entry);

      expect(second).toEqual({
        ok: true,
        nodeId: first.nodeId,
        created: false,
        addedNodeIds: [],
        addedEdgeIds: [],
      });
      expect(getCanvas()).toBe(before);
      expect(getSelection().nodeId).toBe(first.nodeId);

      // One undo removes the first placement completely
      canvasActions.undo();
      expect(getCanvas().nodes).toHaveLength(0);
    });
  });

  describe('placeEvidenceItem — interpretations', () => {
    it('refuses when any named derivesFrom item is candidate or rejected, with no mutation or undo step', () => {
      const acceptedFinding = makeFinding(FINDING_1_ID, 'Accepted finding', 'accepted', 0);
      const candidateFinding = makeFinding(FINDING_2_ID, 'Candidate finding', 'candidate', 40);
      const interp = makeInterpretation(INTERP_ID, 'Combined reading', [FINDING_1_ID, FINDING_2_ID]);
      const entry = makeEntry([acceptedFinding, candidateFinding, interp]);

      const res = canvasActions.placeEvidenceItem(interp, entry);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toBe('unaccepted-derives-from');
        expect(res.unacceptedItems).toHaveLength(1);
        expect(res.unacceptedItems![0]!.id).toBe(FINDING_2_ID);
        expect(res.message).toContain('Candidate finding');
      }
      expect(getCanvas().nodes).toHaveLength(0);
      expect(getCanvas().edges).toHaveLength(0);
    });

    it('places interpretation, missing stated finding cards, Source_Card, and all connectors as one undo step', () => {
      const f1 = makeFinding(FINDING_1_ID, 'Finding one', 'accepted', 0);
      const f2 = makeFinding(FINDING_2_ID, 'Finding two', 'verified', 40);
      const interp = makeInterpretation(INTERP_ID, 'Synthesis of both findings', [FINDING_1_ID, FINDING_2_ID]);
      const entry = makeEntry([f1, f2, interp]);

      const res = canvasActions.placeEvidenceItem(interp, entry);
      expect(res.ok && res.created).toBe(true);
      if (!res.ok) return;

      const c = getCanvas();
      // 1 source + 2 findings + 1 interpretation = 4 nodes
      expect(c.nodes).toHaveLength(4);
      // 2 extracted-from + 2 derived-from = 4 edges
      expect(c.edges).toHaveLength(4);

      const interpCard = c.nodes.find((n) => n.id === res.nodeId)!;
      expect(interpCard.type).toBe('interpretation');
      expect(interpCard.provenance).toEqual(interp.provenance);

      const derivedEdges = c.edges.filter((e) => e.relationType === 'derived-from');
      expect(derivedEdges).toHaveLength(2);
      for (const e of derivedEdges) {
        expect(e.source).toBe(interpCard.id);
        expect(e.provenance).toEqual({ origin: 'researcher', edited: false });
      }

      const extractedEdges = c.edges.filter((e) => e.relationType === 'extracted-from');
      expect(extractedEdges).toHaveLength(2);

      // One undo removes all 4 nodes and 4 edges
      canvasActions.undo();
      expect(getCanvas().nodes).toHaveLength(0);
      expect(getCanvas().edges).toHaveLength(0);

      // One redo restores all 4 nodes and 4 edges
      canvasActions.redo();
      expect(getCanvas().nodes).toHaveLength(4);
      expect(getCanvas().edges).toHaveLength(4);
    });
  });
});
