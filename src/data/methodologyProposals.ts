/**
 * Pure placement & node-by-node acceptance logic for AI candidate methodology
 * subgraphs (`ai.methodology`, `product-decisions.md` §7b).
 *
 * Each candidate node is accepted individually (never all-or-nothing). When a
 * candidate is accepted:
 *   1. It is added to the canvas with `aiProvenance` carrying `feature: 'ai.methodology'`,
 *      the model label, acceptance timestamp, and the proposal's `rationale`
 *      (`justification` + `ruledOut` alternatives).
 *   2. If the researcher edited the candidate's title, notes or fields before
 *      clicking Accept, `markEdited` stamps `edited: true` (9f ownership rule).
 *   3. Every proposed connector between this candidate and any node ALREADY on
 *      the canvas (either pre-existing framing cards or previously-accepted
 *      candidates from this session) is connected in the same atomic step.
 */

import type { MethodologyCandidateEdge, MethodologyCandidateNode } from '../lib/ai/contracts';
import { computeFacingSides } from './graph';
import { aiProvenance, defaultRelation, fieldsForType, isRelationAllowed, markEdited } from './model';
import { addNode, connect } from './mutators';
import { now } from './time';
import type { Canvas, Position, UUID } from './types';

export interface PlaceMethodologyCandidateOptions {
  readonly candidate: MethodologyCandidateNode;
  readonly edges: readonly MethodologyCandidateEdge[];
  /** Already-accepted candidate `key`s mapped to their placed canvas `nodeId`s. */
  readonly acceptedByKey: ReadonlyMap<string, UUID>;
  readonly model: string;
  readonly acceptedAt?: string;
  /** True when the researcher edited the candidate inline prior to accepting. */
  readonly editedBeforeAccept?: boolean;
  /** Optional explicit position; computed neatly beside existing nodes when omitted. */
  readonly position?: Position;
}

export interface PlaceMethodologyCandidateResult {
  readonly canvas: Canvas;
  readonly nodeId: UUID;
  readonly addedEdgeIds: readonly UUID[];
}

const COL_STEP_X = 340;
const ROW_STEP_Y = 230;

/** Pick a clean, non-overlapping slot in a 3-column methodology grid to the right of existing framing nodes. */
export function suggestMethodologyPosition(canvas: Canvas, indexHint = 0): Position {
  if (canvas.nodes.length === 0) {
    return { x: 120 + (indexHint % 3) * COL_STEP_X, y: 120 + Math.floor(indexHint / 3) * ROW_STEP_Y };
  }
  const methodologyNodes = canvas.nodes.filter((n) =>
    [
      'approach',
      'design',
      'population',
      'sample',
      'instrument',
      'instrument-item',
      'procedure',
      'analysis-technique',
      'validity-check',
      'ethics',
      'treatment',
      'randomization',
      'protocol-step',
    ].includes(n.type),
  );
  const nonMethodology = canvas.nodes.filter((n) => !methodologyNodes.includes(n));
  const baseX =
    nonMethodology.length > 0
      ? Math.max(...nonMethodology.map((n) => n.position.x)) + COL_STEP_X + 60
      : Math.min(...canvas.nodes.map((n) => n.position.x));
  const baseY =
    nonMethodology.length > 0
      ? Math.min(...nonMethodology.map((n) => n.position.y))
      : Math.min(...canvas.nodes.map((n) => n.position.y));

  const slot = methodologyNodes.length;
  const col = slot % 3;
  const row = Math.floor(slot / 3);
  return {
    x: Math.round(baseX + col * COL_STEP_X),
    y: Math.round(baseY + row * ROW_STEP_Y),
  };
}

export function placeMethodologyCandidate(
  canvas: Canvas,
  opts: PlaceMethodologyCandidateOptions,
): PlaceMethodologyCandidateResult {
  const acceptedAt = opts.acceptedAt ?? now();
  const modelLabel = opts.model.trim() || 'AI Assistant';
  const baseProvenance = aiProvenance({
    feature: 'ai.methodology',
    model: modelLabel,
    acceptedAt,
    rationale: opts.candidate.rationale,
  });
  const provenance = opts.editedBeforeAccept ? markEdited(baseProvenance) : baseProvenance;
  const position = opts.position ?? suggestMethodologyPosition(canvas, opts.acceptedByKey.size);

  let next = addNode(canvas, {
    position,
    title: opts.candidate.title,
    body: opts.candidate.body,
    type: opts.candidate.type,
    fields: fieldsForType(opts.candidate.type, opts.candidate.fields),
    provenance,
  });

  const placedNode = next.nodes[next.nodes.length - 1]!;
  const nodeId = placedNode.id;
  const existingIds = new Set<UUID>(next.nodes.map((n) => n.id));

  const resolveEnd = (ref: string): UUID | null => {
    if (ref === opts.candidate.key) return nodeId;
    const mapped = opts.acceptedByKey.get(ref);
    if (mapped && existingIds.has(mapped)) return mapped;
    if (existingIds.has(ref)) return ref;
    return null;
  };

  const edgeProvenance = aiProvenance({
    feature: 'ai.methodology',
    model: modelLabel,
    acceptedAt,
  });

  const beforeEdgeCount = next.edges.length;
  for (const candEdge of opts.edges) {
    if (candEdge.from !== opts.candidate.key && candEdge.to !== opts.candidate.key) continue;
    const sourceId = resolveEnd(candEdge.from);
    const targetId = resolveEnd(candEdge.to);
    if (!sourceId || !targetId || sourceId === targetId) continue;

    const sourceNode = next.nodes.find((n) => n.id === sourceId);
    const targetNode = next.nodes.find((n) => n.id === targetId);
    if (!sourceNode || !targetNode) continue;

    const sides = computeFacingSides(sourceNode.position, targetNode.position);
    const rel = isRelationAllowed(candEdge.relationType, sourceNode.type, targetNode.type)
      ? candEdge.relationType
      : defaultRelation(sourceNode.type, targetNode.type);

    next = connect(
      next,
      {
        source: sourceId,
        target: targetId,
        sourceSide: sides.sourceSide,
        targetSide: sides.targetSide,
      },
      rel,
      edgeProvenance,
    );
  }

  const addedEdgeIds = next.edges.slice(beforeEdgeCount).map((e) => e.id);
  return { canvas: next, nodeId, addedEdgeIds };
}
