/**
 * Pure canvas placement mutators for the Evidence Library (Requirements 9.11,
 * 13.1–13.5, 13.9, 13.10, 13.12, 13.13).
 *
 * Every function in this module is pure: `(Canvas, ...) => PurePlacementResult`.
 * Neither the input `Canvas` nor any `Library_Store` record (`entry`, `item`,
 * `allItems`) is ever mutated. On a no-op (already placed) or refusal, the
 * returned `canvas` is the exact input `Canvas` reference so the store commits
 * nothing and records no undo step.
 */

import { citationFromMetadata } from '../lib/citation';
import type { EvidenceItem } from '../lib/evidence-record';
import type { InclusionStatus, PublicationMetadata } from '../lib/library-store';
import type { PassageAnchor } from './anchor';
import { computeFacingSides, isDuplicateEdge } from './graph';
import { newId } from './ids';
import { NODE_BODY_MAX, NODE_TITLE_MAX } from './limits';
import { fieldsForType, researcherProvenance } from './model';
import type { Provenance, RelationId } from './model';
import { now } from './time';
import type { Canvas, Edge, Node, NodeType, Position, UUID } from './types';

/* -------------------------------------------------------------------------- */
/* Public types                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Minimal structural view of a `Library_Entry` required for canvas placement.
 * Satisfied by `LibraryEntry`, `LibraryEntrySummary`, `LibraryEntryDetail`,
 * and lightweight test fixtures.
 */
export interface PlaceableLibraryEntry {
  readonly id: string;
  readonly metadata: PublicationMetadata;
  /** Optional dimensions carrying the entry's Evidence_Items (e.g. `LibraryEntryDetail`). */
  readonly dimensions?: readonly { readonly items: readonly EvidenceItem[] }[];
  /** Optional flat list of Evidence_Items belonging to the entry. */
  readonly items?: readonly EvidenceItem[];
}

export interface PlaceSourceEntryOptions {
  /** Desired canvas position for a newly created `Source_Card`. */
  readonly position?: Position;
  /**
   * Optional Project_Inclusion status for the current project. When provided
   * and not `'accepted'`, placement is refused (Requirements 13.1, 13.10).
   */
  readonly inclusionStatus?: InclusionStatus | null;
}

export interface PlaceEvidenceItemOptions {
  /** Desired starting canvas position when new cards are created. */
  readonly position?: Position;
  /**
   * Optional Project_Inclusion status for the current project. When provided
   * and not `'accepted'`, placement is refused (Requirement 13.10).
   */
  readonly inclusionStatus?: InclusionStatus | null;
  /**
   * Complete list of `Evidence_Item`s for `entry` used to resolve `derivesFrom`
   * on `interpretation` items. Falls back to `entry.items` or
   * `entry.dimensions.flatMap(d => d.items)`.
   */
  readonly allItems?: readonly EvidenceItem[];
}

export type PlacementRefusalReason =
  | 'inclusion-not-accepted'
  | 'item-not-accepted'
  | 'missing-anchor'
  | 'invalid-provenance'
  | 'unsupported-dimension'
  | 'missing-derives-from'
  | 'unaccepted-derives-from'
  | 'schema-invalid';

export interface UnacceptedDerivesFromItem {
  readonly id: string;
  readonly text?: string;
  readonly reviewStatus?: string;
}

export type PlacementOutcome =
  | {
      readonly ok: true;
      readonly nodeId: UUID;
      readonly created: boolean;
      readonly addedNodeIds: readonly UUID[];
      readonly addedEdgeIds: readonly UUID[];
    }
  | {
      readonly ok: false;
      readonly reason: PlacementRefusalReason;
      readonly message: string;
      readonly unacceptedItems?: readonly UnacceptedDerivesFromItem[];
    };

export type PurePlacementResult =
  | {
      readonly ok: true;
      readonly canvas: Canvas;
      readonly nodeId: UUID;
      readonly created: boolean;
      readonly addedNodeIds: readonly UUID[];
      readonly addedEdgeIds: readonly UUID[];
    }
  | {
      readonly ok: false;
      readonly canvas: Canvas;
      readonly reason: PlacementRefusalReason;
      readonly message: string;
      readonly unacceptedItems?: readonly UnacceptedDerivesFromItem[];
    };

