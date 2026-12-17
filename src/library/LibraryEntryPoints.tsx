/**
 * `LibraryEntryPoints` — Entry_Point controls for the `LibraryView` (Task 14.2).
 *
 * Covers Requirements 1.9, 2.1–2.8, 2.12, 2.13, 3.3, 8.2, 8.3, 8.9, 8.10, 8.11:
 *   - Upload PDF (`createEntryFromFile`)
 *   - Add by DOI (`createEntryFromDoi`)
 *   - Add by URL (`createEntryFromUrl`)
 *   - Library_Search (`searchLibrary`) with up to 25 results (title, authors,
 *     year, container, open-access badge) and per-result Add button
 *     (`createEntryFromSearchResult`)
 *   - BibTeX / RIS import (`importReferences`) with added / matched / skipped
 *     report (entry text strictly rendered as plain text, never markup) and
 *     early-stop `incomplete` notice
 *   - BibTeX / RIS export (`exportReferences`) for 1–2,000 selected entries
 *     with browser download and out-of-range refusal message
 *   - Surfaces every rejection, Library_Limit, registry-unavailable, and
 *     duplicate notice (with existing entry title and Open control) from the API.
 */

import { useCallback, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';

import { Button } from '../ui/Button';
import { TextInput } from '../ui/TextInput';
import { showError, showInfo, showLoading, showSuccess, showWarning } from '../app/Toasts';
import * as libraryApi from './api';
import { LibraryRequestError } from './api';
import type {
  CreateEntryResponse,
  ExportReferencesResponse,
  LibrarySearchResponse,
  LibrarySearchResult,
  PublicationMetadata,
  ReferenceFormat,
  ReferenceImportResult,
} from './api';
import { libraryActions } from './useLibraryStore';

/** Maximum number of entries allowed in a single reference export (Requirement 8.11). */
export const REFERENCE_EXPORT_MAX_ENTRIES = 2_000;

/** Message shown when 0 or >2,000 entries are selected for export (Requirement 8.11). */
export const REFERENCE_EXPORT_RANGE_ERROR = 'An export takes 1 to 2,000 library entries.';

/** Maximum number of Library_Search results rendered (Requirement 2.6). */
export const LIBRARY_SEARCH_MAX_RESULTS = 25;

export interface LibraryEntryPointsProps {
  /** Currently active project id, attached to new entries & imports when set. */
  readonly activeProjectId?: string | null;
  /** Selected entry ids in Library_View list order for reference export. */
  readonly selectedEntryIds: readonly string[];
  /** Total number of entries currently in the library (for Select All / Clear controls). */
  readonly totalEntryCount?: number;
  /** Called when the Researcher clicks Open on a duplicate notice. */
  readonly onOpenEntry: (entryId: string) => void;
  /** Called after any mutation to refresh entries, jobs, and inclusions. */
  readonly onRefresh?: () => Promise<void> | void;
  /** Select all currently listed entries for reference export. */
  readonly onSelectAllForExport?: () => void;
  /** Clear the current export selection. */
  readonly onClearExportSelection?: () => void;
  /** Ask for confirmation before deleting the currently selected entries. */
  readonly onDeleteSelected?: () => void;
  /** Optional download handler (defaults to Blob + anchor click; injectable for tests). */
  readonly onDownloadFile?: (res: ExportReferencesResponse) => void;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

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

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsText(file);
  });
}

function searchResultToMetadata(result: LibrarySearchResult): PublicationMetadata {
  const meta: Record<string, unknown> = {
    title: result.title,
    authors: [...result.authors],
  };
  if (result.year !== null) meta.year = result.year;
  if (result.container !== null) meta.container = result.container;
  if (result.doi) meta.doi = result.doi;
  if (result.url) meta.url = result.url;
  if (result.date) meta.date = result.date;
  if (result.volume) meta.volume = result.volume;
  if (result.issue) meta.issue = result.issue;
  if (result.pages) meta.pages = result.pages;
  if (result.kind) meta.kind = result.kind;
  return meta;
}

