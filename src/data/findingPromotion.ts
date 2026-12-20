/**
 * Promote accepted analysis results and qualitative themes into researcher
 * `Finding` cards (`data-workspace-decisions.md` M7 §4, §6a, §8).
 *
 * A promoted finding carries internal traceability fields (`datasetId`,
 * `datasetVersionNumber`, `dataSha256`, `analysisResultId` or
 * `qualitativeThemeId`) and researcher provenance, so it enters the existing
 * M3 interpretation-against-literature flow as the researcher's own finding.
 *
 * Both helpers are pure `(Canvas, ...) => Canvas` transitions committed
 * through `canvasActions.applyCanvas` in one undo step.
 */

import { computeFacingSides, isDuplicateEdge } from './graph';
import { researcherProvenance } from './model';
import { addNode, connect } from './mutators';
import type { Canvas, Node, Position, UUID } from './types';

export interface FindingPromotionOptions {
  readonly position?: Position;
  readonly anchorNodeId?: UUID;
}

export interface PromotedAnalysisFinding {
  readonly id: string;
  readonly title: string;
  readonly technique: string;
  readonly family: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly summary: string;
  readonly warnings?: readonly string[];
}

export interface PromotedThemeFinding {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256?: string;
  readonly contrastingPerspective?: string;
  readonly objectiveNodeIds?: readonly string[];
  readonly researchQuestionNodeIds?: readonly string[];
}

export interface PromoteFindingResult {
  readonly canvas: Canvas;
  readonly nodeId: UUID;
  readonly edgeIds: readonly UUID[];
}

function beside(canvas: Canvas, anchorNodeId: UUID | undefined, dx: number, dy: number): Position {
  const anchor = anchorNodeId ? canvas.nodes.find((n) => n.id === anchorNodeId) : undefined;
  if (!anchor) {
    const maxX = canvas.nodes.length > 0 ? Math.max(...canvas.nodes.map((n) => n.position.x)) + 360 : 120;
    const minY = canvas.nodes.length > 0 ? Math.min(...canvas.nodes.map((n) => n.position.y)) : 120;
    let pos: Position = { x: maxX, y: minY };
    while (canvas.nodes.some((n) => Math.abs(n.position.x - pos.x) < 220 && Math.abs(n.position.y - pos.y) < 120)) {
      pos = { x: pos.x + 320, y: pos.y };
    }
    return pos;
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

function connectFinding(
  canvas: Canvas,
  finding: Node,
  targetId: string,
  relationType: 'answers' | 'supports',
): { canvas: Canvas; edgeId: UUID | null } {
  const target = canvas.nodes.find((n) => n.id === targetId);
  if (!target || target.id === finding.id) return { canvas, edgeId: null };
  const sides = computeFacingSides(finding.position, target.position);
  const ends = {
    source: finding.id,
    target: target.id,
    sourceSide: sides.sourceSide,
    targetSide: sides.targetSide,
  };
  if (isDuplicateEdge(canvas, ends)) return { canvas, edgeId: null };
  const before = canvas.edges.length;
  const next = connect(canvas, ends, relationType, researcherProvenance());
  if (next.edges.length === before) return { canvas, edgeId: null };
  return { canvas: next, edgeId: next.edges[next.edges.length - 1]!.id };
}

/** Promote a quantitative result into a researcher Finding card. */
export function promoteAnalysisFinding(
  canvas: Canvas,
  result: PromotedAnalysisFinding,
  opts: FindingPromotionOptions = {},
): PromoteFindingResult {
  const position = opts.position ?? beside(canvas, opts.anchorNodeId, 360, 0);
  const warnings = (result.warnings ?? []).filter((w) => w.trim());
  const body = [result.summary.trim(), warnings.length > 0 ? `Cautions:\n${warnings.map((w) => `- ${w.trim()}`).join('\n')}` : '']
    .filter(Boolean)
    .join('\n\n');

  const next = addNode(canvas, {
    position,
    title: result.title.trim() || 'Analysis finding',
    body,
    type: 'finding',
    provenance: researcherProvenance(),
    fields: {
      datasetId: result.datasetId,
      datasetVersionNumber: result.datasetVersionNumber,
      dataSha256: result.dataSha256,
      analysisResultId: result.id,
    },
  });
  const finding = next.nodes[next.nodes.length - 1]!;
  return { canvas: next, nodeId: finding.id, edgeIds: [] };
}

/** Promote an accepted qualitative theme into a researcher Finding card. */
export function promoteThemeFinding(
  canvas: Canvas,
  theme: PromotedThemeFinding,
  opts: FindingPromotionOptions = {},
): PromoteFindingResult {
  const linkedRqs = (theme.researchQuestionNodeIds ?? []).filter((id) =>
    canvas.nodes.some((n) => n.id === id && n.type === 'research-question'),
  );
  const position = opts.position ?? beside(canvas, opts.anchorNodeId ?? linkedRqs[0], 0, 240);

  const bodyParts = [theme.description.trim()];
  if (theme.contrastingPerspective?.trim()) {
    bodyParts.push(`Contrasting / negative case perspective:\n${theme.contrastingPerspective.trim()}`);
  }
  const body = bodyParts.filter(Boolean).join('\n\n');

  const fields: Record<string, unknown> = {
    datasetId: theme.datasetId,
    datasetVersionNumber: theme.datasetVersionNumber,
    qualitativeThemeId: theme.id,
  };
  if (theme.dataSha256) fields.dataSha256 = theme.dataSha256;

  let next = addNode(canvas, {
    position,
    title: theme.title.trim() || 'Thematic finding',
    body,
    type: 'finding',
    provenance: researcherProvenance(),
    fields,
  });
  const finding = next.nodes[next.nodes.length - 1]!;
  const edgeIds: UUID[] = [];

  for (const rqId of linkedRqs) {
    const linked = connectFinding(next, finding, rqId, 'answers');
    next = linked.canvas;
    if (linked.edgeId) edgeIds.push(linked.edgeId);
  }
  if (canvas.nodes.some((n) => n.id === theme.id && n.type === 'theme')) {
    const linked = connectFinding(next, finding, theme.id, 'supports');
    next = linked.canvas;
    if (linked.edgeId) edgeIds.push(linked.edgeId);
  }

  return { canvas: next, nodeId: finding.id, edgeIds };
}
