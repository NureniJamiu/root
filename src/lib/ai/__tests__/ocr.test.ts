// @vitest-environment node
import Database from 'better-sqlite3';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';

import { sqliteBlobStore } from '../../blob-store';
import { createLibraryStore } from '../../library-store';
import { OcrError } from '../../ocr';
import type { OcrPageInput } from '../../ocr';
import { ensureSchema } from '../../schema';
import { sqliteSql } from '../../sql';
import { createRateLimiter, createSqlAiStore, monthWindow } from '../ai-store';
import type { AiStore } from '../ai-store';
import { deriveKeyFromSecret, sealKey } from '../keys';
import type { AiModel } from '../models';
import { createAiOcrAdapter } from '../ocr';
import type { AiOcrAdapterOptions } from '../ocr';
import { PLAN_DEFINITIONS } from '../plans';
import { readAiEnv } from '../providers';
import { usage } from './mock';

const USER = 'user-1';
const NOW = new Date('2026-06-15T12:00:00.000Z');

function createStores() {
  const db = new Database(':memory:');
  ensureSchema(db);
  const sql = sqliteSql(db);
  const blobs = sqliteBlobStore(sql);
  const library = createLibraryStore(sql, blobs);
  const aiStore = createSqlAiStore(sql);
  return { sql, blobs, library, aiStore };
}

function input(overrides: Partial<OcrPageInput> = {}): OcrPageInput {
  return {
    userId: USER,
    entryId: 'entry-1',
    plan: 'free',
    pageNumber: 1,
    pageBytes: new TextEncoder().encode('%PDF-1.4\n'),
    signal: new AbortController().signal,
    ...overrides,
  };
}

function adapterOptions(
  aiStore: AiStore,
  overrides: Partial<AiOcrAdapterOptions> = {},
): AiOcrAdapterOptions {
  return {
    aiStore,
    env: readAiEnv({ GOOGLE_GENERATIVE_AI_API_KEY: 'app-google-key' }),
    defaultPlan: 'free',
    limiter: createRateLimiter(100, 60_000),
    now: () => NOW,
    ...overrides,
  };
}

