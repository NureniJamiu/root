/**
 * Browser client for `/api/library/*` and `/api/projects/:pid/inclusions*`.
 *
 * Uses `import type` exclusively for server modules so browser bundles never
 * pull Node-only dependencies. Every call either resolves with the server's
 * payload or throws a `LibraryRequestError` whose message is ready to show.
 */

import type { PassageAnchor } from '../data/anchor';
import type { DiscoverResponse, DiscoveredCandidate } from '../lib/ai/contracts';
import type {
  Confidence,
  Dimension,
  DimensionId,
  DimensionState,
  EvidenceItem,
  EvidenceRecord,
  ItemKind,
} from '../lib/evidence-record';
import type {
  DuplicateNotice,
  EntrySummary,
  InclusionResponse,
  LibrarySearchResponse,
  LibrarySearchResult,
  ReferenceImportResult,
} from '../lib/library-api';
import type {
  AcceptAllResult,
  InclusionStatus,
  IngestionJob,
  LibraryEntry,
  Origin,
  PaperTextVersion,
  ProjectInclusion,
  PublicationMetadata,
  SourceQuality,
  SourceRelevance,
} from '../lib/library-store';
import type { VerificationDecision } from '../lib/metadata-verifier';
import type { ReferenceFormat, SkippedEntry } from '../lib/reference-io';

const LIBRARY_BASE = '/api/library';

/** Summary returned by `GET /api/library/entries`, optionally carrying known Paper_Text version numbers. */
export interface LibraryEntrySummary extends EntrySummary {
  readonly paperTextVersions?: readonly number[];
}

/** One inclusion in an entry detail view, with the including project's title. */
export interface EntryInclusionView extends ProjectInclusion {
  readonly projectTitle: string | null;
}

/** Detail payload returned by `GET /api/library/entries/:id`. */
export interface LibraryEntryDetail extends LibraryEntry {
  readonly dimensions: readonly Dimension[];
  readonly inclusions: readonly EntryInclusionView[];
  readonly job: IngestionJob | null;
  readonly paperTextVersions?: readonly number[];
}

/** Response returned by `POST /api/library/entries`. */
export interface CreateEntryResponse {
  readonly entry: LibraryEntry;
  readonly job: IngestionJob | null;
  readonly duplicate?: DuplicateNotice;
  readonly inclusion?: ProjectInclusion;
}

/** Response returned by `POST /api/library/entries/:id/verify` and `PUT /api/library/entries/:id/metadata`. */
export interface VerifyEntryResponse {
  readonly entry: LibraryEntry;
  readonly verification: VerificationDecision;
}

/** Response returned by `POST /api/library/entries/:id/attach`. */
export type AttachPdfResponse = { readonly entry: LibraryEntry; readonly job: IngestionJob } | CreateEntryResponse;

/** Response returned by `DELETE /api/library/entries/:id`. */
export interface DeleteEntryResponse {
  readonly deleted?: boolean;
  readonly success?: boolean;
  readonly id?: string;
}

/** Response returned by `POST /api/library/duplicates/dismiss`. */
export interface DismissDuplicateResponse {
  readonly dismissed: true;
  readonly entryA: string;
  readonly entryB: string;
}

/** Response returned by `POST /api/library/reference-export`. */
export interface ExportReferencesResponse {
  readonly text: string;
  readonly filename: string;
  readonly mime: string;
}

/** Response returned by `POST /api/projects/:pid/inclusions/:entryId/reindex`. */
export interface ReindexInclusionResponse extends ProjectInclusion {
  readonly indexed: boolean;
  readonly indexError?: string;
}

/** Response returned by `DELETE /api/projects/:pid/inclusions/:entryId`. */
export interface RemoveInclusionResponse {
  readonly success: true;
  readonly projectId: string;
  readonly entryId: string;
}

/** Error payload shape returned by `sendLibraryError`. */
interface LibraryErrorBody {
  readonly error?: string;
  readonly code?: string;
  readonly limit?: number;
}

export class LibraryRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly limit?: number,
  ) {
    super(message);
    this.name = 'LibraryRequestError';
  }
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

async function errorFrom(res: Response, fallback: string): Promise<LibraryRequestError> {
  let body: LibraryErrorBody = {};
  try {
    body = (await res.json()) as LibraryErrorBody;
  } catch {
    /* response was not JSON */
  }
  if (res.status === 401) {
    return new LibraryRequestError('Sign in again to use the evidence library.', 401, 'unauthorized');
  }
  return new LibraryRequestError(body.error ?? fallback, res.status, body.code, body.limit);
}

