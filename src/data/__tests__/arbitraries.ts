/**
 * Shared fast-check arbitraries for the Data Model Layer property tests.
 *
 * The primary export is `arbCanvas`: it builds a `Canvas` by applying a
 * random sequence of pure mutators to `emptyCanvas()`. Because every
 * generated canvas is reached only through the mutators — each of which is
 * guarded to reject invariant-breaking inputs — the resulting canvas is
 * structurally valid by construction. This simultaneously exercises
 * Property 15 (design.md §Correctness Properties): every finite mutator
 * sequence applied to the empty canvas yields a canvas that satisfies
 * `canvasSchema`.
 *
 * The remaining exports are small helper arbitraries and *canvas-scoped*
 * arbitrary factories that individual property tests use to draw a random
 * node id or a random edge out of a canvas produced by `arbCanvas`.
 *
 * Requirements: 9.1, 9.2, 9.3.
 */

import fc from 'fast-check';

import {
  addChild,
  addImage,
  addNode,
  connect,
  deleteNodeOnly,
  deleteSubtree,
  emptyCanvas,
  moveNode,
  removeEdge,
  removeImage,
  setCollapsed,
  updateEdge,
  updateNode,
  type NodePatch,
} from '../mutators';
import type { AiFeature } from '../../lib/ai/plans';
import type { PassageAnchor } from '../anchor';
import { INTAKE_ANSWERS, RELATION_IDS, STAGE_IDS } from '../model';
import { extractedProvenance } from '../model/provenance';
import type { Extractor } from '../model/provenance';
import type { Provenance, Workspace } from '../model';
import type {
  Canvas,
  ImageEntry,
  NodeType,
  Position,
  Side,
  Source,
  SourceKind,
  UUID,
} from '../types';

/* -------------------------------------------------------------------------- */
/* Leaf arbitraries                                                           */
/* -------------------------------------------------------------------------- */

/** Uniform over the four MVP node types. */
export const arbNodeType: fc.Arbitrary<NodeType> = fc.constantFrom<NodeType>(
  'topic',
  'finding',
  'question',
  'conclusion',
);

/**
 * A `Position` with finite integer coordinates in `[-10_000, 10_000]`. The
 * bounded range keeps shrinkers small while still spanning the coordinate
 * space the canvas actually uses.
 */
export const arbPosition: fc.Arbitrary<Position> = fc.record({
  x: fc.integer({ min: -10_000, max: 10_000 }),
  y: fc.integer({ min: -10_000, max: 10_000 }),
});

/**
 * An `ImageEntry` with a fresh UUID, a short valid data URL, and a fixed
 * ISO timestamp. The MVP's image mutators only look at `id`, at the byte
 * length of `dataUrl` (capped at 2 MB — well above these payloads), and at
 * `addedAt` as an opaque string, so keeping the payload small keeps the
 * shrinker fast without losing coverage.
 */
export const arbImageEntry: fc.Arbitrary<ImageEntry> = fc.record({
  id: fc.uuid(),
  dataUrl: fc.constantFrom(
    'data:image/png;base64,iVBORw0KGgo=',
    'data:image/jpeg;base64,/9j/4AAQ',
    'data:image/gif;base64,R0lGODlh',
  ),
  addedAt: fc.constant('2024-01-01T00:00:00.000Z'),
});

/** Uniform over the four card sides. */
export const arbSide: fc.Arbitrary<Side> = fc.constantFrom<Side>('top', 'right', 'bottom', 'left');

/* -------------------------------------------------------------------------- */
/* Operation plan                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Abstract description of a single mutator invocation. Node references are
 * indices into the *current* node list at fold time; concrete node ids are
 * looked up by `applyOp` immediately before dispatching to the mutator so
 * that a fixed op plan generated up-front stays meaningful as the canvas
 * grows and shrinks during the fold. `noOp` covers the case where an op
 * targets a slot that no longer exists (e.g. `removeImage` on a node with
 * no images) — the mutators already treat these as no-ops, we just skip
 * them explicitly to keep intent readable.
 */