describe('ai.ocr adapter', () => {
  it('sends a single-page PDF file part, returns recognised text and records usage', async () => {
    const { sql, aiStore } = createStores();
    const prompts: unknown[] = [];
    let maxOutputTokens: number | undefined;
    const calls: Array<{ model: AiModel; apiKey: string }> = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        prompts.push(options.prompt);
        maxOutputTokens = options.maxOutputTokens;
        return {
          content: [{ type: 'text', text: JSON.stringify({ text: 'Coastal wetland text.' }) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: usage(120, 30),
          warnings: [],
        };
      },
    });
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        buildModel: (m, apiKey) => {
          calls.push({ model: m, apiKey });
          return model;
        },
      }),
    );

    await expect(adapter.recognizePage(input())).resolves.toBe('Coastal wetland text.');
    expect(calls).toMatchObject([{ model: { id: 'google:gemini-3.8-flash' }, apiKey: 'app-google-key' }]);
    expect(maxOutputTokens).toBeGreaterThan(0);

    // The user message carries the page PDF as a file content part.
    const prompt = prompts[0] as Array<{ role: string; content: unknown }>;
    const user = prompt.find((m) => m.role === 'user');
    const parts = Array.isArray(user?.content) ? (user.content as Array<Record<string, unknown>>) : [];
    const filePart = parts.find((p) => p.type === 'file');
    expect(filePart).toBeDefined();
    expect(filePart?.mediaType).toBe('application/pdf');
    expect(filePart?.filename).toBe('page-1.pdf');
    expect(parts.some((p) => p.type === 'text' && String(p.text).includes('page 1'))).toBe(true);

    const rows = await sql.all<{ feature: string; provider: string; model: string; ownKey: number }>(
      'SELECT feature, provider, model, ownKey FROM ai_usage WHERE userId = ?',
      USER,
    );
    expect(rows).toEqual([{ feature: 'ai.ocr', provider: 'google', model: 'gemini-3.8-flash', ownKey: 0 }]);
  });

  it('refuses OCR when the plan does not include ai.ocr, with no model call or usage', async () => {
    const { aiStore } = createStores();
    let buildModelCalls = 0;
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        planAllows: () => false,
        buildModel: () => {
          buildModelCalls += 1;
          return new MockLanguageModelV4({});
        },
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'plan' });
    expect(buildModelCalls).toBe(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('refuses OCR when the per-minute rate limiter is exhausted, with no model call', async () => {
    const { aiStore } = createStores();
    let buildModelCalls = 0;
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        limiter: { take: async () => false },
        buildModel: () => {
          buildModelCalls += 1;
          return new MockLanguageModelV4({});
        },
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'rate-limit' });
    expect(buildModelCalls).toBe(0);
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('refuses OCR when the monthly allowance is exhausted, with no model call', async () => {
    const { aiStore } = createStores();
    await aiStore.setPlan(USER, 'free');
    for (let i = 0; i < PLAN_DEFINITIONS.free.monthlyActions; i += 1) {
      await aiStore.recordUsage({
        userId: USER,
        feature: 'ai.map',
        provider: 'google',
        model: 'gemini-3.8-flash',
        inputTokens: 1,
        outputTokens: 1,
        costMicros: null,
        ownKey: false,
      });
    }
    let buildModelCalls = 0;
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        buildModel: () => {
          buildModelCalls += 1;
          return new MockLanguageModelV4({});
        },
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'quota' });
    expect(buildModelCalls).toBe(0);
  });

  it('allows calls on the person’s own key without charging the monthly allowance', async () => {
    const { aiStore } = createStores();
    const secret = 'test-secret';
    const cryptoKey = await deriveKeyFromSecret(secret);
    const sealed = await sealKey(cryptoKey, USER, 'own-google-key');
    await aiStore.putKey(USER, 'google', sealed, 'key');
    for (let i = 0; i < PLAN_DEFINITIONS.free.monthlyActions; i += 1) {
      await aiStore.recordUsage({
        userId: USER,
        feature: 'ai.map',
        provider: 'google',
        model: 'gemini-3.8-flash',
        inputTokens: 1,
        outputTokens: 1,
        costMicros: null,
        ownKey: false,
      });
    }
    let usedKey = '';
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        env: readAiEnv({}),
        cryptoKey,
        buildModel: (_model, apiKey) => {
          usedKey = apiKey;
          return new MockLanguageModelV4({
            doGenerate: async () => ({
              content: [{ type: 'text', text: JSON.stringify({ text: 'Own key OCR.' }) }],
              finishReason: { unified: 'stop', raw: undefined },
              usage: usage(50, 10),
              warnings: [],
            }),
          });
        },
      }),
    );

    await expect(adapter.recognizePage(input())).resolves.toBe('Own key OCR.');
    expect(usedKey).toBe('own-google-key');
    const { start } = monthWindow(NOW);
    expect(await aiStore.countActions(USER, start)).toBe(PLAN_DEFINITIONS.free.monthlyActions);
  });

  it('reports no configured model or key as unavailable', async () => {
    const { aiStore } = createStores();
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, { env: readAiEnv({}) }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'unavailable' });
  });

  it('maps provider rate limits to a rate-limit OCR error without recording usage', async () => {
    const { aiStore } = createStores();
    const fail = async (): Promise<never> => {
      throw new APICallError({
        message: 'HTTP 429',
        url: 'https://generativelanguage.googleapis.com/v1beta/models/x:generateContent',
        requestBodyValues: {},
        statusCode: 429,
        responseBody: '{}',
        isRetryable: false,
      });
    };
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        buildModel: () => new MockLanguageModelV4({ doGenerate: fail, doStream: fail }),
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'rate-limit' });
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('times out a slow model call and reports it as a timeout without usage', async () => {
    const { aiStore } = createStores();
    const model = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        timeoutMs: 20,
        buildModel: () => model,
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'timeout' });
    expect(await aiStore.countActions(USER, '2000-01-01T00:00:00.000Z')).toBe(0);
  });

  it('rejects oversized page PDFs and oversized model output as limits', async () => {
    const { aiStore } = createStores();
    let buildModelCalls = 0;
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        buildModel: () => {
          buildModelCalls += 1;
          return new MockLanguageModelV4({
            doGenerate: async () => ({
              content: [{ type: 'text', text: JSON.stringify({ text: 'x'.repeat(40_000) }) }],
              finishReason: { unified: 'stop', raw: undefined },
              usage: usage(100, 100),
              warnings: [],
            }),
          });
        },
      }),
    );

    const tooLarge = await adapter
      .recognizePage(input({ pageBytes: new Uint8Array(8 * 1024 * 1024 + 1) }))
      .catch((e: unknown) => e);
    expect(tooLarge).toBeInstanceOf(OcrError);
    expect(tooLarge).toMatchObject({ code: 'limit' });
    expect(buildModelCalls).toBe(0);

    const tooLong = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(tooLong).toBeInstanceOf(OcrError);
    expect(tooLong).toMatchObject({ code: 'limit' });
    expect(buildModelCalls).toBe(1);
  });

  it('rejects unusable structured output as a failure', async () => {
    const { aiStore } = createStores();
    const adapter = createAiOcrAdapter(
      adapterOptions(aiStore, {
        buildModel: () =>
          new MockLanguageModelV4({
            doGenerate: async () => ({
              content: [{ type: 'text', text: 'not json' }],
              finishReason: { unified: 'stop', raw: undefined },
              usage: usage(100, 10),
              warnings: [],
            }),
          }),
      }),
    );

    const error = await adapter.recognizePage(input()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrError);
    expect(error).toMatchObject({ code: 'failed' });
  });
});
