/**
 * The Evidence_Record: the structured evidence of one Library_Entry, holding
 * exactly one Dimension for each of the eleven fixed Dimension_Ids, each with a
 * Dimension_State and zero or more Evidence_Items (Requirement 11.1, Glossary).
 *
 * This module is the pure schema-and-helpers layer. It defines the Zod schemas
 * that mirror the `evidence_item` and `evidence_dimension` columns in
 * `src/lib/schema.ts`, and pure helpers the Library_Store (task 4.23) and the
 * property tests (4.21, 4.22) build on:
 *
 * - `serialiseRecord` / `parseRecord`: a round-trip over the aggregate so a
 *   stored record parses back to the same eleven Dimensions, Dimension_States
 *   and Evidence_Items (Requirement 11.14).
 * - `validateRecord`: the completeness gate — every one of the eleven
 *   Dimension_Ids appears exactly once with a Dimension_State, no duplicate,
 *   unknown or state-less Dimension (Requirement 11.1, 11.2).
 * - `canSetDimensionState`: whether a Dimension_State the Researcher chooses is
 *   consistent with the Dimension's Evidence_Items (Requirement 12.12).
 * - `metadataOnlyRecord`: sets the ten non-`publication` Dimensions to
 *   `not-extractable` with no items (Requirement 6.3).
 * - `pendingRecord`: a fresh record with every Dimension `pending`.
 *
 * It reuses `passageAnchorSchema` (`src/data/anchor.ts`) and the `extracted`
 * member of the provenance union (`src/data/model/provenance.ts`) rather than
 * redefining either. Pure and dependency-free beyond Zod: no DOM, no I/O.
 */

import { z } from 'zod';

import { passageAnchorSchema } from '../data/anchor';
import { provenanceSchema } from '../data/model/provenance';
import type { Provenance } from '../data/model/provenance';

/* -------------------------------------------------------------------------- */
/* Dimensions                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The eleven fixed Dimension_Ids, in Glossary order (Requirement 11.1). The
 * `publication` Dimension is the only metadata-only Dimension: its items carry
 * a reference to the Library_Entry's Publication_Metadata instead of a
 * Passage_Anchor, so an item there may have a null anchor. The other ten are
 * anchored (Requirement 10.3).
 */
export const DIMENSION_IDS = [
  'publication',
  'research-problem',
  'objectives',
  'theoretical-framework',
  'methodology',
  'population-sample',
  'variables',
  'data-collection',
  'findings',
  'limitations',
  'recommendations',
] as const;

/** One of the eleven fixed Dimension_Ids. */
export type DimensionId = (typeof DIMENSION_IDS)[number];

/**
 * The single metadata-only Dimension. Items in this Dimension reference the
 * Library_Entry's Publication_Metadata in place of a Passage_Anchor, so their
 * anchor is null; every other Dimension requires an anchor (Requirement 10.3).
 */
export const METADATA_ONLY_DIMENSION: DimensionId = 'publication';

/** The ten anchored Dimensions: every Dimension_Id except `publication`. */
export const ANCHORED_DIMENSION_IDS: readonly DimensionId[] = DIMENSION_IDS.filter(
  (id) => id !== METADATA_ONLY_DIMENSION,
);

/** Whether a Dimension_Id is metadata-only (its items may have no anchor). */
export function isMetadataOnlyDimension(id: DimensionId): boolean {
  return id === METADATA_ONLY_DIMENSION;
}

export const dimensionIdSchema = z.enum(DIMENSION_IDS);

/**
 * The Dimension_States (Glossary): `pending` (extraction has not run), `found`
 * (at least one Evidence_Item), `absent` (the work does not report this
 * dimension), `not-extractable` (the content could not be read) or
 * `not-applicable` (the dimension does not apply to this kind of work).
 */
export const DIMENSION_STATES = [
  'pending',
  'found',
  'absent',
  'not-extractable',
  'not-applicable',
] as const;

