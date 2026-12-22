/**
 * The Scholarly_Registry client the Evidence_Library uses to look up
 * Publication_Metadata records (Requirements 2.3, 2.6, 2.11, 2.12, 7.1, 7.9,
 * 7.11, and the discovery needs of Requirement 15).
 *
 * The registry is a scholarly metadata source. OpenAlex already backs
 * "Research this question" in `src/lib/ai/web-search.ts` via `openAlexSearch`,
 * which returns `WebSource` snippets for a reading list. This client calls the
 * same OpenAlex HTTP API and reuses its helpers, but returns structured
 * Publication_Metadata records: title, authors (in order), year, container,
 * DOI, URL, volume, issue, pages and a publication-type hint. Those records
 * feed the Metadata_Verifier (task 4.5 `decideStatus`/`fillFromRegistry`) and,
 * later, Literature_Discovery (`ai.discover`).
 *
 * Two lookups:
 *   - `lookupByDoi(doi)` resolves a Normalised_DOI to one registry record (or
 *     reports that none was found). The verifier's `verifying` stage uses this
 *     for a Library_Entry that has a DOI.
 *   - `lookupByTitle(title)` returns zero or more candidate records and tells
 *     the caller whether there was a single confident match. The verifier
 *     treats a non-single title match as "no record" → `unverified`
 *     (Requirement 7.11, 7.4).
 *
 * Every result is one of four outcomes so the verifier can report `unverified`
 * with a reason (Requirement 7.4, 7.9) and the Entry_Points can tell "no such
 * work" apart from "registry unavailable" (Requirement 2.12):
 *   - `found`      — a record (DOI lookup) or a single confident match (title);
 *   - `not-found`  — the registry answered but held no matching record;
 *   - `ambiguous`  — a title lookup returned several candidates, none single;
 *   - `unreachable`— the registry could not be reached, timed out, or errored.
 *
 * Pure HTTP over an injectable `fetch` (like `web-search.ts`): typed
 * `FetchLike`, a timeout per attempt, a `User-Agent`, and `http(s)`-only URL
 * guards. Everything the registry returns is text written by strangers and is
 * treated as untrusted data, never as instructions.
 */

import type { FetchLike } from './ai/web-search';
import { normaliseDoi, normaliseTitle } from './doi';
import type { PublicationMetadata } from './library-store';

/* -------------------------------------------------------------------------- */
/* Shared constants                                                           */
/* -------------------------------------------------------------------------- */

const USER_AGENT = 'Root/1.0 (research assistant; https://github.com/NureniJamiu/root)';

/** The default OpenAlex API origin; `OPENALEX_BASE_URL` overrides it for gateways and tests. */
const OPENALEX_API_ORIGIN = 'https://api.openalex.org';

/** The OpenAlex works endpoint. */
const OPENALEX_WORKS = `${OPENALEX_API_ORIGIN}/works`;

/** The fields requested from OpenAlex, enough to build Publication_Metadata. */
const OPENALEX_SELECT =
  'id,title,display_name,doi,publication_year,publication_date,authorships,primary_location,biblio,type,open_access';

/**
 * How long one DOI lookup or Library_Search may take (Requirements 2.11, 2.12).
 */
export const LOOKUP_TIMEOUT_MS = 15_000;

/**
 * How long one verification fetch may take, per attempt (Requirement 7.9).
 */
export const VERIFY_TIMEOUT_MS = 10_000;

/** How many verification attempts to make before giving up (Requirement 7.9). */
export const VERIFY_ATTEMPTS = 3;

/** The most results a Library_Search returns (Requirement 2.6). */
export const SEARCH_RESULT_LIMIT = 25;

/* -------------------------------------------------------------------------- */
/* Result type (the four outcomes)                                            */
/* -------------------------------------------------------------------------- */

/**
 * A single Scholarly_Registry record, shaped as Publication_Metadata so it can
 * be compared and filled by the Metadata_Verifier and passed to
 * `citationFromMetadata`. All fields are optional; `kind` is a publication-type
 * hint (`citeKind` in `citation.ts` reads `kind`/`type`).
 */
