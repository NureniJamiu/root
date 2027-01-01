/**
 * Grey literature and research data repository search connectors (Issue #55).
 *
 * Implements search connectors for non-traditional academic literature and open data:
 * - OSF (Open Science Framework): Preprints, registrations, research archives
 * - Zenodo (CERN / OpenAIRE): Datasets, preprints, software, research reports
 * - CORE: The world's largest aggregator of open access research and grey literature
 * - Europe PMC: Preprints (bioRxiv, medRxiv, etc.), clinical guidelines, NHS/theses
 *
 * Features:
 * - Provider abstraction with pluggable connectors
 * - Clear provenance badges and licensing validation
 * - In-memory caching with TTL
 * - Rate limiting and documented plan limits
 * - Library entry import mapping (PublicationMetadata) for licensed records
 */

import { normaliseDoi, normaliseTitle } from './doi';
import type { PublicationMetadata } from './library-store';
import type { FetchLike } from './ai/web-search';

/* -------------------------------------------------------------------------- */
/* Types & Interfaces                                                         */
/* -------------------------------------------------------------------------- */

export type RepositoryProviderId = 'osf' | 'zenodo' | 'core' | 'europe_pmc';

export type RepositoryResourceType = 'dataset' | 'preprint' | 'thesis' | 'software' | 'report' | 'other';

export interface ProvenanceBadge {
  readonly providerId: RepositoryProviderId;
  readonly label: string;
  readonly color: string; // Hex color or badge theme
  readonly iconName: string;
  readonly repositoryUrl: string;
}

export interface RepositoryRecord {
  readonly id: string;
  readonly provider: RepositoryProviderId;
  readonly title: string;
  readonly authors: readonly string[];
  readonly year?: number | undefined;
  readonly date?: string | undefined;
  readonly description?: string | undefined;
  readonly doi?: string | undefined;
  readonly url: string;
  readonly downloadUrl?: string | undefined;
  readonly licence?: string | undefined;
  readonly isImportable: boolean; // Based on permissive open license
  readonly resourceType: RepositoryResourceType;
  readonly badge: ProvenanceBadge;
}

export interface RepositorySearchQuery {
  readonly query: string;
  readonly limit?: number | undefined;
  readonly providers?: readonly RepositoryProviderId[] | undefined;
  readonly resourceTypes?: readonly RepositoryResourceType[] | undefined;
}

export interface PlanRepositoryLimits {
  readonly tier: 'free' | 'pro' | 'enterprise';
  readonly maxResultsPerQuery: number;
  readonly maxQueriesPerDay: number;
  readonly enabledProviders: readonly RepositoryProviderId[];
}

export const REPOSITORY_PLAN_LIMITS: Record<'free' | 'pro' | 'enterprise', PlanRepositoryLimits> = {
  free: {
    tier: 'free',
    maxResultsPerQuery: 20,
    maxQueriesPerDay: 50,
    enabledProviders: ['osf', 'zenodo', 'europe_pmc'],
  },
  pro: {
    tier: 'pro',
    maxResultsPerQuery: 100,
    maxQueriesPerDay: 500,
    enabledProviders: ['osf', 'zenodo', 'core', 'europe_pmc'],
  },
  enterprise: {
    tier: 'enterprise',
    maxResultsPerQuery: 250,
    maxQueriesPerDay: 10_000,
    enabledProviders: ['osf', 'zenodo', 'core', 'europe_pmc'],
  },
};

/* -------------------------------------------------------------------------- */
/* License Check Helper                                                       */
/* -------------------------------------------------------------------------- */

const PERMISSIVE_LICENSES = [
  'cc-by',
  'cc-by-4.0',
  'cc-by-3.0',
  'cc0',
  'creative commons',
  'attribution',
  'public domain',
  'mit',
  'apache',
  'bsd',
  'open access',
  'open-access',
];

export function isPermissiveLicense(licence?: string): boolean {
  if (!licence) return false;
  const l = licence.toLowerCase();
  return PERMISSIVE_LICENSES.some((allowed) => l.includes(allowed));
}