export type DimensionState = (typeof DIMENSION_STATES)[number];

export const dimensionStateSchema = z.enum(DIMENSION_STATES);

/** Maximum length of the reason recorded with a non-`found` Dimension_State. */
export const DIMENSION_REASON_MAX = 300;

/* -------------------------------------------------------------------------- */
/* Evidence_Item enums                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Item_Kind (Glossary): `stated` (the work states this in the anchored
 * passage) or `interpretation` (a reading of what the work states, which names
 * the `stated` Evidence_Items it derives from through `derivesFrom`).
 */
export const ITEM_KINDS = ['stated', 'interpretation'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const itemKindSchema = z.enum(ITEM_KINDS);

/**
 * Confidence (Glossary): how well the anchored passage backs an Evidence_Item.
 * A label, never a numeric score (Requirement 11.8).
 */
export const CONFIDENCES = ['supported', 'partially-supported', 'uncertain'] as const;
export type Confidence = (typeof CONFIDENCES)[number];
export const confidenceSchema = z.enum(CONFIDENCES);

/**
 * Review_Status (Glossary): `candidate` (proposed by AI, not yet accepted),
 * `accepted`, `verified` (checked against its passage) or `rejected`.
 */
export const REVIEW_STATUSES = ['candidate', 'accepted', 'verified', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const reviewStatusSchema = z.enum(REVIEW_STATUSES);

/* -------------------------------------------------------------------------- */
/* Evidence_Item                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One Evidence_Item, aligned with the `evidence_item` columns in
 * `src/lib/schema.ts`: id, entryId, dimensionId, text, itemKind, confidence,
 * reviewStatus, optional variableRole, optional derivesFrom, anchor and
 * provenance (Extracted_Provenance). Timestamps (`createdAt`/`updatedAt`) are a
 * storage concern owned by the store, not part of the pure record.
 *
 * `anchor` is nullable because the `publication` Dimension's items reference
 * Publication_Metadata instead of a Passage_Anchor; `nullOutsidePublication`
 * on the item schema rejects a null anchor in any other Dimension
 * (Requirement 10.3). `variableRole` is meaningful only for the `variables`
 * Dimension; `derivesFrom` names the `stated` items an `interpretation` item
 * reads from (Requirement 11.7).
 */
export const evidenceItemSchema = z
  .object({
    id: z.string().uuid(),
    entryId: z.string().uuid(),
    dimensionId: dimensionIdSchema,
    text: z.string().min(1),
    itemKind: itemKindSchema,
    confidence: confidenceSchema,
    reviewStatus: reviewStatusSchema,
    /** Only for the `variables` Dimension; omitted elsewhere. */
    variableRole: z.string().min(1).optional(),
    /** For an `interpretation` item: the ids of the `stated` items it derives from. */
    derivesFrom: z.array(z.string().uuid()).optional(),
    /** Passage_Anchor; null only in the `publication` Dimension. */
    anchor: passageAnchorSchema.nullable(),
    /** Extracted_Provenance (the `extracted` member of the provenance union). */
    provenance: provenanceSchema,
  })
  .superRefine((item, ctx) => {
    if (item.anchor === null && item.dimensionId !== METADATA_ONLY_DIMENSION) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['anchor'],
        message: `an Evidence_Item outside the "${METADATA_ONLY_DIMENSION}" dimension requires a Passage_Anchor`,
      });
    }
  });

/** One statement in a Dimension, pinned to its backing passage. */
export type EvidenceItem = z.infer<typeof evidenceItemSchema>;

/* -------------------------------------------------------------------------- */
/* Dimension and Evidence_Record aggregate                                    */
/* -------------------------------------------------------------------------- */

/**
 * One Dimension of an Evidence_Record: its Dimension_State, an optional reason
 * (recorded with `absent`/`not-extractable`/`not-applicable`), whether the
 * Researcher set the state, and its Evidence_Items. Mirrors a row of
 * `evidence_dimension` plus the matching `evidence_item` rows.
 */
