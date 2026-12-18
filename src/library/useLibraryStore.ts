/**
 * Client-side Evidence_Library store (zustand).
 *
 * Holds the Researcher's Library_Entries (with Content_State and job status),
 * active Ingestion_Jobs, per-project Project_Inclusions, and the entry→versions
 * map used to build `GraphView.library` for the shared deterministic rule engine
 * (M1 plan D7, Requirements 14.12, 14.13, 14.17).
 *
 * `libraryGraphView` is kept synchronously in sync whenever entries, versions,
 * active project or inclusions change, producing a fresh object reference so
 * WeakMap-cached `runRules`/`issuesByNode` calls recompute automatically.
 */

import { create } from 'zustand';

import type { LibraryGraphView, LibraryInclusionStatus } from '../data/model/rules';
import * as libraryApi from './api';
import type {
  InclusionResponse,
  InclusionStatus,
  IngestionJob,
  LibraryEntrySummary,
  Origin,
  ProjectInclusion,
  SourceRelevance,
} from './api';

export interface LibraryState {
  readonly entries: readonly LibraryEntrySummary[];
  readonly jobsById: Readonly<Record<string, IngestionJob>>;
  readonly activeProjectId: string | null;
  readonly inclusionsByProject: Readonly<Record<string, readonly ProjectInclusion[]>>;
  readonly entryVersions: Readonly<Record<string, readonly number[]>>;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly revision: number;
  /**
   * Cached `GraphView.library` for `activeProjectId`, rebuilt whenever entries,
   * versions, or the active project's inclusions change. `undefined` until
   * library state has been loaded for the session.
   */
  readonly libraryGraphView: LibraryGraphView | undefined;
}

type GraphViewSource = Pick<
  LibraryState,
  'loaded' | 'entries' | 'entryVersions' | 'activeProjectId' | 'inclusionsByProject'
>;

/**
 * Pure selector building `GraphView.library` from library store state.
 * Returns `undefined` when library state has not yet been loaded (so M0 views
 * and tests without a loaded library leave `graph.library` absent).
 */
export function buildLibraryGraphView(
  state: GraphViewSource,
  projectId?: string | null,
): LibraryGraphView | undefined {
  const pid = projectId !== undefined ? projectId : state.activeProjectId;
  const hasProjectInclusions =
    pid !== null &&
    pid !== undefined &&
    Object.prototype.hasOwnProperty.call(state.inclusionsByProject, pid);

  if (!state.loaded && !hasProjectInclusions && state.entries.length === 0) {
    return undefined;
  }

  const inclusions = new Map<string, LibraryInclusionStatus>();
  if (pid) {
    const list = state.inclusionsByProject[pid] ?? [];
    for (const inc of list) {
      inclusions.set(inc.entryId, inc.status);
    }
  }

  const entries = new Map<string, ReadonlySet<number>>();
  for (const entry of state.entries) {
    const versions = state.entryVersions[entry.id] ?? entry.paperTextVersions ?? [];
    entries.set(entry.id, new Set(versions));
  }

  return { inclusions, entries };
}

function initialState(): LibraryState {
  return {
    entries: [],
    jobsById: {},
    activeProjectId: null,
    inclusionsByProject: {},
    entryVersions: {},
    loaded: false,
    loading: false,
    error: null,
    revision: 0,
    libraryGraphView: undefined,
  };
}

export const useLibraryStore = create<LibraryState>(initialState);

function commitGraphState(
  patch: Partial<Pick<LibraryState, 'entries' | 'entryVersions' | 'activeProjectId' | 'inclusionsByProject' | 'loaded' | 'jobsById' | 'loading' | 'error'>>,
  bumpRevision = true,
): void {
  useLibraryStore.setState((prev) => {
    const nextBase: GraphViewSource = {
      loaded: patch.loaded ?? prev.loaded,
      entries: patch.entries ?? prev.entries,
      entryVersions: patch.entryVersions ?? prev.entryVersions,
      activeProjectId:
        patch.activeProjectId !== undefined ? patch.activeProjectId : prev.activeProjectId,
      inclusionsByProject: patch.inclusionsByProject ?? prev.inclusionsByProject,
    };
    return {
      ...prev,
      ...patch,
      revision: bumpRevision ? prev.revision + 1 : prev.revision,
      libraryGraphView: buildLibraryGraphView(nextBase),
    };
  });
}

