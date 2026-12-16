/**
 * `ConfirmDialog` — the one confirmation modal for destructive actions.
 *
 * Every delete/remove in the app routes through this component so the copy,
 * the danger styling, the keyboard behaviour (Esc cancels) and the focus
 * placement stay the same. The caller owns the open/closed state: mount the
 * dialog to ask, unmount it once the action has been confirmed or cancelled.
 *
 * Async `onConfirm` handlers are awaited while the confirm button shows a
 * spinner, so a slow delete cannot be fired twice. Errors stay with the
 * caller: the dialog does not close itself, and the caller can keep it open
 * to show an inline message.
 */

import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button } from './Button';

export interface ConfirmDialogProps {
  readonly title: string;
  /** One line explaining what happens; kept short and concrete. */
  readonly description?: ReactNode;
  /** Extra detail below the description, such as the projects an entry is in. */
  readonly children?: ReactNode;
  /** Small label above the title. Defaults to “Delete” for danger dialogs. */
  readonly eyebrow?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly onConfirm: () => void | Promise<void>;
  readonly onCancel: () => void;
  /** External busy state; the dialog also tracks its own while awaiting. */
  readonly busy?: boolean;
  readonly tone?: 'danger' | 'neutral';
  readonly testId?: string;
  readonly confirmTestId?: string;
  readonly cancelTestId?: string;
}

export function ConfirmDialog({
  title,
  description,
  children,
  eyebrow,
  confirmLabel = 'Delete',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  busy = false,
  tone = 'danger',
  testId = 'confirm-dialog',
  confirmTestId = 'confirm-dialog-confirm',
  cancelTestId = 'confirm-dialog-cancel',
}: ConfirmDialogProps): JSX.Element {
  const titleId = useId();
  const descriptionId = useId();
  const [pending, setPending] = useState(false);
  const busyNow = busy || pending;

  // Esc cancels. Capture on the document so the canvas's own Delete/Escape
  // handler (registered on window) never also acts on the same key press.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!busyNow) onCancel();
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [busyNow, onCancel]);

  const confirm = async (): Promise<void> => {
    if (busyNow) return;
    const result = onConfirm();
    if (result instanceof Promise) {
      setPending(true);
      try {
        await result;
      } finally {
        setPending(false);
      }
    }
  };

  return createPortal(
    <div
      className="root-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busyNow) onCancel();
      }}
      data-testid={`${testId}-backdrop`}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        {...(description !== undefined ? { 'aria-describedby': descriptionId } : {})}
        className="root-modal-panel w-[440px] max-w-full bg-panel text-ink border border-rule-2 rounded-[8px] overflow-hidden"
        data-testid={testId}
      >
        <div className="relative px-6 pt-5 pb-4">
          <span
            className={`absolute left-0 top-0 h-[3px] w-full ${tone === 'danger' ? 'bg-danger-fill' : 'bg-accent'}`}
            aria-hidden="true"
          />
          <div className="flex items-start gap-3">
            <span
              className={`mt-0.5 w-8 h-8 shrink-0 inline-flex items-center justify-center rounded-full ${
                tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-sunken text-ink-3'
              }`}
              aria-hidden="true"
            >
              {tone === 'danger' ? <TrashGlyph /> : <QuestionGlyph />}
            </span>
            <div className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[12px] font-medium text-muted">
                {eyebrow ?? (tone === 'danger' ? 'Delete' : 'Confirm')}
              </span>
              <h2 id={titleId} className="font-serif text-[20px] leading-[26px] font-normal text-ink-strong m-0">
                {title}
              </h2>
              {description !== undefined && (
                <div
                  id={descriptionId}
                  className="font-serif text-[14px] leading-[21px] text-ink-read"
                >
                  {description}
                </div>
              )}
              {children}
            </div>
          </div>
        </div>

        <div className="flex flex-row items-center justify-end gap-2 px-6 py-3.5 border-t border-rule bg-panel-2">
          <Button
            variant="secondary"
            size="md"
            disabled={busyNow}
            onClick={onCancel}
            data-testid={cancelTestId}
            autoFocus
          >
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            size="md"
            loading={busyNow}
            onClick={() => void confirm()}
            data-testid={confirmTestId}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function TrashGlyph(): JSX.Element {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6h18" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function QuestionGlyph(): JSX.Element {
  return (
    <svg
      className="w-4 h-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 1 1 3.4 2.3c-.9.4-1.4 1-1.4 2.2" />
      <path d="M12 17h.01" />
    </svg>
  );
}
