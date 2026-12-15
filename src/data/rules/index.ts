/**
 * The rule engine (M0 plan D8): one set of deterministic checks, run by the
 * cards and inspector in the browser and by the gap check on the server, so
 * both report the same issues for the same graph.
 *
 * Results are cached per graph (canvases are immutable), so every card can
 * ask for its own issues without the work repeating.
 */

import { OBSERVATION_ONLY_RULES } from '../model/rules';
import type { GraphView, Issue, LibraryGraphView, Rule } from '../model/rules';
import type { UUID } from '../types';
import { conclusionOpenQuestion, conclusionUnbacked, findingDangling } from './evidence';
import {
  anchorUnresolved,
  evidenceEdgeUnanchored,
  findingUnsourced,
  interpretationUnderived,
  objectiveWithoutEvidence,
  sourceUnresolved,
  themeWithoutEvidence,
} from './evidenceM1';
import { hypothesisWithoutVariable, objectiveOffProblem, objectiveWithoutRq, rqWithoutObjective } from './framing';
import {
  conclusionIgnoresConflict,
  findingUncompared,
  hypothesisUntested,
} from './interpretation';
import {
  experimentalMissingControl,
  instrumentItemUnlinked,
  instrumentWithoutItems,
  methodologyAnalysisMismatch,
  methodologyApproachDesignMismatch,
  methodologyDesignInstrumentMismatch,
  objectiveWithoutInstrumentItem,
} from './methodology';
import { relationInvalid } from './relations';

/** Every rule, in the order their issues are listed. */
export const RULES: readonly Rule[] = [
  conclusionUnbacked,
  conclusionOpenQuestion,
  findingDangling,
  rqWithoutObjective,
  objectiveWithoutRq,
  objectiveOffProblem,
  hypothesisWithoutVariable,
  relationInvalid,
  evidenceEdgeUnanchored,
  sourceUnresolved,
  anchorUnresolved,
  interpretationUnderived,
  themeWithoutEvidence,
  findingUnsourced,
  objectiveWithoutEvidence,
  methodologyApproachDesignMismatch,
  methodologyDesignInstrumentMismatch,
  methodologyAnalysisMismatch,
  instrumentItemUnlinked,
  objectiveWithoutInstrumentItem,
  instrumentWithoutItems,
  experimentalMissingControl,
  findingUncompared,
  hypothesisUntested,
  conclusionIgnoresConflict,
];

const NONE: readonly Issue[] = [];
const results = new WeakMap<GraphView, readonly Issue[]>();
const grouped = new WeakMap<GraphView, ReadonlyMap<UUID, readonly Issue[]>>();
const groupedByEdge = new WeakMap<GraphView, ReadonlyMap<UUID, readonly Issue[]>>();
const badgeGrouped = new WeakMap<GraphView, ReadonlyMap<UUID, readonly Issue[]>>();
const badgeGroupedByEdge = new WeakMap<GraphView, ReadonlyMap<UUID, readonly Issue[]>>();
const withLibraryCache = new WeakMap<GraphView, WeakMap<LibraryGraphView, GraphView>>();

/**
 * Attach `library` to `g` while preserving referential stability for the
 * WeakMap caches in `runRules`/`issuesByNode`/`issuesByEdge`. When `library`
 * is absent, returns `g` unchanged.
 */
export function graphWithLibrary(g: GraphView, library?: LibraryGraphView): GraphView {
  if (library === undefined) return g;
  let byLib = withLibraryCache.get(g);
  if (!byLib) {
    byLib = new WeakMap<LibraryGraphView, GraphView>();
    withLibraryCache.set(g, byLib);
  }
  const cached = byLib.get(library);
  if (cached) return cached;
  const next: GraphView = { nodes: g.nodes, edges: g.edges, library };
  byLib.set(library, next);
  return next;
}

/** Whether an issue belongs on a connector badge rather than a card badge. */
function isEdgeOnlyBadgeIssue(issue: Issue): boolean {
  if (issue.edgeIds.length === 0) return false;
  return issue.ruleId === 'evidence-edge-unanchored' || issue.ruleId === 'anchor-unresolved';
}

