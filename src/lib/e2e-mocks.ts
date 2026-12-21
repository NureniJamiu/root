/**
 * Server-side mocks for the Playwright e2e suite (Requirement 20.1).
 *
 * Active only when `E2E_MOCKS=1` and `NODE_ENV !== 'production'` (set in
 * `playwright.config.ts`, matching `DEV_MAILBOX=1`). Injects:
 *   - a fixed Scholarly_Registry `fetch` returning deterministic OpenAlex-shaped
 *     records for the e2e fixtures (and never touching the real network);
 *   - a fixed `buildModel` returning deterministic grounded `ai.extract` JSON
 *     (and safe fallbacks for other AI features) without calling any real AI
 *     provider.
 */

import type { LanguageModel } from 'ai';
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test';

import type { AiModel } from './ai/models';
import type { AiEnv } from './ai/providers';
import type { FetchLike } from './ai/web-search';
import { normaliseDoi, normaliseTitle } from './doi';

/* -------------------------------------------------------------------------- */
/* Fixture constants                                                          */
/* -------------------------------------------------------------------------- */

export const E2E_PAPER_DOI = '10.1234/evidence-e2e-2026';
export const E2E_PAPER_TITLE =
  'Structured Synthesis Improves Evidence Recall in Literature Reviews';

export const E2E_METADATA_ONLY_DOI = '10.1234/metadata-only-2026';
export const E2E_METADATA_ONLY_TITLE =
  'Archival Evidence Practices in Longitudinal Studies';

/** Fast ingestion loop interval (ms) under E2E_MOCKS so e2e tests don't idle. */
export const E2E_INGESTION_INTERVAL_MS = 200;

/* -------------------------------------------------------------------------- */
/* Environment gate & safe env overlay                                        */
/* -------------------------------------------------------------------------- */

export function e2eMocksEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.E2E_MOCKS === '1' && env.NODE_ENV !== 'production';
}

/**
 * Overlay env defaults for `E2E_MOCKS=1` so the AI router and ingestion
 * extractor always have a configured model without real API keys, and
 * embeddings are disabled so no real embedding HTTP request is ever made.
 */
export function e2eMockEnv(
  env: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
  return {
    ...env,
    GOOGLE_GENERATIVE_AI_API_KEY: env.GOOGLE_GENERATIVE_AI_API_KEY || 'e2e-mock-key',
    AI_EMBEDDING_MODEL: 'none',
  };
}

/* -------------------------------------------------------------------------- */
/* Fixed Scholarly_Registry fetch mock                                        */
/* -------------------------------------------------------------------------- */

interface MockOpenAlexWork {
  readonly id: string;
  readonly title: string;
  readonly display_name: string;
  readonly doi: string;
  readonly publication_year: number;
  readonly publication_date: string;
  readonly type: string;
  readonly authorships: ReadonlyArray<{ readonly author: { readonly display_name: string } }>;
  readonly primary_location: {
    readonly landing_page_url: string | null;
    readonly source: { readonly display_name: string };
  };
  readonly biblio: {
    readonly volume: string;
    readonly issue: string;
    readonly first_page: string;
    readonly last_page: string;
  };
  readonly open_access: { readonly is_oa: boolean };
}

const E2E_PAPER_WORK: MockOpenAlexWork = {
  id: 'https://openalex.org/W2026000001',
  title: E2E_PAPER_TITLE,
  display_name: E2E_PAPER_TITLE,
  doi: `https://doi.org/${E2E_PAPER_DOI}`,
  publication_year: 2026,
  publication_date: '2026-03-15',
  type: 'article',
  authorships: [
    { author: { display_name: 'Ada Lovelace' } },
    { author: { display_name: 'Grace Hopper' } },
  ],
  primary_location: {
    landing_page_url: `https://doi.org/${E2E_PAPER_DOI}`,
    source: { display_name: 'Journal of Research Methods' },
  },
  biblio: {
    volume: '12',
    issue: '1',
    first_page: '1',
    last_page: '2',
  },
  open_access: { is_oa: true },
};

