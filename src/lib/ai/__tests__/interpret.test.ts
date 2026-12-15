// @vitest-environment node
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { extractedProvenance } from '../../../data/model/provenance';
import { memorySql } from '../../__tests__/memory-sql';
import { memoryBlobStore } from '../../blob-store';
import { createLibraryStore } from '../../library-store';
import { createRateLimiter, createSqlAiStore } from '../ai-store';
import { deriveKeyFromSecret } from '../keys';
import { readAiEnv } from '../providers';
import { createAiRouter } from '../routes';
import { interpretFindings, validateInterpretOutput } from '../interpret';
import { jsonModel } from './mock';

const ENTRY_1 = '11111111-1111-4111-8111-111111111111';
const ENTRY_2 = '22222222-2222-4222-8222-222222222222';
const FINDING_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SOURCE_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROJECT_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const anchor1 = {
  libraryEntryId: ENTRY_1,
  version: 1,
  page: 2,
  start: 0,
  end: 42,
  quote: 'Async handoffs lowered missed tasks by 18%.',
};

const anchorUnaccepted = {
  libraryEntryId: ENTRY_2,
  version: 1,
  page: 1,
  start: 0,
  end: 20,
  quote: 'Candidate only quote',
};

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

describe('ai.interpret validator & feature', () => {
  it('validateInterpretOutput keeps only exact-anchor comparisons, strips bad targets, deduplicates, and drops underived interpretations', () => {
    const out = validateInterpretOutput(
      {
        summary: 'Mixed alignment with prior literature.',
        limitations: ['Small sample (N=24) limits generalizability.'],
        comparisons: [
          // Valid comparison pointing to existing canvas source node
          {
            key: 'c1',
            findingId: FINDING_1,
            relation: 'consistent-with',
            targetNodeId: SOURCE_1,
            libraryEntryId: ENTRY_1,
            citedAnchor: anchor1,
            explanation: 'Matches the 18% reduction.',
          },
          // Duplicate of c1 -> dropped
          {
            key: 'c1-dup',
            findingId: FINDING_1,
            relation: 'consistent-with',
            libraryEntryId: ENTRY_1,
            citedAnchor: anchor1,
            explanation: 'Duplicate.',
          },
          // Altered offset -> dropped
          {
            key: 'c2-bad-offset',
            findingId: FINDING_1,
            relation: 'conflicts-with',
            libraryEntryId: ENTRY_1,
            citedAnchor: { ...anchor1, start: 1 },
            explanation: 'Bad offset.',
          },
          // Unknown finding -> dropped
          {
            key: 'c3-bad-finding',
            findingId: '99999999-9999-4999-8999-999999999999',
            relation: 'consistent-with',
            libraryEntryId: ENTRY_1,
            citedAnchor: anchor1,
            explanation: 'Unknown finding.',
          },
          // Candidate-only entry -> dropped
          {
            key: 'c4-candidate',
            findingId: FINDING_1,
            relation: 'conflicts-with',
            libraryEntryId: ENTRY_2,
            citedAnchor: anchorUnaccepted,
            explanation: 'Not accepted.',
          },
        ],
        interpretations: [
          {
            key: 'i1',
            title: 'Structured handoffs explain defect drop',
            body: 'Consistent with Smith et al., async protocols reduce misses.',
            derivedFromFindingIds: [FINDING_1, '99999999-9999-4999-8999-999999999999'],
            citedAnchors: [anchor1, anchorUnaccepted],
            rationale: {
              justification: 'Grounded in our defect count and Smith et al.',
              ruledOut: [{ option: 'Pure tooling artifact', reason: 'Same tracker was used in baseline.' }],
            },
          },
          {
            key: 'i2-underived',
            title: 'Underived claim',
            body: 'No real finding behind it.',
            derivedFromFindingIds: ['99999999-9999-4999-8999-999999999999'],
            citedAnchors: [],
            rationale: { justification: 'None', ruledOut: [] },
          },
        ],
      },
      {
        validFindingIds: new Set([FINDING_1]),
        validTargetNodes: new Map([[SOURCE_1, { type: 'source', libraryEntryId: ENTRY_1 }]]),
        evidenceState: {
          inclusions: [
            { entryId: ENTRY_1, status: 'accepted' },
            { entryId: ENTRY_2, status: 'candidate' },
          ],
          items: [
            { entryId: ENTRY_1, reviewStatus: 'verified', anchor: anchor1 },
            { entryId: ENTRY_2, reviewStatus: 'accepted', anchor: anchorUnaccepted },
          ],
        },
      },
    );

    expect(out.discardedCount).toBe(5);
    expect(out.comparisons).toHaveLength(1);
    expect(out.comparisons[0]!.key).toBe('c1');
    expect(out.comparisons[0]!.targetNodeId).toBe(SOURCE_1);
    expect(out.interpretations).toHaveLength(1);
    expect(out.interpretations[0]!.derivedFromFindingIds).toEqual([FINDING_1]);
    expect(out.interpretations[0]!.citedAnchors).toEqual([anchor1]);
    expect(out.limitations).toEqual(['Small sample (N=24) limits generalizability.']);
  });

  it('interpretFindings rejects projects with no researcher findings or no accepted passages', async () => {
    const model = jsonModel({ summary: 'x', limitations: [], comparisons: [], interpretations: [] });
    await expect(
      interpretFindings(model, {
        canvas: { title: 'Empty', nodes: [], edges: [] },
        graph: { nodes: [], edges: [] },
        passages: [],
        evidenceState: { inclusions: [], items: [] },
      }),
    ).rejects.toThrow(/researcher Finding/i);

    await expect(
      interpretFindings(model, {
        canvas: {
          title: 'No lib',
          nodes: [{ id: FINDING_1, title: 'F1', body: '', type: 'finding' }],
          edges: [],
        },
        graph: {
          nodes: [{ id: FINDING_1, title: 'F1', type: 'finding', provenance: { origin: 'researcher', edited: false } }],
          edges: [],
        },
        passages: [],
        evidenceState: { inclusions: [], items: [] },
      }),
    ).rejects.toThrow(/accepted or verified anchored evidence/i);
  });
});

