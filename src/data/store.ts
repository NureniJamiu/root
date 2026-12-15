/**
 * Zustand store and typed `canvasActions` for the Root MVP.
 *
 * The store is the single source of truth for the running app:
 *
 *   - `canvas`        — the persisted domain model (design.md §Data Models,
 *                        also the shape defined by `canvasSchema`).
 *   - `selection`     — which node or connector the user has selected on the
 *                        surface; both null when nothing is selected.
 *   - `editor`        — which node's `NodeEditor` is open; null when the
 *                        editor is closed.
 *   - `deletePrompt`  — which node's delete confirmation modal is open.
 *   - `viewport`      — pan and zoom state mirrored from React Flow so
 *                        persistence and non-React consumers can read it
 *                        without touching the RF instance.
 *
 * All writes to `canvas` route through `canvasActions`, which is the ONLY
 * documented mutation surface (Requirement 10.4). Each action:
 *
 *   1. Snapshots the current state.
 *   2. Invokes the pure mutator from `./mutators`.
 *   3. Re-validates the result with `canvasSchema.safeParse`. On failure
 *      the write is aborted and a `saveError` event is broadcast on the
 *      `storeEvents` bus (design.md §Error Handling — the store's parse
 *      is the "second line of defence" behind the mutator's guards).
 *   4. On success, commits the new canvas plus any coupled UI-state
 *      changes (e.g. opening the editor for a newly created node so
 *      R2.4 / R3.3 hold end-to-end).
 *
 * UI-state actions (`select`, `openEditor`, `closeEditor`,
 * `openDeletePrompt`, `closeDeletePrompt`, `setViewport`) are plain
 * `setState` calls; they bypass `safeParse` because they never touch
 * `canvas`.
 */

import { create } from 'zustand';

import { canvasSchema } from './schema';
import {
  addChild as mutAddChild,
  addImage as mutAddImage,
  addNode as mutAddNode,
  autoRouteEdge as mutAutoRouteEdge,
  collapseMany as mutCollapseMany,
  connect as mutConnect,
  deleteNodeOnly as mutDeleteNodeOnly,
  deleteSubtree as mutDeleteSubtree,
  describeImages as mutDescribeImages,
  emptyCanvas,
  expandMany as mutExpandMany,
  expandSubtree as mutExpandSubtree,
  moveNode as mutMoveNode,
  moveNodes as mutMoveNodes,
  removeEdge as mutRemoveEdge,
  removeImage as mutRemoveImage,
  revealChild as mutRevealChild,
  hideChild as mutHideChild,
  setCanvasTitle as mutSetCanvasTitle,
  setWorkspace as mutSetWorkspace,
  setCollapsed as mutSetCollapsed,
  setEdgeAnchor as mutSetEdgeAnchor,
  setEdgeRelation as mutSetEdgeRelation,
  updateEdge as mutUpdateEdge,
  updateNode as mutUpdateNode,
} from './mutators';
import type { PassageAnchor } from './anchor';
import type { ConnectorEnds, ImageDescriptionPatch, NodePatch } from './mutators';
import {
  placeEvidenceItem as mutPlaceEvidenceItem,
  placeSourceEntry as mutPlaceSourceEntry,
} from './placement';
import { placeMethodologyCandidate as mutPlaceMethodologyCandidate } from './methodologyProposals';
import type {
  PlaceMethodologyCandidateOptions,
  PlaceMethodologyCandidateResult,
} from './methodologyProposals';
import type {
  PlaceEvidenceItemOptions,
  PlaceSourceEntryOptions,
  PlaceableLibraryEntry,
  PlacementOutcome,
} from './placement';
import type { EvidenceItem } from '../lib/evidence-record';
import { FALLBACK_RELATION, fieldsForType, sameFields } from './model';
import type { Provenance, RelationId, Workspace } from './model';
import { emitSaveError } from './storeEvents';
import { computeFacingSides, subtreeIds } from './graph';
import { NODE_BODY_MAX, NODE_TITLE_MAX } from './limits';
import { sameSource } from './source';
import type { Canvas, ImageEntry, NodeType, Position, Side, Source, UUID } from './types';

/** The values the node editor saves in one go. */
export interface NodeEdits {
  readonly title: string;
  readonly body: string;
  readonly type: NodeType;
  /** The type's own fields; absent leaves them as they are (trimmed to `type`). */
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly images: readonly ImageEntry[];
  /** The idea's source; `null` removes it, absent leaves it as it is. */
  readonly source?: Source | null;
}

/* -------------------------------------------------------------------------- */
/* State shape                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The full store shape (design.md §Store Shape). Every field is required so
 * `exactOptionalPropertyTypes` doesn't force callers to remember to omit
 * "null-ish" branches — `null` is the well-defined "not selected / not
 * open" value.
 */
