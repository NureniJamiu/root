import { beforeEach, describe, expect, it } from 'vitest';

import type { ObserveItem } from '../../lib/ai/contracts';
import type { PassageAnchor } from '../anchor';
import {
  STALE_OBSERVE_NOTICE,
  aiProposalActions,
  applyObserveProposal,
  buildObserveProposal,
  includedObserveItems,
  useAiProposalStore,
} from '../aiProposals';
import type { ObserveValidationContext } from '../aiProposals';
import { emptyCanvas } from '../mutators';
import { canvasActions, useCanvasStore } from '../store';
import type { NodeType, UUID } from '../types';

const ENTRY_A = '11111111-1111-4111-8111-111111111111';
const ENTRY_B = '22222222-2222-4222-8222-222222222222';
const ENTRY_GONE = '33333333-3333-4333-8333-333333333333';
const MISSING_CARD_ID = '99999999-9999-4999-8999-999999999999';

const canvas = () => useCanvasStore.getState().canvas;

function makeAnchor(over: Partial<PassageAnchor> = {}): PassageAnchor {
  return {
    libraryEntryId: ENTRY_A,
    version: 1,
    page: 2,
    start: 10,
    end: 48,
    quote: 'Participants reported lower recall.',
    ...over,
  };
}

function addCard(type: NodeType, title: string, x = 0, y = 0): UUID {
  canvasActions.addNode({ x, y });
  const id = canvas().nodes[canvas().nodes.length - 1]!.id;
  canvasActions.updateNode(id, { type, title });
  canvasActions.closeEditor();
  return id;
}

function makeObservation(over: Partial<ObserveItem> = {}): ObserveItem {
  return {
    title: 'Cross-paper recall theme',
    text: 'Two sources point to a shared recall effect.',
    citedAnchors: [makeAnchor()],
    ...over,
  };
}

