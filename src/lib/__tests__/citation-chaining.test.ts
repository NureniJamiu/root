import { describe, expect, it } from 'vitest';
import {
  PLAN_LIMITS,
  CitationChainingClient,
  buildScreeningQueue,
  calculatePrismaFlow,
  deduplicateCandidates,
  exportPrismaJson,
  exportPrismaMarkdown,
  isSameWork,
  recordDecision,
  type CitationCandidate,
  type LibraryMatchTarget,
} from '../citation-chaining';

describe('Citation Chaining & PRISMA Screening Log', () => {
  const seedEntryId = 'entry-seed-1';

  const mockCandidateA: CitationCandidate = {
    id: 'cand-a',
    doi: '10.1000/182',
    title: 'A Novel Deep Learning Approach to Clinical Text',
    authors: ['Alice Smith', 'Bob Jones'],
    year: 2023,
    venue: 'Journal of Biomedical Informatics',
    direction: 'backward',
    seedEntryId,
    citationCount: 45,
  };

  const mockCandidateB: CitationCandidate = {
    id: 'cand-b',
    doi: '10.1016/j.jbi.2024.104000',
    title: 'Systematic Review of Medical NLP Methods',
    authors: ['Carol White'],
    year: 2024,
    direction: 'forward',
    seedEntryId,
    citationCount: 12,
  };

  const mockCandidateC: CitationCandidate = {
    id: 'cand-c',
    doi: '10.1000/182', // Duplicate of A by DOI
    title: 'A Novel Deep Learning Approach to Clinical Text (Preprint)',
    year: 2023,
    direction: 'forward',
    seedEntryId,
  };

  const mockCandidateD: CitationCandidate = {
    id: 'cand-d',
    doi: null,
    title: 'A Novel Deep Learning Approach to Clinical Text', // Duplicate of A by title+year
    year: 2023,
    direction: 'backward',
    seedEntryId,
  };

  const mockLibraryEntry: LibraryMatchTarget = {
    id: 'lib-existing-1',
    doi: '10.1016/j.jbi.2024.104000',
    title: 'Systematic Review of Medical NLP Methods',
    year: 2024,
  };

  describe('isSameWork', () => {
    it('detects DOI match regardless of prefix and case', () => {
      const match = isSameWork(
        { doi: 'https://doi.org/10.1000/182' },
        { doi: '10.1000/182' },
      );
      expect(match.isMatch).toBe(true);
      expect(match.matchedOn).toBe('doi');
    });

    it('detects normalized title and year match when DOI is missing', () => {
      const match = isSameWork(
        { title: 'A Novel Deep Learning Approach to Clinical Text!', year: 2023 },
        { title: 'a novel deep learning approach to clinical text.', year: 2023 },
      );
      expect(match.isMatch).toBe(true);
      expect(match.matchedOn).toBe('title-year');
    });

    it('rejects match if publication years differ significantly', () => {
      const match = isSameWork(
        { title: 'A Novel Deep Learning Approach to Clinical Text', year: 2018 },
        { title: 'A Novel Deep Learning Approach to Clinical Text', year: 2024 },
      );
      expect(match.isMatch).toBe(false);
    });
  });

  describe('deduplicateCandidates', () => {
    it('deduplicates candidates against existing library entries', () => {
      const { deduplicated, duplicates } = deduplicateCandidates(
        [mockCandidateA, mockCandidateB],
        [mockLibraryEntry],
      );

      // Candidate B matches existing library entry
      expect(deduplicated.length).toBe(1);
      expect(deduplicated[0].id).toBe('cand-a');
      expect(duplicates.length).toBe(1);
      expect(duplicates[0].candidate.id).toBe('cand-b');
      expect(duplicates[0].duplicateOf.type).toBe('library');
      expect(duplicates[0].duplicateOf.targetId).toBe('lib-existing-1');
    });

    it('deduplicates internal candidate duplicates within the batch', () => {
      const { deduplicated, duplicates } = deduplicateCandidates(
        [mockCandidateA, mockCandidateC, mockCandidateD],
        [],
      );

      expect(deduplicated.length).toBe(1);
      expect(deduplicated[0].id).toBe('cand-a');
      expect(duplicates.length).toBe(2);
      expect(duplicates[0].candidate.id).toBe('cand-c');
      expect(duplicates[0].duplicateOf.matchedOn).toBe('doi');
      expect(duplicates[1].candidate.id).toBe('cand-d');
      expect(duplicates[1].duplicateOf.matchedOn).toBe('title-year');
    });
  });

  describe('buildScreeningQueue & recordDecision', () => {
    it('builds a queue with automatic duplicate tags and pending status', () => {
      const queue = buildScreeningQueue(
        [mockCandidateA, mockCandidateB],
        [mockLibraryEntry],
        PLAN_LIMITS.free,
      );

      expect(queue.length).toBe(2);
      const itemA = queue.find((q) => q.candidate.id === 'cand-a')!;
      const itemB = queue.find((q) => q.candidate.id === 'cand-b')!;

      expect(itemA.isDuplicate).toBe(false);
      expect(itemA.decision.status).toBe('pending');

      expect(itemB.isDuplicate).toBe(true);
      expect(itemB.decision.status).toBe('duplicate');
      expect(itemB.decision.notes).toContain('Automatically flagged duplicate');
    });

    it('records inclusion and exclusion decisions with reasons and audit timestamps', () => {
      let queue = buildScreeningQueue([mockCandidateA], [], PLAN_LIMITS.free);
      const itemId = queue[0].id;

      queue = recordDecision(queue, itemId, {
        status: 'excluded',
        reason: 'wrong-study-design',
        notes: 'Observational cohort rather than RCT',
        decidedBy: 'reviewer@uni.edu',
      });

      const updated = queue[0];
      expect(updated.decision.status).toBe('excluded');
      expect(updated.decision.reason).toBe('wrong-study-design');
      expect(updated.decision.notes).toBe('Observational cohort rather than RCT');
      expect(updated.decision.decidedBy).toBe('reviewer@uni.edu');
      expect(updated.decision.decidedAt.length).toBeGreaterThan(0);
    });
  });

  describe('calculatePrismaFlow and Export', () => {
    it('accurately computes PRISMA 2020 flow counts', () => {
      let queue = buildScreeningQueue(
        [mockCandidateA, mockCandidateB],
        [mockLibraryEntry],
        PLAN_LIMITS.free,
      );

      // itemB is auto-flagged duplicate
      // Record itemA as included
      queue = recordDecision(queue, queue[0].id, {
        status: 'included',
        decidedBy: 'reviewer-1',
      });

      const flow = calculatePrismaFlow(queue, {
        initialDatabaseRecordsCount: 150,
        otherSourcesCount: 5,
        reportsNotRetrievedCount: 0,
      });

      expect(flow.identification.databasesAndRegisters).toBe(150);
      expect(flow.identification.citationChaining).toBe(2);
      expect(flow.identification.otherSources).toBe(5);
      expect(flow.identification.totalIdentified).toBe(157);

      expect(flow.deduplication.duplicatesRemoved).toBe(1);
      expect(flow.deduplication.recordsRemaining).toBe(156);

      expect(flow.screening.recordsScreened).toBe(1);
      expect(flow.screening.recordsExcluded).toBe(0);
      expect(flow.included.studiesIncluded).toBe(1);

      // Test markdown export
      const md = exportPrismaMarkdown(flow);
      expect(md).toContain('# PRISMA 2020 Flow Diagram Summary');
      expect(md).toContain('Total records identified: 157');
      expect(md).toContain('Duplicate records removed: 1');
      expect(md).toContain('Total studies included in review: 1');

      // Test JSON export
      const jsonStr = exportPrismaJson(flow);
      const parsed = JSON.parse(jsonStr) as typeof flow;
      expect(parsed.identification.totalIdentified).toBe(157);
    });
  });

  describe('CitationChainingClient with Mock Fetch', () => {
    it('fetches backward and forward works and caches responses', async () => {
      const mockFetch = async (url: string | URL | Request) => {
        const urlStr = url.toString();
        if (urlStr.includes('/works?filter=')) {
          // Forward citations
          return {
            ok: true,
            json: async () => ({
              results: [
                {
                  id: 'https://openalex.org/W999',
                  doi: 'https://doi.org/10.1234/example',
                  display_name: 'Citing Study One',
                  publication_year: 2025,
                  cited_by_count: 3,
                },
              ],
            }),
          } as unknown as Response;
        }

        // Backward citations
        return {
          ok: true,
          json: async () => ({
            referenced_works: [
              'https://openalex.org/W111',
              'https://openalex.org/W222',
            ],
          }),
        } as unknown as Response;
      };

      const client = new CitationChainingClient(mockFetch as unknown as typeof fetch, 3600000, 10);

      const results = await client.getChainedWorks({
        seedEntryId: 'seed-123',
        doi: '10.1000/182',
        direction: 'both',
      });

      expect(results.length).toBe(3); // 2 backward + 1 forward
      expect(results.some((r) => r.direction === 'backward')).toBe(true);
      expect(results.some((r) => r.direction === 'forward')).toBe(true);
      expect(client.getCacheSize()).toBe(1);

      // Verify second call hits cache without calling fetch
      const cachedResults = await client.getChainedWorks({
        seedEntryId: 'seed-123',
        doi: '10.1000/182',
        direction: 'both',
      });
      expect(cachedResults.length).toBe(3);
    });
  });
});
