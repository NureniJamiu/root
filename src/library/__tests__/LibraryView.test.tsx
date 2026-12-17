/**
 * Component tests for `LibraryView` (Task 14.1).
 *
 * Covers Requirements 4.2, 4.3, 4.4, 4.5, 4.7, 4.9, 6.2, 6.6, 15.8, 16.5:
 *   - Entry list fields (title, authors, year, Origin, Content_State, Source_Quality,
 *     per-inclusion project name, status, origin, plain-text AI reason, separate Source_Relevance)
 *   - "Reference only, no text" label + Attach PDF action + unavailable AI extraction for metadata-only
 *   - Job status, stage, creation time to the minute in local time, failure stage/reason + Retry
 *   - ~3 s polling ONLY while any shown job is `queued`/`running`, stopping when idle
 *   - In-place row updates preserving keyboard focus and selection
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastSurface, clearToasts } from '../../app/Toasts';
import * as libraryApi from '../api';
import type { IngestionJob, LibraryEntrySummary, ProjectInclusion } from '../api';
import { LIBRARY_POLL_INTERVAL_MS, LibraryView } from '../LibraryView';
import { libraryActions } from '../useLibraryStore';

function makeEntry(
  overrides: Partial<LibraryEntrySummary> & { id: string },
): LibraryEntrySummary {
  return {
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: {
      title: `Paper ${overrides.id}`,
      authors: ['Ada Lovelace', 'Grace Hopper'],
      year: 2024,
      container: 'Journal of Computing',
    },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: null,
    pageNotes: null,
    createdAt: '2026-03-10T10:15:00.000Z',
    updatedAt: '2026-03-10T10:15:00.000Z',
    jobStatus: 'succeeded',
    jobStage: 'indexing',
    suspectedDuplicateIds: [],
    paperTextVersions: [1],
    ...overrides,
  };
}

function makeJob(overrides: Partial<IngestionJob> & { id: string; entryId: string }): IngestionJob {
  return {
    status: 'succeeded',
    stage: 'indexing',
    stageDone: ['ingesting', 'processing', 'metadata', 'verifying', 'extracting', 'indexing'],
    failedStage: null,
    reason: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    stageStartedAt: null,
    createdAt: '2026-03-10T10:15:00.000Z',
    updatedAt: '2026-03-10T10:16:00.000Z',
    ...overrides,
  };
}

function makeInclusion(
  overrides: Partial<ProjectInclusion> & { projectId: string; entryId: string },
): ProjectInclusion {
  return {
    status: 'accepted',
    origin: 'researcher',
    reason: null,
    relevance: 'not-assessed',
    createdAt: '2026-03-10T10:15:00.000Z',
    updatedAt: '2026-03-10T10:15:00.000Z',
    ...overrides,
  };
}

function renderWithToasts(ui: JSX.Element): ReturnType<typeof render> {
  return render(
    <>
      {ui}
      <ToastSurface />
    </>,
  );
}

describe('LibraryView', () => {
  beforeEach(() => {
    libraryActions.reset();
    clearToasts();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    libraryActions.reset();
    clearToasts();
  });

  it('renders Origin, Content_State, Source_Quality, inclusions with separate Source_Relevance, and plain-text AI reason', async () => {
    const entry1 = makeEntry({
      id: 'e1',
      origin: 'import',
      contentState: 'metadata-only',
      sourceQuality: 'high',
      jobStatus: 'succeeded',
      jobStage: 'verifying',
      metadata: { title: 'Paywalled Study', authors: ['Jane Doe'], year: 2023 },
    });
    const entry2 = makeEntry({
      id: 'e2',
      origin: 'ai',
      contentState: 'full-text',
      sourceQuality: 'moderate',
      jobStatus: 'succeeded',
      jobStage: 'indexing',
      metadata: { title: 'Open Access Study', authors: ['John Smith'], year: 2025 },
    });

    const inc1 = makeInclusion({
      projectId: 'p1',
      entryId: 'e1',
      status: 'accepted',
      origin: 'import',
      relevance: 'low',
    });
    const inc2 = makeInclusion({
      projectId: 'p2',
      entryId: 'e2',
      status: 'candidate',
      origin: 'ai',
      relevance: 'not-assessed',
      reason: 'Matches <b>Topic A</b> directly',
    });

    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry1, entry2]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
    vi.spyOn(libraryApi, 'listProjectInclusions').mockImplementation(async (pid) => {
      if (pid === 'p1') return [inc1];
      if (pid === 'p2') return [inc2];
      return [];
    });

    await act(async () => {
      renderWithToasts(
        <LibraryView
          projects={[
            { id: 'p1', title: 'Climate Review' },
            { id: 'p2', title: 'Energy Policy' },
          ]}
        />,
      );
    });

    // Metadata-only entry: exact "Reference only, no text" label + attach button + unavailable extract
    expect(screen.getByTestId('library-entry-content-state-e1')).toHaveTextContent(
      'Reference only, no text',
    );
    expect(screen.getByTestId('btn-attach-pdf-e1')).toBeInTheDocument();
    expect(screen.getByTestId('btn-extract-unavailable-e1')).toBeDisabled();
    expect(screen.getByTestId('library-entry-origin-e1')).toHaveTextContent('Origin: Import');
    expect(screen.getByTestId('library-entry-quality-e1')).toHaveTextContent('Quality:High');

    // Inclusion shows project title, status, origin, and separately labelled relevance
    const incRow1 = screen.getByTestId('library-entry-inclusion-e1-p1');
    expect(incRow1).toHaveTextContent('Climate Review');
    expect(incRow1).toHaveTextContent('Accepted');
    expect(incRow1).toHaveTextContent('Origin: Import');
    expect(screen.getByTestId('library-entry-relevance-e1-p1')).toHaveTextContent('Relevance: Low');

    // Full-text AI entry: AI reason rendered as plain text (literal `<b>` not parsed as HTML)
    expect(screen.getByTestId('library-entry-content-state-e2')).toHaveTextContent('Full text');
    expect(screen.queryByTestId('btn-attach-pdf-e2')).not.toBeInTheDocument();
    const aiReason = screen.getByTestId('library-entry-ai-reason-e2-p2');
    expect(aiReason.textContent).toBe('Matches <b>Topic A</b> directly');
    expect(aiReason.querySelector('b')).toBeNull();
  });

  it('routes failed ingestion details through error toast and keeps a compact Retry action on the row', async () => {
    const failedEntry = makeEntry({
      id: 'e-fail',
      contentState: 'failed',
      jobStatus: 'failed',
      jobStage: 'processing',
    });
    const createdAt = '2026-03-10T14:27:45.000Z';
    const failedJob = makeJob({
      id: 'job-fail',
      entryId: 'e-fail',
      status: 'failed',
      stage: 'processing',
      failedStage: 'processing',
      reason: 'The PDF is password-protected and could not be read.',
      createdAt,
    });
    const retriedJob = makeJob({
      id: 'job-fail',
      entryId: 'e-fail',
      status: 'queued',
      stage: 'processing',
      failedStage: null,
      reason: null,
      createdAt,
    });

    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([failedEntry]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([failedJob]);
    const retrySpy = vi.spyOn(libraryApi, 'retryJob').mockResolvedValue(retriedJob);

    await act(async () => {
      renderWithToasts(<LibraryView />);
    });

    // The row keeps one status indicator (Failed) plus a compact Retry action;
    // transient stage/created/failure details surface as an error toast.
    expect(screen.getByTestId('library-entry-content-state-e-fail')).toHaveTextContent('Failed');
    expect(screen.queryByTestId('library-entry-job-e-fail')).not.toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'The PDF is password-protected and could not be read.',
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-retry-job-e-fail'));
    });

    expect(retrySpy).toHaveBeenCalledWith('job-fail');
    expect(screen.getByTestId('library-entry-content-state-e-fail')).toHaveTextContent('Processing');
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'processing');
  });

  it('shows friendly next steps and a learning link when the library is empty', async () => {
    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);

    await act(async () => {
      renderWithToasts(<LibraryView entryPointsSlot={null} />);
    });

    const empty = screen.getByTestId('library-empty');
    expect(empty).toHaveTextContent('Your evidence library is empty.');
    expect(screen.getByTestId('library-empty-steps')).toHaveTextContent('Add a source');
    expect(screen.getByTestId('library-empty-steps')).toHaveTextContent('Read and annotate');
    expect(screen.getByTestId('library-empty-steps')).toHaveTextContent('Use it in your projects');
    expect(screen.getByTestId('library-empty-learn')).toHaveAttribute('href', '/learn');
  });

  it('deletes all selected entries after a warning confirmation', async () => {
    const e1 = makeEntry({ id: 'e1', metadata: { title: 'First Paper' } });
    const e2 = makeEntry({ id: 'e2', metadata: { title: 'Second Paper' } });

    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([e1, e2]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
    vi.spyOn(libraryApi, 'listProjectInclusions').mockResolvedValue([
      makeInclusion({ projectId: 'p1', entryId: 'e1' }),
    ]);
    const deleteSpy = vi
      .spyOn(libraryApi, 'deleteEntry')
      .mockImplementation(async (id) => ({ deleted: true, id }));

    await act(async () => {
      renderWithToasts(<LibraryView projects={[{ id: 'p1', title: 'Climate Review' }]} />);
    });
    await waitFor(() => expect(screen.getByTestId('library-entry-e1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('btn-export-select-all'));
    const deleteAll = screen.getByTestId('btn-delete-all');
    expect(deleteAll).toHaveTextContent('Delete all');
    fireEvent.click(deleteAll);

    const dialog = screen.getByTestId('delete-selected-confirmation');
    expect(dialog).toHaveTextContent('Delete all 2 sources from your library?');
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(screen.getByTestId('delete-selected-projects')).toHaveTextContent('Climate Review');
    expect(deleteSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('btn-delete-selected-cancel'));
    expect(screen.queryByTestId('delete-selected-confirmation')).not.toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('btn-delete-all'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-delete-selected-confirm'));
    });

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledTimes(2));
    expect(deleteSpy.mock.calls.map((call) => call[0])).toEqual(['e1', 'e2']);
    await waitFor(() => expect(screen.getByTestId('library-empty')).toBeInTheDocument());
    expect(screen.getByTestId('toast')).toHaveTextContent('Deleted 2 sources from your library.');
  });

  it('polls every ~3s only while a job is queued/running, updates rows in place preserving focus, and stops when finished', async () => {
    vi.useFakeTimers();

    const runningEntry = makeEntry({
      id: 'e-poll',
      contentState: 'metadata-only',
      jobStatus: 'running',
      jobStage: 'processing',
    });
    const runningJob = makeJob({
      id: 'j-poll',
      entryId: 'e-poll',
      status: 'running',
      stage: 'processing',
    });

    const settledEntry = makeEntry({
      id: 'e-poll',
      contentState: 'full-text',
      jobStatus: 'succeeded',
      jobStage: 'indexing',
    });
    const settledJob = makeJob({
      id: 'j-poll',
      entryId: 'e-poll',
      status: 'succeeded',
      stage: 'indexing',
    });

    let callCount = 0;
    const listEntriesSpy = vi.spyOn(libraryApi, 'listEntries').mockImplementation(async () => {
      callCount += 1;
      return callCount === 1 ? [runningEntry] : [settledEntry];
    });
    const listJobsSpy = vi.spyOn(libraryApi, 'listJobs').mockImplementation(async () => {
      return callCount === 1 ? [runningJob] : [settledJob];
    });

    await act(async () => {
      renderWithToasts(<LibraryView />);
    });

    // Initial state: metadata-only with active running job
    expect(screen.getByTestId('library-entry-content-state-e-poll')).toHaveTextContent(
      'Reference only, no text',
    );
    expect(screen.queryByTestId('library-entry-job-e-poll')).not.toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'processing');
    expect(screen.getByTestId('toast')).toHaveTextContent(/Ingesting.*e-poll/i);
    expect(screen.getByTestId('toast-spinner')).toBeInTheDocument();

    // Focus the entry title button before the poll tick
    const titleBtn = screen.getByTestId('library-entry-select-e-poll');
    titleBtn.focus();
    expect(document.activeElement).toBe(titleBtn);

    // Advance one poll interval (~3s): entry transitions to full-text in place
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });

    expect(listEntriesSpy).toHaveBeenCalledTimes(2);
    expect(listJobsSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('library-entry-content-state-e-poll')).toHaveTextContent('Full text');
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');
    expect(screen.queryByTestId('toast-spinner')).not.toBeInTheDocument();
    // Keyboard focus remained on the exact same DOM node
    expect(document.activeElement).toBe(titleBtn);

    // Advance several more intervals: polling has stopped now that no active jobs remain
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS * 3);
    });
    expect(listEntriesSpy).toHaveBeenCalledTimes(2);
    expect(listJobsSpy).toHaveBeenCalledTimes(2);
  });
});
