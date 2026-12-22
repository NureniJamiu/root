/** Client for the owner-only project history and version restore. */

export type HistoryActor = 'researcher' | 'editor' | 'viewer' | 'supervisor' | 'ai' | 'system';

export interface ChangeEvent {
  readonly id: string;
  readonly projectId: string;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly actorKind: HistoryActor;
  readonly action: string;
  readonly objectKind: string | null;
  readonly objectId: string | null;
  readonly summary: string;
  readonly metadata: Record<string, unknown> | null;
  readonly at: string;
}

export interface SnapshotSummary {
  readonly version: number;
  readonly summary: string;
  readonly actorId: string;
  readonly actorName: string | null;
  readonly byteSize: number;
  readonly createdAt: string;
}

export interface HistoryFeed {
  readonly events: readonly ChangeEvent[];
  readonly snapshots: readonly SnapshotSummary[];
}

export async function fetchHistory(
  projectId: string,
  filters: { actorKind?: HistoryActor; action?: string } = {},
): Promise<HistoryFeed | null> {
  const params = new URLSearchParams();
  if (filters.actorKind) params.set('actorKind', filters.actorKind);
  if (filters.action) params.set('action', filters.action);
  const query = params.toString();
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/history${query ? `?${query}` : ''}`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) return null;
    return (await res.json()) as HistoryFeed;
  } catch {
    return null;
  }
}

export async function restoreVersion(
  projectId: string,
  version: number,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  try {
    const res = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/history/${version}/restore`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include' },
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error ?? 'Could not restore that version.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not reach the server' };
  }
}
