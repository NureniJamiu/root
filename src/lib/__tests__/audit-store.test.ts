// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { createAuditStore, diffCanvas } from '../audit-store';
import { memoryBlobStore } from '../blob-store';
import type { BlobStore } from '../blob-store';
import type { Canvas, Node } from '../../data';
import type { Sql } from '../sql';
import { memorySql } from './memory-sql';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const NODE_A = '22222222-2222-4222-8222-222222222222';
const NODE_B = '33333333-3333-4333-8333-333333333333';
const EDGE = '44444444-4444-4444-8444-444444444444';
const OWNER = 'user-1';
const SUPERVISOR = 'user-2';
const AT = '2026-01-01T00:00:00.000Z';

function node(id: string, overrides: Partial<Node> = {}): Node {
  return {
    id,
    title: 'Objective',
    body: 'What the study will establish',
    images: [],
    type: 'objective',
    fields: {},
    provenance: { origin: 'researcher', edited: false },
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  } as Node;
}

function canvas(nodes: readonly Node[], edges: Canvas['edges'] = []): Canvas {
  return { id: PROJECT, schemaVersion: 3, title: 'Study', nodes: [...nodes], edges, updatedAt: AT };
}

function store(sql: Sql, blobs: BlobStore = memoryBlobStore(), now = () => AT) {
  return createAuditStore(sql, blobs, { now });
}

describe('diffCanvas', () => {
  it('ignores position-only and collapse-only changes', () => {
    const before = canvas([node(NODE_A)]);
    const after = canvas([node(NODE_A, { position: { x: 480, y: 120 }, collapsed: true })]);
    expect(diffCanvas(before, after)).toEqual([]);
  });

  it('records an edit with both hashes and the changed fields', () => {
    const events = diffCanvas(canvas([node(NODE_A)]), canvas([node(NODE_A, { title: 'Sharper objective' })]));
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event!.action).toBe('node.edited');
    expect(event!.objectId).toBe(NODE_A);
    expect(event!.beforeHash).toBeTruthy();
    expect(event!.afterHash).toBeTruthy();
    expect(event!.beforeHash).not.toBe(event!.afterHash);
    expect(event!.metadata).toEqual({ changed: ['title'] });
    expect(event!.summary).toContain('Sharper objective');
  });

  it('records added and removed ideas and connectors', () => {
    const withEdge: Canvas['edges'] = [
      {
        id: EDGE,
        source: NODE_A,
        target: NODE_B,
        sourceSide: 'right',
        targetSide: 'left',
        sourcePinned: false,
        targetPinned: false,
        relationType: 'supports',
        provenance: { origin: 'researcher', edited: false },
      } as Canvas['edges'][number],
    ];
    const added = diffCanvas(canvas([node(NODE_A)]), canvas([node(NODE_A), node(NODE_B)], withEdge));
    expect(added.map((event) => event.action).sort()).toEqual(['edge.added', 'node.added']);

    const removed = diffCanvas(canvas([node(NODE_A), node(NODE_B)], withEdge), canvas([node(NODE_A)]));
    expect(removed.map((event) => event.action).sort()).toEqual(['edge.removed', 'node.removed']);
  });

  it('reports a rename as its own event', () => {
    const after = { ...canvas([node(NODE_A)]), title: 'Renamed study' };
    const events = diffCanvas(canvas([node(NODE_A)]), after);
    expect(events).toHaveLength(1);
    expect(events[0]!.action).toBe('project.renamed');
    expect(events[0]!.metadata).toEqual({ from: 'Study', to: 'Renamed study' });
  });
});