describe('POST /api/ai/interpret route', () => {
  it('allows Free plan, enforces grounded anchors, and returns validated comparisons and interpretations', async () => {
    const library = createLibraryStore(memorySql(), memoryBlobStore());
    const entry = await library.create('user-1', 'free', {
      origin: 'researcher',
      contentState: 'full-text',
      metadata: { title: 'Handoff Paper' },
    });
    const text = 'Async handoffs lowered missed tasks by 18% across 6 teams.';
    await library.addPaperTextVersion(
      'user-1',
      entry.id,
      text,
      [{ kind: 'paragraph', page: 1, start: 0, end: text.length, extractable: true }],
      1,
    );
    const realAnchor = {
      libraryEntryId: entry.id,
      version: 1,
      page: 1,
      start: 0,
      end: 42,
      quote: text.slice(0, 42),
    };
    const item = await library.addItem('user-1', entry.id, {
      id: '00000000-0000-4000-8000-000000000301',
      entryId: entry.id,
      dimensionId: 'findings',
      text: 'Async handoffs lowered missed tasks by 18%.',
      itemKind: 'stated',
      confidence: 'supported',
      reviewStatus: 'verified',
      anchor: realAnchor,
      provenance: extractedProvenance(realAnchor, { by: 'researcher' }),
    });
    expect(item?.reviewStatus).toBe('verified');
    await library.include('user-1', PROJECT_1, entry.id, { status: 'accepted', origin: 'researcher' });

    const model = jsonModel({
      summary: 'Strong alignment on async handoff reduction.',
      limitations: ['Single-company field sample.'],
      comparisons: [
        {
          key: 'cmp1',
          findingId: FINDING_1,
          relation: 'consistent-with',
          libraryEntryId: entry.id,
          citedAnchor: realAnchor,
          explanation: 'Both observe fewer missed handoffs.',
        },
        {
          key: 'cmp-forged',
          findingId: FINDING_1,
          relation: 'conflicts-with',
          libraryEntryId: entry.id,
          citedAnchor: { ...realAnchor, quote: 'Fabricated text' },
          explanation: 'Should be dropped.',
        },
      ],
      interpretations: [
        {
          key: 'int1',
          title: 'Async checklists mitigate handoff drops',
          body: 'Our 15% drop aligns with the 18% reduction reported in Handoff Paper.',
          derivedFromFindingIds: [FINDING_1],
          citedAnchors: [realAnchor],
          rationale: {
            justification: 'Consistent direction and effect magnitude.',
            ruledOut: [{ option: 'Sampling noise', reason: 'Observed across 6 teams.' }],
          },
        },
      ],
    });

    const app = express();
    app.use((_req, res, next) => {
      res.locals.userId = 'user-1';
      next();
    });
    app.use(
      '/api/ai',
      createAiRouter({
        store: createSqlAiStore(memorySql()),
        env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
        cryptoKey: await deriveKeyFromSecret('test'),
        defaultPlan: 'free',
        limiter: createRateLimiter(100, 60_000),
        library,
        loadProject: async (_u, pid) =>
          pid === PROJECT_1
            ? {
                title: 'Handoffs',
                canvas: {
                  title: 'Handoffs',
                  nodes: [{ id: FINDING_1, title: '15% fewer dropped tasks', body: '', type: 'finding' }],
                  edges: [],
                },
                graph: {
                  nodes: [
                    {
                      id: FINDING_1,
                      title: '15% fewer dropped tasks',
                      type: 'finding',
                      provenance: { origin: 'researcher', edited: false },
                    },
                  ],
                  edges: [],
                },
                documents: [],
              }
            : null,
        buildModel: () => model,
      }),
    );

    const server = app.listen(0);
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;

    const res = await fetch(`http://127.0.0.1:${port}/api/ai/interpret`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: PROJECT_1 }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      summary: string;
      limitations: string[];
      comparisons: Array<{ key: string }>;
      interpretations: Array<{ key: string }>;
      discardedCount: number;
    };
    expect(body.summary).toBe('Strong alignment on async handoff reduction.');
    expect(body.limitations).toEqual(['Single-company field sample.']);
    expect(body.comparisons.map((c) => c.key)).toEqual(['cmp1']);
    expect(body.interpretations.map((i) => i.key)).toEqual(['int1']);
    expect(body.discardedCount).toBe(1);
  });
});