async function fetchOrThrow(url: string, init: RequestInit, fallbackError: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'include', ...init });
  } catch (err) {
    if (isAbort(err)) throw new LibraryRequestError('Request cancelled.', 0, 'aborted');
    throw new LibraryRequestError('Could not reach the server.', 0, 'network');
  }
  if (!res.ok) throw await errorFrom(res, fallbackError);
  return res;
}

async function requestJson<T>(
  url: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal | undefined; headers?: Record<string, string> },
  fallbackError: string,
): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetchOrThrow(
    url,
    {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      ...(init.signal ? { signal: init.signal } : {}),
    },
    fallbackError,
  );
  return (await res.json()) as T;
}

function toBinaryBody(data: Blob | ArrayBuffer | Uint8Array): BodyInit {
  if (data instanceof Blob) return data;
  if (data instanceof ArrayBuffer) return data;
  return new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

/* -------------------------------------------------------------------------- */
/* Entries                                                                    */
/* -------------------------------------------------------------------------- */

export function listEntries(signal?: AbortSignal): Promise<LibraryEntrySummary[]> {
  return requestJson<LibraryEntrySummary[]>(
    `${LIBRARY_BASE}/entries`,
    { method: 'GET', signal },
    'Failed to load library entries.',
  );
}

export function getEntry(id: string, signal?: AbortSignal): Promise<LibraryEntryDetail> {
  return requestJson<LibraryEntryDetail>(
    `${LIBRARY_BASE}/entries/${enc(id)}`,
    { method: 'GET', signal },
    'Failed to load library entry.',
  );
}

export async function deleteEntry(id: string, signal?: AbortSignal): Promise<DeleteEntryResponse> {
  const res = await fetchOrThrow(
    `${LIBRARY_BASE}/entries/${enc(id)}`,
    { method: 'DELETE', ...(signal ? { signal } : {}) },
    'Failed to delete library entry.',
  );
  if (res.status === 204) return { deleted: true, id };
  try {
    return (await res.json()) as DeleteEntryResponse;
  } catch {
    return { deleted: true, id };
  }
}

export function getEntryOriginalUrl(id: string): string {
  return `${LIBRARY_BASE}/entries/${enc(id)}/original`;
}

export async function fetchEntryOriginal(
  id: string,
  signal?: AbortSignal,
): Promise<{ readonly bytes: ArrayBuffer; readonly mime: string }> {
  const res = await fetchOrThrow(
    getEntryOriginalUrl(id),
    { method: 'GET', ...(signal ? { signal } : {}) },
    'Failed to load original file.',
  );
  const bytes = await res.arrayBuffer();
  const mime = res.headers.get('content-type') ?? 'application/pdf';
  return { bytes, mime };
}

export function getEntryText(
  id: string,
  version?: number,
  signal?: AbortSignal,
): Promise<PaperTextVersion> {
  const query = version !== undefined ? `?version=${encodeURIComponent(String(version))}` : '';
  return requestJson<PaperTextVersion>(
    `${LIBRARY_BASE}/entries/${enc(id)}/text${query}`,
    { method: 'GET', signal },
    'Failed to load paper text.',
  );
}

/* -------------------------------------------------------------------------- */
/* Entry points                                                               */
/* -------------------------------------------------------------------------- */

export interface CreateEntryOptions {
  readonly projectId?: string;
  readonly signal?: AbortSignal;
}

export async function createEntryFromFile(
  file: Blob | ArrayBuffer | Uint8Array,
  opts?: CreateEntryOptions,
): Promise<CreateEntryResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/pdf' };
  if (opts?.projectId) headers['x-project-id'] = opts.projectId;
  const res = await fetchOrThrow(
    `${LIBRARY_BASE}/entries`,
    {
      method: 'POST',
      headers,
      body: toBinaryBody(file),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    },
    'Failed to upload PDF.',
  );
  return (await res.json()) as CreateEntryResponse;
}

