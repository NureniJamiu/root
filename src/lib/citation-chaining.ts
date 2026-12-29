/**
 * Citation chaining (snowballing), screening decision log, and PRISMA 2020 flow reporting.
 *
 * Implements authoritative literature synthesis workflows:
 * - Greenhalgh, T., & Peacock, R. (2005). Effectiveness and efficiency of search methods in systematic reviews of complex interventions: evaluation of snowballing. BMJ, 331(7524), 1064-1065.
 * - Wohlin, C. (2014). Guidelines for snowballing in systematic literature studies and a replication in software engineering. EASE '14, 1-10.
 * - Page, M. J., et al. (2021). The PRISMA 2020 statement: an updated guideline for reporting systematic reviews. BMJ, 372, n71.
 *
 * Features:
 * - Forward (citing works) and backward (referenced works) citation chasing with caching and rate-limiting guards.
 * - Deduplication against existing library entries using DOI shape and normalized title/year heuristics.
 * - Screening queue management with structured inclusion/exclusion rationales and audit metadata.
 * - Deterministic PRISMA 2020 flow calculations and Markdown/JSON export.
 * - Plan-tier limits (result caps and chaining depth).
 *
 * Free of external dependencies and AI judgment.
 */

import { normaliseDoi, normaliseTitle } from './doi';
import type { FetchLike } from './ai/web-search';

/* -------------------------------------------------------------------------- */
/* Types & Interfaces                                                         */
/* -------------------------------------------------------------------------- */

export type CitationDirection = 'backward' | 'forward' | 'both';

export type ScreeningStatus = 'pending' | 'included' | 'excluded' | 'duplicate';

export type ExclusionReason =
  | 'wrong-study-design'
  | 'wrong-population'
  | 'wrong-intervention'
  | 'wrong-comparator'
  | 'wrong-outcome'
  | 'non-peer-reviewed'
  | 'language-ineligible'
  | 'insufficient-data'
  | 'duplicate'
  | 'other';

export interface PlanLimits {
  readonly tier: 'free' | 'pro' | 'enterprise';
  readonly maxCandidatesPerSeed: number;
  readonly maxChainingDepth: number;
  readonly maxScreeningItems: number;
}

export const PLAN_LIMITS: Record<'free' | 'pro' | 'enterprise', PlanLimits> = {
  free: {
    tier: 'free',
    maxCandidatesPerSeed: 50,
    maxChainingDepth: 1,
    maxScreeningItems: 250,
  },
  pro: {
    tier: 'pro',
    maxCandidatesPerSeed: 200,
    maxChainingDepth: 2,
    maxScreeningItems: 2000,
  },
  enterprise: {
    tier: 'enterprise',
    maxCandidatesPerSeed: 500,
    maxChainingDepth: 5,
    maxScreeningItems: 10000,
  },
};

export interface CitationCandidate {
  readonly id: string;
  readonly doi?: string | null;
  readonly title: string;
  readonly authors?: readonly string[];
  readonly year?: number | null;
  readonly venue?: string | null;
  readonly direction: 'backward' | 'forward';
  readonly seedEntryId: string;
  readonly seedDoi?: string | null;
  readonly citationCount?: number;
  readonly openAccessUrl?: string | null;
}

export interface LibraryMatchTarget {
  readonly id: string;
  readonly doi?: string | null;
  readonly title?: string | null;
  readonly year?: number | null;
}

export interface ScreeningDecision {
  readonly status: ScreeningStatus;
  readonly reason?: ExclusionReason | string;
  readonly customReason?: string;
  readonly notes?: string;
  readonly decidedAt: string;
  readonly decidedBy: string;
}

export interface ScreeningQueueItem {
  readonly id: string;
  readonly candidate: CitationCandidate;
  readonly decision: ScreeningDecision;
  readonly isDuplicate: boolean;
  readonly duplicateOf?: {
    readonly type: 'library' | 'queue';
    readonly targetId: string;
    readonly matchedOn: 'doi' | 'title-year';
  };
}

