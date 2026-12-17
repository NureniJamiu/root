import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({
  pathname: '/learn',
  navigate: vi.fn(),
}));

vi.mock('../../../routing', () => ({
  useRouter: () => ({
    pathname: router.pathname,
    currentRoute: router.pathname,
    navigate: router.navigate,
  }),
}));

import { markLessonComplete, recordLastLesson, resetLearnProgress } from '../../../learn/progress';
import { AcademyPage } from '../AcademyPage';
import { LessonPage } from '../LessonPage';

let scrollToSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetLearnProgress();
  router.pathname = '/learn';
  router.navigate.mockReset();
  scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  window.history.replaceState({}, '', '/learn');
});

afterEach(() => {
  scrollToSpy.mockRestore();
  cleanup();
});

describe('AcademyPage', () => {
  it('shows the catalog, track cards and every lesson', () => {
    render(<AcademyPage />);

    expect(screen.getByRole('heading', { level: 1, name: 'Learn Root by doing research.' })).toBeInTheDocument();
    expect(screen.getByTestId('track-foundations')).toBeInTheDocument();
    expect(screen.getByTestId('track-capstone')).toBeInTheDocument();
    expect(screen.getByTestId('academy-continue')).toHaveTextContent('How Root thinks about research');
    expect(screen.getByTestId('lesson-link-capstone/write-and-submit')).toBeInTheDocument();
    // The header and footer both link back to the academy's public shell.
    expect(screen.getAllByRole('link', { name: 'ACADEMY' }).length).toBeGreaterThan(0);
  });

  it('searches lessons and filters by track', () => {
    render(<AcademyPage />);

    fireEvent.change(screen.getByTestId('academy-search'), { target: { value: 'citations' } });
    expect(screen.getByTestId('academy-result-count')).toHaveTextContent(/lesson/);
    expect(screen.getByTestId('lesson-link-writing/editor-and-citations')).toBeInTheDocument();
    expect(screen.queryByTestId('track-foundations')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('academy-clear-filters'));
    expect(screen.getByTestId('track-foundations')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('academy-filter-ai'));
    expect(screen.getByTestId('track-ai')).toBeInTheDocument();
    expect(screen.queryByTestId('track-canvas')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('academy-search'), { target: { value: 'zzzz-no-match' } });
    expect(screen.getByText('No lessons match that search.')).toBeInTheDocument();
  });

  it('shows progress from storage, continues the last lesson and resets progress', () => {
    const doneId = 'foundations/how-root-works';
    markLessonComplete(doneId, true);
    recordLastLesson(doneId);
    render(<AcademyPage />);

    expect(screen.getByTestId('academy-continue')).toHaveTextContent('Create an account and start your first project');
    const foundations = screen.getByTestId('track-foundations');
    expect(within(foundations).getByText('1/4')).toBeInTheDocument();
    expect(within(foundations).getByTestId(`lesson-link-${doneId}`)).toHaveTextContent('Completed');
    expect(screen.getByRole('progressbar', { name: 'Academy progress' })).toHaveAttribute(
      'aria-valuenow',
      '1',
    );

    fireEvent.click(screen.getByTestId('academy-continue'));
    expect(router.navigate).toHaveBeenCalledWith('/learn/foundations/account-and-first-project');

    fireEvent.click(screen.getByTestId('academy-reset-progress'));
    fireEvent.click(screen.getByTestId('academy-reset-confirm'));
    expect(within(foundations).getByText('0/4')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Academy progress' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    );
  });
});

describe('LessonPage', () => {
  it('renders a lesson with objectives, blocks, placeholders and navigation', () => {
    router.pathname = '/learn/foundations/how-root-works';
    render(<LessonPage />);

    expect(screen.getByRole('heading', { level: 1, name: 'How Root thinks about research' })).toBeInTheDocument();
    expect(screen.getByText('What you will learn')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'The eight research stages' })).toBeInTheDocument();
    expect(screen.getByTestId('media-how-root-workbench')).toBeInTheDocument();
    expect(screen.getByTestId('media-how-root-workbench')).toHaveTextContent('Screenshot placeholder');
    expect(screen.getByTestId('callout-note')).toHaveTextContent('The one-sentence version');
    expect(screen.getByTestId('callout-tip')).toHaveTextContent('Where am I?');
    expect(screen.getByTestId('lesson-prev')).toHaveTextContent('Back to all tracks');
    expect(screen.getByTestId('lesson-next')).toHaveTextContent('Create an account and start your first project');

    expect(JSON.parse(window.localStorage.getItem('root.academy.progress.v1') ?? '{}').lastLessonId).toBe(
      'foundations/how-root-works',
    );
  });

  it('marks a lesson complete and writes progress', () => {
    router.pathname = '/learn/canvas/connectors';
    render(<LessonPage />);

    const toggle = screen.getByTestId('lesson-complete-toggle');
    expect(toggle).toHaveTextContent('Mark lesson complete');
    fireEvent.click(toggle);
    expect(toggle).toHaveTextContent('Completed');
    expect(
      JSON.parse(window.localStorage.getItem('root.academy.progress.v1') ?? '{}').completed,
    ).toContain('canvas/connectors');

    fireEvent.click(toggle);
    expect(
      JSON.parse(window.localStorage.getItem('root.academy.progress.v1') ?? '{}').completed,
    ).not.toContain('canvas/connectors');
  });

  it('navigates to the next lesson and uses the table of contents', () => {
    router.pathname = '/learn/foundations/how-root-works';
    render(<LessonPage />);

    fireEvent.click(screen.getByTestId('lesson-next'));
    expect(router.navigate).toHaveBeenCalledWith('/learn/foundations/account-and-first-project');

    const scrollIntoView = vi.fn();
    const section = document.getElementById('section-three-surfaces');
    expect(section).not.toBeNull();
    section!.scrollIntoView = scrollIntoView;
    fireEvent.click(screen.getByRole('button', { name: 'Three surfaces, one project' }));
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('shows a friendly not-found page for an unknown lesson', () => {
    router.pathname = '/learn/canvas/not-a-lesson';
    render(<LessonPage />);
    expect(screen.getByRole('heading', { name: 'We could not find that lesson.' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Back to the academy/ }));
    expect(router.navigate).toHaveBeenCalledWith('/learn');
  });
});