/* -------------------------------------------------------------------------- */
/* Internal helpers                                                           */
/* -------------------------------------------------------------------------- */

const CARD_HORIZONTAL_STEP = 340;
const CARD_VERTICAL_STEP = 180;

function isAcceptedInclusion(status: InclusionStatus | null | undefined): boolean {
  return status === undefined || status === 'accepted';
}

function isAcceptedReviewStatus(status: EvidenceItem['reviewStatus']): boolean {
  return status === 'accepted' || status === 'verified';
}

function cloneProvenance(p: Provenance): Provenance {
  if (p.origin === 'extracted') {
    return {
      origin: 'extracted',
      anchor: { ...p.anchor },
      extractor: p.extractor.by === 'ai' ? { by: 'ai', ai: { ...p.extractor.ai } } : { by: 'researcher' },
      edited: p.edited,
    };
  }
  if (p.origin === 'ai') {
    return { origin: 'ai', ai: { ...p.ai }, edited: p.edited };
  }
  return { ...p };
}

function sameAnchorLocation(a: PassageAnchor, b: PassageAnchor): boolean {
  return (
    a.libraryEntryId === b.libraryEntryId &&
    a.version === b.version &&
    a.page === b.page &&
    a.start === b.start &&
    a.end === b.end
  );
}

/** Determine the canvas card type for a placeable Evidence_Item, or null if unsupported. */
export function cardTypeForEvidenceItem(item: EvidenceItem): Extract<NodeType, 'finding' | 'variable' | 'interpretation'> | null {
  if (item.itemKind === 'interpretation') return 'interpretation';
  if (item.dimensionId === 'findings') return 'finding';
  if (item.dimensionId === 'variables') return 'variable';
  return null;
}

/** Find an existing `Source_Card` for `libraryEntryId` on `canvas`. */
export function findSourceCard(canvas: Canvas, libraryEntryId: string): Node | undefined {
  return canvas.nodes.find(
    (n) => n.type === 'source' && (n.fields as Record<string, unknown>).libraryEntryId === libraryEntryId,
  );
}

/**
 * Find an existing `Evidence_Card` or `Interpretation_Card` representing `item`
 * on `canvas` (matches `isItemPlacedOnCanvas` in `src/nodes/sourceMeta.ts`).
 */
export function findPlacedEvidenceCard(canvas: Canvas, item: EvidenceItem): Node | undefined {
  if (item.anchor === null) return undefined;
  const expectedType = cardTypeForEvidenceItem(item);
  if (expectedType === null) return undefined;
  return canvas.nodes.find(
    (n) =>
      n.type === expectedType &&
      n.provenance.origin === 'extracted' &&
      sameAnchorLocation(n.provenance.anchor, item.anchor!),
  );
}

function defaultPosition(canvas: Canvas, requested?: Position): Position {
  if (requested && Number.isFinite(requested.x) && Number.isFinite(requested.y)) {
    return { x: requested.x, y: requested.y };
  }
  if (canvas.nodes.length === 0) return { x: 0, y: 0 };
  let maxX = -Infinity;
  let minY = Infinity;
  for (const n of canvas.nodes) {
    if (n.position.x > maxX) maxX = n.position.x;
    if (n.position.y < minY) minY = n.position.y;
  }
  return { x: maxX + CARD_HORIZONTAL_STEP, y: Number.isFinite(minY) ? minY : 0 };
}

function titleAndBodyFromText(text: string): { readonly title: string; readonly body: string } {
  const trimmed = text.trim();
  if (trimmed.length <= NODE_TITLE_MAX) {
    return { title: trimmed, body: '' };
  }
  return {
    title: trimmed.slice(0, NODE_TITLE_MAX),
    body: trimmed.slice(0, NODE_BODY_MAX),
  };
}

function collectEntryItems(entry: PlaceableLibraryEntry, explicit?: readonly EvidenceItem[]): readonly EvidenceItem[] {
  if (explicit !== undefined) return explicit;
  if (entry.items !== undefined) return entry.items;
  if (entry.dimensions !== undefined) {
    const out: EvidenceItem[] = [];
    for (const dim of entry.dimensions) {
      for (const item of dim.items) out.push(item);
    }
    return out;
  }
  return [];
}