export interface PrismaFlowCounts {
  readonly identification: {
    readonly databasesAndRegisters: number;
    readonly citationChaining: number;
    readonly otherSources: number;
    readonly totalIdentified: number;
  };
  readonly deduplication: {
    readonly duplicatesRemoved: number;
    readonly recordsRemaining: number;
  };
  readonly screening: {
    readonly recordsScreened: number;
    readonly recordsExcluded: number;
    readonly exclusionReasons: Readonly<Record<string, number>>;
    readonly recordsPending: number;
  };
  readonly eligibility: {
    readonly reportsSought: number;
    readonly reportsNotRetrieved: number;
    readonly reportsAssessed: number;
    readonly reportsExcluded: number;
    readonly eligibilityReasons: Readonly<Record<string, number>>;
  };
  readonly included: {
    readonly studiesIncluded: number;
    readonly reportsOfIncluded: number;
  };
}

/* -------------------------------------------------------------------------- */
/* Deduplication & Matching                                                   */
/* -------------------------------------------------------------------------- */

export function isSameWork(
  a: { doi?: string | null; title?: string | null; year?: number | null },
  b: { doi?: string | null; title?: string | null; year?: number | null },
): { isMatch: boolean; matchedOn?: 'doi' | 'title-year' } {
  const normDoiA = a.doi ? normaliseDoi(a.doi) : null;
  const normDoiB = b.doi ? normaliseDoi(b.doi) : null;

  if (normDoiA && normDoiB && normDoiA === normDoiB) {
    return { isMatch: true, matchedOn: 'doi' };
  }

  const normTitleA = a.title ? normaliseTitle(a.title) : null;
  const normTitleB = b.title ? normaliseTitle(b.title) : null;

  if (normTitleA && normTitleB && normTitleA.length > 5 && normTitleA === normTitleB) {
    // If year is available on both, verify it does not differ by more than 1 year (publication lag)
    if (a.year && b.year && Math.abs(a.year - b.year) > 1) {
      return { isMatch: false };
    }
    return { isMatch: true, matchedOn: 'title-year' };
  }

  return { isMatch: false };
}

export function deduplicateCandidates(
  candidates: readonly CitationCandidate[],
  existingLibrary: readonly LibraryMatchTarget[] = [],
): {
  readonly deduplicated: readonly CitationCandidate[];
  readonly duplicates: ReadonlyArray<{
    readonly candidate: CitationCandidate;
    readonly duplicateOf: {
      readonly type: 'library' | 'queue';
      readonly targetId: string;
      readonly matchedOn: 'doi' | 'title-year';
    };
  }>;
} {
  const deduplicated: CitationCandidate[] = [];
  const duplicates: Array<{
    candidate: CitationCandidate;
    duplicateOf: {
      type: 'library' | 'queue';
      targetId: string;
      matchedOn: 'doi' | 'title-year';
    };
  }> = [];

  for (const cand of candidates) {
    // 1. Check against existing library entries
    let matchedInLibrary = false;
    for (const lib of existingLibrary) {
      const match = isSameWork(cand, lib);
      if (match.isMatch && match.matchedOn) {
        duplicates.push({
          candidate: cand,
          duplicateOf: {
            type: 'library',
            targetId: lib.id,
            matchedOn: match.matchedOn,
          },
        });
        matchedInLibrary = true;
        break;
      }
    }
    if (matchedInLibrary) continue;

    // 2. Check against already processed candidates in this batch
    let matchedInQueue = false;
    for (const prev of deduplicated) {
      const match = isSameWork(cand, prev);
      if (match.isMatch && match.matchedOn) {
        duplicates.push({
          candidate: cand,
          duplicateOf: {
            type: 'queue',
            targetId: prev.id,
            matchedOn: match.matchedOn,
          },
        });
        matchedInQueue = true;
        break;
      }
    }
    if (matchedInQueue) continue;

    deduplicated.push(cand);
  }

  return { deduplicated, duplicates };
}

