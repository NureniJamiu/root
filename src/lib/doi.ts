/**
 * DOI and title normalisation for the Evidence_Library (Requirements 2.3,
 * 2.5, 3.4, 3.5).
 *
 * `normaliseDoi` produces a Normalised_DOI: trimmed, with a leading DOI
 * resolver or `doi:` prefix removed, lowercased, and only when the result is
 * DOI-shaped (`10.<registrant>/<suffix>`); otherwise null. Normalising an
 * already normalised DOI returns the identical string (idempotence, 3.5).
 *
 * `isDoiShape` is the shape predicate used to accept a DOI Entry_Point (2.3).
 *
 * `normaliseTitle` produces a Normalised_Title used by the title+year
 * suspected-duplicate check (3.4): lowercased, diacritics stripped,
 * punctuation removed, whitespace runs collapsed to one space, trimmed.
 *
 * Pure and dependency-free. No DOM, no I/O.
 */

/**
 * A DOI after normalisation: lowercase, prefix-free and DOI-shaped. Produced
 * only by {@link normaliseDoi}.
 */
export type NormalisedDoi = string;

/**
 * A title after normalisation for duplicate comparison, produced only by
 * {@link normaliseTitle}.
 */
export type NormalisedTitle = string;

/**
 * The DOI resolver / `doi:` prefixes stripped by {@link normaliseDoi}, matched
 * case-insensitively at the start of the trimmed input. Requirement 3.5 lists
 * exactly these. `dx.doi.org` variants precede the plain `doi.org` ones so the
 * longer host matches first; `doi:` is matched last.
 */
const DOI_PREFIX = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i;

/**
 * The DOI shape: `10.` then a registrant code of 4–9 digits, a `/`, and a
 * non-empty suffix containing no whitespace. Anchored at both ends so the
 * whole (already trimmed and prefix-stripped) string must be a bare DOI.
 */
const DOI_SHAPE = /^10\.\d{4,9}\/\S+$/;

/**
 * Whether a string is a plausible bare DOI: `10.<4–9 digit registrant>/<non-
 * empty, whitespace-free suffix>`. Does not strip prefixes or trim — pass the
 * bare candidate. Used to gate the DOI Entry_Point (Requirement 2.3).
 */
export function isDoiShape(raw: string): boolean {
  return DOI_SHAPE.test(raw);
}

/**
 * Compute a Normalised_DOI (Requirement 3.5): remove leading/trailing
 * whitespace, remove a leading `https://doi.org/`, `http://doi.org/`,
 * `https://dx.doi.org/`, `http://dx.doi.org/` or `doi:` prefix (case-
 * insensitive), and lowercase the result. Returns the bare lowercased DOI when
 * it is DOI-shaped, otherwise null.
 *
 * Idempotent on its own output: normalising an already Normalised_DOI returns
 * the identical string, because a Normalised_DOI is already trimmed, carries no
 * strippable prefix (`doi:`/resolvers are removed and `10.` cannot match one),
 * and is already lowercase.
 */
export function normaliseDoi(raw: string): NormalisedDoi | null {
  const bare = raw.trim().replace(DOI_PREFIX, '').toLowerCase();
  return isDoiShape(bare) ? bare : null;
}

/**
 * Unicode general-punctuation and symbol characters removed by
 * {@link normaliseTitle}. Covers ASCII punctuation plus common Unicode
 * punctuation (quotes, dashes, ellipses) and symbols, leaving letters, marks,
 * numbers and whitespace. Whitespace is handled separately so words do not run
 * together when punctuation sat between them.
 */
const TITLE_PUNCTUATION = /[\p{P}\p{S}]+/gu;

/** Combining diacritical marks left behind after NFD decomposition. */
const COMBINING_MARKS = /\p{M}+/gu;

/** Runs of Unicode whitespace. */
const WHITESPACE = /\s+/gu;

/**
 * Compute a Normalised_Title for duplicate comparison (Requirement 3.4):
 * lowercase, strip diacritics, remove punctuation and symbols, collapse
 * whitespace runs to a single space, and trim.
 *
 * Punctuation is replaced by a space (not deleted outright) so that a hyphen or
 * slash between words leaves a word boundary rather than fusing the words; the
 * subsequent whitespace collapse removes any doubled spaces.
 */
export function normaliseTitle(raw: string): NormalisedTitle {
  return raw
    .normalize('NFD')
    .replace(COMBINING_MARKS, '')
    .toLowerCase()
    .replace(TITLE_PUNCTUATION, ' ')
    .replace(WHITESPACE, ' ')
    .trim();
}