describe('audit store', () => {
  let sql: Sql;
  let blobs: BlobStore;

  beforeEach(() => {
    sql = memorySql();
    blobs = memoryBlobStore();
  });

  it('records events with their actor and lists them newest first', async () => {
    const audit = store(sql);
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'node.added', objectKind: 'node', objectId: NODE_A, summary: 'Added Objective' },
    });
    await audit.record({
      projectId: PROJECT,
      actorId: SUPERVISOR,
      actorKind: 'supervisor',
      event: { action: 'comment.created', objectKind: 'node', objectId: NODE_A, summary: 'Commented' },
    });

    const { events } = await audit.list(PROJECT);
    expect(events).toHaveLength(2);
    expect(events[0]!.summary).toBe('Commented');
    expect(events[0]!.actorKind).toBe('supervisor');
    expect(events[1]!.actorKind).toBe('researcher');
  });

  it('filters by actor kind and action', async () => {
    const audit = store(sql);
    await audit.recordMany(PROJECT, OWNER, 'researcher', [
      { action: 'node.added', objectKind: 'node', objectId: NODE_A, summary: 'Added' },
      { action: 'node.edited', objectKind: 'node', objectId: NODE_A, summary: 'Edited' },
    ]);
    await audit.record({
      projectId: PROJECT,
      actorId: null,
      actorKind: 'ai',
      event: { action: 'ai.suggested', summary: 'AI suggested an idea' },
    });

    expect((await audit.list(PROJECT, { actorKind: 'ai' })).events).toHaveLength(1);
    expect((await audit.list(PROJECT, { action: 'node.edited' })).events).toHaveLength(1);
  });

  it('coalesces repeated edits of the same kind within the window', async () => {
    let clock = Date.parse(AT);
    const audit = createAuditStore(sql, blobs, { now: () => new Date(clock).toISOString() });
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'document.edited', summary: 'Edited the document', coalesceMs: 60_000 },
    });
    clock += 5_000;
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'document.edited', summary: 'Edited the document', coalesceMs: 60_000 },
    });

    const { events } = await audit.list(PROJECT);
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toEqual({ count: 2 });
  });

  it('starts a new event once the coalescing window has passed', async () => {
    let clock = Date.parse(AT);
    const audit = createAuditStore(sql, blobs, { now: () => new Date(clock).toISOString() });
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'document.edited', summary: 'Edited', coalesceMs: 60_000 },
    });
    clock += 120_000;
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'document.edited', summary: 'Edited', coalesceMs: 60_000 },
    });
    expect((await audit.list(PROJECT)).events).toHaveLength(2);
  });

  it('prunes the oldest events past the limit', async () => {
    const audit = createAuditStore(sql, blobs, { maxEvents: 2 });
    for (let i = 0; i < 4; i++) {
      await audit.record({
        projectId: PROJECT,
        actorId: OWNER,
        actorKind: 'researcher',
        event: { action: 'node.edited', objectId: `n${i}`, summary: `Edit ${i}` },
      });
    }
    const { events } = await audit.list(PROJECT);
    expect(events).toHaveLength(2);
  });

  it('snapshots a canvas and restores it by version', async () => {
    const audit = store(sql);
    const original = canvas([node(NODE_A)]);
    const version = await audit.snapshot(PROJECT, original, OWNER, 'Before this save');
    expect(version).toBe(1);

    const { snapshots } = await audit.list(PROJECT);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.summary).toBe('Before this save');
    expect(await audit.readSnapshot(PROJECT, 1)).toEqual(original);
    expect(await audit.readSnapshot(PROJECT, 99)).toBeNull();
  });

  it('evicts the oldest snapshots past the cap', async () => {
    const audit = createAuditStore(sql, blobs, { maxSnapshots: 2 });
    for (let i = 0; i < 3; i++) {
      await audit.snapshot(PROJECT, canvas([node(NODE_A, { title: `Version ${i}` })]), OWNER, `Save ${i}`);
    }
    const { snapshots } = await audit.list(PROJECT);
    expect(snapshots.map((snapshot) => snapshot.version)).toEqual([3, 2]);
    expect(await audit.readSnapshot(PROJECT, 1)).toBeNull();
  });

  it('removes a project’s events and snapshots together', async () => {
    const audit = store(sql);
    await audit.record({
      projectId: PROJECT,
      actorId: OWNER,
      actorKind: 'researcher',
      event: { action: 'node.added', summary: 'Added' },
    });
    await audit.snapshot(PROJECT, canvas([node(NODE_A)]), OWNER, 'Before this save');
    await sql.batch(audit.removeProjectStatements(PROJECT));
    expect(await audit.list(PROJECT)).toEqual({ events: [], snapshots: [] });
  });
});
