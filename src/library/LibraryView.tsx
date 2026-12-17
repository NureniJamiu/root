/**
 * `LibraryView` — the Researcher's personal Evidence_Library screen.
 *
 * Displays all Library_Entries owned by the Researcher across projects with:
 *   - Title, authors, publication year, container (all rendered as plain text)
 *   - Origin badge (`researcher`, `import`, `ai`) (Requirement 15.8)
 *   - Content_State label (`"Reference only, no text"` for `metadata-only`
 *     plus an Attach PDF action and unavailable AI extraction indicator;
 *     `"Processing"`, `"Full text"`, `"Failed"`) (Requirements 6.2, 6.6)
 *   - Active/latest Ingestion_Job status, Pipeline_Stage, creation time to the
 *     minute in local time, and failure stage + plain-language reason + Retry
 *     button for failed jobs (Requirements 4.2, 4.3, 4.4, 4.5, 4.11)
 *   - Source_Quality label on the entry and each Project_Inclusion's project
 *     name, Inclusion_Status, Origin, AI reason (plain text), and separately
 *     labelled Source_Relevance (Requirements 15.8, 16.5)
 *
 * Polling (Requirements 4.2–4.5, 4.7, 4.9, 6.6):
 *   - Polls `listEntries` and `listJobs` every ~3 s ONLY while any displayed
 *     job has status `queued` or `running`, stopping automatically once no
 *     active jobs remain.
 *   - Updates rows in place by stable key (`entry.id`) without toggling a
 *     loading overlay or unmounting rows, so focus, selection, and open panels
 *     stay intact and the canvas/documents are never blocked.
 *
 * Extension slots for downstream tasks:
 *   - `entryPointsSlot`: Task 14.2 Entry_Point controls (upload, DOI, URL,
 *     Library_Search, BibTeX/RIS import/export).
 *   - `renderDetail`: Task 14.3 Entry detail view when an entry is selected.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ReactNode } from 'react';

import type { PassageAnchor } from '../data/anchor';
import type {
  ContentState,
  IngestionStage,
  JobStatus,
} from '../lib/library-store';
import { showError, showInfo, showLoading, showProcessing, showSuccess } from '../app/Toasts';
import { Button } from '../ui/Button';
import * as libraryApi from './api';
import type {
  InclusionStatus,
  IngestionJob,
  LibraryEntrySummary,
  Origin,
  ProjectInclusion,
  SourceQuality,
  SourceRelevance,
} from './api';
import { DiscoverPapersControl } from './DiscoverPapersControl';
import { LibraryEntryDetail } from './LibraryEntryDetail';
import { LibraryEntryPoints } from './LibraryEntryPoints';
import { libraryActions, useLibraryStore } from './useLibraryStore';

/** Default polling interval while any displayed job is `queued` or `running` (~3 s). */
export const LIBRARY_POLL_INTERVAL_MS = 3_000;

export interface LibraryProjectSummary {
  readonly id: string;
  readonly title: string;
}

export interface LibraryViewProps {
  /** All projects owned by the signed-in Researcher (used to resolve inclusion project names). */
  readonly projects?: readonly LibraryProjectSummary[];
  /** Currently active project id in the workspace, if any. */
  readonly activeProjectId?: string | null;
  /** Controlled selected entry id (for Task 14.3 detail pane / external links). */
  readonly selectedEntryId?: string | null;
  /** Called when the user selects or deselects an entry row. */
  readonly onSelectEntry?: (entryId: string | null) => void;
  /** Called when the user closes/leaves the Library view back to the workspace. */
  readonly onClose?: () => void;
  /** Slot for Task 14.2 Entry_Point controls (upload, DOI, URL, search, import/export). */
  readonly entryPointsSlot?: ReactNode;
  /** Slot for Task 14.3 entry detail view rendered alongside the list when an entry is selected. */
  readonly renderDetail?: ((entry: LibraryEntrySummary, onClose: () => void) => ReactNode) | null;
  /** Called when the user clicks a passage anchor in the detail view to open SourceReader. */
  readonly onOpenAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  /** Override polling interval in ms (defaults to `LIBRARY_POLL_INTERVAL_MS` = 3000 ms). */
  readonly pollIntervalMs?: number;
  /** Optional custom Attach PDF handler; defaults to calling `libraryApi.attachPdf`. */
  readonly onAttachPdf?: (entryId: string, file: File) => Promise<void> | void;
}