type Op =
  | { readonly kind: 'addNode'; readonly position: Position }
  | {
      readonly kind: 'addChild';
      readonly nodeIdx: number;
      readonly position: Position;
    }
  | {
      readonly kind: 'updateNode';
      readonly nodeIdx: number;
      readonly patch: NodePatch;
    }
  | {
      readonly kind: 'addImage';
      readonly nodeIdx: number;
      readonly image: ImageEntry;
    }
  | {
      readonly kind: 'removeImage';
      readonly nodeIdx: number;
      readonly imageIdx: number;
    }
  | {
      readonly kind: 'moveNode';
      readonly nodeIdx: number;
      readonly position: Position;
    }
  | {
      readonly kind: 'setCollapsed';
      readonly nodeIdx: number;
      readonly value: boolean;
    }
  | { readonly kind: 'deleteNodeOnly'; readonly nodeIdx: number }
  | { readonly kind: 'deleteSubtree'; readonly nodeIdx: number }
  | {
      readonly kind: 'connect';
      readonly fromIdx: number;
      readonly toIdx: number;
      readonly sourceSide: Side;
      readonly targetSide: Side;
    }
  | {
      readonly kind: 'updateEdge';
      readonly edgeIdx: number;
      readonly toIdx: number;
      readonly sourceSide: Side;
      readonly targetSide: Side;
    }
  | { readonly kind: 'removeEdge'; readonly edgeIdx: number };

/**
 * A `NodePatch` with each key independently present or absent. Under
 * `exactOptionalPropertyTypes` an absent key is meaningfully different
 * from `key: undefined`, which is why we use `fc.record`'s
 * `requiredKeys: []` variant rather than mapping `undefined` values.
 */
const arbNodePatch: fc.Arbitrary<NodePatch> = fc.record(
  {
    title: fc.string({ maxLength: 100 }),
    body: fc.string({ maxLength: 500 }),
    type: arbNodeType,
  },
  { requiredKeys: [] },
);

/** Non-negative integer used as an abstract node/image slot index. */
const arbSlot: fc.Arbitrary<number> = fc.integer({ min: 0, max: 255 });

const arbOpAddNode: fc.Arbitrary<Op> = arbPosition.map((position) => ({
  kind: 'addNode' as const,
  position,
}));

const arbOpConnect: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbSlot, arbSide, arbSide)
  .map(([fromIdx, toIdx, sourceSide, targetSide]) => ({
    kind: 'connect' as const,
    fromIdx,
    toIdx,
    sourceSide,
    targetSide,
  }));

const arbOpUpdateEdge: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbSlot, arbSide, arbSide)
  .map(([edgeIdx, toIdx, sourceSide, targetSide]) => ({
    kind: 'updateEdge' as const,
    edgeIdx,
    toIdx,
    sourceSide,
    targetSide,
  }));

const arbOpRemoveEdge: fc.Arbitrary<Op> = arbSlot.map((edgeIdx) => ({
  kind: 'removeEdge' as const,
  edgeIdx,
}));

const arbOpAddChild: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbPosition)
  .map(([nodeIdx, position]) => ({
    kind: 'addChild' as const,
    nodeIdx,
    position,
  }));

const arbOpUpdateNode: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbNodePatch)
  .map(([nodeIdx, patch]) => ({
    kind: 'updateNode' as const,
    nodeIdx,
    patch,
  }));

const arbOpAddImage: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbImageEntry)
  .map(([nodeIdx, image]) => ({
    kind: 'addImage' as const,
    nodeIdx,
    image,
  }));

const arbOpRemoveImage: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbSlot)
  .map(([nodeIdx, imageIdx]) => ({
    kind: 'removeImage' as const,
    nodeIdx,
    imageIdx,
  }));

const arbOpMoveNode: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, arbPosition)
  .map(([nodeIdx, position]) => ({
    kind: 'moveNode' as const,
    nodeIdx,
    position,
  }));

const arbOpSetCollapsed: fc.Arbitrary<Op> = fc
  .tuple(arbSlot, fc.boolean())
  .map(([nodeIdx, value]) => ({
    kind: 'setCollapsed' as const,
    nodeIdx,
    value,
  }));

