/**
 * The pure comparison core of the Metadata_Verifier (Requirement 7).
 *
 * This module holds no network access. It compares a Library_Entry's
 * Publication_Metadata against a Scholarly_Registry record, fills empty fields
 * from the registry without touching anything the Researcher set, and decides a
 * Verification_Status from the comparison and the data available. The registry
 * client that fetches the record is task 6.4; the stages that call these
 * functions are task 6.6.
 *
 * Field comparison (Requirement 7.1):
 *   - title and container match when equal after ignoring case, punctuation and
 *     repeated whitespace;
 *   - authors match when both lists hold the same number of authors with the
 *     same family names (case-insensitive) in the same order;
 *   - year matches when the two years are equal.
 *
 * Everything here is pure: no input is mutated.
 */

import { parseName } from './citation';
import { normaliseTitle } from './doi';
import type { PublicationMetadata } from './library-store';

/* -------------------------------------------------------------------------- */
/* Fields and helpers                                                         */
/* -------------------------------------------------------------------------- */

/** The four fields the verifier compares against the registry (Requirement 7.1). */
export const COMPARED_FIELDS = ['title', 'authors', 'year', 'container'] as const;
export type ComparedField = (typeof COMPARED_FIELDS)[number];

/**
 * The Required_Citation_Fields: title, at least one author, publication year
 * and container (glossary; Requirement 7.5). A metadata is "incomplete" when
 * one of these is still empty after the registry fill.
 */
export const REQUIRED_CITATION_FIELDS = ['title', 'authors', 'year', 'container'] as const;
export type RequiredCitationField = (typeof REQUIRED_CITATION_FIELDS)[number];

/** The fields the registry fill may touch (every Publication_Metadata field). */
const FILLABLE_FIELDS = [
  'title',
  'authors',
  'year',
  'date',
  'container',
  'doi',
  'url',
  'volume',
  'issue',
  'pages',
] as const;

/** Read a field as a trimmed non-empty string, or `undefined`. */
function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Read `authors` as a non-empty array of strings, or `undefined`. */
function asAuthors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const authors = value.filter((a): a is string => typeof a === 'string' && a.trim() !== '');
  return authors.length === 0 ? undefined : authors;
}

/** Read `year` as a number, accepting a numeric string. */
function asYear(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{4})/);
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** Whether a Publication_Metadata field holds a value (Requirement 7.8 "empty"). */
function fieldIsEmpty(meta: PublicationMetadata, field: string): boolean {
  const value = meta[field];
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.filter((a) => typeof a === 'string' && a.trim() !== '').length === 0;
  return false;
}

/** The set of field names a metadata marks as Researcher_Set_Values. */
function researcherSet(meta: PublicationMetadata): ReadonlySet<string> {
  const list = meta.researcherSet;
  if (!Array.isArray(list)) return new Set();
  return new Set(list.filter((f): f is string => typeof f === 'string'));
}

/* -------------------------------------------------------------------------- */
/* Field-match predicate (Requirement 7.1, Property 7)                        */
/* -------------------------------------------------------------------------- */

/** Title / container equal ignoring case, punctuation and repeated whitespace. */
export function textFieldMatches(a: string | undefined, b: string | undefined): boolean {
  return normaliseTitle(a ?? '') === normaliseTitle(b ?? '');
}

/** The family name of one author string, lowercased for comparison. */
function familyName(author: string): string {
  return parseName(author).family.trim().toLowerCase();
}

/**
 * Author lists match when they hold the same number of authors with the same
 * family names (case-insensitive) in the same order (Requirement 7.1).
 */
export function authorsMatch(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = (a ?? []).map(familyName);
  const right = (b ?? []).map(familyName);
  if (left.length !== right.length) return false;
  return left.every((name, i) => name === right[i]);
}

/** The result of comparing one field: `undefined` reason means it matched. */
export interface FieldMatch {
  readonly field: ComparedField;
  readonly matches: boolean;
}

/**
 * Compare two Publication_Metadata values field by field (title, authors, year,
 * container) under the Requirement 7.1 rules. Pure; neither input is read as
 * anything but data.
 */
export function fieldsMatch(a: PublicationMetadata, b: PublicationMetadata): FieldMatch[] {
  return [
    { field: 'title', matches: textFieldMatches(asString(a.title), asString(b.title)) },
    { field: 'authors', matches: authorsMatch(asAuthors(a.authors), asAuthors(b.authors)) },
    { field: 'year', matches: asYear(a.year) === asYear(b.year) },
    { field: 'container', matches: textFieldMatches(asString(a.container), asString(b.container)) },
  ];
}

/* -------------------------------------------------------------------------- */
/* Registry fill (Requirement 7.8, Property 6)                                */
/* -------------------------------------------------------------------------- */