/* -------------------------------------------------------------------------- */
/* Pure formatting helpers                                                    */
/* -------------------------------------------------------------------------- */

const LOCAL_MINUTE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** Format an ISO timestamp to the minute in the Researcher's local time (Requirement 4.2). */
export function formatLocalDateTimeToMinute(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return LOCAL_MINUTE_FORMATTER.format(date);
}

/** Human-readable label for a Library_Entry's Content_State (Requirement 6.2). */
export function contentStateLabel(state: ContentState): string {
  switch (state) {
    case 'metadata-only':
      return 'Reference only, no text';
    case 'processing':
      return 'Processing';
    case 'full-text':
      return 'Full text';
    case 'failed':
      return 'Failed';
  }
}

export function originLabel(origin: Origin): string {
  switch (origin) {
    case 'researcher':
      return 'Researcher';
    case 'import':
      return 'Import';
    case 'ai':
      return 'AI';
  }
}

export function qualityLabel(quality: SourceQuality): string {
  switch (quality) {
    case 'high':
      return 'High';
    case 'moderate':
      return 'Moderate';
    case 'low':
      return 'Low';
    case 'not-assessed':
      return 'Not assessed';
  }
}

export function relevanceLabel(relevance: SourceRelevance): string {
  switch (relevance) {
    case 'high':
      return 'High';
    case 'moderate':
      return 'Moderate';
    case 'low':
      return 'Low';
    case 'not-assessed':
      return 'Not assessed';
  }
}

export function inclusionStatusLabel(status: InclusionStatus): string {
  switch (status) {
    case 'accepted':
      return 'Accepted';
    case 'candidate':
      return 'Candidate';
    case 'rejected':
      return 'Rejected';
  }
}

export function jobStatusLabel(status: JobStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
  }
}

export function pipelineStageLabel(stage: IngestionStage): string {
  switch (stage) {
    case 'ingesting':
      return 'Ingesting';
    case 'processing':
      return 'Processing';
    case 'metadata':
      return 'Metadata';
    case 'verifying':
      return 'Verifying';
    case 'extracting':
      return 'Extracting';
    case 'indexing':
      return 'Indexing';
  }
}

/** Pick the most recent Ingestion_Job for `entryId` from `jobsById`. */
export function latestJobForEntry(
  entryId: string,
  jobsById: Readonly<Record<string, IngestionJob>>,
): IngestionJob | null {
  let latest: IngestionJob | null = null;
  for (const job of Object.values(jobsById)) {
    if (job.entryId !== entryId) continue;
    if (!latest || job.createdAt > latest.createdAt || (job.createdAt === latest.createdAt && job.updatedAt > latest.updatedAt)) {
      latest = job;
    }
  }
  return latest;
}

/** Whether any displayed entry has a `queued` or `running` Ingestion_Job. */
export function hasActiveIngestionJob(
  entries: readonly LibraryEntrySummary[],
  jobsById: Readonly<Record<string, IngestionJob>>,
): boolean {
  for (const entry of entries) {
    const job = latestJobForEntry(entry.id, jobsById);
    const status = job?.status ?? entry.jobStatus;
    if (status === 'queued' || status === 'running') return true;
  }
  return false;
}

interface ParsedMetadata {
  readonly title: string;
  readonly authors: string | null;
  readonly year: string | null;
  readonly container: string | null;
}

function readMetadata(metadata: Readonly<Record<string, unknown>>): ParsedMetadata {
  const rawTitle = typeof metadata.title === 'string' ? metadata.title.trim() : '';
  const title = rawTitle || 'Untitled source';

  let authors: string | null = null;
  if (Array.isArray(metadata.authors)) {
    const list = metadata.authors
      .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      .map((a) => a.trim());
    if (list.length > 0) authors = list.join(', ');
  } else if (typeof metadata.authors === 'string' && metadata.authors.trim()) {
    authors = metadata.authors.trim();
  }

  let year: string | null = null;
  if (typeof metadata.year === 'number' && Number.isFinite(metadata.year)) {
    year = String(metadata.year);
  } else if (typeof metadata.year === 'string' && metadata.year.trim()) {
    year = metadata.year.trim();
  } else if (typeof metadata.date === 'string') {
    const match = /\b(\d{4})\b/.exec(metadata.date);
    if (match) year = match[1]!;
  }

  const container =
    typeof metadata.container === 'string' && metadata.container.trim()
      ? metadata.container.trim()
      : null;

  return { title, authors, year, container };
}