const arbOpDeleteNodeOnly: fc.Arbitrary<Op> = arbSlot.map((nodeIdx) => ({
  kind: 'deleteNodeOnly' as const,
  nodeIdx,
}));

const arbOpDeleteSubtree: fc.Arbitrary<Op> = arbSlot.map((nodeIdx) => ({
  kind: 'deleteSubtree' as const,
  nodeIdx,
}));

/**
 * The op distribution is weighted so canvases actually grow: `addNode` and
 * `addChild` create cards, `connect` wires any two of them on any sides,
 * and the deletes are kept below growth so we still regularly reach
 * non-trivial sizes.
 */
const arbOp: fc.Arbitrary<Op> = fc.oneof(
  { arbitrary: arbOpAddNode, weight: 3 },
  { arbitrary: arbOpAddChild, weight: 4 },
  { arbitrary: arbOpConnect, weight: 5 },
  { arbitrary: arbOpUpdateEdge, weight: 1 },
  { arbitrary: arbOpRemoveEdge, weight: 1 },
  { arbitrary: arbOpUpdateNode, weight: 2 },
  { arbitrary: arbOpAddImage, weight: 2 },
  { arbitrary: arbOpRemoveImage, weight: 1 },
  { arbitrary: arbOpMoveNode, weight: 2 },
  { arbitrary: arbOpSetCollapsed, weight: 2 },
  { arbitrary: arbOpDeleteNodeOnly, weight: 1 },
  { arbitrary: arbOpDeleteSubtree, weight: 1 },
);

/**
 * Apply a single operation to `c`, resolving abstract slot indices into
 * the current node/image list by modulo (so any generated index is always
 * meaningful when the target list is non-empty). Ops that target an
 * empty list return `c` unchanged.
 */
function applyOp(c: Canvas, op: Op): Canvas {
  if (op.kind === 'addNode') {
    return addNode(c, { position: op.position });
  }

  if (c.nodes.length === 0) return c;

  if (op.kind === 'connect') {
    const from = c.nodes[op.fromIdx % c.nodes.length]!;
    const to = c.nodes[op.toIdx % c.nodes.length]!;
    return connect(c, {
      source: from.id,
      target: to.id,
      sourceSide: op.sourceSide,
      targetSide: op.targetSide,
    });
  }
  if (op.kind === 'updateEdge') {
    if (c.edges.length === 0) return c;
    const edge = c.edges[op.edgeIdx % c.edges.length]!;
    const to = c.nodes[op.toIdx % c.nodes.length]!;
    return updateEdge(c, edge.id, {
      source: edge.source,
      target: to.id,
      sourceSide: op.sourceSide,
      targetSide: op.targetSide,
    });
  }
  if (op.kind === 'removeEdge') {
    if (c.edges.length === 0) return c;
    return removeEdge(c, c.edges[op.edgeIdx % c.edges.length]!.id);
  }

  const nodeIdx = op.nodeIdx % c.nodes.length;
  const target = c.nodes[nodeIdx]!; // safe: nodeIdx is in [0, nodes.length)

  switch (op.kind) {
    case 'addChild':
      return addChild(c, target.id, { position: op.position });
    case 'updateNode':
      return updateNode(c, target.id, op.patch);
    case 'addImage':
      return addImage(c, target.id, op.image);
    case 'removeImage': {
      if (target.images.length === 0) return c;
      const imgIdx = op.imageIdx % target.images.length;
      return removeImage(c, target.id, target.images[imgIdx]!.id);
    }
    case 'moveNode':
      return moveNode(c, target.id, op.position);
    case 'setCollapsed':
      return setCollapsed(c, target.id, op.value);
    case 'deleteNodeOnly':
      return deleteNodeOnly(c, target.id);
    case 'deleteSubtree':
      return deleteSubtree(c, target.id);
  }
}

