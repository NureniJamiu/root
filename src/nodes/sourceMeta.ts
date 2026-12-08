/**
 * Pure formatting and matching helpers for `Source_Card` and `SourceCardInspector`.
 *
 * Kept separate from React components so both `NodeCard` and
 * `SourceCardInspector` (plus unit tests) share identical rules for reading
 * Publication_Metadata, labelling Content_State / Verification_Status /
 * Dimensions, and deciding whether an Evidence_Item is already placed on the
 * canvas (Requirements 6.5, 6.6, 13.1, 13.7, 13.8, 13.10).
 */

import type { Node } from '../data';
import type { DimensionId, DimensionState, EvidenceItem } from '../lib/evidence-record';
import type {
  ContentState,
  PublicationMetadata,
  VerificationStatus,
} from '../lib/library-store';

/** Read `node.fields.libraryEntryId` when present and non-empty. */
export function libraryEntryIdOf(node: Node): string | undefined {
  const raw = (node.fields as Record<string, unknown> | undefined)?.libraryEntryId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

/** Extract the publication title from `PublicationMetadata`, or `''` when absent. */
export function extractPublicationTitle(meta: PublicationMetadata | null | undefined): string {
  if (!meta) return '';
  const raw = meta.title;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Extract a displayable authors string from `PublicationMetadata`, or `''` when absent.
 * Handles `string[]` (standard), a single `string`, or author objects with `name`/`family`.
 */
export function extractPublicationAuthors(meta: PublicationMetadata | null | undefined): string {
  if (!meta) return '';
  const raw = meta.authors;
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) names.push(trimmed);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (typeof rec.name === 'string' && rec.name.trim()) {
        names.push(rec.name.trim());
      } else {
        const parts = [rec.given, rec.family]
          .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
          .map((p) => p.trim());
        if (parts.length > 0) names.push(parts.join(' '));
      }
    }
  }
  return names.join(', ');
}

/** Extract the publication year string from `PublicationMetadata`, or `''` when absent. */
export function extractPublicationYear(meta: PublicationMetadata | null | undefined): string {
  if (!meta) return '';
  const year = meta.year;
  if (typeof year === 'number' && Number.isFinite(year)) return String(Math.trunc(year));
  if (typeof year === 'string' && year.trim().length > 0) return year.trim();
  const date = meta.date;
  if (typeof date === 'string' && date.trim().length > 0) {
    const match = /\b(\d{4})\b/.exec(date);
    return match?.[1] ?? date.trim();
  }
  return '';
}

/**
 * Content_State label shown on a Source_Card.
 * Uses `"Reference only"` while `metadata-only` (Requirements 6.5, 6.6).
 */
export function sourceCardContentStateLabel(state: ContentState): string {
  switch (state) {
    case 'metadata-only':
      return 'Reference only';
    case 'full-text':
      return 'Full text';
    case 'processing':
      return 'Processing';
    case 'failed':
      return 'Failed';
  }
}

/** Human-readable label for a Library_Entry's Verification_Status. */
export function verificationStatusLabel(status: VerificationStatus): string {
  switch (status) {
    case 'verified':
      return 'Verified';
    case 'mismatch':
      return 'Mismatch';
    case 'unverified':
      return 'Unverified';
    case 'incomplete':
      return 'Incomplete';
    case 'pending':
      return 'Pending';
  }
}

/** Human-readable label for each of the eleven Dimension_Ids. */
const DIMENSION_LABELS: Readonly<Record<DimensionId, string>> = {
  publication: 'Publication',
  'research-problem': 'Research problem',
  objectives: 'Objectives',
  'theoretical-framework': 'Theoretical framework',
  methodology: 'Methodology',
  'population-sample': 'Population & sample',
  variables: 'Variables',
  'data-collection': 'Data collection',
  findings: 'Findings',
  limitations: 'Limitations',
  recommendations: 'Recommendations',
};

export function dimensionLabel(id: DimensionId): string {
  return DIMENSION_LABELS[id];
}

/** Human-readable label for a Dimension_State. */
export function dimensionStateLabel(state: DimensionState): string {
  switch (state) {
    case 'pending':
      return 'Pending';
    case 'found':
      return 'Found';
    case 'absent':
      return 'Absent';
    case 'not-extractable':
      return 'Not extractable';
    case 'not-applicable':
      return 'Not applicable';
  }
}

/**
 * Whether an Evidence_Item can be placed onto the canvas as an Evidence_Card
 * (`finding` / `variable`) or Interpretation_Card (`interpretation`).
 *
 * Only `accepted` or `verified` items in `findings`, `variables`, or with
 * `itemKind === 'interpretation'` are placeable in M1 (Requirements 13.3–13.5,
 * 13.10, decision E4).
 */
export function isPlaceableEvidenceItem(item: EvidenceItem): boolean {
  if (item.reviewStatus !== 'accepted' && item.reviewStatus !== 'verified') return false;
  if (item.anchor === null) return false;
  return (
    item.itemKind === 'interpretation' ||
    item.dimensionId === 'findings' ||
    item.dimensionId === 'variables'
  );
}

/**
 * Whether an Evidence_Item already has a corresponding Evidence_Card or
 * Interpretation_Card on the current canvas (Requirement 13.8, 13.12).
 *
 * Matches by the card's `Extracted_Provenance` Passage_Anchor (entryId,
 * version, page, start, end) and target card type (`interpretation` for
 * interpretation items, `variable` for variables, `finding` otherwise).
 */
export function isItemPlacedOnCanvas(item: EvidenceItem, nodes: readonly Node[]): boolean {
  if (item.anchor === null) return false;
  const expectedType =
    item.itemKind === 'interpretation'
      ? 'interpretation'
      : item.dimensionId === 'variables'
        ? 'variable'
        : 'finding';

  for (const node of nodes) {
    if (node.type !== expectedType) continue;
    if (node.provenance.origin !== 'extracted') continue;
    const a = node.provenance.anchor;
    if (
      a.libraryEntryId === item.anchor.libraryEntryId &&
      a.version === item.anchor.version &&
      a.page === item.anchor.page &&
      a.start === item.anchor.start &&
      a.end === item.anchor.end
    ) {
      return true;
    }
  }
  return false;
}
