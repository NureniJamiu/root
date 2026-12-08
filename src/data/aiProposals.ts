/**
 * AI suggestions waiting for the person's say-so.
 *
 * Suggested ideas are never written to the canvas directly: they sit here,
 * render as dashed "ghost" cards, and only become real ideas when the person
 * presses Add (one undo step through `canvasActions.addIdeas`). Discard
 * leaves the canvas untouched.
 *
 * Also handles `ai.observe` ghost proposals: Theme_Cards and connectors
 * carrying Passage_Anchors (Requirements 17.7, 17.13, 18.7), applied in one
 * undo step via `canvasActions.applyCanvas`.
 *
 * Pure state: the requests that fill it live in `src/ai`.
 */

import { create } from 'zustand';

import type { ObserveItem } from '../lib/ai/contracts';
import { anchorKey } from '../lib/ai/observe-validate';
import type { AiFeature } from '../lib/ai/plans';
import { keptRelation } from '../lib/ai/vocabulary';
import type { PassageAnchor } from './anchor';
import { computeFacingSides, isDuplicateEdge } from './graph';
import { newId } from './ids';
import { NODE_BODY_MAX, NODE_TITLE_MAX, PROVENANCE_MODEL_MAX } from './limits';
import { FALLBACK_RELATION, aiProvenance } from './model';
import type { RelationId } from './model';
import { canvasActions, useCanvasStore } from './store';
import { now } from './time';
import type { Canvas, Edge, Node, NodeType, Position, UUID } from './types';

export interface GhostIdea {
  /** Local name, unique within the proposal. */
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly type: NodeType;
  /** Another suggestion this one hangs from, or null to hang from the anchor. */
  readonly parentKey: string | null;
  /**
   * What the connector from its parent (or the anchor) means, shown on the
   * ghost connector; null for a plain link.
   */
  readonly relation: RelationId | null;
  readonly position: Position;
}

export type AiProposalKind = 'map' | 'expand' | 'capture' | 'research';

/** The AI feature each kind of proposal comes from, recorded on accepted ideas. */
const FEATURE_BY_KIND = {
  map: 'ai.map',
  expand: 'ai.expand',
  capture: 'ai.capture',
  research: 'ai.research',
} as const satisfies Record<AiProposalKind, AiFeature>;

/** Recorded when a proposal carries no model label, which the provenance shape requires. */
const UNKNOWN_MODEL = 'Unknown model';

/** Message surfaced to the Observations panel when a proposal names missing cards or items (Req 17.13). */
export const STALE_OBSERVE_NOTICE =
  'This proposal refers to cards or evidence items that no longer exist in the project.';

export interface AiProposal {
  readonly kind: AiProposalKind;
  /** The idea an expansion grows from; null for a topic map. */
  readonly anchorId: UUID | null;
  readonly ideas: readonly GhostIdea[];
  /** Keys the person switched off. */
  readonly excluded: readonly string[];
  /** Which model wrote it, shown in the review bar. */
  readonly modelLabel: string;
  /** More about where it came from, such as the sources a research run read. */
  readonly detail?: string;
}

export interface AiPending {
  readonly kind: AiProposalKind;
  readonly anchorId: UUID | null;
}

/* -------------------------------------------------------------------------- */
/* `ai.observe` ghost proposals (Requirements 17.7, 17.13, 18.7)              */
/* -------------------------------------------------------------------------- */

/** One proposed Theme_Card staged as a ghost card from an AI Observation. */
export interface GhostTheme {
  /** Local key, unique within the observation proposal (e.g. "t1"). */
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly type: 'theme';
  readonly position: Position;
}

/**
 * One proposed connector staged as a ghost connector from an AI Observation.
 * Endpoints may name an existing canvas node UUID or a proposed theme's `key`.
 */
export interface GhostConnector {
  /** Local key, unique within the observation proposal (e.g. "c0"). */
  readonly key: string;
  /** Existing canvas node UUID or a proposed theme's `key`. */
  readonly source: string;
  /** Existing canvas node UUID or a proposed theme's `key`. */
  readonly target: string;
  /** Validated relation for the endpoint types (`related-to` when disallowed or absent, Req 18.7). */
  readonly relation: RelationId;
  /** Passage_Anchor backing the connector, when provided. */
  readonly anchor?: PassageAnchor;
}

