// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { createLibraryRouter } from '../library-api';
import { createLibraryStore } from '../library-store';
import { memorySql } from './memory-sql';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/**
 * Build the Library router behind a stand-in for `app.ts`'s `requireUser`: the
 * middleware reads the signed-in user from an `x-user` header (null when it is
 * absent) exactly as the real mount puts the owner on `res.locals.userId`.
 */
async function start() {
  const sql = memorySql();
  const store = createLibraryStore(sql, memoryBlobStore());
  const app = express();
  app.use('/api/library', (req, res, next) => {
    const userId = req.header('x-user');
    if (!userId) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = userId;
    next();
  });
  app.use(
    '/api/library',
    createLibraryRouter({
      store,
      defaultPlan: 'pro',
      projectTitles: async (_userId, ids) => Object.fromEntries(ids.map((id) => [id, `Project ${id}`])),
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/library`;
  const call = (path: string, init: { method?: string; body?: unknown; user?: string | null } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'content-type': 'application/json',
        ...(init.user === null ? {} : { 'x-user': init.user ?? 'user-1' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { store, call };
}

describe('/api/library read routes', () => {
  it('rejects an unauthenticated request with 401', async () => {
    const { call } = await start();
    expect((await call('/entries', { user: null })).status).toBe(401);
    expect((await call('/entries/anything', { user: null })).status).toBe(401);
  });

  it('lists only the signed-in Researcher’s entries', async () => {
    const { store, call } = await start();
    const mine = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine' },
    });
    await store.create('user-2', 'pro', { origin: 'researcher', metadata: { title: 'Theirs' } });

    const res = await call('/entries', { user: 'user-1' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string; jobStatus: unknown; jobStage: unknown }>;
    expect(body.map((e) => e.id)).toEqual([mine.id]);
    // No job has been enqueued, so the summary carries nulls, not stale data.
    expect(body[0]).toMatchObject({ jobStatus: null, jobStage: null });
  });

  it('returns the same 404 for a missing entry and a foreign one', async () => {
    const { store, call } = await start();
    const foreign = await store.create('user-2', 'pro', { origin: 'researcher', metadata: { title: 'Theirs' } });

    const missing = await call('/entries/does-not-exist', { user: 'user-1' });
    const notOwned = await call(`/entries/${foreign.id}`, { user: 'user-1' });
    expect(missing.status).toBe(404);
    expect(notOwned.status).toBe(404);
    expect(await missing.json()).toEqual(await notOwned.json());
  });

  it('returns an owned entry with its dimensions and inclusions', async () => {
    const { store, call } = await start();
    const entry = await store.create('user-1', 'pro', {
      origin: 'researcher',
      metadata: { title: 'Mine', doi: '10.1/x' },
    });
    await store.include('user-1', 'proj-1', entry.id, { status: 'accepted', origin: 'researcher' });

    const res = await call(`/entries/${entry.id}`, { user: 'user-1' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      id: string;
      dimensions: unknown[];
      inclusions: Array<{ projectId: string; projectTitle: string | null }>;
    };
    expect(body.id).toBe(entry.id);
    expect(Array.isArray(body.dimensions)).toBe(true);
    expect(body.inclusions).toEqual([
      expect.objectContaining({ projectId: 'proj-1', projectTitle: 'Project proj-1' }),
    ]);
  });
});
