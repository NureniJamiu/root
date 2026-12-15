/**
 * Pure canvas-placement helpers for `ai.interpret` candidate comparisons and
 * `Interpretation` cards (`product-decisions.md` §8c, §0.3, §9f).
 *
 * Each helper returns a new `Canvas` so the caller commits via
 * `canvasActions.applyCanvas(...)` in one atomic undo step.
 */

import type { InterpretComparison, InterpretProposal } from '../lib/ai/contracts';
import { computeFacingSides, isDuplicateEdge } from './graph';
import { aiProvenance, markEdited } from './model';
import { addNode, connect, setEdgeAnchor } from './mutators';
import { findSourceCard, placeSourceEntry } from './placement';
import type { PlaceableLibraryEntry } from './placement';
import { now } from './time';
import type { Canvas, Position, UUID } from './types';

export interface ApplyComparisonOptions {
  readonly modelLabel: string;
  readonly acceptedAt?: string;
  /** Optional library metadata used when creating a new `source` card if none is on the canvas yet. */
  readonly sourceEntry?: PlaceableLibraryEntry;
}

export interface ApplyComparisonResult {
  readonly canvas: Canvas;
  readonly edgeId: UUID | null;
  readonly targetNodeId: UUID | null;
  readonly createdSourceNodeId?: UUID;
}

export interface ApplyInterpretationOptions {
  readonly modelLabel: string;
  readonly acceptedAt?: string;
  readonly edited: boolean;
  readonly position?: Position;
}

export interface ApplyInterpretationResult {
  readonly canvas: Canvas;
  readonly nodeId: UUID;
  readonly edgeIds: readonly UUID[];
}

function nextOffsetPosition(canvas: Canvas, anchorNodeId: UUID | undefined, dx: number, dy: number): Position {
  const anchor = anchorNodeId ? canvas.nodes.find((n) => n.id === anchorNodeId) : undefined;
  if (!anchor) {
    const maxX = canvas.nodes.length > 0 ? Math.max(...canvas.nodes.map((n) => n.position.x)) + 340 : 120;
    const minY = canvas.nodes.length > 0 ? Math.min(...canvas.nodes.map((n) => n.position.y)) : 120;
    return { x: maxX, y: minY };
  }
  let candidate: Position = { x: anchor.position.x + dx, y: anchor.position.y + dy };
  while (
    canvas.nodes.some(
      (n) => Math.abs(n.position.x - candidate.x) < 220 && Math.abs(n.position.y - candidate.y) < 120,
    )
  ) {
    candidate = { x: candidate.x, y: candidate.y + 180 };
  }
  return candidate;
}

/**
 * Accept one proposed `consistent-with` or `conflicts-with` comparison onto `canvas`:
 * resolves an existing target card or places a linked `source` card beside the
 * finding, then connects them with the verified `PassageAnchor` and `ai.interpret`
 * provenance in one atomic canvas transition.
 */