function mergeVersionsFromEntries(
  prev: Readonly<Record<string, readonly number[]>>,
  entries: readonly LibraryEntrySummary[],
  explicit?: Readonly<Record<string, readonly number[]>>,
): Record<string, readonly number[]> {
  const next: Record<string, readonly number[]> = {};
  for (const entry of entries) {
    if (explicit && Object.prototype.hasOwnProperty.call(explicit, entry.id)) {
      next[entry.id] = [...explicit[entry.id]!];
    } else if (entry.paperTextVersions !== undefined) {
      next[entry.id] = [...entry.paperTextVersions];
    } else if (Object.prototype.hasOwnProperty.call(prev, entry.id)) {
      next[entry.id] = prev[entry.id]!;
    } else {
      next[entry.id] = [];
    }
  }
  return next;
}

function upsertInclusionList(
  list: readonly ProjectInclusion[],
  inclusion: ProjectInclusion,
): ProjectInclusion[] {
  const idx = list.findIndex((i) => i.entryId === inclusion.entryId);
  if (idx === -1) return [...list, inclusion];
  const next = list.slice();
  next[idx] = inclusion;
  return next;
}

function stripInclusionFields(res: InclusionResponse): ProjectInclusion {
  return {
    projectId: res.projectId,
    entryId: res.entryId,
    status: res.status,
    origin: res.origin,
    reason: res.reason,
    relevance: res.relevance,
    createdAt: res.createdAt,
    updatedAt: res.updatedAt,
  };
}