export interface CanvasState {
  canvas: Canvas;
  selection: { nodeId: UUID | null; edgeId: UUID | null };
  /** Every card selected on the canvas (Ctrl/⌘-click or drag box); `selection.nodeId` is the inspected one. */
  multiSelectedIds: readonly UUID[];
  /** `isNew` marks an idea that was just added, so Cancel can discard it. */
  editor: { openNodeId: UUID | null; isNew?: boolean };
  deletePrompt: { nodeId: UUID | null };
  viewport: { x: number; y: number; zoom: number };
}

/* -------------------------------------------------------------------------- */
/* Store                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The initial state used both by `useCanvasStore` and by tests that need a
 * clean slate. Broken out as a function so each call produces a fresh
 * `Canvas` (unique id and timestamp) rather than aliasing a module-level
 * object.
 */
function initialState(): CanvasState {
  return {
    canvas: emptyCanvas(),
    selection: { nodeId: null, edgeId: null },
    multiSelectedIds: [],
    editor: { openNodeId: null },
    deletePrompt: { nodeId: null },
    viewport: { x: 0, y: 0, zoom: 1 },
  };
}

/**
 * The React-bound Zustand hook. Components subscribe with a selector, e.g.
 * `useCanvasStore((s) => s.canvas.nodes)`. Direct mutation of the returned
 * state is not supported — write through `canvasActions`.
 */
export const useCanvasStore = create<CanvasState>(initialState);

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Diff two canvases and return the id of a node that appears in `after`
 * but not in `before`. Used by `addRoot` / `addChild` so the store can
 * open the editor on the freshly created node (R2.4 / R3.3). Returns
 * `null` when the mutator did not add a node (e.g. a guarded no-op that
 * somehow slipped through the identity check).
 */
function findNewNodeId(before: Canvas, after: Canvas): UUID | null {
  if (after.nodes.length !== before.nodes.length + 1) return null;
  const seen = new Set<UUID>(before.nodes.map((n) => n.id));
  for (const n of after.nodes) {
    if (!seen.has(n.id)) return n.id;
  }
  return null;
}

/**
 * Build the compact `SaveErrorDetail.message` string emitted when
 * `canvasSchema.safeParse` fails. Zod's `ZodError` can contain many
 * issues; we join the messages with `; ` so a toast has enough context
 * without dumping a full JSON dump into the DOM.
 */
function formatZodMessage(issues: readonly { message: string }[]): string {
  if (issues.length === 0) return 'invalid canvas';
  return issues.map((i) => i.message).join('; ');
}

/* -------------------------------------------------------------------------- */
/* Undo / redo history                                                        */
/* -------------------------------------------------------------------------- */

/** Most snapshots kept for undo. */
const HISTORY_LIMIT = 100;

/** Edits with the same key inside this window share one undo step. */
const COALESCE_WINDOW_MS = 1_000;

// Kept outside the store state: nothing renders from it, and the pure
// `Canvas` snapshots are cheap to hold because mutators share structure.
let undoStack: Canvas[] = [];
let redoStack: Canvas[] = [];
let lastCoalesceKey: string | null = null;
let lastCoalesceAt = 0;

function recordHistory(before: Canvas, coalesceKey: string | null): void {
  const at = Date.now();
  const coalesce =
    coalesceKey !== null &&
    coalesceKey === lastCoalesceKey &&
    at - lastCoalesceAt < COALESCE_WINDOW_MS;
  lastCoalesceKey = coalesceKey;
  lastCoalesceAt = at;
  redoStack = [];
  if (coalesce) return;
  undoStack.push(before);
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
}

/** `snapshot` with `current`'s workspace: undo history never moves the workspace. */
function withWorkspaceOf(snapshot: Canvas, current: Canvas): Canvas {
  if (snapshot.workspace === current.workspace) return snapshot;
  const { workspace: _old, ...rest } = snapshot;
  return current.workspace === undefined ? rest : { ...rest, workspace: current.workspace };
}

function clearHistory(): void {
  undoStack = [];
  redoStack = [];
  lastCoalesceKey = null;
}

/** Drop UI state that points at a node the restored canvas no longer has. */
function uiForCanvas(canvas: Canvas, state: CanvasState): Partial<CanvasState> {
  const ids = new Set<UUID>(canvas.nodes.map((n) => n.id));
  const patch: Partial<CanvasState> = {};
  if (state.editor.openNodeId !== null && !ids.has(state.editor.openNodeId)) {
    patch.editor = { openNodeId: null };
  }
  if (state.deletePrompt.nodeId !== null && !ids.has(state.deletePrompt.nodeId)) {
    patch.deletePrompt = { nodeId: null };
  }
  const nodeGone = state.selection.nodeId !== null && !ids.has(state.selection.nodeId);
  const edgeGone =
    state.selection.edgeId !== null && !canvas.edges.some((e) => e.id === state.selection.edgeId);
  if (nodeGone || edgeGone) {
    patch.selection = {
      nodeId: nodeGone ? null : state.selection.nodeId,
      edgeId: edgeGone ? null : state.selection.edgeId,
    };
  }
  return patch;
}

