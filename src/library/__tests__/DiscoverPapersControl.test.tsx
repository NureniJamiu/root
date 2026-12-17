/**
 * Focused tests for `DiscoverPapersControl` and `discoverProjectLiterature`
 * (Task 14.15; Requirements 15.1, 15.4, 15.5, 15.6, 15.10, 15.11).
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastSurface, clearToasts } from '../../app/Toasts';
import { aiConfigActions, useAiConfigStore } from '../../ai/aiConfig';
import { emptyCanvas, researcherProvenance, useCanvasStore } from '../../data';
import type { Node } from '../../data';
import type { AiConfig, DiscoverResponse } from '../../lib/ai/contracts';
import * as libraryApi from '../api';
import type { LibraryEntrySummary, ProjectInclusion } from '../api';
import {
  DISCOVER_FRAMING_TYPES,
  DiscoverPapersControl,
  hasDiscoverFramingCard,
} from '../DiscoverPapersControl';
import { libraryActions, useLibraryStore } from '../useLibraryStore';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-06-01T12:00:00.000Z';

function makeAiConfig(plan: 'free' | 'pro'): AiConfig {
  return {
    enabled: true,
    plan,
    planLabel: plan === 'pro' ? 'Pro' : 'Free',
    features:
      plan === 'pro'
        ? ['ai.map', 'ai.expand', 'ai.discover', 'ai.observe', 'ai.extract']
        : ['ai.map', 'ai.expand', 'ai.extract'],
    allowance: { used: 2, limit: plan === 'pro' ? 200 : 30, resetsAt: '2026-07-01T00:00:00.000Z' },
    models: [],
    selectedModelId: null,
    activeModels: { fast: null, smart: null },
    keys: [],
    appProviders: [],
    acceptRates: [],
    semanticSearch: false,
    researchSources: ['OpenAlex'],
  };
}

function makeNode(type: Node['type'], id = '33333333-3333-4333-8333-333333333333'): Node {
  return {
    id,
    title: `Card ${type}`,
    body: '',
    type,
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeEntrySummary(id = ENTRY_ID): LibraryEntrySummary {
  return {
    id,
    contentState: 'metadata-only',
    verificationStatus: 'verified',
    origin: 'ai',
    sourceQuality: 'not-assessed',
    metadata: {
      title: 'Sleep and Memory Consolidation',
      authors: ['Ada Lovelace'],
      year: 2024,
      container: 'Journal of Cognitive Science',
      doi: '10.1234/sleep.2024',
    },
    registryRecord: null,
    originalMime: null,
    originalSha256: null,
    pageNotes: null,
    createdAt: NOW,
    updatedAt: NOW,
    jobStatus: null,
    jobStage: null,
    suspectedDuplicateIds: [],
  };
}

function makeCandidateInclusion(entryId = ENTRY_ID): ProjectInclusion {
  return {
    projectId: PROJECT_ID,
    entryId,
    status: 'candidate',
    origin: 'ai',
    reason: 'Addresses the topic card on sleep and memory.',
    relevance: 'not-assessed',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeDiscoverResponse(): DiscoverResponse {
  const entry = makeEntrySummary();
  const inclusion = makeCandidateInclusion();
  return {
    projectId: PROJECT_ID,
    candidates: [
      {
        entry,
        inclusion,
        linkedExisting: false,
      },
    ],
    queries: ['sleep memory consolidation'],
    skippedCount: 0,
    discardedCount: 0,
    model: { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    allowance: { used: 3, limit: 200, resetsAt: '2026-07-01T00:00:00.000Z' },
    ownKey: false,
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

describe('DiscoverPapersControl', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    libraryActions.reset();
    clearToasts();
    useAiConfigStore.setState({ config: null, status: 'idle' });
    useCanvasStore.setState({ canvas: emptyCanvas() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    libraryActions.reset();
    clearToasts();
  });

  it('shows Pro-required label for Free users and never invokes the API (Req 15.10)', () => {
    aiConfigActions.set(makeAiConfig('free'));
    useCanvasStore.setState({
      canvas: { ...emptyCanvas(), nodes: [makeNode('topic')] },
    });
    const discoverSpy = vi.spyOn(libraryApi, 'discoverProjectLiterature');

    renderWithToasts(<DiscoverPapersControl projectId={PROJECT_ID} />);

    expect(screen.getByTestId('discover-papers-pro-required')).toHaveTextContent(
      /pro plan/i,
    );
    const btn = screen.getByTestId('discover-papers-btn');
    expect(btn).toBeDisabled();

    fireEvent.click(btn);
    expect(discoverSpy).not.toHaveBeenCalled();
  });

  it('shows missing framing-card reason for Pro users when no topic/problem/objective/research-question card exists (Req 15.10)', () => {
    aiConfigActions.set(makeAiConfig('pro'));
    useCanvasStore.setState({
      canvas: { ...emptyCanvas(), nodes: [makeNode('finding'), makeNode('theme', '44444444-4444-4444-8444-444444444444')] },
    });
    const discoverSpy = vi.spyOn(libraryApi, 'discoverProjectLiterature');

    renderWithToasts(<DiscoverPapersControl projectId={PROJECT_ID} />);

    expect(screen.queryByTestId('discover-papers-pro-required')).toBeNull();
    const missing = screen.getByTestId('discover-papers-missing-framing');
    expect(missing).toHaveTextContent(/topic, problem, objective, or research-question/i);

    fireEvent.click(screen.getByTestId('discover-papers-btn'));
    expect(discoverSpy).not.toHaveBeenCalled();
  });

  it('recognizes all four framing card types via hasDiscoverFramingCard', () => {
    expect(hasDiscoverFramingCard([])).toBe(false);
    expect(hasDiscoverFramingCard([{ type: 'finding' }, { type: 'source' }])).toBe(false);
    for (const framingType of DISCOVER_FRAMING_TYPES) {
      expect(hasDiscoverFramingCard([{ type: framingType }])).toBe(true);
    }
  });

  it('displays a plain-language retryable error when the scholarly registry fails (Req 15.11)', async () => {
    aiConfigActions.set(makeAiConfig('pro'));
    useCanvasStore.setState({
      canvas: { ...emptyCanvas(), nodes: [makeNode('research-question')] },
    });

    const discoverSpy = vi
      .spyOn(libraryApi, 'discoverProjectLiterature')
      .mockRejectedValueOnce(
        new libraryApi.LibraryRequestError(
          'Could not reach the scholarly registry.',
          503,
          'provider',
        ),
      );

    renderWithToasts(<DiscoverPapersControl projectId={PROJECT_ID} />);

    fireEvent.click(screen.getByTestId('discover-papers-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    });
    const alert = screen.getByTestId('toast');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(/Could not reach the scholarly registry/i);
    expect(alert).toHaveTextContent(/try again/i);
    expect(screen.getByTestId('toast-retry')).toBeInTheDocument();
    expect(discoverSpy).toHaveBeenCalledWith(PROJECT_ID, expect.any(AbortSignal));
  });

  it('refreshes entries and candidate inclusions on success and offers Review in Library button (Reqs 15.1, 15.4–15.6)', async () => {
    aiConfigActions.set(makeAiConfig('pro'));
    useCanvasStore.setState({
      canvas: { ...emptyCanvas(), nodes: [makeNode('objective')] },
    });

    const candidateEntry = makeEntrySummary();
    const candidateInclusion = makeCandidateInclusion();

    let resolveDiscover!: (val: DiscoverResponse) => void;
    const discoverPromise = new Promise<DiscoverResponse>((resolve) => {
      resolveDiscover = resolve;
    });

    const discoverSpy = vi
      .spyOn(libraryApi, 'discoverProjectLiterature')
      .mockReturnValueOnce(discoverPromise);
    const listEntriesSpy = vi
      .spyOn(libraryApi, 'listEntries')
      .mockResolvedValueOnce([candidateEntry]);
    vi.spyOn(libraryApi, 'listJobs').mockResolvedValueOnce([]);
    const listInclusionsSpy = vi
      .spyOn(libraryApi, 'listProjectInclusions')
      .mockResolvedValueOnce([candidateInclusion]);

    const onOpenLibrary = vi.fn();
    renderWithToasts(
      <DiscoverPapersControl
        projectId={PROJECT_ID}
        onOpenLibrary={onOpenLibrary}
      />,
    );

    const btn = screen.getByTestId('discover-papers-btn');
    fireEvent.click(btn);

    // Loading state while request is in flight.
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/Finding papers/i);

    resolveDiscover(makeDiscoverResponse());

    await waitFor(() => {
      expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');
    });
    expect(screen.getByTestId('toast')).toHaveTextContent(
      /Suggested 1 paper as candidate inclusion/i,
    );

    expect(discoverSpy).toHaveBeenCalledWith(PROJECT_ID, expect.any(AbortSignal));
    expect(listEntriesSpy).toHaveBeenCalled();
    expect(listInclusionsSpy).toHaveBeenCalledWith(PROJECT_ID, expect.any(AbortSignal));

    // Library store now holds the candidate entry & inclusion for Accept/Reject in Library_View.
    await waitFor(() => {
      const state = useLibraryStore.getState();
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0]?.id).toBe(ENTRY_ID);
      expect(state.inclusionsByProject[PROJECT_ID]).toEqual([candidateInclusion]);
    });

    // Allowance updated from response.
    expect(useAiConfigStore.getState().config?.allowance.used).toBe(3);

    // Review in Library action opens Library_View.
    fireEvent.click(screen.getByTestId('toast-action'));
    expect(onOpenLibrary).toHaveBeenCalledTimes(1);
  });

  it('supports compact popover variant for the workspace header', async () => {
    aiConfigActions.set(makeAiConfig('pro'));
    useCanvasStore.setState({
      canvas: { ...emptyCanvas(), nodes: [makeNode('problem')] },
    });

    const onOpenLibrary = vi.fn();
    renderWithToasts(
      <DiscoverPapersControl
        projectId={PROJECT_ID}
        onOpenLibrary={onOpenLibrary}
        variant="compact"
      />,
    );

    expect(screen.queryByTestId('discover-papers-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('discover-papers-toggle'));

    expect(screen.getByTestId('discover-papers-popover')).toBeInTheDocument();
    expect(screen.getByTestId('discover-papers-btn')).toBeEnabled();
  });
});