function buildSourceCard(entry: PlaceableLibraryEntry, position: Position, ts: string): Node {
  const citation = citationFromMetadata(entry.metadata);
  const title = (citation.title ?? '').slice(0, NODE_TITLE_MAX);
  return {
    id: newId(),
    title,
    body: '',
    images: [],
    type: 'source',
    fields: fieldsForType('source', { libraryEntryId: entry.id }),
    source: citation,
    provenance: researcherProvenance(),
    position,
    collapsed: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

function buildEvidenceCard(
  item: EvidenceItem,
  cardType: Extract<NodeType, 'finding' | 'variable' | 'interpretation'>,
  position: Position,
  ts: string,
): Node {
  const { title, body } = titleAndBodyFromText(item.text);
  const rawFields =
    cardType === 'variable' && typeof item.variableRole === 'string' && item.variableRole.trim().length > 0
      ? { role: item.variableRole.trim().toLowerCase() }
      : {};
  return {
    id: newId(),
    title,
    body,
    images: [],
    type: cardType,
    fields: fieldsForType(cardType, rawFields),
    provenance: cloneProvenance(item.provenance),
    position,
    collapsed: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

function buildConnector(
  from: Node,
  to: Node,
  relationType: RelationId,
): Edge {
  const sides = computeFacingSides(from.position, to.position);
  return {
    id: newId(),
    source: from.id,
    target: to.id,
    sourceSide: sides.sourceSide,
    targetSide: sides.targetSide,
    sourcePinned: false,
    targetPinned: false,
    relationType,
    provenance: researcherProvenance(),
  };
}

/* -------------------------------------------------------------------------- */
/* placeSourceEntry                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Pure placement mutator for a `Library_Entry` (Requirements 9.11, 13.1, 13.2,
 * 13.10).
 *
 * - Refuses when `opts.inclusionStatus` is provided and not `'accepted'`.
 * - If a `Source_Card` with `fields.libraryEntryId === entry.id` already exists
 *   on `canvas`, returns `{ ok: true, canvas, nodeId: existing.id, created: false }`
 *   without mutating `canvas`.
 * - Otherwise adds ONE `Source_Card` with `researcher` Provenance,
 *   `fields: { libraryEntryId: entry.id }`, and `source: citationFromMetadata(entry.metadata)`.
 */
export function placeSourceEntry(
  canvas: Canvas,
  entry: PlaceableLibraryEntry,
  opts?: PlaceSourceEntryOptions,
): PurePlacementResult {
  if (!isAcceptedInclusion(opts?.inclusionStatus)) {
    return {
      ok: false,
      canvas,
      reason: 'inclusion-not-accepted',
      message: 'Only accepted project sources can be placed on the canvas.',
    };
  }

  const existing = findSourceCard(canvas, entry.id);
  if (existing !== undefined) {
    return {
      ok: true,
      canvas,
      nodeId: existing.id,
      created: false,
      addedNodeIds: [],
      addedEdgeIds: [],
    };
  }

  const ts = now();
  const pos = defaultPosition(canvas, opts?.position);
  const card = buildSourceCard(entry, pos, ts);
  const next: Canvas = {
    ...canvas,
    nodes: [...canvas.nodes, card],
    updatedAt: ts,
  };
  return {
    ok: true,
    canvas: next,
    nodeId: card.id,
    created: true,
    addedNodeIds: [card.id],
    addedEdgeIds: [],
  };
}

/* -------------------------------------------------------------------------- */
/* placeEvidenceItem                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Pure placement mutator for an `Evidence_Item` (Requirements 13.3–13.5,
 * 13.9, 13.10, 13.12, 13.13).
 *
 * - Refuses when `opts.inclusionStatus` is provided and not `'accepted'`.
 * - Refuses `candidate` or `rejected` items.
 * - Refuses items without a `Passage_Anchor` or without `Extracted_Provenance`.
 * - For `finding` / `variable` items:
 *   - If already represented on `canvas`, returns `created: false` with the
 *     existing card id and leaves `canvas` unchanged.
 *   - Otherwise ensures the `Source_Card` for `entry` exists (adding it if
 *     missing), adds the `finding` or `variable` `Evidence_Card`, and adds an
 *     `extracted-from` connector with `researcher` Provenance to the `Source_Card`.
 * - For `interpretation` items:
 *   - Checks every named `derivesFrom` item: if any is missing, `candidate`, or
 *     `rejected`, refuses cleanly without mutating `canvas` (Req 13.13).
 *   - If already represented on `canvas`, returns `created: false` with the
 *     existing card id and leaves `canvas` unchanged.
 *   - Otherwise ensures each named `stated` Evidence_Card exists (adding missing
 *     ones and the `Source_Card` + `extracted-from` connectors as needed), adds
 *     the `Interpretation_Card`, and adds a `derived-from` connector with
 *     `researcher` Provenance to each named `stated` card.
 */
export function placeEvidenceItem(
  canvas: Canvas,
  item: EvidenceItem,
  entry: PlaceableLibraryEntry,
  opts?: PlaceEvidenceItemOptions,
): PurePlacementResult {
  if (!isAcceptedInclusion(opts?.inclusionStatus)) {
    return {
      ok: false,
      canvas,
      reason: 'inclusion-not-accepted',
      message: 'Only evidence from accepted project sources can be placed on the canvas.',
    };
  }

  if (!isAcceptedReviewStatus(item.reviewStatus)) {
    return {
      ok: false,
      canvas,
      reason: 'item-not-accepted',
      message: 'Only accepted or verified evidence items can be placed on the canvas.',
    };
  }

  if (item.anchor === null) {
    return {
      ok: false,
      canvas,
      reason: 'missing-anchor',
      message: 'Evidence item has no passage anchor and cannot be placed on the canvas.',
    };
  }

  if (item.provenance.origin !== 'extracted') {
    return {
      ok: false,
      canvas,
      reason: 'invalid-provenance',
      message: 'Evidence item must carry extracted provenance to be placed on the canvas.',
    };
  }

  const cardType = cardTypeForEvidenceItem(item);
  if (cardType === null) {
    return {
      ok: false,
      canvas,
      reason: 'unsupported-dimension',
      message: `Items in the "${item.dimensionId}" dimension cannot be placed as canvas cards.`,
    };
  }

  // For interpretations, validate all named `derivesFrom` items BEFORE placing anything (Req 13.5, 13.13).
  let resolvedStatedItems: EvidenceItem[] = [];
  if (cardType === 'interpretation') {
    const rawIds = item.derivesFrom ?? [];
    const uniqueIds: string[] = [];
    const seenIds = new Set<string>();
    for (const id of rawIds) {
      if (!seenIds.has(id)) {
        seenIds.add(id);
        uniqueIds.push(id);
      }
    }
    if (uniqueIds.length === 0) {
      return {
        ok: false,
        canvas,
        reason: 'missing-derives-from',
        message: 'Interpretation must name at least one stated evidence item.',
      };
    }

    const allItems = collectEntryItems(entry, opts?.allItems);
    const byId = new Map<string, EvidenceItem>();
    for (const candidate of allItems) {
      byId.set(candidate.id, candidate);
    }

    const unaccepted: UnacceptedDerivesFromItem[] = [];
    const resolved: EvidenceItem[] = [];

    for (const statedId of uniqueIds) {
      const stated = byId.get(statedId);
      if (stated === undefined) {
        unaccepted.push({ id: statedId });
        continue;
      }
      if (!isAcceptedReviewStatus(stated.reviewStatus)) {
        unaccepted.push({ id: stated.id, text: stated.text, reviewStatus: stated.reviewStatus });
        continue;
      }
      if (stated.anchor === null || stated.provenance.origin !== 'extracted') {
        unaccepted.push({ id: stated.id, text: stated.text, reviewStatus: stated.reviewStatus });
        continue;
      }
      resolved.push(stated);
    }

    if (unaccepted.length > 0) {
      const labels = unaccepted.map((u) => {
        const snippet = u.text ? `“${u.text.trim().slice(0, 60)}”` : u.id;
        return snippet;
      });
      return {
        ok: false,
        canvas,
        reason: 'unaccepted-derives-from',
        message: `Cannot place interpretation: named stated evidence is not yet accepted (${labels.join(', ')}).`,
        unacceptedItems: unaccepted,
      };
    }
    resolvedStatedItems = resolved;
  }

  // Idempotence: if the card already exists on the canvas, select it with no mutation (Req 13.12).
  const existing = findPlacedEvidenceCard(canvas, item);
  if (existing !== undefined) {
    return {
      ok: true,
      canvas,
      nodeId: existing.id,
      created: false,
      addedNodeIds: [],
      addedEdgeIds: [],
    };
  }

  // Build all new nodes and edges in one pure pass so the store records a single undo step (Req 13.9).
  const ts = now();
  const basePos = defaultPosition(canvas, opts?.position);
  const nextNodes = canvas.nodes.slice();
  const nextEdges = canvas.edges.slice();
  const addedNodeIds: UUID[] = [];
  const addedEdgeIds: UUID[] = [];

  const ensureSourceCard = (): Node => {
    const found = nextNodes.find(
      (n) => n.type === 'source' && (n.fields as Record<string, unknown>).libraryEntryId === entry.id,
    );
    if (found !== undefined) return found;
    const sourceCard = buildSourceCard(entry, basePos, ts);
    nextNodes.push(sourceCard);
    addedNodeIds.push(sourceCard.id);
    return sourceCard;
  };

  const addEdgeIfNew = (from: Node, to: Node, relationType: RelationId): void => {
    const edge = buildConnector(from, to, relationType);
    const probeCanvas: Canvas = { ...canvas, nodes: nextNodes, edges: nextEdges };
    if (isDuplicateEdge(probeCanvas, edge)) return;
    nextEdges.push(edge);
    addedEdgeIds.push(edge.id);
  };

  const ensureStatedCard = (stated: EvidenceItem, index: number): Node => {
    const statedType = cardTypeForEvidenceItem(stated) ?? 'finding';
    const found = nextNodes.find(
      (n) =>
        n.type === statedType &&
        n.provenance.origin === 'extracted' &&
        stated.anchor !== null &&
        sameAnchorLocation(n.provenance.anchor, stated.anchor),
    );
    if (found !== undefined) return found;

    const sourceCard = ensureSourceCard();
    const pos: Position = {
      x: sourceCard.position.x + CARD_HORIZONTAL_STEP,
      y: sourceCard.position.y + index * CARD_VERTICAL_STEP,
    };
    const card = buildEvidenceCard(stated, statedType, pos, ts);
    nextNodes.push(card);
    addedNodeIds.push(card.id);
    addEdgeIfNew(card, sourceCard, 'extracted-from');
    return card;
  };

  if (cardType === 'finding' || cardType === 'variable') {
    const sourceCard = ensureSourceCard();
    // Place the new card beside the Source_Card (offset vertically if other cards already sit there).
    const existingBeside = nextNodes.filter(
      (n) =>
        Math.abs(n.position.x - (sourceCard.position.x + CARD_HORIZONTAL_STEP)) < 40,
    ).length;
    const cardPos: Position = {
      x: sourceCard.position.x + CARD_HORIZONTAL_STEP,
      y: sourceCard.position.y + existingBeside * CARD_VERTICAL_STEP,
    };
    const card = buildEvidenceCard(item, cardType, cardPos, ts);
    nextNodes.push(card);
    addedNodeIds.push(card.id);
    addEdgeIfNew(card, sourceCard, 'extracted-from');

    return {
      ok: true,
      canvas: { ...canvas, nodes: nextNodes, edges: nextEdges, updatedAt: ts },
      nodeId: card.id,
      created: true,
      addedNodeIds,
      addedEdgeIds,
    };
  }

  // cardType === 'interpretation'
  const statedCards: Node[] = [];
  for (let i = 0; i < resolvedStatedItems.length; i++) {
    statedCards.push(ensureStatedCard(resolvedStatedItems[i]!, i));
  }

  let maxX = basePos.x;
  let sumY = 0;
  for (const sc of statedCards) {
    if (sc.position.x > maxX) maxX = sc.position.x;
    sumY += sc.position.y;
  }
  const interpPos: Position = {
    x: maxX + CARD_HORIZONTAL_STEP,
    y: statedCards.length > 0 ? sumY / statedCards.length : basePos.y,
  };
  const interpCard = buildEvidenceCard(item, 'interpretation', interpPos, ts);
  nextNodes.push(interpCard);
  addedNodeIds.push(interpCard.id);

  for (const sc of statedCards) {
    addEdgeIfNew(interpCard, sc, 'derived-from');
  }

  return {
    ok: true,
    canvas: { ...canvas, nodes: nextNodes, edges: nextEdges, updatedAt: ts },
    nodeId: interpCard.id,
    created: true,
    addedNodeIds,
    addedEdgeIds,
  };
}
