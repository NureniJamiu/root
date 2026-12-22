/**
 * Server-derived history for a project.
 *
 * The canvas is the source of truth: on every save the previous and new
 * canvases are compared semantically (`nodeFingerprint` ignores position and
 * collapse state), and one event per real change is written. Positions,
 * drags and UI state therefore never produce history.
 *
 * Snapshots are bounded: at most `maxSnapshots` versions and `maxSnapshotBytes`
 * in total per project. Older versions are evicted, newest first, so a history
 * view can always restore something recent without unbounded storage.
 */

import crypto from 'node:crypto';

import { nodeFingerprint, stableFingerprintHash } from '../data/propagation';
import { nodeTypeLabel } from '../data/model/nodeTypes';
import type { Canvas, Edge, Node, UUID } from '../data';
import { blobKeys } from './blob-store';
import type { BlobStore } from './blob-store';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export type ActorKind = 'researcher' | 'editor' | 'viewer' | 'supervisor' | 'ai' | 'system';

export interface ChangeEvent {
  readonly id: string;
  readonly projectId: string;
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly actorKind: ActorKind;
  readonly action: string;
  readonly objectKind: string | null;
  readonly objectId: string | null;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly summary: string;
  readonly metadata: Record<string, unknown> | null;
  readonly at: string;
}

export interface ChangeEventInput {
  readonly action: string;
  readonly objectKind?: string | null;
  readonly objectId?: string | null;
  readonly beforeHash?: string | null;
  readonly afterHash?: string | null;
  readonly summary: string;
  readonly metadata?: Record<string, unknown>;
  /** Coalesce with the newest event of this action within the window. */
  readonly coalesceMs?: number;
}

export interface SnapshotSummary {
  readonly version: number;
  readonly summary: string;
  readonly actorId: string;
  readonly actorName: string | null;
  readonly byteSize: number;
  readonly createdAt: string;
}

interface EventRow {
  id: string;
  projectId: string;
  actorId: string | null;
  actorName: string | null;
  actorKind: string;
  action: string;
  objectKind: string | null;
  objectId: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  summary: string;
  metadata: string | null;
  at: string;
}