/**
 * Shared write path. Invokes `compute`, checks for a guarded no-op via
 * reference identity, runs `safeParse`, and — on success — hands the
 * validated canvas to `commit`, which returns any coupled UI-state
 * changes.
 *
 * `commit` receives the current UI state along with the parsed canvas so
 * an action can (for example) clear `editor.openNodeId` when the node it
 * points to has just been deleted, without repeating the state snapshot
 * dance in every action body.
 */
function commitCanvasWrite(
  actionName: string,
  compute: (state: CanvasState) => Canvas,
  commit: (parsed: Canvas, state: CanvasState) => Partial<CanvasState>,
  coalesceKey: string | null = null,
): void {
  const state = useCanvasStore.getState();
  const before = state.canvas;
  const after = compute(state);
  // Guarded no-op: the mutator returned the same reference, meaning it
  // rejected the input at its own boundary (unknown id, oversize image,
  // etc.). Nothing to persist and no error to surface.
  if (after === before) return;
  const parsed = canvasSchema.safeParse(after);
  if (!parsed.success) {
    emitSaveError({
      action: actionName,
      message: formatZodMessage(parsed.error.issues),
    });
    return;
  }
  const patch = commit(parsed.data, state);
  // A removed connector cannot stay selected.
  const selection = patch.selection ?? state.selection;
  if (selection.edgeId !== null && !parsed.data.edges.some((e) => e.id === selection.edgeId)) {
    patch.selection = { ...selection, edgeId: null };
  }
  recordHistory(before, coalesceKey);
  useCanvasStore.setState({ canvas: parsed.data, ...patch });
}

/**
 * Clear `editor` / `deletePrompt` / `selection` when they point at a node
 * that has just been removed. Kept as a helper so `deleteNodeOnly` and
 * `deleteSubtree` share the exact same cleanup rules.
 */
function clearUiForRemoved(
  removed: ReadonlySet<UUID>,
  state: CanvasState,
): Partial<CanvasState> {
  const patch: Partial<CanvasState> = {};
  if (state.editor.openNodeId !== null && removed.has(state.editor.openNodeId)) {
    patch.editor = { openNodeId: null };
  }
  if (
    state.deletePrompt.nodeId !== null &&
    removed.has(state.deletePrompt.nodeId)
  ) {
    patch.deletePrompt = { nodeId: null };
  }
  if (state.selection.nodeId !== null && removed.has(state.selection.nodeId)) {
    patch.selection = { nodeId: null, edgeId: state.selection.edgeId };
  }
  return patch;
}

/* -------------------------------------------------------------------------- */
/* canvasActions                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The typed mutation surface for `useCanvasStore`. Components import this
 * object rather than reaching into `useCanvasStore.setState` — the design
 * treats `canvasActions` as the store's public API (design.md §Data Model
 * Layer — Public Surface, Requirement 10.4).
 *
 * Every action is a plain function so callers can pass them as event
 * handlers (`onClick={() => canvasActions.deleteSubtree(id)}`) without
 * binding.
 */