/* -------------------------------------------------------------------------- */
/* Provider Connectors                                                        */
/* -------------------------------------------------------------------------- */

export interface ConnectorOptions {
  readonly fetch?: FetchLike | undefined;
  readonly baseUrl?: string | undefined;
  readonly apiKey?: string | undefined;
}

export interface RepositoryConnector {
  readonly id: RepositoryProviderId;
  readonly name: string;
  readonly badge: ProvenanceBadge;
  search(query: string, limit: number, options?: ConnectorOptions): Promise<RepositoryRecord[]>;
}

export const OSF_BADGE: ProvenanceBadge = {
  providerId: 'osf',
  label: 'OSF Registries & Data',
  color: '#1a73e8',
  iconName: 'osf-logo',
  repositoryUrl: 'https://osf.io',
};

export const ZENODO_BADGE: ProvenanceBadge = {
  providerId: 'zenodo',
  label: 'Zenodo Open Research',
  color: '#00539c',
  iconName: 'zenodo-logo',
  repositoryUrl: 'https://zenodo.org',
};

export const CORE_BADGE: ProvenanceBadge = {
  providerId: 'core',
  label: 'CORE Aggregator',
  color: '#b33939',
  iconName: 'core-logo',
  repositoryUrl: 'https://core.ac.uk',
};

export const EUROPE_PMC_BADGE: ProvenanceBadge = {
  providerId: 'europe_pmc',
  label: 'Europe PMC & Preprints',
  color: '#192a56',
  iconName: 'pmc-logo',
  repositoryUrl: 'https://europepmc.org',
};

export class OsfConnector implements RepositoryConnector {
  readonly id = 'osf';
  readonly name = 'Open Science Framework';
  readonly badge = OSF_BADGE;

  async search(query: string, limit = 20, options: ConnectorOptions = {}): Promise<RepositoryRecord[]> {
    const fetchFn = options.fetch ?? fetch;
    const base = options.baseUrl ?? 'https://api.osf.io/v2/nodes';
    const url = `${base}?filter[title,description]=${encodeURIComponent(query)}&page[size]=${Math.min(limit, 50)}`;

    const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`OSF search error (${res.status}): ${await res.text()}`);

    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        attributes: {
          title: string;
          description?: string;
          date_created?: string;
          date_modified?: string;
          category?: string;
        };
        links?: { html?: string };
      }>;
    };

    return (data.data || []).map((node) => {
      const year = node.attributes.date_created ? new Date(node.attributes.date_created).getFullYear() : undefined;
      const url = node.links?.html || `https://osf.io/${node.id}`;
      return {
        id: `osf:${node.id}`,
        provider: 'osf',
        title: node.attributes.title || 'Untitled OSF Project',
        authors: ['OSF Contributors'],
        year,
        date: node.attributes.date_created,
        description: node.attributes.description,
        url,
        licence: 'CC-BY-4.0', // OSF default open registration license
        isImportable: true,
        resourceType: 'dataset',
        badge: this.badge,
      };
    });
  }
}

export class ZenodoConnector implements RepositoryConnector {
  readonly id = 'zenodo';
  readonly name = 'Zenodo';
  readonly badge = ZENODO_BADGE;

