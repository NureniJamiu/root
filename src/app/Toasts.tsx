import { useEffect } from 'react';
import {
  ToastContainer,
  toast as reactToast,
  type ToastOptions as ReactToastOptions,
  type TypeOptions,
  type UpdateOptions,
} from 'react-toastify/unstyled';

import { onSaveError as onStoreSaveError } from '../data';
import { onLoadError, onSaveError as onPersistenceSaveError } from '../persistence';

export type ToastKind = 'loading' | 'processing' | 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastOptions {
  /** Visual tone and role of the toast. Defaults to `info`. */
  readonly kind?: ToastKind;
  /** Keep the toast until dismissed or updated. Loading toasts are always persistent. */
  readonly persistent?: boolean;
  /** Offer a Reload button; keeps the toast up until dismissed or reloaded. */
  readonly reload?: boolean;
  /** Offer a Retry button; keeps the toast up until dismissed or retried. */
  readonly retry?: () => void;
  /** Optional custom action button. */
  readonly action?: ToastAction;
  /** Stable key used to update a toast in place (for progress → result flows). */
  readonly key?: string;
  /** Override how long a non-sticky toast stays up. */
  readonly durationMs?: number;
}

export interface ToastUpdate {
  readonly message?: string;
  readonly kind?: ToastKind;
  readonly persistent?: boolean;
  readonly reload?: boolean;
  readonly retry?: () => void;
  readonly action?: ToastAction;
  readonly durationMs?: number;
}

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly kind: ToastKind;
  readonly key?: string;
  readonly persistent?: boolean;
  readonly reload?: boolean;
  readonly retry?: () => void;
  readonly action?: ToastAction;
}

let toastCounter = 0;
const toasts = new Map<number, Toast>();
const keyToId = new Map<string, number>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** How long (ms) before a non-sticky toast auto-dismisses. */
const TOAST_LIFETIME_MS = 4_000;

reactToast.onChange((item) => {
  if (item.status === 'removed' && typeof item.id === 'number') {
    removeLocalToast(item.id);
  }
});

function removeLocalToast(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  const toast = toasts.get(id);
  toasts.delete(id);
  if (toast?.key !== undefined && keyToId.get(toast.key) === id) {
    keyToId.delete(toast.key);
  }
}

function isSticky(toast: Toast): boolean {
  return (
    toast.kind === 'loading' ||
    toast.kind === 'processing' ||
    toast.persistent === true ||
    toast.reload === true ||
    toast.retry !== undefined ||
    toast.action !== undefined
  );
}

function isProgressToast(kind: ToastKind): boolean {
  return kind === 'loading' || kind === 'processing';
}

function scheduleDismiss(id: number, durationMs: number = TOAST_LIFETIME_MS): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
  }
  const toast = toasts.get(id);
  if (!toast || isSticky(toast)) return;
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      dismissToast(id);
    }, durationMs),
  );
}

/** Remove every toast (for tests and sign-out). */
export function clearToasts(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  toasts.clear();
  keyToId.clear();
  reactToast.dismiss();
  reactToast.clearWaitingQueue();
}

/** Dismiss one toast by id. */
export function dismissToast(id: number): void {
  removeLocalToast(id);
  reactToast.dismiss(id);
}

