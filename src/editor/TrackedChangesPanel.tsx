/**
 * Review bar for pending tracked changes. Every insertion, deletion and
 * replacement can be accepted or rejected on its own, or all at once.
 */

import type { TrackedChange } from './trackedChanges';

export interface TrackedChangesPanelProps {
  readonly changes: readonly TrackedChange[];
  readonly onAccept: (id: string) => void;
  readonly onReject: (id: string) => void;
  readonly onAcceptAll: () => void;
  readonly onRejectAll: () => void;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const KIND_LABEL: Record<TrackedChange['kind'], string> = {
  insert: 'Insertion',
  delete: 'Deletion',
  replace: 'Replacement',
};

export function TrackedChangesPanel({
  changes,
  onAccept,
  onReject,
  onAcceptAll,
  onRejectAll,
}: TrackedChangesPanelProps): JSX.Element | null {
  if (changes.length === 0) return null;
  return (
    <section className="doc-tracked-panel" aria-label="Tracked changes" data-testid="doc-tracked-panel">
      <div className="doc-tracked-head">
        <span className="font-sans text-[12px] font-medium text-ink-strong">
          Tracked changes ({changes.length})
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onAcceptAll}
            className="font-sans text-[11px] text-accent hover:underline cursor-pointer"
            data-testid="tracked-accept-all"
          >
            Accept all
          </button>
          <button
            type="button"
            onClick={onRejectAll}
            className="font-sans text-[11px] text-danger hover:underline cursor-pointer"
            data-testid="tracked-reject-all"
          >
            Reject all
          </button>
        </div>
      </div>
      <ul className="doc-tracked-list" data-testid="doc-tracked-list">
        {changes.map((change) => (
          <li key={change.id} className="doc-tracked-row" data-testid={`tracked-change-${change.id}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className={`doc-tracked-kind is-${change.kind}`}>{KIND_LABEL[change.kind]}</span>
              <span className="font-sans text-[11px] text-muted shrink-0">
                {change.authorName || change.authorId || 'Unknown'} · {formatWhen(change.timestamp)}
              </span>
            </div>
            <div className="doc-tracked-text">
              {change.deletedText && (
                <del data-testid="tracked-change-deleted">{change.deletedText}</del>
              )}
              {change.deletedText && change.insertedText ? ' ' : null}
              {change.insertedText && (
                <ins data-testid="tracked-change-inserted">{change.insertedText}</ins>
              )}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <button
                type="button"
                onClick={() => onAccept(change.id)}
                className="font-sans text-[11px] text-accent hover:underline cursor-pointer"
                data-testid={`tracked-accept-${change.id}`}
              >
                Accept
              </button>
              <button
                type="button"
                onClick={() => onReject(change.id)}
                className="font-sans text-[11px] text-danger hover:underline cursor-pointer"
                data-testid={`tracked-reject-${change.id}`}
              >
                Reject
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
