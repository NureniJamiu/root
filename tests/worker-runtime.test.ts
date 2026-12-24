// @vitest-environment node
/**
 * Worker-runtime integration coverage.
 *
 * Starts the real Worker (`src/worker.ts`) under Wrangler/workerd with local
 * D1 + R2 bindings, applies every D1 migration, and points the scholarly
 * registry and the Ollama-compatible AI provider at fake HTTP endpoints. The
 * suite covers auth flows, project save/load, R2 file serving, document
 * export, library ingestion, and the Cron Trigger handler.
 */
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addNode, emptyCanvas, updateNode } from '../src/data/mutators';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER = path.join(ROOT, 'node_modules', '.bin', 'wrangler');
const SAMPLE_PDF = path.join(ROOT, 'e2e', 'fixtures', 'sample-paper.pdf');
const SCANNED_PDF = path.join(ROOT, 'e2e', 'fixtures', 'scanned-paper.pdf');
const PAPER_TITLE = 'Structured Synthesis Improves Evidence Recall in Literature Reviews';

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: unknown;
}

interface FakeServices {
  readonly origin: string;
  readonly requests: CapturedRequest[];
  close(): Promise<void>;
}

async function startFakeServices(): Promise<FakeServices> {
  const requests: CapturedRequest[] = [];
  const work = {
    id: 'https://openalex.org/W-integration-1',
    title: PAPER_TITLE,
    display_name: PAPER_TITLE,
    doi: 'https://doi.org/10.1234/evidence-e2e-2026',
    publication_year: 2026,
    publication_date: '2026-03-15',
    type: 'article',
    authorships: [
      { author: { display_name: 'Ada Lovelace' } },
      { author: { display_name: 'Grace Hopper' } },
    ],
    primary_location: {
      landing_page_url: 'https://doi.org/10.1234/evidence-e2e-2026',
      source: { display_name: 'Journal of Research Methods' },
    },
    biblio: { volume: '12', issue: '1', first_page: '1', last_page: '2' },
    open_access: { is_oa: true },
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
        /* keep raw body */
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });

      const json = (status: number, payload: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(payload));
      };

      if (url.pathname === '/works') {
        const filter = url.searchParams.get('filter') ?? '';
        // DOI lookups resolve the fixture; title/search calls return one candidate.
        if (filter.startsWith('doi:') && !filter.toLowerCase().includes('evidence-e2e-2026')) {
          return json(200, { results: [] });
        }
        return json(200, { results: [work] });
      }

      if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
        // Scanned-page OCR sends one page PDF as a file content part. Answer
        // with structured OCR text for the page named in the part.
        if (raw.includes('"type":"file"')) {
          const page = /page-(\d+)\.pdf/.exec(raw)?.[1] ?? '1';
          const text = `Scanned page ${page} heading\n\nRecognised text from scanned page ${page} in the Worker runtime.`;
          return json(200, {
            id: `chatcmpl-worker-ocr-${page}`,
            object: 'chat.completion',
            created: 1700000000,
            model: 'llama3.2',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: JSON.stringify({ text }) },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
          });
        }
        // OpenAI-compatible (Ollama) chat completion with the empty structured
        // extraction output — enough for the pipeline to finish ingest+extract.
        return json(200, {
          id: 'chatcmpl-worker-integration',
          object: 'chat.completion',
          created: 1700000000,
          model: 'llama3.2',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ dimensions: [] }) },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        });
      }

      json(404, { error: 'not found in integration fake services' });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

class WorkerClient {
  constructor(private readonly origin: string) {}
  private readonly cookies = new Map<string, string>();