const E2E_METADATA_ONLY_WORK: MockOpenAlexWork = {
  id: 'https://openalex.org/W2026000002',
  title: E2E_METADATA_ONLY_TITLE,
  display_name: E2E_METADATA_ONLY_TITLE,
  doi: `https://doi.org/${E2E_METADATA_ONLY_DOI}`,
  publication_year: 2026,
  publication_date: '2026-02-01',
  type: 'article',
  authorships: [
    { author: { display_name: 'Marie Curie' } },
    { author: { display_name: 'Rosalind Franklin' } },
  ],
  primary_location: {
    landing_page_url: null,
    source: { display_name: 'Annals of Scientific Archiving' },
  },
  biblio: {
    volume: '14',
    issue: '2',
    first_page: '101',
    last_page: '118',
  },
  open_access: { is_oa: false },
};

const MOCK_WORKS: readonly MockOpenAlexWork[] = [E2E_PAPER_WORK, E2E_METADATA_ONLY_WORK];

const WORKS_BY_DOI = new Map<string, MockOpenAlexWork>([
  [E2E_PAPER_DOI, E2E_PAPER_WORK],
  [E2E_METADATA_ONLY_DOI, E2E_METADATA_ONLY_WORK],
]);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Deterministic `FetchLike` for the Scholarly_Registry (and any pipeline HTTP
 * lookup) under `E2E_MOCKS=1`. Never performs a real outbound network request.
 */
export function createE2eRegistryFetch(): FetchLike {
  return async (url) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return jsonResponse({ error: 'Invalid URL in E2E mock fetch' }, 400);
    }

    if (parsed.hostname === 'api.openalex.org' && parsed.pathname.startsWith('/works')) {
      const filter = parsed.searchParams.get('filter') ?? '';
      const search = parsed.searchParams.get('search') ?? '';

      if (filter.startsWith('doi:')) {
        const requested = normaliseDoi(filter.slice('doi:'.length));
        const match = requested ? WORKS_BY_DOI.get(requested) : undefined;
        return jsonResponse({ results: match ? [match] : [] });
      }

      if (filter.startsWith('title.search:')) {
        const needle = normaliseTitle(filter.slice('title.search:'.length));
        const matches = MOCK_WORKS.filter((w) => normaliseTitle(w.title) === needle);
        return jsonResponse({ results: matches });
      }

      if (search.trim()) {
        const words = normaliseTitle(search)
          .split(' ')
          .filter((w) => w.length > 0);
        const matches = MOCK_WORKS.filter((w) => {
          const haystack = normaliseTitle(
            `${w.title} ${w.primary_location.source.display_name} ${w.authorships.map((a) => a.author.display_name).join(' ')}`,
          );
          return words.some((word) => haystack.includes(word));
        });
        return jsonResponse({ results: matches.length > 0 ? matches : MOCK_WORKS });
      }

      return jsonResponse({ results: [] });
    }

    return jsonResponse({ error: 'External network disabled in E2E_MOCKS mode' }, 404);
  };
}

/* -------------------------------------------------------------------------- */
/* Fixed AI buildModel mock                                                   */
/* -------------------------------------------------------------------------- */

interface ParsedPaperBlock {
  readonly page: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const MOCK_USAGE = {
  inputTokens: { total: 120, noCache: 120, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 60, text: 60, reasoning: undefined },
};

function flattenPrompt(prompt: readonly unknown[]): string {
  const parts: string[] = [];
  for (const msg of prompt) {
    if (!msg || typeof msg !== 'object') continue;
    const content = (msg as { content?: unknown }).content;
    if (typeof content === 'string') {
      parts.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
          const text = (part as { text?: unknown }).text;
          if (typeof text === 'string') parts.push(text);
        }
      }
    }
  }
  return parts.join('\n');
}

/**
 * Parse `<untrusted-paper-text version="N">` blocks emitted by
 * `formatPaperTextBlocks`, reading the exact `end - start` characters after
 * each block header so every anchor matches `fullText.slice(start, end)`
 * character for character.
 */
