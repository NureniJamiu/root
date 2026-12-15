/**
 * Shared deterministic graph-propagation & node-fingerprinting engine.
 *
 * Powers both Document Studio reverse-sync (flagging anchored prose sections
 * when upstream canvas objects change, without AI judgment) and future
 * object-level feedback propagation. Pure and free of `src/editor` imports so
 * `src/data` maintains strict one-way layering.
 */

import { nodeTypeLabel, orient } from './model';
import type { RelationId } from './model';
import type { Canvas, Node, UUID } from './types';

export interface RegionNodeSnapshot {
  readonly fingerprint: string;
  readonly updatedAt: string;
}

export interface PropagationRegionInput {
  readonly id: string;
  readonly sectionId?: string | undefined;
  readonly headingBlockId: string;
  readonly sourceNodeIds: readonly UUID[];
  readonly sourceLibraryEntryIds?: readonly string[] | undefined;
  readonly nodeSnapshots: Readonly<Record<string, RegionNodeSnapshot>>;
  readonly proseBaselineHash: string;
  readonly ownership: 'generated' | 'researcher-owned';
}

export interface AffectedGraphObject {
  readonly nodeId: UUID;
  readonly distance: number;
  readonly rootChangedId: UUID;
  readonly viaNodeId: UUID;
  readonly relationType: RelationId;
  readonly reason: string;
}

export type RegionSyncIssueKind = 'stale-upstream' | 'diverges-from-source' | 'missing-target';

export interface RegionSyncIssue {
  readonly regionId: string;
  readonly sectionId?: string | undefined;
  readonly headingBlockId: string;
  readonly kind: RegionSyncIssueKind;
  readonly changedNodeIds: readonly UUID[];
  readonly missingIds: readonly string[];
  readonly summary: string;
}

/** Fast deterministic 64-bit FNV-1a hex hash (pure JS). */
export function stableFingerprintHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function canonicalValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalValue(rec[k])}`).join(',')}}`;
}

/**
 * Deterministic semantic fingerprint of a canvas node.
 *
 * Hashes `type`, trimmed `title`, trimmed `body`, per-type `fields`, and
 * `source` citation metadata. Deliberately excludes `position`, `collapsed`,
 * `updatedAt`, and UI state so dragging or collapsing cards on the canvas never
 * produces false staleness warnings on anchored document sections.
 */
export function nodeFingerprint(
  node: Pick<Node, 'type' | 'title' | 'body' | 'fields'> & { readonly source?: Node['source'] },
): string {
  const payload = [
    node.type,
    node.title.trim(),
    node.body.trim(),
    canonicalValue(node.fields ?? {}),
    canonicalValue(node.source ?? null),
  ].join('\n---\n');
  return stableFingerprintHash(payload);
}

/** Record current semantic fingerprints for a set of canvas node IDs. */
export function buildNodeSnapshots(
  canvas: Canvas,
  nodeIds: readonly UUID[],
): Record<string, RegionNodeSnapshot> {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const out: Record<string, RegionNodeSnapshot> = {};
  for (const id of nodeIds) {
    const node = byId.get(id);
    if (!node) continue;
    out[id] = { fingerprint: nodeFingerprint(node), updatedAt: node.updatedAt };
  }
  return out;
}

/**
 * Relations where changing the semantic `object` affects the semantic `subject`
 * (e.g. `research-question --addresses--> objective`: changing the objective
 * affects the research question and any instrument item addressing it).
 */
const OBJECT_TO_SUBJECT_RELATIONS = new Set<RelationId>([
  'addresses',
  'refines',
  'involves',
  'measures',
  'derived-from',
  'extracted-from',
  'safeguards',
]);

/**
 * Relations where changing the semantic `subject` affects the semantic `object`
 * (e.g. `approach --uses-design--> design`, `finding --supports--> conclusion`).
 */
const SUBJECT_TO_OBJECT_RELATIONS = new Set<RelationId>([
  'answers',
  'supports',
  'contradicts',
  'notes-limitation',
  'uses-design',
  'samples',
  'uses-sample',
  'collects-with',
  'contains-item',
  'analyzes-with',
  'assigns',
  'applies-treatment',
  'precedes',
]);

/** Symmetric semantic relations where either side changing affects the other. */
const SYMMETRIC_IMPACT_RELATIONS = new Set<RelationId>(['consistent-with', 'conflicts-with']);

function downstreamStepsFromEdge(
  canvas: Canvas,
  byId: ReadonlyMap<UUID, Node>,
): Map<UUID, Array<{ readonly targetId: UUID; readonly relationType: RelationId }>> {
  const typeOf = (id: UUID) => byId.get(id)?.type;
  const adj = new Map<UUID, Array<{ readonly targetId: UUID; readonly relationType: RelationId }>>();
  const push = (from: UUID, to: UUID, relationType: RelationId): void => {
    if (from === to) return;
    const list = adj.get(from) ?? [];
    if (!list.some((x) => x.targetId === to && x.relationType === relationType)) {
      adj.set(from, [...list, { targetId: to, relationType }]);
    }
  };

  for (const edge of canvas.edges) {
    if (edge.relationType === 'related-to') continue;
    const oriented = orient(edge, typeOf);
    if (!oriented) continue;
    const { subject, object } = oriented;
    if (OBJECT_TO_SUBJECT_RELATIONS.has(edge.relationType)) {
      push(object, subject, edge.relationType);
    }
    if (SUBJECT_TO_OBJECT_RELATIONS.has(edge.relationType)) {
      push(subject, object, edge.relationType);
    }
    if (SYMMETRIC_IMPACT_RELATIONS.has(edge.relationType) || (subject !== object && edge.relationType === 'contradicts' && byId.get(subject)?.type === byId.get(object)?.type)) {
      push(subject, object, edge.relationType);
      push(object, subject, edge.relationType);
    }
  }
  return adj;
}

