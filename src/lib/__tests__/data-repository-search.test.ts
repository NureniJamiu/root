// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  CORE_BADGE,
  CoreConnector,
  DataRepositorySearchClient,
  EUROPE_PMC_BADGE,
  EuropePmcConnector,
  isPermissiveLicense,
  OSF_BADGE,
  OsfConnector,
  REPOSITORY_PLAN_LIMITS,
  type RepositoryRecord,
  ZENODO_BADGE,
  ZenodoConnector,
} from '../data-repository-search';

describe('Grey Literature and Data Repository Search (Issue #55)', () => {
  describe('Licence validation and plan limits', () => {
    it('accurately identifies permissive open licenses', () => {
      expect(isPermissiveLicense('CC-BY-4.0')).toBe(true);
      expect(isPermissiveLicense('Creative Commons Attribution 4.0')).toBe(true);
      expect(isPermissiveLicense('CC0 1.0 Universal')).toBe(true);
      expect(isPermissiveLicense('MIT License')).toBe(true);
      expect(isPermissiveLicense('Open Access')).toBe(true);

      expect(isPermissiveLicense('All Rights Reserved')).toBe(false);
      expect(isPermissiveLicense('Proprietary / Restricted')).toBe(false);
      expect(isPermissiveLicense(undefined)).toBe(false);
    });

    it('defines documented plan limits across free, pro, and enterprise tiers', () => {
      expect(REPOSITORY_PLAN_LIMITS.free.tier).toBe('free');
      expect(REPOSITORY_PLAN_LIMITS.free.maxResultsPerQuery).toBe(20);
      expect(REPOSITORY_PLAN_LIMITS.free.enabledProviders).toContain('osf');

      expect(REPOSITORY_PLAN_LIMITS.pro.tier).toBe('pro');
      expect(REPOSITORY_PLAN_LIMITS.pro.maxResultsPerQuery).toBe(100);
      expect(REPOSITORY_PLAN_LIMITS.pro.enabledProviders).toContain('core');

      expect(REPOSITORY_PLAN_LIMITS.enterprise.maxResultsPerQuery).toBe(250);
      expect(REPOSITORY_PLAN_LIMITS.enterprise.maxQueriesPerDay).toBe(10000);
    });
  });

  describe('OSF Connector', () => {
    it('parses OSF nodes API response with provenance badges', async () => {
      const mockFetch = async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'abc12',
                attributes: {
                  title: 'Post-Stroke Plasticity Simulation Code & Data',
                  description: 'Open simulation dataset with 1000 LIF runs',
                  date_created: '2026-05-10T12:00:00Z',
                },
                links: { html: 'https://osf.io/abc12' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const connector = new OsfConnector();
      const results = await connector.search('plasticity', 10, { fetch: mockFetch as unknown as typeof fetch });

      expect(results.length).toBe(1);
      const item = results[0]!;
      expect(item.id).toBe('osf:abc12');
      expect(item.provider).toBe('osf');
      expect(item.title).toBe('Post-Stroke Plasticity Simulation Code & Data');
      expect(item.year).toBe(2026);
      expect(item.badge.label).toBe(OSF_BADGE.label);
      expect(item.isImportable).toBe(true);
      expect(item.resourceType).toBe('dataset');
    });
  });

  describe('Zenodo Connector', () => {
    it('parses Zenodo records with creators, DOIs, and license metadata', async () => {
      const mockFetch = async () =>
        new Response(
          JSON.stringify({
            hits: {
              hits: [
                {
                  id: 1234567,
                  doi: '10.5281/zenodo.1234567',
                  metadata: {
                    title: 'Electrophysiological Recordings in Peri-infarct Cortex',
                    creators: [{ name: 'Nureni, J.' }, { name: 'Curie, M.' }],
                    publication_date: '2026-08-15',
                    description: 'Raw multielectrode array data',
                    license: { id: 'CC-BY-4.0' },
                    resource_type: { type: 'dataset' },
                  },
                  links: { html: 'https://zenodo.org/records/1234567' },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const connector = new ZenodoConnector();
      const results = await connector.search('electrophysiology', 10, { fetch: mockFetch as unknown as typeof fetch });

      expect(results.length).toBe(1);
      const item = results[0]!;
      expect(item.id).toBe('zenodo:1234567');
      expect(item.doi).toBe('10.5281/zenodo.1234567');
      expect(item.authors).toContain('Nureni, J.');
      expect(item.authors).toContain('Curie, M.');
      expect(item.year).toBe(2026);
      expect(item.licence).toBe('CC-BY-4.0');
      expect(item.isImportable).toBe(true);
      expect(item.badge.label).toBe(ZENODO_BADGE.label);
    });
  });

  describe('CORE Connector', () => {
    it('parses CORE works API and handles document types', async () => {
      const mockFetch = async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                id: 998877,
                title: 'PhD Thesis: Spiking Neural Models for Cortical Reorganization',
                authors: [{ name: 'Smith, John' }],
                yearPublished: 2025,
                abstract: 'Comprehensive dissertation on SNN plasticity',
                doi: '10.1000/thesis.123',
                downloadUrl: 'https://core.ac.uk/download/pdf/998877.pdf',
                documentType: 'thesis',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const connector = new CoreConnector();
      const results = await connector.search('thesis spiking', 10, { fetch: mockFetch as unknown as typeof fetch });

      expect(results.length).toBe(1);
      const item = results[0]!;
      expect(item.id).toBe('core:998877');
      expect(item.resourceType).toBe('thesis');
      expect(item.downloadUrl).toBe('https://core.ac.uk/download/pdf/998877.pdf');
      expect(item.badge.label).toBe(CORE_BADGE.label);
    });
  });

  describe('Europe PMC Connector', () => {
    it('parses Europe PMC preprints and open access status', async () => {
      const mockFetch = async () =>
        new Response(
          JSON.stringify({
            resultList: {
              result: [
                {
                  id: 'PPR123456',
                  title: 'bioRxiv preprint on ischemic recovery mechanisms.',
                  authorString: 'Brown A, Taylor B',
                  pubYear: '2026',
                  doi: '10.1101/2026.01.01.123456',
                  isOpenAccess: 'Y',
                  pubType: 'preprint',
                  abstractText: 'Preprint exploring stroke recovery pathways',
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );

      const connector = new EuropePmcConnector();
      const results = await connector.search('bioRxiv preprint', 10, { fetch: mockFetch as unknown as typeof fetch });

      expect(results.length).toBe(1);
      const item = results[0]!;
      expect(item.id).toBe('europe_pmc:PPR123456');
      expect(item.resourceType).toBe('preprint');
      expect(item.doi).toBe('10.1101/2026.01.01.123456');
      expect(item.isImportable).toBe(true);
      expect(item.badge.label).toBe(EUROPE_PMC_BADGE.label);
    });
  });

  describe('Search Client Caching & Library Import', () => {
    it('caches query results and avoids duplicate HTTP network round-trips', async () => {
      let callCount = 0;
      const mockFetch = async () => {
        callCount++;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'cache-item-1',
                attributes: { title: 'Cached Simulation Data', date_created: '2026-01-01' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      };

      const client = new DataRepositorySearchClient({
        connectors: [new OsfConnector()],
      });

      const first = await client.search({ query: 'plasticity', providers: ['osf'] }, { fetch: mockFetch as unknown as typeof fetch });
      expect(first.length).toBe(1);
      expect(callCount).toBe(1);

      // Second search for same query uses cache
      const second = await client.search({ query: 'plasticity', providers: ['osf'] }, { fetch: mockFetch as unknown as typeof fetch });
      expect(second.length).toBe(1);
      expect(callCount).toBe(1);
    });

    it('transforms importable records into PublicationMetadata for Evidence Library', () => {
      const client = new DataRepositorySearchClient();
      const record: RepositoryRecord = {
        id: 'zenodo:999',
        provider: 'zenodo',
        title: 'Open Spiking Dataset',
        authors: ['Researcher A'],
        year: 2026,
        doi: '10.5281/zenodo.999',
        url: 'https://zenodo.org/records/999',
        isImportable: true,
        resourceType: 'dataset',
        badge: ZENODO_BADGE,
      };

      const meta = client.toPublicationMetadata(record);
      expect(meta.title).toBe('Open Spiking Dataset');
      expect(meta.authors).toContain('Researcher A');
      expect(meta.year).toBe(2026);
      expect(meta.doi).toBe('10.5281/zenodo.999');
      expect(meta.container).toBe(ZENODO_BADGE.label);
      expect(meta.kind).toBe('dataset');
    });

    it('rejects importing records with restricted non-permissive licenses', () => {
      const client = new DataRepositorySearchClient();
      const restrictedRecord: RepositoryRecord = {
        id: 'closed:1',
        provider: 'europe_pmc',
        title: 'Closed Commercial Dataset',
        authors: ['Author X'],
        licence: 'Restricted Copyright',
        isImportable: false,
        resourceType: 'report',
        url: 'https://example.com/restricted',
        badge: EUROPE_PMC_BADGE,
      };

      let threw = false;
      try {
        client.toPublicationMetadata(restrictedRecord);
      } catch (err) {
        threw = true;
        expect((err as Error).message).toContain('does not permit automated re-use');
      }
      expect(threw).toBe(true);
    });
  });
});
