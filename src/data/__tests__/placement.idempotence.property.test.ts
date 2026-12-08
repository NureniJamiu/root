/**
 * Property test — Property 22: Canvas placement is idempotent (task 14.8).
 *
 * // Feature: evidence-library, Property 22: Canvas placement is idempotent
 *
 * For any initial canvas and any Library_Entry or accepted/verified
 * Evidence_Item (finding, variable, or rooted interpretation), placing that
 * entry or item a second time:
 *   1. Returns `ok: true, created: false, addedNodeIds: [], addedEdgeIds: []`
 *      with the same `nodeId` as the first placement.
 *   2. Leaves the canvas nodes and edges identical (exact same canvas
 *      reference, no duplicate cards or connectors).
 *   3. Selects the existing card (`selection.nodeId === first.nodeId`).
 *   4. Records no additional undo step (a single `undo()` reverts straight to
 *      the pre-first-placement canvas).
 *   5. Leaves Library_Store records (input entry and items) completely
 *      unmutated.
 *
 * Validates: Requirements 13.2, 13.12.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { EvidenceItem } from '../../lib/evidence-record';
import type { PublicationMetadata } from '../../lib/library-store';
import type { PassageAnchor } from '../anchor';
import { extractedProvenance } from '../model';
import type { Extractor } from '../model';
import { placeEvidenceItem, placeSourceEntry } from '../placement';
import type { PlaceableLibraryEntry } from '../placement';
import { canvasActions, useCanvasStore } from '../store';
import { arbPosition, arbV3Canvas } from './arbitraries';

const ACCEPTED_AT = '2026-01-15T12:00:00.000Z';
const VARIABLE_ROLES = ['independent', 'dependent', 'control', 'mediator', 'moderator'] as const;

/* -------------------------------------------------------------------------- */
/* Arbitraries                                                                */
/* -------------------------------------------------------------------------- */

const arbNonEmptyText = fc
  .string({ minLength: 1, maxLength: 260 })
  .filter((s) => s.trim().length > 0);

const arbMetadata: fc.Arbitrary<PublicationMetadata> = fc
  .record({
    title: fc.option(fc.string({ minLength: 1, maxLength: 160 }), { nil: undefined }),
    authors: fc.option(
      fc.array(fc.string({ minLength: 1, maxLength: 50 }), { minLength: 1, maxLength: 5 }),
      { nil: undefined },
    ),
    year: fc.option(fc.integer({ min: 1900, max: 2030 }), { nil: undefined }),
    container: fc.option(fc.string({ minLength: 1, maxLength: 80 }), { nil: undefined }),
    volume: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
    issue: fc.option(fc.string({ minLength: 1, maxLength: 10 }), { nil: undefined }),
    pages: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: undefined }),
    doi: fc.option(
      fc
        .tuple(fc.integer({ min: 1000, max: 99999 }), fc.stringMatching(/^[a-z0-9.-]{3,16}$/))
        .map(([prefix, suffix]) => `10.${prefix}/${suffix}`),
      { nil: undefined },
    ),
    url: fc.option(
      fc.stringMatching(/^[a-z0-9-]{3,16}$/).map((slug) => `https://example.org/papers/${slug}`),
      { nil: undefined },
    ),
  })
  .map((raw) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  });

const arbExtractor: fc.Arbitrary<Extractor> = fc.oneof(
  fc.constant<Extractor>({ by: 'researcher' }),
  fc.string({ minLength: 1, maxLength: 40 }).map(
    (model): Extractor => ({
      by: 'ai',
      ai: { feature: 'ai.extract', model, acceptedAt: ACCEPTED_AT },
    }),
  ),
);

const arbAcceptedStatus = fc.constantFrom<'accepted' | 'verified'>('accepted', 'verified');
const arbConfidence = fc.constantFrom<'supported' | 'partially-supported' | 'uncertain'>(
  'supported',
  'partially-supported',
  'uncertain',
);

function arbAnchor(entryId: string, startOffsetBase = 0): fc.Arbitrary<PassageAnchor> {
  return fc
    .record({
      version: fc.integer({ min: 1, max: 5 }),
      page: fc.integer({ min: 1, max: 120 }),
      offsetDelta: fc.integer({ min: 0, max: 100 }),
      span: fc.integer({ min: 1, max: 120 }),
      quote: fc.string({ minLength: 1, maxLength: 120 }),
    })
    .map(({ version, page, offsetDelta, span, quote }) => {
      const start = startOffsetBase + offsetDelta;
      return {
        libraryEntryId: entryId,
        version,
        page,
        start,
        end: start + span,
        quote,
      };
    });
}

