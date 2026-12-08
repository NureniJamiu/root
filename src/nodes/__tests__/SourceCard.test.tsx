/**
 * Component and unit tests for Task 14.6:
 *   - Distinct card styles for `source`, `theme`, and `interpretation`
 *   - Reactive `Source_Card` metadata, Verification_Status, Content_State
 *     ("Reference only" while metadata-only), Source_Quality, and project
 *     Source_Relevance from `useLibraryStore` (Requirements 6.5, 6.6, 13.1, 13.7)
 *   - `SourceCardInspector` listing all eleven Dimensions, unplaced
 *     accepted/verified items, and inclusion gating (Requirements 13.8, 13.10, 15.4, 15.9)
 *   - New `Theme_Card` creation stamping `researcher` Provenance (Requirement 13.6)
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('reactflow', () => ({
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
}));

import {
  addNode,
  canvasActions,
  emptyCanvas,
  updateNode,
  useCanvasStore,
} from '../../data';
import type { Canvas, Node } from '../../data';
import { extractedProvenance } from '../../data/model/provenance';
import { NodeInspectorRail } from '../../layout/NodeInspectorRail';
import { DIMENSION_IDS } from '../../lib/evidence-record';
import type { Dimension, EvidenceItem } from '../../lib/evidence-record';
import * as libraryApi from '../../library/api';
import type {
  LibraryEntryDetail,
  LibraryEntrySummary,
  ProjectInclusion,
} from '../../library/api';
import { libraryActions } from '../../library/useLibraryStore';
import { NodeCard } from '../NodeCard';
import type { NodeCardData } from '../NodeCard';
import { SourceCardInspector } from '../SourceCardInspector';
import { isItemPlacedOnCanvas } from '../sourceMeta';
import { typeStyles } from '../typeStyles';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-12-08T12:00:00.000Z';

function cardProps(nodeId: string, selected = false) {
  const data: NodeCardData = { nodeId };
  return {
    id: nodeId,
    data,
    selected,
  } as unknown as import('reactflow').NodeProps<NodeCardData>;
}

function makeEntrySummary(overrides: Partial<LibraryEntrySummary> = {}): LibraryEntrySummary {
  return {
    id: ENTRY_ID,
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: {
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      year: 2017,
      container: 'NeurIPS',
    },
    registryRecord: null,
    originalMime: 'application/pdf',
    originalSha256: 'abc123',
    pageNotes: null,
    createdAt: NOW,
    updatedAt: NOW,
    jobStatus: 'succeeded',
    jobStage: 'indexing',
    suspectedDuplicateIds: [],
    paperTextVersions: [1],
    ...overrides,
  };
}

function makeInclusion(overrides: Partial<ProjectInclusion> = {}): ProjectInclusion {
  return {
    projectId: PROJECT_ID,
    entryId: ENTRY_ID,
    status: 'accepted',
    origin: 'researcher',
    reason: null,
    relevance: 'not-assessed',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeEvidenceItem(overrides: Partial<EvidenceItem> = {}): EvidenceItem {
  const anchor =
    overrides.anchor !== undefined
      ? overrides.anchor
      : {
          libraryEntryId: ENTRY_ID,
          version: 1,
          page: 2,
          start: 100,
          end: 160,
          quote: 'Self-attention connects all positions with constant operations.',
        };
  return {
    id: crypto.randomUUID(),
    entryId: ENTRY_ID,
    dimensionId: 'findings',
    text: 'Self-attention achieves O(1) sequential operations.',
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'accepted',
    anchor,
    provenance: anchor
      ? extractedProvenance(anchor, { by: 'researcher' })
      : { origin: 'researcher', edited: false },
    ...overrides,
  };
}

function makeEntryDetail(
  dimensionsOverride: Partial<Record<(typeof DIMENSION_IDS)[number], Partial<Dimension>>> = {},
  entryOverrides: Partial<LibraryEntryDetail> = {},
): LibraryEntryDetail {
  const dimensions: Dimension[] = DIMENSION_IDS.map((dimensionId) => {
    const patch = dimensionsOverride[dimensionId];
    return {
      dimensionId,
      state: patch?.state ?? 'pending',
      ...(patch?.reason ? { reason: patch.reason } : {}),
      setByResearcher: patch?.setByResearcher ?? false,
      items: patch?.items ?? [],
    };
  });
  const base = makeEntrySummary();
  return {
    id: base.id,
    contentState: base.contentState,
    verificationStatus: base.verificationStatus,
    origin: base.origin,
    sourceQuality: base.sourceQuality,
    metadata: base.metadata,
    registryRecord: base.registryRecord,
    originalMime: base.originalMime,
    originalSha256: base.originalSha256,
    pageNotes: base.pageNotes,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    dimensions,
    inclusions: [{ ...makeInclusion(), projectTitle: 'Transformer Review' }],
    job: null,
    paperTextVersions: [1],
    ...entryOverrides,
  };
}

function seedSourceNode(entryId: string | undefined = ENTRY_ID, title = ''): { canvas: Canvas; node: Node } {
  let c = addNode(emptyCanvas(), { position: { x: 0, y: 0 }, type: 'source', title });
  const id = c.nodes[0]!.id;
  if (entryId) {
    c = updateNode(c, id, { fields: { libraryEntryId: entryId } });
  }
  canvasActions.loadCanvas(c);
  return { canvas: c, node: c.nodes[0]! };
}

describe('Evidence family card styles (Task 14.6)', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
    libraryActions.reset();
  });

  it('renders distinct card variants for source, theme, and interpretation', () => {
    let c = addNode(emptyCanvas(), { position: { x: 0, y: 0 }, type: 'source', title: 'Paper A' });
    c = addNode(c, { position: { x: 100, y: 0 }, type: 'theme', title: 'Theme A', body: 'Cross-paper thread' });
    c = addNode(c, {
      position: { x: 200, y: 0 },
      type: 'interpretation',
      title: 'Reading A',
      body: 'Implies stronger regularisation.',
    });
    canvasActions.loadCanvas(c);

    const [sourceNode, themeNode, interpNode] = c.nodes;

    const r1 = render(<NodeCard {...cardProps(sourceNode!.id)} />);
    expect(screen.getByTestId(`node-card-${sourceNode!.id}`)).toHaveAttribute('data-card-variant', 'source');
    expect(screen.getByTestId(`node-card-${sourceNode!.id}`).style.border).toContain(typeStyles.source.border);
    expect(screen.getByTestId('card-accent-source')).toBeInTheDocument();
    r1.unmount();

    const r2 = render(<NodeCard {...cardProps(themeNode!.id)} />);
    expect(screen.getByTestId(`node-card-${themeNode!.id}`)).toHaveAttribute('data-card-variant', 'theme');
    expect(screen.getByTestId(`node-card-${themeNode!.id}`).style.border).toContain(typeStyles.theme.border);
    expect(screen.getByTestId('card-accent-theme')).toBeInTheDocument();
    r2.unmount();

    const r3 = render(<NodeCard {...cardProps(interpNode!.id)} />);
    expect(screen.getByTestId(`node-card-${interpNode!.id}`)).toHaveAttribute('data-card-variant', 'interpretation');
    expect(screen.getByTestId(`node-card-${interpNode!.id}`).style.border).toContain(typeStyles.interpretation.border);
    expect(screen.getByTestId('card-accent-interpretation')).toBeInTheDocument();
    expect(screen.getByTestId('node-body-preview').className).toContain('italic');
    r3.unmount();
  });
});

describe('Source_Card reactive library metadata & status (Reqs 6.5, 6.6, 13.1, 13.7)', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
    libraryActions.reset();
    libraryActions.setActiveProject(PROJECT_ID);
  });

  it('displays title, authors, year, Verification_Status, Content_State ("Reference only"), Source_Quality, and Source_Relevance', () => {
    const entry = makeEntrySummary({
      contentState: 'metadata-only',
      verificationStatus: 'mismatch',
      sourceQuality: 'not-assessed',
    });
    libraryActions.setEntries([entry]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ relevance: 'not-assessed' })]);

    const { node } = seedSourceNode(ENTRY_ID);
    render(<NodeCard {...cardProps(node.id)} />);

    expect(screen.getByTestId('node-title')).toHaveTextContent('Attention Is All You Need');
    expect(screen.getByTestId('source-card-authors')).toHaveTextContent('Ashish Vaswani, Noam Shazeer');
    expect(screen.getByTestId('source-card-year')).toHaveTextContent('2017');
    expect(screen.getByTestId('source-card-verification')).toHaveTextContent('Mismatch');
    expect(screen.getByTestId('source-card-content-state')).toHaveTextContent('Reference only');
    expect(screen.getByTestId('source-card-quality')).toHaveTextContent('Quality: Not assessed');
    expect(screen.getByTestId('source-card-relevance')).toHaveTextContent('Relevance: Not assessed');
  });

  it('leaves missing title, authors, and year empty when Publication_Metadata lacks them (Req 13.1)', () => {
    const entry = makeEntrySummary({ metadata: {} });
    libraryActions.setEntries([entry]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion()]);

    const { node } = seedSourceNode(ENTRY_ID, '');
    render(<NodeCard {...cardProps(node.id)} />);

    expect(screen.getByTestId('node-title')).toHaveTextContent('');
    expect(screen.queryByTestId('source-card-authors')).toBeNull();
    expect(screen.queryByTestId('source-card-year')).toBeNull();
  });

  it('updates reactively without reload when metadata-only becomes full-text and when quality/relevance change (Reqs 6.6, 13.7)', () => {
    const entry = makeEntrySummary({
      contentState: 'metadata-only',
      verificationStatus: 'unverified',
      sourceQuality: 'not-assessed',
    });
    libraryActions.setEntries([entry]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ relevance: 'not-assessed' })]);

    const { node } = seedSourceNode(ENTRY_ID);
    render(<NodeCard {...cardProps(node.id)} />);

    expect(screen.getByTestId('source-card-content-state')).toHaveTextContent('Reference only');
    expect(screen.getByTestId('source-card-quality')).toHaveTextContent('Quality: Not assessed');
    expect(screen.getByTestId('source-card-relevance')).toHaveTextContent('Relevance: Not assessed');

    act(() => {
      libraryActions.upsertEntry(
        makeEntrySummary({
          contentState: 'full-text',
          verificationStatus: 'verified',
          sourceQuality: 'high',
        }),
      );
      libraryActions.setInclusion(PROJECT_ID, makeInclusion({ relevance: 'moderate' }));
    });

    expect(screen.getByTestId('source-card-content-state')).toHaveTextContent('Full text');
    expect(screen.getByTestId('source-card-content-state')).not.toHaveTextContent('Reference only');
    expect(screen.getByTestId('source-card-verification')).toHaveTextContent('Verified');
    expect(screen.getByTestId('source-card-quality')).toHaveTextContent('Quality: High');
    expect(screen.getByTestId('source-card-relevance')).toHaveTextContent('Relevance: Moderate');
  });
});

describe('SourceCardInspector (Reqs 13.8, 13.10, 15.4, 15.9)', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
    libraryActions.reset();
    libraryActions.setActiveProject(PROJECT_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists all eleven Dimensions with their states and only unplaced accepted/verified items', () => {
    const acceptedFinding = makeEvidenceItem({
      id: '33333333-3333-4333-8333-333333333331',
      dimensionId: 'findings',
      text: 'BLEU score reaches 28.4 on WMT 2014 EN-DE.',
      reviewStatus: 'accepted',
      anchor: { libraryEntryId: ENTRY_ID, version: 1, page: 1, start: 10, end: 50, quote: '28.4 BLEU' },
    });
    const verifiedVariable = makeEvidenceItem({
      id: '33333333-3333-4333-8333-333333333332',
      dimensionId: 'variables',
      text: 'Number of attention heads',
      variableRole: 'independent',
      reviewStatus: 'verified',
      anchor: { libraryEntryId: ENTRY_ID, version: 1, page: 3, start: 200, end: 230, quote: 'attention heads' },
    });
    const placedFinding = makeEvidenceItem({
      id: '33333333-3333-4333-8333-333333333333',
      dimensionId: 'findings',
      text: 'Already placed finding.',
      reviewStatus: 'accepted',
      anchor: { libraryEntryId: ENTRY_ID, version: 1, page: 4, start: 300, end: 340, quote: 'Already placed' },
    });
    const candidateFinding = makeEvidenceItem({
      id: '33333333-3333-4333-8333-333333333334',
      dimensionId: 'findings',
      text: 'Unaccepted AI candidate.',
      reviewStatus: 'candidate',
      anchor: { libraryEntryId: ENTRY_ID, version: 1, page: 5, start: 400, end: 430, quote: 'Candidate' },
    });
    const rejectedFinding = makeEvidenceItem({
      id: '33333333-3333-4333-8333-333333333335',
      dimensionId: 'findings',
      text: 'Rejected finding.',
      reviewStatus: 'rejected',
      anchor: { libraryEntryId: ENTRY_ID, version: 1, page: 6, start: 500, end: 530, quote: 'Rejected' },
    });

    const detail = makeEntryDetail({
      findings: {
        state: 'found',
        items: [acceptedFinding, placedFinding, candidateFinding, rejectedFinding],
      },
      variables: { state: 'found', items: [verifiedVariable] },
      limitations: { state: 'absent', reason: 'No limitations section reported.' },
    });

    libraryActions.setEntries([makeEntrySummary()]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ status: 'accepted', relevance: 'high' })]);

    // Seed canvas with Source_Card + an already-placed finding card matching `placedFinding`.
    let c = addNode(emptyCanvas(), { position: { x: 0, y: 0 }, type: 'source', title: 'Attention' });
    const sourceId = c.nodes[0]!.id;
    c = updateNode(c, sourceId, { fields: { libraryEntryId: ENTRY_ID } });
    c = addNode(c, {
      position: { x: 300, y: 0 },
      type: 'finding',
      title: placedFinding.text,
      provenance: extractedProvenance(placedFinding.anchor!, { by: 'researcher' }),
    });
    canvasActions.loadCanvas(c);

    expect(isItemPlacedOnCanvas(placedFinding, c.nodes)).toBe(true);
    expect(isItemPlacedOnCanvas(acceptedFinding, c.nodes)).toBe(false);

    const placedCalls: EvidenceItem[] = [];
    render(
      <SourceCardInspector
        node={c.nodes[0]!}
        entryDetail={detail}
        onPlaceItem={(item) => placedCalls.push(item)}
      />,
    );

    // All 11 dimensions rendered
    for (const dimId of DIMENSION_IDS) {
      expect(screen.getByTestId(`source-inspector-dim-${dimId}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('source-inspector-dim-state-findings')).toHaveTextContent('Found');
    expect(screen.getByTestId('source-inspector-dim-state-limitations')).toHaveTextContent('Absent');
    expect(screen.getByText('No limitations section reported.')).toBeInTheDocument();

    // Unplaced accepted/verified items are shown with Place buttons
    expect(screen.getByTestId(`source-inspector-item-${acceptedFinding.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`source-inspector-item-${verifiedVariable.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`source-inspector-place-${acceptedFinding.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`source-inspector-place-${verifiedVariable.id}`)).toBeInTheDocument();

    // Already-placed, candidate, and rejected items are NOT shown
    expect(screen.queryByTestId(`source-inspector-item-${placedFinding.id}`)).toBeNull();
    expect(screen.queryByTestId(`source-inspector-item-${candidateFinding.id}`)).toBeNull();
    expect(screen.queryByTestId(`source-inspector-item-${rejectedFinding.id}`)).toBeNull();

    fireEvent.click(screen.getByTestId(`source-inspector-place-${acceptedFinding.id}`));
    expect(placedCalls).toHaveLength(1);
    expect(placedCalls[0]!.id).toBe(acceptedFinding.id);
  });

  it.each(['candidate', 'rejected'] as const)(
    'offers no placement actions when project inclusion is %s (Reqs 13.10, 15.4, 15.9)',
    (status) => {
      const acceptedFinding = makeEvidenceItem({
        id: '44444444-4444-4444-8444-444444444441',
        dimensionId: 'findings',
        reviewStatus: 'accepted',
      });
      const detail = makeEntryDetail(
        { findings: { state: 'found', items: [acceptedFinding] } },
        { inclusions: [{ ...makeInclusion({ status }), projectTitle: 'Transformer Review' }] },
      );

      libraryActions.setEntries([makeEntrySummary()]);
      libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ status })]);
      const { node } = seedSourceNode(ENTRY_ID);

      render(<SourceCardInspector node={node} entryDetail={detail} />);

      expect(screen.getByTestId('source-inspector-inclusion-blocked')).toBeInTheDocument();
      expect(screen.queryByTestId(`source-inspector-place-${acceptedFinding.id}`)).toBeNull();
      expect(screen.queryByRole('button', { name: /Place on canvas/i })).toBeNull();
    },
  );

  it('removes placement actions immediately when an accepted inclusion is changed to rejected while leaving the card on canvas (Req 15.9)', () => {
    const acceptedFinding = makeEvidenceItem({
      id: '55555555-5555-4555-8555-555555555551',
      dimensionId: 'findings',
      reviewStatus: 'accepted',
    });
    const detail = makeEntryDetail({ findings: { state: 'found', items: [acceptedFinding] } });

    libraryActions.setEntries([makeEntrySummary()]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ status: 'accepted' })]);
    const { node } = seedSourceNode(ENTRY_ID);

    render(<SourceCardInspector node={node} entryDetail={detail} />);
    expect(screen.getByTestId(`source-inspector-place-${acceptedFinding.id}`)).toBeInTheDocument();

    act(() => {
      libraryActions.setInclusion(PROJECT_ID, makeInclusion({ status: 'rejected' }));
    });

    expect(screen.queryByTestId(`source-inspector-place-${acceptedFinding.id}`)).toBeNull();
    expect(screen.getByTestId('source-inspector-inclusion-blocked')).toBeInTheDocument();
    // Source_Card remains on the canvas unchanged.
    expect(useCanvasStore.getState().canvas.nodes.some((n) => n.id === node.id)).toBe(true);
  });

  it('mounts inside NodeInspectorRail when a Source_Card is selected and loads the entry via getEntry', async () => {
    const acceptedFinding = makeEvidenceItem({
      id: '66666666-6666-4666-8666-666666666661',
      dimensionId: 'findings',
      reviewStatus: 'accepted',
    });
    const detail = makeEntryDetail({ findings: { state: 'found', items: [acceptedFinding] } });
    const getEntrySpy = vi.spyOn(libraryApi, 'getEntry').mockResolvedValue(detail);

    libraryActions.setEntries([makeEntrySummary()]);
    libraryActions.setProjectInclusions(PROJECT_ID, [makeInclusion({ status: 'accepted' })]);
    const { node } = seedSourceNode(ENTRY_ID, 'Attention Is All You Need');
    canvasActions.select(node.id);

    const onPlace = vi.fn();
    render(<NodeInspectorRail onPlaceEvidenceItem={onPlace} />);

    await waitFor(() => {
      expect(screen.getByTestId('source-inspector-dimensions')).toBeInTheDocument();
    });
    expect(getEntrySpy).toHaveBeenCalledWith(ENTRY_ID, expect.any(AbortSignal));
    expect(screen.getByTestId(`source-inspector-place-${acceptedFinding.id}`)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`source-inspector-place-${acceptedFinding.id}`));
    expect(onPlace).toHaveBeenCalledWith(acceptedFinding, detail);
  });
});

describe('Theme_Card provenance (Requirement 13.6)', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
  });

  it('stamps researcher Provenance when creating a Theme_Card via canvasActions.addNode', () => {
    canvasActions.addNode({ x: 40, y: 80 }, 'theme');
    const nodes = useCanvasStore.getState().canvas.nodes;
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.type).toBe('theme');
    expect(nodes[0]!.provenance).toEqual({ origin: 'researcher', edited: false });
  });

  it('stamps researcher Provenance when creating a Theme_Card via canvasActions.createIdea', () => {
    const id = canvasActions.createIdea({
      position: { x: 10, y: 20 },
      title: 'Scaling laws',
      type: 'theme',
    });
    expect(id).not.toBeNull();
    const created = useCanvasStore.getState().canvas.nodes.find((n) => n.id === id);
    expect(created?.type).toBe('theme');
    expect(created?.provenance).toEqual({ origin: 'researcher', edited: false });
  });
});