export function applyComparisonProposal(
  canvas: Canvas,
  comparison: InterpretComparison,
  opts: ApplyComparisonOptions,
): ApplyComparisonResult {
  const finding = canvas.nodes.find((n) => n.id === comparison.findingId);
  if (!finding) return { canvas, edgeId: null, targetNodeId: null };

  const acceptedAt = opts.acceptedAt ?? now();
  const modelLabel = opts.modelLabel.trim() || 'AI Assistant';
  const provenance = aiProvenance({ feature: 'ai.interpret', model: modelLabel, acceptedAt });

  let next = canvas;
  let targetId: UUID | null = null;
  let createdSourceNodeId: UUID | undefined;

  if (comparison.targetNodeId && next.nodes.some((n) => n.id === comparison.targetNodeId)) {
    targetId = comparison.targetNodeId;
  } else {
    const existingSource = findSourceCard(next, comparison.libraryEntryId);
    if (existingSource) {
      targetId = existingSource.id;
    } else {
      const entry: PlaceableLibraryEntry = opts.sourceEntry ?? {
        id: comparison.libraryEntryId,
        metadata: { title: 'Library Source' },
      };
      const pos = nextOffsetPosition(next, finding.id, 360, 0);
      const placed = placeSourceEntry(next, entry, { position: pos, inclusionStatus: 'accepted' });
      if (placed.ok) {
        next = placed.canvas;
        targetId = placed.nodeId;
        if (placed.created) createdSourceNodeId = placed.nodeId;
      }
    }
  }

  if (!targetId || targetId === finding.id) {
    return { canvas, edgeId: null, targetNodeId: null };
  }

  const targetNode = next.nodes.find((n) => n.id === targetId);
  if (!targetNode) return { canvas, edgeId: null, targetNodeId: null };

  const sides = computeFacingSides(finding.position, targetNode.position);
  const ends = {
    source: finding.id,
    target: targetId,
    sourceSide: sides.sourceSide,
    targetSide: sides.targetSide,
  };
  if (!isDuplicateEdge(next, ends)) {
    next = connect(next, ends, comparison.relation, provenance);
    const addedEdge = next.edges[next.edges.length - 1]!;
    if (targetNode.type === 'source') {
      // Attach the AI-proposed anchor as part of initial acceptance without flipping `edited: true`.
      next = {
        ...next,
        edges: next.edges.map((e) =>
          e.id === addedEdge.id ? { ...e, anchor: { ...comparison.citedAnchor } } : e,
        ),
      };
    }
    return {
      canvas: next,
      edgeId: addedEdge.id,
      targetNodeId: targetId,
      ...(createdSourceNodeId ? { createdSourceNodeId } : {}),
    };
  }

  const existingEdge = next.edges.find(
    (e) =>
      (e.source === finding.id && e.target === targetId) ||
      (e.source === targetId && e.target === finding.id),
  );
  if (existingEdge && targetNode.type === 'source' && !existingEdge.anchor) {
    next = setEdgeAnchor(next, existingEdge.id, comparison.citedAnchor);
  }
  return {
    canvas: next,
    edgeId: existingEdge?.id ?? null,
    targetNodeId: targetId,
    ...(createdSourceNodeId ? { createdSourceNodeId } : {}),
  };
}

/**
 * Accept one candidate `Interpretation` card onto `canvas`, stamping `ai`
 * provenance (with `edited: true` when modified inline) and connecting
 * `derived-from` edges to every valid backing finding.
 */
export function applyInterpretationProposal(
  canvas: Canvas,
  proposal: InterpretProposal,
  opts: ApplyInterpretationOptions,
): ApplyInterpretationResult {
  const acceptedAt = opts.acceptedAt ?? now();
  const modelLabel = opts.modelLabel.trim() || 'AI Assistant';
  const base = aiProvenance({
    feature: 'ai.interpret',
    model: modelLabel,
    acceptedAt,
    rationale: proposal.rationale,
  });
  const provenance = opts.edited ? markEdited(base) : base;

  const validFindings = proposal.derivedFromFindingIds.filter((id) =>
    canvas.nodes.some((n) => n.id === id),
  );
  const position = opts.position ?? nextOffsetPosition(canvas, validFindings[0], 0, 220);

  let next = addNode(canvas, {
    position,
    title: proposal.title,
    body: proposal.body,
    type: 'interpretation',
    provenance,
  });
  const placed = next.nodes[next.nodes.length - 1]!;
  const edgeIds: UUID[] = [];

  for (const fId of validFindings) {
    const fNode = next.nodes.find((n) => n.id === fId);
    if (!fNode) continue;
    const sides = computeFacingSides(placed.position, fNode.position);
    const beforeLen = next.edges.length;
    next = connect(
      next,
      {
        source: placed.id,
        target: fId,
        sourceSide: sides.sourceSide,
        targetSide: sides.targetSide,
      },
      'derived-from',
      provenance,
    );
    if (next.edges.length > beforeLen) {
      edgeIds.push(next.edges[next.edges.length - 1]!.id);
    }
  }

  return { canvas: next, nodeId: placed.id, edgeIds };
}
