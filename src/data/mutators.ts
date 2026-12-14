/**
 * Pure mutators for the Root `Canvas`.
 *
 * Every mutator in this module is a pure function `(Canvas, ...) => Canvas`.
 * The input canvas is never mutated; on success a new `Canvas` object is
 * returned. Whenever the canvas changes, `canvas.updatedAt` is bumped to
 * `now()`.
 *
 * Guarding: an invariant-breaking or nonsensical input (unknown id, a
 * connector from a node to itself, a duplicate connector, ...) returns the
 * input canvas unchanged. No exceptions are thrown; the store's write path
 * re-validates with `canvasSchema.safeParse` before committing.
 */

import type { PassageAnchor } from './anchor';
import { newId } from './ids';
import { IMAGE_CAPTION_MAX, IMAGE_DATA_URL_MAX_BYTES, IMAGE_TEXT_MAX } from './limits';
import { FALLBACK_RELATION, defaultRelation, fieldsForType, markEdited, researcherProvenance } from './model';
import type { Provenance, RelationId, Workspace } from './model';
import { CANVAS_SCHEMA_VERSION } from './schema';
import { cleanSource } from './source';
import { now } from './time';
import {
  computeFacingSides,
  downstreamIds,
  isDuplicateEdge,
  resolveEdgeSides,
  subtreeIds,
  visibleNodeIds,
} from './graph';
import type { Canvas, Edge, ImageEntry, Node, NodeType, Position, Side, Source, UUID } from './types';

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Return the byte length of `s` when UTF-8 encoded. Used to cap image data
 * URLs by their actual on-the-wire size rather than JavaScript character
 * count.
 */
function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * Return a new node list built by applying `patch` to the node whose `id`
 * matches; other nodes are passed through unchanged. Returns `null` when
 * `id` is not present so callers can short-circuit to a no-op.
 */
function replaceNode(
  nodes: Node[],
  id: UUID,
  patch: (n: Node) => Node,
): Node[] | null {
  const idx = nodes.findIndex((n) => n.id === id);
  if (idx === -1) return null;
  const current = nodes[idx];
  // idx came from findIndex on the same array, so this is defined; the
  // assertion narrows the `noUncheckedIndexedAccess` union.
  if (current === undefined) return null;
  const next = nodes.slice();
  next[idx] = patch(current);
  return next;
}

/**
 * Re-resolve the stored sides of automatic (unpinned) connector ends touching
 * `moved`, so a canvas always stores the sides its connectors are drawn on.
 * Returns `edges` itself when nothing changes.
 */
function refreshAutoSides(nodes: readonly Node[], edges: readonly Edge[], moved: ReadonlySet<UUID>): readonly Edge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let changed = false;
  const next = edges.map((e) => {
    if (!moved.has(e.source) && !moved.has(e.target)) return e;
    if (e.sourcePinned && e.targetPinned) return e;
    const from = byId.get(e.source);
    const to = byId.get(e.target);
    if (!from || !to) return e;
    const sides = resolveEdgeSides(e, from.position, to.position);
    if (sides.sourceSide === e.sourceSide && sides.targetSide === e.targetSide) return e;
    changed = true;
    return { ...e, ...sides };
  });
  return changed ? next : edges;
}

/* -------------------------------------------------------------------------- */
/* emptyCanvas                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Return a fresh `Canvas` with a new id, empty title, no nodes, and a
 * timestamp of `now()`.
 */
export function emptyCanvas(): Canvas {
  return {
    id: newId(),
    schemaVersion: CANVAS_SCHEMA_VERSION,
    title: '',
    nodes: [],
    edges: [],
    updatedAt: now(),
  };
}

/* -------------------------------------------------------------------------- */
/* addNode / addChild                                                         */
/* -------------------------------------------------------------------------- */

/**
 * What a new node starts with. Content left out starts blank (a `topic` with
 * no title or body). `provenance` defaults to the researcher; anything else
 * is built with the constructors in `model/provenance.ts`.
 */
export interface NewNodeOptions {
  position: Position;
  title?: string;
  body?: string;
  type?: NodeType;
  fields?: Readonly<Record<string, unknown>>;
  provenance?: Provenance;
}