/**
 * Deterministic transitive query returning all research objects downstream of
 * `changedNodeIds` along typed dependency edges, ordered by hop distance.
 */
export function affectedDownstream(
  canvas: Canvas,
  changedNodeIds: readonly UUID[],
  maxDepth = 5,
): AffectedGraphObject[] {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const adj = downstreamStepsFromEdge(canvas, byId);
  const visited = new Set<UUID>(changedNodeIds);
  const results: AffectedGraphObject[] = [];
  const queue: Array<{ id: UUID; rootId: UUID; distance: number }> = [];

  for (const id of changedNodeIds) {
    if (byId.has(id)) queue.push({ id, rootId: id, distance: 0 });
  }

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    if (current.distance >= maxDepth) continue;
    for (const step of adj.get(current.id) ?? []) {
      if (visited.has(step.targetId)) continue;
      const targetNode = byId.get(step.targetId);
      const viaNode = byId.get(current.id);
      if (!targetNode || !viaNode) continue;
      visited.add(step.targetId);
      const nextDist = current.distance + 1;
      const viaTitle = viaNode.title.trim() || 'Untitled';
      const reason = `Depends on ${nodeTypeLabel(viaNode.type)} “${viaTitle}” (${step.relationType})`;
      results.push({
        nodeId: step.targetId,
        distance: nextDist,
        rootChangedId: current.rootId,
        viaNodeId: current.id,
        relationType: step.relationType,
        reason,
      });
      queue.push({ id: step.targetId, rootId: current.rootId, distance: nextDist });
    }
  }

  return results;
}

/**
 * Deterministically evaluate sync issues for a list of anchored document
 * regions against the current `Canvas` and accepted Evidence Library entries.
 *
 * Free prose (blocks not listed in `regions`) is never passed here and never
 * flagged.
 */
export function evaluateRegionSync(
  canvas: Canvas,
  regions: readonly PropagationRegionInput[],
  options: {
    readonly currentProseHashes?: Readonly<Record<string, string>>;
    readonly acceptedLibraryEntryIds?: ReadonlySet<string>;
  } = {},
): RegionSyncIssue[] {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const issues: RegionSyncIssue[] = [];

  // Precompute which canvas nodes have changed relative to ANY region snapshot,
  // plus per-region direct & transitive upstream impacts.
  for (const region of regions) {
    const missingNodes = region.sourceNodeIds.filter((id) => !byId.has(id));
    const missingEntries = options.acceptedLibraryEntryIds
      ? (region.sourceLibraryEntryIds ?? []).filter((id) => !options.acceptedLibraryEntryIds!.has(id))
      : [];
    const allMissing = [...missingNodes, ...missingEntries];

    if (allMissing.length > 0) {
      issues.push({
        regionId: region.id,
        ...(region.sectionId ? { sectionId: region.sectionId } : {}),
        headingBlockId: region.headingBlockId,
        kind: 'missing-target',
        changedNodeIds: [],
        missingIds: allMissing,
        summary:
          missingNodes.length > 0
            ? `${missingNodes.length} anchored canvas ${missingNodes.length === 1 ? 'object was' : 'objects were'} removed.`
            : `${missingEntries.length} cited library ${missingEntries.length === 1 ? 'source is' : 'sources are'} no longer included in this project.`,
      });
    }

    // Check direct snapshot mismatches on anchored nodes AND any upstream dependency
    // whose snapshot was recorded or that feeds an anchored node.
    const changedDirect: UUID[] = [];
    for (const [snapId, snap] of Object.entries(region.nodeSnapshots)) {
      const node = byId.get(snapId);
      if (node && nodeFingerprint(node) !== snap.fingerprint) {
        changedDirect.push(snapId);
      }
    }

    // Also check if any changed node on the canvas (compared to region.nodeSnapshots)
    // transitively impacts any of region.sourceNodeIds.
    const changedSet = new Set<UUID>(changedDirect);
    if (changedDirect.length > 0) {
      const downstream = affectedDownstream(canvas, changedDirect, 4);
      const regionTargets = new Set(region.sourceNodeIds);
      for (const d of downstream) {
        if (regionTargets.has(d.nodeId)) changedSet.add(d.rootChangedId);
      }
    }

    if (changedSet.size > 0) {
      const names = [...changedSet]
        .slice(0, 2)
        .map((id) => {
          const n = byId.get(id);
          return n ? `${nodeTypeLabel(n.type)} “${n.title.trim() || 'Untitled'}”` : id;
        });
      const extra = changedSet.size > 2 ? ` +${changedSet.size - 2} more` : '';
      issues.push({
        regionId: region.id,
        ...(region.sectionId ? { sectionId: region.sectionId } : {}),
        headingBlockId: region.headingBlockId,
        kind: 'stale-upstream',
        changedNodeIds: [...changedSet],
        missingIds: [],
        summary: `Updated on canvas: ${names.join(', ')}${extra}. Review or regenerate this section.`,
      });
    }

    const currentHash = options.currentProseHashes?.[region.id];
    if (
      region.ownership === 'researcher-owned' &&
      currentHash !== undefined &&
      currentHash !== region.proseBaselineHash
    ) {
      issues.push({
        regionId: region.id,
        ...(region.sectionId ? { sectionId: region.sectionId } : {}),
        headingBlockId: region.headingBlockId,
        kind: 'diverges-from-source',
        changedNodeIds: [],
        missingIds: [],
        summary: 'Edited in document (researcher-owned prose differs from initial canvas snapshot).',
      });
    }
  }

  return issues;
}