function parsePaperBlocks(promptText: string): { version: number; blocks: ParsedPaperBlock[] } | null {
  const tagMatch = /<untrusted-paper-text\s+version="(\d+)">/.exec(promptText);
  if (!tagMatch) return null;
  const version = Number(tagMatch[1]);
  const endTagIndex = promptText.indexOf('</untrusted-paper-text>', tagMatch.index);
  const section =
    endTagIndex >= 0
      ? promptText.slice(tagMatch.index, endTagIndex)
      : promptText.slice(tagMatch.index);

  const headerRe = /\[B\d+\s*\|\s*page=(\d+)\s*\|\s*offset=(\d+)\.\.(\d+)\]\n/g;
  const blocks: ParsedPaperBlock[] = [];
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(section)) !== null) {
    const page = Number(match[1]);
    const start = Number(match[2]);
    const end = Number(match[3]);
    const len = end - start;
    if (len <= 0) continue;
    const bodyStart = match.index + match[0].length;
    const text = section.slice(bodyStart, bodyStart + len);
    if (text.length === len) {
      blocks.push({ page, start, end, text });
    }
  }
  return { version, blocks };
}

function buildExtractResponse(version: number, blocks: readonly ParsedPaperBlock[]): unknown {
  if (blocks.length === 0) {
    return { dimensions: [] };
  }

  // Prefer finding-like sentences (one per page when available) so the e2e
  // reader check exercises jumping across pages with exact highlighted text.
  const isFindingBlock = (b: ParsedPaperBlock) =>
    /recalled|reduced|percent|findings|improved/i.test(b.text);

  const byPage = new Map<number, ParsedPaperBlock[]>();
  for (const b of blocks) {
    const list = byPage.get(b.page) ?? [];
    list.push(b);
    byPage.set(b.page, list);
  }

  const chosen: ParsedPaperBlock[] = [];
  for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
    const pageBlocks = byPage.get(page)!;
    const preferred =
      pageBlocks.find(isFindingBlock) ??
      pageBlocks.reduce((best, cur) => (cur.text.length > best.text.length ? cur : best), pageBlocks[0]!);
    if (preferred) chosen.push(preferred);
  }

  const findingItems = chosen.slice(0, 2).map((b, i) => ({
    key: `f${i + 1}`,
    text: b.text,
    itemKind: 'stated' as const,
    confidence: i === 0 ? ('supported' as const) : ('partially-supported' as const),
    anchor: {
      version,
      page: b.page,
      start: b.start,
      end: b.end,
      quote: b.text,
    },
  }));

  return {
    dimensions: [
      {
        dimensionId: 'findings',
        state: 'found',
        items: findingItems,
      },
    ],
  };
}

function buildCodeResponse(promptText: string): unknown {
  const openTag = '<untrusted-transcript>';
  const open = promptText.lastIndexOf(openTag);
  const close = open >= 0 ? promptText.indexOf('</untrusted-transcript>', open + openTag.length) : -1;
  const block = open >= 0 ? promptText.slice(open + openTag.length, close >= 0 ? close : undefined) : '';
  const rows: Array<{ rowIndex: number; text: string }> = [];
  for (const raw of block.split('\n')) {
    const match = /^\[row (\d+)\] (.*)$/.exec(raw.trim());
    if (!match) continue;
    try {
      const data = JSON.parse(match[2]!) as { text?: unknown };
      if (typeof data.text === 'string' && data.text.trim()) {
        rows.push({ rowIndex: Number(match[1]), text: data.text });
      }
    } catch {
      /* ignore malformed mock rows */
    }
  }
  const labels = ['Coordination breakdown', 'Checklist support', 'Checklist bypass', 'Workload pressure'];
  const codes = rows.slice(0, 4).map((row, i) => {
    const words = row.text.trim().split(/\s+/);
    let quote = words.slice(0, Math.min(6, words.length)).join(' ');
    let start = row.text.indexOf(quote);
    if (start < 0) {
      quote = row.text;
      start = 0;
    }
    return {
      rowIndex: row.rowIndex,
      startOffset: start,
      endOffset: start + quote.length,
      quote,
      label: labels[i % labels.length]!,
      notes: 'Deterministic e2e coding proposal.',
    };
  });
  return {
    summary: `Mock coding found ${codes.length} candidate code${codes.length === 1 ? '' : 's'}.`,
    codes,
  };
}

