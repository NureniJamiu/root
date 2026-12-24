/**
 * `LibraryEntryDetail` — detail view for a selected `Library_Entry` (Task 14.3).
 *
 * Covers Requirements 1.7, 1.13, 3.4, 3.7, 5.6, 5.8, 6.2, 6.7, 7.6, 7.7, 7.10,
 * 11.8, 12.1–12.5, 12.7, 12.8, 12.11–12.13, 15.5, 15.6, 16.3, 16.4, 16.6, 16.8:
 *   1. Metadata & Verification:
 *      - Editable Publication_Metadata form (`updateEntryMetadata`); failed writes
 *        re-show stored values with an error banner.
 *      - Side-by-side mismatch diff panel (stored vs registry value) with choices
 *        to keep stored or use registry value (`updateEntryMetadata`).
 *      - "Verify" / "Retry verification" action (`verifyEntry`).
 *      - Page notes showing non-extractable page numbers, live OCR status
 *        (running, completed, limited, failed or unavailable) and the
 *        >400-page truncation note when present.
 *   2. Eleven Dimensions & Evidence Items:
 *      - All 11 Dimensions in canonical `DIMENSION_IDS` order with Dimension_State
 *        badges and Dimension_State selector (`setDimensionState`) respecting
 *        `canSetDimensionState` (re-showing stored state on error).
 *      - Candidate items clearly labelled as `"AI proposal"` with Accept, Edit,
 *        and Reject controls.
 *      - Confidence shown strictly as a label (`supported`, `partially-supported`,
 *        `uncertain`) next to the quoted passage — never a numeric score.
 *      - Accepted items offer "Mark as checked" (`verifyEvidenceItem`) and Edit.
 *      - Per-dimension "Accept all" (`acceptAllEvidenceItems`) with single-step
 *        "Undo" (`undoAcceptAllEvidenceItems`).
 *      - "Run AI extraction" (`extractEntryEvidence`) disabled/unavailable with a
 *        clear explanation for `metadata-only` entries (never calls the endpoint).
 *      - Clicking a passage quote/anchor invokes `onOpenAnchor` to open SourceReader.
 *   3. Quality, Relevance, Duplicates, Inclusions, Delete:
 *      - `Source_Quality` selector (`setEntryQuality`), separate from relevance,
 *        re-showing stored value on failure.
 *      - Project inclusions list with separate `Source_Relevance` selector
 *        (`updateInclusionRelevance`), Accept/Reject controls for `candidate`
 *        inclusions, and Include-in-current-project control when applicable.
 *      - Suspected-duplicate flags with "Not duplicates" dismissal (`dismissDuplicate`).
 *      - Delete confirmation naming every including project (or stating none include
 *        it); Cancel changes nothing; failed delete keeps entry listed with error.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';

import type { PassageAnchor } from '../data/anchor';
import {
  CONFIDENCES,
  DIMENSION_IDS,
  DIMENSION_STATES,
  ITEM_KINDS,
  canSetDimensionState,
} from '../lib/evidence-record';
import type {
  Confidence,
  Dimension,
  DimensionId,
  DimensionState,
  EvidenceItem,
  ItemKind,
  ReviewStatus,
} from '../lib/evidence-record';
import type { ComparedField, FieldDiff } from '../lib/metadata-verifier';
import {
  dimensionLabel,
  dimensionStateLabel,
  extractPublicationAuthors,
  extractPublicationTitle,
  extractPublicationYear,
  verificationStatusLabel,
} from '../nodes/sourceMeta';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { TextInput } from '../ui/TextInput';
import * as libraryApi from './api';
import { LibraryRequestError } from './api';
import type {
  AcceptAllResult,
  EntryInclusionView,
  InclusionStatus,
  LibraryEntry,
  LibraryEntryDetail as LibraryEntryDetailData,
  LibraryEntrySummary,
  PublicationMetadata,
  SourceQuality,
  SourceRelevance,
} from './api';
import {
  contentStateLabel,
  inclusionStatusLabel,
  originLabel,
  qualityLabel,
  relevanceLabel,
} from './LibraryView';
import type { LibraryProjectSummary } from './LibraryView';
import { libraryActions, useLibraryStore } from './useLibraryStore';

export interface LibraryEntryDetailProps {
  /** The selected entry summary from the Library list. */
  readonly entry: LibraryEntrySummary;
  /** All entries currently loaded in the library (used to display suspected duplicate titles). */
  readonly allEntries?: readonly LibraryEntrySummary[];
  /** All projects owned by the signed-in Researcher (used to resolve project names). */
  readonly projects?: readonly LibraryProjectSummary[];
  /** Currently active project id in the workspace, if any. */
  readonly activeProjectId?: string | null;
  /** Close the detail pane. */
  readonly onClose: () => void;
  /** Navigate to another entry (e.g. clicking a suspected duplicate). */
  readonly onSelectEntry?: ((entryId: string) => void) | undefined;
  /** Open the SourceReader at the given Passage_Anchor. */
  readonly onOpenAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  /** Optional custom Attach PDF handler; defaults to calling `libraryApi.attachPdf`. */
  readonly onAttachPdf?: ((entryId: string, file: File) => Promise<void> | void) | undefined;
  /** Optional callback invoked after the entry has been deleted. */
  readonly onDeleted?: ((entryId: string) => void) | undefined;
}

export type LibraryEntryDetail = LibraryEntryDetailData;

/* -------------------------------------------------------------------------- */
/* Constants & Pure Helpers                                                   */
/* -------------------------------------------------------------------------- */

const QUALITY_OPTIONS: readonly SourceQuality[] = ['not-assessed', 'high', 'moderate', 'low'];
const RELEVANCE_OPTIONS: readonly SourceRelevance[] = ['not-assessed', 'high', 'moderate', 'low'];

const COMPARED_FIELD_LABELS: Readonly<Record<ComparedField, string>> = {
  title: 'Title',
  authors: 'Authors',
  year: 'Year',
  container: 'Container',
};

const CONFIDENCE_LABELS: Readonly<Record<Confidence, string>> = {
  supported: 'supported',
  'partially-supported': 'partially-supported',
  uncertain: 'uncertain',
};

function formatApiError(err: unknown, fallback: string): string {
  if (err instanceof LibraryRequestError) {
    if (err.limit !== undefined && !err.message.includes(String(err.limit))) {
      return `${err.message} (Library limit: ${err.limit})`;
    }
    return err.message;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function readStringField(meta: PublicationMetadata, key: string): string {
  const val = meta[key];
  return typeof val === 'string' ? val : '';
}

interface MetadataFormValues {
  title: string;
  authors: string;
  year: string;
  container: string;
  doi: string;
  url: string;
  volume: string;
  issue: string;
  pages: string;
}

function metadataToFormValues(meta: PublicationMetadata): MetadataFormValues {
  return {
    title: extractPublicationTitle(meta),
    authors: extractPublicationAuthors(meta),
    year: extractPublicationYear(meta),
    container: readStringField(meta, 'container'),
    doi: readStringField(meta, 'doi'),
    url: readStringField(meta, 'url'),
    volume: readStringField(meta, 'volume'),
    issue: readStringField(meta, 'issue'),
    pages: readStringField(meta, 'pages'),
  };
}

function formValuesToPatch(values: MetadataFormValues): Record<string, unknown> {
  const authorsList = values.authors
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const yearTrim = values.year.trim();
  const parsedYear = /^\d{4}$/.test(yearTrim) ? Number(yearTrim) : yearTrim === '' ? null : yearTrim;

  return {
    title: values.title.trim() || null,
    authors: authorsList.length > 0 ? authorsList : null,
    year: parsedYear,
    container: values.container.trim() || null,
    doi: values.doi.trim() || null,
    url: values.url.trim() || null,
    volume: values.volume.trim() || null,
    issue: values.issue.trim() || null,
    pages: values.pages.trim() || null,
  };
}

type OcrStatus = 'running' | 'completed' | 'failed' | 'limited' | 'unavailable';

interface ParsedOcrNote {
  readonly status: OcrStatus;
  readonly pages: readonly number[];
  readonly recognizedPages: readonly number[];
  readonly failedPages: readonly number[];
  readonly reason: string | null;
}

interface ParsedPageNotes {
  readonly notExtractablePages: readonly number[];
  readonly totalPageCount: number | null;
  readonly droppedPages: readonly number[];
  readonly ocr: ParsedOcrNote | null;
  readonly rawText: string | null;
}

function parsePageNumbers(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
    : [];
}

function parseOcrNote(value: unknown): ParsedOcrNote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const status = raw.status;
  if (
    status !== 'running' &&
    status !== 'completed' &&
    status !== 'failed' &&
    status !== 'limited' &&
    status !== 'unavailable'
  ) {
    return null;
  }
  const pages = parsePageNumbers(raw.pages);
  return {
    status,
    pages,
    recognizedPages: parsePageNumbers(raw.recognizedPages),
    failedPages: parsePageNumbers(raw.failedPages),
    reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
  };
}

function parsePageNotes(raw: string | null): ParsedPageNotes | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const notExtractablePages = parsePageNumbers(parsed.notExtractablePages);
      const droppedPages = parsePageNumbers(parsed.droppedPages);
      const totalPageCount =
        typeof parsed.totalPageCount === 'number' && Number.isFinite(parsed.totalPageCount)
          ? parsed.totalPageCount
          : null;
      const ocr = parseOcrNote(parsed.ocr);
      if (notExtractablePages.length > 0 || droppedPages.length > 0 || ocr) {
        return { notExtractablePages, totalPageCount, droppedPages, ocr, rawText: null };
      }
    }
  } catch {
    /* non-JSON plain text fallback */
  }
  return {
    notExtractablePages: [],
    totalPageCount: null,
    droppedPages: [],
    ocr: null,
    rawText: raw.trim(),
  };
}

