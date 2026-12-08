/**
 * Property test — Property 23: Canvas placement is one undo/redo step
 * (task 14.9).
 *
 * // Feature: evidence-library, Property 23: Canvas placement is one undo/redo step
 *
 * For any initial canvas, library entry, and accepted/verified evidence item
 * (`source` entry placement, `finding`/`variable` item placement both with and
 * without a pre-existing `Source_Card`, and `interpretation` item placement
 * with 1–3 `derivesFrom` findings):
 *
 * - Placing the entry or item adds all resulting cards and connectors as ONE
 *   undo step.
 * - Calling `canvasActions.undo()` ONCE restores the exact canvas snapshot from
 *   before placement (removing every added card and connector in one step).
 * - Calling `canvasActions.redo()` ONCE restores the exact canvas snapshot from
 *   after placement (restoring every added card and connector in one step).
 * - Calling a duplicate placement when already placed pushes NO extra undo
 *   step, and leaves the Library_Store records unchanged throughout.
 *
 * Validates: Requirements 13.9.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import type { EvidenceItem } from '../../lib/evidence-record';
import type { PublicationMetadata } from '../../lib/library-store';
import type { PassageAnchor } from '../anchor';
import { extractedProvenance } from '../model';
import type { Extractor } from '../model/provenance';
import { findSourceCard } from '../placement';
import type { PlaceableLibraryEntry } from '../placement';
import { canvasActions, useCanvasStore } from '../store';
import type { Canvas, Position } from '../types';
import { arbPosition, arbV3Canvas } from './arbitraries';

/* -------------------------------------------------------------------------- */
/* Helpers & arbitraries                                                      */
/* -------------------------------------------------------------------------- */

const TS = '2026-01-01T00:00:00.000Z';

const getCanvas = (): Canvas => useCanvasStore.getState().canvas;

const arbNonEmptyText: fc.Arbitrary<string> = fc
  .string({ minLength: 1, maxLength: 140 })
  .filter((s) => s.trim().length > 0);

const arbAcceptedStatus: fc.Arbitrary<'accepted' | 'verified'> = fc.constantFrom(
  'accepted',
  'verified',
);

const arbConfidence: fc.Arbitrary<EvidenceItem['confidence']> = fc.constantFrom(
  'supported',
  'partially-supported',
  'uncertain',
);

const arbExtractor: fc.Arbitrary<Extractor> = fc.oneof(
  fc.constant<Extractor>({ by: 'researcher' }),
  fc.string({ minLength: 1, maxLength: 24 }).map(
    (model): Extractor => ({
      by: 'ai',
      ai: { feature: 'ai.extract', model, acceptedAt: TS },
    }),
  ),
);

const arbVariableRole: fc.Arbitrary<string | undefined> = fc.option(
  fc.constantFrom('independent', 'dependent', 'control', 'mediating', 'moderating', 'other'),
  { nil: undefined },
);

const arbPublicationMetadata: fc.Arbitrary<PublicationMetadata> = fc
  .record({
    title: fc.option(arbNonEmptyText, { nil: undefined }),
    authors: fc.option(fc.array(arbNonEmptyText, { minLength: 1, maxLength: 5 }), { nil: undefined }),
    year: fc.option(fc.integer({ min: 1900, max: 2026 }), { nil: undefined }),
    container: fc.option(arbNonEmptyText, { nil: undefined }),
    volume: fc.option(fc.integer({ min: 1, max: 200 }).map(String), { nil: undefined }),
    issue: fc.option(fc.integer({ min: 1, max: 24 }).map(String), { nil: undefined }),
    pages: fc.option(fc.constant('10-25'), { nil: undefined }),
    doi: fc.option(fc.constant('10.1000/test-doi-123'), { nil: undefined }),
    url: fc.option(fc.constant('https://example.org/paper'), { nil: undefined }),
  })
  .map((raw) => {
    const meta: Record<string, unknown> = {};
    if (raw.title !== undefined) meta.title = raw.title;
    if (raw.authors !== undefined) meta.authors = raw.authors;
    if (raw.year !== undefined) meta.year = raw.year;
    if (raw.container !== undefined) meta.container = raw.container;
    if (raw.volume !== undefined) meta.volume = raw.volume;
    if (raw.issue !== undefined) meta.issue = raw.issue;
    if (raw.pages !== undefined) meta.pages = raw.pages;
    if (raw.doi !== undefined) meta.doi = raw.doi;
    if (raw.url !== undefined) meta.url = raw.url;
    return meta;
  });