function buildQueryPlanResponse(promptText: string): unknown {
  const openTag = '<dataset-columns>';
  const open = promptText.lastIndexOf(openTag);
  const close = open >= 0 ? promptText.indexOf('</dataset-columns>', open + openTag.length) : -1;
  const block = open >= 0 ? promptText.slice(open + openTag.length, close >= 0 ? close : undefined) : '';
  const columns: Array<{ name: string; inferredType?: string; measurementLevel?: string }> = [];
  try {
    const parsed = JSON.parse(block.trim()) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
          const row = item as { name: string; inferredType?: unknown; measurementLevel?: unknown };
          columns.push({
            name: row.name,
            ...(typeof row.inferredType === 'string' ? { inferredType: row.inferredType } : {}),
            ...(typeof row.measurementLevel === 'string' ? { measurementLevel: row.measurementLevel } : {}),
          });
        }
      }
    }
  } catch {
    /* ignore malformed mock columns */
  }
  const queryOpen = promptText.lastIndexOf('<untrusted-query>');
  const queryClose = queryOpen >= 0 ? promptText.indexOf('</untrusted-query>', queryOpen) : -1;
  const query =
    queryOpen >= 0
      ? promptText.slice(queryOpen + '<untrusted-query>'.length, queryClose >= 0 ? queryClose : undefined).trim()
      : '';
  const numeric = columns.filter(
    (c) =>
      c.inferredType === 'numeric' ||
      c.measurementLevel === 'interval' ||
      c.measurementLevel === 'ratio',
  );
  const categorical = columns.filter((c) => !numeric.includes(c));

  if (/correlat|associat/i.test(query) && numeric.length >= 2) {
    return {
      technique: 'pearson',
      columns: numeric.slice(0, 2).map((c) => ({ column: c.name, role: 'variable' })),
      rationale: 'A Pearson correlation summarizes the linear association between the two numeric variables.',
      cautions: ['Correlation does not establish causation.'],
    };
  }
  if (/describ|summar|mean|average/i.test(query) && numeric.length >= 1) {
    return {
      technique: 'descriptives',
      columns: numeric.map((c) => ({ column: c.name, role: 'variable' })),
      rationale: 'Descriptive statistics summarize the numeric variables in this dataset version.',
      cautions: [],
    };
  }
  const grouping =
    categorical.find(
      (c) => c.measurementLevel === 'nominal' || c.measurementLevel === 'ordinal',
    ) ?? categorical[0];
  if (numeric.length >= 1 && grouping) {
    return {
      technique: 'welch-t',
      title: 'Compare trust scores across team groups',
      columns: [
        { column: numeric[0]!.name, role: 'outcome' },
        { column: grouping.name, role: 'group' },
      ],
      alpha: 0.05,
      rationale:
        'A Welch independent-samples t-test compares the mean of the numeric outcome across the two groups without assuming equal variance.',
      cautions: [
        'Check group sizes and variance assumptions; the Welch test is robust when group sizes differ.',
      ],
    };
  }
  return {
    technique: 'descriptives',
    columns: numeric.slice(0, 1).map((c) => ({ column: c.name, role: 'variable' })),
    rationale: 'Only descriptive statistics are proposed because no eligible grouping variable was found.',
    cautions: ['No matching grouping variable was found in this dataset version.'],
  };
}