export interface RegistryRecord extends PublicationMetadata {
  readonly title?: string;
  readonly authors?: string[];
  readonly year?: number;
  /** A publication date at the precision the registry holds: YYYY[-MM[-DD]]. */
  readonly date?: string;
  readonly container?: string;
  /** Normalised_DOI (lowercase, bare), when the record carries a DOI. */
  readonly doi?: string;
  readonly url?: string;
  readonly volume?: string;
  readonly issue?: string;
  readonly pages?: string;
  /** Publication-type hint, e.g. "article", "book". */
  readonly kind?: string;
  /** Whether openly accessible full text is known (Library_Search, 2.6). */
  readonly openAccess?: boolean;
}

/**
 * The outcome of a registry lookup.
 *
 * - `found`: a usable record. For a DOI lookup it is the matched work; for a
 *   title lookup it is the single confident match.
 * - `not-found`: the registry answered but held no matching record.
 * - `ambiguous`: a title lookup returned several candidates with no single
 *   confident match (the verifier treats this as no record — Requirement 7.11).
 * - `unreachable`: the registry could not be reached, timed out, or returned an
 *   error response (Requirements 7.9, 2.12). `reason` is plain language.
 */
export type RegistryLookup =
  | { readonly outcome: 'found'; readonly record: RegistryRecord }
  | { readonly outcome: 'not-found' }
  | { readonly outcome: 'ambiguous'; readonly candidates: RegistryRecord[] }
  | { readonly outcome: 'unreachable'; readonly reason: string };

/* -------------------------------------------------------------------------- */
/* HTTP helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Only `http`/`https` URLs pass; anything else becomes `undefined`. */
function httpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** A trimmed, non-empty string, or `undefined`. */
function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Add a value to an object only when it is defined. */
function put<T>(target: Record<string, unknown>, key: string, value: T | undefined): void {
  if (value !== undefined) target[key] = value;
}

/* -------------------------------------------------------------------------- */
/* OpenAlex mapping                                                           */
/* -------------------------------------------------------------------------- */

interface OpenAlexAuthor {
  author?: { display_name?: string | null } | null;
}

interface OpenAlexWork {
  id?: string | null;
  title?: string | null;
  display_name?: string | null;
  doi?: string | null;
  publication_year?: number | null;
  publication_date?: string | null;
  type?: string | null;
  authorships?: OpenAlexAuthor[] | null;
  primary_location?: {
    landing_page_url?: string | null;
    source?: { display_name?: string | null } | null;
  } | null;
  biblio?: {
    volume?: string | null;
    issue?: string | null;
    first_page?: string | null;
    last_page?: string | null;
  } | null;
  open_access?: { is_oa?: boolean | null } | null;
}

/** Author display names in order, dropping blanks. */
function mapAuthors(work: OpenAlexWork): string[] {
  return (work.authorships ?? [])
    .map((a) => asText(a?.author?.display_name))
    .filter((n): n is string => !!n);
}

/** "123" and "140" → "123-140"; a single page stays as-is. */
function mapPages(biblio: OpenAlexWork['biblio']): string | undefined {
  const first = asText(biblio?.first_page);
  const last = asText(biblio?.last_page);
  if (first && last) return first === last ? first : `${first}-${last}`;
  return first ?? last;
}

/**
 * A publication date at the precision OpenAlex gives: prefer the full
 * `publication_date` (YYYY-MM-DD), else the year alone.
 */
function mapDate(work: OpenAlexWork): string | undefined {
  const date = asText(work.publication_date);
  if (date && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) return date;
  const year = typeof work.publication_year === 'number' ? work.publication_year : undefined;
  return year && Number.isInteger(year) ? String(year) : undefined;
}

/**
 * Turn one OpenAlex work into a RegistryRecord, keeping only fields the work
 * actually carries. The DOI is normalised through `normaliseDoi`; the URL is
 * the DOI resolver link, else the landing page, else the OpenAlex id, as long
 * as it is `http(s)`. Returns null when the work has no title (nothing to use).
 */