function makeAnchor(
  libraryEntryId: string,
  version: number,
  page: number,
  start: number,
  quote: string,
): PassageAnchor {
  return {
    libraryEntryId,
    version,
    page,
    start,
    end: start + quote.length,
    quote,
  };
}

/** Generate a fresh UUID guaranteed not to match any existing Source_Card on `canvas`. */
function arbFreshEntryId(canvas: Canvas): fc.Arbitrary<string> {
  return fc.uuid().filter((id) => findSourceCard(canvas, id) === undefined);
}

const arbOptionalPosition: fc.Arbitrary<Position | undefined> = fc.option(arbPosition, {
  nil: undefined,
});

/** Build a `finding` or `variable` EvidenceItem at a given non-overlapping anchor slot. */
function arbStatedEvidenceItem(
  entryId: string,
  dimensionId: 'findings' | 'variables',
  slotIndex: number,
): fc.Arbitrary<EvidenceItem> {
  return fc
    .record({
      id: fc.uuid(),
      text: arbNonEmptyText,
      reviewStatus: arbAcceptedStatus,
      confidence: arbConfidence,
      extractor: arbExtractor,
      version: fc.integer({ min: 1, max: 5 }),
      page: fc.integer({ min: 1, max: 50 }),
      offsetInSlot: fc.integer({ min: 0, max: 100 }),
      variableRole: dimensionId === 'variables' ? arbVariableRole : fc.constant(undefined),
    })
    .map((r): EvidenceItem => {
      const start = slotIndex * 500 + r.offsetInSlot;
      const anchor = makeAnchor(entryId, r.version, r.page, start, r.text);
      return {
        id: r.id,
        entryId,
        dimensionId,
        text: r.text,
        itemKind: 'stated',
        confidence: r.confidence,
        reviewStatus: r.reviewStatus,
        ...(r.variableRole !== undefined ? { variableRole: r.variableRole } : {}),
        anchor,
        provenance: extractedProvenance(anchor, r.extractor),
      };
    });
}

/** Build an `interpretation` EvidenceItem deriving from `derivesFrom` at a distinct anchor slot. */
function arbInterpretationItem(
  entryId: string,
  derivesFrom: readonly string[],
  slotIndex: number,
): fc.Arbitrary<EvidenceItem> {
  return fc
    .record({
      id: fc.uuid(),
      text: arbNonEmptyText,
      reviewStatus: arbAcceptedStatus,
      confidence: arbConfidence,
      extractor: arbExtractor,
      version: fc.integer({ min: 1, max: 5 }),
      page: fc.integer({ min: 1, max: 50 }),
      offsetInSlot: fc.integer({ min: 0, max: 100 }),
    })
    .map((r): EvidenceItem => {
      const start = slotIndex * 500 + r.offsetInSlot;
      const anchor = makeAnchor(entryId, r.version, r.page, start, r.text);
      return {
        id: r.id,
        entryId,
        dimensionId: 'findings',
        text: r.text,
        itemKind: 'interpretation',
        confidence: r.confidence,
        reviewStatus: r.reviewStatus,
        derivesFrom: [...derivesFrom],
        anchor,
        provenance: extractedProvenance(anchor, r.extractor),
      };
    });
}

/* -------------------------------------------------------------------------- */
/* Property 23 tests                                                          */
/* -------------------------------------------------------------------------- */