function arbFindingItem(entryId: string, startOffsetBase = 0): fc.Arbitrary<EvidenceItem> {
  return fc
    .record({
      id: fc.uuid(),
      text: arbNonEmptyText,
      confidence: arbConfidence,
      reviewStatus: arbAcceptedStatus,
      anchor: arbAnchor(entryId, startOffsetBase),
      extractor: arbExtractor,
    })
    .map(({ id, text, confidence, reviewStatus, anchor, extractor }): EvidenceItem => ({
      id,
      entryId,
      dimensionId: 'findings',
      text,
      itemKind: 'stated',
      confidence,
      reviewStatus,
      anchor,
      provenance: extractedProvenance(anchor, extractor),
    }));
}

function arbVariableItem(entryId: string, startOffsetBase = 0): fc.Arbitrary<EvidenceItem> {
  return fc
    .record({
      id: fc.uuid(),
      text: arbNonEmptyText,
      confidence: arbConfidence,
      reviewStatus: arbAcceptedStatus,
      variableRole: fc.option(fc.constantFrom(...VARIABLE_ROLES), { nil: undefined }),
      anchor: arbAnchor(entryId, startOffsetBase),
      extractor: arbExtractor,
    })
    .map(
      ({ id, text, confidence, reviewStatus, variableRole, anchor, extractor }): EvidenceItem => ({
        id,
        entryId,
        dimensionId: 'variables',
        text,
        itemKind: 'stated',
        confidence,
        reviewStatus,
        ...(variableRole !== undefined ? { variableRole } : {}),
        anchor,
        provenance: extractedProvenance(anchor, extractor),
      }),
    );
}

function wrapEntry(
  id: string,
  metadata: PublicationMetadata,
  items: readonly EvidenceItem[],
  useDimensions: boolean,
): PlaceableLibraryEntry {
  return useDimensions
    ? { id, metadata, dimensions: [{ items }] }
    : { id, metadata, items };
}

const arbSourceEntry: fc.Arbitrary<PlaceableLibraryEntry> = fc
  .record({
    id: fc.uuid(),
    metadata: arbMetadata,
    useDimensions: fc.boolean(),
  })
  .map(({ id, metadata, useDimensions }) => wrapEntry(id, metadata, [], useDimensions));

const arbEntryWithFinding: fc.Arbitrary<{
  readonly entry: PlaceableLibraryEntry;
  readonly item: EvidenceItem;
}> = fc
  .record({
    id: fc.uuid(),
    metadata: arbMetadata,
    useDimensions: fc.boolean(),
  })
  .chain(({ id, metadata, useDimensions }) =>
    arbFindingItem(id, 0).map((item) => ({
      entry: wrapEntry(id, metadata, [item], useDimensions),
      item,
    })),
  );

const arbEntryWithVariable: fc.Arbitrary<{
  readonly entry: PlaceableLibraryEntry;
  readonly item: EvidenceItem;
}> = fc
  .record({
    id: fc.uuid(),
    metadata: arbMetadata,
    useDimensions: fc.boolean(),
  })
  .chain(({ id, metadata, useDimensions }) =>
    arbVariableItem(id, 0).map((item) => ({
      entry: wrapEntry(id, metadata, [item], useDimensions),
      item,
    })),
  );

const arbEntryWithInterpretation: fc.Arbitrary<{
  readonly entry: PlaceableLibraryEntry;
  readonly item: EvidenceItem;
  readonly statedItems: readonly EvidenceItem[];
}> = fc
  .record({
    id: fc.uuid(),
    metadata: arbMetadata,
    useDimensions: fc.boolean(),
    statedCount: fc.integer({ min: 1, max: 3 }),
  })
  .chain(({ id, metadata, useDimensions, statedCount }) => {
    // Disjoint start-offset windows guarantee distinct anchors across stated
    // items and the interpretation itself.
    const statedArbs = Array.from({ length: statedCount }, (_, idx) =>
      fc.oneof(arbFindingItem(id, idx * 1000), arbVariableItem(id, idx * 1000)),
    );
    return fc
      .tuple(
        fc.tuple(...statedArbs),
        fc.record({
          interpId: fc.uuid(),
          text: arbNonEmptyText,
          confidence: arbConfidence,
          reviewStatus: arbAcceptedStatus,
          anchor: arbAnchor(id, statedCount * 1000 + 500),
          extractor: arbExtractor,
        }),
      )
      .map(([statedItems, interpFields]) => {
        const interp: EvidenceItem = {
          id: interpFields.interpId,
          entryId: id,
          dimensionId: 'findings',
          text: interpFields.text,
          itemKind: 'interpretation',
          confidence: interpFields.confidence,
          reviewStatus: interpFields.reviewStatus,
          derivesFrom: statedItems.map((s) => s.id),
          anchor: interpFields.anchor,
          provenance: extractedProvenance(interpFields.anchor, interpFields.extractor),
        };
        const allItems: EvidenceItem[] = [...statedItems, interp];
        return {
          entry: wrapEntry(id, metadata, allItems, useDimensions),
          item: interp,
          statedItems,
        };
      });
  });

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const getCanvas = () => useCanvasStore.getState().canvas;
const getSelection = () => useCanvasStore.getState().selection;

