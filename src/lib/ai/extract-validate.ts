/**
 * Pure validator for `ai.extract` structured output (design D8, task 12.2).
 *
 * Enforces every deterministic anti-fabrication and preservation rule before
 * proposed Evidence_Items or Dimension_States reach the Library_Store:
 *
 * 1. Single-entry & highest-version anchor validation (Requirements 11.6, 11.13):
 *    Every item's anchor is bound to `entryId`, must name `paperText.version`
 *    (the entry's highest Paper_Text version), and must pass `resolveAnchor`.
 * 2. Duplicate suppression (Requirement 12.10):
 *    Any proposal matching `(text, version, page, start, end)` of an existing
 *    Evidence_Item of any Review_Status — or an earlier surviving item in the
 *    same batch — is discarded.
 * 3. Interpretation rooting (Requirement 11.7):
 *    `stated` items are validated first. An `interpretation` item survives only
 *    when `derivesFrom` resolves to at least one stored, non-rejected `stated`
 *    item of the same entry or a surviving `stated` item from this batch.
 * 4. Dimension_State protection (Requirements 11.16, 11.17, 12.9):
 *    `publication` is never modified; Researcher-set Dimension_States are never
 *    overwritten; proposed `absent`/`not-extractable`/`not-applicable` states
 *    are ignored when the Dimension already holds items or has surviving new
 *    items; Dimensions with surviving new items (not Researcher-set) move to
 *    `found`.
 *
 * Pure, deterministic (with injectable `nextId`), and runtime-agnostic (no Node
 * or DOM APIs).
 */

import { resolveAnchor } from '../../data/anchor';
import type { AnchorFailure, PassageAnchor, ResolvableText } from '../../data/anchor';
import {
  ANCHORED_DIMENSION_IDS,
  DIMENSION_REASON_MAX,
  dimensionOf,
  isMetadataOnlyDimension,
} from '../evidence-record';
import type {
  Confidence,
  DimensionId,
  DimensionState,
  EvidenceRecord,
  ItemKind,
} from '../evidence-record';
import type { ExtractItem, ExtractOutput } from './contracts';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The Paper_Text slice the validator needs: the entry's highest version number
 * plus the `ResolvableText` body and blocks for `resolveAnchor`. Structurally
 * satisfied by `PaperTextVersion` from `library-store.ts`.
 */
export interface ExtractablePaperText extends ResolvableText {
  /** The Library_Entry's highest-numbered Paper_Text version. */
  readonly version: number;
}

/** Context supplied to {@link validateExtractOutput}. */
export interface ValidateExtractContext {
  /** The single Library_Entry id being extracted (Requirement 11.13). */
  readonly entryId: string;
  /** The entry's highest-numbered Paper_Text version (Requirement 11.6). */
  readonly paperText: ExtractablePaperText;
  /** The entry's existing Evidence_Record before this extraction run. */
  readonly existingRecord: EvidenceRecord;
  /**
   * Optional ID generator for newly surviving items (defaults to
   * `globalThis.crypto.randomUUID()`). Injecting a deterministic generator lets
   * tests assert exact `derivesFrom` resolution.
   */
  readonly nextId?: () => string;
}

/** A proposed Evidence_Item that survived validation and is ready to store as `candidate`. */
export interface ValidatedExtractItem {
  /** Assigned UUID for this item (also referenced by surviving `interpretation` items in this batch). */
  readonly id: string;
  readonly entryId: string;
  readonly dimensionId: DimensionId;
  readonly text: string;
  readonly itemKind: ItemKind;
  readonly confidence: Confidence;
  /** Present only for the `variables` Dimension when provided. */
  readonly variableRole?: string;
  /** Present only for `interpretation` items; contains only valid, non-rejected `stated` item ids. */
  readonly derivesFrom?: readonly string[];
  /** Full Passage_Anchor pinned to `entryId` and the highest Paper_Text version. */
  readonly anchor: PassageAnchor;
}

/** Why a proposed Evidence_Item was discarded. */
export type ExtractDiscardReason =
  | 'publication-dimension'
  | 'empty-text'
  | 'wrong-version'
  | 'anchor-invalid'
  | 'duplicate'
  | 'unrooted-interpretation';