/** Why a proposed `ai.observe` connector was skipped rather than staged or added. */
export type ObserveSkipReason =
  | 'missing-source'
  | 'missing-target'
  | 'missing-endpoints'
  | 'excluded-endpoint'
  | 'missing-evidence-item'
  | 'self-loop'
  | 'duplicate-edge';

/** Record of one connector that could not be staged or added to the canvas. */
export interface SkippedObserveConnector {
  readonly key: string;
  readonly source: string;
  readonly target: string;
  readonly relation: RelationId;
  readonly reason: ObserveSkipReason;
  readonly missingEndpoints?: readonly string[];
}

/**
 * Optional project evidence / library context used to verify that cited
 * Evidence_Items, Passage_Anchors and Library_Entries still exist when
 * staging or accepting an `ai.observe` proposal (Requirement 17.13).
 */
export interface ObserveValidationContext {
  /** Currently valid Passage_Anchors (e.g. from accepted/verified Evidence_Items of accepted inclusions). */
  readonly validAnchors?: readonly PassageAnchor[];
  /** Precomputed canonical anchor keys (from `anchorKey`), when already available. */
  readonly validAnchorKeys?: ReadonlySet<string>;
  /** Existing Library_Entry ids (or Evidence_Item ids) still present in the project. */
  readonly validItemIds?: ReadonlySet<string>;
  /** Library snapshot matching `GraphView['library']`: inclusion statuses and entry versions. */
  readonly library?: {
    readonly inclusions: ReadonlyMap<string, string>;
    readonly entries: ReadonlyMap<string, ReadonlySet<number>>;
  };
}

/** Staged `ai.observe` ghost proposal waiting for the researcher's say-so (Req 17.7). */
export interface ObserveGhostProposal {
  readonly kind: 'observe';
  /** Title of the AI Observation this ghost proposal came from. */
  readonly observationTitle: string;
  /** Model label shown to the researcher and stamped in `ai` provenance on accept. */
  readonly modelLabel: string;
  /** Proposed Theme_Cards (each of type `'theme'`). */
  readonly themes: readonly GhostTheme[];
  /** Proposed connectors (each validated against current endpoints and the relation map). */
  readonly connectors: readonly GhostConnector[];
  /** Keys of proposed Theme_Cards the researcher switched off. */
  readonly excludedThemes: readonly string[];
  /** Keys of proposed connectors the researcher switched off. */
  readonly excludedConnectors: readonly string[];
  /** Connectors skipped during staging because an endpoint card or item no longer existed. */
  readonly skipped: readonly SkippedObserveConnector[];
  /** Distinct missing endpoint ids or entry ids encountered during staging. */
  readonly staleEndpoints: readonly string[];
  /** Human-readable notice for the Observations panel when anything was stale; null otherwise. */
  readonly notice: string | null;
}

export interface BuildObserveProposalOptions {
  /** Model label shown to the researcher and stamped in `ai` provenance on accept. */
  readonly modelLabel: string;
  /** Optional precomputed positions keyed by proposed theme `key`. */
  readonly positions?: ReadonlyMap<string, Position>;
  /** Optional project evidence/library context to validate anchors and items. */
  readonly context?: ObserveValidationContext;
}

export interface ApplyObserveProposalOptions {
  /** Override acceptance timestamp for deterministic tests; defaults to `now()`. */
  readonly acceptedAt?: string;
  /** Optional project evidence/library context to re-validate anchors and items at accept time. */
  readonly context?: ObserveValidationContext;
}

export interface AcceptObserveResult {
  /** Resulting canvas (same reference as input when nothing was added). */
  readonly canvas: Canvas;
  /** Map from proposed theme `key` to the newly added canvas node UUID. */
  readonly themeIds: Record<string, UUID>;
  /** Map from proposed connector `key` to the newly added canvas edge UUID. */
  readonly connectorIds: Record<string, UUID>;
  /** Connectors skipped during staging or accept. */
  readonly skipped: readonly SkippedObserveConnector[];
  /** Distinct missing endpoint ids or entry ids that caused items to be skipped. */
  readonly staleEndpoints: readonly string[];
  /** Notice for the Observations panel when stale items were skipped; null otherwise. */
  readonly notice: string | null;
  /** True when the Observations panel should keep the AI Observation listed (Req 17.13). */
  readonly keepObservation: boolean;
}

export interface AiProposalState {
  proposal: AiProposal | null;
  pending: AiPending | null;
  error: string | null;
  observeProposal: ObserveGhostProposal | null;
  observeNotice: string | null;
}

