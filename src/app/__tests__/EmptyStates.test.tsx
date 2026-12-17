import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StartFromTopic } from '../../ai/StartFromTopic';
import type { DocumentSummary } from '../../lib/documents-api';
import { StartPage } from '../DocumentPane';
import { EmptyCanvasHint } from '../EmptyCanvasHint';

const DOC: DocumentSummary = {
  id: 'doc-1',
  projectId: 'project-1',
  title: 'Literature review',
  wordCount: 420,
  revision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

function startPageProps(overrides: Partial<Parameters<typeof StartPage>[0]> = {}) {
  const props: Parameters<typeof StartPage>[0] = {
    documents: [],
    isOpening: false,
    onOpen: vi.fn(),
    onCreate: vi.fn(),
    selectedIdeaTitle: null,
    onDraftFromSelected: vi.fn(),
    selectedCount: 0,
    onDraftFromSelection: undefined,
    onDraftWithAiFromSelection: undefined,
    onDraftWithAiFromSelected: undefined,
    isDraftingWithAi: false,
    ...overrides,
  };
  return props;
}

afterEach(() => {
  cleanup();
});

describe('friendly empty states', () => {
  it('shows a lightweight hint and learning link on a blank canvas', () => {
    render(<EmptyCanvasHint />);

    const hint = screen.getByTestId('empty-canvas-hint');
    expect(hint).toHaveTextContent('Double-click anywhere to add your first idea');
    expect(hint).toHaveTextContent('+ Add Idea');
    expect(screen.getByTestId('empty-canvas-learn')).toHaveAttribute('href', '/learn');
    // It stays an empty canvas: no prompt card affordance.
    expect(screen.queryByTestId('empty-canvas-affordance')).not.toBeInTheDocument();
  });

  it('offers topic mapping and a learning link when AI starts a new project', () => {
    const onMapTopic = vi.fn();
    render(<StartFromTopic onMapTopic={onMapTopic} />);

    fireEvent.change(screen.getByTestId('ai-start-input'), { target: { value: '  Urban transport  ' } });
    fireEvent.click(screen.getByTestId('ai-start-submit'));

    expect(onMapTopic).toHaveBeenCalledWith('Urban transport');
    expect(screen.getByTestId('ai-start-learn')).toHaveAttribute('href', '/learn');
  });

  it('lets the topic card be dismissed with its close button', () => {
    render(<StartFromTopic onMapTopic={vi.fn()} />);

    expect(screen.getByTestId('ai-start-from-topic')).toBeInTheDocument();
    expect(screen.getByTestId('ai-start-dismiss')).toHaveAttribute('aria-label', 'Dismiss start from a topic');
    fireEvent.click(screen.getByTestId('ai-start-dismiss'));
    expect(screen.queryByTestId('ai-start-from-topic')).not.toBeInTheDocument();
  });

  it('guides an empty document start page towards templates, canvas drafts, and learning', () => {
    const props = startPageProps();
    render(<StartPage {...props} />);

    expect(screen.getByTestId('doc-start')).toBeInTheDocument();
    expect(screen.getByTestId('doc-start-empty-hint')).toHaveTextContent('No documents yet.');
    expect(screen.getByTestId('doc-start-learn')).toHaveAttribute('href', '/learn');
    expect(screen.getByTestId('doc-template-blank')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('doc-template-blank'));
    expect(props.onCreate).toHaveBeenCalledWith(null, expect.any(Object), expect.any(Object));

    fireEvent.click(screen.getByTestId('doc-template-dissertation'));
    expect(props.onCreate).toHaveBeenCalledWith(
      expect.stringContaining('dissertation'),
      expect.any(Object),
      expect.any(Object),
    );
  });

  it('keeps existing documents and canvas draft actions one click away', () => {
    const props = startPageProps({
      documents: [DOC],
      selectedIdeaTitle: 'Remote work',
      selectedCount: 1,
    });
    render(<StartPage {...props} />);

    expect(screen.queryByTestId('doc-start-empty-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('doc-start-open-doc-1')).toHaveTextContent('Literature review');
    fireEvent.click(screen.getByTestId('doc-start-open-doc-1'));
    expect(props.onOpen).toHaveBeenCalledWith('doc-1');

    fireEvent.click(screen.getByTestId('btn-start-draft-from-selected'));
    expect(props.onDraftFromSelected).toHaveBeenCalledTimes(1);
  });
});
