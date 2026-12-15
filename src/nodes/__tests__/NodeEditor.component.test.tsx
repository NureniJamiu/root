/**
 * Component tests for `NodeEditor` (task 11.2).
 *
 * Requirements exercised: 4.2, 4.3, 4.6, 4.7.
 *
 * Test strategy:
 *   - Seed the store with a canvas containing one root node.
 *   - Render `<NodeEditor nodeId={nodeId} onClose={vi.fn()} />`.
 *   - Assert observable state changes via `useCanvasStore.getState()` and
 *     DOM queries.
 *
 * The store is a module-level Zustand singleton; `beforeEach` resets it to
 * a clean slate so tests are fully isolated.
 */

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { addNode, emptyCanvas } from '../../data/mutators';
import { canvasActions, useCanvasStore } from '../../data/store';
import type { CanvasState } from '../../data/store';
import { NodeEditor } from '../NodeEditor';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Build a clean `CanvasState` with a single root node so the editor has a
 * real node to bind to. Returns both the state and the root node's id so
 * tests don't have to fish it out themselves.
 */
function stateWithOneNode(): { state: CanvasState; nodeId: string } {
  const base = emptyCanvas();
  const canvas = addNode(base, { position: { x: 0, y: 0 } });
  const nodeId = canvas.nodes[0]!.id;
  const state: CanvasState = {
    canvas,
    selection: { nodeId: null, edgeId: null },
    multiSelectedIds: [],
    editor: { openNodeId: nodeId },
    deletePrompt: { nodeId: null },
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  return { state, nodeId };
}

/* -------------------------------------------------------------------------- */
/* Suite                                                                      */
/* -------------------------------------------------------------------------- */

describe('NodeEditor — component', () => {
  // Shared nodeId extracted from beforeEach so tests use the same id
  // that seeds the store (fixes the double-UUID bug where a second
  // stateWithOneNode() call produced a different random id).
  let nodeId: string;

  beforeEach(() => {
    // Reset the module-level singleton before each test and capture
    // the node id so every test references the same node.
    const result = stateWithOneNode();
    nodeId = result.nodeId;
    useCanvasStore.setState(result.state);
  });

  /* ---------------------------------------------------------------------- */
  /* R4.2 — title input dispatches updateNode({title})                       */
  /* ---------------------------------------------------------------------- */

  it('typing in the title input updates the node title in the store (R4.2)', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    const titleInput = screen.getByTestId('node-editor-title');

    // Clear the current value and type a new title.
    await user.clear(titleInput);
    await user.type(titleInput, 'My new title');

    // Nothing is written until Save.
    expect(useCanvasStore.getState().canvas.nodes[0]!.title).toBe('');
    await user.click(screen.getByTestId('node-editor-save'));

    const node = useCanvasStore.getState().canvas.nodes[0]!;
    expect(node.title).toBe('My new title');
    expect(onClose).toHaveBeenCalledOnce();
  });

  /* ---------------------------------------------------------------------- */
  /* R4.3 — body counter is normal when body length < 19800                  */
  /* ---------------------------------------------------------------------- */

  it('body counter shows {length}/20000 in normal color when body is short (R4.3)', async () => {
    const onClose = vi.fn();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    const counter = screen.getByTestId('node-editor-body-counter');

    // Fresh node has empty body → counter should read "0/20000".
    expect(counter.textContent).toBe('0/20000');

    // Normal state: color must NOT be the warning red.
    const color = (counter as HTMLElement).style.color;
    expect(color).not.toBe('var(--color-semantic-question)');
  });

  /* ---------------------------------------------------------------------- */
  /* R4.3 — body counter turns red in the last 200 characters of headroom    */
  /* ---------------------------------------------------------------------- */

  it('body counter turns red when body length exceeds 19800 chars (R4.3)', async () => {
    const onClose = vi.fn();

    // Seed the node with a 19 900-character body via the action (typing
    // 19 900 characters in userEvent would be prohibitively slow).
    act(() => {
      canvasActions.updateNode(nodeId, { body: 'A'.repeat(19_900) });
    });

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    const counter = screen.getByTestId('node-editor-body-counter');

    expect(counter.textContent).toBe('19900/20000');

    // Warning state: counter color must be the question (warning) accent,
    // given as its theme token so it follows light and dark.
    const color = (counter as HTMLElement).style.color;
    const isWarnColor = color === 'var(--color-semantic-question)';
    expect(isWarnColor).toBe(true);
  });

  /* ---------------------------------------------------------------------- */
  /* R4.6 — type buttons update the node type via updateNode({type})         */
  /* ---------------------------------------------------------------------- */

  it('clicking the "finding" type button sets node.type to "finding" (R4.6)', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    const findingButton = screen.getByTestId('node-editor-type-finding');
    await user.click(findingButton);
    await user.click(screen.getByTestId('node-editor-save'));

    const node = useCanvasStore.getState().canvas.nodes[0]!;
    expect(node.type).toBe('finding');
  });

  /* ---------------------------------------------------------------------- */
  /* R4.7 — Esc key closes the editor                                         */
  /* ---------------------------------------------------------------------- */

  it('pressing Escape closes the editor (sets editor.openNodeId to null) (R4.7)', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    // Confirm the editor is open.
    expect(screen.getByTestId('node-editor')).toBeInTheDocument();

    // Fire Esc — the editor listens on the window, so it triggers
    // regardless of which element has focus.
    await user.keyboard('{Escape}');

    // After Esc, closeEditor() should have run and cleared openNodeId.
    expect(useCanvasStore.getState().editor.openNodeId).toBe(null);

    // The onClose callback passed as a prop should also have been called.
    expect(onClose).toHaveBeenCalledOnce();
  });

  /* ---------------------------------------------------------------------- */
  /* Save / Cancel                                                           */
  /* ---------------------------------------------------------------------- */

  it('Cancel discards the draft and leaves the node as it was', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    await user.type(screen.getByTestId('node-editor-title'), 'Throwaway');
    await user.click(screen.getByTestId('node-editor-type-question'));
    await user.click(screen.getByTestId('node-editor-cancel'));

    const node = useCanvasStore.getState().canvas.nodes[0]!;
    expect(node.title).toBe('');
    expect(node.type).not.toBe('question');
    expect(useCanvasStore.getState().editor.openNodeId).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Enter in the title saves', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={onClose} />);
    });

    await user.type(screen.getByTestId('node-editor-title'), 'Quick title{Enter}');

    expect(useCanvasStore.getState().canvas.nodes[0]!.title).toBe('Quick title');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('Cancel on a just-added idea removes it again', async () => {
    canvasActions.loadCanvas(emptyCanvas());
    act(() => {
      canvasActions.addNode({ x: 0, y: 0 });
    });
    const newId = useCanvasStore.getState().editor.openNodeId!;
    expect(useCanvasStore.getState().editor.isNew).toBe(true);

    const onClose = vi.fn();
    const user = userEvent.setup();
    await act(async () => {
      render(<NodeEditor nodeId={newId} onClose={onClose} />);
    });

    await user.click(screen.getByTestId('node-editor-cancel'));

    expect(useCanvasStore.getState().canvas.nodes).toHaveLength(0);
    expect(useCanvasStore.getState().editor.openNodeId).toBeNull();
  });

  /* ---------------------------------------------------------------------- */
  /* M0 S4 — grouped type picker and registry-generated fields              */
  /* ---------------------------------------------------------------------- */

  it('groups the type picker by family, general first', async () => {
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });
    const general = screen.getByTestId('node-editor-type-family-general');
    const framing = screen.getByTestId('node-editor-type-family-framing');
    expect(general).toHaveAccessibleName('General');
    expect(framing).toHaveAccessibleName('Problem framing');
    expect(general.compareDocumentPosition(framing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const t of ['topic', 'finding', 'question', 'conclusion']) {
      expect(general).toContainElement(screen.getByTestId(`node-editor-type-${t}`));
    }
    for (const t of ['problem', 'objective', 'research-question', 'hypothesis', 'variable']) {
      expect(framing).toContainElement(screen.getByTestId(`node-editor-type-${t}`));
    }
    expect(screen.getByTestId('node-editor-type-research-question')).toHaveTextContent('Research question');
  });

  it('shows no field editor for a type without fields', async () => {
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });
    expect(screen.queryByTestId('node-editor-fields')).toBeNull();
  });

  it("shows the picked type's fields and saves the chosen values", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });
    await user.click(screen.getByTestId('node-editor-type-variable'));
    const role = screen.getByTestId('node-editor-field-role');
    const level = screen.getByTestId('node-editor-field-measurementLevel');
    expect(screen.getByText('Measurement level')).toBeInTheDocument();
    expect(role).toHaveValue('');
    await user.selectOptions(role, 'independent');
    await user.selectOptions(level, 'interval');
    await user.click(screen.getByTestId('node-editor-save'));
    const node = useCanvasStore.getState().canvas.nodes[0]!;
    expect(node.type).toBe('variable');
    expect(node.fields).toEqual({ role: 'independent', measurementLevel: 'interval' });
  });

  it('keeps a field value while trying other types, and saves only what the saved type defines', async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });
    await user.click(screen.getByTestId('node-editor-type-objective'));
    await user.selectOptions(screen.getByTestId('node-editor-field-scope'), 'specific');
    await user.click(screen.getByTestId('node-editor-type-hypothesis'));
    expect(screen.queryByTestId('node-editor-field-scope')).toBeNull();
    expect(screen.getByTestId('node-editor-field-form')).toBeInTheDocument();
    await user.click(screen.getByTestId('node-editor-type-objective'));
    expect(screen.getByTestId('node-editor-field-scope')).toHaveValue('specific');
    await user.click(screen.getByTestId('node-editor-type-research-question'));
    await user.click(screen.getByTestId('node-editor-save'));
    const node = useCanvasStore.getState().canvas.nodes[0]!;
    expect(node.type).toBe('research-question');
    expect(node.fields).toEqual({});
  });

  it('clearing a field back to "Not specified" removes it', async () => {
    const user = userEvent.setup();
    act(() => {
      canvasActions.saveNodeEdits(nodeId, { title: '', body: '', type: 'objective', fields: { scope: 'general' }, images: [] });
      canvasActions.openEditor(nodeId);
    });
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });
    const scope = screen.getByTestId('node-editor-field-scope');
    expect(scope).toHaveValue('general');
    await user.selectOptions(scope, '');
    await user.click(screen.getByTestId('node-editor-save'));
    expect(useCanvasStore.getState().canvas.nodes[0]!.fields).toEqual({});
  });

  it('edits string, boolean and string-list fields on methodology types and renders AI rationale', async () => {
    const user = userEvent.setup();
    act(() => {
      canvasActions.loadCanvas({
        ...useCanvasStore.getState().canvas,
        nodes: useCanvasStore.getState().canvas.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                type: 'instrument-item',
                provenance: {
                  origin: 'ai',
                  ai: {
                    feature: 'ai.methodology',
                    model: 'Claude Sonnet',
                    acceptedAt: '2026-12-09T12:00:00.000Z',
                    rationale: {
                      justification: 'Likert item captures perceived usefulness on an ordinal scale.',
                      ruledOut: [{ option: 'Binary yes/no', reason: 'Loses variance needed for rank correlation.' }],
                    },
                  },
                  edited: false,
                },
              }
            : n,
        ),
      });
      canvasActions.openEditor(nodeId);
    });
    await act(async () => {
      render(<NodeEditor nodeId={nodeId} onClose={vi.fn()} />);
    });

    expect(screen.getByTestId('node-editor-rationale')).toHaveTextContent('Likert item captures perceived usefulness');
    expect(screen.getByTestId('node-editor-rationale')).toHaveTextContent('Binary yes/no');

    await user.selectOptions(screen.getByTestId('node-editor-field-responseFormat'), 'likert');
    await user.selectOptions(screen.getByTestId('node-editor-field-required'), 'true');
    await user.type(screen.getByTestId('node-editor-field-options'), 'Strongly disagree\nAgree');
    await user.click(screen.getByTestId('node-editor-save'));

    const saved = useCanvasStore.getState().canvas.nodes[0]!;
    expect(saved.fields).toEqual({
      responseFormat: 'likert',
      required: true,
      options: ['Strongly disagree', 'Agree'],
    });
    expect(saved.provenance.edited).toBe(true);
  });
});