export const canvasActions = {
  /* ---------------------------------------------------------------------- */
  /* Canvas writes                                                          */
  /* ---------------------------------------------------------------------- */

  /**
   * Add a new, unconnected idea at `position` and open its editor (the
   * editor's autoFocus then focuses the title field). Works on any canvas.
   * `type` starts the idea as that type (a topic otherwise).
   */
  addNode(position: Position, type?: NodeType): void {
    commitCanvasWrite(
      'addNode',
      (s) => mutAddNode(s.canvas, { position, ...(type ? { type } : {}) }),
      (parsed, s) => {
        const newId = findNewNodeId(s.canvas, parsed);
        return newId === null ? {} : { editor: { openNodeId: newId, isNew: true } };
      },
    );
  },

  /**
   * Append an idea at `position`, connect `parentId` to it, and open its
   * editor. The connector uses the facing sides unless `sides` says
   * otherwise. Guarded: unknown parent is a no-op inside the mutator.
   */
  addChild(
    parentId: UUID,
    position: Position,
    sides?: { sourceSide?: Side; targetSide?: Side },
  ): void {
    commitCanvasWrite(
      'addChild',
      (s) => mutAddChild(s.canvas, parentId, { position, ...sides }),
      (parsed, s) => {
        const newId = findNewNodeId(s.canvas, parsed);
        return newId === null ? {} : { editor: { openNodeId: newId, isNew: true } };
      },
    );
  },

  /**
   * Add an idea with its content already filled in (for example from text
   * selected in a document), optionally connected from `parentId`. Unlike
   * `addNode` it does not open the editor. Returns the new idea's id, or
   * `null` when nothing was added.
   */
  createIdea(opts: {
    position: Position;
    title: string;
    body?: string;
    type?: NodeType;
    parentId?: UUID | null;
    source?: Source;
  }): UUID | null {
    let created: UUID | null = null;
    commitCanvasWrite(
      'createIdea',
      (s) => {
        const parentKnown = opts.parentId != null && s.canvas.nodes.some((n) => n.id === opts.parentId);
        const added = parentKnown
          ? mutAddChild(s.canvas, opts.parentId as UUID, { position: opts.position })
          : mutAddNode(s.canvas, { position: opts.position });
        const id = findNewNodeId(s.canvas, added);
        if (id === null) return s.canvas;
        created = id;
        return mutUpdateNode(added, id, {
          title: opts.title.slice(0, NODE_TITLE_MAX),
          body: (opts.body ?? '').slice(0, NODE_BODY_MAX),
          type: opts.type ?? 'finding',
          ...(opts.source ? { source: opts.source } : {}),
        });
      },
      () => ({}),
    );
    return useCanvasStore.getState().canvas.nodes.some((n) => n.id === created) ? created : null;
  },

  /**
   * Add several filled-in ideas at once (AI suggestions the person
   * accepted) as one undo step. Each idea hangs from an earlier one in the
   * list (`parentKey`), from an idea already on the canvas (`parentId`), or
   * from nothing. Returns each added idea's id by its key.
   */
  addIdeas(
    items: readonly {
      key: string;
      parentKey?: string | null;
      parentId?: UUID | null;
      position: Position;
      title: string;
      body?: string;
      type?: NodeType;
      /** What the connector from its parent means; a plain link when absent. */
      relation?: RelationId | null;
    }[],
    /** Who the ideas and their connectors come from; the researcher when absent. */
    provenance?: Provenance,
  ): Record<string, UUID> {
    const ids: Record<string, UUID> = {};
    commitCanvasWrite(
      'addIdeas',
      (s) => {
        let next = s.canvas;
        for (const item of items) {
          const parent =
            (item.parentKey != null ? ids[item.parentKey] : undefined) ??
            (item.parentId != null && next.nodes.some((n) => n.id === item.parentId) ? item.parentId : undefined);
          const idea = {
            position: item.position,
            title: item.title.slice(0, NODE_TITLE_MAX),
            body: (item.body ?? '').slice(0, NODE_BODY_MAX),
            type: item.type ?? 'finding',
            ...(provenance ? { provenance } : {}),
            ...(item.relation ? { relationType: item.relation } : {}),
          };
          const added = parent ? mutAddChild(next, parent, idea) : mutAddNode(next, idea);
          const id = findNewNodeId(next, added);
          if (id === null) continue;
          ids[item.key] = id;
          next = added;
        }
        return next;
      },
      () => ({}),
    );
    const present = new Set(useCanvasStore.getState().canvas.nodes.map((n) => n.id));
    return Object.fromEntries(Object.entries(ids).filter(([, id]) => present.has(id)));
  },

  /**
   * Apply several edits at once (new titles or types, new connectors, meanings
   * for plain connectors) as one undo step. A new connector carries the
   * relation it was shown with, or none (`related-to`). A relation is only
   * given to a `related-to` connector between the two ideas. Edits naming
   * ideas that no longer exist are skipped. Returns how many were applied.
   */
  applyEdits(
    edits: {
      readonly updates: ReadonlyArray<{ readonly id: UUID; readonly patch: NodePatch }>;
      readonly connections: ReadonlyArray<{
        readonly source: UUID;
        readonly target: UUID;
        readonly relation?: RelationId | null;
      }>;
      readonly relations?: ReadonlyArray<{ readonly source: UUID; readonly target: UUID; readonly relation: RelationId }>;
    },
    /** Who new connectors come from; the researcher when absent. */
    provenance?: Provenance,
  ): number {
    let applied = 0;
    commitCanvasWrite(
      'applyEdits',
      (s) => {
        let next = s.canvas;
        for (const { id, patch } of edits.updates) {
          const after = mutUpdateNode(next, id, patch);
          if (after !== next) applied += 1;
          next = after;
        }
        for (const { source, target, relation } of edits.connections) {
          const from = next.nodes.find((n) => n.id === source);
          const to = next.nodes.find((n) => n.id === target);
          if (!from || !to) continue;
          // A suggested link gets exactly the meaning it was shown with (principle 0.3), none when it had none.
          const after = mutConnect(
            next,
            { source, target, ...computeFacingSides(from.position, to.position) },
            relation ?? FALLBACK_RELATION,
            provenance,
          );
          if (after !== next) applied += 1;
          next = after;
        }
        for (const { source, target, relation } of edits.relations ?? []) {
          const edge = next.edges.find(
            (e) =>
              e.relationType === FALLBACK_RELATION &&
              ((e.source === source && e.target === target) || (e.source === target && e.target === source)),
          );
          if (!edge) continue;
          const after = mutSetEdgeRelation(next, edge.id, relation);
          if (after !== next) applied += 1;
          next = after;
        }
        return next;
      },
      () => ({}),
    );
    return applied;
  },

  /**
   * Shallow-patch `title` / `body` / `type` on the node identified by
   * `id`. Position, images, and collapse state have dedicated actions.
   */
  updateNode(id: UUID, patch: NodePatch): void {
    commitCanvasWrite(
      'updateNode',
      (s) => mutUpdateNode(s.canvas, id, patch),
      () => ({}),
      `updateNode:${id}`,
    );
  },

  /** Store AI descriptions (caption and visible text) of `id`'s images, as one undo step. */
  describeImages(id: UUID, descriptions: readonly ImageDescriptionPatch[]): void {
    commitCanvasWrite(
      'describeImages',
      (s) => mutDescribeImages(s.canvas, id, descriptions),
      () => ({}),
    );
  },

  /**
   * Commit everything the editor changed on `id` (text, type, fields and images) as
   * one undo step, then close the editor. Nothing is written when the
   * values already match the node.
   */
  saveNodeEdits(id: UUID, edits: NodeEdits): void {
    const node = useCanvasStore.getState().canvas.nodes.find((n) => n.id === id);
    if (node === undefined) return;
    const keep = new Set(edits.images.map((img) => img.id));
    const had = new Set(node.images.map((img) => img.id));
    const removed = node.images.filter((img) => !keep.has(img.id));
    const added = edits.images.filter((img) => !had.has(img.id));
    const sourceChanged = edits.source !== undefined && !sameSource(node.source, edits.source ?? undefined);
    const fieldsChanged =
      edits.fields !== undefined && !sameFields(node.fields, fieldsForType(edits.type, edits.fields));
    const textChanged =
      node.title !== edits.title ||
      node.body !== edits.body ||
      node.type !== edits.type ||
      fieldsChanged ||
      sourceChanged;
    if (textChanged || removed.length > 0 || added.length > 0) {
      commitCanvasWrite(
        'saveNodeEdits',
        (s) => {
          let next = textChanged
            ? mutUpdateNode(s.canvas, id, {
                title: edits.title,
                body: edits.body,
                type: edits.type,
                ...(edits.fields !== undefined ? { fields: edits.fields } : {}),
                ...(sourceChanged ? { source: edits.source ?? null } : {}),
              })
            : s.canvas;
          for (const img of removed) next = mutRemoveImage(next, id, img.id);
          for (const img of added) next = mutAddImage(next, id, img);
          return next;
        },
        () => ({ editor: { openNodeId: null } }),
      );
    }
    useCanvasStore.setState({ editor: { openNodeId: null } });
  },

  /**
   * Cancel on a freshly added idea: take the idea (and its connector) back
   * out as if it had never been added, leaving no undo step behind. Falls
   * back to a plain delete when other edits landed after the add.
   */
  discardNewNode(id: UUID): void {
    const state = useCanvasStore.getState();
    const before = undoStack[undoStack.length - 1];
    const wasLastAdd =
      before !== undefined &&
      !before.nodes.some((n) => n.id === id) &&
      before.nodes.length === state.canvas.nodes.length - 1;
    if (wasLastAdd) {
      undoStack.pop();
      lastCoalesceKey = null;
      useCanvasStore.setState({
        canvas: before,
        ...uiForCanvas(before, state),
        editor: { openNodeId: null },
      });
      return;
    }
    commitCanvasWrite(
      'deleteNodeOnly',
      (s) => mutDeleteNodeOnly(s.canvas, id),
      (_parsed, s) => clearUiForRemoved(new Set<UUID>([id]), s),
    );
    useCanvasStore.setState({ editor: { openNodeId: null } });
  },

  /**
   * Append `image` to the node's image list. The mutator silently
   * rejects data URLs above 2 MB (R4.4); the editor is responsible for
   * surfacing that to the user via its own inline validation before
   * calling this action.
   */
  addImage(id: UUID, image: ImageEntry): void {
    commitCanvasWrite(
      'addImage',
      (s) => mutAddImage(s.canvas, id, image),
      () => ({}),
    );
  },

  /**
   * Remove the image identified by `imageId` from the node identified by
   * `id`. Guarded: unknown ids are no-ops.
   */
  removeImage(id: UUID, imageId: UUID): void {
    commitCanvasWrite(
      'removeImage',
      (s) => mutRemoveImage(s.canvas, id, imageId),
      () => ({}),
    );
  },

  /**
   * Commit `position` for the node identified by `id`. Called on
   * `onNodeDragStop` — interim positions are RF-only (R5.2).
   */
  moveNode(id: UUID, position: Position): void {
    commitCanvasWrite(
      'moveNode',
      (s) => mutMoveNode(s.canvas, id, position),
      () => ({}),
    );
  },

  /**
   * Commit the positions of several nodes as one edit (a multi-card drag).
   */
  moveNodes(positions: ReadonlyMap<UUID, Position>): void {
    commitCanvasWrite(
      'moveNodes',
      (s) => mutMoveNodes(s.canvas, positions),
      () => ({}),
    );
  },

  /**
   * Add a connector between two sides. Rejected silently (no write, no undo
   * step) for self-connections, unknown nodes and exact duplicates. Returns
   * the new connector's id, or `null` when nothing was added.
   */
  connect(ends: ConnectorEnds, relationType?: RelationId): UUID | null {
    let created: UUID | null = null;
    commitCanvasWrite(
      'connect',
      (s) => {
        const after = mutConnect(s.canvas, ends, relationType);
        if (after !== s.canvas && after.edges.length === s.canvas.edges.length + 1) {
          created = after.edges[after.edges.length - 1]?.id ?? null;
        }
        return after;
      },
      () => ({}),
    );
    return created !== null && useCanvasStore.getState().canvas.edges.some((e) => e.id === created)
      ? created
      : null;
  },

  /** Re-attach a connector: move either end to another card or side. */
  updateEdge(edgeId: UUID, ends: ConnectorEnds): void {
    commitCanvasWrite(
      'updateEdge',
      (s) => mutUpdateEdge(s.canvas, edgeId, ends),
      () => ({}),
    );
  },

  /** Unpin both ends of a connector so it follows the facing sides again. */
  autoRouteEdge(edgeId: UUID): void {
    commitCanvasWrite(
      'autoRouteEdge',
      (s) => mutAutoRouteEdge(s.canvas, edgeId),
      () => ({}),
    );
  },

  /** Set what a connector means; one undo step. */
  setEdgeRelation(edgeId: UUID, relationType: RelationId): void {
    commitCanvasWrite(
      'setEdgeRelation',
      (s) => mutSetEdgeRelation(s.canvas, edgeId, relationType),
      () => ({}),
    );
  },

  /** Set or clear a connector's Passage_Anchor; one undo step (Requirements 10.11, 10.12). */
  setEdgeAnchor(edgeId: UUID, anchor: PassageAnchor | null): void {
    commitCanvasWrite(
      'setEdgeAnchor',
      (s) => mutSetEdgeAnchor(s.canvas, edgeId, anchor),
      () => ({}),
    );
  },

  /** Remove one connector; both cards stay. */
  removeEdge(edgeId: UUID): void {
    commitCanvasWrite(
      'removeEdge',
      (s) => mutRemoveEdge(s.canvas, edgeId),
      () => ({}),
    );
  },

  /**
   * Toggle the `collapsed` flag on the node identified by `id`.
   */
  setCollapsed(id: UUID, collapsed: boolean): void {
    commitCanvasWrite(
      'setCollapsed',
      (s) => mutSetCollapsed(s.canvas, id, collapsed),
      () => ({}),
    );
  },

  /**
   * Show one direct child of `parentId` (and its connector) without its
   * siblings. Revealing the last hidden child leaves the parent expanded.
   */
  revealChild(parentId: UUID, childId: UUID): void {
    commitCanvasWrite(
      'revealChild',
      (s) => mutRevealChild(s.canvas, parentId, childId),
      () => ({}),
    );
  },

  /** Hide one direct child of `parentId` again; hiding the last one collapses the parent. */
  hideChild(parentId: UUID, childId: UUID): void {
    commitCanvasWrite(
      'hideChild',
      (s) => mutHideChild(s.canvas, parentId, childId),
      () => ({}),
    );
  },

  /**
   * Collapse several ideas in one undo step; `'all'` collapses every idea
   * that has something below it.
   */
  collapseNodes(ids: readonly UUID[] | 'all'): void {
    commitCanvasWrite(
      'collapseNodes',
      (s) => mutCollapseMany(s.canvas, ids === 'all' ? s.canvas.nodes.map((n) => n.id) : ids),
      () => ({}),
    );
  },

  /**
   * Expand several ideas and everything below them in one undo step;
   * `'all'` expands the whole canvas.
   */
  expandNodes(ids: readonly UUID[] | 'all'): void {
    commitCanvasWrite(
      'expandNodes',
      (s) => mutExpandMany(s.canvas, ids === 'all' ? s.canvas.nodes.map((n) => n.id) : ids),
      () => ({}),
    );
  },

  /**
   * Reveal the whole branch under `id`: clears `collapsed` on the node and
   * on every descendant (`setCollapsed` only reveals one level).
   */
  expandSubtree(id: UUID): void {
    commitCanvasWrite(
      'expandSubtree',
      (s) => mutExpandSubtree(s.canvas, id),
      () => ({}),
    );
  },

  /** Rename the canvas (project). Validated and timestamped like any edit. */
  setTitle(title: string): void {
    commitCanvasWrite(
      'setTitle',
      (s) => mutSetCanvasTitle(s.canvas, title),
      () => ({}),
      'setTitle',
    );
  },

  /**
   * Replace the canvas with a derived one (auto layout, loading an example).
   * The result goes through the same schema check as every other write and
   * is a single undo step.
   */
  applyCanvas(next: Canvas): void {
    commitCanvasWrite(
      'applyCanvas',
      () => next,
      (parsed, s) => uiForCanvas(parsed, s),
    );
  },

  /**
   * Record workspace state (the intake answer, the stage in focus). Saved
   * with the canvas but kept out of undo history: undo and redo never move
   * the workspace, they carry the current one into the canvas they restore.
   */
  setWorkspace(patch: { readonly [K in keyof Workspace]?: Workspace[K] | undefined }): void {
    const state = useCanvasStore.getState();
    const next = mutSetWorkspace(state.canvas, patch);
    if (next === state.canvas) return;
    const parsed = canvasSchema.safeParse(next);
    if (!parsed.success) {
      emitSaveError({ action: 'setWorkspace', message: formatZodMessage(parsed.error.issues) });
      return;
    }
    useCanvasStore.setState({ canvas: parsed.data });
  },

  /**
   * Swap in a canvas that was loaded from the server (project open/switch).
   * Resets selection, open dialogs and undo history: they belong to the
   * previous project.
   */
  loadCanvas(canvas: Canvas): void {
    clearHistory();
    useCanvasStore.setState({
      canvas,
      selection: { nodeId: null, edgeId: null },
      editor: { openNodeId: null },
      deletePrompt: { nodeId: null },
    });
  },

  /** Step back to the canvas before the last edit. */
  undo(): void {
    const previous = undoStack.pop();
    if (previous === undefined) return;
    const state = useCanvasStore.getState();
    redoStack.push(state.canvas);
    lastCoalesceKey = null;
    const restored = withWorkspaceOf(previous, state.canvas);
    useCanvasStore.setState({ canvas: restored, ...uiForCanvas(restored, state) });
  },

  /** Re-apply an edit that was undone. */
  redo(): void {
    const next = redoStack.pop();
    if (next === undefined) return;
    const state = useCanvasStore.getState();
    undoStack.push(state.canvas);
    lastCoalesceKey = null;
    const restored = withWorkspaceOf(next, state.canvas);
    useCanvasStore.setState({ canvas: restored, ...uiForCanvas(restored, state) });
  },

  /**
   * Remove the node identified by `id` and its connectors; the ideas it
   * was connected to stay. Any open editor or delete prompt on the removed
   * node is closed as part of the same commit so the UI never points at a
   * phantom id.
   */
  deleteNodeOnly(id: UUID): void {
    commitCanvasWrite(
      'deleteNodeOnly',
      (s) => mutDeleteNodeOnly(s.canvas, id),
      (_parsed, s) => clearUiForRemoved(new Set<UUID>([id]), s),
    );
  },

  /**
   * Remove the node identified by `id` together with every idea that hangs
   * only from it. Any UI state pointing at *any* removed node —
   * editor, delete prompt, or selection — is cleared in the same commit.
   */
  deleteSubtree(id: UUID): void {
    // Compute the doomed set from the *pre*-mutation canvas so we
    // catch UI state that pointed at descendants, not just the target.
    // `commitCanvasWrite` runs `compute` before `commit`, so a fresh
    // read of the state inside `commit` still sees the pre-mutation
    // canvas via the `state` argument.
    commitCanvasWrite(
      'deleteSubtree',
      (s) => mutDeleteSubtree(s.canvas, id),
      (_parsed, s) => clearUiForRemoved(subtreeIds(s.canvas, id), s),
    );
  },

  /* ---------------------------------------------------------------------- */
  /* Evidence Library placement (Requirements 9.11, 13.1–13.5, 13.9–13.13) */
  /* ---------------------------------------------------------------------- */

  /**
   * Place a `Library_Entry` onto the canvas as a single `Source_Card` with
   * `researcher` Provenance, `fields.libraryEntryId`, and `source` built from
   * `citationFromMetadata(entry.metadata)`.
   *
   * - If a `Source_Card` for `entry.id` already exists on the canvas, selects
   *   it without mutating the canvas or recording an undo step (Req 13.2).
   * - If `opts.inclusionStatus` is provided and not `'accepted'`, refuses
   *   without mutating the canvas or recording an undo step (Req 13.10).
   * - Records the placement as one undo step and never mutates `Library_Store`
   *   records (Req 13.9).
   */
  placeSourceEntry(entry: PlaceableLibraryEntry, opts?: PlaceSourceEntryOptions): PlacementOutcome {
    const state = useCanvasStore.getState();
    const result = mutPlaceSourceEntry(state.canvas, entry, opts);
    if (!result.ok) {
      return {
        ok: false,
        reason: result.reason,
        message: result.message,
        ...(result.unacceptedItems ? { unacceptedItems: result.unacceptedItems } : {}),
      };
    }
    if (!result.created) {
      useCanvasStore.setState({ selection: { nodeId: result.nodeId, edgeId: null } });
      return {
        ok: true,
        nodeId: result.nodeId,
        created: false,
        addedNodeIds: [],
        addedEdgeIds: [],
      };
    }
    let committed = false;
    commitCanvasWrite(
      'placeSourceEntry',
      () => result.canvas,
      () => {
        committed = true;
        return { selection: { nodeId: result.nodeId, edgeId: null } };
      },
    );
    if (!committed) {
      return { ok: false, reason: 'schema-invalid', message: 'Could not place source on canvas.' };
    }
    return {
      ok: true,
      nodeId: result.nodeId,
      created: true,
      addedNodeIds: result.addedNodeIds,
      addedEdgeIds: result.addedEdgeIds,
    };
  },

  /**
   * Place an `accepted` or `verified` `Evidence_Item` onto the canvas as one
   * atomic undo step (Requirements 13.3–13.5, 13.9, 13.10, 13.12, 13.13):
   *
   * - `finding` / `variable` items: adds the `Evidence_Card` with copied
   *   `Extracted_Provenance` and an `extracted-from` connector (`researcher`
   *   Provenance) to the entry's `Source_Card` (adding the `Source_Card` if
   *   missing).
   * - `interpretation` items: verifies every named `derivesFrom` item is
   *   `accepted` or `verified` (refusing cleanly otherwise), ensures each
   *   named `stated` card exists (and its `Source_Card` / `extracted-from`
   *   connector if missing), adds the `Interpretation_Card`, and connects it
   *   with `derived-from` connectors (`researcher` Provenance).
   * - If the item is already represented on the canvas, selects the existing
   *   card with no mutation and no undo step.
   */
  placeEvidenceItem(
    item: EvidenceItem,
    entry: PlaceableLibraryEntry,
    opts?: PlaceEvidenceItemOptions,
  ): PlacementOutcome {
    const state = useCanvasStore.getState();
    const result = mutPlaceEvidenceItem(state.canvas, item, entry, opts);
    if (!result.ok) {
      return {
        ok: false,
        reason: result.reason,
        message: result.message,
        ...(result.unacceptedItems ? { unacceptedItems: result.unacceptedItems } : {}),
      };
    }
    if (!result.created) {
      useCanvasStore.setState({ selection: { nodeId: result.nodeId, edgeId: null } });
      return {
        ok: true,
        nodeId: result.nodeId,
        created: false,
        addedNodeIds: [],
        addedEdgeIds: [],
      };
    }
    let committed = false;
    commitCanvasWrite(
      'placeEvidenceItem',
      () => result.canvas,
      () => {
        committed = true;
        return { selection: { nodeId: result.nodeId, edgeId: null } };
      },
    );
    if (!committed) {
      return { ok: false, reason: 'schema-invalid', message: 'Could not place evidence item on canvas.' };
    }
    return {
      ok: true,
      nodeId: result.nodeId,
      created: true,
      addedNodeIds: result.addedNodeIds,
      addedEdgeIds: result.addedEdgeIds,
    };
  },

  /**
   * Accept a single candidate node from an `ai.methodology` proposal onto the
   * canvas (plus any proposed edges whose other endpoint is already placed) as
   * one atomic undo step (§7b).
   */
  acceptMethodologyNode(opts: PlaceMethodologyCandidateOptions): PlaceMethodologyCandidateResult | null {
    const state = useCanvasStore.getState();
    const result = mutPlaceMethodologyCandidate(state.canvas, opts);
    let committed = false;
    commitCanvasWrite(
      'acceptMethodologyNode',
      () => result.canvas,
      () => {
        committed = true;
        return { selection: { nodeId: result.nodeId, edgeId: null } };
      },
    );
    return committed ? result : null;
  },

  /* ---------------------------------------------------------------------- */
  /* UI-state actions                                                       */
  /* ---------------------------------------------------------------------- */

  /**
   * Set the currently selected node, or clear the selection with `null`.
   * Selecting a node deselects any connector. Pure UI-state; does not touch
   * `canvas`.
   */
  select(nodeId: UUID | null): void {
    useCanvasStore.setState({ selection: { nodeId, edgeId: null } });
  },

  /** Mirror the canvas's multi-selection (UI state only; never touches `canvas`). */
  setMultiSelection(ids: readonly UUID[]): void {
    const current = useCanvasStore.getState().multiSelectedIds;
    if (current.length === ids.length && current.every((id, i) => id === ids[i])) return;
    useCanvasStore.setState({ multiSelectedIds: [...ids] });
  },

  /**
   * Select a connector (deselecting any node), or clear the selection with
   * `null`.
   */
  selectEdge(edgeId: UUID | null): void {
    useCanvasStore.setState({ selection: { nodeId: null, edgeId } });
  },

  /**
   * Open the `NodeEditor` on `nodeId`. Multiple editors are never open
   * at once — this simply overwrites the previous target.
   */
  openEditor(nodeId: UUID): void {
    useCanvasStore.setState({ editor: { openNodeId: nodeId } });
  },

  /**
   * Close the `NodeEditor`. Idempotent when nothing is open.
   */
  closeEditor(): void {
    useCanvasStore.setState({ editor: { openNodeId: null } });
  },

  /**
   * Open the delete confirmation modal for `nodeId`. The modal itself
   * decides whether both delete modes are offered (design.md §Delete
   * Prompt).
   */
  openDeletePrompt(nodeId: UUID): void {
    useCanvasStore.setState({ deletePrompt: { nodeId } });
  },

  /**
   * Close the delete confirmation modal. Idempotent.
   */
  closeDeletePrompt(): void {
    useCanvasStore.setState({ deletePrompt: { nodeId: null } });
  },

  /**
   * Mirror React Flow's viewport into the store so non-React consumers
   * (e.g. `computeChildPosition` in task 9.2) can read it without
   * touching the RF instance. `zoom` is expected to sit within
   * `[minZoom, maxZoom]` — the store does not clamp.
   */
  setViewport(viewport: { x: number; y: number; zoom: number }): void {
    useCanvasStore.setState({ viewport });
  },
} as const;