/** Trigger a browser download for exported BibTeX or RIS text. */
export function triggerReferenceDownload(res: ExportReferencesResponse): void {
  const blob = new Blob([res.text], { type: res.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = res.filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* -------------------------------------------------------------------------- */
/* Component                                                                  */
/* -------------------------------------------------------------------------- */

export function LibraryEntryPoints({
  activeProjectId = null,
  selectedEntryIds,
  totalEntryCount = 0,
  onOpenEntry,
  onRefresh,
  onSelectAllForExport,
  onClearExportSelection,
  onDeleteSelected,
  onDownloadFile,
}: LibraryEntryPointsProps): JSX.Element {
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const [doiInput, setDoiInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [searchInput, setSearchInput] = useState('');

  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [submittingDoi, setSubmittingDoi] = useState(false);
  const [submittingUrl, setSubmittingUrl] = useState(false);
  const [searching, setSearching] = useState(false);
  const [importingRefs, setImportingRefs] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ReferenceFormat | null>(null);
  const [addingSearchIdx, setAddingSearchIdx] = useState<number | null>(null);
  const [addedSearchIndices, setAddedSearchIndices] = useState<ReadonlySet<number>>(() => new Set());

  const [importReport, setImportReport] = useState<ReferenceImportResult | null>(null);
  const [searchResponse, setSearchResponse] = useState<LibrarySearchResponse | null>(null);

  const ENTRY_TOAST_KEY = 'library-entry-points';

  const runRefresh = useCallback(async () => {
    if (onRefresh) {
      await onRefresh();
    } else {
      await libraryActions.refreshEntries();
    }
  }, [onRefresh]);

  const entryOpts = useCallback(
    () => (activeProjectId ? { projectId: activeProjectId } : undefined),
    [activeProjectId],
  );

  const handleEntryCreated = useCallback(
    async (res: CreateEntryResponse, successMessage: string) => {
      if (res.duplicate) {
        const duplicate = res.duplicate;
        showInfo(`${duplicate.message} ${duplicate.title}`, {
          key: ENTRY_TOAST_KEY,
          action: { label: 'Open', onClick: () => onOpenEntry(duplicate.id) },
        });
      } else {
        showSuccess(successMessage, { key: ENTRY_TOAST_KEY });
      }
      try {
        await runRefresh();
      } catch {
        /* refresh failure should not hide the created/duplicate result */
      }
    },
    [ENTRY_TOAST_KEY, onOpenEntry, runRefresh],
  );

  /* ---- 1. PDF upload ---- */
  const handlePdfFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingPdf(true);
    showLoading('Uploading PDF…', { key: ENTRY_TOAST_KEY });
    try {
      const res = await libraryApi.createEntryFromFile(file, entryOpts());
      await handleEntryCreated(res, 'PDF added to your library.');
    } catch (err) {
      showError(formatApiError(err, 'Failed to upload PDF.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setUploadingPdf(false);
    }
  };

  /* ---- 2. Add by DOI ---- */
  const handleDoiSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = doiInput.trim();
    if (!trimmed) return;

    setSubmittingDoi(true);
    showLoading('Adding by DOI…', { key: ENTRY_TOAST_KEY });
    try {
      const res = await libraryApi.createEntryFromDoi(trimmed, entryOpts());
      setDoiInput('');
      await handleEntryCreated(res, 'Reference added from DOI.');
    } catch (err) {
      showError(formatApiError(err, 'Failed to add entry from DOI.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setSubmittingDoi(false);
    }
  };

  /* ---- 3. Add by URL ---- */
  const handleUrlSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;

    setSubmittingUrl(true);
    showLoading('Adding from URL…', { key: ENTRY_TOAST_KEY });
    try {
      const res = await libraryApi.createEntryFromUrl(trimmed, entryOpts());
      setUrlInput('');
      await handleEntryCreated(res, 'Reference added from URL.');
    } catch (err) {
      showError(formatApiError(err, 'Failed to add entry from URL.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setSubmittingUrl(false);
    }
  };

  /* ---- 4. Library Search ---- */
  const handleSearchSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) return;

    setSearching(true);
    showLoading('Searching the scholarly registry…', { key: ENTRY_TOAST_KEY });
    setAddedSearchIndices(new Set());
    try {
      const res = await libraryApi.searchLibrary(trimmed);
      setSearchResponse(res);
      if (res.empty || res.results.length === 0) {
        showInfo(res.message || 'No works matched your search.', { key: ENTRY_TOAST_KEY });
      } else {
        const count = Math.min(res.results.length, LIBRARY_SEARCH_MAX_RESULTS);
        showSuccess(`Found ${count} ${count === 1 ? 'work' : 'works'}.`, { key: ENTRY_TOAST_KEY });
      }
    } catch (err) {
      setSearchResponse(null);
      showError(
        formatApiError(err, 'The scholarly registry is unavailable. Please try again.'),
        { key: ENTRY_TOAST_KEY },
      );
    } finally {
      setSearching(false);
    }
  };

  const handleAddSearchResult = async (result: LibrarySearchResult, idx: number) => {
    setAddingSearchIdx(idx);
    showLoading('Adding reference…', { key: ENTRY_TOAST_KEY });
    try {
      const res = await libraryApi.createEntryFromSearchResult(
        searchResultToMetadata(result),
        entryOpts(),
      );
      setAddedSearchIndices((prev) => {
        const next = new Set(prev);
        next.add(idx);
        return next;
      });
      await handleEntryCreated(res, 'Reference added to your library.');
    } catch (err) {
      showError(formatApiError(err, 'Failed to add search result.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setAddingSearchIdx(null);
    }
  };

  /* ---- 5. Reference import (.bib / .ris) ---- */
  const handleImportFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportingRefs(true);
    showLoading('Importing references…', { key: ENTRY_TOAST_KEY });
    setImportReport(null);
    try {
      const content = await readFileAsText(file);
      const report = await libraryApi.importReferences({
        filename: file.name,
        content,
        ...(activeProjectId ? { projectId: activeProjectId } : {}),
      });
      setImportReport(report);
      if (report.incomplete || report.skipped.length > 0) {
        showWarning(
          `Imported ${report.added} ${report.added === 1 ? 'reference' : 'references'}; ${report.skipped.length} skipped.`,
          { key: ENTRY_TOAST_KEY },
        );
      } else {
        showSuccess(
          `Imported ${report.added} ${report.added === 1 ? 'reference' : 'references'}.`,
          { key: ENTRY_TOAST_KEY },
        );
      }
      try {
        await runRefresh();
      } catch {
        /* keep the import report visible even if refresh fails */
      }
    } catch (err) {
      showError(formatApiError(err, 'Failed to import references.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setImportingRefs(false);
    }
  };

  /* ---- 6. Reference export (.bib / .ris) ---- */
  const handleExport = async (format: ReferenceFormat) => {
    if (selectedEntryIds.length < 1 || selectedEntryIds.length > REFERENCE_EXPORT_MAX_ENTRIES) {
      showWarning(REFERENCE_EXPORT_RANGE_ERROR, { key: ENTRY_TOAST_KEY });
      return;
    }

    setExportingFormat(format);
    showLoading('Preparing reference export…', { key: ENTRY_TOAST_KEY });
    try {
      const res = await libraryApi.exportReferences({
        entryIds: selectedEntryIds,
        format,
      });
      if (onDownloadFile) {
        onDownloadFile(res);
      } else {
        triggerReferenceDownload(res);
      }
      showSuccess('Reference export downloaded.', { key: ENTRY_TOAST_KEY });
    } catch (err) {
      showError(formatApiError(err, 'Failed to export references.'), { key: ENTRY_TOAST_KEY });
    } finally {
      setExportingFormat(null);
    }
  };

  const visibleSearchResults = searchResponse
    ? searchResponse.results.slice(0, LIBRARY_SEARCH_MAX_RESULTS)
    : [];

  return (
    <div className="flex flex-col gap-3" data-testid="library-entry-points">
      {/* Row 1: File upload, BibTeX/RIS import, and reference export controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Upload PDF */}
          <input
            ref={pdfInputRef}
            type="file"
            accept="application/pdf,.pdf"
            onChange={handlePdfFileChange}
            className="hidden"
            aria-label="Upload PDF file"
            data-testid="input-upload-pdf"
          />
          <Button
            size="sm"
            variant="primary"
            loading={uploadingPdf}
            onClick={() => pdfInputRef.current?.click()}
            data-testid="btn-upload-pdf"
          >
            Upload PDF
          </Button>

          {/* Import BibTeX / RIS */}
          <input
            ref={importInputRef}
            type="file"
            accept=".bib,.ris"
            onChange={handleImportFileChange}
            className="hidden"
            aria-label="Import BibTeX or RIS reference file"
            data-testid="input-import-references"
          />
          <Button
            size="sm"
            variant="secondary"
            loading={importingRefs}
            onClick={() => importInputRef.current?.click()}
            data-testid="btn-import-references"
          >
            Import .bib / .ris
          </Button>
        </div>

        {/* Export selected references */}
        <div className="flex flex-wrap items-center gap-2" data-testid="reference-export-controls">
          <span
            className="font-sans text-[11.5px] uppercase tracking-[0.05em] text-muted"
            data-testid="export-selection-count"
          >
            {selectedEntryIds.length} selected
          </span>
          {totalEntryCount > 0 && onSelectAllForExport && selectedEntryIds.length < totalEntryCount && (
            <Button
              size="sm"
              variant="ghost"
              onClick={onSelectAllForExport}
              data-testid="btn-export-select-all"
            >
              Select all
            </Button>
          )}
          {selectedEntryIds.length > 0 && onClearExportSelection && (
            <Button
              size="sm"
              variant="ghost"
              onClick={onClearExportSelection}
              data-testid="btn-export-clear-selection"
            >
              Clear
            </Button>
          )}
          {selectedEntryIds.length > 0 && onDeleteSelected && (
            <Button
              size="sm"
              variant="destructive"
              onClick={onDeleteSelected}
              data-testid={
                totalEntryCount > 0 && selectedEntryIds.length === totalEntryCount
                  ? 'btn-delete-all'
                  : 'btn-delete-selected'
              }
            >
              {totalEntryCount > 0 && selectedEntryIds.length === totalEntryCount
                ? 'Delete all'
                : `Delete ${selectedEntryIds.length} selected`}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            loading={exportingFormat === 'bibtex'}
            onClick={() => void handleExport('bibtex')}
            data-testid="btn-export-bib"
          >
            Export .bib
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={exportingFormat === 'ris'}
            onClick={() => void handleExport('ris')}
            data-testid="btn-export-ris"
          >
            Export .ris
          </Button>
        </div>
      </div>

      {/* Row 2: DOI, URL, and Library_Search forms */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <form
          onSubmit={(e) => void handleDoiSubmit(e)}
          className="flex items-center gap-1.5"
          data-testid="form-add-doi"
        >
          <TextInput
            value={doiInput}
            onChange={(e) => setDoiInput(e.target.value)}
            placeholder="DOI (e.g. 10.1000/xyz)"
            aria-label="Add by DOI"
            className="h-7 py-1 px-2 text-[12px]"
            data-testid="input-add-doi"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={submittingDoi}
            disabled={!doiInput.trim()}
            data-testid="btn-add-doi"
          >
            Add DOI
          </Button>
        </form>

        <form
          onSubmit={(e) => void handleUrlSubmit(e)}
          className="flex items-center gap-1.5"
          data-testid="form-add-url"
        >
          <TextInput
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="URL (https://...)"
            aria-label="Add by URL"
            className="h-7 py-1 px-2 text-[12px]"
            data-testid="input-add-url"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={submittingUrl}
            disabled={!urlInput.trim()}
            data-testid="btn-add-url"
          >
            Add URL
          </Button>
        </form>

        <form
          onSubmit={(e) => void handleSearchSubmit(e)}
          className="flex items-center gap-1.5"
          data-testid="form-library-search"
        >
          <TextInput
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search scholarly registry..."
            aria-label="Search scholarly registry"
            className="h-7 py-1 px-2 text-[12px]"
            data-testid="input-library-search"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={searching}
            disabled={!searchInput.trim()}
            data-testid="btn-library-search"
          >
            Search
          </Button>
        </form>
      </div>

      {/* BibTeX / RIS import report (Requirements 2.8, 2.13, 3.3, 8.2, 8.3, 8.10) */}
      {importReport && (
        <div
          className="px-3 py-2.5 rounded-[6px] border border-rule-strong bg-panel flex flex-col gap-2"
          role="status"
          data-testid="reference-import-report"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 font-sans text-[11px] text-ink-2">
              <span className="uppercase tracking-[0.05em] text-ink-strong font-medium">
                Reference import
              </span>
              <span data-testid="import-report-added">Added: {importReport.added}</span>
              <span data-testid="import-report-matched">Matched: {importReport.matched}</span>
              <span data-testid="import-report-skipped">Skipped: {importReport.skipped.length}</span>
              <span className="text-muted">Total: {importReport.entryCount}</span>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setImportReport(null)}
              aria-label="Dismiss import report"
              data-testid="btn-dismiss-import-report"
            >
              Dismiss
            </Button>
          </div>

          {importReport.incomplete && (
            <div
              className="px-2.5 py-1.5 rounded-[6px] border border-danger/40 bg-danger-soft text-danger font-sans text-[12.5px]"
              role="alert"
              data-testid="import-report-incomplete"
            >
              Import incomplete: stopped before all entries were processed. Already created entries were kept.
              {importReport.firstUnprocessedPosition !== undefined && (
                <> First unprocessed entry: #{importReport.firstUnprocessedPosition}.</>
              )}
              {importReport.error && <> {importReport.error}</>}
            </div>
          )}

          {importReport.skipped.length > 0 && (
            <ul
              className="m-0 p-0 list-none flex flex-col gap-1.5 border-t border-rule pt-2"
              aria-label="Skipped references"
              data-testid="import-report-skipped-list"
            >
              {importReport.skipped.map((item) => (
                <li
                  key={`${item.position}-${item.line}`}
                  className="text-[12px] flex flex-col gap-0.5"
                  data-testid={`import-skipped-${item.position}`}
                >
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-sans text-[11.5px] text-ink-strong">
                      Entry #{item.position} (line {item.line})
                    </span>
                    <span className="font-sans text-[12.5px] text-danger">{item.reason}</span>
                  </div>
                  {item.raw && (
                    <pre
                      className="m-0 px-2 py-1 rounded-[6px] bg-sunken border border-rule font-sans text-[11px] text-ink-read whitespace-pre-wrap break-words"
                      data-testid={`import-skipped-raw-${item.position}`}
                    >
                      {item.raw}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Library_Search results (Requirements 2.6, 2.7) */}
      {searchResponse && (
        <div
          className="px-3 py-2.5 rounded-[6px] border border-rule-strong bg-panel flex flex-col gap-2"
          data-testid="library-search-results"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-sans text-[11.5px] uppercase tracking-[0.06em] text-muted">
              Search results for &ldquo;{searchResponse.query}&rdquo; ({visibleSearchResults.length})
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSearchResponse(null)}
              data-testid="btn-close-search-results"
            >
              Close
            </Button>
          </div>

          {searchResponse.empty || visibleSearchResults.length === 0 ? (
            <p
              className="m-0 font-sans text-[13px] text-ink-3"
              data-testid="library-search-empty"
            >
              {searchResponse.message || 'No works matched your search.'}
            </p>
          ) : (
            <ul className="m-0 p-0 list-none max-h-[260px] overflow-y-auto divide-y divide-rule">
              {visibleSearchResults.map((result, idx) => {
                const isAdded = addedSearchIndices.has(idx);
                return (
                  <li
                    key={`${result.doi ?? result.title}-${idx}`}
                    className="py-2 flex items-start justify-between gap-3"
                    data-testid={`search-result-${idx}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-sans text-[14px] leading-[19px] font-medium text-ink-strong">
                          {result.title}
                        </span>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded-[6px] border font-sans text-[11px] uppercase tracking-[0.05em] ${
                            result.openAccess
                              ? 'border-finding/40 text-finding bg-finding/5'
                              : 'border-rule-2 text-muted bg-sunken'
                          }`}
                          data-testid={`search-result-oa-${idx}`}
                        >
                          {result.openAccess ? 'Open access' : 'No open-access text'}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-sans text-[12.5px] text-ink-read">
                        {result.authors.length > 0 && <span>{result.authors.join(', ')}</span>}
                        {result.year !== null && (
                          <span className="font-sans text-[11px] text-ink-3">({result.year})</span>
                        )}
                        {result.container && <span className="italic text-ink-3">{result.container}</span>}
                      </div>
                    </div>

                    <Button
                      size="sm"
                      variant="secondary"
                      loading={addingSearchIdx === idx}
                      disabled={isAdded}
                      onClick={() => void handleAddSearchResult(result, idx)}
                      data-testid={`btn-add-search-result-${idx}`}
                    >
                      {isAdded ? 'Added' : 'Add'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