export const useAiProposalStore = create<AiProposalState>(() => ({
  proposal: null,
  pending: null,
  error: null,
  observeProposal: null,
  observeNotice: null,
}));

/** Prefix of ghost card ids on the canvas, so they are never mistaken for ideas. */
export const GHOST_ID_PREFIX = 'ai-ghost:';

export function ghostId(key: string): string {
  return `${GHOST_ID_PREFIX}${key}`;
}

export function isGhostId(id: string): boolean {
  return id.startsWith(GHOST_ID_PREFIX);
}

function normalizeModelLabel(label: string): string {
  return label.trim().slice(0, PROVENANCE_MODEL_MAX) || UNKNOWN_MODEL;
}

function buildValidAnchorKeySet(context?: ObserveValidationContext): ReadonlySet<string> | null {
  if (!context) return null;
  if (context.validAnchors === undefined && context.validAnchorKeys === undefined) return null;
  const set = new Set<string>(context.validAnchorKeys ?? []);
  if (context.validAnchors) {
    for (const anchor of context.validAnchors) {
      set.add(anchorKey(anchor));
    }
  }
  return set;
}

function isAnchorValidInContext(
  anchor: PassageAnchor,
  context: ObserveValidationContext | undefined,
  validAnchorKeys: ReadonlySet<string> | null,
): boolean {
  if (!context) return true;
  if (validAnchorKeys !== null && !validAnchorKeys.has(anchorKey(anchor))) return false;
  if (context.validItemIds !== undefined && !context.validItemIds.has(anchor.libraryEntryId)) return false;
  if (context.library !== undefined) {
    if (context.library.inclusions.get(anchor.libraryEntryId) !== 'accepted') return false;
    const versions = context.library.entries.get(anchor.libraryEntryId);
    if (!versions || !versions.has(anchor.version)) return false;
  }
  return true;
}

function fallbackThemePosition(canvas: Canvas, index: number): Position {
  if (canvas.nodes.length === 0) {
    return { x: index * 300, y: 0 };
  }
  let maxX = -Infinity;
  let minY = Infinity;
  for (const node of canvas.nodes) {
    if (node.position.x > maxX) maxX = node.position.x;
    if (node.position.y < minY) minY = node.position.y;
  }
  return { x: maxX + 320, y: minY + index * 200 };
}

function isStaleSkipReason(reason: ObserveSkipReason): boolean {
  return (
    reason === 'missing-source' ||
    reason === 'missing-target' ||
    reason === 'missing-endpoints' ||
    reason === 'missing-evidence-item'
  );
}

/**
 * Convert an `ObserveItem` (with optional Theme_Cards and connectors carrying
 * `PassageAnchor`s) into a validated `ObserveGhostProposal` without touching
 * the canvas (Requirements 17.7, 17.13, 18.7).
 *
 * - Every proposed Theme_Card becomes a `GhostTheme` of type `'theme'`.
 * - Every proposed connector has its endpoints checked against `canvas.nodes`
 *   and the proposal's own theme keys, and its `anchor` checked against
 *   `options.context` when provided.
 * - Connectors whose endpoint card or referenced Evidence_Item no longer exists
 *   are skipped (never staged as ghosts) and recorded in `skipped` and
 *   `staleEndpoints` with `notice` set to `STALE_OBSERVE_NOTICE`.
 * - Surviving connectors have their relation checked via `keptRelation` and
 *   downgraded to `related-to` when disallowed for the endpoint types (Req 18.7).
 */