/* -------------------------------------------------------------------------- */
/* Badge style helpers                                                        */
/* -------------------------------------------------------------------------- */

function contentStateBadgeClass(state: ContentState): string {
  switch (state) {
    case 'full-text':
      return 'border-finding/40 text-finding bg-finding/5';
    case 'processing':
      return 'border-topic/40 text-topic bg-topic-soft/40';
    case 'metadata-only':
      return 'border-rule-strong text-ink-3 bg-sunken';
    case 'failed':
      return 'border-danger/50 text-danger bg-danger-soft';
  }
}

function jobStatusBadgeClass(status: JobStatus): string {
  switch (status) {
    case 'queued':
      return 'border-rule-strong text-ink-2 bg-sunken';
    case 'running':
      return 'border-topic/40 text-topic bg-topic-soft/40';
    case 'succeeded':
      return 'border-finding/40 text-finding bg-finding/5';
    case 'failed':
      return 'border-danger/50 text-danger bg-danger-soft';
  }
}

function inclusionStatusBadgeClass(status: InclusionStatus): string {
  switch (status) {
    case 'accepted':
      return 'border-finding/40 text-finding bg-finding/5';
    case 'candidate':
      return 'border-evidence/50 text-evidence bg-evidence/10';
    case 'rejected':
      return 'border-rule-strong text-muted bg-sunken';
  }
}

/* -------------------------------------------------------------------------- */
/* Row component                                                              */
/* -------------------------------------------------------------------------- */

interface ResolvedInclusion {
  readonly inclusion: ProjectInclusion;
  readonly projectTitle: string;
}

interface LibraryEntryRowProps {
  readonly entry: LibraryEntrySummary;
  readonly job: IngestionJob | null;
  readonly inclusions: readonly ResolvedInclusion[];
  readonly isSelected: boolean;
  readonly isExportSelected: boolean;
  readonly onSelect: (entryId: string) => void;
  readonly onToggleExportSelect: (entryId: string) => void;
  readonly onAttachFile: (entryId: string, file: File) => void;
  readonly onRetryJob: (entryId: string, jobId: string) => void;
  readonly attaching: boolean;
  readonly retrying: boolean;
}