/** A discarded item record for diagnostics and testing. */
export interface DiscardedExtractItem {
  readonly dimensionId: DimensionId;
  readonly item: ExtractItem;
  readonly reason: ExtractDiscardReason;
  /** Present when `reason === 'anchor-invalid'`. */
  readonly anchorFailure?: AnchorFailure;
}

/** An accepted Dimension_State update to apply to the Evidence_Record. */
export interface ValidatedDimensionState {
  readonly dimensionId: DimensionId;
  readonly state: Exclude<DimensionState, 'pending'>;
  readonly reason?: string;
}

/** Why a proposed Dimension_State was ignored. */
export type IgnoredStateReason =
  | 'publication-dimension'
  | 'researcher-set'
  | 'has-existing-items'
  | 'has-surviving-items'
  | 'invalid-proposed-state';

/** An ignored Dimension_State proposal for diagnostics and testing. */
export interface IgnoredDimensionState {
  readonly dimensionId: DimensionId;
  readonly proposedState: DimensionState;
  readonly reason: IgnoredStateReason;
}

/** Output of {@link validateExtractOutput}. */
export interface ValidateExtractResult {
  /** Surviving items ready to store with `reviewStatus: 'candidate'` and `ai.extract` provenance. */
  readonly survivingItems: readonly ValidatedExtractItem[];
  /** Accepted Dimension_State updates (never includes `publication` or Researcher-set Dimensions). */
  readonly dimensionStates: readonly ValidatedDimensionState[];
  /** Items discarded during validation, with reasons. */
  readonly discardedItems: readonly DiscardedExtractItem[];
  /** Proposed Dimension_States ignored during validation, with reasons. */
  readonly ignoredStates: readonly IgnoredDimensionState[];
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const NON_FOUND_PROPOSABLE_STATES = new Set<DimensionState>([
  'absent',
  'not-extractable',
  'not-applicable',
]);

/**
 * Canonical duplicate key per Requirement 12.10: text + Paper_Text version +
 * page number + start and end character offsets.
 */
function duplicateKey(
  text: string,
  anchor: Pick<PassageAnchor, 'version' | 'page' | 'start' | 'end'>,
): string {
  return `${text}\u0000${anchor.version}\u0000${anchor.page}\u0000${anchor.start}\u0000${anchor.end}`;
}

function defaultNextId(): string {
  return globalThis.crypto.randomUUID();
}

interface PendingCandidate {
  readonly dimensionId: DimensionId;
  readonly item: ExtractItem;
}

interface SeenItemMeta {
  readonly id: string;
  /** True when the item is a non-rejected `stated` item that interpretations may derive from. */
  readonly isValidStated: boolean;
}

interface ProposedDimState {
  readonly state: DimensionState;
  readonly reason: string | undefined;
}

/* -------------------------------------------------------------------------- */
/* Validator                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Validate raw structured output from `ai.extract` against a single
 * Library_Entry's highest Paper_Text version and existing Evidence_Record.
 *
 * Pure: never mutates `output`, `context.paperText`, or `context.existingRecord`.
 */
export function validateExtractOutput(
  output: ExtractOutput,
  context: ValidateExtractContext,
): ValidateExtractResult {
  const { entryId, paperText, existingRecord } = context;
  const nextId = context.nextId ?? defaultNextId;

  const survivingItems: ValidatedExtractItem[] = [];
  const discardedItems: DiscardedExtractItem[] = [];
  const dimensionStates: ValidatedDimensionState[] = [];
  const ignoredStates: IgnoredDimensionState[] = [];

  // Index existing items across the whole record for duplicate detection
  // (Requirement 12.10 — any Review_Status counts) and interpretation rooting
  // (Requirement 11.7 — only non-rejected `stated` items count).
  const existingStatedIds = new Set<string>();
  const seenKeys = new Map<string, SeenItemMeta>();

  for (const dim of existingRecord.dimensions) {
    for (const existing of dim.items) {
      const isValidStated = existing.itemKind === 'stated' && existing.reviewStatus !== 'rejected';
      if (isValidStated) {
        existingStatedIds.add(existing.id);
      }
      if (existing.anchor !== null) {
        const key = duplicateKey(existing.text, existing.anchor);
        const prev = seenKeys.get(key);
        // Prefer keeping a valid stated reference if multiple existing items share a key.
        if (!prev || (!prev.isValidStated && isValidStated)) {
          seenKeys.set(key, { id: existing.id, isValidStated });
        }
      }
    }
  }

  // Partition incoming items into `stated` and `interpretation` queues while
  // immediately discarding anything proposed for the metadata-only `publication`
  // Dimension. Also collect the first proposed state per anchored Dimension.
  const statedQueue: PendingCandidate[] = [];
  const interpretationQueue: PendingCandidate[] = [];
  const proposedStates = new Map<DimensionId, ProposedDimState>();

  for (const dimOutput of output.dimensions) {
    const { dimensionId } = dimOutput;

    if (isMetadataOnlyDimension(dimensionId)) {
      if (dimOutput.items) {
        for (const item of dimOutput.items) {
          discardedItems.push({ dimensionId, item, reason: 'publication-dimension' });
        }
      }
      if (dimOutput.state !== undefined) {
        ignoredStates.push({
          dimensionId,
          proposedState: dimOutput.state,
          reason: 'publication-dimension',
        });
      }
      continue;
    }

    if (dimOutput.state !== undefined && !proposedStates.has(dimensionId)) {
      proposedStates.set(dimensionId, {
        state: dimOutput.state,
        reason: dimOutput.reason,
      });
    }

    if (dimOutput.items) {
      for (const item of dimOutput.items) {
        if (item.itemKind === 'stated') {
          statedQueue.push({ dimensionId, item });
        } else {
          interpretationQueue.push({ dimensionId, item });
        }
      }
    }
  }

  // Surviving `stated` item ids and batch-local key -> UUID mapping for Pass 2.
  const survivingStatedIds = new Set<string>();
  const batchKeyToId = new Map<string, string>();
  const survivingCountByDim = new Map<DimensionId, number>();

  /** Validate text and anchor for a candidate item; returns full PassageAnchor or null (recording discard). */
  function validateTextAndAnchor(
    dimensionId: DimensionId,
    item: ExtractItem,
  ): PassageAnchor | null {
    if (item.text.trim().length === 0) {
      discardedItems.push({ dimensionId, item, reason: 'empty-text' });
      return null;
    }

    const anchor: PassageAnchor = {
      libraryEntryId: entryId,
      version: item.anchor.version,
      page: item.anchor.page,
      start: item.anchor.start,
      end: item.anchor.end,
      quote: item.anchor.quote,
    };

    if (anchor.version !== paperText.version) {
      discardedItems.push({ dimensionId, item, reason: 'wrong-version' });
      return null;
    }

    const resolution = resolveAnchor(paperText, anchor);
    if (!resolution.resolved) {
      discardedItems.push({
        dimensionId,
        item,
        reason: 'anchor-invalid',
        anchorFailure: resolution.reason,
      });
      return null;
    }

    return anchor;
  }

  // Pass 1: validate `stated` items first so `interpretation` items can reference them.
  for (const { dimensionId, item } of statedQueue) {
    const anchor = validateTextAndAnchor(dimensionId, item);
    if (!anchor) continue;

    const dupKey = duplicateKey(item.text, anchor);
    const existing = seenKeys.get(dupKey);
    if (existing) {
      discardedItems.push({ dimensionId, item, reason: 'duplicate' });
      // If this duplicate carried a local key and matches a stored, non-rejected
      // `stated` item (or an earlier surviving `stated` item in this batch),
      // allow interpretations citing that key to resolve to that stored id.
      if (item.key && existing.isValidStated && !batchKeyToId.has(item.key)) {
        batchKeyToId.set(item.key, existing.id);
      }
      continue;
    }

    const id = nextId();
    seenKeys.set(dupKey, { id, isValidStated: true });
    survivingStatedIds.add(id);
    if (item.key && !batchKeyToId.has(item.key)) {
      batchKeyToId.set(item.key, id);
    }

    const variableRole =
      dimensionId === 'variables' && item.variableRole && item.variableRole.trim().length > 0
        ? item.variableRole.trim()
        : undefined;

    survivingItems.push({
      id,
      entryId,
      dimensionId,
      text: item.text,
      itemKind: 'stated',
      confidence: item.confidence,
      ...(variableRole !== undefined ? { variableRole } : {}),
      anchor,
    });
    survivingCountByDim.set(dimensionId, (survivingCountByDim.get(dimensionId) ?? 0) + 1);
  }

  // Pass 2: validate `interpretation` items and resolve `derivesFrom` against
  // stored non-rejected `stated` items and surviving `stated` items from Pass 1.
  for (const { dimensionId, item } of interpretationQueue) {
    const anchor = validateTextAndAnchor(dimensionId, item);
    if (!anchor) continue;

    const dupKey = duplicateKey(item.text, anchor);
    if (seenKeys.has(dupKey)) {
      discardedItems.push({ dimensionId, item, reason: 'duplicate' });
      continue;
    }

    const resolvedDerivesFrom: string[] = [];
    const seenRefs = new Set<string>();
    for (const ref of item.derivesFrom ?? []) {
      let targetId: string | undefined;
      if (existingStatedIds.has(ref) || survivingStatedIds.has(ref)) {
        targetId = ref;
      } else if (batchKeyToId.has(ref)) {
        targetId = batchKeyToId.get(ref);
      }
      if (targetId && !seenRefs.has(targetId)) {
        seenRefs.add(targetId);
        resolvedDerivesFrom.push(targetId);
      }
    }

    if (resolvedDerivesFrom.length === 0) {
      discardedItems.push({ dimensionId, item, reason: 'unrooted-interpretation' });
      continue;
    }

    const id = nextId();
    seenKeys.set(dupKey, { id, isValidStated: false });

    const variableRole =
      dimensionId === 'variables' && item.variableRole && item.variableRole.trim().length > 0
        ? item.variableRole.trim()
        : undefined;

    survivingItems.push({
      id,
      entryId,
      dimensionId,
      text: item.text,
      itemKind: 'interpretation',
      confidence: item.confidence,
      ...(variableRole !== undefined ? { variableRole } : {}),
      derivesFrom: resolvedDerivesFrom,
      anchor,
    });
    survivingCountByDim.set(dimensionId, (survivingCountByDim.get(dimensionId) ?? 0) + 1);
  }

  // Resolve Dimension_State updates for each of the ten anchored Dimensions.
  for (const dimensionId of ANCHORED_DIMENSION_IDS) {
    const existingDim = dimensionOf(existingRecord, dimensionId);
    const hasExistingItems = (existingDim?.items.length ?? 0) > 0;
    const isResearcherSet = existingDim?.setByResearcher === true;
    const hasNewItems = (survivingCountByDim.get(dimensionId) ?? 0) > 0;
    const proposed = proposedStates.get(dimensionId);

    // Requirement 12.9: never overwrite a Dimension_State set by the Researcher.
    if (isResearcherSet) {
      if (proposed) {
        ignoredStates.push({
          dimensionId,
          proposedState: proposed.state,
          reason: 'researcher-set',
        });
      }
      continue;
    }

    // Requirement 11.16: any surviving new item sets the Dimension to `found`.
    if (hasNewItems) {
      if (proposed && NON_FOUND_PROPOSABLE_STATES.has(proposed.state)) {
        ignoredStates.push({
          dimensionId,
          proposedState: proposed.state,
          reason: 'has-surviving-items',
        });
      }
      dimensionStates.push({ dimensionId, state: 'found' });
      continue;
    }

    if (!proposed) continue;

    // Proposed `absent` / `not-extractable` / `not-applicable` without surviving items.
    if (NON_FOUND_PROPOSABLE_STATES.has(proposed.state)) {
      // Requirements 11.17 & task 12.2: ignore if Dimension already holds items.
      if (hasExistingItems) {
        ignoredStates.push({
          dimensionId,
          proposedState: proposed.state,
          reason: 'has-existing-items',
        });
        continue;
      }

      const trimmedReason = proposed.reason?.trim();
      const clampedReason =
        trimmedReason && trimmedReason.length > 0
          ? trimmedReason.slice(0, DIMENSION_REASON_MAX)
          : undefined;

      dimensionStates.push({
        dimensionId,
        state: proposed.state as Exclude<DimensionState, 'pending'>,
        ...(clampedReason !== undefined ? { reason: clampedReason } : {}),
      });
      continue;
    }

    // `found` with zero surviving items or `pending` are not valid state updates.
    ignoredStates.push({
      dimensionId,
      proposedState: proposed.state,
      reason: 'invalid-proposed-state',
    });
  }

  return {
    survivingItems,
    dimensionStates,
    discardedItems,
    ignoredStates,
  };
}