function buildTranscribeResponse(promptText: string): unknown {
  const title = /^Dataset:\s*(.+)$/m.exec(promptText)?.[1]?.trim() || 'Media upload';
  return {
    summary: `Mock transcript of ${title} with two speakers.`,
    segments: [
      { speaker: 'Speaker 1', text: 'Welcome to the session.', startMs: 0, endMs: 2400 },
      { speaker: 'Speaker 2', text: 'Thanks. Let us walk through the checklist.', startMs: 2500, endMs: 5400 },
      { speaker: 'Speaker 1', text: 'The checklist helps when shifts change.', startMs: 5500, endMs: 8700 },
    ],
  };
}

function buildFallbackJson(promptText: string): unknown {
  if (/<media-metadata>/.test(promptText)) {
    return buildTranscribeResponse(promptText);
  }
  if (/<dataset-columns>/.test(promptText)) {
    return buildQueryPlanResponse(promptText);
  }
  if (/<untrusted-transcript>/.test(promptText)) {
    return buildCodeResponse(promptText);
  }
  if (/VERIFIED CANVAS OBJECTS/i.test(promptText) && /Target Chapter:/i.test(promptText)) {
    const targetMatch = promptText.match(/Target Chapter:\s*(.+)/);
    const heading = targetMatch?.[1]?.trim() || 'Generated Chapter';
    const nodeIds = [...promptText.matchAll(/- id=([0-9a-f-]{36})\s+\[([^\]]+)\]\s+(.+)/gi)].map((m) => ({
      id: m[1]!,
      type: m[2]!,
      title: m[3]!.trim(),
    }));
    const entryMarkers = [...promptText.matchAll(/marker=(\[\[entry:[0-9a-f-]{36}\]\])/gi)].map((m) => m[1]!);
    const anchorMarkers = [...promptText.matchAll(/marker=(\[\[anchor:[^\s]+\]\])/gi)].map((m) => m[1]!);
    const cites = [
      ...nodeIds.slice(0, 3).map((n) => `${n.title} [[${n.id}]]`),
      ...entryMarkers.slice(0, 2),
      ...anchorMarkers.slice(0, 1),
    ];
    const limitationNote = /STUDY & LITERATURE LIMITATIONS/i.test(promptText)
      ? ' Key methodological and evidence limitations identified in the project graph are preserved for review.'
      : '';
    const pendingNote = /MANDATORY EMPIRICAL DATA GUARD/i.test(promptText)
      ? ' Empirical results remain pending completion of data collection.'
      : '';
    return {
      heading,
      subsections: [
        {
          title: 'Synthesis from Research Graph',
          prose: `This section synthesizes ${cites.length > 0 ? cites.join(', ') : 'the current stage structure'}.${limitationNote}${pendingNote}`,
        },
      ],
    };
  }
  if (/citedAnchors|AI Observation|observations/i.test(promptText)) {
    return { observations: [] };
  }
  if (/Scholarly_Registry|discover|W1/i.test(promptText)) {
    return { works: [] };
  }
  if (/search queries/i.test(promptText)) {
    return { queries: ['structured evidence synthesis'] };
  }
  return { ok: true };
}

/**
 * Deterministic `buildModel` for `E2E_MOCKS=1`. Inspects `<untrusted-paper-text>`
 * prompts for `ai.extract` and returns grounded `ExtractOutput` JSON whose
 * anchors pass `resolveAnchor`. Never calls a real AI provider.
 */
export function createE2eBuildModel(): (
  model: AiModel,
  apiKey: string,
  env: AiEnv,
) => LanguageModel {
  return () =>
    new MockLanguageModelV4({
      doGenerate: async (options) => {
        const text = flattenPrompt(options.prompt as readonly unknown[]);
        const parsed = parsePaperBlocks(text);
        const payload = parsed
          ? buildExtractResponse(parsed.version, parsed.blocks)
          : buildFallbackJson(text);
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: MOCK_USAGE,
          warnings: [],
        };
      },
      doStream: async () => ({
        stream: convertArrayToReadableStream([
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 'e2e-text' },
          { type: 'text-delta', id: 'e2e-text', delta: 'Mock E2E response.' },
          { type: 'text-end', id: 'e2e-text' },
          { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: MOCK_USAGE },
        ]),
      }),
    });
}