  cookieHeader(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async request(
    pathname: string,
    init: { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('origin', this.origin);
    const cookie = this.cookieHeader();
    if (cookie) headers.set('cookie', cookie);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(init.json);
    }
    const response = await fetch(`${this.origin}${pathname}`, {
      method: init.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body,
      redirect: 'manual',
    });
    for (const raw of response.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === '' || /max-age=0/i.test(raw)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  async json<T = unknown>(
    pathname: string,
    init: { method?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; data: T }> {
    const response = await this.request(pathname, init);
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data: data as T };
  }
}

let services: FakeServices;
let child: ChildProcess;
let workerOrigin: string;
let persistDir: string;
let workerLogs = '';

async function signUp(client: WorkerClient, email: string): Promise<void> {
  const res = await client.json<{ user?: { email?: string } }>('/api/auth/sign-up/email', {
    json: { name: 'Worker Test', email, password: 'worker-password-123!' },
  });
  expect(res.status, JSON.stringify(res.data)).toBe(200);
  expect(res.data.user?.email).toBe(email);
}

async function waitForHealth(origin: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${child.exitCode}):\n${workerLogs}`);
    }
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) return;
      lastError = `status ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Worker did not become healthy (${lastError}):\n${workerLogs}`);
}

beforeAll(async () => {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
    throw new Error('dist/index.html is missing: run `npm run build` before `npm run test:worker`.');
  }
  services = await startFakeServices();
  persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-worker-integration-'));
  const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };

  const migrate = spawnSync(
    WRANGLER,
    ['d1', 'migrations', 'apply', 'root-db', '--local', '--persist-to', persistDir],
    { cwd: ROOT, env, encoding: 'utf8' },
  );
  if (migrate.status !== 0) {
    throw new Error(`D1 migrations failed:\n${migrate.stdout}\n${migrate.stderr}`);
  }

  const port = await freePort();
  const inspectorPort = await freePort();
  workerOrigin = `http://127.0.0.1:${port}`;
  const vars: Array<[string, string]> = [
    ['BETTER_AUTH_SECRET', 'worker-integration-secret-0123456789'],
    ['BETTER_AUTH_URL', workerOrigin],
    ['VITE_APP_URL', workerOrigin],
    ['NODE_ENV', 'development'],
    ['AI_DEFAULT_PLAN', 'pro'],
    ['AI_DEFAULT_MODEL', 'ollama:llama3.2'],
    ['AI_EMBEDDING_MODEL', 'none'],
    ['OLLAMA_BASE_URL', services.origin],
    ['OPENALEX_BASE_URL', services.origin],
  ];

  child = spawn(
    WRANGLER,
    [
      'dev',
      '--local',
      '--ip',
      '127.0.0.1',
      '--port',
      String(port),
      '--inspector-port',
      String(inspectorPort),
      '--persist-to',
      persistDir,
      '--test-scheduled',
      '--log-level',
      'error',
      ...vars.flatMap(([key, value]) => ['--var', `${key}:${value}`]),
    ],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const collect = (chunk: Buffer) => {
    workerLogs = `${workerLogs}${chunk.toString('utf8')}`.slice(-20_000);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  await waitForHealth(workerOrigin);
}, 150_000);

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await services?.close();
  if (persistDir) fs.rmSync(persistDir, { recursive: true, force: true });
});

describe('Worker runtime integration', () => {
  it('covers auth flows: sign-up, session, sign-out and sign-in', async () => {
    const client = new WorkerClient(workerOrigin);
    expect((await client.json('/api/health')).data).toEqual({ ok: true });
    expect((await client.json('/api/projects')).status).toBe(401);

    const email = `worker-auth-${Date.now()}@example.com`;
    await signUp(client, email);

    const session = await client.json<{ user?: { email?: string } }>('/api/auth/get-session');
    expect(session.status).toBe(200);
    expect(session.data?.user?.email).toBe(email);
    expect((await client.json('/api/projects')).status).toBe(200);

    expect((await client.json('/api/auth/sign-out', { json: {} })).status).toBe(200);
    const afterSignOut = await client.json('/api/auth/get-session');
    expect(afterSignOut.data ?? null).toBeNull();
    expect((await client.json('/api/projects')).status).toBe(401);

    const wrong = await client.json('/api/auth/sign-in/email', {
      json: { email, password: 'not-the-password' },
    });
    expect(wrong.status).toBeGreaterThanOrEqual(400);

    const signedIn = await client.json('/api/auth/sign-in/email', {
      json: { email, password: 'worker-password-123!' },
    });
    expect(signedIn.status, JSON.stringify(signedIn.data)).toBe(200);
    const sessionAgain = await client.json<{ user?: { email?: string } }>('/api/auth/get-session');
    expect(sessionAgain.data?.user?.email).toBe(email);
  });

  it('saves and loads a project through D1 and serves static assets from R2', async () => {
    const client = new WorkerClient(workerOrigin);
    await signUp(client, `worker-project-${Date.now()}@example.com`);

    const canvas = emptyCanvas();
    let saved = addNode(canvas, { position: { x: 10, y: 20 }, title: 'Saved idea' });
    const created = await client.json<{ id: string }>('/api/projects', {
      json: { id: canvas.id, title: 'Worker project', canvas: saved },
    });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const projectId = created.data.id ?? canvas.id;

    const loaded = await client.json<{
      title: string;
      canvas: { nodes: Array<{ id: string; title: string }> };
    }>(`/api/projects/${projectId}`);
    expect(loaded.status).toBe(200);
    expect(loaded.data.title).toBe('Worker project');
    expect(loaded.data.canvas.nodes).toHaveLength(1);
    expect(loaded.data.canvas.nodes[0]?.title).toBe('Saved idea');

    const nodeId = saved.nodes[0]!.id;
    saved = updateNode(saved, nodeId, { title: 'Updated idea' });
    const updated = await client.json(`/api/projects/${projectId}`, {
      method: 'PUT',
      json: { title: 'Worker project renamed', canvas: saved },
    });
    expect(updated.status).toBe(200);
    const reloaded = await client.json<{
      title: string;
      canvas: { nodes: Array<{ id: string; title: string }> };
    }>(`/api/projects/${projectId}`);
    expect(reloaded.data.title).toBe('Worker project renamed');
    expect(reloaded.data.canvas.nodes[0]?.title).toBe('Updated idea');

    const imageBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3, 4]);
    const uploaded = await client.json<{ id: string; url: string }>(`/api/projects/${projectId}/assets`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: imageBytes,
    });
    expect(uploaded.status, JSON.stringify(uploaded.data)).toBe(201);
    const served = await client.request(`/api/projects/${projectId}/assets/${uploaded.data.id}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(imageBytes);
  });

  it('exports documents as JSON and as a Markdown/document ZIP', async () => {
    const client = new WorkerClient(workerOrigin);
    await signUp(client, `worker-export-${Date.now()}@example.com`);

    const canvas = emptyCanvas();
    const createdProject = await client.json<{ id: string }>('/api/projects', {
      json: { id: canvas.id, title: 'Export study', canvas },
    });
    expect(createdProject.status).toBe(201);
    const projectId = createdProject.data.id ?? canvas.id;

    const createdDoc = await client.json<{ id: string }>(`/api/projects/${projectId}/documents`, {
      json: {
        title: 'Findings chapter',
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Worker runtime document export check.' }] },
          ],
        },
      },
    });
    expect(createdDoc.status, JSON.stringify(createdDoc.data)).toBe(201);

    const exported = await client.json<{
      format: string;
      documents: Array<{ title: string }>;
    }>(`/api/projects/${projectId}/export`);
    expect(exported.status).toBe(200);
    expect(exported.data.format).toBe('root-project');
    expect(exported.data.documents.map((doc) => doc.title)).toContain('Findings chapter');

    const zipResponse = await client.request(`/api/projects/${projectId}/export?format=zip`);
    expect(zipResponse.status).toBe(200);
    expect(zipResponse.headers.get('content-type')).toBe('application/zip');
    const zip = await JSZip.loadAsync(await zipResponse.arrayBuffer());
    expect(zip.file('project.json')).not.toBeNull();
    const markdownFile = Object.keys(zip.files).find(
      (name) => name.startsWith('documents/') && !zip.files[name]!.dir,
    );
    expect(markdownFile).toBeTruthy();
    const markdown = await zip.file(markdownFile!)!.async('string');
    expect(markdown).toContain('Worker runtime document export check.');
  });

  it('ingests an uploaded PDF, serves its original from R2, and drains it on the Cron Trigger', async () => {
    const client = new WorkerClient(workerOrigin);
    await signUp(client, `worker-library-${Date.now()}@example.com`);
    const canvas = emptyCanvas();
    const createdProject = await client.json<{ id: string }>('/api/projects', {
      json: { id: canvas.id, title: 'Library project', canvas },
    });
    const projectId = createdProject.data.id ?? canvas.id;

    const pdf = fs.readFileSync(SAMPLE_PDF);
    const upload = await client.json<{
      entry: { id: string; contentState: string };
      job: { id: string; status: string };
    }>('/api/library/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-project-id': projectId },
      body: pdf,
    });
    expect(upload.status, JSON.stringify(upload.data)).toBe(201);
    const entryId = upload.data.entry.id;
    expect(entryId).toBeTruthy();
    expect(upload.data.entry.contentState).toBe('processing');

    // Original PDF bytes are served back from R2.
    const original = await client.request(`/api/library/entries/${entryId}/original`);
    expect(original.status).toBe(200);
    expect(original.headers.get('content-type')).toContain('application/pdf');
    expect(Buffer.from(await original.arrayBuffer()).equals(pdf)).toBe(true);

    // Invoke the Cron Trigger handler (--test-scheduled exposes /__scheduled).
    const cron = await client.request('/__scheduled?cron=*+*+*+*+*');
    expect(cron.status).toBe(200);

    let detail: {
      contentState: string;
      verificationStatus: string;
      metadata?: { title?: string };
      job?: { status: string; stage: string } | null;
    } | null = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const res = await client.json<typeof detail>(`/api/library/entries/${entryId}`);
      expect(res.status).toBe(200);
      detail = res.data;
      if (detail?.job?.status === 'succeeded' && detail.contentState === 'full-text') break;
      if (detail?.job?.status === 'failed') {
        throw new Error(`ingestion failed: ${JSON.stringify(detail)}\n${workerLogs}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    expect(detail?.job?.status).toBe('succeeded');
    expect(detail?.contentState).toBe('full-text');
    expect(detail?.verificationStatus).toBe('verified');
    expect(detail?.metadata?.title).toBe(PAPER_TITLE);

    // Scholar lookup and AI extraction went through the fake HTTP endpoints.
    expect(
      services.requests.some(
        (request) =>
          request.url.startsWith('/works') &&
          new URL(request.url, services.origin).searchParams.get('filter')?.startsWith('doi:'),
      ),
    ).toBe(true);
    expect(services.requests.some((request) => request.url === '/v1/chat/completions')).toBe(true);
  }, 90_000);