/* -------------------------------------------------------------------------- */
/* arbCanvas                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A `Canvas` produced by folding a random sequence of 0–30 mutator
 * operations over `emptyCanvas()`. By construction every generated canvas
 * satisfies the structural invariants enforced by `canvasSchema` — unique
 * node and edge ids, no dangling, self or duplicate connectors — which is
 * exactly Property 15.
 *
 * Individual property tests either consume the canvas directly (e.g.
 * Property 15 itself, Property 16 serialization round-trip) or `chain`
 * a canvas-scoped arbitrary onto it (e.g. `arbNodeId`, `arbParentChildPair`)
 * to draw an in-canvas id.
 */
export const arbCanvas: fc.Arbitrary<Canvas> = fc
  // `size: 'xlarge'` overrides fast-check's default small-biased sizing so
  // the op plan reliably lands in the middle of the [0, 30] range. Without
  // it the default bias produces mostly empty canvases (~70%), which
  // starves downstream property tests that need to draw an in-canvas node.
  .array(arbOp, { minLength: 0, maxLength: 30, size: 'xlarge' })
  .map((ops) => ops.reduce<Canvas>(applyOp, emptyCanvas()));

/* -------------------------------------------------------------------------- */
/* Fields the mutators never set                                              */
/* -------------------------------------------------------------------------- */

const TS = '2024-01-01T00:00:00.000Z';

const arbSource: fc.Arbitrary<Source> = fc.record(
  {
    kind: fc.constantFrom<SourceKind>('web', 'article', 'book', 'report', 'other'),
    title: fc.string({ maxLength: 40 }),
    authors: fc.array(fc.string({ maxLength: 20 }), { maxLength: 3 }),
    published: fc.constantFrom('2024', '2024-03', '2024-03-18'),
    container: fc.string({ maxLength: 40 }),
    url: fc.constantFrom('https://example.com/a', 'http://example.org/b?c=d'),
    doi: fc.string({ maxLength: 20 }),
    accessed: fc.constant('2024-03-18'),
    quote: fc.string({ maxLength: 80 }),
  },
  { requiredKeys: ['kind'] },
);

/** Every provenance origin, AI ones with each feature that proposes ideas. */
export const arbProvenance: fc.Arbitrary<Provenance> = fc.oneof(
  fc.boolean().map((edited): Provenance => ({ origin: 'researcher', edited })),
  fc.boolean().map((edited): Provenance => ({ origin: 'import', edited })),
  fc.boolean().map((edited): Provenance => ({ origin: 'unrecorded', edited })),
  fc
    .record({
      feature: fc.constantFrom<AiFeature>('ai.map', 'ai.expand', 'ai.capture', 'ai.research', 'ai.tidy'),
      model: fc.string({ minLength: 1, maxLength: 30 }),
      edited: fc.boolean(),
    })
    .map(({ feature, model, edited }): Provenance => ({
      origin: 'ai',
      ai: { feature, model, acceptedAt: TS },
      edited,
    })),
);

const arbWorkspace: fc.Arbitrary<Workspace> = fc.record(
  {
    intake: fc.record({ answer: fc.constantFrom(...INTAKE_ANSWERS), answeredAt: fc.constant(TS) }),
    focusStage: fc.constantFrom(...STAGE_IDS),
  },
  { requiredKeys: [] },
);

const arbNodeExtras = fc.record({
  source: fc.option(arbSource, { nil: undefined }),
  provenance: arbProvenance,
  caption: fc.option(fc.string({ maxLength: 60 }), { nil: undefined }),
  text: fc.option(fc.string({ maxLength: 60 }), { nil: undefined }),
});

const arbEdgeExtras = fc.record({
  hidden: fc.boolean(),
  provenance: arbProvenance,
  relationType: fc.constantFrom(...RELATION_IDS),
});

/**
 * A canvas from `arbCanvas` that also uses every field the mutators never
 * set: sources, image captions and text, hidden connectors, every provenance
 * origin and the workspace. Round-trip tests use it so a dropped field shows.
 */