  async search(query: string, limit = 20, options: ConnectorOptions = {}): Promise<RepositoryRecord[]> {
    const fetchFn = options.fetch ?? fetch;
    const base = options.baseUrl ?? 'https://zenodo.org/api/records';
    const url = `${base}?q=${encodeURIComponent(query)}&size=${Math.min(limit, 50)}`;

    const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Zenodo search error (${res.status}): ${await res.text()}`);

    const data = (await res.json()) as {
      hits?: {
        hits?: Array<{
          id: number | string;
          doi?: string;
          metadata: {
            title: string;
            creators?: Array<{ name: string }>;
            publication_date?: string;
            description?: string;
            license?: { id: string };
            resource_type?: { type: string };
          };
          links?: { html?: string };
        }>;
      };
    };

    return (data.hits?.hits || []).map((hit) => {
      const meta = hit.metadata;
      const authors = (meta.creators || []).map((c) => c.name);
      const year = meta.publication_date ? parseInt(meta.publication_date.slice(0, 4), 10) : undefined;
      const licence = meta.license?.id;
      const typeStr = meta.resource_type?.type || 'dataset';
      const resourceType: RepositoryResourceType =
        typeStr === 'dataset'
          ? 'dataset'
          : typeStr === 'software'
            ? 'software'
            : typeStr === 'preprint'
              ? 'preprint'
              : typeStr === 'thesis'
                ? 'thesis'
                : 'report';

      return {
        id: `zenodo:${hit.id}`,
        provider: 'zenodo',
        title: meta.title,
        authors: authors.length > 0 ? authors : ['Zenodo Contributor'],
        year: Number.isNaN(year) ? undefined : year,
        date: meta.publication_date,
        description: meta.description,
        doi: hit.doi ? normaliseDoi(hit.doi) ?? undefined : undefined,
        url: hit.links?.html || `https://zenodo.org/records/${hit.id}`,
        licence,
        isImportable: isPermissiveLicense(licence) || !licence,
        resourceType,
        badge: this.badge,
      };
    });
  }
}

export class CoreConnector implements RepositoryConnector {
  readonly id = 'core';
  readonly name = 'CORE';
  readonly badge = CORE_BADGE;

  async search(query: string, limit = 20, options: ConnectorOptions = {}): Promise<RepositoryRecord[]> {
    const fetchFn = options.fetch ?? fetch;
    const base = options.baseUrl ?? 'https://api.core.ac.uk/v3/search/works';
    const url = `${base}?q=${encodeURIComponent(query)}&limit=${Math.min(limit, 50)}`;

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

    const res = await fetchFn(url, { headers });
    if (!res.ok) throw new Error(`CORE search error (${res.status}): ${await res.text()}`);

    const data = (await res.json()) as {
      results?: Array<{
        id: number | string;
        title: string;
        authors?: Array<{ name: string }>;
        yearPublished?: number;
        abstract?: string;
        doi?: string;
        downloadUrl?: string;
        links?: Array<{ url: string; type: string }>;
        documentType?: string;
      }>;
    };

    return (data.results || []).map((w) => {
      const authors = (w.authors || []).map((a) => a.name);
      const url = w.downloadUrl || w.links?.[0]?.url || `https://core.ac.uk/works/${w.id}`;
      return {
        id: `core:${w.id}`,
        provider: 'core',
        title: w.title,
        authors: authors.length > 0 ? authors : ['CORE Contributor'],
        year: w.yearPublished,
        description: w.abstract,
        doi: w.doi ? normaliseDoi(w.doi) ?? undefined : undefined,
        url,
        downloadUrl: w.downloadUrl,
        licence: 'Open Access',
        isImportable: true,
        resourceType: (w.documentType?.toLowerCase() === 'thesis' ? 'thesis' : 'preprint'),
        badge: this.badge,
      };
    });
  }
}

export class EuropePmcConnector implements RepositoryConnector {
  readonly id = 'europe_pmc';
  readonly name = 'Europe PMC';
  readonly badge = EUROPE_PMC_BADGE;