export function createEntryFromDoi(doi: string, opts?: CreateEntryOptions): Promise<CreateEntryResponse> {
  return requestJson<CreateEntryResponse>(
    `${LIBRARY_BASE}/entries`,
    {
      method: 'POST',
      body: { kind: 'doi', doi, ...(opts?.projectId ? { projectId: opts.projectId } : {}) },
      signal: opts?.signal,
    },
    'Failed to add entry from DOI.',
  );
}

export function createEntryFromUrl(url: string, opts?: CreateEntryOptions): Promise<CreateEntryResponse> {
  return requestJson<CreateEntryResponse>(
    `${LIBRARY_BASE}/entries`,
    {
      method: 'POST',
      body: { kind: 'url', url, ...(opts?.projectId ? { projectId: opts.projectId } : {}) },
      signal: opts?.signal,
    },
    'Failed to add entry from URL.',
  );
}

export function createEntryFromSearchResult(
  metadata: PublicationMetadata,
  opts?: CreateEntryOptions,
): Promise<CreateEntryResponse> {
  return requestJson<CreateEntryResponse>(
    `${LIBRARY_BASE}/entries`,
    {
      method: 'POST',
      body: { kind: 'search-result', metadata, ...(opts?.projectId ? { projectId: opts.projectId } : {}) },
      signal: opts?.signal,
    },
    'Failed to add entry from search result.',
  );
}

/* -------------------------------------------------------------------------- */
/* Attach, verify, metadata, quality, jobs                                    */
/* -------------------------------------------------------------------------- */

export async function attachPdf(
  id: string,
  bytes: Blob | ArrayBuffer | Uint8Array,
  signal?: AbortSignal,
): Promise<AttachPdfResponse> {
  const res = await fetchOrThrow(
    `${LIBRARY_BASE}/entries/${enc(id)}/attach`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: toBinaryBody(bytes),
      ...(signal ? { signal } : {}),
    },
    'Failed to attach PDF.',
  );
  return (await res.json()) as AttachPdfResponse;
}

export function verifyEntry(id: string, signal?: AbortSignal): Promise<VerifyEntryResponse> {
  return requestJson<VerifyEntryResponse>(
    `${LIBRARY_BASE}/entries/${enc(id)}/verify`,
    { method: 'POST', signal },
    'Failed to verify library entry.',
  );
}