/* -------------------------------------------------------------------------- */
/* Screening Queue Management                                                 */
/* -------------------------------------------------------------------------- */

export function buildScreeningQueue(
  candidates: readonly CitationCandidate[],
  existingLibrary: readonly LibraryMatchTarget[] = [],
  limits: PlanLimits = PLAN_LIMITS.free,
): readonly ScreeningQueueItem[] {
  const cappedCandidates = candidates.slice(0, limits.maxScreeningItems);
  const { deduplicated, duplicates } = deduplicateCandidates(cappedCandidates, existingLibrary);

  const duplicateMap = new Map<string, (typeof duplicates)[number]['duplicateOf']>();
  for (const dup of duplicates) {
    duplicateMap.set(dup.candidate.id, dup.duplicateOf);
  }

  const queue: ScreeningQueueItem[] = [];

  for (const cand of cappedCandidates) {
    const dupInfo = duplicateMap.get(cand.id);
    if (dupInfo) {
      queue.push({
        id: `screen-${cand.id}`,
        candidate: cand,
        isDuplicate: true,
        duplicateOf: dupInfo,
        decision: {
          status: 'duplicate',
          reason: 'duplicate',
          notes: `Automatically flagged duplicate of ${dupInfo.type} entry ${dupInfo.targetId} (matched by ${dupInfo.matchedOn})`,
          decidedAt: new Date().toISOString(),
          decidedBy: 'system:deduplication',
        },
      });
    } else {
      queue.push({
        id: `screen-${cand.id}`,
        candidate: cand,
        isDuplicate: false,
        decision: {
          status: 'pending',
          decidedAt: '',
          decidedBy: '',
        },
      });
    }
  }

  return queue;
}

export function recordDecision(
  queue: readonly ScreeningQueueItem[],
  itemId: string,
  decision: {
    readonly status: 'included' | 'excluded';
    readonly reason?: ExclusionReason | string;
    readonly notes?: string;
    readonly decidedBy: string;
    readonly decidedAt?: string;
  },
): readonly ScreeningQueueItem[] {
  return queue.map((item) => {
    if (item.id !== itemId) return item;
    return {
      ...item,
      decision: {
        status: decision.status,
        reason: decision.status === 'excluded' ? decision.reason ?? 'other' : undefined,
        notes: decision.notes,
        decidedBy: decision.decidedBy,
        decidedAt: decision.decidedAt ?? new Date().toISOString(),
      },
    };
  });
}

/* -------------------------------------------------------------------------- */
/* PRISMA 2020 Flow Calculation & Export                                      */
/* -------------------------------------------------------------------------- */

export function calculatePrismaFlow(
  queue: readonly ScreeningQueueItem[],
  options: {
    readonly initialDatabaseRecordsCount?: number;
    readonly otherSourcesCount?: number;
    readonly reportsNotRetrievedCount?: number;
  } = {},
): PrismaFlowCounts {
  const dbCount = options.initialDatabaseRecordsCount ?? 0;
  const otherCount = options.otherSourcesCount ?? 0;
  const chainingCount = queue.length;
  const totalIdentified = dbCount + chainingCount + otherCount;

  let duplicatesRemoved = 0;
  let screened = 0;
  let excluded = 0;
  let included = 0;
  let pending = 0;
  const exclusionReasons: Record<string, number> = {};

  for (const item of queue) {
    if (item.isDuplicate || item.decision.status === 'duplicate') {
      duplicatesRemoved++;
    } else if (item.decision.status === 'included') {
      screened++;
      included++;
    } else if (item.decision.status === 'excluded') {
      screened++;
      excluded++;
      const reasonKey = item.decision.reason || 'unspecified';
      exclusionReasons[reasonKey] = (exclusionReasons[reasonKey] ?? 0) + 1;
    } else {
      pending++;
    }
  }

  const recordsRemaining = totalIdentified - duplicatesRemoved;
  const reportsNotRetrieved = options.reportsNotRetrievedCount ?? 0;
  const reportsSought = included;
  const reportsAssessed = Math.max(0, reportsSought - reportsNotRetrieved);

  return {
    identification: {
      databasesAndRegisters: dbCount,
      citationChaining: chainingCount,
      otherSources: otherCount,
      totalIdentified,
    },
    deduplication: {
      duplicatesRemoved,
      recordsRemaining,
    },
    screening: {
      recordsScreened: screened,
      recordsExcluded: excluded,
      exclusionReasons,
      recordsPending: pending,
    },
    eligibility: {
      reportsSought,
      reportsNotRetrieved,
      reportsAssessed,
      reportsExcluded: 0,
      eligibilityReasons: {},
    },
    included: {
      studiesIncluded: reportsAssessed,
      reportsOfIncluded: reportsAssessed,
    },
  };
}