export function buildObserveProposal(
  observation: ObserveItem,
  canvas: Canvas,
  options: BuildObserveProposalOptions,
): ObserveGhostProposal {
  const validAnchorKeys = buildValidAnchorKeySet(options.context);
  const staleSet = new Set<string>();

  // If context is provided, check whether the observation's own cited anchors still exist.
  let citedAllStale = false;
  if (options.context && observation.citedAnchors.length > 0) {
    let validCitedCount = 0;
    for (const anchor of observation.citedAnchors) {
      if (isAnchorValidInContext(anchor, options.context, validAnchorKeys)) {
        validCitedCount += 1;
      } else {
        staleSet.add(anchor.libraryEntryId);
      }
    }
    citedAllStale = validCitedCount === 0;
  }

  // If every cited anchor of the observation is gone, stage nothing and report stale.
  if (citedAllStale) {
    const skipped: SkippedObserveConnector[] = (observation.connectors ?? []).map((conn, i) => ({
      key: `c${i}`,
      source: conn.source,
      target: conn.target,
      relation: conn.relation ?? FALLBACK_RELATION,
      reason: 'missing-evidence-item',
      ...(conn.anchor ? { missingEndpoints: [conn.anchor.libraryEntryId] } : {}),
    }));
    return {
      kind: 'observe',
      observationTitle: observation.title,
      modelLabel: options.modelLabel,
      themes: [],
      connectors: [],
      excludedThemes: [],
      excludedConnectors: [],
      skipped,
      staleEndpoints: [...staleSet],
      notice: STALE_OBSERVE_NOTICE,
    };
  }

  const seenThemeKeys = new Set<string>();
  const themes: GhostTheme[] = [];
  for (const raw of observation.themes ?? []) {
    const key = raw.key.trim();
    if (!key || seenThemeKeys.has(key)) continue;
    seenThemeKeys.add(key);
    const position = options.positions?.get(key) ?? fallbackThemePosition(canvas, themes.length);
    themes.push({
      key,
      title: raw.title.trim().slice(0, NODE_TITLE_MAX),
      body: (raw.body ?? '').slice(0, NODE_BODY_MAX),
      type: 'theme',
      position,
    });
  }

  const nodeById = new Map<UUID, Node>(canvas.nodes.map((n) => [n.id, n]));
  const themeByKey = new Map<string, GhostTheme>(themes.map((t) => [t.key, t]));

  const connectors: GhostConnector[] = [];
  const skipped: SkippedObserveConnector[] = [];

  for (let i = 0; i < (observation.connectors ?? []).length; i += 1) {
    const conn = observation.connectors![i]!;
    const key = `c${i}`;

    if (conn.source === conn.target) {
      skipped.push({
        key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation ?? FALLBACK_RELATION,
        reason: 'self-loop',
      });
      continue;
    }

    const sourceType: NodeType | undefined = themeByKey.has(conn.source)
      ? 'theme'
      : nodeById.get(conn.source)?.type;
    const targetType: NodeType | undefined = themeByKey.has(conn.target)
      ? 'theme'
      : nodeById.get(conn.target)?.type;

    if (sourceType === undefined || targetType === undefined) {
      const missing: string[] = [];
      if (sourceType === undefined) {
        missing.push(conn.source);
        staleSet.add(conn.source);
      }
      if (targetType === undefined) {
        missing.push(conn.target);
        staleSet.add(conn.target);
      }
      const reason: ObserveSkipReason =
        sourceType === undefined && targetType === undefined
          ? 'missing-endpoints'
          : sourceType === undefined
            ? 'missing-source'
            : 'missing-target';
      skipped.push({
        key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation ?? FALLBACK_RELATION,
        reason,
        missingEndpoints: missing,
      });
      continue;
    }

    if (conn.anchor !== undefined && !isAnchorValidInContext(conn.anchor, options.context, validAnchorKeys)) {
      staleSet.add(conn.anchor.libraryEntryId);
      skipped.push({
        key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation ?? FALLBACK_RELATION,
        reason: 'missing-evidence-item',
        missingEndpoints: [conn.anchor.libraryEntryId],
      });
      continue;
    }

    const relation = keptRelation(conn.relation, sourceType, targetType) ?? FALLBACK_RELATION;
    connectors.push({
      key,
      source: conn.source,
      target: conn.target,
      relation,
      ...(conn.anchor ? { anchor: { ...conn.anchor } } : {}),
    });
  }

  const staleEndpoints = [...staleSet];
  const hasStale = staleEndpoints.length > 0 || skipped.some((s) => isStaleSkipReason(s.reason));

  return {
    kind: 'observe',
    observationTitle: observation.title,
    modelLabel: options.modelLabel,
    themes,
    connectors,
    excludedThemes: [],
    excludedConnectors: [],
    skipped,
    staleEndpoints,
    notice: hasStale ? STALE_OBSERVE_NOTICE : null,
  };
}

/**
 * The Theme_Cards and connectors of an `ObserveGhostProposal` that will be
 * added on accept. Excluding a Theme_Card also drops any connector attached
 * to that Theme_Card.
 */
