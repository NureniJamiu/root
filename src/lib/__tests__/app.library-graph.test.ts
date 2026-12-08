// @vitest-environment node
/**
 * Server-side `graph.library` wiring (M1 plan D7, Requirement 14.12):
 * `loadProject` in `src/lib/app.ts` attaches the `LibraryGraphView` read from
 * `Library_Store` for `(userId, projectId)` so the server gap check (`ai.review`)
 * evaluates `source-unresolved` and `anchor-unresolved` identically to client
 * `runRules`.
 */

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { extractedProvenance } from '../../data/model/provenance';
import { addNode, connect, emptyCanvas } from '../../data/mutators';
import { runRules } from '../../data/rules';
import type { PassageAnchor } from '../../data/anchor';
import type { Canvas } from '../../data/types';
import { createRateLimiter, createSqlAiStore } from '../ai/ai-store';
import { ruleIssues } from '../ai/features';
import { deriveKeyFromSecret } from '../ai/keys';
import { readAiEnv } from '../ai/providers';
import { createAiRouter } from '../ai/routes';
import { createSearchIndex } from '../ai/search-index';
import { jsonModel } from '../ai/__tests__/mock';
import { loadProject } from '../app';
import { memoryBlobStore } from '../blob-store';
import { createDocumentStore } from '../document-store';
import { createLibraryStore } from '../library-store';
import { createProjectStore } from '../project-store';
import { memorySql } from './memory-sql';

const USER = 'user-1';
const OTHER_USER = 'user-2';
const MISSING_ENTRY_ID = '00000000-0000-4000-8000-000000000099';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

function makeAnchor(libraryEntryId: string, version: number, quote = 'Sample quote'): PassageAnchor {
  return {
    libraryEntryId,
    version,
    page: 1,
    start: 0,
    end: quote.length,
    quote,
  };
}

function setupStores() {
  const sql = memorySql();
  const blobs = memoryBlobStore();
  const library = createLibraryStore(sql, blobs);
  const projects = createProjectStore(sql, blobs);
  const documents = createDocumentStore(sql, blobs);
  return { sql, blobs, library, projects, documents };
}

