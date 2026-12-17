import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiConfigActions, useAiConfigStore } from '../../ai/aiConfig';
import { aiApi } from '../../ai/api';
import {
  emptyCanvas,
  researcherProvenance,
  useCanvasStore,
} from '../../data';
import type { Canvas, Edge, Node, PassageAnchor } from '../../data';
import type { AiConfig } from '../../lib/ai/contracts';
import { PLAN_DEFINITIONS } from '../../lib/ai/plans';
import { libraryActions } from '../../library/useLibraryStore';
import { observationsActions } from '../../observations';
import { ReadinessDrawer } from '../ReadinessDrawer';

const PROJECT_ID = '00000000-0000-4000-8000-0000000000r1';
const NOW = '2026-12-15T10:00:00.000Z';

const anchor1: PassageAnchor = {
  libraryEntryId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  page: 4,
  start: 0,
  end: 30,
  quote: 'Prior study found zero effect.',
};

function makeNode(overrides: Partial<Node> & { id: string; type: Node['type']; title: string }): Node {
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

function setPlan(plan: 'free' | 'pro'): void {
  const cfg: AiConfig = {
    enabled: true,
    plan,
    planLabel: plan === 'pro' ? 'Pro' : 'Free',
    features: [...PLAN_DEFINITIONS[plan].features],
    allowance: { used: 0, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
    models: [],
    selectedModelId: null,
    activeModels: { fast: null, smart: null },
    keys: [],
    appProviders: ['google'],
    acceptRates: [],
    semanticSearch: true,
    researchSources: [],
  };
  aiConfigActions.set(cfg);
}

describe('ReadinessDrawer', () => {
  beforeEach(() => {
    useCanvasStore.setState({ canvas: emptyCanvas() });
    libraryActions.reset();
    observationsActions.reset();
    useAiConfigStore.setState({ config: null, status: 'idle' });
    setPlan('pro');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders 3-way severity counts, 8 stages, stage/severity filters, dismissed toggle, and object navigation', async () => {
    const user = userEvent.setup();
    const onFocusNode = vi.fn();
    const onOpenAnchor = vi.fn();
    const onOpenInterpretation = vi.fn();
    vi.spyOn(observationsActions, 'dismiss').mockImplementation(async (pid, key, fp) => {
      observationsActions.setDismissedMap(pid, { [key]: fp });
      return true;
    });

    const canvas: Canvas = {
      ...emptyCanvas(),
      title: 'Readiness Study',
      nodes: [
        makeNode({ id: 'n-obj', type: 'objective', title: 'Measure retention' }),
        makeNode({ id: 'n-find', type: 'finding', title: 'Local recall boost' }),
        makeNode({ id: 'n-src', type: 'source', title: 'Smith 2024', fields: { libraryEntryId: anchor1.libraryEntryId } }),
      ],
      edges: [
        makeEdge({ id: 'e-conf', source: 'n-find', target: 'n-src', relationType: 'conflicts-with', anchor: anchor1 }),
      ],
    };
    act(() => {
      useCanvasStore.setState({ canvas });
    });

    render(
      <ReadinessDrawer
        projectId={PROJECT_ID}
        projectTitle="Readiness Study"
        open={true}
        onClose={vi.fn()}
        onFocusNode={onFocusNode}
        onOpenAnchor={onOpenAnchor}
        onOpenInterpretation={onOpenInterpretation}
      />,
    );

    const drawer = screen.getByTestId('readiness-drawer');
    expect(drawer).toHaveTextContent('Research Review');
    expect(drawer).toHaveTextContent('No score');
    expect(screen.getByTestId('readiness-count-error')).toHaveTextContent(/\d+/);
    expect(screen.getByTestId('readiness-count-error')).toHaveTextContent('Missing or broken');
    expect(screen.getByTestId('readiness-count-weakness')).toHaveTextContent('Worth strengthening');
    expect(screen.getByTestId('readiness-count-judgment')).toHaveTextContent('1');
    expect(screen.getByTestId('readiness-count-judgment')).toHaveTextContent('For you to decide');
    expect(screen.getByTestId('readiness-stages').querySelectorAll('[data-testid^="readiness-stage-"]')).toHaveLength(8);

    // Filter to For you to decide -> sees conflict item with clickable anchor & Compare action
    await user.click(screen.getByTestId('readiness-count-judgment'));
    expect(screen.getByTestId('readiness-item-conflict:e-conf')).toBeInTheDocument();
    expect(screen.queryByTestId('readiness-item-rule:objective-without-rq:n-obj:')).toBeNull();

    await user.click(screen.getByText(/Prior study found zero effect/));
    expect(onOpenAnchor).toHaveBeenCalledWith(anchor1);

    await user.click(screen.getByTestId('readiness-open-interpret-conflict:e-conf'));
    expect(onOpenInterpretation).toHaveBeenCalledWith('n-find');

    // Clear severity filter, click card link, and test Dismiss + Show dismissed
    await user.click(screen.getByTestId('readiness-count-judgment'));
    await user.click(screen.getAllByTestId('readiness-focus-node-n-obj')[0]!);
    expect(onFocusNode).toHaveBeenCalledWith('n-obj');

    await user.click(screen.getByTestId('readiness-dismiss-rule:objective-without-rq:n-obj:'));
    await waitFor(() => {
      expect(screen.queryByTestId('readiness-item-rule:objective-without-rq:n-obj:')).toBeNull();
    });

    await user.click(screen.getByTestId('readiness-show-dismissed'));
    expect(screen.getByTestId('readiness-item-rule:objective-without-rq:n-obj:')).toBeInTheDocument();
  });

  it('runs AI semantic & judgment check on Pro and shows Free notice without AI button on Free', async () => {
    const user = userEvent.setup();
    const canvas: Canvas = {
      ...emptyCanvas(),
      nodes: [makeNode({ id: 'n-h', type: 'hypothesis', title: 'H1' })],
      edges: [],
    };
    act(() => {
      useCanvasStore.setState({ canvas });
    });

    vi.spyOn(aiApi, 'review').mockResolvedValue({
      issues: [
        {
          kind: 'claim-mismatch',
          severity: 'weakness',
          message: 'Cited passage does not establish moderation.',
          suggestion: 'Clarify scope.',
          sources: [{ kind: 'idea', ideaId: 'n-h' }],
        },
        {
          kind: 'judgment',
          severity: 'needs-human-judgment',
          message: 'Confirm whether N=40 meets power target.',
          suggestion: 'Discuss with supervisor.',
          sources: [],
        },
      ],
      model: { id: 'm', label: 'Gemini Smart' },
      allowance: { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
      ownKey: false,
    });

    const { rerender } = render(
      <ReadinessDrawer
        projectId={PROJECT_ID}
        projectTitle="Study"
        open={true}
        onClose={vi.fn()}
        onFocusNode={vi.fn()}
      />,
    );

    await user.click(screen.getByTestId('readiness-ai-run'));
    await waitFor(() => {
      expect(screen.getByTestId('readiness-count-weakness')).toHaveTextContent('1');
    });
    expect(screen.getByTestId('readiness-count-judgment')).toHaveTextContent('1');
    expect(screen.getByText('Cited passage does not establish moderation.')).toBeInTheDocument();
    expect(screen.getByText('Confirm whether N=40 meets power target.')).toBeInTheDocument();

    act(() => setPlan('free'));
    rerender(
      <ReadinessDrawer
        projectId={PROJECT_ID}
        projectTitle="Study"
        open={true}
        onClose={vi.fn()}
        onFocusNode={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('readiness-ai-run')).toBeNull();
    expect(screen.getByTestId('readiness-ai-pro-note')).toBeInTheDocument();
  });
});