export function updateEntryMetadata(
  id: string,
  patch: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<VerifyEntryResponse> {
  return requestJson<VerifyEntryResponse>(
    `${LIBRARY_BASE}/entries/${enc(id)}/metadata`,
    { method: 'PUT', body: patch, signal },
    'Failed to update library entry metadata.',
  );
}

export function setEntryQuality(
  id: string,
  quality: SourceQuality,
  signal?: AbortSignal,
): Promise<LibraryEntry> {
  return requestJson<LibraryEntry>(
    `${LIBRARY_BASE}/entries/${enc(id)}/quality`,
    { method: 'PUT', body: { quality }, signal },
    'The source quality rating was not saved.',
  );
}

export function listJobs(ids?: readonly string[], signal?: AbortSignal): Promise<IngestionJob[]> {
  const query = ids && ids.length > 0 ? `?ids=${encodeURIComponent(ids.join(','))}` : '';
  return requestJson<IngestionJob[]>(
    `${LIBRARY_BASE}/jobs${query}`,
    { method: 'GET', signal },
    'Failed to load ingestion jobs.',
  );
}

export function retryJob(jobId: string, signal?: AbortSignal): Promise<IngestionJob> {
  return requestJson<IngestionJob>(
    `${LIBRARY_BASE}/jobs/${enc(jobId)}/retry`,
    { method: 'POST', signal },
    'Failed to retry ingestion job.',
  );
}

/* -------------------------------------------------------------------------- */
/* Reference import / export, search, duplicates                              */
/* -------------------------------------------------------------------------- */

export function importReferences(
  input: { readonly filename: string; readonly content: string; readonly projectId?: string },
  signal?: AbortSignal,
): Promise<ReferenceImportResult> {
  return requestJson<ReferenceImportResult>(
    `${LIBRARY_BASE}/reference-import`,
    {
      method: 'POST',
      body: {
        filename: input.filename,
        content: input.content,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
      signal,
    },
    'Failed to import references.',
  );
}

export async function exportReferences(
  input: { readonly entryIds: readonly string[]; readonly format: ReferenceFormat | 'bib' },
  signal?: AbortSignal,
): Promise<ExportReferencesResponse> {
  const res = await fetchOrThrow(
    `${LIBRARY_BASE}/reference-export`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
    'Failed to export references.',
  );
  const text = await res.text();
  const ext = input.format === 'ris' ? 'ris' : 'bib';
  const mime = res.headers.get('content-type') ?? 'text/plain; charset=utf-8';
  return { text, filename: `references.${ext}`, mime };
}

export function searchLibrary(query: string, signal?: AbortSignal): Promise<LibrarySearchResponse> {
  return requestJson<LibrarySearchResponse>(
    `${LIBRARY_BASE}/search?q=${encodeURIComponent(query)}`,
    { method: 'GET', signal },
    'Failed to search scholarly registry.',
  );
}

export function dismissDuplicate(
  entryA: string,
  entryB: string,
  signal?: AbortSignal,
): Promise<DismissDuplicateResponse> {
  return requestJson<DismissDuplicateResponse>(
    `${LIBRARY_BASE}/duplicates/dismiss`,
    { method: 'POST', body: { entryA, entryB }, signal },
    'Failed to dismiss suspected duplicate.',
  );
}

/* -------------------------------------------------------------------------- */
/* Evidence items & dimensions                                                */
/* -------------------------------------------------------------------------- */

export interface CreateEvidenceItemInput {
  readonly dimensionId: DimensionId;
  readonly text: string;
  readonly anchor?: PassageAnchor;
  readonly variableRole?: string;
}

export interface EditEvidenceItemInput {
  readonly text?: string;
  readonly itemKind?: ItemKind;
  readonly confidence?: Confidence;
  readonly variableRole?: string | null;
  readonly derivesFrom?: readonly string[];
  readonly anchor?: PassageAnchor;
}

export function createEvidenceItem(
  entryId: string,
  input: CreateEvidenceItemInput,
  signal?: AbortSignal,
): Promise<EvidenceItem> {
  return requestJson<EvidenceItem>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items`,
    { method: 'POST', body: input, signal },
    'The evidence item was not saved.',
  );
}

export function acceptEvidenceItem(
  entryId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<EvidenceItem> {
  return requestJson<EvidenceItem>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/${enc(itemId)}/accept`,
    { method: 'POST', signal },
    'The evidence item change was not saved.',
  );
}

export function rejectEvidenceItem(
  entryId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<EvidenceItem> {
  return requestJson<EvidenceItem>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/${enc(itemId)}/reject`,
    { method: 'POST', signal },
    'The evidence item change was not saved.',
  );
}

export function verifyEvidenceItem(
  entryId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<EvidenceItem> {
  return requestJson<EvidenceItem>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/${enc(itemId)}/verify`,
    { method: 'POST', signal },
    'The evidence item change was not saved.',
  );
}

export function editEvidenceItem(
  entryId: string,
  itemId: string,
  patch: EditEvidenceItemInput,
  signal?: AbortSignal,
): Promise<EvidenceItem> {
  return requestJson<EvidenceItem>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/${enc(itemId)}`,
    { method: 'PUT', body: patch, signal },
    'The evidence item change was not saved.',
  );
}

export function acceptAllEvidenceItems(
  entryId: string,
  dimensionId?: DimensionId,
  signal?: AbortSignal,
): Promise<AcceptAllResult> {
  return requestJson<AcceptAllResult>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/accept-all`,
    { method: 'POST', body: dimensionId ? { dimensionId } : {}, signal },
    'The accept-all change was not saved.',
  );
}