async function startReviewServer(stores: ReturnType<typeof setupStores>) {
  const app = express();
  app.use((req, res, next) => {
    res.locals.userId = req.header('x-user') ?? USER;
    next();
  });
  app.use(
    '/api/ai',
    createAiRouter({
      store: createSqlAiStore(stores.sql),
      env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'test-key' }),
      cryptoKey: await deriveKeyFromSecret('test-secret'),
      defaultPlan: 'pro',
      limiter: createRateLimiter(100, 60_000),
      index: createSearchIndex(stores.sql),
      loadProject: (userId, projectId) => loadProject(stores, userId, projectId),
      buildModel: () => jsonModel({ issues: [] }),
    }),
  );
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;
  return async (projectId: string, user = USER) =>
    fetch(`${base}/review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user': user },
      body: JSON.stringify({ projectId }),
    });
}

describe('LibraryStore.graphView', () => {
  it('maps user entries to Paper_Text version sets and project inclusions to statuses, scoped by user and project', async () => {
    const { library } = setupStores();

    // Entry with two Paper_Text versions, accepted in proj-a
    const fullEntry = await library.create(USER, 'pro', { origin: 'researcher', contentState: 'full-text' });
    await library.addPaperTextVersion(USER, fullEntry.id, 'First version text', [
      { kind: 'paragraph', page: 1, start: 0, end: 18, extractable: true },
    ], 1);
    await library.addPaperTextVersion(USER, fullEntry.id, 'Second version text', [
      { kind: 'paragraph', page: 1, start: 0, end: 19, extractable: true },
    ], 1);
    await library.include(USER, 'proj-a', fullEntry.id, { status: 'accepted', origin: 'researcher' });

    // Metadata-only entry (no Paper_Text versions), candidate in proj-a, accepted in proj-b
    const metaEntry = await library.create(USER, 'pro', { origin: 'ai', contentState: 'metadata-only' });
    await library.include(USER, 'proj-a', metaEntry.id, { status: 'candidate', origin: 'ai', reason: 'Suggested' });
    await library.include(USER, 'proj-b', metaEntry.id, { status: 'accepted', origin: 'ai', reason: 'Suggested' });

    // Rejected entry in proj-a
    const rejectedEntry = await library.create(USER, 'pro', { origin: 'researcher', contentState: 'metadata-only' });
    await library.include(USER, 'proj-a', rejectedEntry.id, { status: 'rejected', origin: 'researcher' });

    // Foreign user's entry and inclusion in the same projectId must never leak
    const foreignEntry = await library.create(OTHER_USER, 'pro', { origin: 'researcher', contentState: 'full-text' });
    await library.addPaperTextVersion(OTHER_USER, foreignEntry.id, 'Foreign text', [
      { kind: 'paragraph', page: 1, start: 0, end: 12, extractable: true },
    ], 1);
    await library.include(OTHER_USER, 'proj-a', foreignEntry.id, { status: 'accepted', origin: 'researcher' });

    const viewA = await library.graphView(USER, 'proj-a');
    expect(viewA.entries.get(fullEntry.id)).toEqual(new Set([1, 2]));
    expect(viewA.entries.get(metaEntry.id)).toEqual(new Set());
    expect(viewA.entries.get(rejectedEntry.id)).toEqual(new Set());
    expect(viewA.entries.has(foreignEntry.id)).toBe(false);

    expect(viewA.inclusions.get(fullEntry.id)).toBe('accepted');
    expect(viewA.inclusions.get(metaEntry.id)).toBe('candidate');
    expect(viewA.inclusions.get(rejectedEntry.id)).toBe('rejected');
    expect(viewA.inclusions.has(foreignEntry.id)).toBe(false);

    const viewB = await library.graphView(USER, 'proj-b');
    expect(viewB.inclusions.get(metaEntry.id)).toBe('accepted');
    expect(viewB.inclusions.has(fullEntry.id)).toBe(false);
    expect(viewB.inclusions.has(rejectedEntry.id)).toBe(false);
  });
});

describe('loadProject and /api/ai/review graph.library parity', () => {
  it('returns null when the project does not exist or is owned by another user', async () => {
    const stores = setupStores();
    const created = await stores.projects.create(USER, { title: 'Mine', canvas: emptyCanvas() });

    expect(await loadProject(stores, USER, 'missing-project')).toBeNull();
    expect(await loadProject(stores, OTHER_USER, created.id)).toBeNull();
  });

  it('attaches graph.library from Library_Store so loadProject + /api/ai/review match client runRules on source-unresolved and anchor-unresolved', async () => {
    const stores = setupStores();
    const { library, projects } = stores;

    // 1. Accepted entry with Paper_Text v1 and v2
    const acceptedEntry = await library.create(USER, 'pro', { origin: 'researcher', contentState: 'full-text' });
    await library.addPaperTextVersion(USER, acceptedEntry.id, 'Sample quote from v1', [
      { kind: 'paragraph', page: 1, start: 0, end: 20, extractable: true },
    ], 1);
    await library.addPaperTextVersion(USER, acceptedEntry.id, 'Sample quote from v2', [
      { kind: 'paragraph', page: 1, start: 0, end: 20, extractable: true },
    ], 1);

    // 2. Candidate entry (not accepted -> source-unresolved)
    const candidateEntry = await library.create(USER, 'pro', { origin: 'ai', contentState: 'metadata-only' });

    // 3. Accepted metadata-only entry (no Paper_Text versions -> source ok, anchor v1 unresolved)
    const metaOnlyEntry = await library.create(USER, 'pro', { origin: 'researcher', contentState: 'metadata-only' });

    // Build a canvas exercising resolved and unresolved sources and anchors
    let canvas: Canvas = emptyCanvas();
    const withFields = (c: Canvas, nodeId: string, fields: Record<string, unknown>): Canvas => ({
      ...c,
      nodes: c.nodes.map((n) => (n.id === nodeId ? { ...n, fields } : n)),
    });
    const withEdge = (
      c: Canvas,
      edgeIndex: number,
      patch: { relationType?: Canvas['edges'][number]['relationType']; anchor?: PassageAnchor },
    ): Canvas => ({
      ...c,
      edges: c.edges.map((e, i) => (i === edgeIndex ? { ...e, ...patch } : e)),
    });

    canvas = addNode(canvas, { position: { x: 0, y: 0 }, type: 'source', title: 'Accepted source' });
    const srcAccepted = canvas.nodes[0]!.id;
    canvas = withFields(canvas, srcAccepted, { libraryEntryId: acceptedEntry.id });

    canvas = addNode(canvas, { position: { x: 200, y: 0 }, type: 'source', title: 'Candidate source' });
    const srcCandidate = canvas.nodes[1]!.id;
    canvas = withFields(canvas, srcCandidate, { libraryEntryId: candidateEntry.id });

    canvas = addNode(canvas, { position: { x: 400, y: 0 }, type: 'source', title: 'Deleted source' });
    const srcDeleted = canvas.nodes[2]!.id;
    canvas = withFields(canvas, srcDeleted, { libraryEntryId: MISSING_ENTRY_ID });

    canvas = addNode(canvas, { position: { x: 600, y: 0 }, type: 'source', title: 'Metadata-only accepted source' });
    const srcMetaOnly = canvas.nodes[3]!.id;
    canvas = withFields(canvas, srcMetaOnly, { libraryEntryId: metaOnlyEntry.id });

    // Finding with valid anchor on v1 of acceptedEntry (still valid even after v2 exists)
    canvas = addNode(canvas, {
      position: { x: 0, y: 200 },
      type: 'finding',
      title: 'Valid extracted finding',
      provenance: extractedProvenance(makeAnchor(acceptedEntry.id, 1, 'Sample quote'), { by: 'researcher' }),
    });
    const findingValid = canvas.nodes[4]!.id;

    // Finding with anchor naming a non-existent version (v99) on acceptedEntry
    canvas = addNode(canvas, {
      position: { x: 200, y: 200 },
      type: 'finding',
      title: 'Stale version finding',
      provenance: extractedProvenance(makeAnchor(acceptedEntry.id, 99, 'Sample quote'), { by: 'researcher' }),
    });
    const findingBadVersion = canvas.nodes[5]!.id;

    // Finding with anchor naming a deleted/missing entry
    canvas = addNode(canvas, {
      position: { x: 400, y: 200 },
      type: 'finding',
      title: 'Missing entry finding',
      provenance: extractedProvenance(makeAnchor(MISSING_ENTRY_ID, 1, 'Sample quote'), { by: 'researcher' }),
    });
    const findingMissingEntry = canvas.nodes[6]!.id;

    // Theme backed by source edges: one with valid anchor, one with unresolved anchor (metaOnly has no v1)
    canvas = addNode(canvas, {
      position: { x: 300, y: 400 },
      type: 'theme',
      title: 'Shared theme',
    });
    const themeId = canvas.nodes[7]!.id;

    canvas = connect(canvas, {
      source: srcAccepted,
      target: themeId,
      sourceSide: 'bottom',
      targetSide: 'top',
    });
    canvas = withEdge(canvas, 0, {
      relationType: 'supports',
      anchor: makeAnchor(acceptedEntry.id, 2, 'Sample quote'),
    });

    canvas = connect(canvas, {
      source: srcMetaOnly,
      target: themeId,
      sourceSide: 'bottom',
      targetSide: 'top',
    });
    canvas = withEdge(canvas, 1, {
      relationType: 'supports',
      anchor: makeAnchor(metaOnlyEntry.id, 1, 'Sample quote'),
    });

    // Connect findings to theme so finding-dangling does not clutter assertions
    for (const fId of [findingValid, findingBadVersion, findingMissingEntry]) {
      const idx = canvas.edges.length;
      canvas = connect(canvas, {
        source: fId,
        target: themeId,
        sourceSide: 'bottom',
        targetSide: 'top',
      });
      canvas = withEdge(canvas, idx, { relationType: 'supports' });
    }

    const project = await projects.create(USER, { title: 'Evidence Project', canvas });
    await library.include(USER, project.id, acceptedEntry.id, { status: 'accepted', origin: 'researcher' });
    await library.include(USER, project.id, candidateEntry.id, { status: 'candidate', origin: 'ai' });
    await library.include(USER, project.id, metaOnlyEntry.id, { status: 'accepted', origin: 'researcher' });

    // Load via server `loadProject`
    const loaded = await loadProject(stores, USER, project.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.graph.library).toBeDefined();

    // Client evaluates the same canvas + LibraryGraphView
    const clientLibrary = await library.graphView(USER, project.id);
    const clientIssues = runRules({ ...canvas, library: clientLibrary });
    const serverRuleIssues = ruleIssues(loaded!.graph);

    // Exact parity between client runRules and server ruleIssues
    expect(serverRuleIssues.map((i) => [i.ruleId, i.ruleVersion, i.sources])).toEqual(
      clientIssues.map((i) => [i.ruleId, i.ruleVersion, i.nodeIds.map((ideaId) => ({ kind: 'idea', ideaId }))]),
    );

    // Verify the exact source-unresolved and anchor-unresolved issues fired
    expect(
      clientIssues
        .filter((i) => i.ruleId === 'source-unresolved')
        .map((i) => i.nodeIds),
    ).toEqual([[srcCandidate], [srcDeleted]]);

    expect(
      clientIssues
        .filter((i) => i.ruleId === 'anchor-unresolved')
        .map((i) => i.nodeIds),
    ).toEqual([[findingBadVersion], [findingMissingEntry], [srcMetaOnly, themeId]]);

    // Verify through the HTTP `/api/ai/review` route as well
    const review = await startReviewServer(stores);
    const res1 = await review(project.id);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      issues: Array<{ ruleId?: string; ruleVersion?: number; sources: Array<{ kind: string; ideaId?: string }> }>;
    };
    expect(body1.issues.map((i) => [i.ruleId, i.ruleVersion, i.sources])).toEqual(
      clientIssues.map((i) => [i.ruleId, i.ruleVersion, i.nodeIds.map((ideaId) => ({ kind: 'idea', ideaId }))]),
    );

    // Accepting the candidate inclusion clears its `source-unresolved` issue on the next review
    await library.setInclusionStatus(USER, project.id, candidateEntry.id, 'accepted');
    const res2 = await review(project.id);
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      issues: Array<{ ruleId?: string; sources: Array<{ kind: string; ideaId?: string }> }>;
    };
    const unresolvedAfterAccept = body2.issues
      .filter((i) => i.ruleId === 'source-unresolved')
      .map((i) => i.sources.map((s) => s.ideaId));
    expect(unresolvedAfterAccept).toEqual([[srcDeleted]]);
  });
});
