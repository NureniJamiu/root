// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  createScholarlyRegistry,
  readRegistryEnv,
  recordFromWork,
  type RegistryEnv,
} from '../scholarly-registry';
import type { FetchLike } from '../ai/web-search';

/** A fetch that answers with `body` as JSON and records what it was asked. */
function jsonFetch(body: unknown, status = 200): FetchLike & { urls: string[]; inits: RequestInit[] } {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    urls.push(url);
    inits.push(init ?? {});
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return Object.assign(fn, { urls, inits });
}

/** A fetch that answers differently on each call, cycling through `bodies`. */
function sequenceFetch(
  responses: Array<{ body?: unknown; status?: number; throws?: Error }>,
): FetchLike & { calls: number } {
  let calls = 0;
  const fn = async (_url: string, _init?: RequestInit) => {
    const step = responses[Math.min(calls, responses.length - 1)]!;
    calls = fn.calls = calls + 1;
    if (step.throws) throw step.throws;
    return new Response(JSON.stringify(step.body ?? {}), {
      status: step.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  fn.calls = 0;
  return fn;
}

const env: RegistryEnv = { openAlexKey: null, openAlexEmail: null };

/** A representative OpenAlex work for a journal article. */
const napWork = {
  id: 'https://openalex.org/W1',
  title: 'Naps and memory',
  display_name: 'Naps and memory',
  doi: 'https://doi.org/10.1000/ABC',
  publication_year: 2019,
  publication_date: '2019-03-18',
  type: 'article',
  authorships: [
    { author: { display_name: 'Ada Lovelace' } },
    { author: { display_name: 'Alan Turing' } },
  ],
  primary_location: { landing_page_url: 'https://journal.example/naps', source: { display_name: 'Nature' } },
  biblio: { volume: '5', issue: '2', first_page: '100', last_page: '112' },
  open_access: { is_oa: true },
};

describe('readRegistryEnv', () => {
  it('reads the OpenAlex key and email, reusing the research env vars', () => {
    expect(readRegistryEnv({})).toEqual({ openAlexKey: null, openAlexEmail: null });
    expect(readRegistryEnv({ OPENALEX_API_KEY: ' k ', OPENALEX_EMAIL: ' me@x.org ' })).toEqual({
      openAlexKey: 'k',
      openAlexEmail: 'me@x.org',
    });
  });
});

describe('recordFromWork (field mapping)', () => {
  it('maps every carried field and normalises the DOI', () => {
    const record = recordFromWork(napWork);
    expect(record).toEqual({
      title: 'Naps and memory',
      authors: ['Ada Lovelace', 'Alan Turing'],
      year: 2019,
      date: '2019-03-18',
      container: 'Nature',
      doi: '10.1000/abc',
      url: 'https://doi.org/10.1000/abc',
      volume: '5',
      issue: '2',
      pages: '100-112',
      kind: 'article',
      openAccess: true,
    });
  });

  it('drops a work with no title', () => {
    expect(recordFromWork({ title: '', display_name: null })).toBeNull();
  });

  it('falls back to the landing page URL when there is no DOI', () => {
    const record = recordFromWork({ title: 'No DOI', primary_location: { landing_page_url: 'https://x.org/p' } });
    expect(record).toMatchObject({ title: 'No DOI', url: 'https://x.org/p' });
    expect(record?.doi).toBeUndefined();
  });

  it('collapses equal first/last page to one page', () => {
    const record = recordFromWork({ title: 'T', biblio: { first_page: '7', last_page: '7' } });
    expect(record?.pages).toBe('7');
  });
});

describe('lookupByDoi', () => {
  it('returns a found record for a DOI that resolves', async () => {
    const fetchImpl = jsonFetch({ results: [napWork] });
    const registry = createScholarlyRegistry(env, fetchImpl);
    const result = await registry.lookupByDoi('https://doi.org/10.1000/ABC');
    expect(result.outcome).toBe('found');
    if (result.outcome === 'found') expect(result.record.title).toBe('Naps and memory');
    // The DOI is normalised into the request URL.
    expect(decodeURIComponent(fetchImpl.urls[0]!)).toContain('https://doi.org/10.1000/abc');
  });

  it('returns not-found for a malformed DOI without calling the registry', async () => {
    const fetchImpl = jsonFetch(napWork);
    const registry = createScholarlyRegistry(env, fetchImpl);
    const result = await registry.lookupByDoi('not-a-doi');
    expect(result).toEqual({ outcome: 'not-found' });
    expect(fetchImpl.urls).toEqual([]);
  });

  it('returns not-found when the registry answers with no work', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [] }));
    expect(await registry.lookupByDoi('10.1000/abc')).toEqual({ outcome: 'not-found' });
  });

  it('returns unreachable on a persistent error status', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({}, 503));
    const result = await registry.lookupByDoi('10.1000/abc', { attempts: 2 });
    expect(result.outcome).toBe('unreachable');
    if (result.outcome === 'unreachable') expect(result.reason).toContain('503');
  });

  it('returns unreachable on a timeout error', async () => {
    const fetchImpl = sequenceFetch([{ throws: Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }]);
    const registry = createScholarlyRegistry(env, fetchImpl);
    const result = await registry.lookupByDoi('10.1000/abc', { attempts: 1 });
    expect(result.outcome).toBe('unreachable');
    if (result.outcome === 'unreachable') expect(result.reason).toContain('did not respond');
  });

  it('retries and succeeds after a transient failure', async () => {
    const fetchImpl = sequenceFetch([{ status: 500 }, { body: { results: [napWork] } }]);
    const registry = createScholarlyRegistry(env, fetchImpl);
    const result = await registry.lookupByDoi('10.1000/abc', { attempts: 3 });
    expect(result.outcome).toBe('found');
    expect(fetchImpl.calls).toBe(2);
  });
});

