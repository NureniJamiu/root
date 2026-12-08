import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAnchor } from '../../data/anchor';
import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import { ANCHORED_DIMENSION_IDS } from '../../lib/evidence-record';
import type { EvidenceItem } from '../../lib/evidence-record';
import type { PaperTextVersion } from '../../lib/library-store';
import * as libraryApi from '../../library/api';
import { LibraryRequestError } from '../../library/api';
import { libraryActions } from '../../library/useLibraryStore';
import { SourceReader } from '../SourceReader';

vi.mock('../../library/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../library/api')>();
  return {
    ...actual,
    getEntryText: vi.fn(),
    createEvidenceItem: vi.fn(),
  };
});

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const ITEM_ID = '33333333-3333-4333-8333-333333333333';

function makePaperText(version = 1): PaperTextVersion {
  const b0 = 'Introduction';
  const b1 = 'Participants showed a 24% improvement in recall accuracy.';
  const b2 = 'Methods';
  const b3 = 'We recruited 120 undergraduate students across three cohorts.';
  const fullText = [b0, b1, b2, b3].join('\n');

  const s0 = 0;
  const e0 = b0.length;
  const s1 = e0 + 1;
  const e1 = s1 + b1.length;
  const s2 = e1 + 1;
  const e2 = s2 + b2.length;
  const s3 = e2 + 1;
  const e3 = s3 + b3.length;

  return {
    entryId: ENTRY_ID,
    version,
    fullText,
    length: fullText.length,
    pageCount: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    blocks: [
      { kind: 'heading', page: 1, start: s0, end: e0, extractable: true },
      { kind: 'paragraph', page: 1, start: s1, end: e1, extractable: true },
      { kind: 'heading', page: 2, start: s2, end: e2, extractable: true },
      { kind: 'paragraph', page: 2, start: s3, end: e3, extractable: true },
    ],
  };
}

function makeEvidenceItem(
  dimensionId: EvidenceItem['dimensionId'],
  anchor: PassageAnchor,
): EvidenceItem {
  return {
    id: ITEM_ID,
    entryId: ENTRY_ID,
    dimensionId,
    text: anchor.quote,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'accepted',
    anchor,
    provenance: extractedProvenance(anchor, { by: 'researcher' }),
  };
}

/** Select `[startOffset, endOffset)` inside the first text node of `blockEl` and fire mouseUp. */
function selectTextInBlock(blockEl: Element, startOffset: number, endOffset: number): void {
  const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT);
  const textNode = walker.nextNode();
  if (!textNode) throw new Error('Expected a text node inside block');

  const range = document.createRange();
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
  range.getBoundingClientRect = () =>
    ({
      top: 100,
      left: 120,
      right: 220,
      bottom: 120,
      width: 100,
      height: 20,
      x: 120,
      y: 100,
      toJSON: () => ({}),
    }) as DOMRect;

  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);

  fireEvent.mouseUp(blockEl);
}

