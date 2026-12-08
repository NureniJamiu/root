// @vitest-environment node
/**
 * Integration tests for `ai.discover` with a mocked LanguageModel and
 * Scholarly_Registry (Task 12.8).
 *
 * Exercises `POST /api/ai/discover` via `createAiRouter` (and `discoverLiterature`
 * directly for the registry-timeout path) against a real SQLite `LibraryStore`
 * and real `AiStore`.
 *
 * Covers:
 *   1. Hallucinated works (refs not in the registry response) are dropped and
 *      never created; surviving works copy Publication_Metadata unchanged from
 *      the registry response, are capped at ≤10, and are stored with
 *      `origin: 'ai'`, `contentState: 'metadata-only'`,
 *      `sourceQuality: 'not-assessed'`, and a `candidate` inclusion with
 *      `origin: 'ai'`, `relevance: 'not-assessed'`, and a plain-text reason
 *      (Requirements 15.1, 15.2, 15.3).
 *   2. Works already included in the project (`accepted`, `candidate`, or
 *      `rejected`) are skipped without creating duplicates or overwriting
 *      existing inclusions; works already in the user's library (by
 *      Normalised_DOI) in another project link to the existing entry without
 *      creating a new entry (Requirement 15.7).
 *   3. Plan refusal (Free plan) returns 403 `upgrade`, makes zero registry or
 *      model calls, creates nothing, and charges zero usage (Requirement 15.10).
 *   4. Registry failure (`unreachable`, thrown error, or timeout) returns 502,
 *      creates zero entries/inclusions, leaves existing inclusions unchanged,
 *      and charges zero usage (Requirement 15.11).
 *   5. Project with no framing card (`topic`/`problem`/`objective`/
 *      `research-question`) returns 400 `invalid`, makes zero registry or model
 *      calls, creates nothing, and charges zero usage (Requirement 15.10).
 */

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Database from 'better-sqlite3';
import express from 'express';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../../blob-store';
import { createLibraryStore } from '../../library-store';
import type { LibraryStore } from '../../library-store';
import { ensureSchema } from '../../schema';
import type { RegistryRecord, ScholarlyRegistry } from '../../scholarly-registry';
import { sqliteSql } from '../../sql';
import { createRateLimiter, createSqlAiStore } from '../ai-store';
import type { AiStore } from '../ai-store';
import { DISCOVER_REASON_MAX, DISCOVER_WORKS_MAX } from '../contracts';
import type { DiscoverOutput, PromptCanvas } from '../contracts';
import { RegistryUnavailableError, discoverLiterature } from '../features';
import { deriveKeyFromSecret } from '../keys';
import type { AiModel } from '../models';
import type { Plan } from '../plans';
import type { LoadedProject } from '../project-content';
import { readAiEnv } from '../providers';
import { createAiRouter } from '../routes';
import { jsonModel, usage } from './mock';

const USER = 'user-discover-1';
const PROJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROJECT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function createStores() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const blobs = sqliteBlobStore(sql);
  const library = createLibraryStore(sql, blobs);
  const aiStore = createSqlAiStore(sql);
  return { sql, blobs, library, aiStore };
}

function makeProject(
  nodes: PromptCanvas['nodes'],
  title = 'Sleep and Memory Consolidation',
): LoadedProject {
  const canvas: PromptCanvas = { title, nodes, edges: [] };
  return {
    title,
    canvas,
    documents: [],
    graph: {
      nodes: nodes.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body })),
      edges: [],
    },
  };
}

const FRAMING_PROJECT = makeProject([
  {
    id: '11111111-1111-4111-8111-111111111111',
    type: 'topic',
    title: 'Sleep spindles and memory consolidation',
    body: 'Role of NREM sleep spindles in overnight declarative recall.',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    type: 'research-question',
    title: 'Does afternoon napping improve paired-associate retention?',
    body: '',
  },
]);

function makeRecord(n: number, overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    title: `Scholarly Work ${n}: Sleep Spindles Study`,
    authors: [`Author ${n}A`, `Author ${n}B`],
    year: 2020 + (n % 5),
    container: `Journal of Sleep Research ${n}`,
    doi: `10.1000/sleep-${n}`,
    url: `https://example.org/papers/sleep-${n}`,
    volume: String(10 + n),
    issue: '2',
    pages: `${n * 10}-${n * 10 + 9}`,
    kind: 'article',
    openAccess: n % 2 === 0,
    ...overrides,
  };
}