export const libraryActions = {
  /** Reset the store to its initial unloaded state (for tests and sign-out). */
  reset(): void {
    useLibraryStore.setState(initialState());
  },

  /** Point the store at the active project and rebuild `libraryGraphView`. */
  setActiveProject(projectId: string | null): void {
    const prev = useLibraryStore.getState();
    if (prev.activeProjectId === projectId) return;
    commitGraphState({ activeProjectId: projectId });
  },

  /** Replace the loaded entry list and optional entry→versions map. */
  setEntries(
    entries: readonly LibraryEntrySummary[],
    entryVersions?: Readonly<Record<string, readonly number[]>>,
  ): void {
    const prev = useLibraryStore.getState();
    const mergedVersions = mergeVersionsFromEntries(prev.entryVersions, entries, entryVersions);
    commitGraphState({
      entries: [...entries],
      entryVersions: mergedVersions,
      loaded: true,
      error: null,
    });
  },

  /** Insert or update a single entry summary and optional Paper_Text versions. */
  upsertEntry(entry: LibraryEntrySummary, versions?: readonly number[]): void {
    const prev = useLibraryStore.getState();
    const idx = prev.entries.findIndex((e) => e.id === entry.id);
    const nextEntries =
      idx === -1
        ? [entry, ...prev.entries]
        : prev.entries.map((e, i) => (i === idx ? entry : e));
    const nextVersions: Record<string, readonly number[]> = { ...prev.entryVersions };
    if (versions !== undefined) {
      nextVersions[entry.id] = [...versions];
    } else if (entry.paperTextVersions !== undefined) {
      nextVersions[entry.id] = [...entry.paperTextVersions];
    } else if (!Object.prototype.hasOwnProperty.call(nextVersions, entry.id)) {
      nextVersions[entry.id] = [];
    }
    commitGraphState({
      entries: nextEntries,
      entryVersions: nextVersions,
      loaded: true,
    });
  },

  /** Record the Paper_Text version numbers held by a Library_Entry. */
  setEntryVersions(entryId: string, versions: readonly number[]): void {
    const prev = useLibraryStore.getState();
    commitGraphState({
      entryVersions: {
        ...prev.entryVersions,
        [entryId]: [...versions],
      },
    });
  },

  /** Replace the Project_Inclusions list for a project. */
  setProjectInclusions(projectId: string, inclusions: readonly ProjectInclusion[]): void {
    const prev = useLibraryStore.getState();
    commitGraphState({
      inclusionsByProject: {
        ...prev.inclusionsByProject,
        [projectId]: [...inclusions],
      },
    });
  },

  /** Upsert one Project_Inclusion in a project and rebuild `libraryGraphView`. */
  setInclusion(projectId: string, inclusion: ProjectInclusion): void {
    const prev = useLibraryStore.getState();
    const existing = prev.inclusionsByProject[projectId] ?? [];
    commitGraphState({
      inclusionsByProject: {
        ...prev.inclusionsByProject,
        [projectId]: upsertInclusionList(existing, inclusion),
      },
    });
  },

  /** Remove one Project_Inclusion locally and rebuild `libraryGraphView`. */
  removeInclusionLocal(projectId: string, entryId: string): void {
    const prev = useLibraryStore.getState();
    const existing = prev.inclusionsByProject[projectId];
    if (!existing) return;
    commitGraphState({
      inclusionsByProject: {
        ...prev.inclusionsByProject,
        [projectId]: existing.filter((i) => i.entryId !== entryId),
      },
    });
  },

  /**
   * Remove a deleted Library_Entry locally across entries, versions, jobs, and
   * every project's inclusions, immediately rebuilding `libraryGraphView`.
   */
  removeEntryLocal(entryId: string): void {
    const prev = useLibraryStore.getState();
    const nextEntries = prev.entries.filter((e) => e.id !== entryId);
    const { [entryId]: _goneVersions, ...nextVersions } = prev.entryVersions;

    const nextJobs: Record<string, IngestionJob> = {};
    for (const [jobId, job] of Object.entries(prev.jobsById)) {
      if (job.entryId !== entryId) nextJobs[jobId] = job;
    }

    const nextInclusions: Record<string, readonly ProjectInclusion[]> = {};
    for (const [pid, list] of Object.entries(prev.inclusionsByProject)) {
      nextInclusions[pid] = list.filter((i) => i.entryId !== entryId);
    }

    commitGraphState({
      entries: nextEntries,
      entryVersions: nextVersions,
      jobsById: nextJobs,
      inclusionsByProject: nextInclusions,
      loaded: true,
    });
  },

  /** Merge polled Ingestion_Jobs and sync `jobStatus`/`jobStage` onto matching entries. */
  setJobs(jobs: readonly IngestionJob[]): void {
    const prev = useLibraryStore.getState();
    const nextJobs: Record<string, IngestionJob> = { ...prev.jobsById };
    const latestByEntry = new Map<string, IngestionJob>();
    for (const job of jobs) {
      nextJobs[job.id] = job;
      if (!latestByEntry.has(job.entryId)) latestByEntry.set(job.entryId, job);
    }
    let entriesChanged = false;
    const nextEntries = prev.entries.map((entry) => {
      const job = latestByEntry.get(entry.id);
      if (!job) return entry;
      if (entry.jobStatus === job.status && entry.jobStage === job.stage) return entry;
      entriesChanged = true;
      return { ...entry, jobStatus: job.status, jobStage: job.stage };
    });
    useLibraryStore.setState({
      jobsById: nextJobs,
      ...(entriesChanged ? { entries: nextEntries } : {}),
    });
  },

  /** Fetch all Library_Entries from `/api/library/entries`. */
  async loadEntries(signal?: AbortSignal): Promise<LibraryEntrySummary[]> {
    useLibraryStore.setState({ loading: true, error: null });
    try {
      const entries = await libraryApi.listEntries(signal);
      libraryActions.setEntries(entries);
      useLibraryStore.setState({ loading: false });
      return entries;
    } catch (err) {
      // An aborted request (e.g. React StrictMode's mount/cleanup cycle) is
      // not a load failure; leave the state to the request that continues.
      if (err instanceof libraryApi.LibraryRequestError && err.code === 'aborted') throw err;
      const message = err instanceof Error ? err.message : 'Failed to load library entries.';
      useLibraryStore.setState({ loading: false, error: message });
      throw err;
    }
  },

  /**
   * Silently refresh entries and ingestion jobs without toggling `loading`
   * (so existing rows, focus, and selection stay mounted in place).
   */
  async refreshEntries(signal?: AbortSignal): Promise<LibraryEntrySummary[]> {
    const [entries, jobs] = await Promise.all([
      libraryApi.listEntries(signal),
      libraryApi.listJobs(undefined, signal).catch(() => null),
    ]);
    libraryActions.setEntries(entries);
    if (jobs) libraryActions.setJobs(jobs);
    return entries;
  },

  /** Fetch Project_Inclusions for `projectId` from `/api/projects/:pid/inclusions`. */
  async loadProjectInclusions(projectId: string, signal?: AbortSignal): Promise<ProjectInclusion[]> {
    const inclusions = await libraryApi.listProjectInclusions(projectId, signal);
    const prev = useLibraryStore.getState();
    commitGraphState({
      activeProjectId: prev.activeProjectId ?? projectId,
      inclusionsByProject: {
        ...prev.inclusionsByProject,
        [projectId]: inclusions,
      },
    });
    return inclusions;
  },

  /** Load both library entries and a project's inclusions in parallel. */
  async loadProjectLibrary(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<{ entries: LibraryEntrySummary[]; inclusions: ProjectInclusion[] }> {
    useLibraryStore.setState({ loading: true, error: null });
    try {
      const [entries, inclusions] = await Promise.all([
        libraryApi.listEntries(signal),
        libraryApi.listProjectInclusions(projectId, signal),
      ]);
      const prev = useLibraryStore.getState();
      commitGraphState({
        activeProjectId: projectId,
        entries,
        entryVersions: mergeVersionsFromEntries(prev.entryVersions, entries),
        inclusionsByProject: {
          ...prev.inclusionsByProject,
          [projectId]: inclusions,
        },
        loaded: true,
        loading: false,
        error: null,
      });
      return { entries, inclusions };
    } catch (err) {
      if (err instanceof libraryApi.LibraryRequestError && err.code === 'aborted') throw err;
      const message = err instanceof Error ? err.message : 'Failed to load project library.';
      useLibraryStore.setState({ loading: false, error: message });
      throw err;
    }
  },

  /** Poll `/api/library/jobs` and sync status onto stored entries. */
  async refreshJobs(ids?: readonly string[], signal?: AbortSignal): Promise<IngestionJob[]> {
    const jobs = await libraryApi.listJobs(ids, signal);
    libraryActions.setJobs(jobs);
    return jobs;
  },

  /** Include an entry in a project and immediately update `libraryGraphView`. */
  async includeEntry(
    projectId: string,
    input: {
      readonly entryId: string;
      readonly status?: InclusionStatus;
      readonly origin?: Origin;
      readonly reason?: string | null;
    },
    signal?: AbortSignal,
  ): Promise<InclusionResponse> {
    const res = await libraryApi.includeEntryInProject(projectId, input, signal);
    libraryActions.setInclusion(projectId, stripInclusionFields(res));
    if (res.job) libraryActions.setJobs([res.job]);
    return res;
  },

  /**
   * Update an inclusion's status (e.g. `candidate` → `accepted` or `accepted` → `rejected`).
   * Rebuilds `libraryGraphView` immediately upon save so rules recompute (Requirement 14.17).
   */
  async updateInclusionStatus(
    projectId: string,
    entryId: string,
    status: InclusionStatus,
    signal?: AbortSignal,
  ): Promise<InclusionResponse> {
    const res = await libraryApi.updateProjectInclusion(projectId, entryId, { status }, signal);
    libraryActions.setInclusion(projectId, stripInclusionFields(res));
    if (res.job) libraryActions.setJobs([res.job]);
    return res;
  },

  /** Update an inclusion's Source_Relevance for a project. */
  async updateInclusionRelevance(
    projectId: string,
    entryId: string,
    relevance: SourceRelevance,
    signal?: AbortSignal,
  ): Promise<InclusionResponse> {
    const res = await libraryApi.updateProjectInclusion(projectId, entryId, { relevance }, signal);
    libraryActions.setInclusion(projectId, stripInclusionFields(res));
    return res;
  },

  /** Remove an inclusion from a project and immediately rebuild `libraryGraphView`. */
  async removeInclusion(projectId: string, entryId: string, signal?: AbortSignal): Promise<void> {
    await libraryApi.removeProjectInclusion(projectId, entryId, signal);
    libraryActions.removeInclusionLocal(projectId, entryId);
  },

  /**
   * Delete a Library_Entry and immediately remove it from store state so rules
   * recompute (`source-unresolved`, `anchor-unresolved`) (Requirement 14.17).
   */
  async deleteEntry(entryId: string, signal?: AbortSignal): Promise<void> {
    await libraryApi.deleteEntry(entryId, signal);
    libraryActions.removeEntryLocal(entryId);
  },
};