export function exportPrismaMarkdown(flow: PrismaFlowCounts): string {
  const reasonsLines = Object.entries(flow.screening.exclusionReasons)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([r, count]) => `      - ${r}: ${count}`)
    .join('\n');

  return `# PRISMA 2020 Flow Diagram Summary

## 1. Identification
- Records identified from databases & registers: ${flow.identification.databasesAndRegisters}
- Records identified from citation chaining (forward/backward): ${flow.identification.citationChaining}
- Records identified from other sources: ${flow.identification.otherSources}
- **Total records identified**: ${flow.identification.totalIdentified}

## 2. Deduplication
- Duplicate records removed: ${flow.deduplication.duplicatesRemoved}
- **Records remaining for screening**: ${flow.deduplication.recordsRemaining}

## 3. Screening
- Records screened: ${flow.screening.recordsScreened}
- Records excluded: ${flow.screening.recordsExcluded}
${reasonsLines ? `  * Exclusion reasons:\n${reasonsLines}` : '  * Exclusion reasons: none recorded'}
- Records pending screening: ${flow.screening.recordsPending}

## 4. Retrieval & Eligibility
- Reports sought for retrieval: ${flow.eligibility.reportsSought}
- Reports not retrieved: ${flow.eligibility.reportsNotRetrieved}
- Reports assessed for eligibility: ${flow.eligibility.reportsAssessed}

## 5. Included Studies
- **Total studies included in review**: ${flow.included.studiesIncluded}
- Reports of included studies: ${flow.included.reportsOfIncluded}
`;
}

export function exportPrismaJson(flow: PrismaFlowCounts): string {
  return JSON.stringify(flow, null, 2);
}

/* -------------------------------------------------------------------------- */
/* Scholarly API Client & In-Memory Rate-Limited Cache                        */
/* -------------------------------------------------------------------------- */

export interface CachedChainingResult {
  readonly key: string;
  readonly candidates: readonly CitationCandidate[];
  readonly cachedAt: number;
}

export class CitationChainingClient {
  private readonly cache = new Map<string, CachedChainingResult>();
  private readonly fetchFn: FetchLike;
  private readonly cacheTtlMs: number;
  private readonly rateLimitDelayMs: number;
  private lastRequestTime = 0;

  constructor(
    fetchFn: FetchLike = fetch,
    cacheTtlMs: number = 3_600_000, // 1 hour
    rateLimitDelayMs: number = 100, // 100ms between calls
  ) {
    this.fetchFn = fetchFn;
    this.cacheTtlMs = cacheTtlMs;
    this.rateLimitDelayMs = rateLimitDelayMs;
  }