export function undoAcceptAllEvidenceItems(
  entryId: string,
  token: AcceptAllResult,
  signal?: AbortSignal,
): Promise<EvidenceRecord> {
  return requestJson<EvidenceRecord>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/items/undo-accept-all`,
    { method: 'POST', body: token, signal },
    'The undo accept-all change was not saved.',
  );
}

export function setDimensionState(
  entryId: string,
  dimensionId: DimensionId,
  input: { readonly state: DimensionState; readonly reason?: string | null },
  signal?: AbortSignal,
): Promise<EvidenceRecord> {
  return requestJson<EvidenceRecord>(
    `${LIBRARY_BASE}/entries/${enc(entryId)}/dimensions/${enc(dimensionId)}`,
    { method: 'PUT', body: input, signal },
    'The dimension state change was not saved.',
  );
}

/** Response returned by `POST /api/ai/extract`. */
export interface ExtractEntryEvidenceResponse {
  readonly entryId: string;
  readonly record: EvidenceRecord;
  readonly addedItems: readonly EvidenceItem[];
  readonly updatedDimensions: readonly {
    readonly dimensionId: DimensionId;
    readonly state: string;
    readonly reason?: string;
  }[];
  readonly discardedCount: number;
  /** Discarded proposals counted by reason (e.g. `anchor-invalid`, `duplicate`). */
  readonly discardedByReason?: Readonly<Record<string, number>>;
}

/** Run AI evidence extraction for one Library_Entry (`POST /api/ai/extract`). */
export function extractEntryEvidence(
  entryId: string,
  signal?: AbortSignal,
): Promise<ExtractEntryEvidenceResponse> {
  return requestJson<ExtractEntryEvidenceResponse>(
    '/api/ai/extract',
    { method: 'POST', body: { entryId }, signal },
    'Evidence extraction failed. You can try again.',
  );
}

/**
 * Request AI paper suggestions for a project (`POST /api/ai/discover`).
 * Pro-gated; requires at least one topic, problem, objective or
 * research-question card (Requirements 15.1, 15.10, 15.11).
 */
export function discoverProjectLiterature(
  projectId: string,
  signal?: AbortSignal,
): Promise<DiscoverResponse> {
  return requestJson<DiscoverResponse>(
    '/api/ai/discover',
    { method: 'POST', body: { projectId }, signal },
    'Paper suggestions could not be retrieved. You can try again.',
  );
}

/* -------------------------------------------------------------------------- */
/* Project inclusions                                                         */
/* -------------------------------------------------------------------------- */

function inclusionsBase(projectId: string): string {
  return `/api/projects/${enc(projectId)}/inclusions`;
}

export function listProjectInclusions(
  projectId: string,
  signal?: AbortSignal,
): Promise<ProjectInclusion[]> {
  return requestJson<ProjectInclusion[]>(
    inclusionsBase(projectId),
    { method: 'GET', signal },
    'Failed to load project inclusions.',
  );
}

export function includeEntryInProject(
  projectId: string,
  input: {
    readonly entryId: string;
    readonly status?: InclusionStatus;
    readonly origin?: Origin;
    readonly reason?: string | null;
  },
  signal?: AbortSignal,
): Promise<InclusionResponse> {
  return requestJson<InclusionResponse>(
    inclusionsBase(projectId),
    { method: 'POST', body: input, signal },
    'Failed to include library entry in project.',
  );
}

export function updateProjectInclusion(
  projectId: string,
  entryId: string,
  patch: { readonly status?: InclusionStatus; readonly relevance?: SourceRelevance },
  signal?: AbortSignal,
): Promise<InclusionResponse> {
  return requestJson<InclusionResponse>(
    `${inclusionsBase(projectId)}/${enc(entryId)}`,
    { method: 'PUT', body: patch, signal },
    'The project inclusion update was not saved.',
  );
}

export function reindexProjectInclusion(
  projectId: string,
  entryId: string,
  signal?: AbortSignal,
): Promise<ReindexInclusionResponse> {
  return requestJson<ReindexInclusionResponse>(
    `${inclusionsBase(projectId)}/${enc(entryId)}/reindex`,
    { method: 'POST', signal },
    'Failed to reindex library entry for project.',
  );
}

export function removeProjectInclusion(
  projectId: string,
  entryId: string,
  signal?: AbortSignal,
): Promise<RemoveInclusionResponse> {
  return requestJson<RemoveInclusionResponse>(
    `${inclusionsBase(projectId)}/${enc(entryId)}`,
    { method: 'DELETE', signal },
    'Failed to remove project inclusion.',
  );
}

export type {
  AcceptAllResult,
  Confidence,
  Dimension,
  DimensionId,
  DimensionState,
  DiscoverResponse,
  DiscoveredCandidate,
  DuplicateNotice,
  EntrySummary,
  EvidenceItem,
  EvidenceRecord,
  InclusionResponse,
  InclusionStatus,
  IngestionJob,
  ItemKind,
  LibraryEntry,
  LibrarySearchResponse,
  LibrarySearchResult,
  Origin,
  PaperTextVersion,
  ProjectInclusion,
  PublicationMetadata,
  ReferenceFormat,
  ReferenceImportResult,
  SkippedEntry,
  SourceQuality,
  SourceRelevance,
  VerificationDecision,
};