const TYPE_BY_KIND: Record<ToastKind, TypeOptions> = {
  loading: 'info',
  processing: 'info',
  info: 'info',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

const TONE_TOKEN: Record<ToastKind, string> = {
  loading: 'topic',
  processing: 'topic',
  info: 'topic',
  success: 'finding',
  warning: 'evidence',
  error: 'question',
};

// react-toastify debounces updates by 100ms by default. Keyed progress → result
// updates and imperative updates should replace the toast immediately instead.
const IMMEDIATE_UPDATE = { delay: undefined } as unknown as UpdateOptions;

function reactToastOptions(toast: Toast, durationMs?: number): ReactToastOptions {
  return {
    toastId: toast.id,
    type: TYPE_BY_KIND[toast.kind],
    autoClose: isSticky(toast) ? false : (durationMs ?? TOAST_LIFETIME_MS),
    isLoading: isProgressToast(toast.kind),
    closeButton: false,
    customProgressBar: true,
    closeOnClick: false,
    draggable: false,
    pauseOnHover: false,
    pauseOnFocusLoss: false,
    icon: false,
  };
}

function updateOptions(toast: Toast, durationMs?: number): UpdateOptions {
  return {
    ...reactToastOptions(toast, durationMs),
    render: <ToastCard toast={toast} />,
    ...IMMEDIATE_UPDATE,
  };
}

function ToastCard({ toast }: { readonly toast: Toast }): JSX.Element {
  const token = TONE_TOKEN[toast.kind];
  return (
    <div
      data-testid="toast"
      data-kind={toast.kind}
      role={toast.kind === 'error' ? 'alert' : 'status'}
      aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
      className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-[8px] border bg-panel px-3.5 py-2.5 font-sans text-[13px] leading-[19px] text-ink-strong shadow-[0_8px_24px_-14px_rgb(var(--shadow)/0.35)]"
      style={{ borderColor: `rgb(var(--${token}) / 0.45)` }}
    >
      {isProgressToast(toast.kind) ? (
        <span
          aria-hidden="true"
          data-testid="toast-spinner"
          className="h-3.5 w-3.5 shrink-0 rounded-full border-2 border-t-transparent animate-spin motion-reduce:animate-[spin_1.5s_linear_infinite]"
          style={{ borderColor: `rgb(var(--${token}))`, borderTopColor: 'transparent' }}
        />
      ) : (
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ background: `rgb(var(--${token}))` }}
        />
      )}
      <span className="min-w-0 break-words" style={{ letterSpacing: '-0.01em' }}>
        {toast.message}
      </span>
      {toast.retry && (
        <button
          type="button"
          onClick={() => {
            const retry = toast.retry;
            dismissToast(toast.id);
            retry?.();
          }}
          className="shrink-0 whitespace-nowrap bg-transparent border-0 p-0 font-sans text-[13px] font-semibold text-ink-strong underline underline-offset-2 hover:text-topic cursor-pointer"
          data-testid="toast-retry"
        >
          Retry
        </button>
      )}
      {toast.reload && (
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="shrink-0 whitespace-nowrap bg-transparent border-0 p-0 font-sans text-[13px] font-semibold text-ink-strong underline underline-offset-2 hover:text-topic cursor-pointer"
          data-testid="toast-reload"
        >
          Reload
        </button>
      )}
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            const action = toast.action;
            dismissToast(toast.id);
            action?.onClick();
          }}
          className="shrink-0 whitespace-nowrap bg-transparent border-0 p-0 font-sans text-[13px] font-semibold text-topic underline underline-offset-2 hover:text-topic-strong cursor-pointer"
          data-testid="toast-action"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        aria-label="Dismiss"
        className="shrink-0 bg-transparent border-0 p-0 leading-none text-muted hover:text-ink-strong cursor-pointer"
        style={{ fontFamily: 'inherit', fontSize: 14 }}
        data-testid="toast-dismiss"
      >
        ✕
      </button>
    </div>
  );
}

/** Update an existing toast in place, for example when a loading request finishes. */
export function updateToast(id: number, update: ToastUpdate): boolean {
  const prev = toasts.get(id);
  if (!prev) return false;
  const next: Toast = {
    id: prev.id,
    message: update.message ?? prev.message,
    kind: update.kind ?? prev.kind,
    ...(prev.key !== undefined ? { key: prev.key } : {}),
    ...(update.persistent !== undefined ? { persistent: update.persistent } : {}),
    ...(update.reload !== undefined ? { reload: update.reload } : {}),
    ...(update.retry !== undefined ? { retry: update.retry } : {}),
    ...(update.action !== undefined ? { action: update.action } : {}),
  };
  toasts.set(id, next);
  reactToast.update(id, updateOptions(next, update.durationMs));
  scheduleDismiss(id, update.durationMs);
  return true;
}

/**
 * Show a toast. Passing an existing `key` updates that toast in place so a
 * progress toast can turn into its success or error result.
 */