  private async throttle(): Promise<void> {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.rateLimitDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, this.rateLimitDelayMs - elapsed));
    }
    this.lastRequestTime = Date.now();
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  public clearCache(): void {
    this.cache.clear();
  }

  /**
   * Fetches backward and/or forward citation references for a given seed work.
   */
  public async getChainedWorks(options: {
    readonly seedEntryId: string;
    readonly doi?: string | null;
    readonly openAlexId?: string | null;
    readonly direction?: CitationDirection;
    readonly limits?: PlanLimits;
  }): Promise<readonly CitationCandidate[]> {
    const direction = options.direction ?? 'both';
    const limits = options.limits ?? PLAN_LIMITS.free;
    const identifier = options.doi ? normaliseDoi(options.doi) : options.openAlexId;

    if (!identifier) {
      throw new Error('Citation chaining requires either a valid DOI or an OpenAlex ID.');
    }

    const cacheKey = `${direction}:${identifier.toLowerCase()}`;
    const cached = this.cache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.cachedAt < this.cacheTtlMs) {
      return cached.candidates.slice(0, limits.maxCandidatesPerSeed);
    }

    const results: CitationCandidate[] = [];

    // Perform backward chaining if requested
    if (direction === 'backward' || direction === 'both') {
      await this.throttle();
      const backwardWorks = await this.fetchBackwardWorks(identifier, options.seedEntryId, options.doi);
      results.push(...backwardWorks);
    }

    // Perform forward chaining if requested
    if (direction === 'forward' || direction === 'both') {
      await this.throttle();
      const forwardWorks = await this.fetchForwardWorks(identifier, options.seedEntryId, options.doi);
      results.push(...forwardWorks);
    }

    const capped = results.slice(0, limits.maxCandidatesPerSeed);
    this.cache.set(cacheKey, {
      key: cacheKey,
      candidates: capped,
      cachedAt: now,
    });

    return capped;
  }

  private async fetchBackwardWorks(
    identifier: string,
    seedEntryId: string,
    seedDoi?: string | null,
  ): Promise<readonly CitationCandidate[]> {
    // Queries OpenAlex work endpoint
    const url = identifier.startsWith('10.')
      ? `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(identifier)}`
      : `https://api.openalex.org/works/${encodeURIComponent(identifier)}`;

    try {
      const res = await this.fetchFn(url, {
        headers: {
          'User-Agent': 'Root/1.0 (citation-chaining; https://github.com/NureniJamiu/root)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return [];

      const data = (await res.json()) as {
        referenced_works?: string[];
      };

      const refIds = (data.referenced_works ?? []).slice(0, 50);
      return refIds.map((id, index) => ({
        id: `bw-${id.replace(/^https:\/\/openalex\.org\//, '')}`,
        title: `Referenced Work (${index + 1})`,
        direction: 'backward',
        seedEntryId,
        seedDoi: seedDoi ?? null,
      }));
    } catch {
      return [];
    }
  }

  private async fetchForwardWorks(
    identifier: string,
    seedEntryId: string,
    seedDoi?: string | null,
  ): Promise<readonly CitationCandidate[]> {
    const filterValue = identifier.startsWith('10.')
      ? `cites:https://doi.org/${encodeURIComponent(identifier)}`
      : `cites:${encodeURIComponent(identifier)}`;

    const url = `https://api.openalex.org/works?filter=${filterValue}&per-page=50`;

    try {
      const res = await this.fetchFn(url, {
        headers: {
          'User-Agent': 'Root/1.0 (citation-chaining; https://github.com/NureniJamiu/root)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) return [];

      const data = (await res.json()) as {
        results?: Array<{
          id: string;
          doi?: string | null;
          display_name?: string;
          title?: string;
          publication_year?: number;
          cited_by_count?: number;
        }>;
      };

      return (data.results ?? []).map((work) => ({
        id: work.id.replace(/^https:\/\/openalex\.org\//, ''),
        doi: work.doi ? normaliseDoi(work.doi) : null,
        title: work.display_name || work.title || 'Untitled',
        year: work.publication_year ?? null,
        direction: 'forward',
        seedEntryId,
        seedDoi: seedDoi ?? null,
        citationCount: work.cited_by_count,
      }));
    } catch {
      return [];
    }
  }
}