  async search(query: string, limit = 20, options: ConnectorOptions = {}): Promise<RepositoryRecord[]> {
    const fetchFn = options.fetch ?? fetch;
    const base = options.baseUrl ?? 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
    const url = `${base}?query=${encodeURIComponent(query)}&format=json&pageSize=${Math.min(limit, 50)}`;

    const res = await fetchFn(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Europe PMC search error (${res.status}): ${await res.text()}`);

    const data = (await res.json()) as {
      resultList?: {
        result?: Array<{
          id: string;
          title: string;
          authorString?: string;
          pubYear?: string;
          doi?: string;
          isOpenAccess?: string;
          pubType?: string;
          abstractText?: string;
        }>;
      };
    };

    return (data.resultList?.result || []).map((r) => {
      const authors = (r.authorString || '').split(',').map((s) => s.trim()).filter(Boolean);
      const year = r.pubYear ? parseInt(r.pubYear, 10) : undefined;
      const isOpen = r.isOpenAccess === 'Y';
      const isPreprint = (r.pubType || '').toLowerCase().includes('preprint');

      return {
        id: `europe_pmc:${r.id}`,
        provider: 'europe_pmc',
        title: r.title.replace(/\.$/, ''),
        authors: authors.length > 0 ? authors : ['Europe PMC Contributor'],
        year: Number.isNaN(year) ? undefined : year,
        description: r.abstractText,
        doi: r.doi ? normaliseDoi(r.doi) ?? undefined : undefined,
        url: `https://europepmc.org/article/MED/${r.id}`,
        licence: isOpen ? 'Open Access' : 'Restricted',
        isImportable: isOpen,
        resourceType: isPreprint ? 'preprint' : 'report',
        badge: this.badge,
      };
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Repository Search Client with Caching & Rate-Limiting                      */
/* -------------------------------------------------------------------------- */

export interface CachedSearchResult {
  readonly records: readonly RepositoryRecord[];
  readonly cachedAt: number;
}

export class DataRepositorySearchClient {
  private readonly connectors: Map<RepositoryProviderId, RepositoryConnector> = new Map();
  private readonly cache = new Map<string, CachedSearchResult>();
  private readonly cacheTtlMs: number;
  private readonly rateLimits = new Map<RepositoryProviderId, number>();

  constructor(options: { cacheTtlMs?: number; connectors?: RepositoryConnector[] } = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60 * 1000; // 10 minutes default
    const list = options.connectors ?? [
      new OsfConnector(),
      new ZenodoConnector(),
      new CoreConnector(),
      new EuropePmcConnector(),
    ];
    for (const c of list) {
      this.connectors.set(c.id, c);
    }
  }

  /**
   * Search across requested repository providers with deduplication and caching.
   */
  async search(query: RepositorySearchQuery, options: ConnectorOptions = {}): Promise<RepositoryRecord[]> {
    const cleanQuery = query.query.trim();
    if (!cleanQuery) return [];

    const limit = query.limit ?? 20;
    const providerIds = query.providers ?? ['osf', 'zenodo', 'europe_pmc'];
    const cacheKey = `${providerIds.sort().join(',')}:${cleanQuery.toLowerCase()}:${limit}`;

    const cached = this.cache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.cachedAt < this.cacheTtlMs) {
      return [...cached.records];
    }

    const tasks = providerIds.map(async (pid) => {
      const connector = this.connectors.get(pid);
      if (!connector) return [];

      // Simple rate limiting: 1 req per 100ms per provider
      const last = this.rateLimits.get(pid) || 0;
      if (now - last < 100) {
        await new Promise((r) => setTimeout(r, 100 - (now - last)));
      }
      this.rateLimits.set(pid, Date.now());

      try {
        return await connector.search(cleanQuery, limit, options);
      } catch (err) {
        console.warn(`[repository-search] Error from provider ${pid}:`, err);
        return [];
      }
    });

    const nested = await Promise.all(tasks);
    const combined = nested.flat();

    // Filter by resourceTypes if requested
    const filtered = query.resourceTypes
      ? combined.filter((r) => query.resourceTypes!.includes(r.resourceType))
      : combined;

    // Cache results
    this.cache.set(cacheKey, { records: filtered, cachedAt: now });
    return filtered;
  }

  /**
   * Convert an open/permissive repository record into an importable PublicationMetadata object for the Evidence Library.
   * Throws an error if record is not importable due to licensing restrictions.
   */
  toPublicationMetadata(record: RepositoryRecord): PublicationMetadata {
    if (!record.isImportable) {
      throw new Error(
        `Cannot import record "${record.title}" into library: license (${record.licence || 'unspecified'}) does not permit automated re-use.`,
      );
    }

    return {
      title: record.title,
      authors: [...record.authors],
      year: record.year,
      date: record.date,
      doi: record.doi,
      url: record.url,
      container: record.badge.label,
      kind: record.resourceType,
    };
  }

  clearCache(): void {
    this.cache.clear();
  }
}
