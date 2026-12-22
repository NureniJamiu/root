/**
 * The owner's view of what happened to a project, with a restore action for
 * each bounded snapshot. Everything here is read from `change_event`, so a
 * history entry always has a server-side actor and date.
 *
 * Events are grouped by day. Each day and each event can be expanded: the day
 * shows its rows, and a row shows its actor, role, object and recorded fields.
 */

import { useEffect, useMemo, useState } from 'react';

import { Button } from '../ui/Button';
import type { ChangeEvent, HistoryActor } from './api';
import { fetchHistory, restoreVersion } from './api';
import type { HistoryFeed } from './api';

const ACTOR_LABEL: Record<HistoryActor, string> = {
  researcher: 'Owner',
  editor: 'Editor',
  viewer: 'Viewer',
  supervisor: 'Supervisor',
  ai: 'AI',
  system: 'System',
};

const ACTION_LABEL: Record<string, string> = {
  'project.renamed': 'Renamed the project',
  'project.exported': 'Exported the project',
  'project.trashed': 'Moved the project to the trash',
  'project.restored': 'Restored the project',
  'node.added': 'Added an idea',
  'node.edited': 'Edited an idea',
  'node.removed': 'Removed an idea',
  'edge.added': 'Added a connector',
  'edge.edited': 'Changed a connector',
  'edge.removed': 'Removed a connector',
  'document.created': 'Created a document',
  'document.edited': 'Edited a document',
  'document.removed': 'Deleted a document',
  'comment.created': 'Added feedback',
  'comment.resolved': 'Resolved feedback',
  'comment.reopened': 'Reopened feedback',
  'comment.deleted': 'Deleted feedback',
  'member.invited': 'Invited a collaborator',
  'member.joined': 'A collaborator joined',
  'member.role-changed': 'Changed a collaborator role',
  'member.grants-updated': 'Updated document sharing',
  'member.removed': 'Removed a collaborator',
  'member.invite-revoked': 'Revoked an invitation',
};

function actionLabel(action: string): string {
  return (
    ACTION_LABEL[action] ??
    action
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
  );
}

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