describe('lookupByTitle', () => {
  it('returns found on exactly one title match', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [napWork] }));
    const result = await registry.lookupByTitle('Naps and memory');
    expect(result.outcome).toBe('found');
    if (result.outcome === 'found') expect(result.record.doi).toBe('10.1000/abc');
  });

  it('ignores case and punctuation when matching the title', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [napWork] }));
    const result = await registry.lookupByTitle('  naps, and memory!  ');
    expect(result.outcome).toBe('found');
  });

  it('returns ambiguous when several records match the same title', async () => {
    const other = { ...napWork, id: 'https://openalex.org/W2', doi: 'https://doi.org/10.2000/xyz' };
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [napWork, other] }));
    const result = await registry.lookupByTitle('Naps and memory');
    expect(result.outcome).toBe('ambiguous');
    if (result.outcome === 'ambiguous') expect(result.candidates).toHaveLength(2);
  });

  it('returns not-found when no returned record matches the title', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [{ title: 'Something else' }] }));
    expect(await registry.lookupByTitle('Naps and memory')).toEqual({ outcome: 'not-found' });
  });

  it('returns not-found for a blank title without calling the registry', async () => {
    const fetchImpl = jsonFetch({ results: [napWork] });
    const registry = createScholarlyRegistry(env, fetchImpl);
    expect(await registry.lookupByTitle('   ')).toEqual({ outcome: 'not-found' });
    expect(fetchImpl.urls).toEqual([]);
  });

  it('returns unreachable when the registry errors', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({}, 500));
    const result = await registry.lookupByTitle('Naps and memory', { attempts: 1 });
    expect(result.outcome).toBe('unreachable');
  });
});

describe('search (Library_Search)', () => {
  it('caps results at the search limit and reports open access', async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      ...napWork,
      id: `https://openalex.org/W${i}`,
      title: `Work ${i}`,
      doi: `https://doi.org/10.1000/w${i}`,
    }));
    const registry = createScholarlyRegistry(env, jsonFetch({ results: many }));
    const result = await registry.search('naps');
    expect(result.outcome).toBe('ambiguous');
    if (result.outcome === 'ambiguous') {
      expect(result.candidates).toHaveLength(25);
      expect(result.candidates[0]!.openAccess).toBe(true);
    }
  });

  it('returns not-found when nothing matches', async () => {
    const registry = createScholarlyRegistry(env, jsonFetch({ results: [] }));
    expect(await registry.search('obscure')).toEqual({ outcome: 'not-found' });
  });

  it('sends the key and email as query params when configured', async () => {
    const fetchImpl = jsonFetch({ results: [napWork] });
    const registry = createScholarlyRegistry({ openAlexKey: 'secret', openAlexEmail: 'me@x.org' }, fetchImpl);
    await registry.search('naps');
    expect(fetchImpl.urls[0]).toContain('api_key=secret');
    expect(fetchImpl.urls[0]).toContain('mailto=me%40x.org');
  });
});
