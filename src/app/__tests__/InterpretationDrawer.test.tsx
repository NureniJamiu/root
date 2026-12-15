import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi } from '../../ai/api';
import { emptyCanvas, researcherProvenance, useCanvasStore } from '../../data';
import type { Canvas, Node, PassageAnchor } from '../../data';
import { libraryActions } from '../../library/useLibraryStore';
import { InterpretationDrawer } from '../InterpretationDrawer';

const PROJECT_ID = '00000000-0000-4000-8000-0000000000i1';
const ENTRY_1 = '11111111-1111-4111-8111-111111111111';
const FINDING_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = '2026-12-15T10:00:00.000Z';

const anchor1: PassageAnchor = {
  libraryEntryId: ENTRY_1,
  version: 1,
  page: 2,
  start: 0,
  end: 34,
  quote: 'Async handoffs cut misses by 18%.',
};

function makeNode(overrides: Partial<Node> & { id: string; type: Node['type']; title: string }): Node {
  return {
    body: '',
    images: [],
    fields: {},
    provenance: researcherProvenance(),
    position: { x: 100, y: 100 },
    collapsed: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('InterpretationDrawer', () => {
  beforeEach(() => {
    useCanvasStore.setState({ canvas: emptyCanvas() });
    libraryActions.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs ai.interpret, displays limitations, opens anchors, accepts comparisons and inline-edited interpretations', async () => {
    const user = userEvent.setup();
    const onOpenAnchor = vi.fn();
    const canvas: Canvas = {
      ...emptyCanvas(),
      title: 'Handoffs',
      nodes: [makeNode({ id: FINDING_1, type: 'finding', title: '15% fewer dropped tasks' })],
      edges: [],
    };
    act(() => {
      useCanvasStore.setState({ canvas });
    });

    vi.spyOn(aiApi, 'interpret').mockResolvedValue({
      projectId: PROJECT_ID,
      findingIds: [FINDING_1],
      summary: 'Your finding aligns with Smith 2024 on async handoff reliability.',
      limitations: ['Small cohort limits subgroup claims.'],
      comparisons: [
        {
          key: 'c1',
          findingId: FINDING_1,
          relation: 'consistent-with',
          libraryEntryId: ENTRY_1,
          citedAnchor: anchor1,
          explanation: 'Both report ~15-18% drop in missed handoffs.',
        },
      ],
      interpretations: [
        {
          key: 'p1',
          title: 'Async checklists improve reliability',
          body: 'Consistent direction across teams.',
          derivedFromFindingIds: [FINDING_1],
          citedAnchors: [anchor1],
          rationale: {
            justification: 'Direct alignment with verified study.',
            ruledOut: [{ option: 'Random drift', reason: 'Sustained over 6 sprints.' }],
          },
        },
      ],
      discardedCount: 0,
      model: { id: 'm', label: 'Gemini Smart' },
      allowance: { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
      ownKey: false,
    });

    render(
      <InterpretationDrawer
        projectId={PROJECT_ID}
        open={true}
        aiAvailable={true}
        onClose={vi.fn()}
        onShowNode={vi.fn()}
        onOpenAnchor={onOpenAnchor}
      />,
    );

    await user.click(screen.getByTestId('interpret-run'));
    await waitFor(() => {
      expect(screen.getByTestId('interpret-summary')).toBeInTheDocument();
    });

    expect(screen.getByTestId('interpret-limitations')).toHaveTextContent(
      'Small cohort limits subgroup claims.',
    );

    await user.click(screen.getByTestId('interpret-anchor-c1'));
    expect(onOpenAnchor).toHaveBeenCalledWith(anchor1);

    await user.click(screen.getByTestId('interpret-accept-comparison-c1'));
    expect(screen.getByTestId('interpret-comparison-c1')).toHaveAttribute('data-status', 'accepted');
    const afterCmp = useCanvasStore.getState().canvas;
    expect(afterCmp.edges.some((e) => e.relationType === 'consistent-with' && e.anchor?.quote === anchor1.quote)).toBe(true);

    await user.click(screen.getByTestId('interpret-edit-proposal-p1'));
    const titleInput = screen.getByTestId('interpret-edit-title-p1');
    await user.clear(titleInput);
    await user.type(titleInput, 'Refined handoff interpretation');
    await user.click(screen.getByTestId('interpret-accept-proposal-p1'));

    const afterProp = useCanvasStore.getState().canvas;
    const interpNode = afterProp.nodes.find((n) => n.type === 'interpretation')!;
    expect(interpNode.title).toBe('Refined handoff interpretation');
    expect(interpNode.provenance).toMatchObject({ origin: 'ai', edited: true });
    expect(afterProp.edges.some((e) => e.relationType === 'derived-from' && e.source === interpNode.id && e.target === FINDING_1)).toBe(true);
  });
});