describe('ai.observe ghost proposals', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
    aiProposalActions.clear();
  });

  it('adds included Theme_Cards and anchored connectors with ai.observe provenance in one undo/redo step', () => {
    const sourceId = addCard('source', 'Smith 2024', 0, 0);
    const findingId = addCard('finding', 'Lower recall in Group B', 0, 200);
    const rqId = addCard('research-question', 'How does load affect recall?', 600, 0);

    const anchorA = makeAnchor({ libraryEntryId: ENTRY_A, page: 3, start: 20, end: 55, quote: 'Load reduced recall.' });
    const anchorB = makeAnchor({ libraryEntryId: ENTRY_B, page: 5, start: 100, end: 140, quote: 'Consistent with cognitive load.' });

    const observation = makeObservation({
      citedAnchors: [anchorA, anchorB],
      themes: [
        { key: 't1', title: 'Cognitive load', body: 'Shared mechanism across studies.' },
        { key: 't2', title: 'Recall decay', body: 'Delayed testing magnifies drop.' },
      ],
      connectors: [
        { source: sourceId, target: 't1', relation: 'supports', anchor: anchorA },
        { source: findingId, target: 't2', relation: 'supports', anchor: anchorB },
        { source: 't1', target: rqId, relation: 'addresses' },
        { source: sourceId, target: findingId, relation: 'notes-limitation', anchor: anchorA },
      ],
    });

    const beforeAccept = canvas();
    expect(beforeAccept.nodes).toHaveLength(3);
    expect(beforeAccept.edges).toHaveLength(0);

    const staged = aiProposalActions.proposeObserve(observation, {
      modelLabel: 'Gemini 2.5 Pro',
      positions: new Map([
        ['t1', { x: 300, y: 0 }],
        ['t2', { x: 300, y: 200 }],
      ]),
    });

    // Staging never touches the canvas.
    expect(canvas().nodes).toHaveLength(3);
    expect(canvas().edges).toHaveLength(0);
    expect(staged.notice).toBeNull();
    expect(useAiProposalStore.getState().observeProposal).toEqual(staged);

    const acceptedAt = '2026-04-01T12:00:00.000Z';
    const result = aiProposalActions.acceptObserve({ acceptedAt });

    expect(result.notice).toBeNull();
    expect(result.keepObservation).toBe(false);
    expect(result.skipped).toEqual([]);
    expect(result.staleEndpoints).toEqual([]);
    expect(Object.keys(result.themeIds)).toEqual(['t1', 't2']);
    expect(Object.keys(result.connectorIds)).toEqual(['c0', 'c1', 'c2', 'c3']);
    expect(useAiProposalStore.getState().observeProposal).toBeNull();
    expect(useAiProposalStore.getState().observeNotice).toBeNull();

    const afterAccept = canvas();
    expect(afterAccept.nodes).toHaveLength(5);
    expect(afterAccept.edges).toHaveLength(4);

    // Existing cards retain researcher provenance.
    expect(afterAccept.nodes.find((n) => n.id === sourceId)!.provenance.origin).toBe('researcher');

    const expectedProvenance = {
      origin: 'ai',
      ai: { feature: 'ai.observe', model: 'Gemini 2.5 Pro', acceptedAt },
      edited: false,
    };

    const t1Node = afterAccept.nodes.find((n) => n.id === result.themeIds.t1)!;
    const t2Node = afterAccept.nodes.find((n) => n.id === result.themeIds.t2)!;
    expect(t1Node).toMatchObject({
      type: 'theme',
      title: 'Cognitive load',
      body: 'Shared mechanism across studies.',
      position: { x: 300, y: 0 },
      provenance: expectedProvenance,
    });
    expect(t2Node).toMatchObject({
      type: 'theme',
      title: 'Recall decay',
      position: { x: 300, y: 200 },
      provenance: expectedProvenance,
    });

    const e0 = afterAccept.edges.find((e) => e.id === result.connectorIds.c0)!;
    const e1 = afterAccept.edges.find((e) => e.id === result.connectorIds.c1)!;
    const e2 = afterAccept.edges.find((e) => e.id === result.connectorIds.c2)!;
    const e3 = afterAccept.edges.find((e) => e.id === result.connectorIds.c3)!;

    expect(e0).toMatchObject({
      source: sourceId,
      target: result.themeIds.t1,
      relationType: 'supports',
      anchor: anchorA,
      provenance: expectedProvenance,
    });
    expect(e1).toMatchObject({
      source: findingId,
      target: result.themeIds.t2,
      relationType: 'supports',
      anchor: anchorB,
      provenance: expectedProvenance,
    });
    expect(e2).toMatchObject({
      source: result.themeIds.t1,
      target: rqId,
      relationType: 'addresses',
      provenance: expectedProvenance,
    });
    expect(e2.anchor).toBeUndefined();
    expect(e3).toMatchObject({
      source: sourceId,
      target: findingId,
      relationType: 'notes-limitation',
      anchor: anchorA,
      provenance: expectedProvenance,
    });

    // One single undo step reverts all added Theme_Cards and connectors at once.
    canvasActions.undo();
    expect(canvas().nodes).toHaveLength(3);
    expect(canvas().edges).toHaveLength(0);
    expect(canvas().nodes.map((n) => n.id)).toEqual(beforeAccept.nodes.map((n) => n.id));

    // One single redo step restores all of them with anchors and provenance intact.
    canvasActions.redo();
    expect(canvas().nodes).toHaveLength(5);
    expect(canvas().edges).toHaveLength(4);
    expect(canvas().edges.find((e) => e.id === result.connectorIds.c0)?.anchor).toEqual(anchorA);
    expect(canvas().nodes.find((n) => n.id === result.themeIds.t1)?.provenance).toEqual(expectedProvenance);
  });

  it('toggling off a theme excludes it and all touching connectors; toggling off a connector excludes only that connector', () => {
    const sourceId = addCard('source', 'Paper A', 0, 0);
    const findingId = addCard('finding', 'Finding 1', 0, 200);
    const anchor = makeAnchor();

    const observation = makeObservation({
      themes: [
        { key: 't1', title: 'Theme One', body: '' },
        { key: 't2', title: 'Theme Two', body: '' },
      ],
      connectors: [
        { source: sourceId, target: 't1', relation: 'supports', anchor }, // c0 touches t1
        { source: 't1', target: 't2', relation: 'related-to' }, // c1 touches t1 & t2
        { source: findingId, target: 't2', relation: 'supports', anchor }, // c2 touches t2 only
        { source: sourceId, target: findingId, relation: 'notes-limitation', anchor }, // c3 existing-to-existing
      ],
    });

    aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model' });

    // Exclude theme t1 -> drops t1, c0, and c1; keeps t2, c2, c3.
    aiProposalActions.toggleObserveTheme('t1');
    const afterThemeOff = includedObserveItems(useAiProposalStore.getState().observeProposal!);
    expect(afterThemeOff.themes.map((t) => t.key)).toEqual(['t2']);
    expect(afterThemeOff.connectors.map((c) => c.key)).toEqual(['c2', 'c3']);

    // Exclude connector c3 -> drops only c3; t2 and c2 remain.
    aiProposalActions.toggleObserveConnector('c3');
    const afterConnOff = includedObserveItems(useAiProposalStore.getState().observeProposal!);
    expect(afterConnOff.themes.map((t) => t.key)).toEqual(['t2']);
    expect(afterConnOff.connectors.map((c) => c.key)).toEqual(['c2']);

    // Toggling c3 back on restores it.
    aiProposalActions.toggleObserveConnector('c3');
    expect(includedObserveItems(useAiProposalStore.getState().observeProposal!).connectors.map((c) => c.key)).toEqual([
      'c2',
      'c3',
    ]);

    // Toggle c2 off and accept: only t2 and c3 are added to the canvas.
    aiProposalActions.toggleObserveConnector('c2');
    const result = aiProposalActions.acceptObserve({ acceptedAt: '2026-04-01T12:00:00.000Z' });
    expect(Object.keys(result.themeIds)).toEqual(['t2']);
    expect(Object.keys(result.connectorIds)).toEqual(['c3']);
    expect(canvas().nodes.filter((n) => n.type === 'theme')).toHaveLength(1);
    expect(canvas().edges).toHaveLength(1);
    expect(canvas().edges[0]).toMatchObject({ source: sourceId, target: findingId, relationType: 'notes-limitation' });
  });

  it('skips a connector whose endpoint card is missing at proposal time and surfaces STALE_OBSERVE_NOTICE', () => {
    const sourceId = addCard('source', 'Existing Paper', 0, 0);
    const anchor = makeAnchor();

    const observation = makeObservation({
      themes: [{ key: 't1', title: 'Valid Theme', body: '' }],
      connectors: [
        { source: sourceId, target: 't1', relation: 'supports', anchor },
        { source: sourceId, target: MISSING_CARD_ID, relation: 'supports', anchor },
      ],
    });

    const staged = aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model' });

    expect(staged.connectors.map((c) => c.key)).toEqual(['c0']);
    expect(staged.skipped).toEqual([
      {
        key: 'c1',
        source: sourceId,
        target: MISSING_CARD_ID,
        relation: 'supports',
        reason: 'missing-target',
        missingEndpoints: [MISSING_CARD_ID],
      },
    ]);
    expect(staged.staleEndpoints).toEqual([MISSING_CARD_ID]);
    expect(staged.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);

    const result = aiProposalActions.acceptObserve();
    expect(Object.keys(result.themeIds)).toEqual(['t1']);
    expect(Object.keys(result.connectorIds)).toEqual(['c0']);
    expect(result.skipped).toHaveLength(1);
    expect(result.staleEndpoints).toEqual([MISSING_CARD_ID]);
    expect(result.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(result.keepObservation).toBe(true);
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);
    expect(canvas().edges).toHaveLength(1);
  });

  it('stages no ghost proposal when all proposed connectors have missing endpoints at proposal time', () => {
    const observation = makeObservation({
      connectors: [{ source: MISSING_CARD_ID, target: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', relation: 'supports' }],
    });

    const staged = aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model' });
    expect(staged.themes).toEqual([]);
    expect(staged.connectors).toEqual([]);
    expect(staged.skipped).toHaveLength(1);
    expect(staged.skipped[0]!.reason).toBe('missing-endpoints');
    expect(staged.staleEndpoints).toContain(MISSING_CARD_ID);
    expect(staged.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(useAiProposalStore.getState().observeProposal).toBeNull();
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);
  });

  it('skips a connector whose endpoint card is deleted between propose and accept', () => {
    const sourceId = addCard('source', 'Paper to be deleted', 0, 0);
    const findingId = addCard('finding', 'Remaining finding', 300, 0);
    const anchor = makeAnchor();

    const observation = makeObservation({
      themes: [{ key: 't1', title: 'Theme A', body: '' }],
      connectors: [
        { source: sourceId, target: 't1', relation: 'supports', anchor },
        { source: findingId, target: 't1', relation: 'supports', anchor },
      ],
    });

    const staged = aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model' });
    expect(staged.notice).toBeNull();
    expect(staged.connectors).toHaveLength(2);

    // Researcher deletes the source card before pressing Accept.
    canvasActions.deleteNodeOnly(sourceId);

    const result = aiProposalActions.acceptObserve();

    expect(Object.keys(result.themeIds)).toEqual(['t1']);
    expect(Object.keys(result.connectorIds)).toEqual(['c1']);
    expect(result.skipped).toEqual([
      {
        key: 'c0',
        source: sourceId,
        target: 't1',
        relation: 'supports',
        reason: 'missing-source',
        missingEndpoints: [sourceId],
      },
    ]);
    expect(result.staleEndpoints).toEqual([sourceId]);
    expect(result.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(result.keepObservation).toBe(true);
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);

    // Only the valid connector (findingId -> t1) was added.
    expect(canvas().edges).toHaveLength(1);
    expect(canvas().edges[0]).toMatchObject({
      source: findingId,
      target: result.themeIds.t1,
      relationType: 'supports',
      anchor,
    });
  });

  it('skips a connector citing an anchor missing from ObserveValidationContext (validAnchors) at proposal time', () => {
    const sourceId = addCard('source', 'Paper A', 0, 0);
    const validAnchor = makeAnchor({ libraryEntryId: ENTRY_A });
    const staleAnchor = makeAnchor({ libraryEntryId: ENTRY_GONE, quote: 'Removed passage.' });

    const context: ObserveValidationContext = {
      validAnchors: [validAnchor],
    };

    const observation = makeObservation({
      citedAnchors: [validAnchor],
      themes: [{ key: 't1', title: 'Theme', body: '' }],
      connectors: [
        { source: sourceId, target: 't1', relation: 'supports', anchor: validAnchor },
        { source: sourceId, target: 't1', relation: 'contradicts', anchor: staleAnchor },
      ],
    });

    const built = buildObserveProposal(observation, canvas(), { modelLabel: 'Test model', context });

    expect(built.connectors.map((c) => c.key)).toEqual(['c0']);
    expect(built.skipped).toEqual([
      {
        key: 'c1',
        source: sourceId,
        target: 't1',
        relation: 'contradicts',
        reason: 'missing-evidence-item',
        missingEndpoints: [ENTRY_GONE],
      },
    ]);
    expect(built.staleEndpoints).toEqual([ENTRY_GONE]);
    expect(built.notice).toBe(STALE_OBSERVE_NOTICE);
  });

  it('skips a connector whose library entry is no longer accepted in ObserveValidationContext at accept time', () => {
    const sourceId = addCard('source', 'Paper A', 0, 0);
    const anchor = makeAnchor({ libraryEntryId: ENTRY_A, version: 1 });

    const validContext: ObserveValidationContext = {
      validAnchors: [anchor],
      library: {
        inclusions: new Map([[ENTRY_A, 'accepted']]),
        entries: new Map([[ENTRY_A, new Set([1])]]),
      },
    };

    const observation = makeObservation({
      citedAnchors: [anchor],
      themes: [{ key: 't1', title: 'Theme', body: '' }],
      connectors: [{ source: sourceId, target: 't1', relation: 'supports', anchor }],
    });

    aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model', context: validContext });
    expect(useAiProposalStore.getState().observeNotice).toBeNull();

    // Before accept, the entry's inclusion is changed to 'rejected'.
    const staleLibraryContext: ObserveValidationContext = {
      validAnchors: [anchor],
      library: {
        inclusions: new Map([[ENTRY_A, 'rejected']]),
        entries: new Map([[ENTRY_A, new Set([1])]]),
      },
    };

    const result = aiProposalActions.acceptObserve({ context: staleLibraryContext });

    expect(Object.keys(result.themeIds)).toEqual(['t1']);
    expect(Object.keys(result.connectorIds)).toEqual([]);
    expect(result.skipped).toEqual([
      {
        key: 'c0',
        source: sourceId,
        target: 't1',
        relation: 'supports',
        reason: 'missing-evidence-item',
        missingEndpoints: [ENTRY_A],
      },
    ]);
    expect(result.staleEndpoints).toEqual([ENTRY_A]);
    expect(result.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(result.keepObservation).toBe(true);
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);
    expect(canvas().edges).toHaveLength(0);
  });

  it('stages nothing and reports STALE_OBSERVE_NOTICE when all cited anchors of an observation are stale', () => {
    const sourceId = addCard('source', 'Paper A', 0, 0);
    const goneAnchor = makeAnchor({ libraryEntryId: ENTRY_GONE });

    const context: ObserveValidationContext = {
      validAnchors: [makeAnchor({ libraryEntryId: ENTRY_A })],
    };

    const observation = makeObservation({
      citedAnchors: [goneAnchor],
      themes: [{ key: 't1', title: 'Stale Theme', body: '' }],
      connectors: [{ source: sourceId, target: 't1', relation: 'supports', anchor: goneAnchor }],
    });

    const staged = aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model', context });

    expect(staged.themes).toEqual([]);
    expect(staged.connectors).toEqual([]);
    expect(staged.skipped).toEqual([
      {
        key: 'c0',
        source: sourceId,
        target: 't1',
        relation: 'supports',
        reason: 'missing-evidence-item',
        missingEndpoints: [ENTRY_GONE],
      },
    ]);
    expect(staged.staleEndpoints).toEqual([ENTRY_GONE]);
    expect(staged.notice).toBe(STALE_OBSERVE_NOTICE);
    expect(useAiProposalStore.getState().observeProposal).toBeNull();
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);
  });

  it('downgrades disallowed connector relations to related-to per Requirement 18.7', () => {
    const topicId = addCard('topic', 'Research Area', 0, 0);
    const questionId = addCard('question', 'Open Question', 300, 0);
    const sourceId = addCard('source', 'Paper A', 0, 200);
    const anchor = makeAnchor();

    const observation = makeObservation({
      themes: [{ key: 't1', title: 'Emerging Theme', body: '' }],
      connectors: [
        // Allowed: source -> theme with 'supports'
        { source: sourceId, target: 't1', relation: 'supports', anchor },
        // Disallowed: topic -> theme with 'contradicts' -> downgrades to 'related-to'
        { source: topicId, target: 't1', relation: 'contradicts' },
        // Disallowed: source -> question with 'extracted-from' -> downgrades to 'related-to'
        { source: sourceId, target: questionId, relation: 'extracted-from' },
        // Null relation -> becomes 'related-to'
        { source: topicId, target: questionId, relation: null },
      ],
    });

    const staged = aiProposalActions.proposeObserve(observation, { modelLabel: 'Test model' });
    expect(staged.connectors.map((c) => [c.key, c.relation])).toEqual([
      ['c0', 'supports'],
      ['c1', 'related-to'],
      ['c2', 'related-to'],
      ['c3', 'related-to'],
    ]);

    const result = aiProposalActions.acceptObserve();
    expect(canvas().edges.find((e) => e.id === result.connectorIds.c0)!.relationType).toBe('supports');
    expect(canvas().edges.find((e) => e.id === result.connectorIds.c1)!.relationType).toBe('related-to');
    expect(canvas().edges.find((e) => e.id === result.connectorIds.c2)!.relationType).toBe('related-to');
    expect(canvas().edges.find((e) => e.id === result.connectorIds.c3)!.relationType).toBe('related-to');

    // Also verify applyObserveProposal downgrades if a card's type changes before accept.
    const findingId = addCard('finding', 'Finding', 600, 0);
    const proposal = buildObserveProposal(
      makeObservation({
        themes: [{ key: 't2', title: 'Theme 2', body: '' }],
        connectors: [{ source: findingId, target: 't2', relation: 'supports' }],
      }),
      canvas(),
      { modelLabel: 'Test model' },
    );
    expect(proposal.connectors[0]!.relation).toBe('supports');

    // Retype the finding card to 'topic', where 'supports' -> 'theme' is disallowed.
    canvasActions.updateNode(findingId, { type: 'topic' });
    const applied = applyObserveProposal(canvas(), proposal, { acceptedAt: '2026-04-01T12:00:00.000Z' });
    const addedEdge = applied.canvas.edges.find((e) => e.id === applied.connectorIds.c0)!;
    expect(addedEdge.relationType).toBe('related-to');
  });

  it('clears staged observe proposals without mutating the canvas and allows dismissing observeNotice', () => {
    const sourceId = addCard('source', 'Paper A', 0, 0);
    aiProposalActions.proposeObserve(
      makeObservation({
        themes: [{ key: 't1', title: 'Theme', body: '' }],
        connectors: [{ source: sourceId, target: MISSING_CARD_ID, relation: 'supports' }],
      }),
      { modelLabel: '' },
    );

    expect(useAiProposalStore.getState().observeProposal).not.toBeNull();
    expect(useAiProposalStore.getState().observeNotice).toBe(STALE_OBSERVE_NOTICE);

    aiProposalActions.dismissObserveNotice();
    expect(useAiProposalStore.getState().observeNotice).toBeNull();

    aiProposalActions.clearObserve();
    expect(useAiProposalStore.getState().observeProposal).toBeNull();
    expect(canvas().nodes).toHaveLength(1);
    expect(canvas().edges).toHaveLength(0);
  });
});
