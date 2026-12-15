import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiApi } from '../../ai/api';
import { addNode, badgeIssuesFor, canvasActions, connect, emptyCanvas, useCanvasStore } from '../../data';
import { MethodologyDrawer } from '../MethodologyDrawer';

describe('MethodologyDrawer end-to-end UI flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    canvasActions.loadCanvas(emptyCanvas());
  });

  it('runs intake, accepts/edits candidates node-by-node, surfaces deterministic warnings, applies AI fix, and lists instruments for export', async () => {
    const user = userEvent.setup();

    // Seed an Objective and a nominal Variable on the canvas.
    let seeded = addNode(emptyCanvas(), {
      position: { x: 0, y: 0 },
      type: 'objective',
      title: 'Evaluate async handoff reliability',
    });
    const objId = seeded.nodes[0]!.id;
    seeded = addNode(seeded, {
      position: { x: 0, y: 200 },
      type: 'variable',
      title: 'Shift schedule type',
      fields: { role: 'dependent', measurementLevel: 'nominal' },
    });
    const varId = seeded.nodes[1]!.id;
    // Also add an incompatible Pearson analysis card linked to the nominal Variable!
    seeded = addNode(seeded, {
      position: { x: 300, y: 200 },
      type: 'analysis-technique',
      title: 'Correlation check',
      fields: { family: 'correlation-pearson' },
    });
    const analysisId = seeded.nodes[2]!.id;
    seeded = connect(
      seeded,
      { source: varId, target: analysisId, sourceSide: 'right', targetSide: 'left' },
      'analyzes-with',
    );
    canvasActions.loadCanvas(seeded);

    // Deterministic check fires immediately before any AI call!
    expect(badgeIssuesFor(useCanvasStore.getState().canvas, analysisId).map((i) => i.ruleId)).toContain(
      'methodology-analysis-mismatch',
    );

    vi.spyOn(aiApi, 'explainMethodology').mockResolvedValue({
      model: { id: 'google:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      allowance: { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
      ownKey: false,
      explanation: 'Nominal categories cannot be correlated with Pearson r.',
      alternatives: [
        {
          label: 'Use Chi-square',
          reason: 'Fits categorical comparisons.',
          patch: { nodeId: analysisId, fields: { family: 'chi-square' } },
        },
      ],
    });

    vi.spyOn(aiApi, 'methodology').mockResolvedValue({
      model: { id: 'google:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
      allowance: { used: 2, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
      ownKey: false,
      summary: 'A quantitative cross-sectional survey.',
      selfChecked: true,
      repairedCount: 0,
      nodes: [
        {
          key: 'm_inst',
          type: 'instrument',
          title: 'Handoff Questionnaire',
          body: '',
          fields: { kind: 'questionnaire' },
          rationale: {
            justification: 'Standardised survey captures shift handoffs systematically.',
            ruledOut: [{ option: 'Unstructured diary', reason: 'Hard to compare across shifts.' }],
          },
        },
        {
          key: 'm_item',
          type: 'instrument-item',
          title: 'Was the handoff checklist completed?',
          body: '',
          fields: { responseFormat: 'binary' },
          rationale: {
            justification: 'Directly measures completion against Objective 1.',
            ruledOut: [{ option: 'Free essay', reason: 'Unnecessary burden for binary compliance.' }],
          },
        },
      ],
      edges: [
        { from: 'm_inst', to: 'm_item', relationType: 'contains-item' },
        { from: 'm_item', to: objId, relationType: 'addresses' },
        { from: 'm_item', to: varId, relationType: 'measures' },
      ],
    });

    await act(async () => {
      render(
        <MethodologyDrawer
          open
          aiAvailable
          onClose={vi.fn()}
          onShowNode={vi.fn()}
        />,
      );
    });

    // 1. Explain & fix the deterministic analysis mismatch!
    expect(screen.getByTestId('methodology-issue-methodology-analysis-mismatch')).toBeInTheDocument();
    await user.click(screen.getByTestId('methodology-explain-methodology-analysis-mismatch'));
    expect(await screen.findByTestId('methodology-explanation-methodology-analysis-mismatch')).toHaveTextContent(
      'Nominal categories cannot be correlated',
    );
    await user.click(screen.getByTestId('methodology-apply-alt-0'));
    expect(badgeIssuesFor(useCanvasStore.getState().canvas, analysisId)).toEqual([]);

    // 2. Submit intake diagnostic and accept candidates node-by-node (editing the second one inline).
    await user.type(screen.getByTestId('methodology-constraints'), '6-week window');
    await user.click(screen.getByTestId('methodology-propose-submit'));

    expect(await screen.findByTestId('methodology-self-checked')).toHaveTextContent('Consistency-checked');
    expect(screen.getByTestId('methodology-candidate-m_inst')).toHaveTextContent('Unstructured diary');

    await user.click(screen.getByTestId('methodology-accept-m_inst'));
    await user.click(screen.getByTestId('methodology-edit-toggle-m_item'));
    const titleInput = screen.getByTestId('methodology-edit-title-m_item');
    await user.clear(titleInput);
    await user.type(titleInput, 'Edited: Was the shift checklist completed?');
    await user.click(screen.getByTestId('methodology-accept-m_item'));

    const canvas = useCanvasStore.getState().canvas;
    const placedInst = canvas.nodes.find((n) => n.type === 'instrument')!;
    const placedItem = canvas.nodes.find((n) => n.type === 'instrument-item')!;
    expect(placedInst.provenance).toMatchObject({ origin: 'ai', edited: false });
    expect(placedItem.provenance).toMatchObject({ origin: 'ai', edited: true });

    // Instrument export card now renders with 1 item and Markdown/Word/JSON buttons!
    expect(screen.getByTestId(`instrument-export-card-${placedInst.id}`)).toHaveTextContent('1 item');
    expect(screen.getByTestId(`btn-export-instrument-markdown-${placedInst.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`btn-export-instrument-docx-${placedInst.id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`btn-export-instrument-json-${placedInst.id}`)).toBeInTheDocument();
  });
});