function registryReturning(records: readonly RegistryRecord[]): {
  registry: ScholarlyRegistry;
  queries: string[];
} {
  const queries: string[] = [];
  const registry: ScholarlyRegistry = {
    lookupByDoi: async () => ({ outcome: 'not-found' }),
    lookupByTitle: async () => ({ outcome: 'not-found' }),
    search: async (query) => {
      queries.push(query);
      if (records.length === 0) return { outcome: 'not-found' };
      if (records.length === 1) return { outcome: 'found', record: records[0]! };
      return { outcome: 'ambiguous', candidates: [...records] };
    },
  };
  return { registry, queries };
}

function countingModel(output: DiscoverOutput): {
  model: MockLanguageModelV4;
  getGenerateCalls: () => number;
  prompts: Array<Array<{ role: string; content: unknown }>>;
} {
  let generateCalls = 0;
  const prompts: Array<Array<{ role: string; content: unknown }>> = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      generateCalls += 1;
      prompts.push(options.prompt as unknown as Array<{ role: string; content: unknown }>);
      return {
        content: [{ type: 'text', text: JSON.stringify(output) }],
        finishReason: { unified: 'stop', raw: undefined },
        usage: usage(180, 90),
        warnings: [],
      };
    },
  });
  return { model, getGenerateCalls: () => generateCalls, prompts };
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text: unknown }).text) : ''))
      .join('');
  }
  return '';
}

interface HttpSetup {
  library: LibraryStore;
  aiStore: AiStore;
  registry: ScholarlyRegistry;
  projects?: Record<string, LoadedProject>;
  model?: LanguageModel;
  plan?: Plan;
  env?: Record<string, string>;
}

