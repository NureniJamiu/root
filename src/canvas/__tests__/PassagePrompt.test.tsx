import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { emptyCanvas } from '../../data/mutators';
import { resolveAnchor } from '../../data/anchor';
import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance, researcherProvenance } from '../../data/model/provenance';
import { badgeIssuesByEdge, runRules } from '../../data/rules';
import { canvasActions, useCanvasStore } from '../../data/store';
import type { RelationId } from '../../data/model';
import type { Canvas, Edge, Node, UUID } from '../../data/types';
import { SourceReader } from '../../layout/SourceReader';
import type { PaperTextTarget } from '../../layout/SourceReader';
import type { Dimension, EvidenceItem } from '../../lib/evidence-record';
import type { PaperTextVersion } from '../../lib/library-store';
import * as libraryApi from '../../library/api';
import type { LibraryEntryDetail } from '../../library/api';
import { libraryActions } from '../../library/useLibraryStore';
import { PassagePrompt, needsPassagePrompt } from '../PassagePrompt';

vi.mock('../../library/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../library/api')>();
  return {
    ...actual,
    getEntryText: vi.fn(),
  };
});

const SOURCE_NODE_ID = '11111111-1111-4111-8111-111111111111';
const THEME_NODE_ID = '22222222-2222-4222-8222-222222222222';
const FINDING_NODE_ID = '33333333-3333-4333-8333-333333333333';
const EDGE_ID = '44444444-4444-4444-8444-444444444444';
const ENTRY_ID = '55555555-5555-4555-8555-555555555555';

const NOW = '2026-01-01T00:00:00.000Z';