export const arbRichCanvas: fc.Arbitrary<Canvas> = arbCanvas.chain((c) =>
  fc
    .record({
      nodes: fc.array(arbNodeExtras, { minLength: c.nodes.length, maxLength: c.nodes.length }),
      edges: fc.array(arbEdgeExtras, { minLength: c.edges.length, maxLength: c.edges.length }),
      workspace: fc.option(arbWorkspace, { nil: undefined }),
    })
    .map(({ nodes, edges, workspace }): Canvas => ({
      ...c,
      ...(workspace ? { workspace } : {}),
      nodes: c.nodes.map((n, i) => {
        const extra = nodes[i]!;
        return {
          ...n,
          provenance: extra.provenance,
          ...(extra.source ? { source: extra.source } : {}),
          images: n.images.map((img) => ({
            ...img,
            ...(extra.caption !== undefined ? { caption: extra.caption } : {}),
            ...(extra.text !== undefined ? { text: extra.text } : {}),
          })),
        };
      }),
      edges: c.edges.map((e, i) => {
        const extra = edges[i]!;
        return {
          ...e,
          provenance: extra.provenance,
          relationType: extra.relationType,
          ...(extra.hidden ? { hidden: true } : {}),
        };
      }),
    })),
);

/**
 * The same canvas as it would have been stored before schema version 2:
 * no `schemaVersion` or workspace, no node `fields` or `provenance`, no edge
 * `relationType` or `provenance`.
 */
export function toV1(c: Canvas): Record<string, unknown> {
  const { schemaVersion: _v, workspace: _w, ...canvas } = c;
  return {
    ...canvas,
    nodes: c.nodes.map(({ fields: _f, provenance: _p, ...node }) => node),
    edges: c.edges.map(({ relationType: _r, provenance: _p, ...edge }) => edge),
  };
}

/**
 * The same canvas as it would have been stored under schema version 2 (M0):
 * the full typed graph (node `fields`/`provenance`, edge
 * `relationType`/`provenance`, workspace), but stamped `schemaVersion: 2` and
 * carrying none of the version 3 additions — no `source.libraryEntryId`, no
 * Extracted_Provenance and no connector `anchor`. The v2→v3 migration must
 * leave every one of these fields untouched and only change the version, so
 * this is the exact input shape Property 29 draws from.
 */
export function toV2(c: Canvas): Record<string, unknown> {
  return { ...(c as Record<string, unknown>), schemaVersion: 2 };
}

/**
 * A canvas serialised as a version 2 store would hold it. Built from
 * `arbRichCanvas` (which exercises sources, image captions/text, hidden
 * connectors, every pre-M1 provenance origin and the workspace) and stamped
 * version 2. The underlying mutators and `arbRichCanvas` never introduce a
 * `source.libraryEntryId`, Extracted_Provenance or a connector `anchor`, so
 * every drawn canvas is a legitimate v2 canvas with no v3-only state.
 */
export const arbV2Canvas: fc.Arbitrary<Record<string, unknown>> = arbRichCanvas.map(toV2);

/* -------------------------------------------------------------------------- */
/* Version 3 canvases (M1)                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A Passage_Anchor with a non-empty quote and `0 <= start < end`, within the
 * schema's limits. Resolution against a real Paper_Text is a separate rule, so
 * the anchor only has to be structurally valid here (the schema does not check
 * the offsets against any text).
 */
const arbPassageAnchor: fc.Arbitrary<PassageAnchor> = fc
  .record({
    libraryEntryId: fc.uuid(),
    version: fc.integer({ min: 1, max: 9 }),
    page: fc.integer({ min: 1, max: 400 }),
    start: fc.integer({ min: 0, max: 5_000 }),
    span: fc.integer({ min: 1, max: 200 }),
    quote: fc.string({ minLength: 1, maxLength: 120 }),
  })
  .map(({ libraryEntryId, version, page, start, span, quote }): PassageAnchor => ({
    libraryEntryId,
    version,
    page,
    start,
    end: start + span,
    quote,
  }));

/** The extractor that stamped an item: the researcher, or an AI feature. */
const arbExtractor: fc.Arbitrary<Extractor> = fc.oneof(
  fc.constant<Extractor>({ by: 'researcher' }),
  fc
    .record({
      feature: fc.constantFrom<AiFeature>('ai.extract', 'ai.observe', 'ai.discover'),
      model: fc.string({ minLength: 1, maxLength: 30 }),
    })
    .map(({ feature, model }): Extractor => ({
      by: 'ai',
      ai: { feature, model, acceptedAt: TS },
    })),
);

