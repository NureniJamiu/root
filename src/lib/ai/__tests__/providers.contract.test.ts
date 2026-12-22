// @vitest-environment node
/**
 * Provider contract tests over real HTTP.
 *
 * These tests stand up fake HTTP endpoints (not in-process SDK mocks), point
 * each provider at them through the documented base-URL environment overrides,
 * and let the real AI SDK provider packages build requests and parse responses.
 * They protect against provider wire-format drift and verify auth headers,
 * model paths, request bodies and error propagation.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { generateText } from 'ai';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { modelCatalog } from '../models';
import { languageModelFor, readAiEnv } from '../providers';

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: unknown;
}

interface FakeProvider {
  readonly origin: string;
  readonly requests: CapturedRequest[];
  readonly endpoint: (handler: (req: CapturedRequest, res: http.ServerResponse) => void) => void;
  close(): Promise<void>;
}

async function startFakeProvider(): Promise<FakeProvider> {
  const requests: CapturedRequest[] = [];
  let handler: (req: CapturedRequest, res: http.ServerResponse) => void = (_req, res) => {
    res.statusCode = 404;
    res.end();
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = raw;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* keep raw text */
      }
      const captured: CapturedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    requests,
    endpoint: (next) => {
      handler = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(payload));
}

describe('AI provider HTTP contracts', () => {
  let provider: FakeProvider;

  beforeAll(async () => {
    provider = await startFakeProvider();
  });

  afterAll(async () => {
    await provider.close();
  });

  beforeEach(() => {
    provider.requests.length = 0;
    provider.endpoint((_req, res) => sendJson(res, 404, { error: 'no fake endpoint configured' }));
  });

  const catalog = modelCatalog();
  const model = (id: string) => {
    const found = catalog.find((entry) => entry.id === id);
    expect(found, `missing model ${id}`).toBeDefined();
    return found!;
  };

  it('reads each provider base URL override from the environment', () => {
    const env = readAiEnv({
      GOOGLE_GENERATIVE_AI_API_KEY: 'google-key',
      ANTHROPIC_API_KEY: 'anthropic-key',
      OPENROUTER_API_KEY: 'openrouter-key',
      OLLAMA_BASE_URL: 'http://ollama.internal:11434',
      GOOGLE_GENERATIVE_AI_BASE_URL: 'http://google.internal/v1beta',
      ANTHROPIC_BASE_URL: 'http://anthropic.internal/v1',
      OPENROUTER_BASE_URL: 'http://openrouter.internal/api/v1',
    });
    expect(env.appKeys).toMatchObject({
      google: 'google-key',
      anthropic: 'anthropic-key',
      openrouter: 'openrouter-key',
      ollama: 'ollama',
    });
    expect(env).toMatchObject({
      googleBaseUrl: 'http://google.internal/v1beta',
      anthropicBaseUrl: 'http://anthropic.internal/v1',
      openrouterBaseUrl: 'http://openrouter.internal/api/v1',
      ollamaBaseUrl: 'http://ollama.internal:11434',
    });
  });

  it('speaks the Google generateContent contract', async () => {
    provider.endpoint((_req, res) =>
      sendJson(res, 200, {
        candidates: [
          {
            content: { role: 'model', parts: [{ text: 'Google contract reply.' }] },
            finishReason: 'STOP',
            index: 0,
          },
        ],
        usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 3, totalTokenCount: 7 },
        modelVersion: 'gemini-3.8-flash',
      }),
    );
    const env = readAiEnv({
      GOOGLE_GENERATIVE_AI_API_KEY: 'google-test-key',
      GOOGLE_GENERATIVE_AI_BASE_URL: `${provider.origin}/v1beta`,
    });
    const result = await generateText({
      model: languageModelFor(model('google:gemini-3.8-flash'), 'google-test-key', env),
      prompt: 'Say hello',
    });
    expect(result.text).toBe('Google contract reply.');
    expect(result.usage).toMatchObject({ inputTokens: 4, outputTokens: 3 });

    const request = provider.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1beta/models/gemini-3.8-flash:generateContent');
    expect(request.headers['x-goog-api-key']).toBe('google-test-key');
    expect(request.headers['content-type']).toContain('application/json');
    const body = request.body as { contents?: Array<{ parts?: Array<{ text?: string }> }> };
    const sentText = body.contents?.flatMap((c) => c.parts ?? []).map((p) => p.text).join('\n') ?? '';
    expect(sentText).toContain('Say hello');
  });

  it('speaks the Anthropic messages contract', async () => {
    provider.endpoint((_req, res) =>
      sendJson(res, 200, {
        id: 'msg_contract',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Anthropic contract reply.' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 6, output_tokens: 4 },
      }),
    );
    const env = readAiEnv({
      ANTHROPIC_API_KEY: 'anthropic-test-key',
      ANTHROPIC_BASE_URL: `${provider.origin}/v1`,
    });
    const result = await generateText({
      model: languageModelFor(model('anthropic:claude-sonnet-5-5'), 'anthropic-test-key', env),
      prompt: 'Say hello',
    });
    expect(result.text).toBe('Anthropic contract reply.');
    expect(result.usage).toMatchObject({ inputTokens: 6, outputTokens: 4 });

    const request = provider.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/messages');
    expect(request.headers['x-api-key']).toBe('anthropic-test-key');
    expect(request.headers['anthropic-version']).toBeTruthy();
    const body = request.body as { model?: string; messages?: Array<{ role?: string; content?: unknown }> };
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(JSON.stringify(body.messages)).toContain('Say hello');
  });

  it('speaks the OpenRouter OpenAI-compatible contract', async () => {
    provider.endpoint((_req, res) =>
      sendJson(res, 200, {
        id: 'chatcmpl-openrouter',
        object: 'chat.completion',
        created: 1700000000,
        model: 'openai/gpt-oss-120b:free',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'OpenRouter contract reply.' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
      }),
    );
    const env = readAiEnv({
      OPENROUTER_API_KEY: 'openrouter-test-key',
      OPENROUTER_BASE_URL: `${provider.origin}/api/v1`,
    });
    const target = model('openrouter:openai/gpt-oss-120b:free');
    const result = await generateText({
      model: languageModelFor(target, 'openrouter-test-key', env),
      prompt: 'Say hello',
    });
    expect(result.text).toBe('OpenRouter contract reply.');
    expect(result.usage).toMatchObject({ inputTokens: 5, outputTokens: 4 });

    const request = provider.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/api/v1/chat/completions');
    expect(request.headers.authorization).toBe('Bearer openrouter-test-key');
    expect(request.headers['x-title']).toBe('Root');
    const body = request.body as { model?: string; messages?: Array<{ role?: string; content?: unknown }> };
    expect(body.model).toBe('openai/gpt-oss-120b:free');
    expect(JSON.stringify(body.messages)).toContain('Say hello');
  });

  it('speaks the Ollama OpenAI-compatible contract without a key', async () => {
    provider.endpoint((_req, res) =>
      sendJson(res, 200, {
        id: 'chatcmpl-ollama',
        object: 'chat.completion',
        created: 1700000000,
        model: 'llama3.2',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Ollama contract reply.' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 },
      }),
    );
    const env = readAiEnv({ OLLAMA_BASE_URL: provider.origin });
    const target = model('ollama:llama3.2');
    const result = await generateText({
      model: languageModelFor(target, 'ollama', env),
      prompt: 'Say hello',
    });
    expect(result.text).toBe('Ollama contract reply.');
    expect(result.usage).toMatchObject({ inputTokens: 3, outputTokens: 3 });

    const request = provider.requests[0]!;
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/v1/chat/completions');
    const body = request.body as { model?: string; messages?: Array<{ role?: string; content?: unknown }> };
    expect(body.model).toBe('llama3.2');
    expect(JSON.stringify(body.messages)).toContain('Say hello');
  });

  it('surfaces provider HTTP errors with their status', async () => {
    provider.endpoint((_req, res) =>
      sendJson(res, 401, { error: { message: 'invalid api key', type: 'authentication_error' } }),
    );
    const env = readAiEnv({
      ANTHROPIC_API_KEY: 'bad-key',
      ANTHROPIC_BASE_URL: `${provider.origin}/v1`,
    });
    await expect(
      generateText({
        model: languageModelFor(model('anthropic:claude-sonnet-5-5'), 'bad-key', env),
        prompt: 'Say hello',
        maxRetries: 0,
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(provider.requests).toHaveLength(1);
  });
});