function formatExact(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A local calendar day key (`2026-12-16`), so a day boundary is the reader's. */
function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function dayLabel(key: string): string {
  const [year, month, day] = key.split('-').map(Number);
  if (!year || !month || !day) return key;
  const when = new Date(year, month - 1, day);
  const today = new Date();
  const todayKey = dayKey(today.toISOString());
  if (key === todayKey) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (key === dayKey(yesterday.toISOString())) return 'Yesterday';
  return when.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    ...(when.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  });
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (Array.isArray(value)) return value.map(formatValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function metadataRows(event: ChangeEvent): Array<[string, string]> {
  return Object.entries(event.metadata ?? {}).map(([key, value]) => [
    key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase()),
    formatValue(value),
  ]);
}

interface DayGroup {
  readonly key: string;
  readonly label: string;
  readonly events: readonly ChangeEvent[];
}

export interface HistoryDrawerProps {
  readonly projectId: string;
  readonly onClose: () => void;
}

export function HistoryDrawer({ projectId, onClose }: HistoryDrawerProps): JSX.Element {
  const [feed, setFeed] = useState<HistoryFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [actorKind, setActorKind] = useState<HistoryActor | ''>('');
  const [action, setAction] = useState('');
  const [knownActions, setKnownActions] = useState<readonly string[]>([]);
  const [collapsedDays, setCollapsedDays] = useState<ReadonlySet<string>>(() => new Set());
  const [openEvents, setOpenEvents] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void fetchHistory(projectId, {
      ...(actorKind ? { actorKind } : {}),
      ...(action ? { action } : {}),
    }).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result) {
        setError('Could not load the project history.');
        return;
      }
      setError(null);
      setFeed(result);
      // Keep every action ever seen, so choosing one does not erase the others
      // from the filter.
      setKnownActions((previous) => [...new Set([...previous, ...result.events.map((event) => event.action)])].sort());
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

  const days = useMemo<readonly DayGroup[]>(() => {
    const groups: Array<{ key: string; label: string; events: ChangeEvent[] }> = [];
    for (const event of feed?.events ?? []) {
      const key = dayKey(event.at);
      const last = groups[groups.length - 1];
      if (last?.key === key) last.events.push(event);
      else groups.push({ key, label: dayLabel(key), events: [event] });
    }
    return groups;
  }, [feed]);

  const toggleDay = (key: string): void => {
    setCollapsedDays((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleEvent = (id: string): void => {
    setOpenEvents((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const filtering = actorKind !== '' || action !== '';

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
        className="root-modal-panel w-[640px] max-w-full max-h-[calc(100vh-32px)] overflow-y-auto bg-panel text-ink border border-rule-2 rounded-[6px]"
        data-testid="history-drawer"
      >
        <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-4">
          <div>
            <span className="font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Project</span>
            <h2 id="history-title" className="m-0 font-sans text-[22px] font-normal text-ink-strong">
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
              <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Who</span>
              <select
                value={actorKind}
                onChange={(event) => setActorKind(event.target.value as HistoryActor | '')}
                className="h-8 rounded-sm border border-rule-2 bg-panel px-2 font-sans text-[11px] text-ink"
                data-testid="history-actor"
              >
                <option value="">Anyone</option>
                <option value="researcher">Owner</option>
                <option value="editor">Editor</option>
                <option value="viewer">Viewer</option>
                <option value="supervisor">Supervisor</option>
                <option value="ai">AI</option>
                <option value="system">System</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">What</span>
              <select
                value={action}
                onChange={(event) => setAction(event.target.value)}
                className="h-8 rounded-sm border border-rule-2 bg-panel px-2 font-sans text-[11px] text-ink"
                data-testid="history-action"
              >
                <option value="">Everything</option>
                {knownActions.map((item) => (
                  <option key={item} value={item}>
                    {actionLabel(item)}
                  </option>
                ))}
              </select>
            </label>
            {filtering && (
              <button
                type="button"
                onClick={() => {
                  setActorKind('');
                  setAction('');
                }}
                className="h-8 font-sans text-[11px] text-topic hover:underline cursor-pointer"
                data-testid="history-clear-filters"
              >
                Clear filters
              </button>
            )}
          </div>

          {error && (
            <p className="m-0 font-sans text-[13px] text-question" role="alert">
              {error}
            </p>
          )}

          <section className="flex flex-col gap-3" aria-label="Events">
            <h3 className="m-0 font-sans text-[11px] uppercase tracking-[0.08em] text-muted">What changed</h3>
            {!feed && loading ? (
              <p className="m-0 font-sans text-[13px] text-muted">Loading…</p>
            ) : days.length === 0 ? (
              <p className="m-0 font-sans text-[13px] text-muted">
                {filtering ? 'No changes match these filters.' : 'Nothing recorded yet.'}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                {days.map((day) => {
                  const collapsed = collapsedDays.has(day.key);
                  return (
                    <section key={day.key} aria-label={day.label} data-testid={`history-day-${day.key}`}>
                      <button
                        type="button"
                        onClick={() => toggleDay(day.key)}
                        aria-expanded={!collapsed}
                        data-testid={`history-day-toggle-${day.key}`}
                        className="w-full flex items-center gap-2 border-b border-sunken pb-1 cursor-pointer text-left"
                      >
                        <span
                          aria-hidden
                          className={`font-sans text-[11px] text-muted transition-transform ${collapsed ? '' : 'rotate-90'}`}
                        >
                          ▸
                        </span>
                        <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-strong">
                          {day.label}
                        </span>
                        <span className="font-sans text-[11px] text-muted">
                          {day.events.length} {day.events.length === 1 ? 'change' : 'changes'}
                        </span>
                      </button>
                      {!collapsed && (
                        <ol className="m-0 p-0 list-none flex flex-col">
                          {day.events.map((event) => {
                            const open = openEvents.has(event.id);
                            const rows = metadataRows(event);
                            return (
                              <li
                                key={event.id}
                                className="border-b border-sunken"
                                data-testid={`history-event-${event.id}`}
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleEvent(event.id)}
                                  aria-expanded={open}
                                  data-testid={`history-event-toggle-${event.id}`}
                                  className="w-full flex items-baseline justify-between gap-3 py-1.5 cursor-pointer text-left"
                                >
                                  <span className="min-w-0 font-sans text-[13px] leading-[19px] text-ink-read">
                                    {event.summary}
                                  </span>
                                  <span className="shrink-0 font-sans text-[11px] text-muted text-right">
                                    {event.actorName ?? ACTOR_LABEL[event.actorKind]} · {formatWhen(event.at)}
                                    <span aria-hidden className="ml-2 text-faint">
                                      {open ? '▾' : '▸'}
                                    </span>
                                  </span>
                                </button>

                                {open && (
                                  <dl
                                    className="m-0 mb-2 grid grid-cols-[92px_1fr] gap-x-3 gap-y-1 border-l border-rule-2 pl-3"
                                    data-testid={`history-event-detail-${event.id}`}
                                  >
                                    <dt className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Actor</dt>
                                    <dd className="m-0 font-sans text-[13px] text-ink-read">
                                      {event.actorName ?? ACTOR_LABEL[event.actorKind]}
                                      <span className="ml-2 font-sans text-[11px] text-muted">
                                        {ACTOR_LABEL[event.actorKind]}
                                      </span>
                                    </dd>

                                    <dt className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Action</dt>
                                    <dd className="m-0 font-sans text-[13px] text-ink-read">
                                      {actionLabel(event.action)}
                                      <span className="ml-2 font-sans text-[11px] text-muted">{event.action}</span>
                                    </dd>

                                    {event.objectKind && (
                                      <>
                                        <dt className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                                          Object
                                        </dt>
                                        <dd className="m-0 font-sans text-[11px] text-ink-read break-all">
                                          {event.objectKind}
                                          {event.objectId ? ` · ${event.objectId}` : ''}
                                        </dd>
                                      </>
                                    )}

                                    <dt className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                                      Recorded
                                    </dt>
                                    <dd className="m-0 font-sans text-[11px] text-ink-read">{formatExact(event.at)}</dd>

                                    {rows.map(([label, value]) => (
                                      <div key={label} className="contents">
                                        <dt className="m-0 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
                                          {label}
                                        </dt>
                                        <dd className="m-0 font-sans text-[13px] text-ink-read">{value}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </section>

          <section className="flex flex-col gap-2" aria-label="Saved versions">
            <h3 className="m-0 font-sans text-[11px] uppercase tracking-[0.08em] text-muted">Saved versions</h3>
            {!feed || feed.snapshots.length === 0 ? (
              <p className="m-0 font-sans text-[13px] text-muted">
                A checkpoint is saved before the next change, so it can be restored.
              </p>
            ) : (
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {feed.snapshots.map((snapshot) => (
                  <li
                    key={snapshot.version}
                    className="flex items-start justify-between gap-3 py-1.5"
                    data-testid={`history-snapshot-${snapshot.version}`}
                  >
                    <span className="min-w-0">
                      <span className="block font-sans text-[13px] text-ink-strong">
                        Version {snapshot.version} · {snapshot.summary}
                      </span>
                      <span className="block font-sans text-[11px] text-muted">
                        {snapshot.actorName ?? 'Owner'} · {formatWhen(snapshot.createdAt)} ·{' '}
                        {formatSize(snapshot.byteSize)}
                      </span>
                    </span>
                    {pendingRestore === snapshot.version ? (
                      <span className="flex flex-col items-end gap-1 shrink-0">
                        <span className="max-w-[240px] text-right font-sans text-[11.5px] leading-[16px] text-muted">
                          Replaces the current canvas with version {snapshot.version}. The current state is saved
                          first.
                        </span>
                        <span className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void restore(snapshot.version)}
                            className="font-sans text-[11px] text-danger hover:underline cursor-pointer"
                            data-testid={`history-confirm-restore-${snapshot.version}`}
                          >
                            Replace with v{snapshot.version}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingRestore(null)}
                            className="font-sans text-[11px] text-muted hover:underline cursor-pointer"
                          >
                            Cancel
                          </button>
                        </span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPendingRestore(snapshot.version)}
                        className="font-sans text-[11px] text-topic hover:underline shrink-0 cursor-pointer"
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