export const dimensionSchema = z.object({
  dimensionId: dimensionIdSchema,
  state: dimensionStateSchema,
  reason: z.string().max(DIMENSION_REASON_MAX).optional(),
  setByResearcher: z.boolean(),
  items: z.array(evidenceItemSchema),
});

export type Dimension = z.infer<typeof dimensionSchema>;

/**
 * The Evidence_Record aggregate: one entryId and its eleven Dimensions. The
 * schema here checks each Dimension's shape; `validateRecord` (and
 * `evidenceRecordSchema` below) adds the "exactly the eleven ids, each once"
 * completeness rule (Requirement 11.1, 11.2).
 */
export const evidenceRecordShapeSchema = z.object({
  entryId: z.string().uuid(),
  dimensions: z.array(dimensionSchema),
});

export type EvidenceRecord = z.infer<typeof evidenceRecordShapeSchema>;

/**
 * The full Evidence_Record schema: the shape schema plus the completeness rule
 * that the Dimensions are exactly the eleven Dimension_Ids, each appearing once
 * (Requirement 11.1). Used by `parseRecord`; store writes should call
 * `validateRecord` to get the specific invalid-Dimension message
 * (Requirement 11.2).
 */
export const evidenceRecordSchema = evidenceRecordShapeSchema.superRefine((record, ctx) => {
  const problem = completenessProblem(record);
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dimensions'], message: problem });
  }
});

/* -------------------------------------------------------------------------- */
/* Completeness and validation                                                */
/* -------------------------------------------------------------------------- */

/**
 * The reason a record is not complete, or null when it holds exactly the eleven
 * Dimension_Ids, each once, each with a Dimension_State. Names the offending
 * Dimension so the store can return "which Dimension is invalid"
 * (Requirement 11.2). The Zod `dimensionSchema` already guarantees a present,
 * valid `state` on each parsed Dimension; this check covers omission,
 * duplication and unknown ids at the record level.
 */
function completenessProblem(record: EvidenceRecord): string | null {
  const seen = new Set<string>();
  for (const dim of record.dimensions) {
    if (!(DIMENSION_IDS as readonly string[]).includes(dim.dimensionId)) {
      return `unknown Dimension_Id "${dim.dimensionId}"`;
    }
    if (seen.has(dim.dimensionId)) {
      return `duplicate Dimension_Id "${dim.dimensionId}"`;
    }
    seen.add(dim.dimensionId);
  }
  for (const id of DIMENSION_IDS) {
    if (!seen.has(id)) return `missing Dimension_Id "${id}"`;
  }
  return null;
}

/** The result of {@link validateRecord}: valid, or the invalid-Dimension reason. */
export type ValidationResult = { ok: true } | { ok: false; reason: string };

/**
 * Validate an Evidence_Record for storage (Requirement 11.1, 11.2). Rejects a
 * record that omits a Dimension, contains a duplicate or unknown Dimension_Id,
 * or contains a Dimension without a Dimension_State, naming the offending
 * Dimension. Accepts only when exactly the eleven Dimension_Ids each appear
 * once with a valid Dimension_State and otherwise-valid shape.
 */
export function validateRecord(record: unknown): ValidationResult {
  const shape = evidenceRecordShapeSchema.safeParse(record);
  if (!shape.success) {
    const issue = shape.error.issues[0];
    return { ok: false, reason: issue ? issue.message : 'invalid Evidence_Record' };
  }
  const problem = completenessProblem(shape.data);
  return problem ? { ok: false, reason: problem } : { ok: true };
}

/** Whether a record holds exactly the eleven Dimension_Ids, each once with a state. */
export function isCompleteRecord(record: EvidenceRecord): boolean {
  return completenessProblem(record) === null;
}

