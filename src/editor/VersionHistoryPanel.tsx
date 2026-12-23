/**
 * Version history drawer: saved snapshots of a document, a readable diff
 * between any two consecutive versions, and one-click restore. Restoring
 * appends a new revision; earlier snapshots stay available.
 */

import { useCallback, useEffect, useState } from 'react';

import {
  fetchDocumentVersionDiff,
  fetchDocumentVersions,
} from '../lib/documents-api';
import type { DocumentVersionSummary } from '../lib/documents-api';
import type { VersionDiff } from '../lib/version-diff';

export interface VersionHistoryPanelProps {
  readonly projectId: string;
  readonly documentId: string;
  readonly canRestore: boolean;
  readonly onRestore: (version: number) => Promise<{ readonly ok: boolean; readonly message?: string }>;
  readonly onClose: () => void;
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

export function VersionHistoryPanel({
  projectId,
  documentId,
  canRestore,
  onRestore,
  onClose,
}: VersionHistoryPanelProps): JSX.Element {
  const [versions, setVersions] = useState<DocumentVersionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<VersionDiff | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const list = await fetchDocumentVersions(projectId, documentId);
    setLoading(false);
    if (!list) {
      setError('Could not load version history.');
      return;
    }
    setError(null);
    setVersions(list);
  }, [documentId, projectId]);

  useEffect(() => {
    setDiff(null);
    void load();
  }, [load]);

  const compare = async (version: number, previous: number): Promise<void> => {
    setDiffBusy(true);
    setError(null);
    const result = await fetchDocumentVersionDiff(projectId, documentId, previous, version);
    setDiffBusy(false);
    if (!result) {
      setError('Could not compare these versions.');
      return;
    }
    setDiff(result);
  };

  const restore = async (version: number): Promise<void> => {
    if (restoring !== null) return;
    setRestoring(version);
    setError(null);
    const result = await onRestore(version);
    setRestoring(null);
    if (!result.ok) {
      setError(result.message ?? 'Could not restore that version.');
      return;
    }
    await load();
  };

  return (
    <aside className="doc-history-panel" aria-label="Version history" data-testid="doc-history-panel">
      <div className="doc-history-head">
        <span className="font-sans text-[12px] font-medium text-ink-strong">Version history</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void load()}
            className="font-sans text-[11px] text-muted hover:text-ink-strong cursor-pointer px-1.5 py-1 rounded-[6px] hover:bg-sunken"
            data-testid="btn-doc-history-refresh"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={onClose}
            className="font-sans text-[11px] text-muted hover:text-ink-strong cursor-pointer px-1.5 py-1 rounded-[6px] hover:bg-sunken"
            aria-label="Close version history"
            data-testid="btn-doc-history-close"
          >
            ✕
          </button>
        </div>
      </div>

      {error && (
        <p className="m-0 px-3 py-2 font-sans text-[11px] text-danger" role="alert" data-testid="doc-history-error">
          {error}
        </p>
      )}

      {loading && versions.length === 0 ? (
        <p className="px-3 py-3 font-sans text-[11px] text-muted">Loading versions…</p>
      ) : versions.length === 0 ? (
        <p className="px-3 py-3 font-sans text-[11px] text-muted">No saved versions yet.</p>
      ) : (
        <ul className="doc-history-list" data-testid="doc-history-list">
          {versions.map((v) => {
            const previous = versions.find((candidate) => candidate.version === v.version - 1);
            return (
              <li key={v.id} className="doc-history-row" data-testid={`doc-history-version-${v.version}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-sans text-[12px] font-medium text-ink-strong">
                    v{v.version} · {v.title}
                  </span>
                  <span className="font-sans text-[11px] text-muted shrink-0">{formatWhen(v.createdAt)}</span>
                </div>
                <p className="m-0 font-sans text-[11px] text-muted">
                  {v.summary || 'Document saved'}
                  {v.authorName ? ` · ${v.authorName}` : ''} · {v.wordCount} words
                </p>
                <div className="flex items-center gap-2 mt-1">
                  {previous && (
                    <button
                      type="button"
                      disabled={diffBusy}
                      onClick={() => void compare(v.version, previous.version)}
                      className="font-sans text-[11px] text-topic hover:underline cursor-pointer disabled:opacity-50"
                      data-testid={`btn-doc-history-compare-${v.version}`}
                    >
                      Compare with v{previous.version}
                    </button>
                  )}
                  {canRestore && (
                    <button
                      type="button"
                      disabled={restoring !== null}
                      onClick={() => void restore(v.version)}
                      className="font-sans text-[11px] text-accent hover:underline cursor-pointer disabled:opacity-50"
                      data-testid={`btn-doc-history-restore-${v.version}`}
                    >
                      {restoring === v.version ? 'Restoring…' : 'Restore'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {diff && (
        <div className="doc-history-diff" data-testid={`doc-history-diff-${diff.fromVersion}-${diff.toVersion}`}>
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-sans text-[11px] font-medium text-ink-strong">
              v{diff.fromVersion} → v{diff.toVersion}
            </span>
            <span className="font-sans text-[11px] text-muted">
              +{diff.added} −{diff.removed}
            </span>
            <button
              type="button"
              onClick={() => setDiff(null)}
              className="font-sans text-[11px] text-muted hover:text-ink-strong cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="flex flex-col gap-0.5">
            {diff.lines.map((line, index) => (
              <div
                key={`${index}-${line.kind}`}
                className={`doc-history-diff-line is-${line.kind}`}
                data-testid={`doc-history-diff-line-${line.kind}`}
              >
                <span aria-hidden="true">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}</span>{' '}
                {line.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