/* -------------------------------------------------------------------------- */
/* Property 22 tests                                                          */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property 22: Canvas placement is idempotent', () => {
  test(
    'placing a Source_Card twice yields identical nodes/edges, selects the existing card, adds no undo step, and leaves Library_Store records unmutated',
    () => {
      fc.assert(
        fc.property(arbV3Canvas, arbSourceEntry, arbPosition, arbPosition, (initialCanvas, entry, pos1, pos2) => {
          const entryBefore = structuredClone(entry);

          canvasActions.loadCanvas(initialCanvas);
          const loadedCanvas = getCanvas();

          const first = canvasActions.placeSourceEntry(entry, {
            position: pos1,
            inclusionStatus: 'accepted',
          });
          expect(first.ok).toBe(true);
          if (!first.ok) return;

          const afterFirst = getCanvas();
          const nodesAfterFirst = structuredClone(afterFirst.nodes);
          const edgesAfterFirst = structuredClone(afterFirst.edges);

          // Clear selection to prove the second placement actively re-selects the existing card.
          canvasActions.select(null);
          expect(getSelection().nodeId).toBeNull();

          const second = canvasActions.placeSourceEntry(entry, {
            position: pos2,
            inclusionStatus: 'accepted',
          });
          expect(second).toEqual({
            ok: true,
            nodeId: first.nodeId,
            created: false,
            addedNodeIds: [],
            addedEdgeIds: [],
          });

          // Exact same canvas reference and identical nodes & edges (no duplicate Source_Card).
          expect(getCanvas()).toBe(afterFirst);
          expect(getCanvas().nodes).toEqual(nodesAfterFirst);
          expect(getCanvas().edges).toEqual(edgesAfterFirst);
          expect(getSelection()).toEqual({ nodeId: first.nodeId, edgeId: null });

          // Pure mutator also exhibits exact reference idempotence.
          const pureSecond = placeSourceEntry(afterFirst, entry, {
            position: pos2,
            inclusionStatus: 'accepted',
          });
          expect(pureSecond.ok).toBe(true);
          if (pureSecond.ok) {
            expect(pureSecond.created).toBe(false);
            expect(pureSecond.nodeId).toBe(first.nodeId);
            expect(pureSecond.canvas).toBe(afterFirst);
          }

          // Second placement recorded no undo step: one undo returns directly to the loaded canvas.
          canvasActions.undo();
          expect(getCanvas()).toEqual(loadedCanvas);

          // Library_Store input record is completely unmutated.
          expect(entry).toEqual(entryBefore);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  test(
    'placing a finding Evidence_Item twice yields identical nodes/edges, selects the existing card, adds no undo step, and leaves Library_Store records unmutated',
    () => {
      fc.assert(
        fc.property(
          arbV3Canvas,
          arbEntryWithFinding,
          arbPosition,
          arbPosition,
          (initialCanvas, { entry, item }, pos1, pos2) => {
            const entryBefore = structuredClone(entry);
            const itemBefore = structuredClone(item);

            canvasActions.loadCanvas(initialCanvas);
            const loadedCanvas = getCanvas();

            const first = canvasActions.placeEvidenceItem(item, entry, {
              position: pos1,
              inclusionStatus: 'accepted',
            });
            expect(first.ok).toBe(true);
            if (!first.ok) return;

            const afterFirst = getCanvas();
            const nodesAfterFirst = structuredClone(afterFirst.nodes);
            const edgesAfterFirst = structuredClone(afterFirst.edges);

            canvasActions.select(null);
            expect(getSelection().nodeId).toBeNull();

            const second = canvasActions.placeEvidenceItem(item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(second).toEqual({
              ok: true,
              nodeId: first.nodeId,
              created: false,
              addedNodeIds: [],
              addedEdgeIds: [],
            });

            expect(getCanvas()).toBe(afterFirst);
            expect(getCanvas().nodes).toEqual(nodesAfterFirst);
            expect(getCanvas().edges).toEqual(edgesAfterFirst);
            expect(getSelection()).toEqual({ nodeId: first.nodeId, edgeId: null });

            const pureSecond = placeEvidenceItem(afterFirst, item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(pureSecond.ok).toBe(true);
            if (pureSecond.ok) {
              expect(pureSecond.created).toBe(false);
              expect(pureSecond.nodeId).toBe(first.nodeId);
              expect(pureSecond.canvas).toBe(afterFirst);
            }

            canvasActions.undo();
            expect(getCanvas()).toEqual(loadedCanvas);

            expect(entry).toEqual(entryBefore);
            expect(item).toEqual(itemBefore);
          },
        ),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  test(
    'placing a variable Evidence_Item twice yields identical nodes/edges, selects the existing card, adds no undo step, and leaves Library_Store records unmutated',
    () => {
      fc.assert(
        fc.property(
          arbV3Canvas,
          arbEntryWithVariable,
          arbPosition,
          arbPosition,
          (initialCanvas, { entry, item }, pos1, pos2) => {
            const entryBefore = structuredClone(entry);
            const itemBefore = structuredClone(item);

            canvasActions.loadCanvas(initialCanvas);
            const loadedCanvas = getCanvas();

            const first = canvasActions.placeEvidenceItem(item, entry, {
              position: pos1,
              inclusionStatus: 'accepted',
            });
            expect(first.ok).toBe(true);
            if (!first.ok) return;

            const afterFirst = getCanvas();
            const nodesAfterFirst = structuredClone(afterFirst.nodes);
            const edgesAfterFirst = structuredClone(afterFirst.edges);

            canvasActions.select(null);
            expect(getSelection().nodeId).toBeNull();

            const second = canvasActions.placeEvidenceItem(item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(second).toEqual({
              ok: true,
              nodeId: first.nodeId,
              created: false,
              addedNodeIds: [],
              addedEdgeIds: [],
            });

            expect(getCanvas()).toBe(afterFirst);
            expect(getCanvas().nodes).toEqual(nodesAfterFirst);
            expect(getCanvas().edges).toEqual(edgesAfterFirst);
            expect(getSelection()).toEqual({ nodeId: first.nodeId, edgeId: null });

            const pureSecond = placeEvidenceItem(afterFirst, item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(pureSecond.ok).toBe(true);
            if (pureSecond.ok) {
              expect(pureSecond.created).toBe(false);
              expect(pureSecond.nodeId).toBe(first.nodeId);
              expect(pureSecond.canvas).toBe(afterFirst);
            }

            canvasActions.undo();
            expect(getCanvas()).toEqual(loadedCanvas);

            expect(entry).toEqual(entryBefore);
            expect(item).toEqual(itemBefore);
          },
        ),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  test(
    'placing a rooted interpretation Evidence_Item twice yields identical nodes/edges, selects the existing card, adds no undo step, and leaves Library_Store records unmutated',
    () => {
      fc.assert(
        fc.property(
          arbV3Canvas,
          arbEntryWithInterpretation,
          arbPosition,
          arbPosition,
          (initialCanvas, { entry, item }, pos1, pos2) => {
            const entryBefore = structuredClone(entry);
            const itemBefore = structuredClone(item);

            canvasActions.loadCanvas(initialCanvas);
            const loadedCanvas = getCanvas();

            const first = canvasActions.placeEvidenceItem(item, entry, {
              position: pos1,
              inclusionStatus: 'accepted',
            });
            expect(first.ok).toBe(true);
            if (!first.ok) return;

            const afterFirst = getCanvas();
            const nodesAfterFirst = structuredClone(afterFirst.nodes);
            const edgesAfterFirst = structuredClone(afterFirst.edges);

            canvasActions.select(null);
            expect(getSelection().nodeId).toBeNull();

            const second = canvasActions.placeEvidenceItem(item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(second).toEqual({
              ok: true,
              nodeId: first.nodeId,
              created: false,
              addedNodeIds: [],
              addedEdgeIds: [],
            });

            expect(getCanvas()).toBe(afterFirst);
            expect(getCanvas().nodes).toEqual(nodesAfterFirst);
            expect(getCanvas().edges).toEqual(edgesAfterFirst);
            expect(getSelection()).toEqual({ nodeId: first.nodeId, edgeId: null });

            const pureSecond = placeEvidenceItem(afterFirst, item, entry, {
              position: pos2,
              inclusionStatus: 'accepted',
            });
            expect(pureSecond.ok).toBe(true);
            if (pureSecond.ok) {
              expect(pureSecond.created).toBe(false);
              expect(pureSecond.nodeId).toBe(first.nodeId);
              expect(pureSecond.canvas).toBe(afterFirst);
            }

            canvasActions.undo();
            expect(getCanvas()).toEqual(loadedCanvas);

            expect(entry).toEqual(entryBefore);
            expect(item).toEqual(itemBefore);
          },
        ),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