/* -------------------------------------------------------------------------- */
/* Serialise / parse round-trip                                               */
/* -------------------------------------------------------------------------- */

/**
 * Serialise an Evidence_Record to a JSON string. The companion of
 * {@link parseRecord}: serialising then parsing yields a record with the same
 * eleven Dimensions, Dimension_States and Evidence_Items (Requirement 11.14).
 */
export function serialiseRecord(record: EvidenceRecord): string {
  return JSON.stringify(record);
}

/**
 * Parse a serialised Evidence_Record, validating both shape and completeness.
 * Throws a ZodError when the input is not a complete, well-formed record.
 */
export function parseRecord(serialised: string): EvidenceRecord {
  return evidenceRecordSchema.parse(JSON.parse(serialised));
}

/* -------------------------------------------------------------------------- */
/* Dimension_State changes                                                    */
/* -------------------------------------------------------------------------- */

/**
 * An Evidence_Item counts toward a Dimension's evidence when its Review_Status
 * is anything but `rejected` (a rejected item is kept but set aside,
 * Requirement 12.3).
 */
function countsAsEvidence(item: EvidenceItem): boolean {
  return item.reviewStatus !== 'rejected';
}

/** Whether any item in the list has Review_Status `accepted` or `verified`. */
function hasAcceptedOrVerified(items: readonly EvidenceItem[]): boolean {
  return items.some((i) => i.reviewStatus === 'accepted' || i.reviewStatus === 'verified');
}

/**
 * Whether the Researcher may set a Dimension to `state` given its current
 * Evidence_Items (Requirement 12.12). `found` requires at least one non-
 * `rejected` item; `absent`/`not-extractable`/`not-applicable` require no
 * `accepted` or `verified` item; `pending` is never a Researcher-set state.
 */
export function canSetDimensionState(
  state: DimensionState,
  items: readonly EvidenceItem[],
): boolean {
  switch (state) {
    case 'pending':
      return false;
    case 'found':
      return items.some(countsAsEvidence);
    case 'absent':
    case 'not-extractable':
    case 'not-applicable':
      return !hasAcceptedOrVerified(items);
    default:
      return false;
  }
}

/* -------------------------------------------------------------------------- */
/* Builders                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * An empty record for `entryId` with every one of the eleven Dimensions set to
 * `pending` and holding no items — the state when a Library_Entry is first
 * created `processing` before any extraction (Requirement 11.3). None of the
 * Dimensions is Researcher-set.
 */
export function pendingRecord(entryId: string): EvidenceRecord {
  return {
    entryId,
    dimensions: DIMENSION_IDS.map((dimensionId) => ({
      dimensionId,
      state: 'pending' as DimensionState,
      setByResearcher: false,
      items: [],
    })),
  };
}

/**
 * The metadata-only form of a record (Requirement 6.3): the ten Dimensions
 * other than `publication` are set to `not-extractable` with zero
 * Evidence_Items; the `publication` Dimension is left unchanged. Pure — it
 * returns a new record and never mutates the input.
 */
export function metadataOnlyRecord(record: EvidenceRecord): EvidenceRecord {
  return {
    entryId: record.entryId,
    dimensions: record.dimensions.map((dim) =>
      dim.dimensionId === METADATA_ONLY_DIMENSION
        ? dim
        : { dimensionId: dim.dimensionId, state: 'not-extractable', setByResearcher: false, items: [] },
    ),
  };
}

/* -------------------------------------------------------------------------- */
/* Lookups                                                                     */
/* -------------------------------------------------------------------------- */

/** The Dimension with the given id, or undefined when the record lacks it. */
export function dimensionOf(record: EvidenceRecord, id: DimensionId): Dimension | undefined {
  return record.dimensions.find((d) => d.dimensionId === id);
}

/**
 * Re-export convenience: the Provenance type an Evidence_Item carries is the
 * shared provenance union (an Extracted_Provenance in practice).
 */
export type EvidenceProvenance = Provenance;
