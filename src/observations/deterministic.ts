/**
 * Pure deterministic Observation builders and dismissal filtering for the
 * Observations_Panel (Requirements 14.9, 14.14, 17.2, 17.3, 17.4, 17.10).
 *
 * Produces:
 *   1. Rule_Engine issues (including the two `OBSERVATION_ONLY_RULES`:
 *      `finding-unsourced` and `objective-without-evidence`).
 *   2. Contradiction entries for every `contradicts` connector on the canvas,
 *      listing both card titles and every Passage_Anchor carried by the
 *      connector and the two cards (Req 17.4).
 *   3. Incomplete-citation entries for every Library_Entry with an `accepted`
 *      Project_Inclusion in the current project and
 *      `verificationStatus === 'incomplete'`, naming its missing
 *      Required_Citation_Fields (Req 14.14).
 */

import type { PassageAnchor } from '../data/anchor';
import { OBSERVATION_ONLY_RULES, RULE_META } from '../data/model/rules';
import type { DeterministicSeverity, Issue, LibraryGraphView, RuleId } from '../data/model/rules';
import type { StageId } from '../data/model/stages';
import { stageForNodeIds } from '../data/readiness';
import { graphWithLibrary, runRules } from '../data/rules';
import type { Canvas, Edge, Node, UUID } from '../data/types';
import type { LibraryEntrySummary, ProjectInclusion, PublicationMetadata } from '../library/api';
import { buildLibraryGraphView } from '../library/useLibraryStore';
import type { LibraryState } from '../library/useLibraryStore';
import type { RequiredCitationField } from '../lib/metadata-verifier';

export type DeterministicObservationKind = 'rule' | 'contradiction' | 'conflict' | 'incomplete-citation';

/** One Passage_Anchor surfaced on a contradiction entry (Req 17.4). */
export interface ContradictionAnchor {
  readonly label: string;
  readonly anchor: PassageAnchor;
}

export interface DeterministicObservation {
  readonly key: string;
  readonly fingerprint: string;
  readonly kind: DeterministicObservationKind;
  readonly severity: DeterministicSeverity;
  readonly stage: StageId;
  readonly ruleId?: RuleId;
  readonly ruleVersion?: number;
  readonly observationOnly?: boolean;
  readonly title: string;
  readonly description: string;
  readonly nodeIds: readonly UUID[];
  readonly edgeIds: readonly UUID[];
  readonly entryIds: readonly string[];
  /** Titles of the cards involved (both titles for contradictions). */
  readonly cardTitles?: readonly string[];
  /** Passage_Anchors carried by a contradiction's connector or cards (Req 17.4). */
  readonly anchors?: readonly ContradictionAnchor[];
  /** Missing Required_Citation_Fields for `incomplete-citation` entries (Req 14.14). */
  readonly missingFields?: readonly RequiredCitationField[];
}

/** Minimal library state slice needed to build deterministic observations. */
export type ObservationsLibraryInput = Pick<
  LibraryState,
  'entries' | 'inclusionsByProject' | 'activeProjectId' | 'entryVersions' | 'loaded'
> & {
  readonly libraryGraphView?: LibraryGraphView | undefined;
};

const FIELD_LABELS: Record<RequiredCitationField, string> = {
  title: 'title',
  authors: 'authors',
  year: 'year',
  container: 'container',
};

/**
 * Compute a compact, deterministic fingerprint string (always well under the
 * server's 1,000-char limit) from a canonical payload string.
 */
export function hashFingerprint(payload: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i += 1) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `fp:v1:${hex1}${hex2}`;
}

/**
 * Return the Required_Citation_Fields (`title`, `authors`, `year`, `container`)
 * that are missing or empty in `metadata` (Req 7.5, 14.14).
 */
export function missingRequiredCitationFields(metadata: PublicationMetadata): RequiredCitationField[] {
  const missing: RequiredCitationField[] = [];

  if (typeof metadata.title !== 'string' || metadata.title.trim() === '') {
    missing.push('title');
  }

  const authors = Array.isArray(metadata.authors)
    ? metadata.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
    : [];
  if (authors.length === 0) {
    missing.push('authors');
  }

  const hasYear =
    (typeof metadata.year === 'number' && Number.isFinite(metadata.year)) ||
    (typeof metadata.year === 'string' && /^\d{4}/.test(metadata.year.trim()));
  if (!hasYear) {
    missing.push('year');
  }

  if (typeof metadata.container !== 'string' || metadata.container.trim() === '') {
    missing.push('container');
  }

  return missing;
}

function nodeDisplayTitle(node: Node | undefined): string {
  const trimmed = node?.title.trim() ?? '';
  return trimmed.length > 0 ? trimmed : 'Untitled idea';
}

