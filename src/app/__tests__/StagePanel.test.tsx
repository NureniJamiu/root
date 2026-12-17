import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addNode, emptyCanvas } from '../../data/mutators';
import { useCanvasStore } from '../../data/store';
import { libraryActions } from '../../library/useLibraryStore';
import { StagePanel } from '../StagePanel';

function renderPanel(overrides: Partial<Parameters<typeof StagePanel>[0]> = {}) {
  const props: Parameters<typeof StagePanel>[0] = {
    focus: 'problem',
    onFocus: vi.fn(),
    onAdd: vi.fn(),
    onShow: vi.fn(),
    onWrite: vi.fn(),
    onRerunIntake: vi.fn(),
    ...overrides,
  };
  return { ...render(<StagePanel {...props} />), props };
}

describe('StagePanel', () => {
  beforeEach(() => {
    useCanvasStore.setState({ canvas: emptyCanvas() });
    libraryActions.reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows every stage with its progress and the current stage next steps', () => {
    const canvas = addNode(emptyCanvas(), { position: { x: 0, y: 0 }, type: 'topic' });
    useCanvasStore.setState({ canvas });
    renderPanel({ focus: 'problem' });

    expect(screen.getByTestId('stage-panel')).toHaveAttribute('aria-label', 'Research stages');
    expect(screen.getByTestId('stage-topic')).toHaveAttribute('data-state', 'in-progress');
    expect(screen.getByTestId('stage-problem')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('stage-documentation')).toHaveAttribute('data-state', 'not-started');
    expect(screen.getByTestId('next-steps')).toHaveTextContent('Next steps · Problem');
    expect(screen.getByTestId('next-step-add-objective')).toHaveTextContent(
      'State what the research sets out to achieve.',
    );
  });

  it('focuses stages, runs next-step actions, and reopens the starting point', () => {
    const { props } = renderPanel({ focus: 'problem' });

    fireEvent.click(screen.getByTestId('stage-literature'));
    expect(props.onFocus).toHaveBeenCalledWith('literature');

    fireEvent.click(screen.getByTestId('stage-all'));
    expect(props.onFocus).toHaveBeenCalledWith(null);

    fireEvent.click(screen.getByTestId('stage-rerun-intake'));
    expect(props.onRerunIntake).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('next-step-add-objective-action'));
    expect(props.onAdd).toHaveBeenCalledWith('objective');
  });

  it('collapses to a compact button and reopens', () => {
    renderPanel({ focus: 'problem' });

    fireEvent.click(screen.getByTestId('stage-panel-hide'));
    expect(screen.queryByTestId('stage-panel')).not.toBeInTheDocument();
    const openButton = screen.getByTestId('stage-panel-open');
    expect(openButton).toHaveTextContent('Stages · Problem');

    fireEvent.click(openButton);
    expect(screen.getByTestId('stage-panel')).toBeInTheDocument();
  });

  it('offers methodology and interpretation actions when those stages are in focus', () => {
    const onMethodologyIntake = vi.fn();
    const onOpenInterpretation = vi.fn();
    const { rerender, props } = renderPanel({
      focus: 'methodology',
      onMethodologyIntake,
      onOpenInterpretation,
    });

    fireEvent.click(screen.getByTestId('stage-methodology-intake'));
    expect(onMethodologyIntake).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('next-step-run-methodology-intake-action'));
    expect(onMethodologyIntake).toHaveBeenCalledTimes(2);

    const withFinding = addNode(emptyCanvas(), { position: { x: 0, y: 0 }, type: 'finding' });
    act(() => {
      useCanvasStore.setState({ canvas: withFinding });
    });
    rerender(<StagePanel {...props} focus="interpretation" />);

    fireEvent.click(screen.getByTestId('stage-interpretation-compare'));
    expect(onOpenInterpretation).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('next-step-run-interpretation-compare-action'));
    expect(onOpenInterpretation).toHaveBeenCalledTimes(2);
  });

  it('runs the write action for the documentation stage', () => {
    const { props } = renderPanel({ focus: 'documentation' });

    expect(screen.getByTestId('next-step-later-documentation')).toHaveTextContent(
      'Draft your document from the canvas in Write view.',
    );
    fireEvent.click(screen.getByTestId('next-step-later-documentation-action'));
    expect(props.onWrite).toHaveBeenCalledTimes(1);
  });
});