function LibraryEntryRow({
  entry,
  job,
  inclusions,
  isSelected,
  isExportSelected,
  onSelect,
  onToggleExportSelect,
  onAttachFile,
  onRetryJob,
  attaching,
  retrying,
}: LibraryEntryRowProps): JSX.Element {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const meta = useMemo(() => readMetadata(entry.metadata), [entry.metadata]);

  const effectiveJobStatus: JobStatus | null = job?.status ?? entry.jobStatus;
  const effectiveJobStage: IngestionStage | null = job?.stage ?? entry.jobStage;
  const failedStage: IngestionStage | null =
    effectiveJobStatus === 'failed' ? (job?.failedStage ?? effectiveJobStage) : null;
  const failureReason: string | null = effectiveJobStatus === 'failed' ? (job?.reason ?? null) : null;
  const isMetadataOnly = entry.contentState === 'metadata-only';

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) onAttachFile(entry.id, file);
  };

  return (
    <article
      className={`border-b border-rule px-5 py-4 transition-colors ${
        isSelected ? 'bg-sunken/70 border-l-2 border-l-ink-strong' : 'bg-panel hover:bg-subtle/60'
      }`}
      data-testid={`library-entry-${entry.id}`}
      data-content-state={entry.contentState}
      data-selected={isSelected ? 'true' : 'false'}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        {/* Left: Export checkbox + Title, authors, year, container */}
        <div className="min-w-0 flex-1 flex items-start gap-2.5">
          <input
            type="checkbox"
            checked={isExportSelected}
            onChange={() => onToggleExportSelect(entry.id)}
            aria-label={`Select ${meta.title} for export`}
            data-testid={`checkbox-export-entry-${entry.id}`}
            className="mt-1 h-3.5 w-3.5 shrink-0 accent-ink-strong cursor-pointer"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onSelect(entry.id)}
                className="text-left font-sans text-[16px] leading-[22px] font-medium text-ink-strong hover:text-accent transition-colors cursor-pointer bg-transparent border-0 p-0 focus-visible:outline focus-visible:outline-1 focus-visible:outline-topic"
                data-testid={`library-entry-select-${entry.id}`}
              >
                {meta.title}
              </button>

              <span
                className="inline-flex items-center px-1.5 py-0.5 rounded-[6px] border border-rule-2 font-sans text-[11px] uppercase tracking-[0.06em] text-ink-3 bg-paper"
                data-testid={`library-entry-origin-${entry.id}`}
              >
                Origin: {originLabel(entry.origin)}
              </span>

              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded-[6px] border font-sans text-[11px] uppercase tracking-[0.06em] ${contentStateBadgeClass(entry.contentState)}`}
                data-testid={`library-entry-content-state-${entry.id}`}
              >
                {contentStateLabel(entry.contentState)}
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-sans text-[13px] leading-[19px] text-ink-read">
              {meta.authors && (
                <span data-testid={`library-entry-authors-${entry.id}`}>{meta.authors}</span>
              )}
              {meta.year && (
                <span className="font-sans text-[11px] text-ink-3" data-testid={`library-entry-year-${entry.id}`}>
                  ({meta.year})
                </span>
              )}
              {meta.container && (
                <span className="italic text-ink-3">{meta.container}</span>
              )}
            </div>
          </div>
        </div>

        {/* Right: Source_Quality + metadata-only actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-rule-2 bg-paper font-sans text-[11px] tracking-[0.04em] text-ink-2"
            data-testid={`library-entry-quality-${entry.id}`}
          >
            <span className="uppercase text-muted">Quality:</span>
            <span className="text-ink-strong">{qualityLabel(entry.sourceQuality)}</span>
          </span>

          {isMetadataOnly && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={handleFileChange}
                className="hidden"
                aria-label={`Attach PDF for ${meta.title}`}
                data-testid={`input-attach-pdf-${entry.id}`}
              />
              <Button
                size="sm"
                variant="secondary"
                loading={attaching}
                onClick={() => fileInputRef.current?.click()}
                data-testid={`btn-attach-pdf-${entry.id}`}
              >
                Attach PDF
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled
                title="AI extraction is unavailable because no text is attached."
                aria-label="Extract evidence unavailable: no text is attached"
                data-testid={`btn-extract-unavailable-${entry.id}`}
              >
                Extract (no text)
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Job progress / status / creation time / failure */}
      {effectiveJobStatus !== null && (
        <div
          className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px]"
          data-testid={`library-entry-job-${entry.id}`}
        >
          <span
            className={`inline-flex items-center px-1.5 py-0.5 rounded-[6px] border font-sans text-[11px] uppercase tracking-[0.06em] ${jobStatusBadgeClass(effectiveJobStatus)}`}
            data-testid={`library-entry-job-status-${entry.id}`}
          >
            Job: {jobStatusLabel(effectiveJobStatus)}
          </span>

          {effectiveJobStage !== null && (effectiveJobStatus === 'running' || effectiveJobStatus === 'queued') && (
            <span
              className="font-sans text-[11.5px] text-ink-2"
              data-testid={`library-entry-job-stage-${entry.id}`}
            >
              Stage: {pipelineStageLabel(effectiveJobStage)}
            </span>
          )}

          {job?.createdAt && (
            <span
              className="font-sans text-[11.5px] text-muted"
              data-testid={`library-entry-job-created-${entry.id}`}
            >
              Started {formatLocalDateTimeToMinute(job.createdAt)}
            </span>
          )}

          {effectiveJobStatus === 'failed' && (
            <div
              className="w-full mt-1 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[6px] border border-danger/40 bg-danger-soft text-danger"
              role="alert"
              data-testid={`library-entry-job-failure-${entry.id}`}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                {failedStage && (
                  <span
                    className="font-sans text-[11px] uppercase tracking-[0.06em] font-medium"
                    data-testid={`library-entry-failed-stage-${entry.id}`}
                  >
                    Failed in {pipelineStageLabel(failedStage)}:
                  </span>
                )}
                <span
                  className="font-sans text-[13px] leading-[18px]"
                  data-testid={`library-entry-failure-reason-${entry.id}`}
                >
                  {failureReason || 'Ingestion failed.'}
                </span>
              </div>
              {job && (
                <Button
                  size="sm"
                  variant="destructive"
                  loading={retrying}
                  onClick={() => onRetryJob(entry.id, job.id)}
                  data-testid={`btn-retry-job-${entry.id}`}
                >
                  Retry
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Project inclusions: project name, status, origin, AI reason (plain text), and separate Source_Relevance */}
      {inclusions.length > 0 && (
        <ul
          className="mt-3 pt-2.5 border-t border-rule m-0 p-0 list-none flex flex-col gap-1.5"
          aria-label="Project inclusions"
          data-testid={`library-entry-inclusions-${entry.id}`}
        >
          {inclusions.map(({ inclusion, projectTitle }) => (
            <li
              key={inclusion.projectId}
              className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-[12px]"
              data-testid={`library-entry-inclusion-${entry.id}-${inclusion.projectId}`}
            >
              <span className="font-sans text-[13px] font-medium text-ink-strong">
                {projectTitle}
              </span>
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded-[6px] border font-sans text-[11px] uppercase tracking-[0.06em] ${inclusionStatusBadgeClass(inclusion.status)}`}
              >
                {inclusionStatusLabel(inclusion.status)}
              </span>
              <span className="font-sans text-[11px] uppercase tracking-[0.04em] text-muted">
                Origin: {originLabel(inclusion.origin)}
              </span>
              <span
                className="font-sans text-[11px] tracking-[0.04em] text-ink-2"
                data-testid={`library-entry-relevance-${entry.id}-${inclusion.projectId}`}
              >
                <span className="uppercase text-muted">Relevance:</span>{' '}
                <span className="text-ink-strong">{relevanceLabel(inclusion.relevance)}</span>
              </span>
              {inclusion.origin === 'ai' && inclusion.reason && (
                <p
                  className="w-full m-0 font-sans text-[12.5px] leading-[18px] text-ink-read"
                  data-testid={`library-entry-ai-reason-${entry.id}-${inclusion.projectId}`}
                >
                  {inclusion.reason}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* LibraryView                                                                */
/* -------------------------------------------------------------------------- */

export function LibraryView({
  projects = [],
  activeProjectId = null,
  selectedEntryId: controlledSelectedId,
  onSelectEntry,
  onClose,
  entryPointsSlot,
  renderDetail,
  onOpenAnchor,
  pollIntervalMs = LIBRARY_POLL_INTERVAL_MS,
  onAttachPdf,
}: LibraryViewProps): JSX.Element {
  const entries = useLibraryStore((s) => s.entries);
  const jobsById = useLibraryStore((s) => s.jobsById);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);
  const loaded = useLibraryStore((s) => s.loaded);
  const loading = useLibraryStore((s) => s.loading);
  const storeError = useLibraryStore((s) => s.error);

  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);
  const selectedId = controlledSelectedId !== undefined ? controlledSelectedId : internalSelectedId;
  const selectEntry = useCallback(
    (id: string | null) => {
      if (controlledSelectedId === undefined) setInternalSelectedId(id);
      onSelectEntry?.(id);
    },
    [controlledSelectedId, onSelectEntry],
  );

  const [attachingIds, setAttachingIds] = useState<Readonly<Record<string, boolean>>>({});
  const [retryingIds, setRetryingIds] = useState<Readonly<Record<string, boolean>>>({});
  const [exportSelectedIds, setExportSelectedIds] = useState<ReadonlySet<string>>(() => new Set());

  const orderedExportIds = useMemo(
    () => entries.filter((e) => exportSelectedIds.has(e.id)).map((e) => e.id),
    [entries, exportSelectedIds],
  );

  const handleToggleExportSelect = useCallback((entryId: string) => {
    setExportSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  }, []);

  const handleSelectAllForExport = useCallback(() => {
    setExportSelectedIds(new Set(entries.map((e) => e.id)));
  }, [entries]);

  const handleClearExportSelection = useCallback(() => {
    setExportSelectedIds(new Set());
  }, []);

  const handleRefresh = useCallback(async () => {
    await libraryActions.refreshEntries();
    if (activeProjectId) {
      await libraryActions.loadProjectInclusions(activeProjectId).catch(() => {});
    }
  }, [activeProjectId]);

  // Project id -> title lookup for rendering every inclusion's project name.
  const projectTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.title || 'Untitled Project');
    return map;
  }, [projects]);

  // Keep activeProjectId synced in the library store when provided.
  useEffect(() => {
    if (activeProjectId !== null) {
      libraryActions.setActiveProject(activeProjectId);
    }
  }, [activeProjectId]);

  // Initial load of entries + jobs on mount. If entries are already loaded in
  // the store, refresh silently so existing rows are never unmounted.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active = true;

    async function loadInitial(): Promise<void> {
      const wasLoaded = useLibraryStore.getState().loaded;
      try {
        const [nextEntries, nextJobs] = await Promise.all([
          wasLoaded
            ? libraryApi.listEntries(signal)
            : libraryActions.loadEntries(signal),
          libraryApi.listJobs(undefined, signal).catch(() => null),
        ]);
        if (!active) return;
        if (wasLoaded) libraryActions.setEntries(nextEntries);
        if (nextJobs) libraryActions.setJobs(nextJobs);
      } catch {
        /* storeError is populated by loadEntries on first-load failure; silent refreshes keep prior rows */
      }
    }

    void loadInitial();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  // Load inclusions for each known project so every entry shows all its project inclusions.
  const projectIdsKey = useMemo(
    () => projects.map((p) => p.id).sort().join(','),
    [projects],
  );

  useEffect(() => {
    if (!projectIdsKey) return;
    const controller = new AbortController();
    const ids = projectIdsKey.split(',').filter(Boolean);
    void Promise.allSettled(
      ids.map((pid) => libraryActions.loadProjectInclusions(pid, controller.signal)),
    );
    return () => controller.abort();
  }, [projectIdsKey]);

  // Poll entries and jobs every ~3 s ONLY while any displayed job is `queued` or `running`.
  // Uses direct API calls + `setEntries`/`setJobs` so `loading` never flips and rows
  // update strictly in place without moving focus, selection, or open panels.
  const hasActiveJobs = useMemo(
    () => hasActiveIngestionJob(entries, jobsById),
    [entries, jobsById],
  );
  const pollInFlightRef = useRef(false);

  useEffect(() => {
    if (!hasActiveJobs) return undefined;
    const controller = new AbortController();

    const tick = async () => {
      if (pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const [nextEntries, nextJobs] = await Promise.all([
          libraryApi.listEntries(controller.signal),
          libraryApi.listJobs(undefined, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        libraryActions.setEntries(nextEntries);
        libraryActions.setJobs(nextJobs);
      } catch {
        /* ignore transient poll errors; next tick will retry */
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, pollIntervalMs);

    return () => {
      window.clearInterval(timer);
      controller.abort();
      pollInFlightRef.current = false;
    };
  }, [hasActiveJobs, pollIntervalMs]);

  // Build entryId -> resolved inclusions list across all projects.
  const inclusionsByEntry = useMemo(() => {
    const map = new Map<string, ResolvedInclusion[]>();
    for (const [projectId, list] of Object.entries(inclusionsByProject)) {
      const projectTitle = projectTitleById.get(projectId) ?? projectId;
      for (const inclusion of list) {
        const bucket = map.get(inclusion.entryId);
        const resolved: ResolvedInclusion = { inclusion, projectTitle };
        if (bucket) bucket.push(resolved);
        else map.set(inclusion.entryId, [resolved]);
      }
    }
    return map;
  }, [inclusionsByProject, projectTitleById]);

  const handleAttachFile = useCallback(
    async (entryId: string, file: File) => {
      const key = `library-attach-${entryId}`;
      setAttachingIds((prev) => ({ ...prev, [entryId]: true }));
      showLoading('Attaching PDF…', { key });
      try {
        if (onAttachPdf) {
          await onAttachPdf(entryId, file);
        } else {
          const res = await libraryApi.attachPdf(entryId, file);
          const existing = useLibraryStore.getState().entries.find((e) => e.id === entryId);
          libraryActions.upsertEntry({
            ...res.entry,
            jobStatus: res.job?.status ?? existing?.jobStatus ?? null,
            jobStage: res.job?.stage ?? existing?.jobStage ?? null,
            suspectedDuplicateIds: existing?.suspectedDuplicateIds ?? [],
            ...(existing?.paperTextVersions ? { paperTextVersions: existing.paperTextVersions } : {}),
          });
          if (res.job) libraryActions.setJobs([res.job]);
        }
        showSuccess('PDF attached.', { key });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to attach PDF.';
        showError(message, {
          key,
          retry: () => {
            void handleAttachFile(entryId, file);
          },
        });
      } finally {
        setAttachingIds((prev) => {
          const { [entryId]: _done, ...rest } = prev;
          return rest;
        });
      }
    },
    [onAttachPdf],
  );

  const handleRetryJob = useCallback(async (entryId: string, jobId: string) => {
    const key = `library-job-${jobId}`;
    setRetryingIds((prev) => ({ ...prev, [entryId]: true }));
    showLoading('Retrying ingestion…', { key });
    try {
      const retried = await libraryApi.retryJob(jobId);
      libraryActions.setJobs([retried]);
      const existing = useLibraryStore.getState().entries.find((e) => e.id === entryId);
      if (existing) {
        libraryActions.upsertEntry({
          ...existing,
          contentState: 'processing',
          jobStatus: retried.status,
          jobStage: retried.stage,
        });
      }
      if (retried.status === 'succeeded') {
        showSuccess('Ingestion finished.', { key });
      } else if (retried.status === 'failed') {
        showError(
          `Could not ingest this source${retried.reason ? `: ${retried.reason}` : '.'}`,
          { key },
        );
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'This ingestion job is already in progress or finished.';
      showError(message, {
        key,
        retry: () => {
          void handleRetryJob(entryId, jobId);
        },
      });
    } finally {
      setRetryingIds((prev) => {
        const { [entryId]: _done, ...rest } = prev;
        return rest;
      });
    }
  }, []);

  // Surface background ingestion progress and completion/failure as toasts
  // instead of leaving a persistent polling badge in the header.
  const jobStatusRef = useRef<Map<string, JobStatus>>(new Map());
  useEffect(() => {
    const prevStatuses = jobStatusRef.current;
    const nextStatuses = new Map<string, JobStatus>();
    for (const job of Object.values(jobsById)) {
      nextStatuses.set(job.id, job.status);
      const prev = prevStatuses.get(job.id);
      const key = `library-job-${job.id}`;
      const entry = entries.find((e) => e.id === job.entryId);
      const metaTitle = entry?.metadata.title;
      const title =
        typeof metaTitle === 'string' && metaTitle.trim().length > 0
          ? `“${metaTitle.trim()}”`
          : 'this source';
      const active = job.status === 'queued' || job.status === 'running';
      if (active) {
        if (prev === job.status) continue;
        showProcessing(
          job.status === 'queued' ? `Queued to ingest ${title}…` : `Ingesting ${title}…`,
          { key },
        );
      } else if (prev === 'queued' || prev === 'running') {
        if (job.status === 'succeeded') {
          showSuccess(`Finished ingesting ${title}.`, { key });
        } else if (job.status === 'failed') {
          showError(
            `Could not ingest ${title}${job.reason ? `: ${job.reason}` : '.'}`,
            {
              key,
              retry: () => {
                void handleRetryJob(job.entryId, job.id);
              },
            },
          );
        } else {
          showInfo(`Ingestion stopped for ${title}.`, { key });
        }
      }
    }
    jobStatusRef.current = nextStatuses;
  }, [jobsById, entries, handleRetryJob]);

  // Initial/background load failures surface as an error toast with retry.
  useEffect(() => {
    if (!storeError) return;
    showError(storeError, {
      key: 'library-load',
      retry: () => {
        if (useLibraryStore.getState().loaded) {
          void libraryActions.refreshEntries().catch(() => {});
        } else {
          void libraryActions.loadEntries().catch(() => {});
        }
      },
    });
  }, [storeError]);

  const selectedEntry = useMemo(
    () => (selectedId ? entries.find((e) => e.id === selectedId) ?? null : null),
    [entries, selectedId],
  );

  return (
    <section
      className="flex-1 min-w-0 h-full flex flex-col bg-canvas overflow-hidden select-text"
      aria-label="Evidence Library"
      data-testid="library-view"
    >
      {/* Top header ribbon */}
      <div className="px-5 py-3 bg-panel border-b border-rule flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="m-0 font-sans text-[22px] leading-[28px] font-normal text-ink-strong tracking-tight">
            Evidence Library
          </h1>
          <span
            className="font-sans text-[11.5px] uppercase tracking-[0.06em] text-muted"
            data-testid="library-entry-count"
          >
            {entries.length} {entries.length === 1 ? 'source' : 'sources'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onClose && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onClose}
              data-testid="btn-library-back-to-canvas"
            >
              Back to Workspace
            </Button>
          )}
        </div>
      </div>

      {/* Entry_Point controls (defaults to LibraryEntryPoints; entryPointsSlot overrides if provided) */}
      {entryPointsSlot !== null && (
        <div className="px-5 py-3 bg-paper border-b border-rule shrink-0 flex flex-col gap-3" data-testid="library-entry-points-slot">
          {entryPointsSlot !== undefined ? (
            entryPointsSlot
          ) : (
            <LibraryEntryPoints
              activeProjectId={activeProjectId}
              selectedEntryIds={orderedExportIds}
              totalEntryCount={entries.length}
              onOpenEntry={(id) => selectEntry(id)}
              onRefresh={handleRefresh}
              onSelectAllForExport={handleSelectAllForExport}
              onClearExportSelection={handleClearExportSelection}
            />
          )}
          {activeProjectId && (
            <div className="pt-2 border-t border-rule" data-testid="library-discover-section">
              <DiscoverPapersControl projectId={activeProjectId} />
            </div>
          )}
        </div>
      )}

      {/* Main body: list + optional detail pane (populated by Task 14.3) */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="flex-1 min-w-0 h-full overflow-y-auto" data-testid="library-entry-list">
          {loading && !loaded && entries.length === 0 && (
            <div
              className="px-5 py-8 font-sans text-[11px] uppercase tracking-[0.06em] text-muted"
              data-testid="library-loading"
            >
              Loading library…
            </div>
          )}

          {loaded && entries.length === 0 && !storeError && (
            <div className="px-5 py-10 max-w-[520px]" data-testid="library-empty">
              <p className="m-0 font-sans text-[16px] leading-[24px] text-ink-strong">
                Your evidence library is empty.
              </p>
              <p className="mt-1 m-0 font-sans text-[13px] leading-[20px] text-ink-3">
                Sources you add are stored once in your personal library and can be included across any of your projects.
              </p>
            </div>
          )}

          {entries.map((entry) => (
            <LibraryEntryRow
              key={entry.id}
              entry={entry}
              job={latestJobForEntry(entry.id, jobsById)}
              inclusions={inclusionsByEntry.get(entry.id) ?? []}
              isSelected={selectedId === entry.id}
              isExportSelected={exportSelectedIds.has(entry.id)}
              onSelect={(id) => selectEntry(id)}
              onToggleExportSelect={handleToggleExportSelect}
              onAttachFile={(id, file) => void handleAttachFile(id, file)}
              onRetryJob={(entryId, jobId) => void handleRetryJob(entryId, jobId)}
              attaching={Boolean(attachingIds[entry.id])}
              retrying={Boolean(retryingIds[entry.id])}
            />
          ))}
        </div>

        {selectedEntry && renderDetail !== null && (
          <aside
            className="w-[520px] max-w-[55%] h-full border-l border-rule bg-panel overflow-y-auto shrink-0"
            aria-label="Entry details"
            data-testid="library-detail-slot"
          >
            {renderDetail ? (
              renderDetail(selectedEntry, () => selectEntry(null))
            ) : (
              <LibraryEntryDetail
                entry={selectedEntry}
                allEntries={entries}
                projects={projects}
                activeProjectId={activeProjectId}
                onClose={() => selectEntry(null)}
                onSelectEntry={(id) => selectEntry(id)}
                onOpenAnchor={onOpenAnchor}
                onAttachPdf={onAttachPdf}
              />
            )}
          </aside>
        )}
      </div>
    </section>
  );
}