/** Extracted_Provenance pinning a card or connector to a library passage. */
const arbExtractedProvenance: fc.Arbitrary<Provenance> = fc
  .tuple(arbPassageAnchor, arbExtractor)
  .map(([anchor, extractor]) => extractedProvenance(anchor, extractor));

/** One of the three Evidence-family node types M1 adds. */
const arbEvidenceType = fc.constantFrom<NodeType>('source', 'theme', 'interpretation');

/**
 * Per-node version-3 overlay: whether to retype the node to an Evidence type,
 * whether to stamp it with Extracted_Provenance, and (for a `source`) a
 * `libraryEntryId`. `undefined` leaves the node as its v2 self.
 */
const arbNodeV3 = fc.record({
  evidenceType: fc.option(arbEvidenceType, { nil: undefined }),
  extracted: fc.option(arbExtractedProvenance, { nil: undefined }),
  libraryEntryId: fc.option(fc.uuid(), { nil: undefined }),
});

/** Per-edge version-3 overlay: an optional connector Passage_Anchor. */
const arbEdgeV3 = fc.record({
  anchor: fc.option(arbPassageAnchor, { nil: undefined }),
});

/**
 * A schema-valid version 3 canvas that actually exercises the M1 additions:
 * Evidence-family cards (`source`, `theme`, `interpretation`), `libraryEntryId`
 * fields on source cards, Extracted_Provenance on cards, and connector
 * Passage_Anchors. Built from `arbRichCanvas` (already a valid typed graph with
 * sources, workspace and every pre-M1 provenance origin) so the structural
 * invariants — unique ids, no dangling, self or duplicate connectors — still
 * hold, and only additive v3 state is layered on. `migrateCanvas` is a no-op on
 * a v3 canvas, so the version stays 3.
 */
export const arbV3Canvas: fc.Arbitrary<Canvas> = arbRichCanvas.chain((c) =>
  fc
    .record({
      nodes: fc.array(arbNodeV3, { minLength: c.nodes.length, maxLength: c.nodes.length }),
      edges: fc.array(arbEdgeV3, { minLength: c.edges.length, maxLength: c.edges.length }),
    })
    .map(({ nodes, edges }): Canvas => ({
      ...c,
      nodes: c.nodes.map((n, i) => {
        const v3 = nodes[i]!;
        const type = v3.evidenceType ?? n.type;
        // Only `source` cards keep a `libraryEntryId`; every other type's
        // schema drops unknown field keys, so leave their fields empty.
        const fields =
          type === 'source' && v3.libraryEntryId !== undefined
            ? { libraryEntryId: v3.libraryEntryId }
            : {};
        return {
          ...n,
          type,
          fields,
          ...(v3.extracted ? { provenance: v3.extracted } : {}),
        };
      }),
      edges: c.edges.map((e, i) => {
        const v3 = edges[i]!;
        return v3.anchor ? { ...e, anchor: v3.anchor } : e;
      }),
    })),
);

/* -------------------------------------------------------------------------- */
/* Canvas-scoped arbitraries                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Uniform over the ids present in `c`. Precondition: `c.nodes.length > 0`.
 * Callers that want to draw an id out of an arbitrary canvas should
 * `chain` this onto `arbCanvas.filter((c) => c.nodes.length > 0)`.
 */
export function arbNodeId(c: Canvas): fc.Arbitrary<UUID> {
  if (c.nodes.length === 0) {
    throw new Error('arbNodeId requires a non-empty canvas');
  }
  return fc.constantFrom(...c.nodes.map((n) => n.id));
}

/**
 * Uniform over the connectors in `c`. Precondition: `c` has at least one
 * connector; `chain` it onto `arbCanvas.filter((c) => c.edges.length > 0)`.
 */
export function arbEdge(c: Canvas): fc.Arbitrary<Canvas['edges'][number]> {
  if (c.edges.length === 0) {
    throw new Error('arbEdge requires a canvas with >= 1 connector');
  }
  return fc.constantFrom(...c.edges);
}