export function includedObserveItems(proposal: ObserveGhostProposal): {
  readonly themes: readonly GhostTheme[];
  readonly connectors: readonly GhostConnector[];
} {
  const excludedThemes = new Set(proposal.excludedThemes);
  const excludedConnectors = new Set(proposal.excludedConnectors);
  const themes = proposal.themes.filter((t) => !excludedThemes.has(t.key));
  const connectors = proposal.connectors.filter(
    (c) => !excludedConnectors.has(c.key) && !excludedThemes.has(c.source) && !excludedThemes.has(c.target),
  );
  return { themes, connectors };
}

/**
 * Purely apply an `ObserveGhostProposal` onto `canvas` in a single atomic
 * transition (Requirements 17.7, 17.13, 18.7):
 *
 * - Adds every included `GhostTheme` as a `'theme'` node with `ai` provenance
 *   (`feature: 'ai.observe'`, normalized model label, `acceptedAt`).
 * - Re-validates every included `GhostConnector`'s endpoints against the
 *   current `canvas.nodes` + newly added themes, and its `anchor` against
 *   `options.context` when provided. Stale connectors are skipped and reported.
 * - Adds every valid connector with its validated relation (downgraded to
 *   `related-to` if disallowed), its `PassageAnchor` (when present), and
 *   `ai.observe` provenance.
 * - Returns `canvas` unchanged (same reference) when nothing valid was added.
 */
export function applyObserveProposal(
  canvas: Canvas,
  proposal: ObserveGhostProposal,
  options?: ApplyObserveProposalOptions,
): AcceptObserveResult {
  const { themes, connectors } = includedObserveItems(proposal);
  const ts = options?.acceptedAt ?? now();
  const provenance = aiProvenance({
    feature: 'ai.observe',
    model: normalizeModelLabel(proposal.modelLabel),
    acceptedAt: ts,
  });

  const themeIds: Record<string, UUID> = {};
  const addedNodes: Node[] = [];

  for (const theme of themes) {
    const id = newId();
    themeIds[theme.key] = id;
    addedNodes.push({
      id,
      title: theme.title.slice(0, NODE_TITLE_MAX),
      body: theme.body.slice(0, NODE_BODY_MAX),
      images: [],
      type: 'theme',
      fields: {},
      provenance,
      position: { x: theme.position.x, y: theme.position.y },
      collapsed: false,
      createdAt: ts,
      updatedAt: ts,
    });
  }

  const nextNodes: Node[] = addedNodes.length > 0 ? [...canvas.nodes, ...addedNodes] : [...canvas.nodes];
  const nodeById = new Map<UUID, Node>(nextNodes.map((n) => [n.id, n]));
  const validAnchorKeys = buildValidAnchorKeySet(options?.context);

  const skipped: SkippedObserveConnector[] = [...proposal.skipped];
  const staleSet = new Set<string>(proposal.staleEndpoints);
  const connectorIds: Record<string, UUID> = {};
  const nextEdges: Edge[] = [...canvas.edges];
  const addedEdges: Edge[] = [];

  for (const conn of connectors) {
    const sourceId = themeIds[conn.source] ?? conn.source;
    const targetId = themeIds[conn.target] ?? conn.target;

    if (sourceId === targetId) {
      skipped.push({
        key: conn.key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation,
        reason: 'self-loop',
      });
      continue;
    }

    const sourceNode = nodeById.get(sourceId);
    const targetNode = nodeById.get(targetId);

    if (!sourceNode || !targetNode) {
      const missing: string[] = [];
      if (!sourceNode) {
        missing.push(conn.source);
        staleSet.add(conn.source);
      }
      if (!targetNode) {
        missing.push(conn.target);
        staleSet.add(conn.target);
      }
      const reason: ObserveSkipReason =
        !sourceNode && !targetNode
          ? 'missing-endpoints'
          : !sourceNode
            ? 'missing-source'
            : 'missing-target';
      skipped.push({
        key: conn.key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation,
        reason,
        missingEndpoints: missing,
      });
      continue;
    }

    if (conn.anchor !== undefined && !isAnchorValidInContext(conn.anchor, options?.context, validAnchorKeys)) {
      staleSet.add(conn.anchor.libraryEntryId);
      skipped.push({
        key: conn.key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation,
        reason: 'missing-evidence-item',
        missingEndpoints: [conn.anchor.libraryEntryId],
      });
      continue;
    }

    const sides = computeFacingSides(sourceNode.position, targetNode.position);
    const candidateEnds = {
      source: sourceId,
      target: targetId,
      sourceSide: sides.sourceSide,
      targetSide: sides.targetSide,
    };
    if (isDuplicateEdge({ ...canvas, nodes: nextNodes, edges: nextEdges }, candidateEnds)) {
      skipped.push({
        key: conn.key,
        source: conn.source,
        target: conn.target,
        relation: conn.relation,
        reason: 'duplicate-edge',
      });
      continue;
    }

    const relation = keptRelation(conn.relation, sourceNode.type, targetNode.type) ?? FALLBACK_RELATION;
    const edge: Edge = {
      id: newId(),
      source: sourceId,
      target: targetId,
      sourceSide: sides.sourceSide,
      targetSide: sides.targetSide,
      sourcePinned: false,
      targetPinned: false,
      relationType: relation,
      provenance,
      ...(conn.anchor ? { anchor: { ...conn.anchor } } : {}),
    };
    connectorIds[conn.key] = edge.id;
    addedEdges.push(edge);
    nextEdges.push(edge);
  }

  const nextCanvas: Canvas =
    addedNodes.length === 0 && addedEdges.length === 0
      ? canvas
      : { ...canvas, nodes: nextNodes, edges: nextEdges, updatedAt: ts };

  const staleEndpoints = [...staleSet];
  const hasStale = staleEndpoints.length > 0 || skipped.some((s) => isStaleSkipReason(s.reason));
  const notice = hasStale ? STALE_OBSERVE_NOTICE : proposal.notice;

  return {
    canvas: nextCanvas,
    themeIds,
    connectorIds,
    skipped,
    staleEndpoints,
    notice,
    keepObservation: hasStale || notice !== null,
  };
}

