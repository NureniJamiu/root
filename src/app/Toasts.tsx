import { useEffect, useSyncExternalStore } from 'react';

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
let toasts: readonly Toast[] = [];
const EMPTY_TOASTS: readonly Toast[] = [];
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

/** How long (ms) before a non-sticky toast auto-dismisses. */
const TOAST_LIFETIME_MS = 4_000;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): readonly Toast[] {
  return toasts;
}

function getServerSnapshot(): readonly Toast[] {
  return EMPTY_TOASTS;
}

function clearTimer(id: number): void {
  const timer = timers.get(id);
  if (timer !== undefined) {
    clearTimeout(timer);
    timers.delete(id);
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

function scheduleDismiss(id: number, durationMs: number = TOAST_LIFETIME_MS): void {
  clearTimer(id);
  const toast = toasts.find((t) => t.id === id);
  if (!toast || isSticky(toast)) return;
  const timer = setTimeout(() => {
    timers.delete(id);
    removeToast(id);
  }, durationMs);
  timers.set(id, timer);
}

function removeToast(id: number): void {
  clearTimer(id);
  const next = toasts.filter((t) => t.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  notify();
}

/** Remove every toast (for tests and sign-out). */
export function clearToasts(): void {
  for (const id of timers.keys()) clearTimeout(timers.get(id));
  timers.clear();
  toasts = [];
  notify();
}

/** Dismiss one toast by id. */
export function dismissToast(id: number): void {
  removeToast(id);
}

/** Update an existing toast in place, for example when a loading request finishes. */
export function updateToast(id: number, update: ToastUpdate): boolean {
  const index = toasts.findIndex((t) => t.id === id);
  if (index === -1) return false;
  const prev = toasts[index]!;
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
  toasts = toasts.map((t, i) => (i === index ? next : t));
  notify();
  scheduleDismiss(id, update.durationMs);
  return true;
}

/**
 * Show a toast. Passing an existing `key` updates that toast in place so a
 * progress toast can turn into its success or error result.
 */
export function showToast(message: string, options: ToastOptions = {}): number {
  const existing = options.key !== undefined ? toasts.find((t) => t.key === options.key) : undefined;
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
    toasts = toasts.map((t) => (t.id === existing.id ? next : t));
    notify();
    scheduleDismiss(existing.id, options.durationMs);
    return existing.id;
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
  toasts = [...toasts, toast];
  notify();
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

const TONE_TOKEN: Record<ToastKind, string> = {
  loading: 'topic',
  processing: 'topic',
  info: 'topic',
  success: 'finding',
  warning: 'evidence',
  error: 'question',
};

function isProgressToast(kind: ToastKind): boolean {
  return kind === 'loading' || kind === 'processing';
}

/**
 * Subscribes to the data-store and persistence error buses and renders each
 * notification as a dismissable toast with a state-specific tone and action.
 */
export function ToastSurface(): JSX.Element {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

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

  if (current.length === 0) return <></>;

  return (
    <div
      data-testid="toast-surface"
      role="status"
      aria-live="polite"
      className="fixed top-4 right-4 z-[100] flex flex-col items-end gap-2 w-[max-content] max-w-[min(420px,calc(100vw-32px))] pointer-events-none"
    >
      {current.map((toast) => {
        const token = TONE_TOKEN[toast.kind];
        return (
          <div
            key={toast.id}
            data-testid="toast"
            data-kind={toast.kind}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
            className="pointer-events-auto flex items-center gap-2.5 rounded-[8px] border bg-panel px-3.5 py-2.5 font-sans text-[13px] leading-[19px] text-ink-strong shadow-[0_8px_24px_-14px_rgb(var(--shadow)/0.35)] max-w-full"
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
      })}
    </div>
  );
}
