// @vitest-environment node
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySql } from '../../__tests__/memory-sql';
import { createRateLimiter, createSqlAiStore } from '../ai-store';
import { deriveKeyFromSecret } from '../keys';
import { readAiEnv } from '../providers';
import { createAiRouter } from '../routes';
import { jsonModel, sequenceModel } from './mock';

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const EMPTY_FIELDS = {
  paradigm: null,
  category: null,
  unit: null,
  strategy: null,
  targetSize: null,
  kind: null,
  responseFormat: null,
  scalePoints: null,
  options: null,
  required: null,
  mode: null,
  family: null,
  aspect: null,
  method: null,
  phase: null,
};

const OBJ_ID = '00000000-0000-4000-8000-000000000001';
const VAR_ID = '00000000-0000-4000-8000-000000000002';
const AN_ID = '00000000-0000-4000-8000-000000000003';

describe('/api/ai/methodology routes', () => {
  it('runs a second self-correction pass when pass 1 triggers deterministic rules and returns selfChecked=true', async () => {
    // Pass 1 triggers `methodology-analysis-mismatch` (Pearson on nominal variable);
    // Pass 2 switches to `chi-square` and passes cleanly!
    const draft1 = {
      summary: 'Draft 1 with incompatible Pearson r.',
      nodes: [
        {
          key: 'm1',
          type: 'approach',
          title: 'Quantitative approach',
          body: '',
          fields: { ...EMPTY_FIELDS, paradigm: 'quantitative' },
          justification: 'Compares categorical counts.',
          ruledOut: [{ option: 'Phenomenology', reason: 'Not suited for categorical group counts.' }],
        },
        {
          key: 'm2',
          type: 'analysis-technique',
          title: 'Association test',
          body: '',
          fields: { ...EMPTY_FIELDS, family: 'correlation-pearson' },
          justification: 'Tests association.',
          ruledOut: [{ option: 'Thematic coding', reason: 'Variables are structured categories.' }],
        },
      ],
      edges: [{ from: 'I2', to: 'm2', relationType: 'analyzes-with' }],
    };

    const draft2 = {
      ...draft1,
      summary: 'Corrected quantitative methodology using Chi-square.',
      nodes: [
        draft1.nodes[0]!,
        {
          ...draft1.nodes[1]!,
          fields: { ...EMPTY_FIELDS, family: 'chi-square' },
        },
      ],
    };

    const app = express();
    app.use((_req, res, next) => {
      res.locals.userId = 'user-1';
      next();
    });
    app.use(
      '/api/ai',
      createAiRouter({
        store: createSqlAiStore(memorySql()),
        env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'test-key' }),
        cryptoKey: await deriveKeyFromSecret('test'),
        defaultPlan: 'free',
        limiter: createRateLimiter(50, 60_000),
        buildModel: () => sequenceModel([draft1, draft2]),
      }),
    );

    const server = app.listen(0);
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;

    const res = await fetch(`${base}/methodology`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        intake: { goal: 'measure-relationships', dataKind: 'numbers' },
        canvas: {
          title: 'Shift Handoffs',
          nodes: [
            { id: OBJ_ID, title: 'Compare handoff errors', body: '', type: 'objective' },
            {
              id: VAR_ID,
              title: 'Shift type',
              body: '',
              type: 'variable',
              fields: { role: 'dependent', measurementLevel: 'nominal' },
            },
          ],
          edges: [],
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      summary: string;
      selfChecked: boolean;
      repairedCount: number;
      nodes: Array<{ type: string; fields: Record<string, unknown> }>;
    };
    expect(body.selfChecked).toBe(true);
    expect(body.repairedCount).toBeGreaterThanOrEqual(1);
    expect(body.summary).toContain('Chi-square');
    expect(body.nodes.find((n) => n.type === 'analysis-technique')!.fields).toEqual({
      family: 'chi-square',
    });
  });

  it('explains a deterministic rule flag and returns sanitized field patches via /methodology/explain', async () => {
    const app = express();
    app.use((_req, res, next) => {
      res.locals.userId = 'user-1';
      next();
    });
    app.use(
      '/api/ai',
      createAiRouter({
        store: createSqlAiStore(memorySql()),
        env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'test-key' }),
        cryptoKey: await deriveKeyFromSecret('test'),
        defaultPlan: 'free',
        limiter: createRateLimiter(50, 60_000),
        buildModel: () =>
          jsonModel({
            explanation: 'Pearson r requires continuous interval/ratio variables, whereas Shift type is nominal.',
            alternatives: [
              {
                label: 'Switch to Chi-square test of independence',
                reason: 'Evaluates association between nominal categorical variables.',
                targetRef: 'I2',
                fields: { ...EMPTY_FIELDS, family: 'chi-square', scalePoints: '5' },
              },
            ],
          }),
      }),
    );

    const server = app.listen(0);
    servers.push(server);
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ai`;

    const res = await fetch(`${base}/methodology/explain`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        nodeId: AN_ID,
        ruleId: 'methodology-analysis-mismatch',
        hint: 'Pearson correlation requires interval or ratio measurement.',
        canvas: {
          title: 'Shift Handoffs',
          nodes: [
            { id: VAR_ID, title: 'Shift type', body: '', type: 'variable', fields: { measurementLevel: 'nominal' } },
            { id: AN_ID, title: 'Correlation', body: '', type: 'analysis-technique', fields: { family: 'correlation-pearson' } },
          ],
          edges: [{ source: VAR_ID, target: AN_ID, relationType: 'analyzes-with' }],
        },
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      explanation: string;
      alternatives: Array<{ label: string; patch?: { nodeId: string; fields: Record<string, unknown> } }>;
    };
    expect(body.explanation).toContain('Pearson r');
    expect(body.alternatives[0]!.patch).toEqual({
      nodeId: AN_ID,
      fields: { family: 'chi-square' },
    });
  });
});