function newNode(opts: NewNodeOptions, ts: string): Node {
  const type = opts.type ?? 'topic';
  return {
    id: newId(),
    title: opts.title ?? '',
    body: opts.body ?? '',
    images: [],
    type,
    fields: opts.fields ? fieldsForType(type, opts.fields) : {},
    provenance: opts.provenance ?? researcherProvenance(),
    position: opts.position,
    collapsed: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

/**
 * Append a new, unconnected node at `position`. Works on any canvas, empty or
 * not: ideas do not have to hang from anything.
 */
export function addNode(c: Canvas, opts: NewNodeOptions): Canvas {
  const ts = now();
  return { ...c, nodes: [...c.nodes, newNode(opts, ts)], updatedAt: ts };
}

/**
 * Append a new node at `position` and connect `parentId` to it. The connector
 * follows the facing sides of the two cards unless `sourceSide` / `targetSide`
 * are given, which pins that end. A collapsed parent is expanded so the new node is visible.
 * The connector has the new node's provenance. Unknown `parentId` returns `c` unchanged.
 */
export function addChild(
  c: Canvas,
  parentId: UUID,
  opts: NewNodeOptions & { sourceSide?: Side; targetSide?: Side; relationType?: RelationId },
): Canvas {
  const parent = c.nodes.find((n) => n.id === parentId);
  if (parent === undefined) return c;

  const ts = now();
  const child = newNode(opts, ts);
  const facing = computeFacingSides(parent.position, opts.position);
  const edge: Edge = {
    id: newId(),
    source: parentId,
    target: child.id,
    sourceSide: opts.sourceSide ?? facing.sourceSide,
    targetSide: opts.targetSide ?? facing.targetSide,
    // A side that was asked for is the user's choice, so it stays put.
    sourcePinned: opts.sourceSide !== undefined,
    targetPinned: opts.targetSide !== undefined,
    // Only what the caller says the connector means: a new child is a plain link otherwise.
    relationType: opts.relationType ?? FALLBACK_RELATION,
    provenance: child.provenance,
  };
  const nodes = c.nodes.map((n) =>
    n.id === parentId && n.collapsed ? { ...n, collapsed: false, updatedAt: ts } : n,
  );
  nodes.push(child);
  return { ...c, nodes, edges: [...c.edges, edge], updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* updateNode                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Fields on a `Node` that `updateNode` is allowed to patch. Position moves
 * go through `moveNode`; collapse toggles go through `setCollapsed`; image
 * mutations go through `addImage` / `removeImage`; timestamps and structural
 * fields (`id`, `parentId`) are never patched here.
 */
export interface NodePatch {
  title?: string;
  body?: string;
  type?: NodeType;
  /** New values for the type's own fields; replaces the ones recorded. */
  fields?: Readonly<Record<string, unknown>>;
  /** A new source, or `null` to remove the one recorded. */
  source?: Source | null;
}

/**
 * Shallow-merge `patch` into the node identified by `id` (R4.2 / R4.3 /
 * R4.6). Fields absent from the patch are preserved. `updatedAt` is bumped
 * on both the node and the canvas whenever the node exists.
 *
 * Retyping keeps the type fields the new type also defines and drops the
 * rest; patched `fields` are likewise trimmed to what the type defines.
 *
 * Unknown `id` returns `c` unchanged.
 */
export function updateNode(c: Canvas, id: UUID, patch: NodePatch): Canvas {
  const ts = now();
  const edits =
    patch.title !== undefined ||
    patch.body !== undefined ||
    patch.type !== undefined ||
    patch.fields !== undefined ||
    patch.source !== undefined;
  const nextNodes = replaceNode(c.nodes, id, (n) => {
    const type = patch.type ?? n.type;
    const next: Node = {
      ...n,
      ...(patch.title !== undefined ? { title: patch.title } : null),
      ...(patch.body !== undefined ? { body: patch.body } : null),
      type,
      fields:
        patch.type !== undefined || patch.fields !== undefined ? fieldsForType(type, patch.fields ?? n.fields) : n.fields,
      // Editing an idea that came from AI makes it the researcher's (`edited`).
      provenance: edits ? markEdited(n.provenance) : n.provenance,
      updatedAt: ts,
    };
    if (patch.source === undefined) return next;
    const source = patch.source === null ? null : cleanSource(patch.source);
    if (source) return { ...next, source };
    const { source: _removed, ...rest } = next;
    return rest;
  });
  if (nextNodes === null) return c;
  return { ...c, nodes: nextNodes, updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* describeImages                                                             */
/* -------------------------------------------------------------------------- */

export interface ImageDescriptionPatch {
  readonly imageId: UUID;
  readonly caption: string;
  readonly text: string;
}

/**
 * Set the caption and visible text of images on the node `id`, matched by
 * image id. Text is cut to the schema limits; an empty `text` removes it.
 * Images not described keep what they had. Unknown node, or nothing to
 * change, returns `c` unchanged.
 */
export function describeImages(c: Canvas, id: UUID, descriptions: readonly ImageDescriptionPatch[]): Canvas {
  const byImage = new Map(descriptions.map((d) => [d.imageId, d]));
  const node = c.nodes.find((n) => n.id === id);
  if (!node || !node.images.some((img) => byImage.has(img.id))) return c;
  const ts = now();
  const nextNodes = replaceNode(c.nodes, id, (n) => ({
    ...n,
    images: n.images.map((img) => {
      const d = byImage.get(img.id);
      if (!d) return img;
      const caption = d.caption.trim().slice(0, IMAGE_CAPTION_MAX);
      const text = d.text.trim().slice(0, IMAGE_TEXT_MAX);
      const { caption: _caption, text: _text, ...rest } = img;
      return { ...rest, ...(caption ? { caption } : null), ...(text ? { text } : null) };
    }),
    updatedAt: ts,
  }));
  if (nextNodes === null) return c;
  return { ...c, nodes: nextNodes, updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* addImage                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Append `image` to the images list of the node identified by `id` (R4.4).
 *
 * Rejects (returns `c` unchanged) when:
 *   - The node is not present in `c`.
 *   - `image.dataUrl` exceeds the 2 MB byte cap (design.md §Error Handling
 *     — user-input error surfaced inline by the editor; the mutator itself
 *     is silently defensive).
 */
export function addImage(c: Canvas, id: UUID, image: ImageEntry): Canvas {
  if (byteLength(image.dataUrl) > IMAGE_DATA_URL_MAX_BYTES) return c;
  const ts = now();
  const nextNodes = replaceNode(c.nodes, id, (n) => ({
    ...n,
    images: [...n.images, image],
    provenance: markEdited(n.provenance),
    updatedAt: ts,
  }));
  if (nextNodes === null) return c;
  return { ...c, nodes: nextNodes, updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* removeImage                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Remove the image identified by `imageId` from the images list of the node
 * identified by `id` (R4.5). If the node or the image is not present the
 * canvas is returned unchanged (no timestamp bump).
 */
export function removeImage(c: Canvas, id: UUID, imageId: UUID): Canvas {
  const nodeIdx = c.nodes.findIndex((n) => n.id === id);
  if (nodeIdx === -1) return c;
  const node = c.nodes[nodeIdx];
  // nodeIdx came from findIndex on the same array; the guard narrows the
  // `noUncheckedIndexedAccess` union.
  if (node === undefined) return c;
  const imgIdx = node.images.findIndex((img) => img.id === imageId);
  if (imgIdx === -1) return c;
  const ts = now();
  const nextImages = node.images.slice();
  nextImages.splice(imgIdx, 1);
  const nextNodes = c.nodes.slice();
  nextNodes[nodeIdx] = { ...node, images: nextImages, provenance: markEdited(node.provenance), updatedAt: ts };
  return { ...c, nodes: nextNodes, updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* moveNode                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Set the position of the node identified by `id`. Other cards are untouched;
 * connectors follow their card, and their automatic ends are re-resolved.
 * Unknown `id` returns `c` unchanged.
 */
export function moveNode(c: Canvas, id: UUID, position: Position): Canvas {
  return moveNodes(c, new Map([[id, position]]));
}

/**
 * Set the positions of several nodes at once (a multi-card drag is one edit).
 * Ids that are unknown are ignored; `c` is returned unchanged when nothing
 * moves. Automatic connector ends touching a moved card are re-resolved.
 */
export function moveNodes(c: Canvas, positions: ReadonlyMap<UUID, Position>): Canvas {
  const ts = now();
  let changed = false;
  const nodes = c.nodes.map((n) => {
    const next = positions.get(n.id);
    if (next === undefined || (next.x === n.position.x && next.y === n.position.y)) return n;
    changed = true;
    return { ...n, position: next, updatedAt: ts };
  });
  if (!changed) return c;
  const edges = refreshAutoSides(nodes, c.edges, new Set(positions.keys()));
  return { ...c, nodes, edges: edges as Edge[], updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* setCollapsed                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Set the `collapsed` flag on the node identified by `id` (R6.1 / R6.3).
 * A node's own `collapsed` hides its children, not itself. Unknown `id`
 * returns `c` unchanged.
 */
export function setCollapsed(c: Canvas, id: UUID, collapsed: boolean): Canvas {
  const ts = now();
  const nextNodes = replaceNode(c.nodes, id, (n) => ({
    ...n,
    collapsed,
    updatedAt: ts,
  }));
  if (nextNodes === null) return c;
  // Showing or hiding all of them ends any one-at-a-time reveal.
  return { ...c, nodes: nextNodes, edges: unhideFrom(c.edges, new Set([id])), updatedAt: ts };
}

/** Clear the `hidden` flag on connectors leaving any of `sources`. Keeps the array when nothing changes. */
function unhideFrom(edges: readonly Edge[], sources: ReadonlySet<UUID>): Edge[] {
  if (!edges.some((e) => e.hidden === true && sources.has(e.source))) return edges as Edge[];
  return edges.map((e) => {
    if (e.hidden !== true || !sources.has(e.source)) return e;
    const { hidden: _hidden, ...rest } = e;
    return rest;
  });
}

/* -------------------------------------------------------------------------- */
/* revealChild / hideChild                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Show one child of `parentId` (an idea it connects to) without showing the
 * others. A collapsed parent switches to revealing its children one at a
 * time: every other child stays hidden. The revealed child keeps its own
 * branch folded (it is collapsed if it was hidden and has children), so ideas
 * further down are revealed the same way. Once every child is shown the
 * parent is simply expanded. Returns `c` when `childId` is not a child of
 * `parentId` or is already shown.
 */
export function revealChild(c: Canvas, parentId: UUID, childId: UUID): Canvas {
  const parent = c.nodes.find((n) => n.id === parentId);
  if (!parent || !c.edges.some((e) => e.source === parentId && e.target === childId)) return c;
  const visible = visibleNodeIds(c);
  if (visible.has(childId) && visible.has(parentId) && !parent.collapsed &&
      !c.edges.some((e) => e.source === parentId && e.target === childId && e.hidden === true)) {
    return c;
  }

  const ts = now();
  let edges: Edge[] = c.edges.map((e) => {
    if (e.source !== parentId) return e;
    if (e.target === childId) {
      if (e.hidden !== true) return e;
      const { hidden: _hidden, ...rest } = e;
      return rest;
    }
    // A collapsed parent hid them all; keep the others hidden one by one.
    return parent.collapsed && e.hidden !== true ? { ...e, hidden: true } : e;
  });
  // Every child shown: back to a plainly expanded parent.
  if (!edges.some((e) => e.source === parentId && e.hidden === true)) {
    edges = unhideFrom(edges, new Set([parentId]));
  }
  const childHasChildren = c.edges.some((e) => e.source === childId);
  const nodes = c.nodes.map((n) => {
    if (n.id === parentId && n.collapsed) return { ...n, collapsed: false, updatedAt: ts };
    if (n.id === childId && !visible.has(childId) && childHasChildren && !n.collapsed) {
      return { ...n, collapsed: true, updatedAt: ts };
    }
    return n;
  });
  return { ...c, nodes, edges, updatedAt: ts };
}

/**
 * Hide one child of `parentId` again, leaving its other children shown. When
 * that leaves no child shown, the parent is simply collapsed. Returns `c` when
 * `childId` is not a child of `parentId` or is already hidden by it.
 */
export function hideChild(c: Canvas, parentId: UUID, childId: UUID): Canvas {
  const parent = c.nodes.find((n) => n.id === parentId);
  if (!parent || parent.collapsed) return c;
  const toChild = c.edges.filter((e) => e.source === parentId && e.target === childId);
  if (toChild.length === 0 || toChild.every((e) => e.hidden === true)) return c;

  const ts = now();
  const edges = c.edges.map((e) =>
    e.source === parentId && e.target === childId ? { ...e, hidden: true } : e,
  );
  if (edges.every((e) => e.source !== parentId || e.hidden === true)) {
    return {
      ...c,
      nodes: c.nodes.map((n) => (n.id === parentId ? { ...n, collapsed: true, updatedAt: ts } : n)),
      edges: unhideFrom(edges, new Set([parentId])),
      updatedAt: ts,
    };
  }
  return { ...c, edges, updatedAt: ts };
}

/* -------------------------------------------------------------------------- */
/* expandSubtree                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Clear `collapsed` on the node identified by `id` and on every descendant,
 * so the whole branch becomes visible (unlike `setCollapsed`, which only
 * reveals one level). Returns `c` unchanged when the id is unknown or no
 * node in the branch is collapsed.
 */
export function expandSubtree(c: Canvas, id: UUID): Canvas {
  if (!c.nodes.some((n) => n.id === id)) return c;
  return expandMany(c, [id]);
}

/* -------------------------------------------------------------------------- */
/* collapseMany / expandMany                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Collapse every node in `ids` that has something connected below it (a
 * node with no outgoing connector has nothing to hide). Returns `c`
 * unchanged when nothing changes.
 */
export function collapseMany(c: Canvas, ids: Iterable<UUID>): Canvas {
  const wanted = new Set(ids);
  const hasChildren = new Set(c.edges.map((e) => e.source));
  const ts = now();
  const collapsedNow = new Set<UUID>();
  const nextNodes = c.nodes.map((n) => {
    if (!wanted.has(n.id) || n.collapsed || !hasChildren.has(n.id)) return n;
    collapsedNow.add(n.id);
    return { ...n, collapsed: true, updatedAt: ts };
  });
  if (collapsedNow.size === 0) return c;
  return { ...c, nodes: nextNodes, edges: unhideFrom(c.edges, collapsedNow), updatedAt: ts };
}

/**
 * Expand every node in `ids` together with its whole branch (as
 * `expandSubtree` does for one node). Returns `c` unchanged when nothing in
 * those branches is collapsed.
 */
export function expandMany(c: Canvas, ids: Iterable<UUID>): Canvas {
  const branch = new Set<UUID>();
  for (const id of ids) {
    if (!c.nodes.some((n) => n.id === id)) continue;
    branch.add(id);
    for (const d of downstreamIds(c, id)) branch.add(d);
  }
  const ts = now();
  let changed = false;
  const nextNodes = c.nodes.map((n) => {
    if (!branch.has(n.id) || !n.collapsed) return n;
    changed = true;
    return { ...n, collapsed: false, updatedAt: ts };
  });
  const nextEdges = unhideFrom(c.edges, branch);
  if (nextEdges !== c.edges) changed = true;
  return changed ? { ...c, nodes: nextNodes, edges: nextEdges, updatedAt: ts } : c;
}

/* -------------------------------------------------------------------------- */
/* setCanvasTitle                                                             */
/* -------------------------------------------------------------------------- */

/** Rename the canvas. Returns `c` unchanged when the title is identical. */
export function setCanvasTitle(c: Canvas, title: string): Canvas {
  if (c.title === title) return c;
  return { ...c, title, updatedAt: now() };
}

/**
 * Merge `patch` into the canvas's workspace state (intake answer, focus
 * stage). A key set to `undefined` is removed. Returns `c` unchanged when
 * nothing changes.
 */
export function setWorkspace(c: Canvas, patch: { readonly [K in keyof Workspace]?: Workspace[K] | undefined }): Canvas {
  const current: Workspace = c.workspace ?? {};
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  const same =
    Object.keys(next).length === Object.keys(current).length &&
    Object.keys(next).every((k) => JSON.stringify(next[k]) === JSON.stringify((current as Record<string, unknown>)[k]));
  if (same) return c;
  return { ...c, workspace: next as Workspace, updatedAt: now() };
}

/* -------------------------------------------------------------------------- */
/* deleteNodeOnly / deleteSubtree                                             */
/* -------------------------------------------------------------------------- */

function removeNodes(c: Canvas, doomed: ReadonlySet<UUID>): Canvas {
  return {
    ...c,
    nodes: c.nodes.filter((n) => !doomed.has(n.id)),
    edges: c.edges.filter((e) => !doomed.has(e.source) && !doomed.has(e.target)),
    updatedAt: now(),
  };
}

/**
 * Remove the node identified by `id` and every connector attached to it. The
 * nodes it was connected to stay where they are. Unknown `id` returns `c`
 * unchanged.
 */
export function deleteNodeOnly(c: Canvas, id: UUID): Canvas {
  if (!c.nodes.some((n) => n.id === id)) return c;
  return removeNodes(c, new Set([id]));
}

/**
 * Remove the node identified by `id` together with every node that hangs only
 * from it (see `subtreeIds`), and all connectors attached to any of them.
 * Unknown `id` returns `c` unchanged.
 */
export function deleteSubtree(c: Canvas, id: UUID): Canvas {
  const doomed = subtreeIds(c, id);
  if (doomed.size === 0) return c;
  return removeNodes(c, doomed);
}

/* -------------------------------------------------------------------------- */
/* Connectors                                                                 */
/* -------------------------------------------------------------------------- */

export interface ConnectorEnds {
  source: UUID;
  target: UUID;
  sourceSide: Side;
  targetSide: Side;
  /** The user chose this side; it stays when the card moves. Defaults to false on `connect`, to the current value on `updateEdge`. */
  sourcePinned?: boolean | undefined;
  targetPinned?: boolean | undefined;
}

/** Why a set of ends cannot form a connector, or `null` when it can. */
function rejectEnds(c: Canvas, ends: ConnectorEnds, ignoreId?: UUID): string | null {
  if (ends.source === ends.target) return 'self';
  const ids = new Set(c.nodes.map((n) => n.id));
  if (!ids.has(ends.source) || !ids.has(ends.target)) return 'unknown';
  if (isDuplicateEdge(c, ends, ignoreId)) return 'duplicate';
  return null;
}

/**
 * Add a connector. Rejected (returns `c`) for a connector from a node to
 * itself, an unknown node, or a connector that repeats an existing one. Two
 * cards may share any number of connectors as long as they attach to
 * different sides. The connector starts with `relationType` when given,
 * otherwise with the validity map's default relation for the two card types
 * (`related-to` when the pair has none).
 */
export function connect(c: Canvas, ends: ConnectorEnds, relationType?: RelationId, provenance?: Provenance): Canvas {
  const from = c.nodes.find((n) => n.id === ends.source);
  const to = c.nodes.find((n) => n.id === ends.target);
  if (from === undefined || to === undefined || rejectEnds(c, ends) !== null) return c;
  const edge: Edge = {
    id: newId(),
    source: ends.source,
    target: ends.target,
    sourceSide: ends.sourceSide,
    targetSide: ends.targetSide,
    sourcePinned: ends.sourcePinned ?? false,
    targetPinned: ends.targetPinned ?? false,
    relationType: relationType ?? defaultRelation(from.type, to.type),
    provenance: provenance ?? researcherProvenance(),
  };
  return { ...c, edges: [...c.edges, edge], updatedAt: now() };
}

/**
 * Re-attach an existing connector: move either end to another card or to
 * another side of the same card. Same guards as `connect`. Pin flags that are
 * not given are kept. Returns `c` when nothing changes.
 */
export function updateEdge(c: Canvas, edgeId: UUID, ends: ConnectorEnds): Canvas {
  const current = c.edges.find((e) => e.id === edgeId);
  if (current === undefined) return c;
  const next: Edge = {
    id: current.id,
    source: ends.source,
    target: ends.target,
    sourceSide: ends.sourceSide,
    targetSide: ends.targetSide,
    sourcePinned: ends.sourcePinned ?? current.sourcePinned,
    targetPinned: ends.targetPinned ?? current.targetPinned,
    relationType: current.relationType,
    ...(current.hidden !== undefined ? { hidden: current.hidden } : {}),
    ...(current.anchor !== undefined ? { anchor: current.anchor } : {}),
    // Attaching it to another card is an edit; moving an end to another side is not.
    provenance:
      ends.source !== current.source || ends.target !== current.target
        ? markEdited(current.provenance)
        : current.provenance,
  };
  if (
    next.source === current.source &&
    next.target === current.target &&
    next.sourceSide === current.sourceSide &&
    next.targetSide === current.targetSide &&
    next.sourcePinned === current.sourcePinned &&
    next.targetPinned === current.targetPinned
  ) {
    return c;
  }
  if (rejectEnds(c, ends, edgeId) !== null) return c;
  return { ...c, edges: c.edges.map((e) => (e.id === edgeId ? next : e)), updatedAt: now() };
}

/**
 * Hand a connector back to automatic routing: both ends are unpinned and take
 * the sides that face each other. Returns `c` when it is already automatic or
 * the facing sides would repeat another connector.
 */
export function autoRouteEdge(c: Canvas, edgeId: UUID): Canvas {
  const edge = c.edges.find((e) => e.id === edgeId);
  if (edge === undefined) return c;
  const from = c.nodes.find((n) => n.id === edge.source);
  const to = c.nodes.find((n) => n.id === edge.target);
  if (!from || !to) return c;
  const sides = computeFacingSides(from.position, to.position);
  return updateEdge(c, edgeId, { ...edge, ...sides, sourcePinned: false, targetPinned: false });
}

/**
 * Set what a connector means. Any known relation is accepted, even one the
 * map does not allow for the two cards: validity is a rule, not a guard.
 * Unknown `edgeId` or an unchanged relation returns `c`.
 */
export function setEdgeRelation(c: Canvas, edgeId: UUID, relationType: RelationId): Canvas {
  const current = c.edges.find((e) => e.id === edgeId);
  if (current === undefined || current.relationType === relationType) return c;
  const next: Edge = { ...current, relationType, provenance: markEdited(current.provenance) };
  return { ...c, edges: c.edges.map((e) => (e.id === edgeId ? next : e)), updatedAt: now() };
}

function sameAnchor(a: PassageAnchor | undefined, b: PassageAnchor | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.libraryEntryId === b.libraryEntryId &&
    a.version === b.version &&
    a.page === b.page &&
    a.start === b.start &&
    a.end === b.end &&
    a.quote === b.quote
  );
}

/**
 * Set (or clear with `null`) the `PassageAnchor` on the connector identified
 * by `edgeId` (Requirements 10.11, 10.12). Unknown `edgeId` or an unchanged
 * anchor returns `c` unchanged.
 */
export function setEdgeAnchor(c: Canvas, edgeId: UUID, anchor: PassageAnchor | null): Canvas {
  const current = c.edges.find((e) => e.id === edgeId);
  if (current === undefined) return c;
  const nextAnchor = anchor ?? undefined;
  if (sameAnchor(current.anchor, nextAnchor)) return c;
  const { anchor: _removed, ...rest } = current;
  const next: Edge = {
    ...rest,
    ...(nextAnchor !== undefined ? { anchor: { ...nextAnchor } } : {}),
    provenance: markEdited(current.provenance),
  };
  return { ...c, edges: c.edges.map((e) => (e.id === edgeId ? next : e)), updatedAt: now() };
}

/** Remove one connector. Both cards stay. Unknown `edgeId` returns `c` unchanged. */
export function removeEdge(c: Canvas, edgeId: UUID): Canvas {
  if (!c.edges.some((e) => e.id === edgeId)) return c;
  return { ...c, edges: c.edges.filter((e) => e.id !== edgeId), updatedAt: now() };
}