/** Plain-language page notice for the OCR part of `pageNotes` (issue #33). */
function ocrNoticeText(
  note: ParsedOcrNote,
  notExtractablePages: readonly number[],
  metadataOnly: boolean,
): string {
  const parts: string[] = [];
  if (note.status === 'running') {
    parts.push(`Reading scanned pages with text recognition (OCR): ${note.pages.join(', ')}.`);
    if (note.recognizedPages.length > 0) {
      parts.push(`${note.recognizedPages.length} of ${note.pages.length} pages done.`);
    }
    return parts.join(' ');
  }
  if (note.status === 'completed') {
    if (note.recognizedPages.length > 0) {
      parts.push(`Text recognition (OCR) read scanned pages: ${note.recognizedPages.join(', ')}.`);
    }
  } else {
    const fallbackReason =
      note.status === 'limited'
        ? 'Text recognition (OCR) was limited for this PDF.'
        : note.status === 'failed'
          ? 'Text recognition (OCR) failed for this PDF.'
          : 'Text recognition (OCR) is not available on this server.';
    parts.push(note.reason ?? fallbackReason);
    if (note.recognizedPages.length > 0) {
      parts.push(`Read pages: ${note.recognizedPages.join(', ')}.`);
    }
  }
  if (notExtractablePages.length > 0) {
    parts.push(`Pages with no readable text: ${notExtractablePages.join(', ')}.`);
  }
  if (metadataOnly) {
    parts.push('No readable text could be recovered, so only the metadata was kept.');
  }
  return parts.join(' ');
}

function readVerificationDiffs(
  meta: PublicationMetadata,
  registryRecord: PublicationMetadata | null,
): FieldDiff[] {
  const raw = meta.verificationDiffs;
  if (Array.isArray(raw) && raw.length > 0) {
    const diffs: FieldDiff[] = [];
    for (const item of raw) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).field === 'string' &&
        typeof (item as Record<string, unknown>).entryValue === 'string' &&
        typeof (item as Record<string, unknown>).registryValue === 'string'
      ) {
        const rec = item as Record<string, unknown>;
        if (
          rec.field === 'title' ||
          rec.field === 'authors' ||
          rec.field === 'year' ||
          rec.field === 'container'
        ) {
          diffs.push({
            field: rec.field,
            entryValue: rec.entryValue as string,
            registryValue: rec.registryValue as string,
          });
        }
      }
    }
    if (diffs.length > 0) return diffs;
  }

  if (!registryRecord) return [];
  const fields: readonly ComparedField[] = ['title', 'authors', 'year', 'container'];
  const computed: FieldDiff[] = [];
  for (const field of fields) {
    const entryVal =
      field === 'authors'
        ? extractPublicationAuthors(meta)
        : field === 'year'
          ? extractPublicationYear(meta)
          : readStringField(meta, field);
    const regVal =
      field === 'authors'
        ? extractPublicationAuthors(registryRecord)
        : field === 'year'
          ? extractPublicationYear(registryRecord)
          : readStringField(registryRecord, field);
    if (entryVal.trim().toLowerCase() !== regVal.trim().toLowerCase() && (entryVal || regVal)) {
      computed.push({ field, entryValue: entryVal, registryValue: regVal });
    }
  }
  return computed;
}

function readVerificationMissing(meta: PublicationMetadata): string[] {
  const raw = meta.verificationMissing;
  if (!Array.isArray(raw)) return [];
  return raw.filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
}

function readVerificationNote(meta: PublicationMetadata): string | null {
  return typeof meta.verificationNote === 'string' && meta.verificationNote.trim()
    ? meta.verificationNote.trim()
    : null;
}

