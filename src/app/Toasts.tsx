import { useEffect } from 'react';
import {
  ToastContainer,
  toast,
  type CloseButtonProps,
  type IconProps,
  type Id as ToastId,
  type ToastContentProps,
  type ToastOptions as ReactToastifyOptions,
  type TypeOptions,
  type UpdateOptions,
} from 'react-toastify';
import './toastify.css';

import { onSaveError as onStoreSaveError } from '../data';
import { onLoadError, onSaveError as onPersistenceSaveError } from '../persistence';

export type { ToastId };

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
  readonly id: ToastId;
  readonly message: string;
  readonly kind: ToastKind;
  readonly key?: string;
  readonly persistent?: boolean;
  readonly reload?: boolean;
  readonly retry?: () => void;
  readonly action?: ToastAction;
}

interface ToastRecord {
  readonly message: string;
  readonly kind: ToastKind;
  readonly persistent?: boolean;
  readonly reload?: boolean;
  readonly retry?: () => void;
  readonly action?: ToastAction;
}

/** How long (ms) before a non-sticky toast auto-dismisses. */
const TOAST_LIFETIME_MS = 4_000;

const TYPE_BY_KIND: Record<ToastKind, TypeOptions> = {
  loading: 'info',
  processing: 'info',
  info: 'info',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

// Keep a small metadata cache only so the imperative `updateToast(id, patch)`
// helper can merge partial patches when a field is omitted.
const toastMeta = new Map<ToastId, { message: string; kind: ToastKind }>();

toast.onChange((item) => {
  if (item.status === 'removed') toastMeta.delete(item.id);
});

function isSticky(record: ToastRecord): boolean {
  return (
    record.kind === 'loading' ||
    record.kind === 'processing' ||
    record.persistent === true ||
    record.reload === true ||
    record.retry !== undefined ||
    record.action !== undefined
  );
}

function isProgressToast(kind: ToastKind): boolean {
  return kind === 'loading' || kind === 'processing';
}

function autoCloseFor(record: ToastRecord, durationMs?: number): number | false {
  return isSticky(record) ? false : (durationMs ?? TOAST_LIFETIME_MS);
}

function ToastLoadingIcon(_props: IconProps): JSX.Element {
  return <div data-testid="toast-spinner" className="Toastify__spinner" />;
}

function ToastCloseButton({ closeToast, theme, ariaLabel = 'Dismiss' }: CloseButtonProps): JSX.Element {
  return (
    <button
      className={`Toastify__close-button Toastify__close-button--${theme}`}
      type="button"
      data-testid="toast-dismiss"
      onClick={(event) => {
        event.stopPropagation();
        closeToast(true);
      }}
      aria-label={ariaLabel}
    >
      <svg aria-hidden="true" viewBox="0 0 14 16">
        <path
          fillRule="evenodd"
          d="M7.71 8.23l3.75 3.75-1.48 1.48-3.75-3.75-3.75 3.75L1 11.98l3.75-3.75L1 4.48 2.48 3l3.75 3.75L9.98 3l1.48 1.48-3.75 3.75z"
        />
      </svg>
    </button>
  );
}

function actionClass(accent: boolean): string {
  return accent
    ? 'shrink-0 whitespace-nowrap bg-transparent border-0 p-0 font-sans text-[13px] font-semibold text-topic underline underline-offset-2 hover:text-topic-strong cursor-pointer'
    : 'shrink-0 whitespace-nowrap bg-transparent border-0 p-0 font-sans text-[13px] font-semibold text-ink-strong underline underline-offset-2 hover:text-topic cursor-pointer';
}

function ToastMessage({
  record,
  closeToast,
}: {
  readonly record: ToastRecord;
  readonly closeToast: ToastContentProps['closeToast'];
}): JSX.Element {
  return (
    <div
      data-testid="toast"
      data-kind={record.kind}
      role={record.kind === 'error' ? 'alert' : 'status'}
      aria-live={record.kind === 'error' ? 'assertive' : 'polite'}
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1"
    >
      <span className="min-w-0 break-words" style={{ letterSpacing: '-0.01em' }}>
        {record.message}
      </span>
      {record.retry && (
        <button
          type="button"
          data-testid="toast-retry"
          className={actionClass(false)}
          onClick={() => {
            const retry = record.retry;
            closeToast();
            retry?.();
          }}
        >
          Retry
        </button>
      )}
      {record.reload && (
        <button
          type="button"
          data-testid="toast-reload"
          className={actionClass(false)}
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      )}
      {record.action && (
        <button
          type="button"
          data-testid="toast-action"
          className={actionClass(true)}
          onClick={() => {
            const action = record.action;
            closeToast();
            action?.onClick();
          }}
        >
          {record.action.label}
        </button>
      )}
    </div>
  );
}

function ToastRenderer({ closeToast, data }: ToastContentProps<ToastRecord>): JSX.Element {
  return <ToastMessage record={data} closeToast={closeToast} />;
}

function createOptions(
  record: ToastRecord,
  options: Pick<ToastOptions, 'key' | 'durationMs'>,
): ReactToastifyOptions<ToastRecord> {
  return {
    ...(options.key !== undefined ? { toastId: options.key } : {}),
    autoClose: autoCloseFor(record, options.durationMs),
    closeButton: true,
    data: record,
    ...(isProgressToast(record.kind) ? { icon: ToastLoadingIcon } : {}),
  };
}

// react-toastify schedules updates on a 100ms delay by default. Our UI treats
// keyed progress → result updates as immediate state replacements.
const IMMEDIATE_UPDATE = { delay: undefined } as unknown as UpdateOptions;

function updateOptions(record: ToastRecord, durationMs?: number): UpdateOptions<ToastRecord> {
  const progress = isProgressToast(record.kind);
  return {
    render: ToastRenderer,
    type: TYPE_BY_KIND[record.kind],
    isLoading: progress,
    autoClose: autoCloseFor(record, durationMs),
    closeButton: true,
    icon: progress ? ToastLoadingIcon : null,
    data: record,
    ...(IMMEDIATE_UPDATE as UpdateOptions<ToastRecord>),
  };
}

function createReactToast(
  record: ToastRecord,
  options: Pick<ToastOptions, 'key' | 'durationMs'>,
): ToastId {
  const toastOptions = createOptions(record, options);
  switch (record.kind) {
    case 'loading':
    case 'processing':
      return toast.loading(ToastRenderer, toastOptions);
    case 'success':
      return toast.success(ToastRenderer, toastOptions);
    case 'warning':
      return toast.warning(ToastRenderer, toastOptions);
    case 'error':
      return toast.error(ToastRenderer, toastOptions);
    case 'info':
      return toast.info(ToastRenderer, toastOptions);
  }
}

/** Remove every toast (for tests and sign-out). */
export function clearToasts(): void {
  toastMeta.clear();
  toast.dismiss();
  toast.clearWaitingQueue();
}

/** Dismiss one toast by id. */
export function dismissToast(id: ToastId): void {
  toastMeta.delete(id);
  toast.dismiss(id);
}

/** Update an existing toast in place, for example when a loading request finishes. */
export function updateToast(id: ToastId, update: ToastUpdate): boolean {
  if (!toast.isActive(id)) return false;
  const previous = toastMeta.get(id);
  const record: ToastRecord = {
    message: update.message ?? previous?.message ?? '',
    kind: update.kind ?? previous?.kind ?? 'info',
    ...(update.persistent !== undefined ? { persistent: update.persistent } : {}),
    ...(update.reload !== undefined ? { reload: update.reload } : {}),
    ...(update.retry !== undefined ? { retry: update.retry } : {}),
    ...(update.action !== undefined ? { action: update.action } : {}),
  };
  toast.update(id, updateOptions(record, update.durationMs));
  toastMeta.set(id, { message: record.message, kind: record.kind });
  return true;
}

/**
 * Show a toast. Passing an existing `key` updates that toast in place so a
 * progress toast can turn into its success or error result.
 */
export function showToast(message: string, options: ToastOptions = {}): ToastId {
  if (options.key !== undefined && toast.isActive(options.key)) {
    // A keyed update replaces the transient state of the previous toast:
    // a loading toast turning into a result must not inherit stale sticky
    // flags or action buttons from the earlier state.
    const previous = toastMeta.get(options.key);
    const record: ToastRecord = {
      message,
      kind: options.kind ?? previous?.kind ?? 'info',
      ...(options.persistent !== undefined ? { persistent: options.persistent } : {}),
      ...(options.reload !== undefined ? { reload: options.reload } : {}),
      ...(options.retry !== undefined ? { retry: options.retry } : {}),
      ...(options.action !== undefined ? { action: options.action } : {}),
    };
    toast.update(options.key, updateOptions(record, options.durationMs));
    toastMeta.set(options.key, { message: record.message, kind: record.kind });
    return options.key;
  }

  const record: ToastRecord = {
    message,
    kind: options.kind ?? 'info',
    ...(options.persistent !== undefined ? { persistent: options.persistent } : {}),
    ...(options.reload !== undefined ? { reload: options.reload } : {}),
    ...(options.retry !== undefined ? { retry: options.retry } : {}),
    ...(options.action !== undefined ? { action: options.action } : {}),
  };
  const id = createReactToast(record, options);
  toastMeta.set(id, { message: record.message, kind: record.kind });
  return id;
}

/** Back-compat entry point: show a short message in the toast surface. */
export function showNotice(message: string, options: ToastOptions = {}): ToastId {
  return showToast(message, options);
}

/** Show a persistent progress toast with a spinner. Update it by the returned id or key. */
export function showLoading(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'loading' });
}

/** Alias for longer background work, rendered like `loading`. */
export function showProcessing(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'processing' });
}

export function showSuccess(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'success' });
}

export function showWarning(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'warning' });
}

export function showError(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'error' });
}

export function showInfo(message: string, options: Omit<ToastOptions, 'kind'> = {}): ToastId {
  return showToast(message, { ...options, kind: 'info' });
}

/**
 * Subscribes to the data-store and persistence error buses and renders each
 * notification as a dismissable react-toastify toast.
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
        closeButton={ToastCloseButton}
        closeOnClick={false}
        draggable={false}
        pauseOnHover={false}
        pauseOnFocusLoss={false}
        role="presentation"
        theme="light"
        aria-label="Notifications"
      />
    </div>
  );
}