/**
 * The ideas that will be added, each re-hung from its nearest included
 * ancestor when the suggestion it hung from was switched off. A re-hung idea
 * loses its relation: it was proposed for the parent that was switched off,
 * and the preview shows the re-hung connector as a plain link.
 */
export function includedIdeas(proposal: AiProposal): Array<GhostIdea & { readonly parentKey: string | null }> {
  const excluded = new Set(proposal.excluded);
  const byKey = new Map(proposal.ideas.map((i) => [i.key, i]));
  const nearestIncluded = (key: string | null): string | null => {
    const seen = new Set<string>();
    let current = key;
    while (current !== null && !seen.has(current)) {
      if (!excluded.has(current)) return current;
      seen.add(current);
      current = byKey.get(current)?.parentKey ?? null;
    }
    return null;
  };
  return proposal.ideas
    .filter((i) => !excluded.has(i.key))
    .map((i) => {
      const parentKey = nearestIncluded(i.parentKey);
      return { ...i, parentKey, relation: parentKey === i.parentKey ? i.relation : null };
    });
}

/** Told how many suggestions were shown and kept, each time a proposal is added or dropped. */
type DecisionListener = (kind: AiProposalKind, offered: number, accepted: number) => void;
let decisionListener: DecisionListener | null = null;

export function setAiDecisionListener(listener: DecisionListener | null): void {
  decisionListener = listener;
}