async function startDiscoverServer(setup: HttpSetup) {
  const modelCalls: Array<{ model: AiModel; apiKey: string }> = [];
  const projects = setup.projects ?? { [PROJECT_A]: FRAMING_PROJECT };

  const app = express();
  app.use((req, res, next) => {
    res.locals.userId = req.header('x-user') ?? USER;
    next();
  });
  app.use(
    '/api/ai',
    createAiRouter({
      store: setup.aiStore,
      library: setup.library,
      registry: setup.registry,
      loadProject: async (_userId, projectId) => projects[projectId] ?? null,
      env: readAiEnv(setup.env ?? { GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
      cryptoKey: await deriveKeyFromSecret('test-secret'),
      defaultPlan: setup.plan ?? 'pro',
      limiter: createRateLimiter(100, 60_000),
      now: () => new Date('2026-06-15T12:00:00.000Z'),
      buildModel: (model, apiKey) => {
        modelCalls.push({ model, apiKey });
        return setup.model ?? jsonModel({ works: [] });
      },
    }),
  );

  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;

  const postDiscover = (projectId: string, user = USER) =>
    fetch(`${base}/discover`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user': user },
      body: JSON.stringify({ projectId }),
    });

  return { modelCalls, postDiscover };
}

/* -------------------------------------------------------------------------- */
/* 1. Hallucinated works dropped; registry metadata unchanged; cap ≤10        */
/* -------------------------------------------------------------------------- */

describe('ai.discover integration — hallucination filtering, unchanged metadata, and cap ≤10 (Req 15.1–15.3)', () => {
  it('drops works whose ref is not in the registry response and persists surviving works with unchanged metadata and candidate AI inclusions', async () => {
    const { library, aiStore } = createStores();
    const rec1 = makeRecord(1, {
      title: 'Fast Sleep Spindles Support Declarative Consolidation',
      authors: ['E. Mölle', 'J. Born'],
      year: 2021,
      doi: '10.1000/spindles-2021',
    });
    const rec2 = makeRecord(2, {
      title: 'Daytime Naps Enhance Paired-Associate Retention',
      authors: ['M. Lahl', 'C. Wispel'],
      year: 2023,
      doi: '10.1000/naps-2023',
    });
    const rec3 = makeRecord(3, {
      title: 'Unselected Registry Paper',
      doi: '10.1000/unselected-3',
    });

    const { registry, queries } = registryReturning([rec1, rec2, rec3]);
    const { model, prompts } = countingModel({
      works: [
        {
          ref: 'W1',
          reason: 'Directly examines Sleep spindles and memory consolidation during NREM sleep.',
          cardRefs: ['I1'],
        },
        {
          // Hallucinated out-of-range ref
          ref: 'W99',
          reason: 'Hallucinated landmark study on sleep spindles.',
          cardRefs: ['I1'],
        },
        {
          // Invalid zero ref
          ref: 'W0',
          reason: 'Another fabricated reference.',
        },
        {
          ref: 'W2',
          reason: 'Tests whether afternoon napping improves paired-associate retention.',
          cardRefs: ['I2'],
        },
        {
          // Duplicate of W1
          ref: 'W1',
          reason: 'Duplicate proposal for W1.',
        },
        {
          // Completely bogus ref string
          ref: 'DOI:10.9999/invented',
          reason: 'Invented work not in registry.',
        },
      ],
    });

    const { postDiscover } = await startDiscoverServer({ library, aiStore, registry, model });
    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(queries.length).toBeGreaterThanOrEqual(1);
    expect(body.projectId).toBe(PROJECT_A);
    expect(body.discardedCount).toBe(4);
    expect(body.skippedCount).toBe(0);
    expect(body.candidates).toHaveLength(2);

    // Verify prompt isolates registry works as untrusted data.
    expect(prompts).toHaveLength(1);
    const systemText = messageText(prompts[0]!.find((m) => m.role === 'system')?.content);
    const userText = messageText(prompts[0]!.find((m) => m.role === 'user')?.content);
    expect(systemText).toContain('<untrusted-registry-works>');
    expect(userText).toContain('<untrusted-registry-works>');

    // Verify surviving entries & inclusions in response and in LibraryStore.
    const expectedRecords = [rec1, rec2];
    const storedEntries = await library.list(USER);
    expect(storedEntries).toHaveLength(2);

    const storedInclusions = await library.listInclusions(USER, PROJECT_A);
    expect(storedInclusions).toHaveLength(2);

    for (let i = 0; i < expectedRecords.length; i += 1) {
      const candidate = body.candidates[i];
      const expected = expectedRecords[i]!;

      expect(candidate.linkedExisting).toBe(false);
      expect(candidate.entry.origin).toBe('ai');
      expect(candidate.entry.contentState).toBe('metadata-only');
      expect(candidate.entry.sourceQuality).toBe('not-assessed');
      expect(candidate.entry.metadata).toEqual(expected);

      expect(candidate.inclusion.status).toBe('candidate');
      expect(candidate.inclusion.origin).toBe('ai');
      expect(candidate.inclusion.relevance).toBe('not-assessed');
      expect(typeof candidate.inclusion.reason).toBe('string');
      expect(candidate.inclusion.reason.length).toBeGreaterThan(0);
      expect(candidate.inclusion.reason.length).toBeLessThanOrEqual(DISCOVER_REASON_MAX);

      // Confirm persisted rows match response.
      const dbEntry = await library.get(USER, candidate.entry.id);
      expect(dbEntry?.metadata).toEqual(expected);
      expect(dbEntry?.origin).toBe('ai');
      expect(dbEntry?.contentState).toBe('metadata-only');
      expect(dbEntry?.sourceQuality).toBe('not-assessed');

      const dbInc = storedInclusions.find((inc) => inc.entryId === candidate.entry.id);
      expect(dbInc).toBeDefined();
      expect(dbInc?.status).toBe('candidate');
      expect(dbInc?.origin).toBe('ai');
      expect(dbInc?.relevance).toBe('not-assessed');
      expect(dbInc?.reason).toBe(candidate.inclusion.reason);
    }

    // Usage recorded once for the successful call.
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(1);
  });

  it('caps discovered candidates at ≤10 when the registry returns more than 10 works', async () => {
    const { library, aiStore } = createStores();
    const records = Array.from({ length: 14 }, (_, i) => makeRecord(i + 1));
    const { registry } = registryReturning(records);

    const { model } = countingModel({
      works: Array.from({ length: DISCOVER_WORKS_MAX }, (_, i) => ({
        ref: `W${i + 1}`,
        reason: `Relates to Sleep spindles and memory consolidation (paper ${i + 1}).`,
        cardRefs: ['I1'],
      })),
    });

    const { postDiscover } = await startDiscoverServer({ library, aiStore, registry, model });
    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.candidates).toHaveLength(DISCOVER_WORKS_MAX);
    expect(body.candidates.length).toBeLessThanOrEqual(10);
    expect(await library.list(USER)).toHaveLength(DISCOVER_WORKS_MAX);
    expect(await library.listInclusions(USER, PROJECT_A)).toHaveLength(DISCOVER_WORKS_MAX);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Already-included works skipped; other-project library entries linked    */
/* -------------------------------------------------------------------------- */

describe('ai.discover integration — skipping already-included works and linking by Normalised_DOI (Req 15.7)', () => {
  it('skips works already included in the project (accepted/candidate/rejected) and links existing library entries from another project without creating duplicates', async () => {
    const { library, aiStore } = createStores();

    // Seed 3 entries already included in PROJECT_A under each Inclusion_Status.
    const acceptedEntry = await library.create(USER, 'pro', {
      contentState: 'full-text',
      origin: 'researcher',
      metadata: { title: 'Existing Accepted Paper', doi: '10.1000/accepted-1' },
    });
    const acceptedInc = await library.include(USER, PROJECT_A, acceptedEntry.id, {
      status: 'accepted',
      origin: 'researcher',
    });

    const candidateEntry = await library.create(USER, 'pro', {
      contentState: 'metadata-only',
      origin: 'ai',
      metadata: { title: 'Existing Candidate Paper', doi: '10.1000/candidate-2' },
    });
    const candidateInc = await library.include(USER, PROJECT_A, candidateEntry.id, {
      status: 'candidate',
      origin: 'ai',
      reason: 'Prior AI suggestion reason',
    });

    const rejectedEntry = await library.create(USER, 'pro', {
      contentState: 'metadata-only',
      origin: 'ai',
      metadata: { title: 'Existing Rejected Paper', doi: '10.1000/rejected-3' },
    });
    const rejectedInc = await library.include(USER, PROJECT_A, rejectedEntry.id, {
      status: 'rejected',
      origin: 'ai',
      reason: 'Previously rejected by researcher',
    });

    // Seed 1 entry in the user's library included ONLY in PROJECT_B.
    const otherProjEntry = await library.create(USER, 'pro', {
      contentState: 'full-text',
      origin: 'researcher',
      metadata: { title: 'Paper From Another Project', doi: '10.1000/other-proj-4' },
    });
    await library.update(USER, otherProjEntry.id, { sourceQuality: 'high' });
    const otherProjInc = await library.include(USER, PROJECT_B, otherProjEntry.id, {
      status: 'accepted',
      origin: 'researcher',
    });

    // Registry returns all 4 existing DOIs (with varied casing/URL prefix) plus 1 brand-new work.
    const regAccepted = makeRecord(1, { doi: 'https://doi.org/10.1000/ACCEPTED-1' });
    const regCandidate = makeRecord(2, { doi: '10.1000/candidate-2' });
    const regRejected = makeRecord(3, { doi: 'doi:10.1000/REJECTED-3' });
    const regOtherProj = makeRecord(4, { doi: 'HTTPS://DOI.ORG/10.1000/OTHER-PROJ-4' });
    const regBrandNew = makeRecord(5, {
      title: 'Brand New Discovered Paper',
      doi: '10.1000/brand-new-5',
    });

    const { registry } = registryReturning([
      regAccepted,
      regCandidate,
      regRejected,
      regOtherProj,
      regBrandNew,
    ]);

    const { model } = countingModel({
      works: [
        { ref: 'W1', reason: 'Relevant to Sleep spindles and memory consolidation.' },
        { ref: 'W2', reason: 'Relevant to Sleep spindles and memory consolidation.' },
        { ref: 'W3', reason: 'Relevant to Sleep spindles and memory consolidation.' },
        { ref: 'W4', reason: 'Relevant to Does afternoon napping improve paired-associate retention?' },
        { ref: 'W5', reason: 'Relevant to Sleep spindles and memory consolidation.' },
      ],
    });

    const { postDiscover } = await startDiscoverServer({ library, aiStore, registry, model });
    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.skippedCount).toBe(3);
    expect(body.discardedCount).toBe(0);
    expect(body.candidates).toHaveLength(2);

    // 1) Entry from PROJECT_B was linked without creating a new LibraryEntry.
    const linked = body.candidates.find(
      (c: { entry: { id: string } }) => c.entry.id === otherProjEntry.id,
    );
    expect(linked).toBeDefined();
    expect(linked.linkedExisting).toBe(true);
    expect(linked.entry.contentState).toBe('full-text');
    expect(linked.entry.origin).toBe('researcher');
    expect(linked.entry.sourceQuality).toBe('high');
    expect(linked.inclusion.status).toBe('candidate');
    expect(linked.inclusion.origin).toBe('ai');
    expect(linked.inclusion.relevance).toBe('not-assessed');

    // 2) Brand-new work created a new metadata-only ai-origin LibraryEntry.
    const created = body.candidates.find(
      (c: { entry: { id: string } }) => c.entry.id !== otherProjEntry.id,
    );
    expect(created).toBeDefined();
    expect(created.linkedExisting).toBe(false);
    expect(created.entry.contentState).toBe('metadata-only');
    expect(created.entry.origin).toBe('ai');
    expect(created.entry.sourceQuality).toBe('not-assessed');
    expect(created.entry.metadata).toEqual(regBrandNew);
    expect(created.inclusion.status).toBe('candidate');
    expect(created.inclusion.origin).toBe('ai');

    // Total entries grew by exactly 1 (4 seeded + 1 brand-new = 5).
    expect(await library.list(USER)).toHaveLength(5);

    // Existing inclusions in PROJECT_A were not overwritten.
    const projAInclusions = await library.listInclusions(USER, PROJECT_A);
    expect(projAInclusions).toHaveLength(5);
    expect(projAInclusions.find((i) => i.entryId === acceptedEntry.id)).toEqual(acceptedInc);
    expect(projAInclusions.find((i) => i.entryId === candidateEntry.id)).toEqual(candidateInc);
    expect(projAInclusions.find((i) => i.entryId === rejectedEntry.id)).toEqual(rejectedInc);

    // Existing inclusion in PROJECT_B was untouched.
    const projBInclusions = await library.listInclusions(USER, PROJECT_B);
    expect(projBInclusions).toEqual([otherProjInc]);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Plan refusal (Free plan)                                                */
/* -------------------------------------------------------------------------- */

describe('ai.discover integration — plan refusal (Req 15.10)', () => {
  it('returns 403 upgrade for a Free plan user, makes zero registry or model calls, and creates nothing', async () => {
    const { library, aiStore } = createStores();
    const { registry, queries } = registryReturning([makeRecord(1)]);
    const { model, getGenerateCalls } = countingModel({
      works: [{ ref: 'W1', reason: 'Should never be called.' }],
    });

    const { modelCalls, postDiscover } = await startDiscoverServer({
      library,
      aiStore,
      registry,
      model,
      plan: 'free',
    });

    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(403);

    const body = await res.json();
    expect(body.code).toBe('upgrade');
    expect(body.feature).toBe('ai.discover');

    expect(queries).toHaveLength(0);
    expect(modelCalls).toHaveLength(0);
    expect(getGenerateCalls()).toBe(0);
    expect(await library.list(USER)).toHaveLength(0);
    expect(await library.listInclusions(USER, PROJECT_A)).toHaveLength(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Registry failure (unreachable, error, timeout)                          */
/* -------------------------------------------------------------------------- */

describe('ai.discover integration — registry failure and timeout (Req 15.11)', () => {
  it('returns 502, creates zero entries/inclusions, preserves existing inclusions, and charges zero when registry is unreachable', async () => {
    const { library, aiStore } = createStores();

    // Seed an existing inclusion so we verify it remains untouched on failure.
    const existing = await library.create(USER, 'pro', {
      contentState: 'metadata-only',
      origin: 'researcher',
      metadata: { title: 'Pre-existing Paper', doi: '10.1000/pre-existing' },
    });
    const existingInc = await library.include(USER, PROJECT_A, existing.id, {
      status: 'accepted',
      origin: 'researcher',
    });

    const unreachableRegistry: ScholarlyRegistry = {
      lookupByDoi: async () => ({ outcome: 'unreachable', reason: 'HTTP 503' }),
      lookupByTitle: async () => ({ outcome: 'unreachable', reason: 'HTTP 503' }),
      search: async () => ({ outcome: 'unreachable', reason: 'OpenAlex returned HTTP 503' }),
    };

    const { model, getGenerateCalls } = countingModel({
      works: [{ ref: 'W1', reason: 'Should never run.' }],
    });

    const { postDiscover } = await startDiscoverServer({
      library,
      aiStore,
      registry: unreachableRegistry,
      model,
    });

    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(502);

    const body = await res.json();
    expect(body.code).toBe('provider');
    expect(body.error).toMatch(/unavailable|could not be retrieved/i);

    expect(getGenerateCalls()).toBe(0);
    expect(await library.list(USER)).toHaveLength(1);
    expect(await library.listInclusions(USER, PROJECT_A)).toEqual([existingInc]);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('returns 502 and creates nothing when the registry throws a network error', async () => {
    const { library, aiStore } = createStores();
    const throwingRegistry: ScholarlyRegistry = {
      lookupByDoi: async () => {
        throw new Error('ECONNREFUSED');
      },
      lookupByTitle: async () => {
        throw new Error('ECONNREFUSED');
      },
      search: async () => {
        throw new Error('ECONNREFUSED');
      },
    };

    const { model, getGenerateCalls } = countingModel({ works: [] });
    const { postDiscover } = await startDiscoverServer({
      library,
      aiStore,
      registry: throwingRegistry,
      model,
    });

    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('provider');

    expect(getGenerateCalls()).toBe(0);
    expect(await library.list(USER)).toHaveLength(0);
    expect(await library.listInclusions(USER, PROJECT_A)).toHaveLength(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('throws RegistryUnavailableError with zero model calls when the registry times out', async () => {
    const hangingRegistry: ScholarlyRegistry = {
      lookupByDoi: () => new Promise(() => undefined),
      lookupByTitle: () => new Promise(() => undefined),
      search: () => new Promise(() => undefined),
    };

    const { model, getGenerateCalls } = countingModel({ works: [] });

    await expect(
      discoverLiterature(model, {
        canvas: FRAMING_PROJECT.canvas,
        registry: hangingRegistry,
        registryTimeoutMs: 50,
      }),
    ).rejects.toBeInstanceOf(RegistryUnavailableError);

    expect(getGenerateCalls()).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Project with no framing card                                            */
/* -------------------------------------------------------------------------- */

describe('ai.discover integration — missing framing cards (Req 15.10)', () => {
  it('returns 400 invalid, makes zero registry or model calls, creates nothing, and charges zero when the project has no framing card', async () => {
    const { library, aiStore } = createStores();
    const noFramingProject = makeProject(
      [
        {
          id: '33333333-3333-4333-8333-333333333333',
          type: 'finding',
          title: 'Napping increased recall by 18%',
          body: 'An existing finding on the canvas.',
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          type: 'question',
          title: 'What about REM sleep?',
          body: 'An ordinary question card (not a research-question card).',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          type: 'conclusion',
          title: 'Short naps aid retention',
          body: '',
        },
      ],
      'Unframed Project',
    );

    const { registry, queries } = registryReturning([makeRecord(1)]);
    const { model, getGenerateCalls } = countingModel({
      works: [{ ref: 'W1', reason: 'Should never be called.' }],
    });

    const { modelCalls, postDiscover } = await startDiscoverServer({
      library,
      aiStore,
      registry,
      model,
      projects: { [PROJECT_A]: noFramingProject },
    });

    const res = await postDiscover(PROJECT_A);
    expect(res.status).toBe(400);

    const body = await res.json();
    expect(body.code).toBe('invalid');
    expect(body.error).toMatch(/topic|problem|objective|research-question/i);

    expect(queries).toHaveLength(0);
    expect(modelCalls).toHaveLength(0);
    expect(getGenerateCalls()).toBe(0);
    expect(await library.list(USER)).toHaveLength(0);
    expect(await library.listInclusions(USER, PROJECT_A)).toHaveLength(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });
});