/**
 * Fill the empty fields of `meta` from the registry `record`, returning a new
 * metadata (the inputs are never mutated). An empty field takes the registry
 * value and its name joins `fromRegistry`; a field that already holds a value,
 * and any field listed in `researcherSet`, is left exactly as it was
 * (Requirement 7.8, Property 6).
 */
export function fillFromRegistry(
  meta: PublicationMetadata,
  record: PublicationMetadata,
): PublicationMetadata {
  const protectedFields = researcherSet(meta);
  const next: PublicationMetadata = { ...meta };
  const filled = new Set<string>(
    Array.isArray(meta.fromRegistry)
      ? meta.fromRegistry.filter((f): f is string => typeof f === 'string')
      : [],
  );

  for (const field of FILLABLE_FIELDS) {
    if (protectedFields.has(field)) continue; // never overwrite a Researcher_Set_Value
    if (!fieldIsEmpty(meta, field)) continue; // only fill the gaps
    if (fieldIsEmpty(record, field)) continue; // registry has nothing to offer
    next[field] = record[field];
    filled.add(field);
  }

  if (filled.size > 0) next.fromRegistry = [...filled];
  return next;
}

/* -------------------------------------------------------------------------- */
/* Status decision (Requirements 7.2–7.5, 7.9)                                */
/* -------------------------------------------------------------------------- */

/** The Verification_Status outcomes this pure core produces. */
export type VerificationDecisionStatus = 'verified' | 'mismatch' | 'unverified' | 'incomplete';

/** One differing field recorded on a `mismatch` or `incomplete` result (Requirement 7.3). */
export interface FieldDiff {
  readonly field: ComparedField;
  /** The Library_Entry's value (after any registry fill), as a display string. */
  readonly entryValue: string;
  /** The registry record's value, as a display string. */
  readonly registryValue: string;
}

/** The outcome of a verification decision. */
export interface VerificationDecision {
  readonly status: VerificationDecisionStatus;
  /** Per-field differences; present for `mismatch` and kept for `incomplete`. */
  readonly diffs: FieldDiff[];
  /** The empty Required_Citation_Fields; present only for `incomplete`. */
  readonly missing: RequiredCitationField[];
  /** A plain-language reason for `unverified` (Requirements 7.4, 7.9). */
  readonly reason?: string;
}

/** A field value rendered for a diff display. */
function displayValue(meta: PublicationMetadata, field: ComparedField): string {
  if (field === 'authors') return (asAuthors(meta.authors) ?? []).join(', ');
  if (field === 'year') {
    const year = asYear(meta.year);
    return year === undefined ? '' : String(year);
  }
  return asString(meta[field]) ?? '';
}

/** The empty Required_Citation_Fields of a metadata (Requirement 7.5). */
function missingRequired(meta: PublicationMetadata): RequiredCitationField[] {
  return REQUIRED_CITATION_FIELDS.filter((field) => fieldIsEmpty(meta, field));
}

/**
 * Decide a Verification_Status from a Library_Entry's metadata and the registry
 * record it was compared against (Requirements 7.2–7.5, 7.9).
 *
 * - `record` is `null` when no registry record is available (no record found,
 *   the title lookup was not a single match, or the registry was unreachable).
 *   The status is then `unverified`, unless a Required_Citation_Field is empty,
 *   in which case `incomplete` is reported (criterion 5 takes precedence).
 * - `reason` carries the plain-language cause for an `unverified` result
 *   (Requirements 7.4, 7.9); it is recorded on the decision.
 *
 * `meta` should be the metadata *after* `fillFromRegistry` so the
 * Required_Citation_Field check sees the filled values (Requirement 7.8).
 *
 * Precedence (Requirement 7.5): `incomplete` replaces `verified`, `mismatch`
 * and `unverified` whenever a Required_Citation_Field is empty, while still
 * recording any field diffs.
 */
export function decideStatus(
  meta: PublicationMetadata,
  record: PublicationMetadata | null,
  reason?: string,
): VerificationDecision {
  const missing = missingRequired(meta);

  // No registry record: `unverified`, unless a required field is empty.
  if (record === null) {
    if (missing.length > 0) {
      return { status: 'incomplete', diffs: [], missing };
    }
    return {
      status: 'unverified',
      diffs: [],
      missing: [],
      reason: reason ?? 'No registry record was found.',
    };
  }

  const comparison = fieldsMatch(meta, record);
  const diffs: FieldDiff[] = comparison
    .filter((f) => !f.matches)
    .map((f) => ({
      field: f.field,
      entryValue: displayValue(meta, f.field),
      registryValue: displayValue(record, f.field),
    }));

  // A missing Required_Citation_Field makes the result `incomplete`, keeping
  // any diffs (Requirement 7.5).
  if (missing.length > 0) {
    return { status: 'incomplete', diffs, missing };
  }

  if (diffs.length > 0) {
    return { status: 'mismatch', diffs, missing: [] };
  }

  return { status: 'verified', diffs: [], missing: [] };
}
