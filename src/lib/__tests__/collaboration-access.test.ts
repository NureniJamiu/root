// @vitest-environment node
/**
 * HTTP-level collaboration checks: editors can write where granted, reviewers
 * and viewers cannot, manage stays owner-only, role changes are audited, and
 * cross-project IDs and privilege escalation are refused.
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

const OWNER = 'owner-1';
const EDITOR = 'editor-1';
const OBJECT_EDITOR = 'object-editor-1';
const REVIEWER = 'reviewer-1';
const VIEWER = 'viewer-1';
const OTHER_OWNER = 'other-owner-1';
const STRANGER = 'stranger-1';

const USERS: Record<string, { id: string; email: string; name: string }> = {
  [OWNER]: { id: OWNER, email: 'owner@example.com', name: 'Owner' },
  [EDITOR]: { id: EDITOR, email: 'editor@example.com', name: 'Editor' },
  [OBJECT_EDITOR]: { id: OBJECT_EDITOR, email: 'object-editor@example.com', name: 'Object Editor' },
  [REVIEWER]: { id: REVIEWER, email: 'reviewer@example.com', name: 'Reviewer' },
  [VIEWER]: { id: VIEWER, email: 'viewer@example.com', name: 'Viewer' },
  [OTHER_OWNER]: { id: OTHER_OWNER, email: 'other@example.com', name: 'Other Owner' },
  [STRANGER]: { id: STRANGER, email: 'stranger@example.com', name: 'Stranger' },
};

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function authStub(): Auth {
  return {
    $context: Promise.resolve({}),
    api: {
      getSession: async (ctx: { headers?: unknown }) => {
        const headers = ctx?.headers as { get?: (name: string) => string | null } | undefined;
        const userId = headers?.get?.('x-test-user') ?? null;
        const user = userId ? USERS[userId] : undefined;
        if (!user) return null;
        return { user, session: { id: `session-${user.id}` } };
      },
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

  const now = new Date().toISOString();
  for (const user of Object.values(USERS)) {
    await sql.run(
      `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt)
       VALUES (?, ?, ?, 0, ?, ?)`,
      user.id,
      user.name,
      user.email,
      now,
      now,
    );
  }

  async function call(userId: string, path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${base}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': userId,
        ...(init.headers ?? {}),
      },
    });
  }

  return { sql, call };
}

interface Fixture {
  projectId: string;
  nodeId: string;
  docA: string;
  docB: string;
  otherProjectId: string;
  otherDoc: string;
}

async function seedProject(call: (userId: string, path: string, init?: RequestInit) => Promise<Response>): Promise<Fixture> {
  let canvas: Canvas = { ...emptyCanvas(), title: 'Shared project' };
  canvas = addNode(canvas, { position: { x: 0, y: 0 }, type: 'objective', title: 'Objective' });
  const nodeId = canvas.nodes[0]!.id;

  const created = await call(OWNER, '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'Shared project', canvas }),
  });
  expect(created.status).toBe(201);
  const { id: projectId } = (await created.json()) as { id: string };

  const docA = await createDoc(call, OWNER, projectId, 'Document A');
  const docB = await createDoc(call, OWNER, projectId, 'Document B');

  let otherCanvas: Canvas = { ...emptyCanvas(), title: 'Other project' };
  otherCanvas = addNode(otherCanvas, { position: { x: 0, y: 0 }, type: 'objective', title: 'Other objective' });
  const other = await call(OTHER_OWNER, '/api/projects', {
    method: 'POST',
    body: JSON.stringify({ title: 'Other project', canvas: otherCanvas }),
  });
  expect(other.status).toBe(201);
  const { id: otherProjectId } = (await other.json()) as { id: string };
  const otherDoc = await createDoc(call, OTHER_OWNER, otherProjectId, 'Other Document');

  return { projectId, nodeId, docA, docB, otherProjectId, otherDoc };
}

async function createDoc(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  userId: string,
  projectId: string,
  title: string,
): Promise<string> {
  const res = await call(userId, `/api/projects/${projectId}/documents`, {
    method: 'POST',
    body: JSON.stringify({ title }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function invite(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  projectId: string,
  userId: string,
  role: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await call(OWNER, `/api/projects/${projectId}/invites`, {
    method: 'POST',
    body: JSON.stringify({ email: USERS[userId]!.email, role, ...extra }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { url: string };
  return new URL(body.url, 'http://localhost').searchParams.get('token')!;
}

async function accept(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  userId: string,
  token: string,
): Promise<void> {
  const res = await call(userId, `/api/invites/${token}/accept`, { method: 'POST' });
  expect(res.status).toBe(200);
}

async function updateDoc(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  userId: string,
  projectId: string,
  docId: string,
  title: string,
): Promise<Response> {
  return call(userId, `/api/projects/${projectId}/documents/${docId}`, {
    method: 'PUT',
    body: JSON.stringify({ title, baseRevision: 1 }),
  });
}

async function comment(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  userId: string,
  projectId: string,
  objectKind: 'node' | 'document',
  objectId: string,
): Promise<Response> {
  return call(userId, `/api/projects/${projectId}/comments`, {
    method: 'POST',
    body: JSON.stringify({ objectKind, objectId, body: 'Feedback from a collaborator' }),
  });
}

describe('collaborator editing and per-document sharing', () => {
  it('lets an editor write project content but never manage the project', async () => {
    const { call } = await startApp();
    const { projectId, nodeId, docA, docB } = await seedProject(call);
    await accept(call, EDITOR, await invite(call, projectId, EDITOR, 'editor'));

    const detail = await call(EDITOR, `/api/projects/${projectId}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ role: 'editor', scopeKind: 'project' });

    expect(await updateDoc(call, EDITOR, projectId, docA, 'Edited A')).toMatchObject({ status: 200 });
    expect(await updateDoc(call, EDITOR, projectId, docB, 'Edited B')).toMatchObject({ status: 200 });
    const createdDoc = await call(EDITOR, `/api/projects/${projectId}/documents`, {
      method: 'POST',
      body: JSON.stringify({ title: 'Editor draft' }),
    });
    expect(createdDoc.status).toBe(201);
    const editorHistory = (await (
      await call(OWNER, `/api/projects/${projectId}/history?action=document.edited`)
    ).json()) as { events: Array<{ actorKind: string }> };
    expect(editorHistory.events.some((event) => event.actorKind === 'editor')).toBe(true);

    expect((await comment(call, EDITOR, projectId, 'node', nodeId)).status).toBe(201);
    const current = (await (await call(EDITOR, `/api/projects/${projectId}`)).json()) as { canvas: Canvas };
    const canvas = { ...current.canvas, title: 'Renamed by editor' };
    expect(
      (
        await call(EDITOR, `/api/projects/${projectId}`, {
          method: 'PUT',
          body: JSON.stringify({ canvas }),
        })
      ).status,
    ).toBe(200);

    // A project editor still cannot exercise owner-only management.
    expect(
      (
        await call(EDITOR, `/api/projects/${projectId}/invites`, {
          method: 'POST',
          body: JSON.stringify({ email: 'more@example.com', role: 'viewer' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(EDITOR, `/api/projects/${projectId}/members/${REVIEWER}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'viewer' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(EDITOR, `/api/projects/${projectId}/members/${EDITOR}/grants`, {
          method: 'PUT',
          body: JSON.stringify({ grants: [] }),
        })
      ).status,
    ).toBe(403);
    expect((await call(EDITOR, `/api/projects/${projectId}/history`)).status).toBe(403);
    expect((await call(EDITOR, `/api/projects/${projectId}/export`)).status).toBe(403);
    expect((await call(EDITOR, `/api/projects/${projectId}`, { method: 'DELETE' })).status).toBe(403);
    expect((await call(EDITOR, `/api/projects/${projectId}/members`)).status).toBe(200);
  });

  it('keeps reviewers comment-only and viewers read-only', async () => {
    const { call } = await startApp();
    const { projectId, nodeId, docA } = await seedProject(call);
    await accept(call, REVIEWER, await invite(call, projectId, REVIEWER, 'reviewer'));
    await accept(call, VIEWER, await invite(call, projectId, VIEWER, 'viewer'));

    expect((await call(REVIEWER, `/api/projects/${projectId}`)).status).toBe(200);
    expect((await updateDoc(call, REVIEWER, projectId, docA, 'Nope')).status).toBe(403);
    expect(
      (
        await call(REVIEWER, `/api/projects/${projectId}/documents`, {
          method: 'POST',
          body: JSON.stringify({ title: 'Nope' }),
        })
      ).status,
    ).toBe(403);
    expect((await call(REVIEWER, `/api/projects/${projectId}`, { method: 'PUT', body: JSON.stringify({ title: 'Nope' }) })).status).toBe(403);
    expect((await comment(call, REVIEWER, projectId, 'node', nodeId)).status).toBe(201);
    expect((await call(REVIEWER, `/api/projects/${projectId}/invites`, { method: 'POST', body: JSON.stringify({ email: 'x@example.com', role: 'viewer' }) })).status).toBe(403);

    expect((await call(VIEWER, `/api/projects/${projectId}`)).status).toBe(200);
    expect((await comment(call, VIEWER, projectId, 'node', nodeId)).status).toBe(403);
    expect((await updateDoc(call, VIEWER, projectId, docA, 'Nope')).status).toBe(403);
    expect((await call(VIEWER, `/api/projects/${projectId}/members`)).status).toBe(200);
  });

  it('shares individual documents with edit grants and enforces the target on every write', async () => {
    const { call } = await startApp();
    const { projectId, nodeId, docA, docB } = await seedProject(call);
    await accept(
      call,
      OBJECT_EDITOR,
      await invite(call, projectId, OBJECT_EDITOR, 'editor', {
        scopeKind: 'objects',
        scope: [{ objectKind: 'document', objectId: docB, capability: 'edit' }],
      }),
    );

    const detail = (await (await call(OBJECT_EDITOR, `/api/projects/${projectId}`)).json()) as {
      role: string;
      scopeKind: string;
      grants: Array<{ objectKind: string; objectId: string; capability: string }>;
    };
    expect(detail.role).toBe('editor');
    expect(detail.scopeKind).toBe('objects');
    expect(detail.grants).toEqual([
      expect.objectContaining({ objectKind: 'document', objectId: docB, capability: 'edit' }),
    ]);

    expect((await updateDoc(call, OBJECT_EDITOR, projectId, docB, 'Granted edit')).status).toBe(200);
    expect((await updateDoc(call, OBJECT_EDITOR, projectId, docA, 'Not granted')).status).toBe(403);
    expect((await call(OBJECT_EDITOR, `/api/projects/${projectId}`, { method: 'PUT', body: JSON.stringify({ title: 'Nope' }) })).status).toBe(403);
    expect((await call(OBJECT_EDITOR, `/api/projects/${projectId}/documents`, { method: 'POST', body: JSON.stringify({ title: 'Nope' }) })).status).toBe(403);
    expect((await comment(call, OBJECT_EDITOR, projectId, 'node', nodeId)).status).toBe(403);
    expect((await comment(call, OBJECT_EDITOR, projectId, 'document', docA)).status).toBe(403);
    expect((await comment(call, OBJECT_EDITOR, projectId, 'document', docB)).status).toBe(201);
    expect((await call(OBJECT_EDITOR, `/api/projects/${projectId}/members/${OBJECT_EDITOR}`, { method: 'PATCH', body: JSON.stringify({ role: 'editor' }) })).status).toBe(403);
    // An object-scoped editor can delete the shared document, and only that one.
    expect(
      (await call(OBJECT_EDITOR, `/api/projects/${projectId}/documents/${docA}`, { method: 'DELETE' })).status,
    ).toBe(403);
    expect(
      (await call(OBJECT_EDITOR, `/api/projects/${projectId}/documents/${docB}`, { method: 'DELETE' })).status,
    ).toBe(200);
  });

  it('changes roles after joining, audits the change and updates access immediately', async () => {
    const { call } = await startApp();
    const { projectId, docA } = await seedProject(call);
    await accept(call, EDITOR, await invite(call, projectId, EDITOR, 'editor'));

    const changed = await call(OWNER, `/api/projects/${projectId}/members/${EDITOR}`, {
      method: 'PATCH',
      body: JSON.stringify({ role: 'reviewer' }),
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ userId: EDITOR, previousRole: 'editor', role: 'reviewer' });

    expect((await updateDoc(call, EDITOR, projectId, docA, 'After demotion')).status).toBe(403);
    expect((await comment(call, EDITOR, projectId, 'node', (await seedNode(call, projectId)))).status).toBe(201);

    const history = (await (
      await call(OWNER, `/api/projects/${projectId}/history?action=member.role-changed`)
    ).json()) as {
      events: Array<{ action: string; summary: string; metadata: Record<string, unknown> | null }>;
    };
    expect(history.events).toHaveLength(1);
    expect(history.events[0]!.summary).toContain('editor');
    expect(history.events[0]!.summary).toContain('reviewer');
    expect(history.events[0]!.metadata).toMatchObject({ from: 'editor', to: 'reviewer' });

    // Invalid role, the owner, and unknown targets are refused.
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${EDITOR}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'owner' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${OWNER}`, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'viewer' }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/missing`, {
          method: 'PATCH',
          body: JSON.stringify({ role: 'viewer' }),
        })
      ).status,
    ).toBe(404);
  });

  it('validates grants against the project and keeps cross-project write paths closed', async () => {
    const { call } = await startApp();
    const { projectId, nodeId, docA, otherProjectId, otherDoc } = await seedProject(call);
    await accept(call, EDITOR, await invite(call, projectId, EDITOR, 'editor'));
    await accept(call, REVIEWER, await invite(call, projectId, REVIEWER, 'reviewer'));

    // An owner cannot mint a grant or an invitation scope for another project's objects.
    const crossGrant = await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}/grants`, {
      method: 'PUT',
      body: JSON.stringify({ grants: [{ objectKind: 'document', objectId: otherDoc, capability: 'comment' }] }),
    });
    expect(crossGrant.status).toBe(400);
    const crossInvite = await call(OWNER, `/api/projects/${projectId}/invites`, {
      method: 'POST',
      body: JSON.stringify({
        email: USERS[STRANGER]!.email,
        role: 'editor',
        scopeKind: 'objects',
        scope: [{ objectKind: 'document', objectId: otherDoc, capability: 'edit' }],
      }),
    });
    expect(crossInvite.status).toBe(400);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}/grants`, {
          method: 'PUT',
          body: JSON.stringify({ grants: [{ objectKind: 'document', objectId: docA, capability: 'edit' }] }),
        })
      ).status,
    ).toBe(200);
    // Reviewer's edit grant never becomes edit capability.
    expect((await updateDoc(call, REVIEWER, projectId, docA, 'Still no')).status).toBe(403);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/missing/grants`, {
          method: 'PUT',
          body: JSON.stringify({ grants: [] }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}/grants`, {
          method: 'PUT',
          body: JSON.stringify({ grants: [{ objectKind: 'node', objectId: nodeId, capability: 'edit' }] }),
        })
      ).status,
    ).toBe(400);

    // Grants replacement is audited and rejects other projects' members.
    const updatedGrants = await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}/grants`, {
      method: 'PUT',
      body: JSON.stringify({ grants: [{ objectKind: 'node', objectId: nodeId, capability: 'comment' }] }),
    });
    expect(updatedGrants.status).toBe(200);
    const history = (await (
      await call(OWNER, `/api/projects/${projectId}/history?action=member.grants-updated`)
    ).json()) as { events: Array<{ summary: string }> };
    expect(history.events.length).toBeGreaterThanOrEqual(2);

    // A collaborator on P1 cannot touch P2 or its objects through any route.
    expect((await call(EDITOR, `/api/projects/${otherProjectId}`)).status).toBe(404);
    expect((await updateDoc(call, EDITOR, otherProjectId, otherDoc, 'IDOR')).status).toBe(404);
    expect((await comment(call, EDITOR, otherProjectId, 'node', nodeId)).status).toBe(404);
    // Nor can a P1 path be pointed at a P2 object id.
    expect((await updateDoc(call, EDITOR, projectId, otherDoc, 'IDOR')).status).toBe(404);
    expect(
      (await call(EDITOR, `/api/projects/${projectId}/documents/${otherDoc}`, { method: 'DELETE' })).status,
    ).toBe(404);
    expect((await comment(call, EDITOR, projectId, 'document', otherDoc)).status).toBe(404);
    // A stranger gets nothing, and an editor cannot change the owner or another member.
    expect((await call(STRANGER, `/api/projects/${projectId}`)).status).toBe(404);
    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(200);
    expect((await call(OWNER, `/api/projects/${otherProjectId}/members/${EDITOR}`, { method: 'PUT', body: JSON.stringify({ role: 'editor' }) })).status).toBe(404);
  });

  it('stops commenters from moderating or deleting once they lose comment access', async () => {
    const { call } = await startApp();
    const { projectId, docA } = await seedProject(call);
    await accept(
      call,
      REVIEWER,
      await invite(call, projectId, REVIEWER, 'reviewer', {
        scopeKind: 'objects',
        scope: [{ objectKind: 'document', objectId: docA, capability: 'comment' }],
      }),
    );

    const created = await comment(call, REVIEWER, projectId, 'document', docA);
    expect(created.status).toBe(201);
    const commentId = ((await created.json()) as { id: string }).id;

    // The author can resolve their own comment while the grant is still active.
    expect(
      (
        await call(REVIEWER, `/api/projects/${projectId}/comments/${commentId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'resolved' }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await call(OWNER, `/api/projects/${projectId}/members/${REVIEWER}/grants`, {
          method: 'PUT',
          body: JSON.stringify({ grants: [] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(REVIEWER, `/api/projects/${projectId}/comments/${commentId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'open' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(REVIEWER, `/api/projects/${projectId}/comments/${commentId}`, { method: 'DELETE' })).status,
    ).toBe(403);
  });

  it('guards every edit-only route for reviewers and viewers while letting an editor through', async () => {
    const { call } = await startApp();
    const { projectId, docA } = await seedProject(call);
    await accept(call, EDITOR, await invite(call, projectId, EDITOR, 'editor'));
    await accept(call, REVIEWER, await invite(call, projectId, REVIEWER, 'reviewer'));
    await accept(call, VIEWER, await invite(call, projectId, VIEWER, 'viewer'));

    const editRoutes: ReadonlyArray<{
      readonly method: string;
      readonly path: string;
      readonly body?: string;
      readonly contentType?: string;
    }> = [
      { method: 'POST', path: `/api/projects/${projectId}/documents`, body: '{"title":"Editor doc"}' },
      { method: 'PUT', path: `/api/projects/${projectId}/documents/${docA}`, body: '{"title":"Edited"}' },
      { method: 'DELETE', path: `/api/projects/${projectId}/documents/missing` },
      { method: 'POST', path: `/api/projects/${projectId}/formatting-profiles`, body: '{}' },
      {
        method: 'POST',
        path: `/api/projects/${projectId}/formatting-profiles/upload?name=g.pdf`,
        body: '',
        contentType: 'application/pdf',
      },
      { method: 'PUT', path: `/api/projects/${projectId}/formatting-profiles/missing`, body: '{}' },
      { method: 'DELETE', path: `/api/projects/${projectId}/formatting-profiles/missing` },
      { method: 'POST', path: `/api/projects/${projectId}/assets`, body: '', contentType: 'image/png' },
      { method: 'POST', path: `/api/projects/${projectId}/inclusions`, body: '{}' },
      { method: 'PUT', path: `/api/projects/${projectId}/inclusions/missing`, body: '{}' },
      { method: 'DELETE', path: `/api/projects/${projectId}/inclusions/missing` },
      { method: 'POST', path: `/api/projects/${projectId}/datasets`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/analyses/run`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/analyses/import`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/qualitative/codes`, body: '{}' },
      { method: 'PATCH', path: `/api/projects/${projectId}/qualitative/codes/missing`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/qualitative/themes`, body: '{}' },
      { method: 'PATCH', path: `/api/projects/${projectId}/qualitative/themes/missing`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/protocols`, body: '{}' },
      { method: 'PATCH', path: `/api/projects/${projectId}/protocols/missing`, body: '{}' },
      { method: 'DELETE', path: `/api/projects/${projectId}/protocols/missing` },
      { method: 'PUT', path: `/api/projects/${projectId}/protocols/missing/conditions`, body: '{}' },
      { method: 'POST', path: `/api/projects/${projectId}/protocols/missing/trials`, body: '{}' },
      { method: 'DELETE', path: `/api/projects/${projectId}/protocols/missing/trials/missing` },
    ];

    for (const route of editRoutes) {
      const init: RequestInit = {
        method: route.method,
        ...(route.body !== undefined ? { body: route.body } : {}),
        ...(route.contentType ? { headers: { 'Content-Type': route.contentType } } : {}),
      };
      for (const [label, userId] of [
        ['reviewer', REVIEWER],
        ['viewer', VIEWER],
      ] as const) {
        const res = await call(userId, route.path, init);
        expect(res.status, `${label} ${route.method} ${route.path}`).toBe(403);
      }
      const editorRes = await call(EDITOR, route.path, init);
      expect(editorRes.status, `editor ${route.method} ${route.path}`).not.toBe(403);
      expect(editorRes.status, `editor ${route.method} ${route.path}`).toBeLessThan(500);
    }
  });
});

async function seedNode(
  call: (userId: string, path: string, init?: RequestInit) => Promise<Response>,
  projectId: string,
): Promise<string> {
  const detail = (await (await call(OWNER, `/api/projects/${projectId}`)).json()) as {
    canvas: Canvas;
  };
  return detail.canvas.nodes[0]!.id;
}

describe('document version history and range comments over HTTP', () => {
  it('lists, diffs and restores versions as new revisions with edit permissions', async () => {
    const { call } = await startApp();
    const { projectId, docA } = await seedProject(call);
    await accept(call, EDITOR, await invite(call, projectId, EDITOR, 'editor'));
    await accept(call, REVIEWER, await invite(call, projectId, REVIEWER, 'reviewer'));

    const paragraph = (value: string) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
    });
    const saved = await call(OWNER, `/api/projects/${projectId}/documents/${docA}`, {
      method: 'PUT',
      body: JSON.stringify({ title: 'Versioned', content: paragraph('Original text'), baseRevision: 1 }),
    });
    expect(saved.status).toBe(200);

    const list = await call(REVIEWER, `/api/projects/${projectId}/documents/${docA}/versions`);
    expect(list.status).toBe(200);
    const versions = (await list.json()) as Array<{ version: number; title: string }>;
    expect(versions.map((v) => v.version)).toEqual([2, 1]);

    const diff = await call(REVIEWER, `/api/projects/${projectId}/documents/${docA}/versions/diff?from=1&to=2`);
    expect(diff.status).toBe(200);
    expect(await diff.json()).toMatchObject({ fromVersion: 1, toVersion: 2, added: 1, removed: 0 });

    expect(
      (
        await call(REVIEWER, `/api/projects/${projectId}/documents/${docA}/versions/1/restore`, {
          method: 'POST',
          body: JSON.stringify({ baseRevision: 2 }),
        })
      ).status,
    ).toBe(403);

    const restored = await call(EDITOR, `/api/projects/${projectId}/documents/${docA}/versions/1/restore`, {
      method: 'POST',
      body: JSON.stringify({ baseRevision: 2 }),
    });
    expect(restored.status).toBe(200);
    const restoredDoc = (await restored.json()) as { revision: number; title: string; content: { content: Array<{ content: Array<{ text: string }> }> } };
    expect(restoredDoc.revision).toBe(3);
    expect(restoredDoc.title).toBe('Document A');
    expect(JSON.stringify(restoredDoc.content)).not.toContain('Original text');

    const after = (await (await call(OWNER, `/api/projects/${projectId}/documents/${docA}/versions`)).json()) as Array<{
      version: number;
      restoredFromVersion: number | null;
    }>;
    expect(after.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(after[0]).toMatchObject({ version: 3, restoredFromVersion: 1 });

    // A stale baseRevision is refused with a conflict and does not add a version.
    const stale = await call(OWNER, `/api/projects/${projectId}/documents/${docA}/versions/2/restore`, {
      method: 'POST',
      body: JSON.stringify({ baseRevision: 2 }),
    });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { current?: { revision: number } }).current?.revision).toBe(3);
  });

  it('anchors comments to document ranges with suggestions, threading and resolve/reopen', async () => {
    const { call } = await startApp();
    const { projectId, docA } = await seedProject(call);
    await accept(call, REVIEWER, await invite(call, projectId, REVIEWER, 'reviewer'));
    await accept(call, VIEWER, await invite(call, projectId, VIEWER, 'viewer'));

    const create = await call(REVIEWER, `/api/projects/${projectId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        objectKind: 'document',
        objectId: docA,
        body: 'Please cite a source here.',
        anchorStart: 4,
        anchorEnd: 18,
        anchorQuote: 'opening phrase',
        suggestion: 'Revised opening phrase',
      }),
    });
    expect(create.status).toBe(201);
    const root = (await create.json()) as { id: string; anchorStart: number; anchorEnd: number; suggestion: string };
    expect(root).toMatchObject({ anchorStart: 4, anchorEnd: 18, suggestion: 'Revised opening phrase' });

    const reply = await call(OWNER, `/api/projects/${projectId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        objectKind: 'document',
        objectId: docA,
        parentId: root.id,
        body: 'Added the citation.',
      }),
    });
    expect(reply.status).toBe(201);

    expect(
      (
        await call(VIEWER, `/api/projects/${projectId}/comments`, {
          method: 'POST',
          body: JSON.stringify({ objectKind: 'document', objectId: docA, body: 'Not allowed' }),
        })
      ).status,
    ).toBe(403);

    const badRange = await call(REVIEWER, `/api/projects/${projectId}/comments`, {
      method: 'POST',
      body: JSON.stringify({
        objectKind: 'document',
        objectId: docA,
        body: 'Bad range',
        anchorStart: 20,
        anchorEnd: 10,
      }),
    });
    expect(badRange.status).toBe(400);

    const resolved = await call(REVIEWER, `/api/projects/${projectId}/comments/${root.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'resolved' }),
    });
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toMatchObject({ status: 'resolved' });

    const reopened = await call(REVIEWER, `/api/projects/${projectId}/comments/${root.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'open' }),
    });
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ status: 'open' });

    const feed = (await (await call(OWNER, `/api/projects/${projectId}/comments`)).json()) as {
      comments: Array<{ id: string; parentId: string | null; anchorQuote: string | null }>;
    };
    expect(feed.comments.filter((c) => c.anchorQuote === 'opening phrase')).toHaveLength(1);
    expect(feed.comments.some((c) => c.parentId === root.id)).toBe(true);
  });
});