function entryDisplayTitle(entry: LibraryEntrySummary): string {
  const raw = entry.metadata.title;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : 'Untitled source';
}

function serializeNodeForFingerprint(node: Node, incidentEdges: readonly Edge[]): unknown {
  return {
    id: node.id,
    type: node.type,
    title: node.title,
    body: node.body,
    fields: node.fields,
    source: node.source ?? null,
    provenance: node.provenance,
    edges: incidentEdges
      .map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        relationType: e.relationType,
        anchor: e.anchor ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function serializeEdgeForFingerprint(edge: Edge): unknown {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    relationType: edge.relationType,
    anchor: edge.anchor ?? null,
  };
}

function buildRuleObservation(
  issue: Issue,
  nodeById: ReadonlyMap<UUID, Node>,
  edgeById: ReadonlyMap<UUID, Edge>,
  edgesByNode: ReadonlyMap<UUID, readonly Edge[]>,
): DeterministicObservation {
  const key = `rule:${issue.ruleId}:${issue.nodeIds.join(',')}:${issue.edgeIds.join(',')}`;
  const cardTitles = issue.nodeIds
    .map((id) => nodeById.get(id))
    .filter((n): n is Node => n !== undefined)
    .map((n) => nodeDisplayTitle(n));

  const payload = JSON.stringify({
    kind: 'rule',
    ruleId: issue.ruleId,
    ruleVersion: issue.ruleVersion,
    label: issue.label,
    hint: issue.hint,
    nodes: issue.nodeIds.map((id) => {
      const node = nodeById.get(id);
      return node ? serializeNodeForFingerprint(node, edgesByNode.get(id) ?? []) : { id, missing: true };
    }),
    edges: issue.edgeIds.map((id) => {
      const edge = edgeById.get(id);
      return edge ? serializeEdgeForFingerprint(edge) : { id, missing: true };
    }),
  });

  const subjectTitle = cardTitles[0];
  const title = subjectTitle ? `${issue.label}: ${subjectTitle}` : issue.label;
  const meta = RULE_META[issue.ruleId];

  return {
    key,
    fingerprint: hashFingerprint(payload),
    kind: 'rule',
    severity: meta.severity,
    stage: stageForNodeIds(issue.nodeIds, nodeById, meta.stage),
    ruleId: issue.ruleId,
    ruleVersion: issue.ruleVersion,
    observationOnly: OBSERVATION_ONLY_RULES.has(issue.ruleId),
    title,
    description: issue.hint,
    nodeIds: [...issue.nodeIds],
    edgeIds: [...issue.edgeIds],
    entryIds: [],
    ...(cardTitles.length > 0 ? { cardTitles } : {}),
  };
}

function buildContradictionObservations(
  canvas: Canvas,
  nodeById: ReadonlyMap<UUID, Node>,
): DeterministicObservation[] {
  const out: DeterministicObservation[] = [];

  for (const edge of canvas.edges) {
    const isContradiction = edge.relationType === 'contradicts';
    const isConflict = edge.relationType === 'conflicts-with';
    if (!isContradiction && !isConflict) continue;
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    if (!sourceNode || !targetNode) continue;

    const titleA = nodeDisplayTitle(sourceNode);
    const titleB = nodeDisplayTitle(targetNode);

    const anchors: ContradictionAnchor[] = [];
    if (edge.anchor) {
      anchors.push({ label: 'Connector passage', anchor: edge.anchor });
    }
    if (sourceNode.provenance.origin === 'extracted') {
      anchors.push({ label: titleA, anchor: sourceNode.provenance.anchor });
    }
    if (targetNode.provenance.origin === 'extracted') {
      anchors.push({ label: titleB, anchor: targetNode.provenance.anchor });
    }

    const kind: DeterministicObservationKind = isConflict ? 'conflict' : 'contradiction';
    const key = `${kind}:${edge.id}`;
    const payload = JSON.stringify({
      kind,
      edge: serializeEdgeForFingerprint(edge),
      source: {
        id: sourceNode.id,
        type: sourceNode.type,
        title: sourceNode.title,
        body: sourceNode.body,
        provenance: sourceNode.provenance,
      },
      target: {
        id: targetNode.id,
        type: targetNode.type,
        title: targetNode.title,
        body: targetNode.body,
        provenance: targetNode.provenance,
      },
    });

    out.push({
      key,
      fingerprint: hashFingerprint(payload),
      kind,
      severity: 'needs-human-judgment',
      stage: isConflict ? 'interpretation' : stageForNodeIds([sourceNode.id, targetNode.id], nodeById, 'literature'),
      title: isConflict ? `Literature conflict: ${titleA} ↔ ${titleB}` : `Contradiction: ${titleA} ↔ ${titleB}`,
      description: isConflict ? `“${titleA}” conflicts with “${titleB}”.` : `“${titleA}” contradicts “${titleB}”.`,
      nodeIds: [sourceNode.id, targetNode.id],
      edgeIds: [edge.id],
      entryIds: [],
      cardTitles: [titleA, titleB],
      anchors,
    });
  }

  return out;
}

function buildIncompleteCitationObservations(
  libraryState: ObservationsLibraryInput | undefined,
  projectId?: string | null,
): DeterministicObservation[] {
  if (!libraryState) return [];
  const pid = projectId !== undefined ? projectId : libraryState.activeProjectId;
  if (!pid) return [];

  const inclusions: readonly ProjectInclusion[] = libraryState.inclusionsByProject[pid] ?? [];
  const acceptedEntryIds = new Set<string>();
  for (const inc of inclusions) {
    if (inc.status === 'accepted') acceptedEntryIds.add(inc.entryId);
  }
  if (acceptedEntryIds.size === 0) return [];

  const out: DeterministicObservation[] = [];
  for (const entry of libraryState.entries) {
    if (!acceptedEntryIds.has(entry.id)) continue;
    // Requirement 14.14: list only entries whose Verification_Status is `incomplete`.
    if (entry.verificationStatus !== 'incomplete') continue;

    const missing = missingRequiredCitationFields(entry.metadata);
    const title = entryDisplayTitle(entry);
    const missingNames = missing.map((f) => FIELD_LABELS[f]);
    const description =
      missingNames.length > 0
        ? `Missing required citation fields: ${missingNames.join(', ')}.`
        : 'Required citation metadata is incomplete.';

    const key = `incomplete-citation:${entry.id}`;
    const payload = JSON.stringify({
      kind: 'incomplete-citation',
      entryId: entry.id,
      verificationStatus: entry.verificationStatus,
      missing,
      metadata: {
        title: entry.metadata.title ?? null,
        authors: entry.metadata.authors ?? null,
        year: entry.metadata.year ?? null,
        container: entry.metadata.container ?? null,
      },
      updatedAt: entry.updatedAt,
    });

    out.push({
      key,
      fingerprint: hashFingerprint(payload),
      kind: 'incomplete-citation',
      severity: 'error',
      stage: 'literature',
      title: `Incomplete citation: ${title}`,
      description,
      nodeIds: [],
      edgeIds: [],
      entryIds: [entry.id],
      missingFields: missing,
    });
  }

  return out;
}

/**
 * Build all deterministic Observations for a project from its canvas and
 * library state (Requirements 14.9, 14.14, 17.3, 17.4).
 */
export function buildDeterministicObservations(
  canvas: Canvas,
  libraryState?: ObservationsLibraryInput,
  projectId?: string | null,
): DeterministicObservation[] {
  const nodeById = new Map<UUID, Node>(canvas.nodes.map((n) => [n.id, n]));
  const edgeById = new Map<UUID, Edge>(canvas.edges.map((e) => [e.id, e]));
  const edgesByNode = new Map<UUID, Edge[]>();
  for (const edge of canvas.edges) {
    const srcList = edgesByNode.get(edge.source) ?? [];
    srcList.push(edge);
    edgesByNode.set(edge.source, srcList);
    if (edge.target !== edge.source) {
      const tgtList = edgesByNode.get(edge.target) ?? [];
      tgtList.push(edge);
      edgesByNode.set(edge.target, tgtList);
    }
  }

  const libraryGraphView =
    libraryState !== undefined
      ? projectId !== undefined && projectId !== libraryState.activeProjectId
        ? buildLibraryGraphView(libraryState, projectId)
        : (libraryState.libraryGraphView ?? buildLibraryGraphView(libraryState, projectId))
      : undefined;

  const graph = graphWithLibrary(canvas, libraryGraphView);
  const issues = runRules(graph);

  const ruleObservations = issues.map((issue) =>
    buildRuleObservation(issue, nodeById, edgeById, edgesByNode),
  );
  const contradictions = buildContradictionObservations(canvas, nodeById);
  const incompleteCitations = buildIncompleteCitationObservations(libraryState, projectId);

  return [...ruleObservations, ...contradictions, ...incompleteCitations];
}

/**
 * Filter out dismissed Observations whose `key` is recorded in `dismissedMap`
 * with the exact same `fingerprint`. When the `fingerprint` changes (or the
 * key is absent), the Observation is returned (Requirement 17.10).
 */
export function filterActiveObservations<
  T extends { readonly key: string; readonly fingerprint: string },
>(
  observations: readonly T[],
  dismissedMap: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): T[] {
  const isMap = dismissedMap instanceof Map;
  return observations.filter((obs) => {
    const dismissedFp = isMap
      ? dismissedMap.get(obs.key)
      : (dismissedMap as Readonly<Record<string, string>>)[obs.key];
    return dismissedFp !== obs.fingerprint;
  });
}
