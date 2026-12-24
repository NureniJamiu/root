/**
 * Component tests for `LibraryView` and `LibraryEntryDetail` (Task 14.4).
 *
 * Covers Requirements 1.7, 1.13, 6.2, 11.8, 12.1, 12.13, 16.8:
 *   1. Delete confirmation lists every including project by name (or explicitly
 *      states no project includes it); Cancel leaves the entry untouched; failed
 *      delete keeps the entry listed with an error message.
 *   2. Candidate Evidence_Items display the `"AI proposal"` label alongside
 *      Accept, Edit, and Reject controls.
 *   3. Confidence displays strictly as label text (`supported`,
 *      `partially-supported`, `uncertain` — no numeric scores) next to the
 *      quoted passage.
 *   4. `metadata-only` entries show `"Reference only, no text"`, the attach-PDF
 *      action, and AI extraction disabled/unavailable with explanation.
 *   5. Failed metadata / quality / relevance / dimension-state writes re-show
 *      stored values with an error message.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Dimension, DimensionId, EvidenceItem } from '../../lib/evidence-record';
import * as libraryApi from '../api';
import type {
  EntryInclusionView,
  LibraryEntryDetail as LibraryEntryDetailData,
  LibraryEntrySummary,
} from '../api';
import { LibraryEntryDetail } from '../LibraryEntryDetail';
import { LibraryView } from '../LibraryView';
import { libraryActions } from '../useLibraryStore';

/* -------------------------------------------------------------------------- */
/* Test factories                                                             */
/* -------------------------------------------------------------------------- */

function makeEntry(
  overrides: Partial<LibraryEntrySummary> & { id: string },
): LibraryEntrySummary {
  return {
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: {
      title: `Study ${overrides.id}`,
      authors: ['Ada Lovelace', 'Grace Hopper'],
      year: 2024,
      container: 'Journal of Empirical Research',
    },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: null,
    pageNotes: null,
    createdAt: '2026-03-10T10:00:00.000Z',
    updatedAt: '2026-03-10T10:00:00.000Z',
    jobStatus: 'succeeded',
    jobStage: 'indexing',
    suspectedDuplicateIds: [],
    paperTextVersions: [1],
    ...overrides,
  };
}

function makeEvidenceItem(
  overrides: Partial<EvidenceItem> & { id: string; dimensionId: DimensionId },
): EvidenceItem {
  const defaultAnchor = {
    libraryEntryId: 'e1',
    version: 1,
    page: 3,
    start: 100,
    end: 152,
    quote: 'Sample quoted passage from the paper text.',
  };
  const anchor = overrides.anchor !== undefined ? overrides.anchor : defaultAnchor;
  return {
    entryId: overrides.anchor?.libraryEntryId ?? 'e1',
    text: `Extracted item ${overrides.id}`,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'candidate',
    anchor,
    provenance: {
      origin: 'extracted',
      extractor: {
        by: 'ai',
        ai: {
          feature: 'ai.extract',
          model: 'gemini-2.5-flash',
          acceptedAt: '2026-03-10T10:00:00.000Z',
        },
      },
      anchor: anchor ?? defaultAnchor,
      edited: false,
    },
    ...overrides,
  };
}

function makeInclusionView(
  overrides: Partial<EntryInclusionView> & { projectId: string; entryId: string },
): EntryInclusionView {
  return {
    status: 'accepted',
    origin: 'researcher',
    reason: null,
    relevance: 'not-assessed',
    createdAt: '2026-03-10T10:00:00.000Z',
    updatedAt: '2026-03-10T10:00:00.000Z',
    projectTitle: `Project ${overrides.projectId}`,
    ...overrides,
  };
}