  it('reads an uploaded scanned PDF with OCR in the Worker runtime and keeps page anchors exact', async () => {
    const client = new WorkerClient(workerOrigin);
    await signUp(client, `worker-ocr-${Date.now()}@example.com`);
    const canvas = emptyCanvas();
    const createdProject = await client.json<{ id: string }>('/api/projects', {
      json: { id: canvas.id, title: 'Scanned library project', canvas },
    });
    expect(createdProject.status, JSON.stringify(createdProject.data)).toBe(201);
    const projectId = createdProject.data.id ?? canvas.id;

    const pdf = fs.readFileSync(SCANNED_PDF);
    const upload = await client.json<{
      entry: { id: string; contentState: string };
      job: { id: string; status: string };
    }>('/api/library/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/pdf', 'x-project-id': projectId },
      body: pdf,
    });
    expect(upload.status, JSON.stringify(upload.data)).toBe(201);
    const entryId = upload.data.entry.id;

    const requestsBefore = services.requests.length;
    const cron = await client.request('/__scheduled?cron=*+*+*+*+*');
    expect(cron.status).toBe(200);

    let detail: {
      contentState: string;
      pageNotes: string | null;
      job?: { status: string; stage: string; reason?: string | null } | null;
    } | null = null;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const res = await client.json<typeof detail>(`/api/library/entries/${entryId}`);
      expect(res.status).toBe(200);
      detail = res.data;
      if (detail?.job?.status === 'succeeded' && detail.contentState === 'full-text') break;
      if (detail?.job?.status === 'failed') {
        throw new Error(`scanned ingestion failed: ${JSON.stringify(detail)}\n${workerLogs}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    expect(detail?.job?.status).toBe('succeeded');
    expect(detail?.contentState).toBe('full-text');
    expect(JSON.parse(detail?.pageNotes ?? '{}')).toMatchObject({
      notExtractablePages: [],
      ocr: {
        status: 'completed',
        pages: [1, 2],
        recognizedPages: [1, 2],
      },
    });

    // OCR sent both single-page PDFs to the configured model through fetch.
    const ocrRequests = services.requests
      .slice(requestsBefore)
      .filter((request) => request.url === '/v1/chat/completions')
      .map((request) => JSON.stringify(request.body));
    expect(ocrRequests.some((body) => body.includes('page-1.pdf'))).toBe(true);
    expect(ocrRequests.some((body) => body.includes('page-2.pdf'))).toBe(true);

    const textRes = await client.json<{
      fullText: string;
      pageCount: number;
      blocks: Array<{ kind: string; page: number; start: number; end: number }>;
    }>(`/api/library/entries/${entryId}/text`);
    expect(textRes.status, JSON.stringify(textRes.data)).toBe(200);
    const { fullText, blocks } = textRes.data;
    expect(textRes.data.pageCount).toBe(2);
    expect(blocks.map((block) => block.page)).toEqual([1, 1, 2, 2]);
    expect(blocks.map((block) => fullText.slice(block.start, block.end))).toEqual([
      'Scanned page 1 heading',
      'Recognised text from scanned page 1 in the Worker runtime.',
      'Scanned page 2 heading',
      'Recognised text from scanned page 2 in the Worker runtime.',
    ]);
    for (const block of blocks) {
      expect(block.start).toBeGreaterThanOrEqual(0);
      expect(block.end).toBeGreaterThan(block.start);
      expect(block.end).toBeLessThanOrEqual(fullText.length);
    }
  }, 90_000);
});
