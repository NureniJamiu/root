// @vitest-environment node
/**
 * Scholarly-registry contract tests over a real HTTP fake endpoint.
 *
 * Exercises the OpenAlex wire contract (paths, query parameters, headers and
 * JSON envelope) through the production fetch path, without app-level mocks.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createScholarlyRegistry, readRegistryEnv } from '../scholarly-registry';

interface CapturedRequest {
  readonly url: URL;
  readonly headers: http.IncomingHttpHeaders;
}

const work = {
  id: 'https://openalex.org/W42',
  title: 'Sleep and Memory Consolidation',
  display_name: 'Sleep and Memory Consolidation',
  doi: 'https://doi.org/10.5555/sleep.42',
  publication_year: 2024,
  publication_date: '2024-05-01',
  type: 'article',
  authorships: [
    { author: { display_name: 'Ada Lovelace' } },
    { author: { display_name: 'Grace Hopper' } },
  ],
  primary_location: {
    landing_page_url: null,
    source: { display_name: 'Journal of Sleep' },
  },
  biblio: { volume: '3', issue: '2', first_page: '10', last_page: '20' },
  open_access: { is_oa: true },
};

describe('Scholarly_Registry HTTP contract', () => {
  const requests: CapturedRequest[] = [];
  let handler: (req: CapturedRequest, res: http.ServerResponse) => void;
  const setHandler = (next: (req: CapturedRequest, res: http.ServerResponse) => void) => {
    handler = next;
  };
  let server: http.Server;
  let origin: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const captured = { url: new URL(req.url ?? '/', 'http://127.0.0.1'), headers: req.headers };
      requests.push(captured);
      handler(captured, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    requests.length = 0;
    handler = (_req, res) => {
      res.statusCode = 404;
      res.end();
    };
  });

  function respondJson(res: http.ServerResponse, status: number, payload: unknown): void {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payload));
  }

  function registry() {
    return createScholarlyRegistry(
      readRegistryEnv({
        OPENALEX_BASE_URL: origin,
        OPENALEX_API_KEY: ' registry-key ',
        OPENALEX_EMAIL: 'researcher@example.org',
      }),
    );
  }

  it('looks a DOI up through GET /works with the expected query and headers', async () => {
    setHandler((_req, res) => respondJson(res, 200, { results: [work] }));
    const result = await registry().lookupByDoi('https://doi.org/10.5555/SLEEP.42');
    expect(result.outcome).toBe('found');
    if (result.outcome === 'found') {
      expect(result.record).toMatchObject({
        title: 'Sleep and Memory Consolidation',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        year: 2024,
        date: '2024-05-01',
        container: 'Journal of Sleep',
        doi: '10.5555/sleep.42',
        pages: '10-20',
        openAccess: true,
      });
    }

    const request = requests[0]!;
    expect(request.url.pathname).toBe('/works');
    expect(request.url.searchParams.get('filter')).toBe('doi:https://doi.org/10.5555/sleep.42');
    expect(request.url.searchParams.get('api_key')).toBe('registry-key');
    expect(request.url.searchParams.get('mailto')).toBe('researcher@example.org');
    expect(request.url.searchParams.get('select')).toContain('authorships');
    expect(request.headers['user-agent']).toContain('Root/1.0');
    expect(request.headers.accept).toBe('application/json');
  });

  it('reports not-found for a valid DOI with an empty OpenAlex envelope', async () => {
    setHandler((_req, res) => respondJson(res, 200, { results: [] }));
    expect(await registry().lookupByDoi('10.5555/missing')).toEqual({ outcome: 'not-found' });
    expect(requests[0]!.url.searchParams.get('per_page')).toBe('1');
  });

  it('matches a title lookup and reports ambiguous candidates', async () => {
    setHandler((_req, res) =>
      respondJson(res, 200, {
        results: [
          work,
          { ...work, id: 'https://openalex.org/W43', doi: 'https://doi.org/10.5555/sleep.43' },
        ],
      }),
    );
    const titleResult = await registry().lookupByTitle('Sleep and Memory Consolidation');
    expect(titleResult.outcome).toBe('ambiguous');
    if (titleResult.outcome === 'ambiguous') expect(titleResult.candidates).toHaveLength(2);
    expect(requests[0]!.url.searchParams.get('filter')).toBe(
      'title.search:Sleep and Memory Consolidation',
    );
    expect(requests[0]!.url.searchParams.get('per_page')).toBe('25');
  });

  it('searches through the search parameter and maps records', async () => {
    setHandler((_req, res) => respondJson(res, 200, { results: [work] }));
    const result = await registry().search('sleep memory', { attempts: 2 });
    expect(result.outcome).toBe('found');
    if (result.outcome === 'found') expect(result.record.doi).toBe('10.5555/sleep.42');
    const request = requests[0]!;
    expect(request.url.pathname).toBe('/works');
    expect(request.url.searchParams.get('search')).toBe('sleep memory');
    expect(request.url.searchParams.get('per_page')).toBe('25');
  });

  it('retries transient HTTP failures and reports unreachable after exhaustion', async () => {
    let calls = 0;
    setHandler((_req, res) => {
      calls += 1;
      if (calls === 1) respondJson(res, 503, { error: 'overloaded' });
      else respondJson(res, 200, { results: [work] });
    });
    const recovered = await registry().lookupByDoi('10.5555/sleep.42', { attempts: 2 });
    expect(recovered.outcome).toBe('found');
    expect(requests).toHaveLength(2);

    requests.length = 0;
    setHandler((_req, res) => respondJson(res, 503, { error: 'still down' }));
    const failed = await registry().lookupByDoi('10.5555/sleep.42', { attempts: 2 });
    expect(failed.outcome).toBe('unreachable');
    if (failed.outcome === 'unreachable') expect(failed.reason).toContain('503');
    expect(requests).toHaveLength(2);
  });
});
