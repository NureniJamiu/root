/**
 * Pure citation filter for `ai.observe` proposals (Requirements 17.5, 17.6;
 * design D8; Property 27).
 *
 * Keeps only cited Passage_Anchors that exactly match an anchor of an
 * `accepted` or `verified` Evidence_Item belonging to an `accepted`
 * Project_Inclusion in the current project. Any observation left with zero
 * surviving citations is dropped entirely, silently (no notice).
 *
 * Pure and runtime-agnostic (no Node or DOM APIs) so both the server
 * (`observeProject`) and the browser (`ObservationsPanel`) share one filter.
 */

import type { PassageAnchor } from '../../data/anchor';
import type { ReviewStatus } from '../evidence-record';
import type { InclusionStatus } from '../library-store';
import type { ObserveItem } from './contracts';

/** Maximum number of evidence passages sent to the model per `ai.observe` call (Requirement 18.6). */
export const OBSERVE_PASSAGES_MAX = 20;

/** Minimal Project_Inclusion slice needed to determine whether an entry is accepted in a project. */
export interface ObserveInclusionInput {
  readonly entryId: string;
  readonly status: InclusionStatus;
}

/** Minimal Evidence_Item slice needed to determine whether its anchor is citable by `ai.observe`. */
export interface ObserveEvidenceItemInput {
  readonly entryId: string;
  readonly reviewStatus: ReviewStatus;
  readonly anchor: PassageAnchor | null;
}

/** Project evidence state against which `ai.observe` citations are validated (Property 27). */
export interface ObserveEvidenceState {
  readonly inclusions: readonly ObserveInclusionInput[];
  readonly items: readonly ObserveEvidenceItemInput[];
}

/**
 * Canonical exact-match key for a Passage_Anchor over all six fields:
 * `libraryEntryId`, `version`, `page`, `start`, `end`, and `quote`.
 */
export function anchorKey(anchor: PassageAnchor): string {
  return JSON.stringify([
    anchor.libraryEntryId,
    anchor.version,
    anchor.page,
    anchor.start,
    anchor.end,
    anchor.quote,
  ]);
}

/**
 * Compute the set of valid Passage_Anchor keys for a project's evidence state:
 * anchors of `accepted` or `verified` Evidence_Items belonging to `accepted`
 * Project_Inclusions whose `anchor.libraryEntryId` matches the item's entry.
 */
export function validObservationAnchorKeys(evidenceState: ObserveEvidenceState): Set<string> {
  const acceptedEntries = new Set<string>();
  for (const inc of evidenceState.inclusions) {
    if (inc.status === 'accepted') acceptedEntries.add(inc.entryId);
  }

  const valid = new Set<string>();
  for (const item of evidenceState.items) {
    if (!acceptedEntries.has(item.entryId)) continue;
    if (item.reviewStatus !== 'accepted' && item.reviewStatus !== 'verified') continue;
    if (!item.anchor) continue;
    if (item.anchor.libraryEntryId !== item.entryId) continue;
    valid.add(anchorKey(item.anchor));
  }
  return valid;
}

/**
 * Remove any cited Passage_Anchor (and any proposed connector carrying an
 * invalid Passage_Anchor) that is not an anchor of an `accepted` or `verified`
 * Evidence_Item of an `accepted` Project_Inclusion in `evidenceState`, and
 * drop any observation left with zero surviving citations (Requirement 17.6,
 * Property 27).
 *
 * Pure: never mutates `observations` or `evidenceState`.
 */
export function dropUncitedObservations<T extends ObserveItem>(
  observations: readonly T[],
  evidenceState: ObserveEvidenceState,
): T[] {
  const validKeys = validObservationAnchorKeys(evidenceState);
  if (validKeys.size === 0) return [];

  const surviving: T[] = [];
  for (const obs of observations) {
    const citedAnchors = obs.citedAnchors.filter((anchor) => validKeys.has(anchorKey(anchor)));
    if (citedAnchors.length === 0) continue;

    if (obs.connectors !== undefined) {
      const connectors = obs.connectors.filter(
        (conn) => conn.anchor === undefined || validKeys.has(anchorKey(conn.anchor)),
      );
      surviving.push({ ...obs, citedAnchors, connectors });
    } else {
      surviving.push({ ...obs, citedAnchors });
    }
  }
  return surviving;
}