export function showToast(message: string, options: ToastOptions = {}): number {
  if (options.key !== undefined) {
    const existingId = keyToId.get(options.key);
    const existing = existingId !== undefined ? toasts.get(existingId) : undefined;
    if (existing) {
      // A keyed update replaces the transient state of the previous toast:
      // a loading toast turning into a result must not inherit stale sticky
      // flags or action buttons from the earlier state.
      const next: Toast = {
        id: existing.id,
        message,
        kind: options.kind ?? existing.kind,
        ...(existing.key !== undefined ? { key: existing.key } : {}),
        ...(options.persistent !== undefined ? { persistent: options.persistent } : {}),
        ...(options.reload !== undefined ? { reload: options.reload } : {}),
        ...(options.retry !== undefined ? { retry: options.retry } : {}),
        ...(options.action !== undefined ? { action: options.action } : {}),
      };
      toasts.set(next.id, next);
      reactToast.update(next.id, updateOptions(next, options.durationMs));
      scheduleDismiss(next.id, options.durationMs);
      return next.id;
    }
    if (existingId !== undefined) keyToId.delete(options.key);
  }

  const id = ++toastCounter;
  const toast: Toast = {
    id,
    message,
    kind: options.kind ?? 'info',
    ...(options.key !== undefined ? { key: options.key } : {}),
    ...(options.persistent !== undefined ? { persistent: options.persistent } : {}),
    ...(options.reload !== undefined ? { reload: options.reload } : {}),
    ...(options.retry !== undefined ? { retry: options.retry } : {}),
    ...(options.action !== undefined ? { action: options.action } : {}),
  };
  toasts.set(id, toast);
  if (options.key !== undefined) keyToId.set(options.key, id);
  reactToast(<ToastCard toast={toast} />, reactToastOptions(toast, options.durationMs));
  scheduleDismiss(id, options.durationMs);
  return id;
}

/** Back-compat entry point: show a short message in the toast surface. */
export function showNotice(message: string, options: ToastOptions = {}): number {
  return showToast(message, options);
}

/** Show a persistent progress toast with a spinner. Update it by the returned id or key. */
export function showLoading(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'loading' });
}

/** Alias for longer background work, rendered like `loading`. */
export function showProcessing(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'processing' });
}

export function showSuccess(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'success' });
}

export function showWarning(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'warning' });
}

export function showError(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'error' });
}

export function showInfo(message: string, options: Omit<ToastOptions, 'kind'> = {}): number {
  return showToast(message, { ...options, kind: 'info' });
}

/**
 * Subscribes to the data-store and persistence error buses and renders each
 * notification as a dismissable toast with a state-specific tone and action.
 */
export function ToastSurface(): JSX.Element {
  useEffect(() => {
    // Schema-level errors from the data store.
    const unsubStore = onStoreSaveError((detail) => {
      showError(`Save error (${detail.action}): ${detail.message}`);
    });
    // Failures saving a project to the server.
    const unsubPersistSave = onPersistenceSaveError((detail) => {
      showError(`Not saved: ${detail.message}`, {
        ...(detail.reload === true ? { reload: true } : {}),
      });
    });
    // Failures loading a project from the server.
    const unsubLoad = onLoadError((detail) => {
      showError(detail.message);
    });
    return () => {
      unsubStore();
      unsubPersistSave();
      unsubLoad();
    };
  }, []);

  return (
    <div data-testid="toast-surface" className="contents">
      <ToastContainer
        position="top-right"
        transition={false}
        autoClose={TOAST_LIFETIME_MS}
        closeButton={false}
        customProgressBar
        closeOnClick={false}
        draggable={false}
        pauseOnHover={false}
        pauseOnFocusLoss={false}
        role="presentation"
        theme="light"
        aria-label="Notifications"
        className="pointer-events-none fixed top-4 right-4 z-[100] flex w-[max-content] max-w-[min(420px,calc(100vw-32px))] flex-col items-end gap-2"
        toastClassName="max-w-full"
      />
    </div>
  );
}