export function recordFromWork(work: OpenAlexWork): RegistryRecord | null {
  const title = asText(work.title) ?? asText(work.display_name);
  if (!title) return null;

  const authors = mapAuthors(work);
  const year =
    typeof work.publication_year === 'number' && Number.isInteger(work.publication_year)
      ? work.publication_year
      : undefined;
  const container = asText(work.primary_location?.source?.display_name);
  const doi = typeof work.doi === 'string' ? normaliseDoi(work.doi) : null;
  const url =
    (doi ? `https://doi.org/${doi}` : undefined) ??
    httpUrl(work.primary_location?.landing_page_url) ??
    httpUrl(work.id);
  const kind = asText(work.type);

  const record: Record<string, unknown> = { title };
  if (authors.length > 0) record.authors = authors;
  put(record, 'year', year);
  put(record, 'date', mapDate(work));
  put(record, 'container', container);
  put(record, 'doi', doi ?? undefined);
  put(record, 'url', url);
  put(record, 'volume', asText(work.biblio?.volume));
  put(record, 'issue', asText(work.biblio?.issue));
  put(record, 'pages', mapPages(work.biblio));
  put(record, 'kind', kind);
  if (typeof work.open_access?.is_oa === 'boolean') record.openAccess = work.open_access.is_oa;

  return record as RegistryRecord;
}

/* -------------------------------------------------------------------------- */
/* Client                                                                     */
/* -------------------------------------------------------------------------- */

/** Config the client reads (OpenAlex key and contact email, both optional). */
export interface RegistryEnv {
  readonly openAlexKey: string | null;
  readonly openAlexEmail: string | null;
  /** Optional API origin override (no trailing slash), for a proxy or contract-test endpoint. */
  readonly openAlexBaseUrl?: string;
}

/**
 * Read the Scholarly_Registry config from the process/worker env. Reuses the
 * same `OPENALEX_API_KEY` / `OPENALEX_EMAIL` variables as `readResearchEnv`
 * (OpenAlex is the shared metadata source), so a single pair of secrets serves
 * both research and the library.
 */
export function readRegistryEnv(env: Record<string, string | undefined>): RegistryEnv {
  const base = env.OPENALEX_BASE_URL?.trim().replace(/\/+$/, '');
  return {
    openAlexKey: env.OPENALEX_API_KEY?.trim() || null,
    openAlexEmail: env.OPENALEX_EMAIL?.trim() || null,
    ...(base ? { openAlexBaseUrl: base } : {}),
  };
}

function worksUrl(env: RegistryEnv): string {
  return env.openAlexBaseUrl ? `${env.openAlexBaseUrl}/works` : OPENALEX_WORKS;
}

/** Options for one lookup: the per-attempt timeout, attempts, and a signal. */
export interface LookupOptions {
  readonly timeoutMs?: number;
  readonly attempts?: number;
  readonly signal?: AbortSignal;
}

export interface ScholarlyRegistry {
  /** Resolve a DOI to a single record, or report none / unreachable. */
  lookupByDoi(doi: string, opts?: LookupOptions): Promise<RegistryLookup>;
  /**
   * Look up by title. `found` when exactly one returned record is a confident
   * match for the title, `ambiguous` when several match, `not-found` when none.
   */
  lookupByTitle(title: string, opts?: LookupOptions): Promise<RegistryLookup>;
  /** Free-text Library_Search: up to `SEARCH_RESULT_LIMIT` records. */
  search(query: string, opts?: LookupOptions): Promise<RegistryLookup>;
}

/** The timeout for one attempt, combined with any caller signal. */
function attemptSignal(timeoutMs: number, signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** The query string shared by every OpenAlex request. */
function withCommonParams(params: URLSearchParams, env: RegistryEnv): URLSearchParams {
  params.set('select', OPENALEX_SELECT);
  if (env.openAlexKey) params.set('api_key', env.openAlexKey);
  if (env.openAlexEmail) params.set('mailto', env.openAlexEmail);
  return params;
}

/**
 * Fetch and parse one OpenAlex works response, retrying up to `attempts` times
 * on a network error, timeout or non-OK status. Returns the works on success,
 * or a plain-language reason string on exhausting the attempts (so the caller
 * maps it to `unreachable`). Re-throws when the caller's own signal aborted.
 */
async function fetchWorks(
  fetchImpl: FetchLike,
  url: string,
  opts: Required<Pick<LookupOptions, 'timeoutMs' | 'attempts'>> & { readonly signal?: AbortSignal },
): Promise<OpenAlexWork[] | { readonly error: string }> {
  let lastError = 'The scholarly registry could not be reached.';
  for (let attempt = 0; attempt < opts.attempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: attemptSignal(opts.timeoutMs, opts.signal),
      });
      if (!res.ok) {
        lastError = `The scholarly registry answered with status ${res.status}.`;
        continue;
      }
      const data = (await res.json()) as { results?: OpenAlexWork[] } | null;
      return Array.isArray(data?.results) ? data!.results : [];
    } catch (error) {
      if (opts.signal?.aborted) throw error;
      lastError =
        error instanceof Error && error.name === 'TimeoutError'
          ? 'The scholarly registry did not respond in time.'
          : 'The scholarly registry could not be reached.';
    }
  }
  return { error: lastError };
}

