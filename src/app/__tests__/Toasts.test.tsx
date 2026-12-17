import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { emitSaveError } from '../../persistence';
import {
  ToastSurface,
  clearToasts,
  dismissToast,
  showError,
  showInfo,
  showLoading,
  showNotice,
  showProcessing,
  showSuccess,
  showWarning,
  updateToast,
  type ToastId,
} from '../Toasts';

function autoDismissLatestToast(): void {
  const bar = document.querySelector('.Toastify__toast:last-child .Toastify__progress-bar--animated');
  if (!bar) throw new Error('Expected an auto-dismissing toast progress bar');
  fireEvent.animationEnd(bar);
}

describe('Typed toast system', () => {
  beforeEach(() => {
    clearToasts();
  });

  afterEach(() => {
    act(() => clearToasts());
    vi.useRealTimers();
  });

  it('renders each kind with its own role, accent hook, and state marker', () => {
    render(<ToastSurface />);

    const expectKind = (
      kind: string,
      show: () => void,
      role: 'status' | 'alert',
      spinner: boolean,
    ): void => {
      act(() => {
        show();
      });
      const toast = screen.getByTestId('toast');
      expect(toast).toHaveAttribute('data-kind', kind);
      expect(toast).toHaveAttribute('role', role);
      if (spinner) {
        expect(screen.getByTestId('toast-spinner')).toBeInTheDocument();
      } else {
        expect(screen.queryByTestId('toast-spinner')).toBeNull();
      }
      act(() => {
        clearToasts();
      });
    };

    expectKind('loading', () => showLoading('Loading something'), 'status', true);
    expectKind('processing', () => showProcessing('Processing something'), 'status', true);
    expectKind('success', () => showSuccess('It worked'), 'status', false);
    expectKind('warning', () => showWarning('Check this'), 'status', false);
    expectKind('error', () => showError('It failed'), 'alert', false);
    expectKind('info', () => showInfo('For your information'), 'status', false);
  });

  it('keeps loading/processing toasts up with a spinner until updated or dismissed', () => {
    vi.useFakeTimers();
    render(<ToastSurface />);

    act(() => {
      showLoading('Uploading PDF…', { key: 'upload' });
    });
    expect(screen.getByTestId('toast-spinner')).toBeInTheDocument();
    expect(screen.getByTestId('toast')).toHaveTextContent('Uploading PDF…');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId('toast')).toHaveTextContent('Uploading PDF…');

    act(() => {
      showSuccess('PDF added to your library.', { key: 'upload' });
    });
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');
    expect(screen.queryByTestId('toast-spinner')).toBeNull();
    expect(screen.getByTestId('toast')).toHaveTextContent('PDF added to your library.');

    autoDismissLatestToast();
    expect(screen.queryByTestId('toast')).toBeNull();

    let processingId: ToastId = 0;
    act(() => {
      processingId = showProcessing('Processing source…', { key: 'process' });
    });
    expect(screen.getByTestId('toast-spinner')).toBeInTheDocument();
    act(() => {
      dismissToast(processingId);
    });
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('keyed updates replace stale actions and sticky flags from the previous state', () => {
    vi.useFakeTimers();
    render(<ToastSurface />);

    act(() => {
      showError('Retry me', {
        key: 'kind-progress',
        retry: () => {},
        action: { label: 'Open', onClick: () => {} },
      });
    });
    expect(screen.getByTestId('toast-retry')).toBeInTheDocument();
    expect(screen.getByTestId('toast-action')).toHaveTextContent('Open');

    act(() => {
      showSuccess('Done now', { key: 'kind-progress' });
    });
    expect(screen.queryByTestId('toast-retry')).toBeNull();
    expect(screen.queryByTestId('toast-action')).toBeNull();
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');

    autoDismissLatestToast();
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('runs retry actions and clears actions on updateToast', () => {
    const retry = vi.fn();
    const action = vi.fn();
    render(<ToastSurface />);

    let id: ToastId = 0;
    act(() => {
      id = showError('Could not save', { retry });
    });
    fireEvent.click(screen.getByTestId('toast-retry'));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toast')).toBeNull();

    act(() => {
      showWarning('Maybe later', { action: { label: 'Open', onClick: action } });
    });
    fireEvent.click(screen.getByTestId('toast-action'));
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toast')).toBeNull();

    act(() => {
      id = showLoading('Working…');
    });
    act(() => {
      expect(
        updateToast(id, { kind: 'success', message: 'Finished', persistent: false }),
      ).toBe(true);
    });
    expect(screen.getByTestId('toast')).toHaveTextContent('Finished');
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'success');
  });

  it('keeps showNotice back-compat with a neutral info toast that expires', () => {
    vi.useFakeTimers();
    render(<ToastSurface />);
    act(() => {
      showNotice('Just so you know');
    });
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'info');
    expect(screen.getByTestId('toast')).toHaveTextContent('Just so you know');
    autoDismissLatestToast();
    expect(screen.queryByTestId('toast')).toBeNull();
  });
});

describe('save-error toast', () => {
  afterEach(() => {
    act(() => clearToasts());
    vi.useRealTimers();
  });

  it('offers a reload when saving cannot work until the page reloads, and stays up', () => {
    vi.useFakeTimers();
    render(<ToastSurface />);
    act(() => emitSaveError({ message: 'Reload the page to continue.', reload: true }));
    expect(screen.getByTestId('toast')).toHaveTextContent('Not saved: Reload the page to continue.');
    expect(screen.getByTestId('toast')).toHaveAttribute('data-kind', 'error');
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByTestId('toast-reload')).toHaveTextContent('Reload');
    fireEvent.click(screen.getByTestId('toast-dismiss'));
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('shows other save errors without a reload button, and lets them expire', () => {
    vi.useFakeTimers();
    render(<ToastSurface />);
    act(() => emitSaveError({ message: 'Could not reach the server' }));
    expect(screen.getByTestId('toast')).toHaveTextContent('Not saved: Could not reach the server');
    expect(screen.queryByTestId('toast-reload')).toBeNull();
    autoDismissLatestToast();
    expect(screen.queryByTestId('toast')).toBeNull();
  });
});
