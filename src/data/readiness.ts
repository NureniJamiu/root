/**
 * Shared Research Review engine (`product-decisions.md` §10g,
 * §0.1, §0.2).
 *
 * Pure and runtime-agnostic (no React, DOM, or UI imports) so the same
 * rollup drives both the ambient `ObservationsPanel` (Checks) and the on-demand
 * `ReadinessDrawer` lens (Research Review), plus Markdown export.
 *
 * Reports factual counts grouped by three-way classification (`Missing or
 * broken`, `Worth strengthening`, `For you to decide`), stage, and provenance —
 * never a numeric score out of 100 or percentage.
 */

import type { PassageAnchor } from './anchor';
import { NODE_TYPES } from './model/nodeTypes';
import type { ProvenanceOrigin } from './model/provenance';
import type { AssessmentSeverity, RuleId } from './model/rules';
import { STAGE_IDS } from './model/stages';
import type { StageId } from './model/stages';
import { stageStates } from './stageStates';
import type { StageProgress } from './stageStates';
import type { Canvas, Node, UUID } from './types';

export type ReadinessOrigin = 'deterministic' | 'ai';

export type ReadinessItemKind =
  | 'rule'
  | 'contradiction'
  | 'conflict'
  | 'incomplete-citation'
  | 'ai-review';

export interface ReadinessAnchor {
  readonly label: string;
  readonly anchor: PassageAnchor;
}

export interface ReadinessDocRef {
  readonly documentId: string;
  readonly blockId: string | null;
}

export interface ReadinessItem {
  readonly key: string;
  readonly fingerprint: string;
  readonly severity: AssessmentSeverity;
  readonly origin: ReadinessOrigin;
  readonly stage: StageId;
  readonly kind: ReadinessItemKind;
  readonly ruleId?: RuleId;
  readonly ruleVersion?: number;
  readonly aiKind?: string;
  readonly title: string;
  readonly description: string;
  readonly suggestion?: string;
  readonly nodeIds: readonly UUID[];
  readonly edgeIds: readonly UUID[];
  readonly entryIds: readonly string[];
  readonly docRefs: readonly ReadinessDocRef[];
  readonly anchors: readonly ReadinessAnchor[];
  readonly missingFields?: readonly string[];
  readonly dismissed: boolean;
}

export interface SeverityCounts {
  readonly error: number;
  readonly weakness: number;
  readonly needsHumanJudgment: number;
}

export interface StageReadiness {
  readonly stage: StageId;
  readonly state: StageProgress;
  readonly cards: number;
  readonly counts: SeverityCounts;
}

export interface ProvenanceSummary {
  readonly totalNodes: number;
  readonly byOrigin: Readonly<Record<ProvenanceOrigin, number>>;
  readonly aiEdited: number;
  readonly acceptedSources: number;
  readonly metadataOnlySources: number;
  readonly incompleteCitations: number;
  readonly consistentLinks: number;
  readonly conflictLinks: number;
  readonly contradictionLinks: number;
}

export interface ReadinessReport {
  readonly items: readonly ReadinessItem[];
  readonly activeItems: readonly ReadinessItem[];
  readonly counts: SeverityCounts & { readonly dismissed: number };
  readonly stages: readonly StageReadiness[];
  readonly provenance: ProvenanceSummary;
}

/** Input slice matching `DeterministicObservation` without importing `observations/`. */
export interface ReadinessDeterministicInput {
  readonly key: string;
  readonly fingerprint: string;
  readonly kind: 'rule' | 'contradiction' | 'conflict' | 'incomplete-citation';
  readonly severity: AssessmentSeverity;
  readonly stage: StageId;
  readonly ruleId?: RuleId;
  readonly ruleVersion?: number;
  readonly title: string;
  readonly description: string;
  readonly nodeIds: readonly UUID[];
  readonly edgeIds: readonly UUID[];
  readonly entryIds: readonly string[];
  readonly anchors?: readonly ReadinessAnchor[];
  readonly missingFields?: readonly string[];
}

export interface ReadinessAiItemInput {
  readonly key: string;
  readonly fingerprint: string;
  readonly severity: Exclude<AssessmentSeverity, 'error'>;
  readonly stage: StageId;
  readonly aiKind: string;
  readonly title: string;
  readonly description: string;
  readonly suggestion?: string;
  readonly nodeIds: readonly UUID[];
  readonly entryIds: readonly string[];
  readonly docRefs: readonly ReadinessDocRef[];
  readonly anchors: readonly ReadinessAnchor[];
}

export interface ReadinessLibraryStats {
  readonly acceptedSources: number;
  readonly metadataOnlySources: number;
  readonly incompleteCitations: number;
}

export interface BuildReadinessInput {
  readonly canvas: Canvas;
  readonly deterministicItems: readonly ReadinessDeterministicInput[];
  readonly aiItems?: readonly ReadinessAiItemInput[];
  readonly dismissed?: Readonly<Record<string, string>>;
  readonly libraryStats?: ReadinessLibraryStats;
}

/** Pick the primary stage of the first listed node, falling back to `fallbackStage`. */
export function stageForNodeIds(
  nodeIds: readonly UUID[],
  nodeById: ReadonlyMap<UUID, Node>,
  fallbackStage: StageId,
): StageId {
  for (const id of nodeIds) {
    const node = nodeById.get(id);
    if (!node) continue;
    const stages = NODE_TYPES[node.type].stages as readonly StageId[];
    if (stages.length > 0) return stages[0]!;
  }
  return fallbackStage;
}