/**
 * Whether a candidate record confidently matches the query title: their
 * Normalised_Titles are equal (Requirement 7.11 compares title, first-author
 * family name and year; the verifier re-checks author and year through
 * `fieldsMatch`, so the registry client matches on the title it searched for).
 */
function titleMatches(record: RegistryRecord, normalisedQuery: string): boolean {
  const title = asText(record.title);
  return title !== undefined && normaliseTitle(title) === normalisedQuery;
}

/**
 * Build the Scholarly_Registry client over an injectable `fetch`.
 *
 * `env` supplies the OpenAlex key/email (see `readRegistryEnv`). Pass a test
 * `fetchImpl` to exercise the four outcomes without the network.
 */
export function createScholarlyRegistry(
  env: RegistryEnv,
  fetchImpl: FetchLike = fetch,
): ScholarlyRegistry {
  function resolved(opts: LookupOptions | undefined, defaultTimeout: number) {
    return {
      timeoutMs: opts?.timeoutMs ?? defaultTimeout,
      attempts: Math.max(1, opts?.attempts ?? 1),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    };
  }

  return {
    async lookupByDoi(doi, opts) {
      const normalised = normaliseDoi(doi);
      if (!normalised) return { outcome: 'not-found' };
      // A DOI filter on the works list returns the usual `{ results: [...] }`
      // envelope and answers with a 200 and an empty list for an unknown DOI,
      // rather than the single-object / 404 shape of the `/works/{id}` route.
      const params = withCommonParams(new URLSearchParams(), env);
      params.set('filter', `doi:https://doi.org/${normalised}`);
      params.set('per_page', '1');
      const url = `${worksUrl(env)}?${params}`;
      const result = await fetchWorks(fetchImpl, url, resolved(opts, LOOKUP_TIMEOUT_MS));
      if ('error' in result) return { outcome: 'unreachable', reason: result.error };
      const work = result[0];
      const record = work ? recordFromWork(work) : null;
      return record ? { outcome: 'found', record } : { outcome: 'not-found' };
    },

    async lookupByTitle(title, opts) {
      const normalisedQuery = normaliseTitle(title);
      if (normalisedQuery === '') return { outcome: 'not-found' };
      const params = withCommonParams(new URLSearchParams(), env);
      params.set('filter', `title.search:${title}`);
      params.set('per_page', '25');
      const url = `${worksUrl(env)}?${params}`;
      const result = await fetchWorks(fetchImpl, url, resolved(opts, LOOKUP_TIMEOUT_MS));
      if ('error' in result) return { outcome: 'unreachable', reason: result.error };
      const matches = result
        .map(recordFromWork)
        .filter((r): r is RegistryRecord => r !== null && titleMatches(r, normalisedQuery));
      if (matches.length === 1) return { outcome: 'found', record: matches[0]! };
      if (matches.length > 1) return { outcome: 'ambiguous', candidates: matches };
      return { outcome: 'not-found' };
    },

    async search(query, opts) {
      const trimmed = query.trim();
      if (trimmed === '') return { outcome: 'not-found' };
      const params = withCommonParams(new URLSearchParams(), env);
      params.set('search', trimmed);
      params.set('per_page', String(SEARCH_RESULT_LIMIT));
      const url = `${worksUrl(env)}?${params}`;
      const result = await fetchWorks(fetchImpl, url, resolved(opts, LOOKUP_TIMEOUT_MS));
      if ('error' in result) return { outcome: 'unreachable', reason: result.error };
      const records = result
        .map(recordFromWork)
        .filter((r): r is RegistryRecord => r !== null)
        .slice(0, SEARCH_RESULT_LIMIT);
      if (records.length === 0) return { outcome: 'not-found' };
      // `search` always yields the candidate list; a single record is still
      // returned as `ambiguous`-free `found` only when there is exactly one.
      if (records.length === 1) return { outcome: 'found', record: records[0]! };
      return { outcome: 'ambiguous', candidates: records };
    },
  };
}
