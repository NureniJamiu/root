/**
 * Focused tests for the Observations_Panel, deterministic observation builder,
 * dismissal persistence, and AI Observations control
 * (Requirements 14.9, 14.14, 17.1, 17.2, 17.3, 17.4, 17.5, 17.8, 17.10, 17.11, 17.12, 17.13).
 */

import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastSurface, clearToasts } from '../../app/Toasts';
import { aiConfigActions, useAiConfigStore } from '../../ai/aiConfig';
import {
  aiProposalActions,
  emptyCanvas,
  extractedProvenance,
  researcherProvenance,
  useAiProposalStore,
  useCanvasStore,
} from '../../data';
import type { Canvas, Edge, Node, PassageAnchor } from '../../data';
import type { AiConfig, ObserveItem } from '../../lib/ai/contracts';
import type { LibraryEntrySummary, ProjectInclusion } from '../../library/api';
import { libraryActions } from '../../library/useLibraryStore';
import {
  ObservationsPanel,
  ObservationsToggle,
  buildDeterministicObservations,
  filterActiveObservations,
  observationsActions,
  useProjectObservations,
} from '../index';

const PROJECT_ID = 'proj-obs-1';
const NOW = '2026-06-01T12:00:00.000Z';

function makeNode(overrides: Partial<Node> & { id: string; title: string; type: Node['type'] }): Node {
  return {
    body: '',
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeEdge(overrides: Partial<Edge> & { id: string; source: string; target: string }): Edge {
  return {
    sourceSide: 'right',
    targetSide: 'left',
    sourcePinned: false,
    targetPinned: false,
    relationType: 'related-to',
    provenance: researcherProvenance(),
    ...overrides,
  };
}

function makeAnchor(overrides?: Partial<PassageAnchor>): PassageAnchor {
  return {
    libraryEntryId: 'entry-1',
    version: 1,
    page: 4,
    start: 10,
    end: 52,
    quote: 'Intervention raised scores by 14 percent.',
    ...overrides,
  };
}

function makeEntry(overrides: Partial<LibraryEntrySummary> & { id: string }): LibraryEntrySummary {
  return {
    contentState: 'full-text',
    verificationStatus: 'verified',
    origin: 'researcher',
    sourceQuality: 'not-assessed',
    metadata: {
      title: 'Default Study',
      authors: ['Ada Lovelace'],
      year: 2025,
      container: 'Journal of Testing',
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
    ...overrides,
  };
}

function makeInclusion(
  entryId: string,
  status: ProjectInclusion['status'] = 'accepted',
): ProjectInclusion {
  return {
    projectId: PROJECT_ID,
    entryId,
    status,
    origin: 'researcher',
    relevance: 'not-assessed',
    reason: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function setPlanConfig(plan: 'free' | 'pro'): void {
  const config: AiConfig = {
    enabled: true,
    plan,
    planLabel: plan === 'pro' ? 'Pro' : 'Free',
    features:
      plan === 'pro'
        ? ['ai.map', 'ai.expand', 'ai.capture', 'ai.extract', 'ai.discover', 'ai.observe']
        : ['ai.map', 'ai.expand', 'ai.capture', 'ai.extract'],
    allowance: { used: 0, limit: 100, resetsAt: NOW },
    models: [],
    selectedModelId: null,
    activeModels: { fast: 'test-model', smart: 'test-model' },
    keys: [],
    appProviders: [],
    acceptRates: [],
    semanticSearch: false,
    researchSources: [],
  };
  aiConfigActions.set(config);
}

/** Harness that mirrors AppShell's closed-by-default toggle + panel pairing. */
function ObservationsHarness({
  onFocusNode,
  onOpenEntry,
  onOpenAnchor,
  observeTimeoutMs,
}: {
  readonly onFocusNode?: (id: string) => void;
  readonly onOpenEntry?: (id: string) => void;
  readonly onOpenAnchor?: (anchor: PassageAnchor) => void;
  readonly observeTimeoutMs?: number;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const { currentCount } = useProjectObservations(PROJECT_ID);
  return (
    <div>
      <ObservationsToggle open={open} count={currentCount} onClick={() => setOpen((v) => !v)} />
      <ObservationsPanel
        projectId={PROJECT_ID}
        open={open}
        onClose={() => setOpen(false)}
        onFocusNode={onFocusNode}
        onOpenEntry={onOpenEntry}
        onOpenAnchor={onOpenAnchor}
        observeTimeoutMs={observeTimeoutMs}
      />
      <ToastSurface />
    </div>
  );
}

function setCanvas(canvas: Canvas): void {
  useCanvasStore.setState({ canvas });
}

describe('ObservationsPanel & deterministic observations', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setCanvas(emptyCanvas());
    libraryActions.reset();
    observationsActions.reset();
    aiProposalActions.clear();
    clearToasts();
    useAiConfigStore.setState({ config: null, status: 'idle' });
    setPlanConfig('pro');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearToasts();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('starts closed by default, hides count at 0, shows count > 0, and opens only on toggle click (Reqs 17.1, 17.2)', async () => {
    const user = userEvent.setup();
    render(<ObservationsHarness />);

    // Closed by default; panel not rendered; count badge hidden at 0.
    expect(screen.queryByTestId('observations-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('observations-toggle')).toBeInTheDocument();
    expect(screen.queryByTestId('observations-count')).not.toBeInTheDocument();

    // Add a finding without source -> deterministic observation appears, panel STILL stays closed!
    const finding = makeNode({ id: 'n-finding', title: 'Unsourced finding', type: 'finding' });
    act(() => {
      setCanvas({ ...emptyCanvas(), nodes: [finding], edges: [] });
    });

    expect(screen.queryByTestId('observations-panel')).not.toBeInTheDocument();
    // finding-dangling + finding-unsourced = 2 checks
    const countBadge = screen.getByTestId('observations-count');
    expect(countBadge).toHaveTextContent('2');

    // Only clicking the toggle opens the panel.
    await user.click(screen.getByTestId('observations-toggle'));
    expect(screen.getByTestId('observations-panel')).toBeInTheDocument();
    expect(screen.getByText('Checks')).toBeInTheDocument();

    // Closing hides the panel again and restores the closed count badge.
    await user.click(screen.getByTestId('observations-close'));
    expect(screen.queryByTestId('observations-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('observations-count')).toHaveTextContent('2');
  });

  it('lists observation-only rules, contradictions with both titles & anchors, and incomplete citations only (Reqs 14.9, 14.14, 17.3, 17.4)', async () => {
    const user = userEvent.setup();
    const onFocusNode = vi.fn();
    const onOpenEntry = vi.fn();
    const onOpenAnchor = vi.fn();

    const anchorA = makeAnchor({ libraryEntryId: 'entry-ok', page: 3, quote: 'Effect was positive.' });
    const anchorEdge = makeAnchor({
      libraryEntryId: 'entry-ok',
      page: 9,
      start: 20,
      end: 60,
      quote: 'However, replication failed in urban schools.',
    });

    const unsourcedFinding = makeNode({
      id: 'n-f1',
      title: 'Sleep duration dropped',
      type: 'finding',
    });
    const objective = makeNode({
      id: 'n-obj1',
      title: 'Evaluate school start times',
      type: 'objective',
    });
    const extractedFinding = makeNode({
      id: 'n-f2',
      title: 'Morning cohort improved',
      type: 'finding',
      provenance: extractedProvenance(anchorA, { by: 'researcher' }),
    });
    const theme = makeNode({
      id: 'n-t1',
      title: 'Later start benefits',
      type: 'theme',
    });
    const contradictsEdge = makeEdge({
      id: 'e-contra',
      source: 'n-f2',
      target: 'n-t1',
      relationType: 'contradicts',
      anchor: anchorEdge,
    });

    setCanvas({
      ...emptyCanvas(),
      nodes: [unsourcedFinding, objective, extractedFinding, theme],
      edges: [contradictsEdge],
    });

    const incompleteEntry = makeEntry({
      id: 'entry-inc',
      verificationStatus: 'incomplete',
      metadata: { title: 'Partial Preprint', authors: [], container: '' },
    });
    const verifiedEntry = makeEntry({
      id: 'entry-ok',
      verificationStatus: 'verified',
      metadata: {
        title: 'Verified Paper',
        authors: ['Grace Hopper'],
        year: 2024,
        container: 'Science',
      },
    });
    const candidateIncomplete = makeEntry({
      id: 'entry-cand',
      verificationStatus: 'incomplete',
      metadata: { title: 'Unaccepted Preprint' },
    });

    libraryActions.setActiveProject(PROJECT_ID);
    libraryActions.setEntries(
      [incompleteEntry, verifiedEntry, candidateIncomplete],
      { 'entry-inc': [1], 'entry-ok': [1], 'entry-cand': [1] },
    );
    libraryActions.setProjectInclusions(PROJECT_ID, [
      makeInclusion('entry-inc', 'accepted'),
      makeInclusion('entry-ok', 'accepted'),
      makeInclusion('entry-cand', 'candidate'),
    ]);

    render(
      <ObservationsHarness
        onFocusNode={onFocusNode}
        onOpenEntry={onOpenEntry}
        onOpenAnchor={onOpenAnchor}
      />,
    );

    await user.click(screen.getByTestId('observations-toggle'));

    // Both observation-only rules appear in the panel.
    expect(screen.getByTestId('observation-item-rule:finding-unsourced:n-f1:')).toBeInTheDocument();
    expect(
      screen.getByTestId('observation-item-rule:objective-without-evidence:n-obj1:'),
    ).toBeInTheDocument();

    // Contradiction entry shows BOTH titles and BOTH anchors (connector + card) with quotes & page numbers.
    const contraItem = screen.getByTestId('observation-item-contradiction:e-contra');
    expect(contraItem).toHaveTextContent('Morning cohort improved');
    expect(contraItem).toHaveTextContent('Later start benefits');
    expect(contraItem).toHaveTextContent('However, replication failed in urban schools.');
    expect(contraItem).toHaveTextContent('p. 9');
    expect(contraItem).toHaveTextContent('Effect was positive.');
    expect(contraItem).toHaveTextContent('p. 3');

    // Clicking a contradiction anchor opens the reader at that anchor.
    await user.click(screen.getByTestId('contradiction-anchor-0'));
    expect(onOpenAnchor).toHaveBeenCalledWith(anchorEdge);

    // Clicking a card link focuses that card on the canvas.
    await user.click(screen.getAllByTestId('observation-focus-node-n-f2')[0]!);
    expect(onFocusNode).toHaveBeenCalledWith('n-f2');

    // Incomplete citation lists accepted incomplete entry with missing fields, and NOT verified or candidate entries.
    const incItem = screen.getByTestId('observation-item-incomplete-citation:entry-inc');
    expect(incItem).toHaveTextContent('Partial Preprint');
    expect(incItem).toHaveTextContent('Missing: authors');
    expect(incItem).toHaveTextContent('Missing: year');
    expect(incItem).toHaveTextContent('Missing: container');
    expect(
      screen.queryByTestId('observation-item-incomplete-citation:entry-ok'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('observation-item-incomplete-citation:entry-cand'),
    ).not.toBeInTheDocument();

    // Clicking the entry link opens it in the Library view.
    await user.click(screen.getByTestId('observation-open-entry-entry-inc'));
    expect(onOpenEntry).toHaveBeenCalledWith('entry-inc');
  });

  it('persists dismissals per project and reveals the observation again when its fingerprint changes (Req 17.10)', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      return new Response(JSON.stringify(parsed), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const objective = makeNode({
      id: 'n-obj',
      title: 'Original objective',
      type: 'objective',
    });
    const canvas1: Canvas = { ...emptyCanvas(), nodes: [objective], edges: [] };
    setCanvas(canvas1);

    const beforeObs = buildDeterministicObservations(canvas1);
    const objObs = beforeObs.find((o) => o.ruleId === 'objective-without-evidence')!;
    expect(objObs).toBeDefined();

    render(<ObservationsHarness />);
    await user.click(screen.getByTestId('observations-toggle'));

    expect(screen.getByTestId(`observation-item-${objObs.key}`)).toBeInTheDocument();

    // Dismiss the observation -> calls POST /api/projects/:pid/observations/dismiss and hides it.
    await user.click(screen.getByTestId(`dismiss-observation-${objObs.key}`));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/projects/${PROJECT_ID}/observations/dismiss`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ key: objObs.key, fingerprint: objObs.fingerprint }),
        }),
      );
    });
    expect(screen.queryByTestId(`observation-item-${objObs.key}`)).not.toBeInTheDocument();

    // Pure filter confirms same fingerprint stays hidden.
    expect(
      filterActiveObservations(beforeObs, { [objObs.key]: objObs.fingerprint }).some(
        (o) => o.key === objObs.key,
      ),
    ).toBe(false);

    // Editing the card changes its fingerprint -> observation returns!
    const editedObjective: Node = { ...objective, title: 'Updated objective wording' };
    act(() => {
      setCanvas({ ...canvas1, nodes: [editedObjective] });
    });

    const afterObs = buildDeterministicObservations({ ...canvas1, nodes: [editedObjective] });
    const updatedObjObs = afterObs.find((o) => o.ruleId === 'objective-without-evidence')!;
    expect(updatedObjObs.fingerprint).not.toBe(objObs.fingerprint);
    expect(screen.getByTestId(`observation-item-${objObs.key}`)).toBeInTheDocument();
  });

  it('shows Pro-required label on Free plan, sends no request, and still lists automatic checks (Req 17.11)', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    setPlanConfig('free');
    setCanvas({
      ...emptyCanvas(),
      nodes: [makeNode({ id: 'n-obj', title: 'Research objective', type: 'objective' })],
      edges: [],
    });

    render(<ObservationsHarness />);
    await user.click(screen.getByTestId('observations-toggle'));

    expect(screen.getByTestId('ai-observe-pro-required')).toHaveTextContent(
      'AI checks require the Pro plan.',
    );
    expect(screen.queryByTestId('ai-observe-run')).not.toBeInTheDocument();
    expect(
      screen.getByTestId('observation-item-rule:objective-without-evidence:n-obj:'),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('runs AI checks on Pro, opens cited anchors, stages/accepts suggestions, and surfaces stale notice (Reqs 17.5, 17.7, 17.8, 17.13)', async () => {
    const user = userEvent.setup();
    const onOpenAnchor = vi.fn();
    const citedAnchor = makeAnchor({ libraryEntryId: 'entry-1', page: 7, quote: 'Both cohorts converged.' });

    const findingId = '11111111-1111-4111-8111-111111111111';
    const existingFinding = makeNode({ id: findingId, title: 'Cohort A finding', type: 'finding' });
    setCanvas({ ...emptyCanvas(), nodes: [existingFinding], edges: [] });

    const aiItem: ObserveItem = {
      title: 'Cross-paper convergence',
      text: 'Two studies report similar convergence patterns.',
      citedAnchors: [citedAnchor],
      themes: [{ key: 't1', title: 'Convergence theme', body: 'Shared across cohorts.' }],
      connectors: [
        { source: findingId, target: 't1', relation: 'supports' },
        { source: 'missing-card-id', target: 't1', relation: 'supports' },
      ],
    };

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          projectId: PROJECT_ID,
          observations: [aiItem],
          model: 'Gemini Test',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as typeof fetch;

    render(<ObservationsHarness onOpenAnchor={onOpenAnchor} />);
    await user.click(screen.getByTestId('observations-toggle'));
    await user.click(screen.getByTestId('ai-observe-run'));

    await waitFor(() => {
      expect(screen.getByText('Cross-paper convergence')).toBeInTheDocument();
    });
    expect(screen.getByText('AI suggestion')).toBeInTheDocument();
    expect(screen.getByText(/Both cohorts converged\./)).toBeInTheDocument();

    // Clicking cited passage invokes onOpenAnchor.
    await user.click(screen.getByTestId('ai-observation-anchor-0'));
    expect(onOpenAnchor).toHaveBeenCalledWith(citedAnchor);

    // Staging onto canvas surfaces stale notice for `missing-card-id` while staging valid theme + connector.
    const proposeBtn = screen.getByRole('button', { name: 'Show on canvas' });
    await user.click(proposeBtn);

    await waitFor(() => {
      expect(
        screen.getAllByTestId('toast').some((el) => el.getAttribute('data-kind') === 'warning'),
      ).toBe(true);
    });
    expect(screen.getByTestId('ai-observe-staged')).toBeInTheDocument();

    // Accepting adds the proposed theme card and valid connector to the canvas with `ai.observe` provenance.
    await user.click(screen.getByTestId('ai-observe-accept'));
    const updatedCanvas = useCanvasStore.getState().canvas;
    const addedTheme = updatedCanvas.nodes.find((n) => n.type === 'theme' && n.title === 'Convergence theme');
    expect(addedTheme).toBeDefined();
    expect(addedTheme?.provenance).toMatchObject({ origin: 'ai', ai: { feature: 'ai.observe' } });
    expect(useAiProposalStore.getState().observeProposal).toBeNull();
  });

  it('displays error message on failure and timeout while keeping automatic and previous AI checks intact (Req 17.12)', async () => {
    const user = userEvent.setup();
    const citedAnchor = makeAnchor({ quote: 'Earlier valid finding.' });

    setCanvas({
      ...emptyCanvas(),
      nodes: [makeNode({ id: 'n-obj', title: 'Keep me visible', type: 'objective' })],
      edges: [],
    });

    // First call succeeds so we have a previously shown AI observation.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            projectId: PROJECT_ID,
            observations: [
              {
                title: 'Previous AI observation',
                text: 'Previously produced.',
                citedAnchors: [citedAnchor],
              },
            ],
            model: 'Gemini Test',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      // Second call fails with HTTP 502.
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Provider unavailable' }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // Third call hangs until the client abort timeout triggers.
      .mockImplementationOnce(
        (_url: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          }),
      );
    globalThis.fetch = fetchMock as typeof fetch;

    render(<ObservationsHarness observeTimeoutMs={40} />);
    await user.click(screen.getByTestId('observations-toggle'));

    // 1. Succeeds
    await user.click(screen.getByTestId('ai-observe-run'));
    await waitFor(() => {
      expect(screen.getByText('Previous AI observation')).toBeInTheDocument();
    });

    // 2. Server failure -> shows error, keeps automatic & previous AI checks
    await user.click(screen.getByTestId('ai-observe-run'));
    await waitFor(() => {
      expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
      expect(screen.getByTestId('toast')).toHaveTextContent(
        /AI check could not finish/i,
      );
    });
    expect(screen.getByText('Previous AI observation')).toBeInTheDocument();
    expect(
      screen.getByTestId('observation-item-rule:objective-without-evidence:n-obj:'),
    ).toBeInTheDocument();

    // 3. Timeout -> shows timeout error, keeps automatic & previous AI checks
    await user.click(screen.getByTestId('ai-observe-run'));
    await waitFor(() => {
      expect(screen.getByTestId('toast')).toHaveTextContent(/60 seconds/i);
    });
    expect(screen.getByTestId('toast-retry')).toBeInTheDocument();
    expect(screen.getByText('Previous AI observation')).toBeInTheDocument();
    expect(
      screen.getByTestId('observation-item-rule:objective-without-evidence:n-obj:'),
    ).toBeInTheDocument();
  });

  it('surfaces the three-way classification, conflicts-with anchors, filtering, and Research Review trigger', async () => {
    const user = userEvent.setup();
    const onOpenReadiness = vi.fn();
    const anchor = makeAnchor({ libraryEntryId: 'entry-conflict' });
    const canvas: Canvas = {
      ...emptyCanvas(),
      title: 'M3 Observations',
      nodes: [
        makeNode({ id: 'f1', type: 'finding', title: 'Local finding' }),
        makeNode({
          id: 's1',
          type: 'source',
          title: 'Prior Paper',
          fields: { libraryEntryId: 'entry-conflict' },
        }),
        makeNode({ id: 'h1', type: 'hypothesis', title: 'Main Hypothesis' }),
      ],
      edges: [
        makeEdge({
          id: 'e-conflict',
          source: 'f1',
          target: 's1',
          relationType: 'conflicts-with',
          anchor,
        }),
      ],
    };

    act(() => {
      setCanvas(canvas);
    });

    render(
      <ObservationsPanel
        projectId={PROJECT_ID}
        open={true}
        onClose={vi.fn()}
        onOpenReadiness={onOpenReadiness}
      />,
    );

    const conflictItem = screen.getByTestId('observation-item-conflict:e-conflict');
    expect(conflictItem).toHaveAttribute('data-severity', 'needs-human-judgment');
    expect(screen.getByTestId('observation-severity-conflict:e-conflict')).toHaveTextContent(
      'For you to decide',
    );
    expect(conflictItem).toHaveTextContent('Local finding ↔ Prior Paper');
    expect(screen.getByTestId('contradiction-anchor-0')).toHaveTextContent(anchor.quote);

    const hypItem = screen.getByTestId('observation-item-rule:hypothesis-untested:h1:');
    expect(hypItem).toHaveAttribute('data-severity', 'error');
    expect(screen.getByTestId('observation-severity-rule:hypothesis-untested:h1:')).toHaveTextContent(
      'Missing or broken',
    );

    await user.click(screen.getByTestId('observations-filter-needs-human-judgment'));
    expect(screen.getByTestId('observation-item-conflict:e-conflict')).toBeInTheDocument();
    expect(screen.queryByTestId('observation-item-rule:hypothesis-untested:h1:')).toBeNull();

    await user.click(screen.getByTestId('observations-filter-error'));
    expect(screen.queryByTestId('observation-item-conflict:e-conflict')).toBeNull();
    expect(screen.getByTestId('observation-item-rule:hypothesis-untested:h1:')).toBeInTheDocument();

    expect(screen.getByTestId('observations-open-readiness')).toHaveTextContent('Review');
    await user.click(screen.getByTestId('observations-open-readiness'));
    expect(onOpenReadiness).toHaveBeenCalledTimes(1);
  });
});