function readAbstract(
  meta: PublicationMetadata,
  registryRecord: PublicationMetadata | null,
): string | null {
  for (const source of [meta, registryRecord]) {
    if (!source) continue;
    const raw = source.abstract;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return null;
}

function rawFieldPatchValue(
  source: PublicationMetadata | null,
  field: ComparedField,
  fallbackDisplay: string,
): unknown {
  if (field === 'authors') {
    const raw = source?.authors;
    if (Array.isArray(raw)) {
      const list = raw.filter((a): a is string => typeof a === 'string' && a.trim().length > 0);
      return list.length > 0 ? list : null;
    }
    const split = fallbackDisplay
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return split.length > 0 ? split : null;
  }
  if (field === 'year') {
    const raw = source?.year;
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
    if (typeof raw === 'string' && /^\d{4}$/.test(raw.trim())) return Number(raw.trim());
    if (/^\d{4}$/.test(fallbackDisplay.trim())) return Number(fallbackDisplay.trim());
    return null;
  }
  const raw = source?.[field];
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return fallbackDisplay.trim() || null;
}

function buildCanonicalDimensions(dimensions: readonly Dimension[]): Dimension[] {
  const byId = new Map<DimensionId, Dimension>();
  for (const dim of dimensions) byId.set(dim.dimensionId, dim);
  return DIMENSION_IDS.map(
    (dimensionId) =>
      byId.get(dimensionId) ?? {
        dimensionId,
        state: 'pending' as DimensionState,
        setByResearcher: false,
        items: [],
      },
  );
}

function reviewStatusLabel(status: ReviewStatus): string {
  switch (status) {
    case 'candidate':
      return 'AI proposal';
    case 'accepted':
      return 'Accepted';
    case 'verified':
      return 'Checked';
    case 'rejected':
      return 'Rejected';
  }
}

function reviewStatusDotClass(status: ReviewStatus): string {
  switch (status) {
    case 'candidate':
      return 'bg-evidence';
    case 'accepted':
      return 'bg-topic';
    case 'verified':
      return 'bg-finding';
    case 'rejected':
      return 'bg-muted/70';
  }
}

function confidenceDotClass(confidence: Confidence): string {
  switch (confidence) {
    case 'supported':
      return 'bg-finding';
    case 'partially-supported':
      return 'bg-evidence';
    case 'uncertain':
      return 'bg-danger';
  }
}

function detailContentStateDotClass(state: LibraryEntry['contentState']): string {
  switch (state) {
    case 'full-text':
      return 'bg-finding';
    case 'processing':
      return 'bg-topic';
    case 'metadata-only':
      return 'bg-muted/70';
    case 'failed':
      return 'bg-danger';
  }
}

function dimensionStateDotClass(state: DimensionState): string {
  switch (state) {
    case 'found':
      return 'bg-finding';
    case 'pending':
      return 'bg-muted/70';
    case 'absent':
      return 'bg-evidence';
    case 'not-extractable':
      return 'bg-danger';
    case 'not-applicable':
      return 'bg-muted/70';
  }
}

function inclusionStatusDotClass(status: InclusionStatus): string {
  switch (status) {
    case 'accepted':
      return 'bg-finding';
    case 'candidate':
      return 'bg-evidence';
    case 'rejected':
      return 'bg-muted/70';
  }
}

function syncEntryToStore(updated: LibraryEntry): void {
  const existing = useLibraryStore.getState().entries.find((e) => e.id === updated.id);
  libraryActions.upsertEntry({
    ...updated,
    jobStatus: existing?.jobStatus ?? null,
    jobStage: existing?.jobStage ?? null,
    suspectedDuplicateIds: existing?.suspectedDuplicateIds ?? [],
    ...(existing?.paperTextVersions ? { paperTextVersions: existing.paperTextVersions } : {}),
  });
}

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

export function LibraryEntryDetail({
  entry,
  allEntries = [],
  projects = [],
  activeProjectId = null,
  onClose,
  onSelectEntry,
  onOpenAnchor,
  onAttachPdf,
  onDeleted,
}: LibraryEntryDetailProps): JSX.Element {
  const storeEntries = useLibraryStore((s) => s.entries);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);

  const [detail, setDetail] = useState<LibraryEntryDetailData | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Metadata form state (reset to stored values on entry change or failed save)
  const [metaDraft, setMetaDraft] = useState<MetadataFormValues>(() =>
    metadataToFormValues(entry.metadata),
  );
  const [savingMeta, setSavingMeta] = useState<boolean>(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<boolean>(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Attach PDF state (for metadata-only entries)
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [attaching, setAttaching] = useState<boolean>(false);
  const [attachError, setAttachError] = useState<string | null>(null);

  // Extraction state
  const [extracting, setExtracting] = useState<boolean>(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractSummary, setExtractSummary] = useState<string | null>(null);

  // Dimensions & Evidence items state
  const [dimensionBusy, setDimensionBusy] = useState<Readonly<Record<string, boolean>>>({});
  const [dimensionErrors, setDimensionErrors] = useState<Readonly<Record<string, string>>>({});
  const [itemBusy, setItemBusy] = useState<Readonly<Record<string, boolean>>>({});
  const [itemErrors, setItemErrors] = useState<Readonly<Record<string, string>>>({});
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editText, setEditText] = useState<string>('');
  const [editKind, setEditKind] = useState<ItemKind>('stated');
  const [editConfidence, setEditConfidence] = useState<Confidence>('supported');
  const [editVariableRole, setEditVariableRole] = useState<string>('');
  const [undoAcceptAll, setUndoAcceptAll] = useState<{
    readonly dimensionId: DimensionId;
    readonly token: AcceptAllResult;
  } | null>(null);
  const [undoingAcceptAll, setUndoingAcceptAll] = useState<boolean>(false);
  const [acceptAllError, setAcceptAllError] = useState<string | null>(null);

  // Quality, relevance, inclusions, duplicates, delete state
  const [savingQuality, setSavingQuality] = useState<boolean>(false);
  const [qualityError, setQualityError] = useState<string | null>(null);
  const [inclusionBusy, setInclusionBusy] = useState<Readonly<Record<string, boolean>>>({});
  const [inclusionErrors, setInclusionErrors] = useState<Readonly<Record<string, string>>>({});
  const [includingActive, setIncludingActive] = useState<boolean>(false);
  const [includeActiveError, setIncludeActiveError] = useState<string | null>(null);
  const [dismissingDupId, setDismissingDupId] = useState<string | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const projectTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.title || 'Untitled Project');
    return map;
  }, [projects]);

  const entryPool = allEntries.length > 0 ? allEntries : storeEntries;
  const entryById = useMemo(() => {
    const map = new Map<string, LibraryEntrySummary>();
    for (const e of entryPool) map.set(e.id, e);
    return map;
  }, [entryPool]);

  // Fetch full entry detail whenever entry.id or entry.updatedAt / contentState changes
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const isNewEntry = detail?.id !== entry.id;
    if (isNewEntry) {
      setLoadingDetail(true);
      setLoadError(null);
      setMetaError(null);
      setVerifyError(null);
      setAttachError(null);
      setExtractError(null);
      setQualityError(null);
      setDimensionErrors({});
      setItemErrors({});
      setInclusionErrors({});
      setIncludeActiveError(null);
      setDuplicateError(null);
      setDeleteError(null);
      setConfirmingDelete(false);
      setEditingItemId(null);
      setUndoAcceptAll(null);
      setAcceptAllError(null);
      setMetaDraft(metadataToFormValues(entry.metadata));
    }

    async function load(): Promise<void> {
      try {
        const fetched = await libraryApi.getEntry(entry.id, controller.signal);
        if (!active) return;
        setDetail(fetched);
        setMetaDraft(metadataToFormValues(fetched.metadata));
        setLoadError(null);
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setLoadError(formatApiError(err, 'Failed to load library entry details.'));
      } finally {
        if (active) setLoadingDetail(false);
      }
    }

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [entry.id, entry.updatedAt, entry.contentState]);

  const currentEntry: LibraryEntry = detail ?? entry;
  const isMetadataOnly = currentEntry.contentState === 'metadata-only';
  const title = extractPublicationTitle(currentEntry.metadata) || 'Untitled source';

  const dimensions = useMemo(
    () => buildCanonicalDimensions(detail?.dimensions ?? []),
    [detail?.dimensions],
  );

  // Merge inclusions from detail (authoritative) or fallback to store inclusions while loading
  const inclusions: readonly EntryInclusionView[] = useMemo(() => {
    if (detail) return detail.inclusions;
    const list: EntryInclusionView[] = [];
    for (const [projectId, items] of Object.entries(inclusionsByProject)) {
      for (const inc of items) {
        if (inc.entryId === entry.id) {
          list.push({
            ...inc,
            projectTitle: projectTitleById.get(projectId) ?? null,
          });
        }
      }
    }
    return list;
  }, [detail, inclusionsByProject, entry.id, projectTitleById]);

  const pageNotes = useMemo(() => parsePageNotes(currentEntry.pageNotes), [currentEntry.pageNotes]);
  const abstractText = useMemo(
    () => readAbstract(currentEntry.metadata, currentEntry.registryRecord),
    [currentEntry.metadata, currentEntry.registryRecord],
  );
  const verificationDiffs = useMemo(
    () => readVerificationDiffs(currentEntry.metadata, currentEntry.registryRecord),
    [currentEntry.metadata, currentEntry.registryRecord],
  );
  const verificationMissing = useMemo(
    () => readVerificationMissing(currentEntry.metadata),
    [currentEntry.metadata],
  );
  const verificationNote = useMemo(
    () => readVerificationNote(currentEntry.metadata),
    [currentEntry.metadata],
  );

  const suspectedDuplicateIds = entry.suspectedDuplicateIds ?? [];

  const activeInclusion = useMemo(
    () => (activeProjectId ? inclusions.find((i) => i.projectId === activeProjectId) ?? null : null),
    [activeProjectId, inclusions],
  );

  /* ------------------------------------------------------------------------ */
  /* Handlers: Attach PDF                                                     */
  /* ------------------------------------------------------------------------ */

  const handleAttachFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setAttaching(true);
      setAttachError(null);
      try {
        if (onAttachPdf) {
          await onAttachPdf(entry.id, file);
        } else {
          const res = await libraryApi.attachPdf(entry.id, file);
          syncEntryToStore(res.entry);
          if (res.job) libraryActions.setJobs([res.job]);
          setDetail((prev) =>
            prev
              ? { ...prev, ...res.entry, job: res.job ?? prev.job }
              : null,
          );
        }
      } catch (err) {
        setAttachError(formatApiError(err, 'Failed to attach PDF.'));
      } finally {
        setAttaching(false);
      }
    },
    [entry.id, onAttachPdf],
  );

  /* ------------------------------------------------------------------------ */
  /* Handlers: Metadata & Verification                                        */
  /* ------------------------------------------------------------------------ */

  const handleSaveMetadata = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setSavingMeta(true);
      setMetaError(null);
      try {
        const patch = formValuesToPatch(metaDraft);
        const res = await libraryApi.updateEntryMetadata(entry.id, patch);
        setDetail((prev) => (prev ? { ...prev, ...res.entry } : null));
        setMetaDraft(metadataToFormValues(res.entry.metadata));
        syncEntryToStore(res.entry);
      } catch (err) {
        // Re-show stored values on failed write
        setMetaDraft(metadataToFormValues(currentEntry.metadata));
        setMetaError(formatApiError(err, 'Metadata changes were not saved.'));
      } finally {
        setSavingMeta(false);
      }
    },
    [entry.id, metaDraft, currentEntry.metadata],
  );

  const handleChooseMismatch = useCallback(
    async (diff: FieldDiff, choice: 'stored' | 'registry') => {
      setSavingMeta(true);
      setMetaError(null);
      try {
        const value =
          choice === 'stored'
            ? rawFieldPatchValue(currentEntry.metadata, diff.field, diff.entryValue)
            : rawFieldPatchValue(currentEntry.registryRecord, diff.field, diff.registryValue);
        const res = await libraryApi.updateEntryMetadata(entry.id, { [diff.field]: value });
        setDetail((prev) => (prev ? { ...prev, ...res.entry } : null));
        setMetaDraft(metadataToFormValues(res.entry.metadata));
        syncEntryToStore(res.entry);
      } catch (err) {
        setMetaDraft(metadataToFormValues(currentEntry.metadata));
        setMetaError(formatApiError(err, 'Metadata choice was not saved.'));
      } finally {
        setSavingMeta(false);
      }
    },
    [entry.id, currentEntry.metadata, currentEntry.registryRecord],
  );

  const handleVerify = useCallback(async () => {
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await libraryApi.verifyEntry(entry.id);
      setDetail((prev) => (prev ? { ...prev, ...res.entry } : null));
      setMetaDraft(metadataToFormValues(res.entry.metadata));
      syncEntryToStore(res.entry);
    } catch (err) {
      setVerifyError(formatApiError(err, 'Metadata verification failed.'));
    } finally {
      setVerifying(false);
    }
  }, [entry.id]);

  /* ------------------------------------------------------------------------ */
  /* Handlers: AI Extraction                                                  */
  /* ------------------------------------------------------------------------ */

  const handleRunExtraction = useCallback(async () => {
    if (currentEntry.contentState !== 'full-text') return;
    setExtracting(true);
    setExtractError(null);
    setExtractSummary(null);
    try {
      const res = await libraryApi.extractEntryEvidence(entry.id);
      setDetail((prev) =>
        prev ? { ...prev, dimensions: res.record.dimensions } : null,
      );
      const added = res.addedItems.length;
      const updated = res.updatedDimensions.length;
      const discarded = res.discardedCount;
      const parts: string[] = [];
      if (added > 0) {
        parts.push(`${added} ${added === 1 ? 'proposal' : 'proposals'} added`);
      }
      if (updated > 0) {
        parts.push(`${updated} ${updated === 1 ? 'dimension' : 'dimensions'} updated`);
      }
      if (discarded > 0) {
        parts.push(`${discarded} discarded`);
      }
      setExtractSummary(
        parts.length > 0
          ? `Extraction complete: ${parts.join(', ')}.`
          : 'Extraction complete: no new proposals were found.',
      );
    } catch (err) {
      setExtractError(formatApiError(err, 'Evidence extraction failed. You can try again.'));
    } finally {
      setExtracting(false);
    }
  }, [entry.id, currentEntry.contentState]);

  /* ------------------------------------------------------------------------ */
  /* Handlers: Dimensions & Evidence Items                                    */
  /* ------------------------------------------------------------------------ */

  const replaceItemInDetail = useCallback((updated: EvidenceItem) => {
    setDetail((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        dimensions: prev.dimensions.map((dim) =>
          dim.dimensionId === updated.dimensionId
            ? {
                ...dim,
                items: dim.items.map((it) => (it.id === updated.id ? updated : it)),
              }
            : dim,
        ),
      };
    });
  }, []);

  const handleDimensionStateChange = useCallback(
    async (dimensionId: DimensionId, nextState: DimensionState) => {
      setDimensionBusy((prev) => ({ ...prev, [dimensionId]: true }));
      setDimensionErrors((prev) => {
        if (!prev[dimensionId]) return prev;
        const { [dimensionId]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const record = await libraryApi.setDimensionState(entry.id, dimensionId, { state: nextState });
        setDetail((prev) => (prev ? { ...prev, dimensions: record.dimensions } : null));
      } catch (err) {
        // Stored state stays in `detail.dimensions`, so <select> re-shows stored value
        setDimensionErrors((prev) => ({
          ...prev,
          [dimensionId]: formatApiError(err, 'The dimension state change was not saved.'),
        }));
      } finally {
        setDimensionBusy((prev) => {
          const { [dimensionId]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id],
  );

  const handleItemAction = useCallback(
    async (item: EvidenceItem, action: 'accept' | 'reject' | 'verify') => {
      setItemBusy((prev) => ({ ...prev, [item.id]: true }));
      setItemErrors((prev) => {
        if (!prev[item.id]) return prev;
        const { [item.id]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const updated =
          action === 'accept'
            ? await libraryApi.acceptEvidenceItem(entry.id, item.id)
            : action === 'reject'
              ? await libraryApi.rejectEvidenceItem(entry.id, item.id)
              : await libraryApi.verifyEvidenceItem(entry.id, item.id);
        replaceItemInDetail(updated);
      } catch (err) {
        setItemErrors((prev) => ({
          ...prev,
          [item.id]: formatApiError(err, 'The evidence item change was not saved.'),
        }));
      } finally {
        setItemBusy((prev) => {
          const { [item.id]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id, replaceItemInDetail],
  );

  const startEditItem = useCallback((item: EvidenceItem) => {
    setEditingItemId(item.id);
    setEditText(item.text);
    setEditKind(item.itemKind);
    setEditConfidence(item.confidence);
    setEditVariableRole(item.variableRole ?? '');
    setItemErrors((prev) => {
      if (!prev[item.id]) return prev;
      const { [item.id]: _cleared, ...rest } = prev;
      return rest;
    });
  }, []);

  const handleSaveItemEdit = useCallback(
    async (item: EvidenceItem) => {
      setItemBusy((prev) => ({ ...prev, [item.id]: true }));
      setItemErrors((prev) => {
        if (!prev[item.id]) return prev;
        const { [item.id]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const patch: libraryApi.EditEvidenceItemInput = {
          text: editText,
          itemKind: editKind,
          confidence: editConfidence,
          ...(item.dimensionId === 'variables'
            ? { variableRole: editVariableRole.trim() || null }
            : {}),
        };
        const updated = await libraryApi.editEvidenceItem(entry.id, item.id, patch);
        replaceItemInDetail(updated);
        setEditingItemId(null);
      } catch (err) {
        // Keep stored values and show error
        setEditText(item.text);
        setEditKind(item.itemKind);
        setEditConfidence(item.confidence);
        setEditVariableRole(item.variableRole ?? '');
        setItemErrors((prev) => ({
          ...prev,
          [item.id]: formatApiError(err, 'The evidence item change was not saved.'),
        }));
      } finally {
        setItemBusy((prev) => {
          const { [item.id]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id, editText, editKind, editConfidence, editVariableRole, replaceItemInDetail],
  );

  const handleAcceptAll = useCallback(
    async (dimensionId: DimensionId) => {
      setDimensionBusy((prev) => ({ ...prev, [dimensionId]: true }));
      setAcceptAllError(null);
      setDimensionErrors((prev) => {
        if (!prev[dimensionId]) return prev;
        const { [dimensionId]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const token = await libraryApi.acceptAllEvidenceItems(entry.id, dimensionId);
        const acceptedSet = new Set(token.acceptedItemIds);
        setDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            dimensions: prev.dimensions.map((dim) =>
              dim.dimensionId === dimensionId
                ? {
                    ...dim,
                    items: dim.items.map((it) =>
                      acceptedSet.has(it.id)
                        ? {
                            ...it,
                            reviewStatus: 'accepted' as ReviewStatus,
                            provenance:
                              it.provenance.origin === 'extracted'
                                ? { ...it.provenance, acceptedAt: token.acceptedAt }
                                : it.provenance,
                          }
                        : it,
                    ),
                  }
                : dim,
            ),
          };
        });
        if (token.acceptedItemIds.length > 0) {
          setUndoAcceptAll({ dimensionId, token });
        }
      } catch (err) {
        setDimensionErrors((prev) => ({
          ...prev,
          [dimensionId]: formatApiError(err, 'The accept-all change was not saved.'),
        }));
      } finally {
        setDimensionBusy((prev) => {
          const { [dimensionId]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id],
  );

  const handleUndoAcceptAll = useCallback(async () => {
    if (!undoAcceptAll) return;
    setUndoingAcceptAll(true);
    setAcceptAllError(null);
    try {
      const record = await libraryApi.undoAcceptAllEvidenceItems(entry.id, undoAcceptAll.token);
      setDetail((prev) => (prev ? { ...prev, dimensions: record.dimensions } : null));
      setUndoAcceptAll(null);
    } catch (err) {
      setAcceptAllError(formatApiError(err, 'The undo accept-all change was not saved.'));
    } finally {
      setUndoingAcceptAll(false);
    }
  }, [entry.id, undoAcceptAll]);

  /* ------------------------------------------------------------------------ */
  /* Handlers: Quality, Relevance, Inclusions, Duplicates, Delete             */
  /* ------------------------------------------------------------------------ */

  const handleQualityChange = useCallback(
    async (nextQuality: SourceQuality) => {
      setSavingQuality(true);
      setQualityError(null);
      try {
        const updated = await libraryApi.setEntryQuality(entry.id, nextQuality);
        setDetail((prev) => (prev ? { ...prev, ...updated } : null));
        syncEntryToStore(updated);
      } catch (err) {
        // Stored value in detail/entry stays unchanged, so <select> re-shows stored value
        setQualityError(formatApiError(err, 'The source quality rating was not saved.'));
      } finally {
        setSavingQuality(false);
      }
    },
    [entry.id],
  );

  const handleRelevanceChange = useCallback(
    async (projectId: string, nextRelevance: SourceRelevance) => {
      setInclusionBusy((prev) => ({ ...prev, [projectId]: true }));
      setInclusionErrors((prev) => {
        if (!prev[projectId]) return prev;
        const { [projectId]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const res = await libraryActions.updateInclusionRelevance(projectId, entry.id, nextRelevance);
        setDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            inclusions: prev.inclusions.map((inc) =>
              inc.projectId === projectId
                ? { ...inc, relevance: res.relevance, updatedAt: res.updatedAt }
                : inc,
            ),
          };
        });
      } catch (err) {
        setInclusionErrors((prev) => ({
          ...prev,
          [projectId]: formatApiError(err, 'The source relevance rating was not saved.'),
        }));
      } finally {
        setInclusionBusy((prev) => {
          const { [projectId]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id],
  );

  const handleInclusionStatusChange = useCallback(
    async (projectId: string, status: 'accepted' | 'rejected') => {
      setInclusionBusy((prev) => ({ ...prev, [projectId]: true }));
      setInclusionErrors((prev) => {
        if (!prev[projectId]) return prev;
        const { [projectId]: _cleared, ...rest } = prev;
        return rest;
      });
      try {
        const res = await libraryActions.updateInclusionStatus(projectId, entry.id, status);
        setDetail((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            inclusions: prev.inclusions.map((inc) =>
              inc.projectId === projectId
                ? { ...inc, status: res.status, updatedAt: res.updatedAt }
                : inc,
            ),
            ...(res.job ? { job: res.job } : {}),
          };
        });
      } catch (err) {
        setInclusionErrors((prev) => ({
          ...prev,
          [projectId]: formatApiError(err, 'The project inclusion update was not saved.'),
        }));
      } finally {
        setInclusionBusy((prev) => {
          const { [projectId]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [entry.id],
  );

  const handleIncludeInActiveProject = useCallback(async () => {
    if (!activeProjectId) return;
    setIncludingActive(true);
    setIncludeActiveError(null);
    try {
      const res = await libraryActions.includeEntry(activeProjectId, { entryId: entry.id });
      const projectTitle = projectTitleById.get(activeProjectId) ?? null;
      const view: EntryInclusionView = {
        projectId: res.projectId,
        entryId: res.entryId,
        status: res.status,
        origin: res.origin,
        reason: res.reason,
        relevance: res.relevance,
        createdAt: res.createdAt,
        updatedAt: res.updatedAt,
        projectTitle,
      };
      setDetail((prev) => {
        if (!prev) return prev;
        const exists = prev.inclusions.some((i) => i.projectId === activeProjectId);
        return {
          ...prev,
          inclusions: exists
            ? prev.inclusions.map((i) => (i.projectId === activeProjectId ? view : i))
            : [...prev.inclusions, view],
        };
      });
    } catch (err) {
      setIncludeActiveError(formatApiError(err, 'Failed to include library entry in project.'));
    } finally {
      setIncludingActive(false);
    }
  }, [activeProjectId, entry.id, projectTitleById]);

  const handleDismissDuplicate = useCallback(
    async (otherId: string) => {
      setDismissingDupId(otherId);
      setDuplicateError(null);
      try {
        await libraryApi.dismissDuplicate(entry.id, otherId);
        // Remove the suspected-duplicate flag from both entries in the store
        const currentList = useLibraryStore.getState().entries;
        const nextList = currentList.map((e) => {
          if (e.id === entry.id) {
            return {
              ...e,
              suspectedDuplicateIds: e.suspectedDuplicateIds.filter((id) => id !== otherId),
            };
          }
          if (e.id === otherId) {
            return {
              ...e,
              suspectedDuplicateIds: e.suspectedDuplicateIds.filter((id) => id !== entry.id),
            };
          }
          return e;
        });
        libraryActions.setEntries(nextList);
      } catch (err) {
        setDuplicateError(formatApiError(err, 'Failed to dismiss suspected duplicate.'));
      } finally {
        setDismissingDupId(null);
      }
    },
    [entry.id],
  );

  const handleConfirmDelete = useCallback(async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await libraryActions.deleteEntry(entry.id);
      setConfirmingDelete(false);
      onDeleted?.(entry.id);
      onClose();
    } catch (err) {
      // Requirement 1.13: keep entry listed and show error indicating deletion did not complete
      setDeleteError(
        formatApiError(err, 'Deletion did not complete. The entry is still in your library.'),
      );
    } finally {
      setDeleting(false);
    }
  }, [entry.id, onClose, onDeleted]);

  /* ------------------------------------------------------------------------ */
  /* Render                                                                   */
  /* ------------------------------------------------------------------------ */

  const showRetryVerification =
    currentEntry.verificationStatus === 'unverified' ||
    currentEntry.verificationStatus === 'mismatch' ||
    currentEntry.verificationStatus === 'incomplete';

  return (
    <div
      className="flex flex-col h-full bg-panel text-ink-read"
      data-testid={`library-entry-detail-${entry.id}`}
    >
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-rule bg-paper flex items-start justify-between gap-2 shrink-0">
        <div className="min-w-0 flex-1">
          <h2
            className="m-0 font-sans text-[18px] leading-[24px] font-medium text-ink-strong break-words"
            data-testid="detail-title"
          >
            {title}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-sans text-[12px] text-ink-3">
            <span>Origin: {originLabel(currentEntry.origin)}</span>
            <span
              className="inline-flex items-center gap-1.5"
              data-testid="detail-content-state"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${detailContentStateDotClass(currentEntry.contentState)}`}
                aria-hidden="true"
              />
              {contentStateLabel(currentEntry.contentState)}
            </span>
            <span data-testid="detail-verification-status">
              {verificationStatusLabel(currentEntry.verificationStatus)}
            </span>
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={onClose}
          aria-label="Close entry details"
          data-testid="btn-detail-close"
        >
          Close
        </Button>
      </div>

      {/* Scrollable detail body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-5 flex flex-col gap-5">
        {loadError && (
          <div
            className="px-3 py-2 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[13px]"
            role="alert"
            data-testid="detail-load-error"
          >
            {loadError}
          </div>
        )}

        {loadingDetail && !detail && (
          <div
            className="font-sans text-[12px] text-muted"
            data-testid="detail-loading"
          >
            Loading details…
          </div>
        )}

        {/* Metadata-only banner & Attach PDF (Requirements 6.2, 6.7) */}
        {isMetadataOnly && (
          <section
            className="p-3 rounded-[6px] border border-rule-strong bg-sunken/70 flex flex-col gap-2"
            aria-label="Reference only status"
            data-testid="detail-metadata-only-banner"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-sans text-[12px] text-ink-2">
                Reference only, no text
              </span>
              <div>
                <input
                  ref={attachInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => void handleAttachFile(e)}
                  className="hidden"
                  aria-label="Attach PDF to entry"
                  data-testid="input-detail-attach-pdf"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  loading={attaching}
                  onClick={() => attachInputRef.current?.click()}
                  data-testid="btn-detail-attach-pdf"
                >
                  Attach PDF
                </Button>
              </div>
            </div>
            {attachError && (
              <div
                className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                role="alert"
                data-testid="detail-attach-error"
              >
                {attachError}
              </div>
            )}
          </section>
        )}

        {/* Page notes (Requirements 5.6, 5.8) */}
        {pageNotes && (
          <section
            className="p-3 rounded-[6px] border border-rule-2 bg-paper flex flex-col gap-1.5"
            aria-label="Page notes"
            data-testid="detail-page-notes"
          >
            <h3 className="m-0 font-sans text-[11px] uppercase tracking-[0.08em] text-muted">
              Page notes
            </h3>
            {pageNotes.ocr ? (
              <p
                className="m-0 font-sans text-[13px] leading-[19px] text-ink-read"
                data-testid="detail-page-notes-ocr"
                data-ocr-status={pageNotes.ocr.status}
              >
                {ocrNoticeText(
                  pageNotes.ocr,
                  pageNotes.notExtractablePages,
                  currentEntry.contentState === 'metadata-only',
                )}
              </p>
            ) : (
              pageNotes.notExtractablePages.length > 0 && (
                <p
                  className="m-0 font-sans text-[13px] leading-[19px] text-ink-read"
                  data-testid="detail-page-notes-ocr"
                >
                  Pages with no readable text: {pageNotes.notExtractablePages.join(', ')}. Text
                  recognition (OCR) is not available yet.
                </p>
              )
            )}
            {pageNotes.droppedPages.length > 0 && (
              <p
                className="m-0 font-sans text-[13px] leading-[19px] text-ink-read"
                data-testid="detail-page-notes-cut"
              >
                This PDF has {pageNotes.totalPageCount ?? 400 + pageNotes.droppedPages.length}{' '}
                pages. Pages 401 onward were left out.
              </p>
            )}
            {pageNotes.rawText && (
              <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
                {pageNotes.rawText}
              </p>
            )}
          </section>
        )}

        {/* Abstract, when the source metadata includes one */}
        {abstractText && (
          <section
            className="flex flex-col gap-1.5 pb-4 border-b border-rule"
            aria-label="Abstract"
            data-testid="detail-abstract"
          >
            <h3 className="m-0 font-sans text-[11.5px] uppercase tracking-[0.08em] text-muted">
              Abstract
            </h3>
            <p className="m-0 font-sans text-[14px] leading-[22px] text-ink-read">
              {abstractText}
            </p>
          </section>
        )}

        {/* Suspected duplicates (Requirements 3.4, 3.7) */}
        {suspectedDuplicateIds.length > 0 && (
          <section
            className="p-3 rounded-[6px] border border-evidence/50 bg-evidence/10 flex flex-col gap-2"
            aria-label="Suspected duplicates"
            data-testid="detail-suspected-duplicates"
          >
            <h3 className="m-0 font-sans text-[11px] uppercase tracking-[0.08em] text-evidence">
              Suspected duplicates
            </h3>
            <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
              {suspectedDuplicateIds.map((dupId) => {
                const dupEntry = entryById.get(dupId);
                const dupTitle = dupEntry
                  ? extractPublicationTitle(dupEntry.metadata) || dupId
                  : dupId;
                return (
                  <li
                    key={dupId}
                    className="flex flex-wrap items-center justify-between gap-2 text-[13px]"
                    data-testid={`suspected-duplicate-${dupId}`}
                  >
                    {onSelectEntry ? (
                      <button
                        type="button"
                        onClick={() => onSelectEntry(dupId)}
                        className="text-left font-sans text-ink-strong underline hover:text-accent bg-transparent border-0 p-0 cursor-pointer"
                      >
                        {dupTitle}
                      </button>
                    ) : (
                      <span className="font-sans text-ink-strong">{dupTitle}</span>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={dismissingDupId === dupId}
                      onClick={() => void handleDismissDuplicate(dupId)}
                      data-testid={`btn-dismiss-duplicate-${dupId}`}
                    >
                      Not duplicates
                    </Button>
                  </li>
                );
              })}
            </ul>
            {duplicateError && (
              <div
                className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                role="alert"
                data-testid="detail-duplicate-error"
              >
                {duplicateError}
              </div>
            )}
          </section>
        )}

        {/* Section 1: Metadata & Verification (Requirements 7.6, 7.7, 7.10) */}
        <section
          className="flex flex-col gap-3 pb-4 border-b border-rule"
          aria-label="Metadata and verification"
          data-testid="detail-metadata-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 font-sans text-[11.5px] uppercase tracking-[0.08em] text-muted">
              Metadata &amp; Verification
            </h3>
            <Button
              size="sm"
              variant="secondary"
              loading={verifying}
              onClick={() => void handleVerify()}
              data-testid="btn-verify-entry"
            >
              {showRetryVerification ? 'Retry verification' : 'Verify'}
            </Button>
          </div>

          {verifyError && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
              role="alert"
              data-testid="detail-verify-error"
            >
              {verifyError}
            </div>
          )}

          {verificationMissing.length > 0 && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-evidence/50 bg-evidence/10 font-sans text-[12.5px] text-ink-strong"
              data-testid="detail-verification-missing"
            >
              Missing required citation fields: {verificationMissing.join(', ')}
            </div>
          )}

          {verificationNote && (
            <p
              className="m-0 font-sans text-[12.5px] text-ink-3"
              data-testid="detail-verification-note"
            >
              {verificationNote}
            </p>
          )}

          {/* Side-by-side Mismatch Diff Panel (Requirements 7.6, 7.7) */}
          {(currentEntry.verificationStatus === 'mismatch' || verificationDiffs.length > 0) &&
            verificationDiffs.length > 0 && (
              <div
                className="p-3 rounded-[6px] border border-evidence/50 bg-paper flex flex-col gap-2.5"
                data-testid="detail-mismatch-panel"
              >
                <p className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-evidence">
                  Metadata mismatch — choose stored or registry value
                </p>
                {verificationDiffs.map((diff) => (
                  <div
                    key={diff.field}
                    className="border-t border-rule pt-2 first:border-t-0 first:pt-0 flex flex-col gap-1.5"
                    data-testid={`mismatch-diff-${diff.field}`}
                  >
                    <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                      {COMPARED_FIELD_LABELS[diff.field]}
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      <div
                        className="p-2 rounded-[6px] border border-rule-2 bg-panel flex flex-col justify-between gap-2"
                        data-testid={`mismatch-stored-${diff.field}`}
                      >
                        <div>
                          <div className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                            Stored
                          </div>
                          <div className="mt-0.5 font-sans text-[12.5px] text-ink-strong break-words">
                            {diff.entryValue || '(empty)'}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={savingMeta}
                          onClick={() => void handleChooseMismatch(diff, 'stored')}
                          data-testid={`btn-mismatch-keep-${diff.field}`}
                        >
                          Keep stored
                        </Button>
                      </div>

                      <div
                        className="p-2 rounded-[6px] border border-rule-2 bg-panel flex flex-col justify-between gap-2"
                        data-testid={`mismatch-registry-${diff.field}`}
                      >
                        <div>
                          <div className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                            Registry
                          </div>
                          <div className="mt-0.5 font-sans text-[12.5px] text-ink-strong break-words">
                            {diff.registryValue || '(empty)'}
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={savingMeta}
                          onClick={() => void handleChooseMismatch(diff, 'registry')}
                          data-testid={`btn-mismatch-use-registry-${diff.field}`}
                        >
                          Use registry
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

          {/* Editable Publication_Metadata Form */}
          <form
            onSubmit={(e) => void handleSaveMetadata(e)}
            className="flex flex-col gap-2"
            data-testid="detail-metadata-form"
          >
            <label className="flex flex-col gap-1">
              <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                Title
              </span>
              <TextInput
                value={metaDraft.title}
                onChange={(e) => setMetaDraft((d) => ({ ...d, title: e.target.value }))}
                data-testid="input-meta-title"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                Authors (comma-separated)
              </span>
              <TextInput
                value={metaDraft.authors}
                onChange={(e) => setMetaDraft((d) => ({ ...d, authors: e.target.value }))}
                data-testid="input-meta-authors"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  Year
                </span>
                <TextInput
                  value={metaDraft.year}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, year: e.target.value }))}
                  data-testid="input-meta-year"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  Container
                </span>
                <TextInput
                  value={metaDraft.container}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, container: e.target.value }))}
                  data-testid="input-meta-container"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  DOI
                </span>
                <TextInput
                  value={metaDraft.doi}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, doi: e.target.value }))}
                  data-testid="input-meta-doi"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  URL
                </span>
                <TextInput
                  value={metaDraft.url}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, url: e.target.value }))}
                  data-testid="input-meta-url"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  Volume
                </span>
                <TextInput
                  value={metaDraft.volume}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, volume: e.target.value }))}
                  data-testid="input-meta-volume"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  Issue
                </span>
                <TextInput
                  value={metaDraft.issue}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, issue: e.target.value }))}
                  data-testid="input-meta-issue"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                  Pages
                </span>
                <TextInput
                  value={metaDraft.pages}
                  onChange={(e) => setMetaDraft((d) => ({ ...d, pages: e.target.value }))}
                  data-testid="input-meta-pages"
                />
              </label>
            </div>

            {metaError && (
              <div
                className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                role="alert"
                data-testid="detail-metadata-error"
              >
                {metaError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="submit"
                size="sm"
                variant="primary"
                loading={savingMeta}
                data-testid="btn-save-metadata"
              >
                Save metadata
              </Button>
            </div>
          </form>
        </section>

        {/* Section 2: Eleven Dimensions & Evidence Items */}
        <section
          className="flex flex-col gap-3 pb-4 border-b border-rule"
          aria-label="Evidence dimensions"
          data-testid="detail-dimensions-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 font-sans text-[11.5px] uppercase tracking-[0.08em] text-muted">
              Evidence Record (11 Dimensions)
            </h3>
            <Button
              size="sm"
              variant="secondary"
              loading={extracting}
              disabled={currentEntry.contentState !== 'full-text'}
              title={
                isMetadataOnly
                  ? 'AI extraction is unavailable because no text is attached.'
                  : undefined
              }
              onClick={() => void handleRunExtraction()}
              data-testid="btn-run-ai-extraction"
            >
              Run AI extraction
            </Button>
          </div>

          {isMetadataOnly && (
            <p
              className="m-0 font-sans text-[12.5px] text-ink-3"
              data-testid="detail-extraction-unavailable"
            >
              AI extraction is unavailable because no text is attached.
            </p>
          )}

          {extracting && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-rule-strong bg-sunken/70 text-ink-2 font-sans text-[11.5px] uppercase tracking-[0.06em]"
              role="status"
              data-testid="detail-extraction-running"
            >
              Extracting evidence from paper text…
            </div>
          )}

          {extractSummary && !extracting && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-rule-strong bg-panel text-ink-2 font-sans text-[12.5px] flex items-center justify-between gap-2"
              role="status"
              data-testid="detail-extraction-summary"
            >
              <span>{extractSummary}</span>
              <button
                type="button"
                onClick={() => setExtractSummary(null)}
                className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted hover:text-ink-strong cursor-pointer bg-transparent border-0 p-0"
                aria-label="Dismiss extraction summary"
              >
                Dismiss
              </button>
            </div>
          )}

          {extractError && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
              role="alert"
              data-testid="detail-extraction-error"
            >
              {extractError}
            </div>
          )}

          {undoAcceptAll && (
            <div
              className="px-3 py-2 rounded-[6px] border border-topic/40 bg-topic-soft/30 flex flex-wrap items-center justify-between gap-2"
              data-testid="detail-undo-accept-all-bar"
            >
              <span className="font-sans text-[12.5px] text-ink-strong">
                Accepted {undoAcceptAll.token.acceptedItemIds.length}{' '}
                {undoAcceptAll.token.acceptedItemIds.length === 1 ? 'proposal' : 'proposals'} in{' '}
                {dimensionLabel(undoAcceptAll.dimensionId)}.
              </span>
              <Button
                size="sm"
                variant="secondary"
                loading={undoingAcceptAll}
                onClick={() => void handleUndoAcceptAll()}
                data-testid="btn-undo-accept-all"
              >
                Undo accept all
              </Button>
            </div>
          )}

          {acceptAllError && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
              role="alert"
              data-testid="detail-accept-all-error"
            >
              {acceptAllError}
            </div>
          )}

          <div className="flex flex-col">
            {dimensions.map((dim) => {
              const candidateCount = dim.items.filter((i) => i.reviewStatus === 'candidate').length;
              const dimErr = dimensionErrors[dim.dimensionId] ?? null;
              const isDimBusy = Boolean(dimensionBusy[dim.dimensionId]);

              return (
                <div
                  key={dim.dimensionId}
                  className="py-3 border-t border-rule first:border-t-0 first:pt-0 flex flex-col gap-2"
                  data-testid={`detail-dimension-${dim.dimensionId}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-sans text-[14px] font-medium text-ink-strong">
                        {dimensionLabel(dim.dimensionId)}
                      </span>
                      <span
                        className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-3"
                        data-testid={`dimension-state-badge-${dim.dimensionId}`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${dimensionStateDotClass(dim.state)}`}
                          aria-hidden="true"
                        />
                        {dimensionStateLabel(dim.state)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {candidateCount > 0 && (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={isDimBusy}
                          onClick={() => void handleAcceptAll(dim.dimensionId)}
                          data-testid={`btn-accept-all-${dim.dimensionId}`}
                        >
                          Accept all ({candidateCount})
                        </Button>
                      )}

                      <select
                        value={dim.state}
                        disabled={isDimBusy}
                        aria-label={`State for ${dimensionLabel(dim.dimensionId)}`}
                        onChange={(e) =>
                          void handleDimensionStateChange(
                            dim.dimensionId,
                            e.target.value as DimensionState,
                          )
                        }
                        className="h-7 px-2 rounded-[6px] border border-rule-2 bg-panel font-sans text-[11px] text-ink-strong"
                        data-testid={`select-dimension-state-${dim.dimensionId}`}
                      >
                        {DIMENSION_STATES.map((st) => {
                          const allowed = st === dim.state || canSetDimensionState(st, dim.items);
                          if (st === 'pending' && dim.state !== 'pending') return null;
                          return (
                            <option key={st} value={st} disabled={!allowed}>
                              {dimensionStateLabel(st)}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  </div>

                  {dim.reason && (
                    <p className="m-0 font-sans text-[12px] text-ink-3">{dim.reason}</p>
                  )}

                  {dimErr && (
                    <div
                      className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12px]"
                      role="alert"
                      data-testid={`detail-dimension-error-${dim.dimensionId}`}
                    >
                      {dimErr}
                    </div>
                  )}

                  {dim.items.length > 0 && (
                    <ul className="m-0 p-0 list-none flex flex-col">
                      {dim.items.map((item) => {
                        const isEditing = editingItemId === item.id;
                        const busy = Boolean(itemBusy[item.id]);
                        const err = itemErrors[item.id] ?? null;

                        return (
                          <li
                            key={item.id}
                            className={`pt-2.5 mt-2.5 border-t border-rule-2 first:border-t-0 first:pt-0 first:mt-0 flex flex-col gap-1.5 ${
                              item.reviewStatus === 'rejected' ? 'opacity-60' : ''
                            }`}
                            data-testid={`evidence-item-${item.id}`}
                          >
                            {/* Status + kind + variable role */}
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span
                                className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-3"
                                data-testid={
                                  item.reviewStatus === 'candidate'
                                    ? `item-ai-proposal-${item.id}`
                                    : `item-status-${item.id}`
                                }
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${reviewStatusDotClass(item.reviewStatus)}`}
                                  aria-hidden="true"
                                />
                                {reviewStatusLabel(item.reviewStatus)}
                              </span>
                              <span className="font-sans text-[12px] text-muted">
                                {item.itemKind}
                              </span>
                              {item.variableRole && (
                                <span className="font-sans text-[11px] text-ink-3">
                                  ({item.variableRole})
                                </span>
                              )}
                            </div>

                            {/* Text or inline edit form */}
                            {isEditing ? (
                              <div
                                className="flex flex-col gap-2 pt-1"
                                data-testid={`item-edit-form-${item.id}`}
                              >
                                <textarea
                                  value={editText}
                                  onChange={(e) => setEditText(e.target.value)}
                                  rows={3}
                                  aria-label="Evidence item text"
                                  className="w-full p-2 rounded-[6px] border border-rule-2 bg-paper font-sans text-[13px] text-ink-strong"
                                  data-testid={`input-item-text-${item.id}`}
                                />
                                <div className="grid grid-cols-2 gap-2">
                                  <select
                                    value={editKind}
                                    onChange={(e) => setEditKind(e.target.value as ItemKind)}
                                    aria-label="Item kind"
                                    className="h-7 px-2 rounded-[6px] border border-rule-2 bg-paper font-sans text-[11px] text-ink-strong"
                                    data-testid={`select-item-kind-${item.id}`}
                                  >
                                    {ITEM_KINDS.map((k) => (
                                      <option key={k} value={k}>
                                        {k}
                                      </option>
                                    ))}
                                  </select>

                                  <select
                                    value={editConfidence}
                                    onChange={(e) => setEditConfidence(e.target.value as Confidence)}
                                    aria-label="Confidence"
                                    className="h-7 px-2 rounded-[6px] border border-rule-2 bg-paper font-sans text-[11px] text-ink-strong"
                                    data-testid={`select-item-confidence-${item.id}`}
                                  >
                                    {CONFIDENCES.map((c) => (
                                      <option key={c} value={c}>
                                        {CONFIDENCE_LABELS[c]}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                {item.dimensionId === 'variables' && (
                                  <TextInput
                                    value={editVariableRole}
                                    onChange={(e) => setEditVariableRole(e.target.value)}
                                    placeholder="Variable role (optional)"
                                    data-testid={`input-item-variable-role-${item.id}`}
                                  />
                                )}
                                <div className="flex items-center gap-1.5">
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    loading={busy}
                                    onClick={() => void handleSaveItemEdit(item)}
                                    data-testid={`btn-item-save-${item.id}`}
                                  >
                                    Save
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => setEditingItemId(null)}
                                    data-testid={`btn-item-cancel-${item.id}`}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <p
                                className={`m-0 font-sans text-[13px] leading-[19px] text-ink-strong ${
                                  item.reviewStatus === 'rejected' ? 'line-through' : ''
                                }`}
                                data-testid={`item-text-${item.id}`}
                              >
                                {item.text}
                              </p>
                            )}

                            {/* Quoted passage + Confidence label (Requirement 11.8) */}
                            <div className="flex flex-wrap items-baseline justify-between gap-2 pt-0.5">
                              {item.anchor ? (
                                onOpenAnchor ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenAnchor(item.anchor!)}
                                    className="text-left font-sans italic text-[12px] leading-[17px] text-ink-3 hover:text-accent bg-transparent border-0 p-0 cursor-pointer flex-1 min-w-0"
                                    data-testid={`btn-open-anchor-${item.id}`}
                                  >
                                    &ldquo;{item.anchor.quote}&rdquo; (p. {item.anchor.page})
                                  </button>
                                ) : (
                                  <span
                                    className="font-sans italic text-[12px] leading-[17px] text-ink-3 flex-1 min-w-0"
                                    data-testid={`item-quote-${item.id}`}
                                  >
                                    &ldquo;{item.anchor.quote}&rdquo; (p. {item.anchor.page})
                                  </span>
                                )
                              ) : (
                                <span className="font-sans text-[11px] text-muted">
                                  Publication metadata
                                </span>
                              )}

                              <span
                                className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-3 shrink-0"
                                data-testid={`item-confidence-${item.id}`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${confidenceDotClass(item.confidence)}`}
                                  aria-hidden="true"
                                />
                                {CONFIDENCE_LABELS[item.confidence]}
                              </span>
                            </div>

                            {/* Item review actions */}
                            {!isEditing && (
                              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                {item.reviewStatus === 'candidate' && (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      loading={busy}
                                      onClick={() => void handleItemAction(item, 'accept')}
                                      data-testid={`btn-item-accept-${item.id}`}
                                    >
                                      Accept
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      disabled={busy}
                                      onClick={() => startEditItem(item)}
                                      data-testid={`btn-item-edit-${item.id}`}
                                    >
                                      Edit
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      loading={busy}
                                      onClick={() => void handleItemAction(item, 'reject')}
                                      data-testid={`btn-item-reject-${item.id}`}
                                    >
                                      Reject
                                    </Button>
                                  </>
                                )}

                                {item.reviewStatus === 'accepted' && (
                                  <>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      loading={busy}
                                      onClick={() => void handleItemAction(item, 'verify')}
                                      data-testid={`btn-item-verify-${item.id}`}
                                    >
                                      Mark as checked
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      disabled={busy}
                                      onClick={() => startEditItem(item)}
                                      data-testid={`btn-item-edit-${item.id}`}
                                    >
                                      Edit
                                    </Button>
                                  </>
                                )}

                                {item.reviewStatus === 'verified' && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => startEditItem(item)}
                                    data-testid={`btn-item-edit-${item.id}`}
                                  >
                                    Edit
                                  </Button>
                                )}
                              </div>
                            )}

                            {err && (
                              <div
                                className="px-2 py-1 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12px]"
                                role="alert"
                                data-testid={`item-error-${item.id}`}
                              >
                                {err}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 3: Quality, Project Inclusions & Relevance (Reqs 15.5, 15.6, 16.3, 16.4, 16.6) */}
        <section
          className="flex flex-col gap-3 pb-4 border-b border-rule"
          aria-label="Quality and project inclusions"
          data-testid="detail-quality-inclusions-section"
        >
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`quality-select-${entry.id}`}
              className="font-sans text-[11.5px] uppercase tracking-[0.08em] text-muted"
            >
              Source quality
            </label>
            <select
              id={`quality-select-${entry.id}`}
              value={currentEntry.sourceQuality}
              disabled={savingQuality}
              onChange={(e) => void handleQualityChange(e.target.value as SourceQuality)}
              className="h-8 px-2 rounded-[6px] border border-rule-2 bg-paper font-sans text-[11px] text-ink-strong max-w-[200px]"
              data-testid="select-source-quality"
            >
              {QUALITY_OPTIONS.map((q) => (
                <option key={q} value={q}>
                  {qualityLabel(q)}
                </option>
              ))}
            </select>
            {qualityError && (
              <div
                className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                role="alert"
                data-testid="detail-quality-error"
              >
                {qualityError}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 font-sans text-[11.5px] uppercase tracking-[0.08em] text-muted">
                Project inclusions &amp; relevance
              </h3>
              {activeProjectId && (!activeInclusion || activeInclusion.status === 'rejected') && (
                <Button
                  size="sm"
                  variant="secondary"
                  loading={includingActive}
                  onClick={() => void handleIncludeInActiveProject()}
                  data-testid="btn-include-in-active-project"
                >
                  Include in current project
                </Button>
              )}
            </div>

            {includeActiveError && (
              <div
                className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                role="alert"
                data-testid="detail-include-active-error"
              >
                {includeActiveError}
              </div>
            )}

            {inclusions.length === 0 ? (
              <p className="m-0 font-sans text-[13px] text-ink-3" data-testid="detail-no-inclusions">
                Not included in any project yet.
              </p>
            ) : (
              <ul
                className="m-0 p-0 list-none flex flex-col"
                data-testid="detail-inclusions-list"
              >
                {inclusions.map((inc) => {
                  const projectName =
                    inc.projectTitle ?? projectTitleById.get(inc.projectId) ?? inc.projectId;
                  const busy = Boolean(inclusionBusy[inc.projectId]);
                  const incErr = inclusionErrors[inc.projectId] ?? null;

                  return (
                    <li
                      key={inc.projectId}
                      className="py-2.5 border-t border-rule first:border-t-0 first:pt-0 flex flex-col gap-2"
                      data-testid={`detail-inclusion-${inc.projectId}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className="font-sans text-[13.5px] font-medium text-ink-strong">
                            {projectName}
                          </span>
                          <span
                            className="inline-flex items-center gap-1.5 font-sans text-[12px] text-ink-3"
                            data-testid={`detail-inclusion-status-${inc.projectId}`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${inclusionStatusDotClass(inc.status)}`}
                              aria-hidden="true"
                            />
                            {inclusionStatusLabel(inc.status)}
                          </span>
                          <span className="font-sans text-[12px] text-muted">
                            Origin: {originLabel(inc.origin)}
                          </span>
                        </div>

                        <label className="flex items-center gap-1.5">
                          <span className="font-sans text-[12px] text-muted">
                            Relevance:
                          </span>
                          <select
                            value={inc.relevance}
                            disabled={busy}
                            aria-label={`Source relevance for ${projectName}`}
                            onChange={(e) =>
                              void handleRelevanceChange(
                                inc.projectId,
                                e.target.value as SourceRelevance,
                              )
                            }
                            className="h-7 px-2 rounded-[6px] border border-rule-2 bg-panel font-sans text-[11px] text-ink-strong"
                            data-testid={`select-inclusion-relevance-${inc.projectId}`}
                          >
                            {RELEVANCE_OPTIONS.map((rel) => (
                              <option key={rel} value={rel}>
                                {relevanceLabel(rel)}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      {inc.origin === 'ai' && inc.reason && (
                        <p
                          className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read"
                          data-testid={`detail-inclusion-reason-${inc.projectId}`}
                        >
                          {inc.reason}
                        </p>
                      )}

                      {inc.status === 'candidate' && (
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={busy}
                            onClick={() => void handleInclusionStatusChange(inc.projectId, 'accepted')}
                            data-testid={`btn-inclusion-accept-${inc.projectId}`}
                          >
                            Accept
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={busy}
                            onClick={() => void handleInclusionStatusChange(inc.projectId, 'rejected')}
                            data-testid={`btn-inclusion-reject-${inc.projectId}`}
                          >
                            Reject
                          </Button>
                        </div>
                      )}

                      {incErr && (
                        <div
                          className="px-2 py-1 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12px]"
                          role="alert"
                          data-testid={`detail-inclusion-error-${inc.projectId}`}
                        >
                          {incErr}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Section 4: Delete Entry with Project-Naming Confirmation (Requirements 1.7, 1.13) */}
        <section
          className="flex flex-col gap-2 pb-4"
          aria-label="Delete library entry"
          data-testid="detail-delete-section"
        >
          {!confirmingDelete ? (
            <div>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  setDeleteError(null);
                  setConfirmingDelete(true);
                }}
                data-testid="btn-delete-entry"
              >
                Delete entry
              </Button>
            </div>
          ) : (
            <ConfirmDialog
              testId="delete-confirmation-panel"
              confirmTestId="btn-delete-confirm"
              cancelTestId="btn-delete-cancel"
              title={`Delete “${title}” from your library?`}
              confirmLabel="Confirm delete"
              busy={deleting}
              onCancel={() => {
                setConfirmingDelete(false);
                setDeleteError(null);
              }}
              onConfirm={() => void handleConfirmDelete()}
            >
              {inclusions.length > 0 ? (
                <div className="font-sans text-[13px] text-ink-read">
                  <p className="m-0">This entry is included in the following projects:</p>
                  <ul
                    className="mt-1 mb-0 pl-5 list-disc"
                    data-testid="delete-confirmation-projects"
                  >
                    {inclusions.map((inc) => (
                      <li key={inc.projectId}>
                        {inc.projectTitle ?? projectTitleById.get(inc.projectId) ?? inc.projectId}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p
                  className="m-0 font-sans text-[13px] text-ink-read"
                  data-testid="delete-confirmation-no-projects"
                >
                  No project includes this entry.
                </p>
              )}

              {deleteError && (
                <div
                  className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
                  role="alert"
                  data-testid="detail-delete-error"
                >
                  {deleteError}
                </div>
              )}
            </ConfirmDialog>
          )}
        </section>
      </div>
    </div>
  );
}