/** Every issue on the graph, rule by rule. */
export function runRules(g: GraphView): readonly Issue[] {
  const cached = results.get(g);
  if (cached) return cached;
  const issues = RULES.flatMap((rule) => rule.run(g));
  results.set(g, issues);
  return issues;
}

/**
 * Each card's issues, keyed by the card an issue is about (its first node
 * id), in canvas order. Cards with none are left out.
 */
export function issuesByNode(g: GraphView): ReadonlyMap<UUID, readonly Issue[]> {
  const cached = grouped.get(g);
  if (cached) return cached;
  const bySubject = new Map<UUID, Issue[]>();
  for (const issue of runRules(g)) {
    const subject = issue.nodeIds[0];
    if (subject === undefined) continue;
    (bySubject.get(subject) ?? bySubject.set(subject, []).get(subject)!).push(issue);
  }
  const ordered = new Map<UUID, readonly Issue[]>();
  for (const n of g.nodes) {
    const list = bySubject.get(n.id);
    if (list) ordered.set(n.id, list);
  }
  grouped.set(g, ordered);
  return ordered;
}

/** One card's issues; empty when it has none. */
export function issuesFor(g: GraphView, id: UUID): readonly Issue[] {
  return issuesByNode(g).get(id) ?? NONE;
}

/**
 * Each connector's issues, keyed by edge id, in canvas edge order.
 * Connectors with none are left out.
 */
export function issuesByEdge(g: GraphView): ReadonlyMap<UUID, readonly Issue[]> {
  const cached = groupedByEdge.get(g);
  if (cached) return cached;
  const byEdge = new Map<UUID, Issue[]>();
  for (const issue of runRules(g)) {
    for (const edgeId of issue.edgeIds) {
      (byEdge.get(edgeId) ?? byEdge.set(edgeId, []).get(edgeId)!).push(issue);
    }
  }
  const ordered = new Map<UUID, readonly Issue[]>();
  for (const e of g.edges) {
    if (e.id === undefined) continue;
    const list = byEdge.get(e.id);
    if (list) ordered.set(e.id, list);
  }
  groupedByEdge.set(g, ordered);
  return ordered;
}

/** One connector's issues; empty when it has none. */
export function issuesForEdge(g: GraphView, id: UUID): readonly Issue[] {
  return issuesByEdge(g).get(id) ?? NONE;
}

/**
 * Card badge issues: filters out `OBSERVATION_ONLY_RULES` (Requirement 14.9)
 * and connector-only M1 issues (`evidence-edge-unanchored`, edge
 * `anchor-unresolved`) which render as connector badges instead.
 */
export function badgeIssuesByNode(g: GraphView): ReadonlyMap<UUID, readonly Issue[]> {
  const cached = badgeGrouped.get(g);
  if (cached) return cached;
  const ordered = new Map<UUID, readonly Issue[]>();
  for (const [nodeId, list] of issuesByNode(g)) {
    const filtered = list.filter((i) => !OBSERVATION_ONLY_RULES.has(i.ruleId) && !isEdgeOnlyBadgeIssue(i));
    if (filtered.length > 0) ordered.set(nodeId, filtered);
  }
  badgeGrouped.set(g, ordered);
  return ordered;
}

/** One card's badge-eligible issues; empty when it has none. */
export function badgeIssuesFor(g: GraphView, id: UUID): readonly Issue[] {
  return badgeIssuesByNode(g).get(id) ?? NONE;
}

/**
 * Connector badge issues: filters out `OBSERVATION_ONLY_RULES` (Requirement 14.9).
 */
export function badgeIssuesByEdge(g: GraphView): ReadonlyMap<UUID, readonly Issue[]> {
  const cached = badgeGroupedByEdge.get(g);
  if (cached) return cached;
  const ordered = new Map<UUID, readonly Issue[]>();
  for (const [edgeId, list] of issuesByEdge(g)) {
    const filtered = list.filter((i) => !OBSERVATION_ONLY_RULES.has(i.ruleId));
    if (filtered.length > 0) ordered.set(edgeId, filtered);
  }
  badgeGroupedByEdge.set(g, ordered);
  return ordered;
}

/** One connector's badge-eligible issues; empty when it has none. */
export function badgeIssuesForEdge(g: GraphView, id: UUID): readonly Issue[] {
  return badgeIssuesByEdge(g).get(id) ?? NONE;
}