export const aiProposalActions = {
  start(pending: AiPending): void {
    useAiProposalStore.setState({ pending, error: null, proposal: null });
  },
  fail(message: string): void {
    useAiProposalStore.setState({ pending: null, error: message });
  },
  propose(proposal: AiProposal): void {
    useAiProposalStore.setState({ proposal, pending: null, error: null });
  },
  toggle(key: string): void {
    const { proposal } = useAiProposalStore.getState();
    if (!proposal) return;
    const excluded = proposal.excluded.includes(key)
      ? proposal.excluded.filter((k) => k !== key)
      : [...proposal.excluded, key];
    useAiProposalStore.setState({ proposal: { ...proposal, excluded } });
  },
  /** Add the included suggestions as ideas. Returns their ids by key. */
  accept(): Record<string, UUID> {
    const { proposal } = useAiProposalStore.getState();
    if (!proposal) return {};
    const included = includedIdeas(proposal);
    const ids = canvasActions.addIdeas(
      included.map((i) => ({
        key: i.key,
        parentKey: i.parentKey,
        parentId: proposal.anchorId,
        position: i.position,
        title: i.title,
        body: i.body,
        type: i.type,
        relation: i.relation,
      })),
      aiProvenance({
        feature: FEATURE_BY_KIND[proposal.kind],
        model: normalizeModelLabel(proposal.modelLabel),
        acceptedAt: now(),
      }),
    );
    useAiProposalStore.setState({ proposal: null });
    decisionListener?.(proposal.kind, proposal.ideas.length, included.length);
    return ids;
  },
  /**
   * Stage an `ai.observe` observation's proposed Theme_Cards and connectors as
   * ghost proposals (Requirements 17.7, 17.13, 18.7). When every proposed item
   * is stale, no ghost proposal is staged and `observeNotice` reports why.
   */
  proposeObserve(observation: ObserveItem, options: BuildObserveProposalOptions): ObserveGhostProposal {
    const canvas = useCanvasStore.getState().canvas;
    const built = buildObserveProposal(observation, canvas, options);
    const hasGhosts = built.themes.length > 0 || built.connectors.length > 0;
    useAiProposalStore.setState({
      observeProposal: hasGhosts ? built : null,
      observeNotice: built.notice,
      ...(hasGhosts ? { proposal: null, pending: null, error: null } : {}),
    });
    return built;
  },
  /** Toggle a proposed `ai.observe` Theme_Card on or off before accept. */
  toggleObserveTheme(key: string): void {
    const { observeProposal } = useAiProposalStore.getState();
    if (!observeProposal) return;
    const excludedThemes = observeProposal.excludedThemes.includes(key)
      ? observeProposal.excludedThemes.filter((k) => k !== key)
      : [...observeProposal.excludedThemes, key];
    useAiProposalStore.setState({ observeProposal: { ...observeProposal, excludedThemes } });
  },
  /** Toggle a proposed `ai.observe` connector on or off before accept. */
  toggleObserveConnector(key: string): void {
    const { observeProposal } = useAiProposalStore.getState();
    if (!observeProposal) return;
    const excludedConnectors = observeProposal.excludedConnectors.includes(key)
      ? observeProposal.excludedConnectors.filter((k) => k !== key)
      : [...observeProposal.excludedConnectors, key];
    useAiProposalStore.setState({ observeProposal: { ...observeProposal, excludedConnectors } });
  },
  /**
   * Accept the staged `ai.observe` ghost proposal in ONE single undo step via
   * `canvasActions.applyCanvas`, stamping `ai` provenance (`feature: 'ai.observe'`)
   * on every added Theme_Card and connector. Stale endpoints/items are skipped
   * and reported in the returned result and `observeNotice`.
   */
  acceptObserve(options?: ApplyObserveProposalOptions): AcceptObserveResult {
    const { observeProposal } = useAiProposalStore.getState();
    const before = useCanvasStore.getState().canvas;
    if (!observeProposal) {
      return {
        canvas: before,
        themeIds: {},
        connectorIds: {},
        skipped: [],
        staleEndpoints: [],
        notice: null,
        keepObservation: false,
      };
    }
    const result = applyObserveProposal(before, observeProposal, options);
    if (result.canvas !== before) {
      canvasActions.applyCanvas(result.canvas);
    }
    const latest = useCanvasStore.getState().canvas;
    const presentNodes = new Set(latest.nodes.map((n) => n.id));
    const presentEdges = new Set(latest.edges.map((e) => e.id));
    const themeIds = Object.fromEntries(Object.entries(result.themeIds).filter(([, id]) => presentNodes.has(id)));
    const connectorIds = Object.fromEntries(
      Object.entries(result.connectorIds).filter(([, id]) => presentEdges.has(id)),
    );
    useAiProposalStore.setState({ observeProposal: null, observeNotice: result.notice });
    return {
      ...result,
      canvas: latest,
      themeIds,
      connectorIds,
    };
  },
  /** Discard any staged `ai.observe` ghost proposal without touching the canvas. */
  clearObserve(): void {
    useAiProposalStore.setState({ observeProposal: null, observeNotice: null });
  },
  /** Dismiss the stale-endpoints notice shown to the Observations panel. */
  dismissObserveNotice(): void {
    useAiProposalStore.setState({ observeNotice: null });
  },
  /** Drop the proposal, any request in flight and any error. */
  clear(): void {
    const { proposal } = useAiProposalStore.getState();
    useAiProposalStore.setState({
      proposal: null,
      pending: null,
      error: null,
      observeProposal: null,
      observeNotice: null,
    });
    if (proposal) decisionListener?.(proposal.kind, proposal.ideas.length, 0);
  },
  dismissError(): void {
    useAiProposalStore.setState({ error: null });
  },
};
