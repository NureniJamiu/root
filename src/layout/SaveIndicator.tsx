import type { SaveStatus } from '../lib/save-queue';

const SAVE_LABELS: Record<SaveStatus, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  error: 'Not saved — retrying',
};

/** Quiet save state for the header: a dot and a short label. */
export function SaveIndicator({ status }: { readonly status: SaveStatus }): JSX.Element {
  return (
    <div
      className="flex items-center gap-1.5 font-sans text-[11.5px] text-muted whitespace-nowrap"
      role="status"
      data-testid="save-status"
      data-status={status}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${
          status === 'error' ? 'bg-danger-fill' : status === 'saving' ? 'bg-muted' : 'bg-accent'
        }`}
      />
      <span className={status === 'error' ? 'text-danger' : undefined}>{SAVE_LABELS[status]}</span>
    </div>
  );
}
