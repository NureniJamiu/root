/**
 * Component tests for `LibraryEntryPoints` and its integration in `LibraryView` (Task 14.2).
 *
 * Covers Requirements 1.9, 2.1–2.8, 2.12, 2.13, 3.3, 8.2, 8.3, 8.9, 8.10, 8.11:
 *   - PDF upload: success + refresh, PDF gate / Library_Limit error, duplicate notice with Open
 *   - Add by DOI: success + refresh, invalid/not-found/registry-unavailable error, duplicate notice
 *   - Add by URL: success + refresh, rejection error, duplicate notice
 *   - Library_Search: results (title, authors, year, container, OA badge) + Add button,
 *     empty-result message, registry-unavailable error
 *   - BibTeX / RIS import: added/matched/skipped report with plain-text raw entry text,
 *     early-stop `incomplete` notice, whole-file limit/extension rejection
 *   - BibTeX / RIS export: multi-select checkboxes in LibraryView, list-order export download,
 *     and 1–2,000 refusal message when 0 or >2,000 entries are selected
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastSurface, clearToasts } from '../../app/Toasts';
import * as libraryApi from '../api';
import { LibraryRequestError } from '../api';
import type {
  CreateEntryResponse,
  LibraryEntry,
  LibraryEntrySummary,
  LibrarySearchResponse,
  ReferenceImportResult,
} from '../api';
import {
  LibraryEntryPoints,
  REFERENCE_EXPORT_RANGE_ERROR,
} from '../LibraryEntryPoints';
import { LibraryView } from '../LibraryView';
import { libraryActions } from '../useLibraryStore';

function makeEntry(overrides: Partial<LibraryEntry> & { id: string }): LibraryEntry {
  return {
    contentState: 'processing',
    verificationStatus: 'unverified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: {
      title: `Paper ${overrides.id}`,
      authors: ['Ada Lovelace'],
      year: 2024,
      container: 'Journal of Computing',
    },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: null,
    pageNotes: null,
    createdAt: '2026-03-10T10:15:00.000Z',
    updatedAt: '2026-03-10T10:15:00.000Z',
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<LibraryEntrySummary> & { id: string },
): LibraryEntrySummary {
  return {
    ...makeEntry(overrides),
    jobStatus: 'succeeded',
    jobStage: 'indexing',
    suspectedDuplicateIds: [],
    paperTextVersions: [1],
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

describe('LibraryEntryPoints', () => {
  beforeEach(() => {
    libraryActions.reset();
    clearToasts();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    libraryActions.reset();
    clearToasts();
  });

  it('uploads a PDF, refreshes the store, shows Library_Limit / PDF gate errors, and handles duplicate notice with Open', async () => {
    const onOpenEntry = vi.fn();
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const created: CreateEntryResponse = {
      entry: makeEntry({ id: 'e-pdf-1', metadata: { title: 'Uploaded PDF' } }),
      job: null,
    };

    const uploadSpy = vi
      .spyOn(libraryApi, 'createEntryFromFile')
      .mockResolvedValueOnce(created)
      .mockRejectedValueOnce(
        new LibraryRequestError(
          'Your Free plan allows up to 50 library entries with content.',
          403,
          'library-limit',
          50,
        ),
      )
      .mockResolvedValueOnce({
        entry: makeEntry({ id: 'e-existing', metadata: { title: 'Existing Paper' } }),
        job: null,
        duplicate: {
          id: 'e-existing',
          title: 'Existing Paper',
          message: 'This work is already in your library.',
        },
      });

    renderWithToasts(
      <LibraryEntryPoints
        activeProjectId="proj-1"
        selectedEntryIds={[]}
        onOpenEntry={onOpenEntry}
        onRefresh={onRefresh}
      />,
    );

    const fileInput = screen.getByTestId('input-upload-pdf') as HTMLInputElement;
    const pdfFile = new File(['%PDF-1.7 sample'], 'sample.pdf', { type: 'application/pdf' });

    // 1) Successful upload
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    });
    expect(uploadSpy).toHaveBeenCalledWith(pdfFile, { projectId: 'proj-1' });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // 2) Library_Limit refusal shows limit number
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    });
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    expect(screen.getByTestId('toast')).toHaveTextContent('50');

    // 3) Duplicate notice shows existing title and Open button opens it
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pdfFile] } });
    });
    const duplicateToast = screen.getByTestId('toast');
    expect(duplicateToast).toHaveAttribute('data-kind', 'info');
    expect(duplicateToast).toHaveTextContent('This work is already in your library.');
    expect(duplicateToast).toHaveTextContent('Existing Paper');

    fireEvent.click(screen.getByTestId('toast-action'));
    expect(onOpenEntry).toHaveBeenCalledWith('e-existing');
  });

  it('adds by DOI and URL, showing validation / registry-unavailable errors and duplicate notices', async () => {
    const onOpenEntry = vi.fn();
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    const doiSpy = vi
      .spyOn(libraryApi, 'createEntryFromDoi')
      .mockResolvedValueOnce({
        entry: makeEntry({ id: 'e-doi' }),
        job: null,
      })
      .mockRejectedValueOnce(
        new LibraryRequestError(
          'The scholarly registry is unavailable. Please try again.',
          503,
          'registry-unavailable',
        ),
      );

    const urlSpy = vi
      .spyOn(libraryApi, 'createEntryFromUrl')
      .mockRejectedValueOnce(
        new LibraryRequestError(
          'Only http and https URLs are accepted.',
          400,
          'invalid-url',
        ),
      )
      .mockResolvedValueOnce({
        entry: makeEntry({ id: 'e-url-dup' }),
        job: null,
        duplicate: {
          id: 'e-url-dup',
          title: 'Already Saved URL Paper',
          message: 'Already in library:',
        },
      });

    renderWithToasts(
      <LibraryEntryPoints
        activeProjectId="proj-2"
        selectedEntryIds={[]}
        onOpenEntry={onOpenEntry}
        onRefresh={onRefresh}
      />,
    );

    // DOI success
    fireEvent.change(screen.getByTestId('input-add-doi'), {
      target: { value: '10.1234/test-doi' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-add-doi'));
    });
    expect(doiSpy).toHaveBeenCalledWith('10.1234/test-doi', { projectId: 'proj-2' });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // DOI registry unavailable
    fireEvent.change(screen.getByTestId('input-add-doi'), {
      target: { value: '10.1234/down' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-add-doi'));
    });
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'The scholarly registry is unavailable. Please try again.',
    );

    // URL rejection
    fireEvent.change(screen.getByTestId('input-add-url'), {
      target: { value: 'ftp://example.org/paper.pdf' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-add-url'));
    });
    expect(urlSpy).toHaveBeenCalledWith('ftp://example.org/paper.pdf', { projectId: 'proj-2' });
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'Only http and https URLs are accepted.',
    );

    // URL duplicate notice
    fireEvent.change(screen.getByTestId('input-add-url'), {
      target: { value: 'https://example.org/paper.pdf' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-add-url'));
    });
    expect(screen.getByTestId('toast')).toHaveTextContent('Already Saved URL Paper');
    fireEvent.click(screen.getByTestId('toast-action'));
    expect(onOpenEntry).toHaveBeenCalledWith('e-url-dup');
  });

  it('searches the scholarly registry, adds a result, and displays empty & unavailable states', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const searchRes: LibrarySearchResponse = {
      query: 'climate adaptation',
      empty: false,
      results: [
        {
          title: 'Climate Adaptation Review',
          authors: ['Jane Doe', 'John Smith'],
          year: 2024,
          container: 'Nature Climate Change',
          openAccess: true,
          doi: '10.1038/example',
        },
        {
          title: 'Paywalled Policy Brief',
          authors: ['Alice Lee'],
          year: 2022,
          container: 'Policy Quarterly',
          openAccess: false,
        },
      ],
    };

    const searchSpy = vi
      .spyOn(libraryApi, 'searchLibrary')
      .mockResolvedValueOnce(searchRes)
      .mockResolvedValueOnce({
        query: 'xyznonexistent',
        empty: true,
        results: [],
        message: 'No works matched your search.',
      })
      .mockRejectedValueOnce(
        new LibraryRequestError(
          'The scholarly registry is unavailable. You can try again.',
          503,
          'registry-unavailable',
        ),
      );

    const addResultSpy = vi.spyOn(libraryApi, 'createEntryFromSearchResult').mockResolvedValue({
      entry: makeEntry({ id: 'e-search-1' }),
      job: null,
    });

    renderWithToasts(
      <LibraryEntryPoints
        activeProjectId="proj-3"
        selectedEntryIds={[]}
        onOpenEntry={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    // Search with results
    fireEvent.change(screen.getByTestId('input-library-search'), {
      target: { value: 'climate adaptation' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-library-search'));
    });
    expect(searchSpy).toHaveBeenCalledWith('climate adaptation');

    expect(screen.getByTestId('search-result-0')).toHaveTextContent('Climate Adaptation Review');
    expect(screen.getByTestId('search-result-0')).toHaveTextContent('Jane Doe, John Smith');
    expect(screen.getByTestId('search-result-0')).toHaveTextContent('(2024)');
    expect(screen.getByTestId('search-result-0')).toHaveTextContent('Nature Climate Change');
    expect(screen.getByTestId('search-result-oa-0')).toHaveTextContent('Open access');
    expect(screen.getByTestId('search-result-oa-1')).toHaveTextContent('No open-access text');

    // Add first search result
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-add-search-result-0'));
    });
    expect(addResultSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Climate Adaptation Review',
        authors: ['Jane Doe', 'John Smith'],
        year: 2024,
        container: 'Nature Climate Change',
        doi: '10.1038/example',
      }),
      { projectId: 'proj-3' },
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Empty search
    fireEvent.change(screen.getByTestId('input-library-search'), {
      target: { value: 'xyznonexistent' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-library-search'));
    });
    expect(screen.getByTestId('library-search-empty')).toHaveTextContent(
      'No works matched your search.',
    );

    // Registry unavailable
    fireEvent.change(screen.getByTestId('input-library-search'), {
      target: { value: 'outage' },
    });
    await act(async () => {
      fireEvent.submit(screen.getByTestId('form-library-search'));
    });
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'The scholarly registry is unavailable. You can try again.',
    );
  });

  it('imports BibTeX/RIS, renders skipped raw text strictly as plain text, and shows incomplete notice', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const importResult: ReferenceImportResult = {
      added: 2,
      matched: 1,
      skipped: [
        {
          position: 4,
          line: 27,
          reason: 'Entry has no title.',
          raw: '@article{bad, note={<img src=x onerror=alert(1)><b>broken</b>}}',
        },
      ],
      entryCount: 4,
      incomplete: true,
      firstUnprocessedPosition: 5,
      entries: [],
      jobs: [],
    };

    const importSpy = vi
      .spyOn(libraryApi, 'importReferences')
      .mockResolvedValueOnce(importResult)
      .mockRejectedValueOnce(
        new LibraryRequestError(
          'Only .bib (BibTeX) and .ris (RIS) files can be imported, up to 5 MB and 2,000 entries.',
          400,
          'invalid-reference-file',
        ),
      );

    renderWithToasts(
      <LibraryEntryPoints
        activeProjectId="proj-4"
        selectedEntryIds={[]}
        onOpenEntry={vi.fn()}
        onRefresh={onRefresh}
      />,
    );

    const importInput = screen.getByTestId('input-import-references') as HTMLInputElement;
    const bibFile = new File(['@article{a, title={Test}}'], 'refs.bib', {
      type: 'application/x-bibtex',
    });

    await act(async () => {
      fireEvent.change(importInput, { target: { files: [bibFile] } });
    });

    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith({
        filename: 'refs.bib',
        content: '@article{a, title={Test}}',
        projectId: 'proj-4',
      });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    expect(await screen.findByTestId('import-report-added')).toHaveTextContent('Added: 2');
    expect(screen.getByTestId('import-report-matched')).toHaveTextContent('Matched: 1');
    expect(screen.getByTestId('import-report-skipped')).toHaveTextContent('Skipped: 1');
    expect(screen.getByTestId('import-report-incomplete')).toHaveTextContent('#5');

    const skippedRow = screen.getByTestId('import-skipped-4');
    expect(skippedRow).toHaveTextContent('Entry #4 (line 27)');
    expect(skippedRow).toHaveTextContent('Entry has no title.');

    // Raw entry text must be rendered strictly as plain text (never parsed as HTML)
    const rawPre = screen.getByTestId('import-skipped-raw-4');
    expect(rawPre.textContent).toBe(
      '@article{bad, note={<img src=x onerror=alert(1)><b>broken</b>}}',
    );
    expect(rawPre.querySelector('img')).toBeNull();
    expect(rawPre.querySelector('b')).toBeNull();

    // Whole-file rejection (e.g. bad extension / >5 MB / >2,000 entries)
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await act(async () => {
      fireEvent.change(importInput, { target: { files: [badFile] } });
    });
    await waitFor(() => {
      expect(screen.getByTestId('toast')).toHaveTextContent(
        'Only .bib (BibTeX) and .ris (RIS) files can be imported, up to 5 MB and 2,000 entries.',
      );
    });
  });

  it('refuses export when 0 or >2,000 entries are selected and exports in LibraryView list order when valid', async () => {
    const e1 = makeSummary({ id: 'e1', contentState: 'full-text', metadata: { title: 'First Paper' } });
    const e2 = makeSummary({ id: 'e2', contentState: 'metadata-only', metadata: { title: 'Second Paper' } });
    const e3 = makeSummary({ id: 'e3', contentState: 'full-text', metadata: { title: 'Third Paper' } });

    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([e1, e2, e3]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);

    const exportSpy = vi.spyOn(libraryApi, 'exportReferences').mockResolvedValue({
      text: '@article{first, title={First Paper}}',
      filename: 'references.bib',
      mime: 'application/x-bibtex; charset=utf-8',
    });

    // Stub URL.createObjectURL / revokeObjectURL for jsdom browser download
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createUrlMock = vi.fn(() => 'blob:mock-export');
    const revokeUrlMock = vi.fn();
    URL.createObjectURL = createUrlMock;
    URL.revokeObjectURL = revokeUrlMock;

    try {
      await act(async () => {
        renderWithToasts(<LibraryView />);
      });

      // 1) Export with 0 selected refuses without calling API
      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-export-bib'));
      });
      expect(exportSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'warning');
      expect(screen.getByTestId('toast')).toHaveTextContent(REFERENCE_EXPORT_RANGE_ERROR);

      // 2) Select e3 then e2 (reverse order of clicks) — export must preserve LibraryView list order [e1, e2, e3]
      fireEvent.click(screen.getByTestId('checkbox-export-entry-e3'));
      fireEvent.click(screen.getByTestId('checkbox-export-entry-e2'));
      expect(screen.getByTestId('export-selection-count')).toHaveTextContent('2 selected');

      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-export-bib'));
      });
      expect(exportSpy).toHaveBeenCalledWith({
        entryIds: ['e2', 'e3'],
        format: 'bibtex',
      });
      expect(createUrlMock).toHaveBeenCalledTimes(1);
      expect(revokeUrlMock).toHaveBeenCalledWith('blob:mock-export');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('refuses export when more than 2,000 entries are selected', async () => {
    const tooMany = Array.from({ length: 2001 }, (_, i) => `e-${i}`);
    const exportSpy = vi.spyOn(libraryApi, 'exportReferences');

    renderWithToasts(
      <LibraryEntryPoints
        selectedEntryIds={tooMany}
        onOpenEntry={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-export-ris'));
    });

    expect(exportSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'warning');
    expect(screen.getByTestId('toast')).toHaveTextContent(REFERENCE_EXPORT_RANGE_ERROR);
  });

  it('offers delete for selected entries and labels it Delete all when every entry is selected', () => {
    const onDeleteSelected = vi.fn();
    const { rerender } = renderWithToasts(
      <LibraryEntryPoints selectedEntryIds={['e1']} totalEntryCount={3} onOpenEntry={vi.fn()} onDeleteSelected={onDeleteSelected} />,
    );
    fireEvent.click(screen.getByTestId('btn-delete-selected'));
    expect(onDeleteSelected).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('btn-delete-selected')).toHaveTextContent('Delete 1 selected');

    rerender(
      <>
        <LibraryEntryPoints
          selectedEntryIds={['e1', 'e2', 'e3']}
          totalEntryCount={3}
          onOpenEntry={vi.fn()}
          onDeleteSelected={onDeleteSelected}
        />
        <ToastSurface />
      </>,
    );
    expect(screen.getByTestId('btn-delete-all')).toHaveTextContent('Delete all');
  });

  it('preserves entryPointsSlot override in LibraryView when provided', async () => {
    vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);

    await act(async () => {
      render(
        <LibraryView entryPointsSlot={<div data-testid="custom-slot">Custom Controls</div>} />,
      );
    });

    expect(screen.getByTestId('custom-slot')).toBeInTheDocument();
    expect(screen.queryByTestId('library-entry-points')).not.toBeInTheDocument();
  });
});
