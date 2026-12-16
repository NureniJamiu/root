// @vitest-environment node
/**
 * The history route end to end: query-string filters reach the audit store,
 * saves create restorable checkpoints, and a restore puts the canvas back.
 *
 * The Node path matters here: `createApp` is given no blob store, so history
 * snapshots must fall back to `project_asset` rather than disappearing.
 */

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';

import { addNode, emptyCanvas } from '../../data/mutators';
import type { Canvas } from '../../data/types';
import { createApp } from '../app';
import { createRateLimiter } from '../ai/ai-store';
import type { Auth } from '../auth';
import { memorySql } from './memory-sql';

const USER = 'user-1';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function authStub(): Auth {
  return {
    $context: Promise.resolve({}),
    api: {
      getSession: async () => ({
        user: { id: USER, email: 'owner@example.com', name: 'Owner' },
        session: { id: 'session-1' },
      }),
    },
    handler: async () => new Response('{}', { status: 404 }),
  } as unknown as Auth;
}

async function startApp() {
  const sql = memorySql();
  const app = await createApp({
    sql,
    auth: authStub(),
    aiLimiter: createRateLimiter(100, 60_000),
    env: { NODE_ENV: 'test' },
  });
  const server = app.listen(0);
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${base}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
  }

  return { sql, call };
}

function titled(canvas: Canvas, title: string): Canvas {
  return { ...canvas, title };
}

describe('project history route', () => {
  it('filters by who and what, and restores a saved version', async () => {
    const { call } = await startApp();

    let canvas = titled(emptyCanvas(), 'History test');
    canvas = addNode(canvas, { position: { x: 0, y: 0 }, type: 'objective', title: 'First' });

    const created = await call('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: 'History test', canvas }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    // A save with a second idea: this is where the checkpoint and events come from.
    const after = addNode(canvas, { position: { x: 200, y: 0 }, type: 'question', title: 'Second' });
    const saved = await call(`/api/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ canvas: after }),
    });
    expect(saved.status).toBe(200);

    const all = (await (await call(`/api/projects/${id}/history`)).json()) as {
      events: Array<{ action: string; actorKind: string; summary: string }>;
      snapshots: Array<{ version: number }>;
    };
    expect(all.events.map((event) => event.action)).toEqual(
      expect.arrayContaining(['node.added']),
    );
    expect(all.events.every((event) => event.actorKind === 'researcher')).toBe(true);
    expect(all.snapshots.length).toBeGreaterThan(0);

    // The query string must reach the store; a path-param read would return all.
    const added = (await (await call(`/api/projects/${id}/history?action=node.added`)).json()) as {
      events: Array<{ action: string }>;
    };
    expect(added.events.length).toBeGreaterThan(0);
    expect(added.events.every((event) => event.action === 'node.added')).toBe(true);

    const byOwner = (await (await call(`/api/projects/${id}/history?actorKind=researcher`)).json()) as {
      events: Array<{ actorKind: string }>;
    };
    expect(byOwner.events.length).toBe(all.events.length);

    const byAi = (await (await call(`/api/projects/${id}/history?actorKind=ai`)).json()) as {
      events: Array<{ actorKind: string }>;
    };
    expect(byAi.events).toEqual([]);

    // Restoring the only checkpoint returns the canvas to its state before the save.
    const version = all.snapshots[0]!.version;
    const restored = await call(`/api/projects/${id}/history/${version}/restore`, { method: 'POST' });
    expect(restored.status).toBe(200);
    const body = (await restored.json()) as { project: { canvas: Canvas } };
    expect(body.project.canvas.nodes.map((node) => node.title)).toEqual(['First']);
  });

  it('filters comments by their target object from the query string', async () => {
    const { call } = await startApp();

    let canvas = titled(emptyCanvas(), 'Comments');
    canvas = addNode(canvas, { position: { x: 0, y: 0 }, type: 'objective', title: 'Target' });
    const created = await call('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: 'Comments', canvas }),
    });
    const { id } = (await created.json()) as { id: string };
    const nodeId = canvas.nodes[0]!.id;

    const posted = await call(`/api/projects/${id}/comments`, {
      method: 'POST',
      body: JSON.stringify({ objectKind: 'node', objectId: nodeId, body: 'Tighten this.' }),
    });
    expect(posted.status).toBe(201);

    const filtered = (await (await call(`/api/projects/${id}/comments?objectKind=node&objectId=${nodeId}`)).json()) as {
      comments: Array<{ body: string }>;
    };
    expect(filtered.comments).toHaveLength(1);

    const other = (await (await call('/api/projects/' + id + '/comments?objectKind=node&objectId=missing')).json()) as {
      comments: unknown[];
    };
    expect(other.comments).toHaveLength(0);
  });
});