function makeDetail(
  entry: LibraryEntrySummary,
  overrides: Partial<LibraryEntryDetailData> = {},
): LibraryEntryDetailData {
  return {
    id: entry.id,
    contentState: entry.contentState,
    verificationStatus: entry.verificationStatus,
    origin: entry.origin,
    sourceQuality: entry.sourceQuality,
    metadata: entry.metadata,
    registryRecord: entry.registryRecord,
    originalMime: entry.originalMime,
    originalSha256: entry.originalSha256,
    pageNotes: entry.pageNotes,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    dimensions: [],
    inclusions: [],
    job: null,
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('LibraryView & LibraryEntryDetail component tests', () => {
  beforeEach(() => {
    libraryActions.reset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    libraryActions.reset();
  });

  /* ------------------------------------------------------------------------ */
  /* 1. Delete confirmation (Requirements 1.7, 1.13)                          */
  /* ------------------------------------------------------------------------ */

  describe('delete confirmation (Reqs 1.7, 1.13)', () => {
    it('lists every including project by name when included in one or more projects', async () => {
      const entry = makeEntry({ id: 'e-del-1', metadata: { title: 'Shared Paper', year: 2024 } });
      const detail = makeDetail(entry, {
        inclusions: [
          makeInclusionView({
            projectId: 'p1',
            entryId: 'e-del-1',
            projectTitle: 'Climate Adaptation Review',
          }),
          makeInclusionView({
            projectId: 'p2',
            entryId: 'e-del-1',
            projectTitle: 'Urban Resilience Synthesis',
          }),
        ],
      });

      vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry]);
      vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'listProjectInclusions').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);

      await act(async () => {
        render(
          <LibraryView
            projects={[
              { id: 'p1', title: 'Climate Adaptation Review' },
              { id: 'p2', title: 'Urban Resilience Synthesis' },
            ]}
          />,
        );
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-del-1'));
      });

      fireEvent.click(screen.getByTestId('btn-delete-entry'));

      const dialog = screen.getByTestId('delete-confirmation-panel');
      expect(dialog).toBeInTheDocument();
      const projectList = screen.getByTestId('delete-confirmation-projects');
      expect(within(projectList).getByText('Climate Adaptation Review')).toBeInTheDocument();
      expect(within(projectList).getByText('Urban Resilience Synthesis')).toBeInTheDocument();
      expect(screen.queryByTestId('delete-confirmation-no-projects')).not.toBeInTheDocument();
    });

    it('explicitly states no project includes the entry when included in 0 projects', async () => {
      const entry = makeEntry({ id: 'e-del-0', metadata: { title: 'Unlinked Paper', year: 2023 } });
      const detail = makeDetail(entry, { inclusions: [] });

      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      fireEvent.click(screen.getByTestId('btn-delete-entry'));

      expect(screen.getByTestId('delete-confirmation-panel')).toBeInTheDocument();
      expect(screen.getByTestId('delete-confirmation-no-projects')).toHaveTextContent(
        'No project includes this entry.',
      );
      expect(screen.queryByTestId('delete-confirmation-projects')).not.toBeInTheDocument();
    });

    it('leaves the entry untouched and performs no delete call when Cancel is clicked', async () => {
      const entry = makeEntry({ id: 'e-cancel', metadata: { title: 'Keep Me', year: 2024 } });
      const detail = makeDetail(entry, {
        inclusions: [
          makeInclusionView({ projectId: 'p1', entryId: 'e-cancel', projectTitle: 'Main Thesis' }),
        ],
      });

      vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry]);
      vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'listProjectInclusions').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);
      const deleteSpy = vi
        .spyOn(libraryApi, 'deleteEntry')
        .mockResolvedValue({ deleted: true, id: 'e-cancel' });

      await act(async () => {
        render(<LibraryView projects={[{ id: 'p1', title: 'Main Thesis' }]} />);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-cancel'));
      });

      fireEvent.click(screen.getByTestId('btn-delete-entry'));
      expect(screen.getByTestId('delete-confirmation-panel')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('btn-delete-cancel'));

      expect(deleteSpy).not.toHaveBeenCalled();
      expect(screen.queryByTestId('delete-confirmation-panel')).not.toBeInTheDocument();
      expect(screen.getByTestId('library-entry-e-cancel')).toBeInTheDocument();
      expect(screen.getByTestId('library-entry-detail-e-cancel')).toBeInTheDocument();
    });

    it('keeps the entry listed with an error message on failed delete, and deletes on retry', async () => {
      const entry = makeEntry({ id: 'e-fail-del', metadata: { title: 'Retry Delete Paper', year: 2024 } });
      const detail = makeDetail(entry, { inclusions: [] });

      vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry]);
      vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);
      const deleteSpy = vi
        .spyOn(libraryApi, 'deleteEntry')
        .mockRejectedValueOnce(new Error('Storage error: deletion did not complete.'))
        .mockResolvedValueOnce({ deleted: true, id: 'e-fail-del' });

      await act(async () => {
        render(<LibraryView />);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-fail-del'));
      });

      fireEvent.click(screen.getByTestId('btn-delete-entry'));
      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-delete-confirm'));
      });

      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('detail-delete-error')).toHaveTextContent(
        'Storage error: deletion did not complete.',
      );
      // Entry remains listed in LibraryView and confirmation panel stays open for retry
      expect(screen.getByTestId('library-entry-e-fail-del')).toBeInTheDocument();
      expect(screen.getByTestId('delete-confirmation-panel')).toBeInTheDocument();

      // Confirming again completes the deletion
      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-delete-confirm'));
      });

      expect(deleteSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('library-entry-e-fail-del')).not.toBeInTheDocument();
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 2. Candidate Evidence_Items: "AI proposal" + Accept / Edit / Reject      */
  /*    (Requirement 12.1)                                                    */
  /* ------------------------------------------------------------------------ */

  describe('candidate Evidence_Items (Req 12.1)', () => {
    it('displays the "AI proposal" label alongside Accept, Edit, and Reject controls and the quoted passage', async () => {
      const entry = makeEntry({ id: 'e-cand' });
      const candidateItem = makeEvidenceItem({
        id: 'item-cand-1',
        dimensionId: 'findings',
        reviewStatus: 'candidate',
        text: 'Intervention reduced readmissions by 14%.',
        confidence: 'supported',
        anchor: {
          libraryEntryId: 'e-cand',
          version: 1,
          page: 5,
          start: 200,
          end: 256,
          quote: 'Thirty-day readmissions fell by 14% in the cohort.',
        },
      });
      const acceptedItem = makeEvidenceItem({
        id: 'item-acc-1',
        dimensionId: 'findings',
        reviewStatus: 'accepted',
        text: 'Sample size was 420 patients.',
        confidence: 'supported',
        anchor: {
          libraryEntryId: 'e-cand',
          version: 1,
          page: 2,
          start: 40,
          end: 78,
          quote: 'We enrolled 420 adult participants.',
        },
      });
      const findingsDim: Dimension = {
        dimensionId: 'findings',
        state: 'found',
        setByResearcher: false,
        items: [candidateItem, acceptedItem],
      };

      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(
        makeDetail(entry, { dimensions: [findingsDim] }),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      // Candidate item shows "AI proposal" + Accept, Edit, Reject + quoted passage
      const candEl = screen.getByTestId('evidence-item-item-cand-1');
      expect(within(candEl).getByTestId('item-ai-proposal-item-cand-1')).toHaveTextContent(
        'AI proposal',
      );
      expect(within(candEl).getByTestId('btn-item-accept-item-cand-1')).toHaveTextContent('Accept');
      expect(within(candEl).getByTestId('btn-item-edit-item-cand-1')).toHaveTextContent('Edit');
      expect(within(candEl).getByTestId('btn-item-reject-item-cand-1')).toHaveTextContent('Reject');
      expect(within(candEl).getByTestId('item-quote-item-cand-1')).toHaveTextContent(
        'Thirty-day readmissions fell by 14% in the cohort.',
      );

      // Accepted item does NOT show "AI proposal" or Accept/Reject; shows "Accepted" + "Mark as checked" + "Edit"
      const accEl = screen.getByTestId('evidence-item-item-acc-1');
      expect(within(accEl).queryByTestId('item-ai-proposal-item-acc-1')).not.toBeInTheDocument();
      expect(within(accEl).getByTestId('item-status-item-acc-1')).toHaveTextContent('Accepted');
      expect(within(accEl).getByTestId('btn-item-verify-item-acc-1')).toHaveTextContent(
        'Mark as checked',
      );
      expect(within(accEl).getByTestId('btn-item-edit-item-acc-1')).toHaveTextContent('Edit');
      expect(within(accEl).queryByTestId('btn-item-accept-item-acc-1')).not.toBeInTheDocument();
      expect(within(accEl).queryByTestId('btn-item-reject-item-acc-1')).not.toBeInTheDocument();
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 3. Confidence label text next to quoted passage (Requirement 11.8)       */
  /* ------------------------------------------------------------------------ */

  describe('Confidence display (Req 11.8)', () => {
    it('renders supported, partially-supported, and uncertain as label text next to the quoted passage with no numeric scores', async () => {
      const entry = makeEntry({ id: 'e-conf' });
      const items: EvidenceItem[] = [
        makeEvidenceItem({
          id: 'c-sup',
          dimensionId: 'findings',
          confidence: 'supported',
          anchor: {
            libraryEntryId: 'e-conf',
            version: 1,
            page: 4,
            start: 10,
            end: 50,
            quote: 'Effect was statistically significant.',
          },
        }),
        makeEvidenceItem({
          id: 'c-part',
          dimensionId: 'findings',
          confidence: 'partially-supported',
          anchor: {
            libraryEntryId: 'e-conf',
            version: 1,
            page: 6,
            start: 60,
            end: 105,
            quote: 'Subgroup trends pointed in the same direction.',
          },
        }),
        makeEvidenceItem({
          id: 'c-unc',
          dimensionId: 'findings',
          confidence: 'uncertain',
          anchor: {
            libraryEntryId: 'e-conf',
            version: 1,
            page: 8,
            start: 110,
            end: 155,
            quote: 'Long-term persistence remains to be tested.',
          },
        }),
      ];

      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(
        makeDetail(entry, {
          dimensions: [
            { dimensionId: 'findings', state: 'found', setByResearcher: false, items },
          ],
        }),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      const expectations = [
        { id: 'c-sup', label: 'supported', quote: 'Effect was statistically significant.' },
        {
          id: 'c-part',
          label: 'partially-supported',
          quote: 'Subgroup trends pointed in the same direction.',
        },
        { id: 'c-unc', label: 'uncertain', quote: 'Long-term persistence remains to be tested.' },
      ] as const;

      for (const { id, label, quote } of expectations) {
        const confidenceBadge = screen.getByTestId(`item-confidence-${id}`);
        const quoteEl = screen.getByTestId(`item-quote-${id}`);

        expect(confidenceBadge.textContent).toBe(label);
        expect(confidenceBadge.textContent).not.toMatch(/\d|%/);
        expect(quoteEl).toHaveTextContent(quote);
        // Confidence label is rendered in the same flex row next to the quoted passage
        expect(confidenceBadge.parentElement).toBe(quoteEl.parentElement);
      }
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 4. metadata-only label, attach-PDF action, and disabled AI extraction    */
  /*    (Requirement 6.2)                                                     */
  /* ------------------------------------------------------------------------ */

  describe('metadata-only entries (Req 6.2)', () => {
    it('shows "Reference only, no text", attach-PDF action, and disabled AI extraction with explanation in both list and detail views', async () => {
      const entry = makeEntry({
        id: 'e-meta',
        contentState: 'metadata-only',
        originalMime: null,
        paperTextVersions: [],
        metadata: { title: 'Paywalled Monograph', authors: ['Elena Rostova'], year: 2022 },
      });
      const detail = makeDetail(entry);

      vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry]);
      vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);
      const extractSpy = vi.spyOn(libraryApi, 'extractEntryEvidence');
      const attachSpy = vi.spyOn(libraryApi, 'attachPdf').mockResolvedValue({
        entry: { ...entry, contentState: 'processing' },
        job: null,
      });

      await act(async () => {
        render(<LibraryView />);
      });

      // List view assertions
      expect(screen.getByTestId('library-entry-content-state-e-meta')).toHaveTextContent(
        'Reference only, no text',
      );
      expect(screen.getByTestId('btn-attach-pdf-e-meta')).toBeEnabled();
      const listExtractBtn = screen.getByTestId('btn-extract-unavailable-e-meta');
      expect(listExtractBtn).toBeDisabled();
      expect(listExtractBtn).toHaveAttribute(
        'title',
        expect.stringMatching(/no text is attached/i),
      );

      // Open detail view
      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-meta'));
      });

      // Detail view assertions
      expect(screen.getByTestId('detail-content-state')).toHaveTextContent(
        'Reference only, no text',
      );
      const banner = screen.getByTestId('detail-metadata-only-banner');
      expect(banner).toHaveTextContent('Reference only, no text');
      expect(within(banner).getByTestId('btn-detail-attach-pdf')).toBeEnabled();

      const detailExtractBtn = screen.getByTestId('btn-run-ai-extraction');
      expect(detailExtractBtn).toBeDisabled();
      expect(screen.getByTestId('detail-extraction-unavailable')).toHaveTextContent(
        'AI extraction is unavailable because no text is attached.',
      );

      // Clicking disabled AI extraction button does not call the API
      fireEvent.click(detailExtractBtn);
      expect(extractSpy).not.toHaveBeenCalled();

      // Attaching a PDF through the detail attach input invokes attachPdf
      const pdfFile = new File(['%PDF-1.4\n'], 'monograph.pdf', { type: 'application/pdf' });
      await act(async () => {
        fireEvent.change(screen.getByTestId('input-detail-attach-pdf'), {
          target: { files: [pdfFile] },
        });
      });
      expect(attachSpy).toHaveBeenCalledWith('e-meta', pdfFile);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 5. Detail modal                                                          */
  /* ------------------------------------------------------------------------ */

  describe('detail modal', () => {
    it('opens entry details in a centered modal dialog and closes on Escape or backdrop click', async () => {
      const entry = makeEntry({ id: 'e-modal', metadata: { title: 'Modal Paper', year: 2024 } });
      const detail = makeDetail(entry);

      vi.spyOn(libraryApi, 'listEntries').mockResolvedValue([entry]);
      vi.spyOn(libraryApi, 'listJobs').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'listProjectInclusions').mockResolvedValue([]);
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);

      await act(async () => {
        render(<LibraryView />);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-modal'));
      });

      const dialog = screen.getByRole('dialog', { name: 'Entry details' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(screen.getByTestId('library-detail-slot')).toBe(dialog);
      expect(screen.getByTestId('library-entry-detail-e-modal')).toBeInTheDocument();
      // The library list stays mounted beneath the modal.
      expect(screen.getByTestId('library-entry-e-modal')).toBeInTheDocument();

      await act(async () => {
        fireEvent.keyDown(document, { key: 'Escape' });
      });
      expect(screen.queryByRole('dialog', { name: 'Entry details' })).not.toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByTestId('library-entry-select-e-modal'));
      });
      expect(screen.getByTestId('library-detail-slot')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('library-detail-backdrop'));
      expect(screen.queryByTestId('library-detail-slot')).not.toBeInTheDocument();
    });

    it('shows an abstract in the detail modal when source metadata includes one', async () => {
      const entry = makeEntry({
        id: 'e-abstract',
        metadata: {
          title: 'Abstract Paper',
          authors: ['Ada Lovelace'],
          year: 2024,
          abstract: 'A clear summary of the study and its main finding.',
        },
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(makeDetail(entry));

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      expect(screen.getByTestId('detail-abstract')).toHaveTextContent(
        'A clear summary of the study and its main finding.',
      );
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 6. Failed writes re-show stored values with error messages               */
  /*    (Requirements 12.13, 16.8)                                            */
  /* ------------------------------------------------------------------------ */

  describe('failed writes re-show stored values with an error message (Reqs 12.13, 16.8)', () => {
    it('re-shows stored metadata values with an error message when saving metadata fails', async () => {
      const entry = makeEntry({
        id: 'e-meta-err',
        metadata: {
          title: 'Stored Paper Title',
          authors: ['Ada Lovelace'],
          year: 2021,
          container: 'Stored Journal',
        },
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(makeDetail(entry));
      vi.spyOn(libraryApi, 'updateEntryMetadata').mockRejectedValue(
        new Error('Metadata could not be saved.'),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      const titleInput = screen.getByTestId('input-meta-title') as HTMLInputElement;
      const yearInput = screen.getByTestId('input-meta-year') as HTMLInputElement;
      expect(titleInput.value).toBe('Stored Paper Title');
      expect(yearInput.value).toBe('2021');

      fireEvent.change(titleInput, { target: { value: 'Unsaved Draft Title' } });
      fireEvent.change(yearInput, { target: { value: '2026' } });
      expect(titleInput.value).toBe('Unsaved Draft Title');

      await act(async () => {
        fireEvent.submit(screen.getByTestId('detail-metadata-form'));
      });

      expect(screen.getByTestId('detail-metadata-error')).toHaveTextContent(
        'Metadata could not be saved.',
      );
      expect(titleInput.value).toBe('Stored Paper Title');
      expect(yearInput.value).toBe('2021');
    });

    it('re-shows stored Source_Quality with an error message when saving quality fails (Req 16.8)', async () => {
      const entry = makeEntry({
        id: 'e-qual-err',
        sourceQuality: 'moderate',
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(makeDetail(entry));
      vi.spyOn(libraryApi, 'setEntryQuality').mockRejectedValue(
        new Error('The source quality rating was not saved.'),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      const qualitySelect = screen.getByTestId('select-source-quality') as HTMLSelectElement;
      expect(qualitySelect.value).toBe('moderate');

      await act(async () => {
        fireEvent.change(qualitySelect, { target: { value: 'high' } });
      });

      expect(screen.getByTestId('detail-quality-error')).toHaveTextContent(
        'The source quality rating was not saved.',
      );
      expect(qualitySelect.value).toBe('moderate');
    });

    it('re-shows stored Dimension_State with an error message when saving dimension state fails (Req 12.13)', async () => {
      const entry = makeEntry({ id: 'e-dim-err' });
      const detail = makeDetail(entry, {
        dimensions: [
          { dimensionId: 'methodology', state: 'pending', setByResearcher: false, items: [] },
        ],
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);
      vi.spyOn(libraryApi, 'setDimensionState').mockRejectedValue(
        new Error('The dimension state change was not saved.'),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      const dimSelect = screen.getByTestId(
        'select-dimension-state-methodology',
      ) as HTMLSelectElement;
      expect(dimSelect.value).toBe('pending');

      await act(async () => {
        fireEvent.change(dimSelect, { target: { value: 'absent' } });
      });

      expect(screen.getByTestId('detail-dimension-error-methodology')).toHaveTextContent(
        'The dimension state change was not saved.',
      );
      expect(dimSelect.value).toBe('pending');
      expect(screen.getByTestId('dimension-state-badge-methodology')).toHaveTextContent('Pending');
    });

    it('re-shows stored Source_Relevance with an error message when saving relevance fails (Req 16.8)', async () => {
      const entry = makeEntry({ id: 'e-rel-err' });
      const detail = makeDetail(entry, {
        inclusions: [
          makeInclusionView({
            projectId: 'p1',
            entryId: 'e-rel-err',
            projectTitle: 'Policy Review',
            relevance: 'low',
          }),
        ],
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);
      vi.spyOn(libraryApi, 'updateProjectInclusion').mockRejectedValue(
        new Error('The source relevance rating was not saved.'),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      const relSelect = screen.getByTestId(
        'select-inclusion-relevance-p1',
      ) as HTMLSelectElement;
      expect(relSelect.value).toBe('low');

      fireEvent.change(relSelect, { target: { value: 'high' } });

      await waitFor(() => {
        expect(screen.getByTestId('detail-inclusion-error-p1')).toHaveTextContent(
          'The source relevance rating was not saved.',
        );
        expect(relSelect).not.toBeDisabled();
      });
      expect(relSelect.value).toBe('low');
    });

    it('re-shows stored Evidence_Item values with an error message when saving an edit fails (Req 12.13)', async () => {
      const entry = makeEntry({ id: 'e-item-err' });
      const item = makeEvidenceItem({
        id: 'item-edit-err',
        dimensionId: 'findings',
        reviewStatus: 'candidate',
        text: 'Original finding statement.',
        confidence: 'partially-supported',
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(
        makeDetail(entry, {
          dimensions: [
            { dimensionId: 'findings', state: 'found', setByResearcher: false, items: [item] },
          ],
        }),
      );
      vi.spyOn(libraryApi, 'editEvidenceItem').mockRejectedValue(
        new Error('The evidence item change was not saved.'),
      );

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      fireEvent.click(screen.getByTestId('btn-item-edit-item-edit-err'));
      const textInput = screen.getByTestId('input-item-text-item-edit-err') as HTMLTextAreaElement;
      const confSelect = screen.getByTestId(
        'select-item-confidence-item-edit-err',
      ) as HTMLSelectElement;
      expect(textInput.value).toBe('Original finding statement.');
      expect(confSelect.value).toBe('partially-supported');

      fireEvent.change(textInput, { target: { value: 'Unsaved edited finding.' } });
      fireEvent.change(confSelect, { target: { value: 'supported' } });

      await act(async () => {
        fireEvent.click(screen.getByTestId('btn-item-save-item-edit-err'));
      });

      await waitFor(() => {
        expect(screen.getByTestId('item-error-item-edit-err')).toHaveTextContent(
          'The evidence item change was not saved.',
        );
        expect(screen.getByTestId('btn-item-cancel-item-edit-err')).not.toBeDisabled();
      });
      expect(textInput.value).toBe('Original finding statement.');
      expect(confSelect.value).toBe('partially-supported');
    });
  });

  /* ------------------------------------------------------------------------ */
  /* 6. OCR page notes: running notice and metadata-only fallback (issue #33) */
  /* ------------------------------------------------------------------------ */

  describe('OCR page notes', () => {
    it('shows a clear running notice with progress while OCR works', async () => {
      const entry = makeEntry({
        id: 'e-ocr-running',
        contentState: 'processing',
        pageNotes: JSON.stringify({
          notExtractablePages: [1, 2],
          totalPageCount: 2,
          droppedPages: [],
          ocr: { status: 'running', pages: [1, 2], recognizedPages: [1] },
        }),
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(makeDetail(entry));

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      await waitFor(() => {
        const notice = screen.getByTestId('detail-page-notes-ocr');
        expect(notice).toHaveAttribute('data-ocr-status', 'running');
        expect(notice).toHaveTextContent('Reading scanned pages with text recognition (OCR): 1, 2.');
        expect(notice).toHaveTextContent('1 of 2 pages done.');
      });
    });

    it('shows the OCR failure, unreadable pages and metadata-only fallback', async () => {
      const entry = makeEntry({
        id: 'e-ocr-failed',
        contentState: 'metadata-only',
        pageNotes: JSON.stringify({
          notExtractablePages: [1, 2],
          totalPageCount: 2,
          droppedPages: [],
          ocr: {
            status: 'failed',
            pages: [1, 2],
            failedPages: [1, 2],
            reason: 'The OCR model is unavailable.',
          },
        }),
      });
      vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(makeDetail(entry));

      await act(async () => {
        render(<LibraryEntryDetail entry={entry} onClose={vi.fn()} />);
      });

      await waitFor(() => {
        const notice = screen.getByTestId('detail-page-notes-ocr');
        expect(notice).toHaveAttribute('data-ocr-status', 'failed');
        expect(notice).toHaveTextContent('The OCR model is unavailable.');
        expect(notice).toHaveTextContent('Pages with no readable text: 1, 2.');
        expect(notice).toHaveTextContent('only the metadata was kept');
      });
    });
  });
});