function makeNode(overrides: Partial<Node> & { id: UUID; type: Node['type']; title: string }): Node {
  return {
    body: '',
    position: { x: 0, y: 0 },
    collapsed: false,
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeEdge(overrides: Partial<Edge> & { id: UUID; source: UUID; target: UUID; relationType: RelationId }): Edge {
  return {
    sourceSide: 'right',
    targetSide: 'left',
    sourcePinned: false,
    targetPinned: false,
    provenance: researcherProvenance(),
    ...overrides,
  };
}

function loadCanvasWithEdge(relationType: RelationId = 'supports', anchor?: PassageAnchor): Canvas {
  const sourceNode = makeNode({
    id: SOURCE_NODE_ID,
    type: 'source',
    title: 'Spaced Repetition Meta-Analysis',
    fields: { libraryEntryId: ENTRY_ID },
  });
  const themeNode = makeNode({
    id: THEME_NODE_ID,
    type: 'theme',
    title: 'Long-term retention gains',
  });
  const edge = makeEdge({
    id: EDGE_ID,
    source: SOURCE_NODE_ID,
    target: THEME_NODE_ID,
    relationType,
    ...(anchor ? { anchor } : {}),
  });
  const base = emptyCanvas();
  const canvas: Canvas = {
    ...base,
    nodes: [sourceNode, themeNode],
    edges: [edge],
  };
  canvasActions.loadCanvas(canvas);
  return canvas;
}

function makePaperText(version = 2): PaperTextVersion {
  const b0 = 'Abstract';
  const b1 = 'Spaced practice produced reliable retention gains across 34 studies.';
  const b2 = 'Results';
  const b3 = 'Delayed recall accuracy improved by 19 percentage points after 30 days.';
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

function makeAnchor(paperText: PaperTextVersion, quote: string, page: number): PassageAnchor {
  const start = paperText.fullText.indexOf(quote);
  if (start === -1) throw new Error(`Quote not found in paperText: ${quote}`);
  return {
    libraryEntryId: paperText.entryId,
    version: paperText.version,
    page,
    start,
    end: start + quote.length,
    quote,
  };
}

function makeItem(
  id: string,
  dimensionId: EvidenceItem['dimensionId'],
  text: string,
  reviewStatus: EvidenceItem['reviewStatus'],
  anchor: PassageAnchor | null,
): EvidenceItem {
  return {
    id,
    entryId: ENTRY_ID,
    dimensionId,
    text,
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus,
    anchor,
    provenance: anchor ? extractedProvenance(anchor, { by: 'researcher' }) : researcherProvenance(),
  };
}

function makeEntryDetail(
  dimensions: readonly Dimension[],
  overrides: Partial<LibraryEntryDetail> = {},
): LibraryEntryDetail {
  return {
    id: ENTRY_ID,
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'high',
    metadata: { title: 'Spaced Repetition Meta-Analysis' },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: null,
    pageNotes: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    dimensions,
    inclusions: [],
    job: null,
    paperTextVersions: [2],
    ...overrides,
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
      right: 260,
      bottom: 120,
      width: 140,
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

describe('needsPassagePrompt helper', () => {
  const sourceNode = makeNode({
    id: SOURCE_NODE_ID,
    type: 'source',
    title: 'Source A',
    fields: { libraryEntryId: ENTRY_ID },
  });
  const themeNode = makeNode({
    id: THEME_NODE_ID,
    type: 'theme',
    title: 'Theme A',
  });
  const findingNode = makeNode({
    id: FINDING_NODE_ID,
    type: 'finding',
    title: 'Finding A',
  });
  const nodes = [sourceNode, themeNode, findingNode];

  const sampleAnchor: PassageAnchor = {
    libraryEntryId: ENTRY_ID,
    version: 1,
    page: 1,
    start: 0,
    end: 10,
    quote: '0123456789',
  };

  it('returns true for supports, contradicts, and notes-limitation on an unanchored Source_Card connector in either drawn direction', () => {
    for (const relationType of ['supports', 'contradicts', 'notes-limitation'] as const) {
      // Forward drawn direction: source -> theme
      expect(
        needsPassagePrompt({ source: SOURCE_NODE_ID, target: THEME_NODE_ID, relationType }, nodes),
      ).toBe(true);
      // Reverse drawn direction: theme -> source (Validity_Map still resolves source as subject)
      expect(
        needsPassagePrompt({ source: THEME_NODE_ID, target: SOURCE_NODE_ID, relationType }, nodes),
      ).toBe(true);
    }

    // notes-limitation also allows source -> finding in either drawn direction
    expect(
      needsPassagePrompt({ source: SOURCE_NODE_ID, target: FINDING_NODE_ID, relationType: 'notes-limitation' }, nodes),
    ).toBe(true);
    expect(
      needsPassagePrompt({ source: FINDING_NODE_ID, target: SOURCE_NODE_ID, relationType: 'notes-limitation' }, nodes),
    ).toBe(true);
  });

  it('returns false when the connector already carries a PassageAnchor', () => {
    for (const relationType of ['supports', 'contradicts', 'notes-limitation'] as const) {
      expect(
        needsPassagePrompt(
          { source: SOURCE_NODE_ID, target: THEME_NODE_ID, relationType, anchor: sampleAnchor },
          nodes,
        ),
      ).toBe(false);
    }
  });

  it('returns false for non-evidence relations (related-to, extracted-from, addresses) and non-source subjects', () => {
    expect(
      needsPassagePrompt({ source: SOURCE_NODE_ID, target: THEME_NODE_ID, relationType: 'related-to' }, nodes),
    ).toBe(false);
    expect(
      needsPassagePrompt({ source: FINDING_NODE_ID, target: SOURCE_NODE_ID, relationType: 'extracted-from' }, nodes),
    ).toBe(false);
    expect(
      needsPassagePrompt({ source: SOURCE_NODE_ID, target: THEME_NODE_ID, relationType: 'addresses' }, nodes),
    ).toBe(false);
    // finding -> theme has a finding subject, not a source subject
    expect(
      needsPassagePrompt({ source: FINDING_NODE_ID, target: THEME_NODE_ID, relationType: 'supports' }, nodes),
    ).toBe(false);
  });
});

describe('PassagePrompt flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    libraryActions.reset();
    canvasActions.loadCanvas(emptyCanvas());
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    libraryActions.reset();
  });

  it('Select a passage flow (Req 10.11): opens SourceReader in pick mode, stores a resolving PassageAnchor, and clears evidence-edge-unanchored', async () => {
    const paperText = makePaperText(2);
    const detail = makeEntryDetail([]);
    loadCanvasWithEdge('supports');

    // Initially flagged by evidence-edge-unanchored
    const initialCanvas = useCanvasStore.getState().canvas;
    expect(
      runRules(initialCanvas).some((i) => i.ruleId === 'evidence-edge-unanchored' && i.edgeIds.includes(EDGE_ID)),
    ).toBe(true);
    expect(
      badgeIssuesByEdge(initialCanvas)
        .get(EDGE_ID)
        ?.some((i) => i.ruleId === 'evidence-edge-unanchored'),
    ).toBe(true);

    vi.mocked(libraryApi.getEntryText).mockResolvedValue(paperText);
    const loadEntry = vi.fn(async () => detail);

    // Harness mirroring AppShell's PassagePrompt <-> SourceReader wiring
    function Harness() {
      const [promptEdgeId, setPromptEdgeId] = useState<UUID | null>(EDGE_ID);
      const [readerTarget, setReaderTarget] = useState<PaperTextTarget | null>(null);
      const [pickingEdgeId, setPickingEdgeId] = useState<UUID | null>(null);

      return (
        <>
          {promptEdgeId && (
            <PassagePrompt
              edgeId={promptEdgeId}
              loadEntry={loadEntry}
              onSelectPassageInReader={(edgeId, entryId, title) => {
                setPromptEdgeId(null);
                setPickingEdgeId(edgeId);
                setReaderTarget({ entryId, ...(title ? { title } : {}), pickPassage: true });
              }}
              onClose={() => setPromptEdgeId(null)}
            />
          )}
          <SourceReader
            open={readerTarget !== null}
            initialUrl={null}
            paperTextTarget={readerTarget}
            onClose={() => {
              setReaderTarget(null);
              setPickingEdgeId(null);
            }}
            onExtract={() => true}
            onSelectPassage={(anchor) => {
              if (!pickingEdgeId) return;
              canvasActions.setEdgeAnchor(pickingEdgeId, anchor);
              setReaderTarget(null);
              setPickingEdgeId(null);
            }}
          />
        </>
      );
    }

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('passage-prompt-empty-items')).toBeInTheDocument();
    });
    expect(screen.getByTestId('passage-prompt-select-passage')).not.toBeDisabled();

    // Step 1: Click "Select a passage" -> opens SourceReader in Paper_Text pick mode
    fireEvent.click(screen.getByTestId('passage-prompt-select-passage'));

    expect(screen.queryByTestId('passage-prompt')).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId('paper-text-article')).toBeInTheDocument();
    });
    expect(screen.getByTestId('paper-text-pick-banner')).toBeInTheDocument();

    // Step 2: Highlight a span in block 3 (page 2) and click "Use passage"
    const targetPhrase = '19 percentage points';
    const block3 = screen.getByTestId('paper-text-body').querySelector('[data-paper-block-index="3"]')!;
    const block3Text = paperText.fullText.slice(paperText.blocks[3]!.start, paperText.blocks[3]!.end);
    const localStart = block3Text.indexOf(targetPhrase);
    const localEnd = localStart + targetPhrase.length;

    act(() => {
      selectTextInBlock(block3, localStart, localEnd);
    });

    const usePassageBtn = screen.getByTestId('paper-text-select-passage');
    expect(usePassageBtn).toHaveTextContent('Use passage');
    fireEvent.click(usePassageBtn);

    // Step 3: Verify stored PassageAnchor resolves against paperText and clears evidence-edge-unanchored
    const updatedCanvas = useCanvasStore.getState().canvas;
    const updatedEdge = updatedCanvas.edges.find((e) => e.id === EDGE_ID)!;
    expect(updatedEdge.anchor).toBeDefined();
    expect(updatedEdge.anchor).toEqual({
      libraryEntryId: ENTRY_ID,
      version: 2,
      page: 2,
      start: paperText.fullText.indexOf(targetPhrase),
      end: paperText.fullText.indexOf(targetPhrase) + targetPhrase.length,
      quote: targetPhrase,
    });
    expect(resolveAnchor(paperText, updatedEdge.anchor!).resolved).toBe(true);

    expect(
      runRules(updatedCanvas).some((i) => i.ruleId === 'evidence-edge-unanchored' && i.edgeIds.includes(EDGE_ID)),
    ).toBe(false);
    expect(badgeIssuesByEdge(updatedCanvas).get(EDGE_ID)).toBeUndefined();
  });

  it('Pick an Evidence_Item flow (Req 10.12): lists only accepted/verified anchored items, copies all anchor fields, and clears evidence-edge-unanchored', async () => {
    const paperText = makePaperText(2);
    loadCanvasWithEdge('contradicts');

    const acceptedAnchor = makeAnchor(paperText, 'reliable retention gains', 1);
    const verifiedAnchor = makeAnchor(paperText, '19 percentage points', 2);
    const candidateAnchor = makeAnchor(paperText, 'across 34 studies', 1);
    const rejectedAnchor = makeAnchor(paperText, 'after 30 days', 2);

    const acceptedItem = makeItem('item-accepted', 'findings', 'Reliable retention gains across 34 studies', 'accepted', acceptedAnchor);
    const verifiedItem = makeItem('item-verified', 'findings', '19 percentage point accuracy gain at 30 days', 'verified', verifiedAnchor);
    const candidateItem = makeItem('item-candidate', 'methodology', 'Candidate item that must not appear', 'candidate', candidateAnchor);
    const rejectedItem = makeItem('item-rejected', 'limitations', 'Rejected item that must not appear', 'rejected', rejectedAnchor);
    const anchorlessItem = makeItem('item-no-anchor', 'publication', 'Publication metadata without passage anchor', 'accepted', null);

    const detail = makeEntryDetail([
      { dimensionId: 'publication', state: 'found', setByResearcher: false, items: [anchorlessItem] },
      { dimensionId: 'findings', state: 'found', setByResearcher: false, items: [acceptedItem, verifiedItem] },
      { dimensionId: 'methodology', state: 'found', setByResearcher: false, items: [candidateItem] },
      { dimensionId: 'limitations', state: 'found', setByResearcher: false, items: [rejectedItem] },
    ]);

    const onPickEvidenceItem = vi.fn();
    const onClose = vi.fn();

    render(
      <PassagePrompt
        edgeId={EDGE_ID}
        loadEntry={async () => detail}
        onSelectPassageInReader={vi.fn()}
        onPickEvidenceItem={onPickEvidenceItem}
        onClose={onClose}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('passage-prompt-item-item-accepted')).toBeInTheDocument();
    });

    // Eligible items are visible
    expect(screen.getByTestId('passage-prompt-item-item-accepted')).toBeInTheDocument();
    expect(screen.getByTestId('passage-prompt-item-item-verified')).toBeInTheDocument();

    // Candidate, rejected, and anchorless items are hidden
    expect(screen.queryByTestId('passage-prompt-item-item-candidate')).toBeNull();
    expect(screen.queryByTestId('passage-prompt-item-item-rejected')).toBeNull();
    expect(screen.queryByTestId('passage-prompt-item-item-no-anchor')).toBeNull();

    // Click the verified item
    fireEvent.click(screen.getByTestId('passage-prompt-item-item-verified'));

    expect(onPickEvidenceItem).toHaveBeenCalledWith(EDGE_ID, verifiedItem);
    expect(onClose).toHaveBeenCalledTimes(1);

    const updatedCanvas = useCanvasStore.getState().canvas;
    const updatedEdge = updatedCanvas.edges.find((e) => e.id === EDGE_ID)!;
    expect(updatedEdge.anchor).toEqual({
      libraryEntryId: verifiedAnchor.libraryEntryId,
      version: verifiedAnchor.version,
      page: verifiedAnchor.page,
      start: verifiedAnchor.start,
      end: verifiedAnchor.end,
      quote: verifiedAnchor.quote,
    });
    expect(updatedEdge.anchor).not.toBe(verifiedItem.anchor);

    expect(
      runRules(updatedCanvas).some((i) => i.ruleId === 'evidence-edge-unanchored' && i.edgeIds.includes(EDGE_ID)),
    ).toBe(false);
    expect(badgeIssuesByEdge(updatedCanvas).get(EDGE_ID)).toBeUndefined();
  });

  it.each([
    { label: 'Keep unanchored button', trigger: () => fireEvent.click(screen.getByTestId('passage-prompt-close')) },
    { label: '× close button', trigger: () => fireEvent.click(screen.getByTestId('passage-prompt-x')) },
    { label: 'Escape key', trigger: () => fireEvent.keyDown(document, { key: 'Escape' }) },
  ])(
    'Close / Dismiss flow via $label (Req 10.13): keeps connector relation without anchor and flagged by evidence-edge-unanchored',
    async ({ trigger }) => {
      loadCanvasWithEdge('notes-limitation');
      const detail = makeEntryDetail([]);
      const onClose = vi.fn();

      render(
        <PassagePrompt
          edgeId={EDGE_ID}
          loadEntry={async () => detail}
          onSelectPassageInReader={vi.fn()}
          onClose={onClose}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId('passage-prompt-empty-items')).toBeInTheDocument();
      });

      trigger();

      expect(onClose).toHaveBeenCalledTimes(1);

      const canvas = useCanvasStore.getState().canvas;
      const edge = canvas.edges.find((e) => e.id === EDGE_ID)!;
      expect(edge.relationType).toBe('notes-limitation');
      expect(edge.anchor).toBeUndefined();

      const issues = runRules(canvas);
      expect(issues.some((i) => i.ruleId === 'evidence-edge-unanchored' && i.edgeIds.includes(EDGE_ID))).toBe(true);
      expect(
        badgeIssuesByEdge(canvas)
          .get(EDGE_ID)
          ?.some((i) => i.ruleId === 'evidence-edge-unanchored'),
      ).toBe(true);
    },
  );
});