describe('Feature: evidence-library, Property 23: Canvas placement is one undo/redo step', () => {
  test(
    'placing a Library_Entry as a Source_Card is one undo/redo step and duplicate placement pushes no undo step',
    () => {
      const arbScenario = arbV3Canvas.chain((initialCanvas) =>
        fc.record({
          initialCanvas: fc.constant(initialCanvas),
          entryId: arbFreshEntryId(initialCanvas),
          metadata: arbPublicationMetadata,
          position: arbOptionalPosition,
        }),
      );

      fc.assert(
        fc.property(arbScenario, ({ initialCanvas, entryId, metadata, position }) => {
          const entry: PlaceableLibraryEntry = { id: entryId, metadata };
          const entryBefore = structuredClone(entry);

          canvasActions.loadCanvas(initialCanvas);
          const before = structuredClone(getCanvas());

          const res = canvasActions.placeSourceEntry(entry, {
            inclusionStatus: 'accepted',
            ...(position !== undefined ? { position } : {}),
          });
          expect(res.ok).toBe(true);
          if (!res.ok) return;
          expect(res.created).toBe(true);
          expect(res.addedNodeIds).toHaveLength(1);
          expect(res.addedEdgeIds).toHaveLength(0);

          const after = structuredClone(getCanvas());
          expect(after.nodes).toHaveLength(before.nodes.length + 1);
          expect(after.edges).toHaveLength(before.edges.length);

          // Single undo removes the placed Source_Card
          canvasActions.undo();
          expect(getCanvas()).toStrictEqual(before);

          // Single redo restores the exact post-placement canvas
          canvasActions.redo();
          expect(getCanvas()).toStrictEqual(after);

          // Duplicate placement is a no-op and pushes NO extra undo step
          const dup = canvasActions.placeSourceEntry(entry, { inclusionStatus: 'accepted' });
          expect(dup).toStrictEqual({
            ok: true,
            nodeId: res.nodeId,
            created: false,
            addedNodeIds: [],
            addedEdgeIds: [],
          });
          expect(getCanvas()).toStrictEqual(after);

          // One undo still returns to `before` (proving duplicate added no undo step)
          canvasActions.undo();
          expect(getCanvas()).toStrictEqual(before);

          // One redo returns to `after`
          canvasActions.redo();
          expect(getCanvas()).toStrictEqual(after);

          // Library record never mutated
          expect(entry).toStrictEqual(entryBefore);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  test(
    'placing a finding or variable Evidence_Item (with or without pre-existing Source_Card) is one undo/redo step',
    () => {
      const arbScenario = arbV3Canvas.chain((initialCanvas) =>
        arbFreshEntryId(initialCanvas).chain((entryId) =>
          fc
            .constantFrom<'findings' | 'variables'>('findings', 'variables')
            .chain((dimensionId) =>
              fc.record({
                initialCanvas: fc.constant(initialCanvas),
                entryId: fc.constant(entryId),
                metadata: arbPublicationMetadata,
                item: arbStatedEvidenceItem(entryId, dimensionId, 0),
                prePlaceSource: fc.boolean(),
                position: arbOptionalPosition,
              }),
            ),
        ),
      );

      fc.assert(
        fc.property(
          arbScenario,
          ({ initialCanvas, entryId, metadata, item, prePlaceSource, position }) => {
            const entry: PlaceableLibraryEntry = {
              id: entryId,
              metadata,
              items: [item],
            };
            const entryBefore = structuredClone(entry);
            const itemBefore = structuredClone(item);

            canvasActions.loadCanvas(initialCanvas);
            if (prePlaceSource) {
              const srcRes = canvasActions.placeSourceEntry(entry, { inclusionStatus: 'accepted' });
              expect(srcRes.ok && srcRes.created).toBe(true);
            }

            const before = structuredClone(getCanvas());

            const res = canvasActions.placeEvidenceItem(item, entry, {
              inclusionStatus: 'accepted',
              ...(position !== undefined ? { position } : {}),
            });
            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.created).toBe(true);
            expect(res.addedNodeIds).toHaveLength(prePlaceSource ? 1 : 2);
            expect(res.addedEdgeIds).toHaveLength(1);

            const after = structuredClone(getCanvas());
            expect(after.nodes).toHaveLength(before.nodes.length + res.addedNodeIds.length);
            expect(after.edges).toHaveLength(before.edges.length + res.addedEdgeIds.length);

            // Single undo removes every added card (and Source_Card if auto-added) + connector
            canvasActions.undo();
            expect(getCanvas()).toStrictEqual(before);

            // Single redo restores every added card + connector
            canvasActions.redo();
            expect(getCanvas()).toStrictEqual(after);

            // Duplicate placement pushes NO extra undo step
            const dup = canvasActions.placeEvidenceItem(item, entry, {
              inclusionStatus: 'accepted',
            });
            expect(dup).toStrictEqual({
              ok: true,
              nodeId: res.nodeId,
              created: false,
              addedNodeIds: [],
              addedEdgeIds: [],
            });
            expect(getCanvas()).toStrictEqual(after);

            // One undo still returns directly to `before`
            canvasActions.undo();
            expect(getCanvas()).toStrictEqual(before);

            // One redo returns directly to `after`
            canvasActions.redo();
            expect(getCanvas()).toStrictEqual(after);

            // Library records never mutated
            expect(entry).toStrictEqual(entryBefore);
            expect(item).toStrictEqual(itemBefore);
          },
        ),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  test(
    'placing an interpretation Evidence_Item with 1–3 derivesFrom findings is one undo/redo step',
    () => {
      const arbScenario = arbV3Canvas.chain((initialCanvas) =>
        arbFreshEntryId(initialCanvas).chain((entryId) =>
          fc.integer({ min: 1, max: 3 }).chain((findingCount) => {
            const findingArbs = Array.from({ length: findingCount }, (_, idx) =>
              arbStatedEvidenceItem(entryId, 'findings', idx),
            );
            return fc.tuple(...findingArbs).chain((findings) =>
              fc.record({
                initialCanvas: fc.constant(initialCanvas),
                entryId: fc.constant(entryId),
                metadata: arbPublicationMetadata,
                findings: fc.constant(findings),
                interpretation: arbInterpretationItem(
                  entryId,
                  findings.map((f) => f.id),
                  findingCount + 1,
                ),
                // Exercise: nothing pre-placed, Source_Card only, partial findings, or all findings pre-placed
                prePlaceSource: fc.boolean(),
                prePlaceFindingCount: fc.integer({ min: 0, max: findingCount }),
                position: arbOptionalPosition,
              }),
            );
          }),
        ),
      );

      fc.assert(
        fc.property(
          arbScenario,
          ({
            initialCanvas,
            entryId,
            metadata,
            findings,
            interpretation,
            prePlaceSource,
            prePlaceFindingCount,
            position,
          }) => {
            const entry: PlaceableLibraryEntry = {
              id: entryId,
              metadata,
              items: [...findings, interpretation],
            };
            const entryBefore = structuredClone(entry);
            const interpBefore = structuredClone(interpretation);

            canvasActions.loadCanvas(initialCanvas);

            if (prePlaceSource) {
              const srcRes = canvasActions.placeSourceEntry(entry, { inclusionStatus: 'accepted' });
              expect(srcRes.ok).toBe(true);
            }
            for (let i = 0; i < prePlaceFindingCount; i++) {
              const fRes = canvasActions.placeEvidenceItem(findings[i]!, entry, {
                inclusionStatus: 'accepted',
              });
              expect(fRes.ok).toBe(true);
            }

            const before = structuredClone(getCanvas());
            const missingFindings = findings.length - prePlaceFindingCount;
            const sourceAlreadyPresent = prePlaceSource || prePlaceFindingCount > 0;
            const expectedAddedNodes = (sourceAlreadyPresent ? 0 : 1) + missingFindings + 1;
            const expectedAddedEdges = missingFindings + findings.length;

            const res = canvasActions.placeEvidenceItem(interpretation, entry, {
              inclusionStatus: 'accepted',
              ...(position !== undefined ? { position } : {}),
            });
            expect(res.ok).toBe(true);
            if (!res.ok) return;
            expect(res.created).toBe(true);
            expect(res.addedNodeIds).toHaveLength(expectedAddedNodes);
            expect(res.addedEdgeIds).toHaveLength(expectedAddedEdges);

            const after = structuredClone(getCanvas());
            expect(after.nodes).toHaveLength(before.nodes.length + expectedAddedNodes);
            expect(after.edges).toHaveLength(before.edges.length + expectedAddedEdges);

            // Single undo removes the interpretation, any auto-added findings/Source_Card, and all connectors
            canvasActions.undo();
            expect(getCanvas()).toStrictEqual(before);

            // Single redo restores all added cards and connectors in one step
            canvasActions.redo();
            expect(getCanvas()).toStrictEqual(after);

            // Duplicate placement pushes NO extra undo step
            const dup = canvasActions.placeEvidenceItem(interpretation, entry, {
              inclusionStatus: 'accepted',
            });
            expect(dup).toStrictEqual({
              ok: true,
              nodeId: res.nodeId,
              created: false,
              addedNodeIds: [],
              addedEdgeIds: [],
            });
            expect(getCanvas()).toStrictEqual(after);

            // One undo still returns directly to `before`
            canvasActions.undo();
            expect(getCanvas()).toStrictEqual(before);

            // One redo returns directly to `after`
            canvasActions.redo();
            expect(getCanvas()).toStrictEqual(after);

            // Library records never mutated
            expect(entry).toStrictEqual(entryBefore);
            expect(interpretation).toStrictEqual(interpBefore);
          },
        ),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