function parseMetadata(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function toEvent(row: EventRow): ChangeEvent {
  return {
    id: row.id,
    projectId: row.projectId,
    actorId: row.actorId,
    actorName: row.actorName,
    actorKind: row.actorKind as ActorKind,
    action: row.action,
    objectKind: row.objectKind,
    objectId: row.objectId,
    beforeHash: row.beforeHash,
    afterHash: row.afterHash,
    summary: row.summary,
    metadata: parseMetadata(row.metadata),
    at: row.at,
  };
}

const EVENT_SELECT = `
  SELECT e.id, e.projectId, e.actorId, u.name AS actorName, e.actorKind, e.action,
         e.objectKind, e.objectId, e.beforeHash, e.afterHash, e.summary, e.metadata, e.at
    FROM change_event e LEFT JOIN "user" u ON u.id = e.actorId`;

function nodeName(node: Node): string {
  return node.title.trim() || 'Untitled idea';
}

function changedNodeFields(before: Node, after: Node): string[] {
  const fields: string[] = [];
  if (before.type !== after.type) fields.push('type');
  if (before.title !== after.title) fields.push('title');
  if (before.body !== after.body) fields.push('body');
  if (JSON.stringify(before.fields ?? {}) !== JSON.stringify(after.fields ?? {})) fields.push('fields');
  if (JSON.stringify(before.source ?? null) !== JSON.stringify(after.source ?? null)) fields.push('source');
  if (JSON.stringify(before.images ?? []) !== JSON.stringify(after.images ?? [])) fields.push('images');
  if (JSON.stringify(before.provenance ?? null) !== JSON.stringify(after.provenance ?? null)) fields.push('provenance');
  return fields;
}

function edgeKey(edge: Edge): string {
  return [edge.source, edge.target, edge.relationType, edge.sourceSide, edge.targetSide, edge.anchor?.libraryEntryId ?? ''].join(
    '|',
  );
}

/** Every semantic change between two canvases; position-only edits produce none. */
export function diffCanvas(before: Canvas, after: Canvas): ChangeEventInput[] {
  const events: ChangeEventInput[] = [];
  if (before.title !== after.title) {
    events.push({
      action: 'project.renamed',
      objectKind: 'project',
      objectId: after.id,
      summary: `Renamed the project to “${after.title || 'Untitled'}”`,
      metadata: { from: before.title, to: after.title },
    });
  }

  const beforeNodes = new Map<UUID, Node>(before.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map<UUID, Node>(after.nodes.map((node) => [node.id, node]));

  for (const node of after.nodes) {
    const previous = beforeNodes.get(node.id);
    if (!previous) {
      events.push({
        action: 'node.added',
        objectKind: 'node',
        objectId: node.id,
        afterHash: nodeFingerprint(node),
        summary: `Added ${nodeTypeLabel(node.type)} “${nodeName(node)}”`,
        metadata: { type: node.type },
      });
      continue;
    }
    if (nodeFingerprint(previous) === nodeFingerprint(node)) continue;
    events.push({
      action: 'node.edited',
      objectKind: 'node',
      objectId: node.id,
      beforeHash: nodeFingerprint(previous),
      afterHash: nodeFingerprint(node),
      summary: `Edited ${nodeTypeLabel(node.type)} “${nodeName(node)}”`,
      metadata: { changed: changedNodeFields(previous, node) },
    });
  }

  for (const node of before.nodes) {
    if (afterNodes.has(node.id)) continue;
    events.push({
      action: 'node.removed',
      objectKind: 'node',
      objectId: node.id,
      beforeHash: nodeFingerprint(node),
      summary: `Removed ${nodeTypeLabel(node.type)} “${nodeName(node)}”`,
      metadata: { type: node.type },
    });
  }

  const beforeEdges = new Map(before.edges.map((edge) => [edge.id, edge]));
  const afterEdges = new Map(after.edges.map((edge) => [edge.id, edge]));
  for (const edge of after.edges) {
    const previous = beforeEdges.get(edge.id);
    if (!previous) {
      events.push({
        action: 'edge.added',
        objectKind: 'edge',
        objectId: edge.id,
        summary: `Connected “${nodeName(afterNodes.get(edge.source) ?? ({} as Node))}” to “${nodeName(
          afterNodes.get(edge.target) ?? ({} as Node),
        )}”`,
      });
      continue;
    }
    if (edgeKey(previous) === edgeKey(edge)) continue;
    events.push({
      action: 'edge.edited',
      objectKind: 'edge',
      objectId: edge.id,
      beforeHash: stableFingerprintHash(edgeKey(previous)),
      afterHash: stableFingerprintHash(edgeKey(edge)),
      summary: 'Changed a connector',
    });
  }
  for (const edge of before.edges) {
    if (afterEdges.has(edge.id)) continue;
    events.push({
      action: 'edge.removed',
      objectKind: 'edge',
      objectId: edge.id,
      beforeHash: stableFingerprintHash(edgeKey(edge)),
      summary: 'Removed a connector',
    });
  }

  return events;
}

export interface AuditStoreOptions {
  readonly now?: () => string;
  /** Most events kept per project; older ones are pruned. */
  readonly maxEvents?: number;
  /** Most canvas snapshots kept per project. */
  readonly maxSnapshots?: number;
  /** Total snapshot bytes kept per project. */
  readonly maxSnapshotBytes?: number;
}

export interface RecordInput {
  readonly projectId: string;
  readonly actorId: string | null;
  readonly actorKind: ActorKind;
  readonly event: ChangeEventInput;
}

export function createAuditStore(
  sql: Sql,
  blobs: BlobStore | undefined,
  options: AuditStoreOptions = {},
) {
  const now = options.now ?? (() => new Date().toISOString());
  const maxEvents = options.maxEvents ?? 500;
  const maxSnapshots = options.maxSnapshots ?? 20;
  const maxSnapshotBytes = options.maxSnapshotBytes ?? 20 * 1024 * 1024;

  async function record(input: RecordInput): Promise<ChangeEvent> {
    const { event } = input;
    if (event.coalesceMs) {
      const latest = await sql.first<EventRow>(
        `${EVENT_SELECT} WHERE e.projectId = ? AND e.action = ? ORDER BY e.at DESC, e.rowid DESC LIMIT 1`,
        input.projectId,
        event.action,
      );
      if (latest && Date.parse(now()) - Date.parse(latest.at) <= event.coalesceMs) {
        const previousMeta = parseMetadata(latest.metadata) ?? {};
        const count = typeof previousMeta.count === 'number' ? previousMeta.count + 1 : 2;
        await sql.run(
          `UPDATE change_event SET summary = ?, metadata = ?, at = ? WHERE id = ?`,
          event.summary,
          JSON.stringify({ ...(event.metadata ?? {}), count }),
          now(),
          latest.id,
        );
        return toEvent({ ...latest, summary: event.summary, metadata: JSON.stringify({ ...(event.metadata ?? {}), count }), at: now() });
      }
    }

    const id = crypto.randomUUID();
    const at = now();
    await sql.run(
      `INSERT INTO change_event
         (id, projectId, actorId, actorKind, action, objectKind, objectId,
          beforeHash, afterHash, summary, metadata, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.projectId,
      input.actorId,
      input.actorKind,
      event.action,
      event.objectKind ?? null,
      event.objectId ?? null,
      event.beforeHash ?? null,
      event.afterHash ?? null,
      event.summary,
      event.metadata ? JSON.stringify(event.metadata) : null,
      at,
    );
    await sql.run(
      `DELETE FROM change_event WHERE projectId = ? AND id NOT IN (
         SELECT id FROM change_event WHERE projectId = ? ORDER BY at DESC, rowid DESC LIMIT ?
       )`,
      input.projectId,
      input.projectId,
      maxEvents,
    );
    const row = await sql.first<EventRow>(`${EVENT_SELECT} WHERE e.id = ?`, id);
    if (!row) throw new Error('The history event was not written.');
    return toEvent(row);
  }

  async function recordMany(
    projectId: string,
    actorId: string | null,
    actorKind: ActorKind,
    events: readonly ChangeEventInput[],
  ): Promise<void> {
    for (const event of events) await record({ projectId, actorId, actorKind, event });
  }

  async function list(
    projectId: string,
    filters: { actorKind?: ActorKind; action?: string; from?: string; to?: string; limit?: number } = {},
  ): Promise<{ events: ChangeEvent[]; snapshots: SnapshotSummary[] }> {
    const where = ['e.projectId = ?'];
    const params: Array<string | number> = [projectId];
    if (filters.actorKind) {
      where.push('e.actorKind = ?');
      params.push(filters.actorKind);
    }
    if (filters.action) {
      where.push('e.action = ?');
      params.push(filters.action);
    }
    if (filters.from) {
      where.push('e.at >= ?');
      params.push(filters.from);
    }
    if (filters.to) {
      where.push('e.at <= ?');
      params.push(filters.to);
    }
    const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
    const rows = await sql.all<EventRow>(
      `${EVENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.at DESC, e.rowid DESC LIMIT ?`,
      ...params,
      limit,
    );
    const snapshots = await sql.all<{
      version: number;
      summary: string;
      actorId: string;
      actorName: string | null;
      byteSize: number;
      createdAt: string;
    }>(
      `SELECT s.version, s.summary, s.actorId, u.name AS actorName, s.byteSize, s.createdAt
         FROM project_snapshot s LEFT JOIN "user" u ON u.id = s.actorId
        WHERE s.projectId = ? ORDER BY s.version DESC`,
      projectId,
    );
    return { events: rows.map(toEvent), snapshots };
  }

  async function snapshot(projectId: string, canvas: Canvas, actorId: string | null, summary: string): Promise<number | null> {
    if (!blobs) return null;
    const previous = await sql.first<{ version: number }>(
      'SELECT version FROM project_snapshot WHERE projectId = ? ORDER BY version DESC LIMIT 1',
      projectId,
    );
    const version = (previous?.version ?? 0) + 1;
    const bytes = new TextEncoder().encode(JSON.stringify(canvas));
    const blobKey = blobKeys.projectSnapshot(projectId, version);
    await blobs.put(blobKey, bytes, 'application/json');
    await sql.run(
      `INSERT INTO project_snapshot (projectId, version, blobKey, summary, actorId, byteSize, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      projectId,
      version,
      blobKey,
      summary,
      actorId ?? 'system',
      bytes.byteLength,
      now(),
    );
    await pruneSnapshots(projectId);
    return version;
  }

  async function pruneSnapshots(projectId: string): Promise<void> {
    const rows = await sql.all<{ version: number; blobKey: string; byteSize: number }>(
      'SELECT version, blobKey, byteSize FROM project_snapshot WHERE projectId = ? ORDER BY version DESC',
      projectId,
    );
    let total = 0;
    const evict: string[] = [];
    rows.forEach((row, index) => {
      total += row.byteSize;
      if (index >= maxSnapshots || total > maxSnapshotBytes) evict.push(row.blobKey);
    });
    if (evict.length === 0) return;
    await sql.run(`DELETE FROM project_snapshot WHERE projectId = ? AND blobKey IN (${evict.map(() => '?').join(', ')})`, projectId, ...evict);
    await blobs?.delete(evict);
  }

  async function readSnapshot(projectId: string, version: number): Promise<Canvas | null> {
    const row = await sql.first<{ blobKey: string }>(
      'SELECT blobKey FROM project_snapshot WHERE projectId = ? AND version = ?',
      projectId,
      version,
    );
    if (!row || !blobs) return null;
    const blob = await blobs.get(row.blobKey);
    if (!blob) return null;
    try {
      return JSON.parse(new TextDecoder().decode(blob.bytes)) as Canvas;
    } catch {
      return null;
    }
  }

  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [
      stmt('DELETE FROM project_snapshot WHERE projectId = ?', projectId),
      stmt('DELETE FROM change_event WHERE projectId = ?', projectId),
    ];
  }

  return { record, recordMany, list, snapshot, readSnapshot, removeProjectStatements };
}

export type AuditStore = ReturnType<typeof createAuditStore>;