describe('SourceReader — Paper_Text mode', () => {
  const scrollIntoViewMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    libraryActions.reset();
    Element.prototype.scrollIntoView = scrollIntoViewMock;
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    libraryActions.reset();
  });

  it('fetches the exact Paper_Text version named by the anchor even if a newer version exists, highlights [start, end), and scrolls to it (Reqs 10.7, 10.9)', async () => {
    const v1 = makePaperText(1);
    const quote = '120 undergraduate students';
    const start = v1.fullText.indexOf(quote);
    const end = start + quote.length;
    const anchor: PassageAnchor = {
      libraryEntryId: ENTRY_ID,
      version: 1,
      page: 2,
      start,
      end,
      quote,
    };

    // Store knows both v1 and a newer v2 exist.
    libraryActions.setEntryVersions(ENTRY_ID, [1, 2]);
    vi.mocked(libraryApi.getEntryText).mockResolvedValue(v1);

    render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, anchor, title: 'Memory Recall Study' }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('paper-text-article')).toBeInTheDocument();
    });

    // Requested version 1 explicitly, not latest (undefined) or 2.
    expect(libraryApi.getEntryText).toHaveBeenCalledWith(ENTRY_ID, 1, expect.any(AbortSignal));
    expect(screen.getByTestId('paper-text-version')).toHaveTextContent('v1');
    expect(screen.getByTestId('source-reader-title')).toHaveTextContent('Memory Recall Study');

    // Exact [start, end) span is highlighted inside page 2.
    const mark = screen.getByTestId('paper-text-anchor-highlight');
    expect(mark.tagName).toBe('MARK');
    expect(mark.textContent).toBe(quote);
    expect(mark).toHaveAttribute('data-anchor-start', String(start));
    expect(mark).toHaveAttribute('data-anchor-end', String(end));
    expect(screen.getByTestId('paper-text-page-2')).toContainElement(mark);

    // Scrolled into view.
    expect(scrollIntoViewMock).toHaveBeenCalled();
  });

  it('shows "no longer available" with the stored quote when the entry or version is missing (Req 10.8)', async () => {
    const quote = 'Deleted paper passage that must remain visible.';
    const anchor: PassageAnchor = {
      libraryEntryId: ENTRY_ID,
      version: 1,
      page: 1,
      start: 0,
      end: quote.length,
      quote,
    };

    vi.mocked(libraryApi.getEntryText).mockRejectedValue(
      new LibraryRequestError('Paper text version not found.', 404, 'not_found'),
    );

    render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, anchor }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('paper-text-unavailable')).toBeInTheDocument();
    });

    expect(screen.getByTestId('paper-text-unavailable')).toHaveTextContent(/no longer available/i);
    expect(screen.getByTestId('paper-text-unavailable-quote')).toHaveTextContent(quote);
  });

  it('supports "Extract as → Dimension" creating a manual stated item with exact PassageAnchor (Req 11.10)', async () => {
    const v1 = makePaperText(1);
    vi.mocked(libraryApi.getEntryText).mockResolvedValue(v1);

    const onCreated = vi.fn();
    vi.mocked(libraryApi.createEvidenceItem).mockImplementation(async (_entryId, input) =>
      makeEvidenceItem(input.dimensionId, input.anchor!),
    );

    render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, version: 1 }}
        onEvidenceItemCreated={onCreated}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('paper-text-article')).toBeInTheDocument();
    });

    // Select "24% improvement" inside block index 1 (page 1).
    const block1 = screen.getByTestId('paper-text-body').querySelector('[data-paper-block-index="1"]')!;
    const block1Text = v1.fullText.slice(v1.blocks[1]!.start, v1.blocks[1]!.end);
    const localStart = block1Text.indexOf('24% improvement');
    const localEnd = localStart + '24% improvement'.length;

    act(() => {
      selectTextInBlock(block1, localStart, localEnd);
    });

    // Open the Dimension menu and check all 10 anchored dimensions are listed (no `publication`).
    fireEvent.click(screen.getByTestId('paper-text-extract-dimension-trigger'));
    const menu = screen.getByTestId('paper-text-dimension-menu');
    expect(menu).toBeInTheDocument();
    for (const dimId of ANCHORED_DIMENSION_IDS) {
      expect(screen.getByTestId(`paper-text-extract-dim-${dimId}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId('paper-text-extract-dim-publication')).toBeNull();

    // Extract to Methodology.
    fireEvent.click(screen.getByTestId('paper-text-extract-dim-methodology'));

    await waitFor(() => {
      expect(libraryApi.createEvidenceItem).toHaveBeenCalledTimes(1);
    });

    const [calledEntryId, calledInput] = vi.mocked(libraryApi.createEvidenceItem).mock.calls[0]!;
    expect(calledEntryId).toBe(ENTRY_ID);
    expect(calledInput.dimensionId).toBe('methodology');
    expect(calledInput.text).toBe('24% improvement');
    expect(calledInput.anchor).toEqual({
      libraryEntryId: ENTRY_ID,
      version: 1,
      page: 1,
      start: v1.blocks[1]!.start + localStart,
      end: v1.blocks[1]!.start + localEnd,
      quote: '24% improvement',
    });
    expect(resolveAnchor(v1, calledInput.anchor!)).toEqual({
      resolved: true,
      text: '24% improvement',
    });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ dimensionId: 'methodology' }));
  });

  it('offers "Finding" only for an accepted inclusion and creates both the findings item and canvas card callback (Reqs 13.10, 13.11, 13.14)', async () => {
    const v1 = makePaperText(1);
    vi.mocked(libraryApi.getEntryText).mockResolvedValue(v1);
    vi.mocked(libraryApi.createEvidenceItem).mockImplementation(async (_entryId, input) =>
      makeEvidenceItem(input.dimensionId, input.anchor!),
    );

    const onCreated = vi.fn();
    const onExtractFinding = vi.fn();

    // Case 1: Entry has NO accepted inclusion yet -> no Finding button.
    libraryActions.setActiveProject(PROJECT_ID);
    libraryActions.setProjectInclusions(PROJECT_ID, [
      {
        projectId: PROJECT_ID,
        entryId: ENTRY_ID,
        status: 'candidate',
        origin: 'researcher',
        reason: null,
        relevance: 'not-assessed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const { rerender } = render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, version: 1 }}
        onEvidenceItemCreated={onCreated}
        onExtractFinding={onExtractFinding}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('paper-text-article')).toBeInTheDocument();
    });

    const block1 = screen.getByTestId('paper-text-body').querySelector('[data-paper-block-index="1"]')!;
    act(() => {
      selectTextInBlock(block1, 0, 12);
    });

    expect(screen.queryByTestId('source-reader-extract-finding')).toBeNull();
    expect(screen.getByTestId('paper-text-extract-dimension-trigger')).toBeInTheDocument();

    // Case 2: Entry has an `accepted` inclusion -> Finding button appears and triggers both API + canvas callback.
    act(() => {
      libraryActions.setInclusion(PROJECT_ID, {
        projectId: PROJECT_ID,
        entryId: ENTRY_ID,
        status: 'accepted',
        origin: 'researcher',
        reason: null,
        relevance: 'high',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    });

    rerender(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, version: 1 }}
        onEvidenceItemCreated={onCreated}
        onExtractFinding={onExtractFinding}
      />,
    );

    const findingBtn = screen.getByTestId('source-reader-extract-finding');
    fireEvent.click(findingBtn);

    await waitFor(() => {
      expect(libraryApi.createEvidenceItem).toHaveBeenCalledTimes(1);
    });

    expect(libraryApi.createEvidenceItem).toHaveBeenCalledWith(
      ENTRY_ID,
      expect.objectContaining({
        dimensionId: 'findings',
        text: 'Participants',
      }),
    );
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onExtractFinding).toHaveBeenCalledWith(
      expect.objectContaining({
        dimensionId: 'findings',
        text: 'Participants',
      }),
    );
  });

  it('supports passage-picking callback for Passage_Prompt (Req 10.11)', async () => {
    const v1 = makePaperText(1);
    vi.mocked(libraryApi.getEntryText).mockResolvedValue(v1);
    const onSelectPassage = vi.fn();

    render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
        paperTextTarget={{ entryId: ENTRY_ID, version: 1, pickPassage: true }}
        onSelectPassage={onSelectPassage}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('paper-text-article')).toBeInTheDocument();
    });

    expect(screen.getByTestId('paper-text-pick-banner')).toBeInTheDocument();

    const block3 = screen.getByTestId('paper-text-body').querySelector('[data-paper-block-index="3"]')!;
    act(() => {
      selectTextInBlock(block3, 0, 16);
    });

    fireEvent.click(screen.getByTestId('paper-text-select-passage'));

    expect(onSelectPassage).toHaveBeenCalledTimes(1);
    const picked = onSelectPassage.mock.calls[0]![0] as PassageAnchor;
    expect(picked).toEqual({
      libraryEntryId: ENTRY_ID,
      version: 1,
      page: 2,
      start: v1.blocks[3]!.start,
      end: v1.blocks[3]!.start + 16,
      quote: 'We recruited 120',
    });
    expect(resolveAnchor(v1, picked).resolved).toBe(true);
  });

  it('preserves existing web/PDF reader mode when paperTextTarget is absent', () => {
    render(
      <SourceReader
        open
        initialUrl={null}
        onClose={vi.fn()}
        onExtract={vi.fn(() => true)}
      />,
    );

    expect(screen.getByTestId('source-reader-url')).toBeInTheDocument();
    expect(screen.getByTestId('source-reader-open-pdf')).toBeInTheDocument();
    expect(screen.getByText('Read a source here')).toBeInTheDocument();
    expect(libraryApi.getEntryText).not.toHaveBeenCalled();
  });
});
