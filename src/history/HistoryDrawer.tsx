/**
 * The owner's view of what happened to a project, with a restore action for
 * each bounded snapshot. Everything here is read from `change_event`, so a
 * history entry always has a server-side actor and date.
 */

import { useEffect, useState } from 'react';

import { Button } from '../ui/Button';
import type { HistoryActor } from './api';
import { fetchHistory, restoreVersion } from './api';
import type { HistoryFeed } from './api';

const ACTOR_LABEL: Record<HistoryActor, string> = {
  researcher: 'Owner',
  supervisor: 'Supervisor',
  ai: 'AI',
  system: 'System',
};

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface HistoryDrawerProps {
  readonly projectId: string;
  readonly onClose: () => void;
}

export function HistoryDrawer({ projectId, onClose }: HistoryDrawerProps): JSX.Element {
  const [feed, setFeed] = useState<HistoryFeed | null>(null);
  const [actorKind, setActorKind] = useState<HistoryActor | ''>('');
  const [action, setAction] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchHistory(projectId, {
      ...(actorKind ? { actorKind } : {}),
      ...(action ? { action } : {}),
    }).then((result) => {
      if (cancelled) return;
      if (!result) {
        setError('Could not load the project history.');
        return;
      }
      setFeed(result);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, actorKind, action]);

  const restore = async (version: number): Promise<void> => {
    setError(null);
    const result = await restoreVersion(projectId, version);
    if (!result.ok) {
      setError(result.error ?? 'Could not restore that version.');
      return;
    }
    window.location.reload();
  };

  const actions = [...new Set((feed?.events ?? []).map((event) => event.action))].sort();

  return (
    <div
      className="root-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-title"
        className="root-modal-panel w-[640px] max-w-full max-h-[calc(100vh-32px)] overflow-y-auto bg-panel text-ink border border-rule-2 rounded-[4px]"
        data-testid="history-drawer"
      >
        <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-4">
          <div>
            <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted">Project</span>
            <h2 id="history-title" className="m-0 font-serif text-[22px] font-normal text-ink-strong">
              History
            </h2>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close" data-testid="history-close">
            Close
          </Button>
        </div>

        <div className="px-6 pb-6 flex flex-col gap-5">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted">Who</span>
              <select
                value={actorKind}
                onChange={(event) => setActorKind(event.target.value as HistoryActor | '')}
                className="h-8 rounded-sm border border-rule-2 bg-panel px-2 font-mono text-[11px] text-ink"
                data-testid="history-actor"
              >
                <option value="">Anyone</option>
                <option value="researcher">Owner</option>
                <option value="supervisor">Supervisor</option>
                <option value="ai">AI</option>
                <option value="system">System</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted">What</span>
              <select
                value={action}
                onChange={(event) => setAction(event.target.value)}
                className="h-8 rounded-sm border border-rule-2 bg-panel px-2 font-mono text-[11px] text-ink"
                data-testid="history-action"
              >
                <option value="">Everything</option>
                {actions.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {error && (
            <p className="m-0 font-serif text-[13px] text-question" role="alert">
              {error}
            </p>
          )}

          <section className="flex flex-col gap-2" aria-label="Events">
            <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">What changed</h3>
            {!feed ? (
              <p className="m-0 font-serif text-[13px] text-muted">Loading…</p>
            ) : feed.events.length === 0 ? (
              <p className="m-0 font-serif text-[13px] text-muted">Nothing recorded yet.</p>
            ) : (
              <ol className="m-0 p-0 list-none flex flex-col gap-px">
                {feed.events.map((event) => (
                  <li
                    key={event.id}
                    className="flex items-baseline justify-between gap-3 py-1.5 border-b border-sunken"
                    data-testid={`history-event-${event.id}`}
                  >
                    <span className="min-w-0 font-serif text-[13px] leading-[19px] text-ink-read">{event.summary}</span>
                    <span className="shrink-0 font-mono text-[9px] text-muted text-right">
                      {event.actorName ?? ACTOR_LABEL[event.actorKind]} · {formatWhen(event.at)}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="flex flex-col gap-2" aria-label="Saved versions">
            <h3 className="m-0 font-mono text-[10px] uppercase tracking-[0.08em] text-muted">Saved versions</h3>
            {!feed || feed.snapshots.length === 0 ? (
              <p className="m-0 font-serif text-[13px] text-muted">A version is saved with the next change.</p>
            ) : (
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {feed.snapshots.map((snapshot) => (
                  <li
                    key={snapshot.version}
                    className="flex items-center justify-between gap-3 py-1.5"
                    data-testid={`history-snapshot-${snapshot.version}`}
                  >
                    <span className="min-w-0">
                      <span className="block font-serif text-[13px] text-ink-strong">
                        Version {snapshot.version} · {snapshot.summary}
                      </span>
                      <span className="block font-mono text-[9.5px] text-muted">
                        {snapshot.actorName ?? 'Owner'} · {formatWhen(snapshot.createdAt)}
                      </span>
                    </span>
                    {pendingRestore === snapshot.version ? (
                      <span className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void restore(snapshot.version)}
                          className="font-mono text-[9.5px] text-danger hover:underline cursor-pointer"
                          data-testid={`history-confirm-restore-${snapshot.version}`}
                        >
                          Restore?
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingRestore(null)}
                          className="font-mono text-[9.5px] text-muted hover:underline cursor-pointer"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPendingRestore(snapshot.version)}
                        className="font-mono text-[9.5px] text-topic hover:underline shrink-0 cursor-pointer"
                        data-testid={`history-restore-${snapshot.version}`}
                      >
                        Restore
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
