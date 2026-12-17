import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastSurface, clearToasts } from '../../app/Toasts';
import { aiProposalActions, canvasActions, emptyCanvas, useCanvasStore } from '../../data';
import { AiReviewBar } from '../AiReviewBar';

describe('AiReviewBar', () => {
  beforeEach(() => {
    canvasActions.loadCanvas(emptyCanvas());
    aiProposalActions.clear();
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
  });

  it('shows progress, then adds the included suggestions', () => {
    const onAccepted = vi.fn();
    const onCancel = vi.fn();
    render(
      <>
        <AiReviewBar onAccepted={onAccepted} onCancel={onCancel} />
        <ToastSurface />
      </>,
    );
    expect(screen.queryByTestId('ai-review-bar')).toBeNull();

    act(() => aiProposalActions.start({ kind: 'map', anchorId: null }));
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'loading');
    expect(screen.getByTestId('toast-spinner')).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('Mapping the topic');
    fireEvent.click(screen.getByTestId('toast-action'));
    expect(onCancel).toHaveBeenCalled();

    act(() => aiProposalActions.propose({
      kind: 'map',
      anchorId: null,
      ideas: [
        { key: 'a', title: 'A', body: '', type: 'topic', parentKey: null, relation: null, position: { x: 0, y: 0 } },
        { key: 'b', title: 'B', body: '', type: 'finding', parentKey: 'a', relation: null, position: { x: 0, y: 300 } },
      ],
      excluded: ['b'],
      modelLabel: 'Gemini',
    }));
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');
    expect(screen.getByTestId('ai-accept').textContent).toBe('Add 1');
    fireEvent.click(screen.getByTestId('ai-accept'));
    expect(useCanvasStore.getState().canvas.nodes.map((n) => n.title)).toEqual(['A']);
    expect(onAccepted).toHaveBeenCalledWith([useCanvasStore.getState().canvas.nodes[0]!.id]);
    expect(screen.queryByTestId('ai-review-bar')).toBeNull();
  });

  it('shows AI failures as dismissable error toasts instead of a canvas bar', () => {
    render(
      <>
        <AiReviewBar />
        <ToastSurface />
      </>,
    );
    act(() => aiProposalActions.fail('Your plan does not include this AI feature.'));
    expect(screen.queryByTestId('ai-review-bar')).toBeNull();
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    expect(screen.getByTestId('toast')).toHaveTextContent(
      'Your plan does not include this AI feature.',
    );
    fireEvent.click(screen.getByTestId('toast-dismiss'));
    expect(screen.queryByTestId('toast')).toBeNull();
  });
});