function emptyCounts(): { error: number; weakness: number; needsHumanJudgment: number } {
  return { error: 0, weakness: 0, needsHumanJudgment: 0 };
}

function bumpSeverity(
  counts: { error: number; weakness: number; needsHumanJudgment: number },
  severity: AssessmentSeverity,
): void {
  if (severity === 'error') counts.error += 1;
  else if (severity === 'weakness') counts.weakness += 1;
  else counts.needsHumanJudgment += 1;
}

function isDismissed(
  item: { readonly key: string; readonly fingerprint: string },
  dismissedMap: Readonly<Record<string, string>> | undefined,
): boolean {
  if (!dismissedMap) return false;
  return dismissedMap[item.key] === item.fingerprint;
}

function computeProvenance(canvas: Canvas, libraryStats?: ReadinessLibraryStats): ProvenanceSummary {
  const byOrigin: Record<ProvenanceOrigin, number> = {
    researcher: 0,
    ai: 0,
    import: 0,
    unrecorded: 0,
    extracted: 0,
  };
  let aiEdited = 0;

  for (const node of canvas.nodes) {
    byOrigin[node.provenance.origin] += 1;
    if (
      node.provenance.edited &&
      (node.provenance.origin === 'ai' ||
        (node.provenance.origin === 'extracted' && node.provenance.extractor.by === 'ai'))
    ) {
      aiEdited += 1;
    }
  }

  let consistentLinks = 0;
  let conflictLinks = 0;
  let contradictionLinks = 0;
  for (const edge of canvas.edges) {
    if (edge.relationType === 'consistent-with') consistentLinks += 1;
    else if (edge.relationType === 'conflicts-with') conflictLinks += 1;
    else if (edge.relationType === 'contradicts') contradictionLinks += 1;
  }

  return {
    totalNodes: canvas.nodes.length,
    byOrigin,
    aiEdited,
    acceptedSources: libraryStats?.acceptedSources ?? 0,
    metadataOnlySources: libraryStats?.metadataOnlySources ?? 0,
    incompleteCitations: libraryStats?.incompleteCitations ?? 0,
    consistentLinks,
    conflictLinks,
    contradictionLinks,
  };
}

/**
 * Assemble a complete, factual `ReadinessReport` from deterministic checks,
 * optional AI semantic/judgment items, and dismissal records.
 */
export function buildReadinessReport(input: BuildReadinessInput): ReadinessReport {
  const { canvas, deterministicItems, aiItems = [], dismissed, libraryStats } = input;

  const detMapped: ReadinessItem[] = deterministicItems.map((obs) => ({
    key: obs.key,
    fingerprint: obs.fingerprint,
    severity: obs.severity,
    origin: 'deterministic',
    stage: obs.stage,
    kind: obs.kind,
    ...(obs.ruleId !== undefined ? { ruleId: obs.ruleId } : {}),
    ...(obs.ruleVersion !== undefined ? { ruleVersion: obs.ruleVersion } : {}),
    title: obs.title,
    description: obs.description,
    nodeIds: [...obs.nodeIds],
    edgeIds: [...obs.edgeIds],
    entryIds: [...obs.entryIds],
    docRefs: [],
    anchors: obs.anchors ? [...obs.anchors] : [],
    ...(obs.missingFields !== undefined ? { missingFields: [...obs.missingFields] } : {}),
    dismissed: isDismissed(obs, dismissed),
  }));

  const aiMapped: ReadinessItem[] = aiItems.map((item) => ({
    key: item.key,
    fingerprint: item.fingerprint,
    severity: item.severity,
    origin: 'ai',
    stage: item.stage,
    kind: 'ai-review',
    aiKind: item.aiKind,
    title: item.title,
    description: item.description,
    ...(item.suggestion ? { suggestion: item.suggestion } : {}),
    nodeIds: [...item.nodeIds],
    edgeIds: [],
    entryIds: [...item.entryIds],
    docRefs: [...item.docRefs],
    anchors: [...item.anchors],
    dismissed: isDismissed(item, dismissed),
  }));

  const items: ReadinessItem[] = [...detMapped, ...aiMapped];
  const activeItems = items.filter((i) => !i.dismissed);

  const totalCounts = emptyCounts();
  const stageCounts = new Map<StageId, { error: number; weakness: number; needsHumanJudgment: number }>(
    STAGE_IDS.map((s) => [s, emptyCounts()]),
  );

  for (const item of activeItems) {
    bumpSeverity(totalCounts, item.severity);
    const sc = stageCounts.get(item.stage);
    if (sc) bumpSeverity(sc, item.severity);
  }

  const baseStages = stageStates(canvas);
  const stages: StageReadiness[] = baseStages.map((s) => ({
    stage: s.stage,
    state: s.state,
    cards: s.cards,
    counts: stageCounts.get(s.stage) ?? emptyCounts(),
  }));

  return {
    items,
    activeItems,
    counts: {
      ...totalCounts,
      dismissed: items.length - activeItems.length,
    },
    stages,
    provenance: computeProvenance(canvas, libraryStats),
  };
}
