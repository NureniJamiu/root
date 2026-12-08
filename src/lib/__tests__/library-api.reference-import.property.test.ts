// @vitest-environment node
/**
 * Property test — Property 10: Reference import counts partition the file
 * (task 8.8).
 *
 * // Feature: evidence-library, Property 10: Reference import counts partition the file
 *
 * For any Reference_File within the size and entry limits, the number of
 * references added as new entries, the number matched to existing entries by
 * Normalised_DOI (including a second entry in the same file with the same
 * Normalised_DOI), and the number skipped sum to the number of entries in the
 * file, and the stored entry count increases by exactly `added`.
 *
 * Validates: Requirements 8.3.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { memoryBlobStore } from '../blob-store';
import { normaliseDoi } from '../doi';
import { createLibraryRouter } from '../library-api';
import type { ReferenceImportResult } from '../library-api';
import { createLibraryStore } from '../library-store';
import type { ContentState, LibraryStore } from '../library-store';
import type { ReferenceFormat } from '../reference-io';
import { memorySql } from './memory-sql';

/* -------------------------------------------------------------------------- */
/* Test HTTP harness (one listening server, fresh app/store per property run) */
/* -------------------------------------------------------------------------- */

let currentApp: express.Express | null = null;
let server: http.Server;
let baseUrl = '';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (!currentApp) {
      res.statusCode = 500;
      res.end('No app mounted');
      return;
    }
    currentApp(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}/api/library`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function mountStore(store: LibraryStore): void {
  const app = express();
  app.use('/api/library', (req, res, next) => {
    const userId = req.header('x-user');
    if (!userId) {
      res.status(401).json({ error: 'Not signed in' });
      return;
    }
    res.locals.userId = userId;
    next();
  });
  app.use(
    '/api/library',
    createLibraryRouter({
      store,
      defaultPlan: 'pro',
    }),
  );
  currentApp = app;
}

/* -------------------------------------------------------------------------- */
/* Arbitraries & Reference_File builders                                      */
/* -------------------------------------------------------------------------- */

const USER_ID = 'researcher-import-prop';

/** Safe single-line text for titles/authors without BibTeX/RIS delimiters. */
const safeWordArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{1,10}$/);
const safeTitleArb = fc
  .array(safeWordArb, { minLength: 1, maxLength: 5 })
  .map((words) => words.join(' '));
const safeAuthorArb = fc
  .tuple(safeWordArb, safeWordArb)
  .map(([family, given]) => `${family}, ${given}`);

/** Canonical bare DOI (`10.<registrant>/<suffix>`, lowercase). */
const canonicalDoiArb = fc
  .tuple(
    fc.integer({ min: 1000, max: 99999 }),
    fc.stringMatching(/^[a-z0-9][a-z0-9.-]{1,12}[a-z0-9]$/),
  )
  .map(([reg, suffix]) => `10.${reg}/${suffix}`);

/** Prefix/case/whitespace variation that normalises back to the same DOI. */
const DOI_PREFIXES = [
  '',
  'doi:',
  'DOI:',
  'Doi:',
  'https://doi.org/',
  'HTTPS://DOI.ORG/',
  'http://doi.org/',
  'https://dx.doi.org/',
  'HTTP://DX.DOI.ORG/',
] as const;

interface DoiStyle {
  prefix: (typeof DOI_PREFIXES)[number];
  upper: boolean;
  leadingSpaces: string;
  trailingSpaces: string;
}

const doiStyleArb: fc.Arbitrary<DoiStyle> = fc.record({
  prefix: fc.constantFrom(...DOI_PREFIXES),
  upper: fc.boolean(),
  leadingSpaces: fc.constantFrom('', ' ', '  '),
  trailingSpaces: fc.constantFrom('', ' ', '  '),
});

function formatDoiVariant(canonical: string, style: DoiStyle): string {
  const body = style.upper ? canonical.toUpperCase() : canonical;
  return `${style.leadingSpaces}${style.prefix}${body}${style.trailingSpaces}`;
}

interface SeedEntrySpec {
  title: string;
  doi: string;
  contentState: ContentState;
}

const seedEntryArb: fc.Arbitrary<SeedEntrySpec> = fc.record({
  title: safeTitleArb,
  doi: canonicalDoiArb,
  contentState: fc.constantFrom<ContentState>('metadata-only', 'processing', 'full-text'),
});

type FileEntryKind =
  | 'new-with-doi'
  | 'new-without-doi'
  | 'dup-library'
  | 'dup-in-file'
  | 'unreadable-no-title'
  | 'unreadable-empty-title';

interface FileEntrySpec {
  kind: FileEntryKind;
  title: string;
  author: string;
  year: number;
  freshDoi: string;
  targetIndex: number;
  doiStyle: DoiStyle;
}

const fileEntryArb: fc.Arbitrary<FileEntrySpec> = fc.record({
  kind: fc.constantFrom<FileEntryKind>(
    'new-with-doi',
    'new-without-doi',
    'dup-library',
    'dup-in-file',
    'unreadable-no-title',
    'unreadable-empty-title',
  ),
  title: safeTitleArb,
  author: safeAuthorArb,
  year: fc.integer({ min: 1970, max: 2026 }),
  freshDoi: canonicalDoiArb,
  targetIndex: fc.nat({ max: 100 }),
  doiStyle: doiStyleArb,
});

interface UnreadableTailSpec {
  includeSyntaxError: boolean;
  title: string;
  year: number;
}

const unreadableTailArb: fc.Arbitrary<UnreadableTailSpec> = fc.record({
  includeSyntaxError: fc.boolean(),
  title: safeTitleArb,
  year: fc.integer({ min: 1970, max: 2026 }),
});

interface BuiltFile {
  filename: string;
  content: string;
  totalEntryCount: number;
  expectedAdded: number;
  expectedMatched: number;
  expectedSkipped: number;
}

function renderBibtexReadable(
  key: string,
  title: string,
  author: string,
  year: number,
  doi?: string,
): string {
  const fields = [
    `  title = {${title}}`,
    `  author = {${author}}`,
    `  year = {${year}}`,
    ...(doi !== undefined ? [`  doi = {${doi}}`] : []),
  ];
  return `@article{${key},\n${fields.join(',\n')}\n}`;
}

function renderRisReadable(
  title: string,
  author: string,
  year: number,
  doi?: string,
): string {
  const lines = [
    'TY  - JOUR',
    `TI  - ${title}`,
    `AU  - ${author}`,
    `PY  - ${year}`,
    ...(doi !== undefined ? [`DO  - ${doi}`] : []),
    'ER  - ',
  ];
  return lines.join('\n');
}

function renderUnreadable(
  format: ReferenceFormat,
  variant: 'no-title' | 'empty-title' | 'syntax-error',
  index: number,
  author: string,
  year: number,
  title: string,
): string {
  if (format === 'bibtex') {
    if (variant === 'no-title') {
      return `@article{notitle${index},\n  author = {${author}},\n  year = {${year}}\n}`;
    }
    if (variant === 'empty-title') {
      return `@misc{emptytitle${index},\n  title = {   },\n  year = {${year}}\n}`;
    }
    // Unterminated entry (missing closing brace) — placed at EOF so it does
    // not swallow any subsequent entry.
    return `@article{broken${index},\n  title = {${title}},\n  year = {${year}}`;
  }
  // RIS format
  if (variant === 'no-title') {
    return ['TY  - JOUR', `AU  - ${author}`, `PY  - ${year}`, 'ER  - '].join('\n');
  }
  if (variant === 'empty-title') {
    return ['TY  - JOUR', 'TI  -    ', `PY  - ${year}`, 'ER  - '].join('\n');
  }
  // Unterminated RIS record with no title (missing both TI and ER).
  return ['TY  - JOUR', `PY  - ${year}`].join('\n');
}

/**
 * Materialise a Reference_File (`.bib` or `.ris`) from generated specs and
 * compute the exact expected partition counts independently of the router.
 */
function buildReferenceFile(
  format: ReferenceFormat,
  seededDois: readonly string[],
  entrySpecs: readonly FileEntrySpec[],
  tail: UnreadableTailSpec,
): BuiltFile {
  const knownDois = new Set<string>(seededDois);
  const inFileDois: string[] = [];
  const rawEntries: string[] = [];

  let expectedAdded = 0;
  let expectedMatched = 0;
  let expectedSkipped = 0;

  for (let i = 0; i < entrySpecs.length; i++) {
    const spec = entrySpecs[i]!;
    const key = `ref${i + 1}`;

    if (spec.kind === 'unreadable-no-title') {
      rawEntries.push(renderUnreadable(format, 'no-title', i + 1, spec.author, spec.year, spec.title));
      expectedSkipped++;
      continue;
    }

    if (spec.kind === 'unreadable-empty-title') {
      rawEntries.push(renderUnreadable(format, 'empty-title', i + 1, spec.author, spec.year, spec.title));
      expectedSkipped++;
      continue;
    }

    if (spec.kind === 'new-without-doi') {
      rawEntries.push(
        format === 'bibtex'
          ? renderBibtexReadable(key, spec.title, spec.author, spec.year)
          : renderRisReadable(spec.title, spec.author, spec.year),
      );
      expectedAdded++;
      continue;
    }

    let rawDoi: string;
    if (spec.kind === 'dup-library' && seededDois.length > 0) {
      const target = seededDois[spec.targetIndex % seededDois.length]!;
      rawDoi = formatDoiVariant(target, spec.doiStyle);
    } else if (spec.kind === 'dup-in-file' && inFileDois.length > 0) {
      const target = inFileDois[spec.targetIndex % inFileDois.length]!;
      rawDoi = formatDoiVariant(target, spec.doiStyle);
    } else {
      // Fresh DOI (or fallback when no library/in-file DOI exists yet).
      rawDoi = formatDoiVariant(spec.freshDoi, spec.doiStyle);
    }

    const norm = normaliseDoi(rawDoi);
    if (norm) {
      inFileDois.push(norm);
      if (knownDois.has(norm)) {
        expectedMatched++;
      } else {
        knownDois.add(norm);
        expectedAdded++;
      }
    } else {
      expectedAdded++;
    }

    rawEntries.push(
      format === 'bibtex'
        ? renderBibtexReadable(key, spec.title, spec.author, spec.year, rawDoi)
        : renderRisReadable(spec.title, spec.author, spec.year, rawDoi),
    );
  }

  if (tail.includeSyntaxError) {
    rawEntries.push(
      renderUnreadable(format, 'syntax-error', entrySpecs.length + 1, 'Syntax, Error', tail.year, tail.title),
    );
    expectedSkipped++;
  }

  const filename = format === 'bibtex' ? 'import.bib' : 'import.ris';
  const content = `${rawEntries.join('\n\n')}\n`;

  return {
    filename,
    content,
    totalEntryCount: rawEntries.length,
    expectedAdded,
    expectedMatched,
    expectedSkipped,
  };
}

async function postReferenceImport(
  filename: string,
  content: string,
  delivery: 'json' | 'raw',
): Promise<{ status: number; body: ReferenceImportResult & { code?: string; error?: string } }> {
  const res =
    delivery === 'json'
      ? await fetch(`${baseUrl}/reference-import`, {
          method: 'POST',
          headers: {
            'x-user': USER_ID,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ filename, content }),
        })
      : await fetch(`${baseUrl}/reference-import?filename=${encodeURIComponent(filename)}`, {
          method: 'POST',
          headers: {
            'x-user': USER_ID,
            'content-type': 'text/plain; charset=utf-8',
          },
          body: content,
        });

  const body = (await res.json()) as ReferenceImportResult & { code?: string; error?: string };
  return { status: res.status, body };
}

/* -------------------------------------------------------------------------- */
/* Property 10: Reference import counts partition the file                    */
/* -------------------------------------------------------------------------- */

describe('Property 10: Reference import counts partition the file', () => {
  // Feature: evidence-library, Property 10: Reference import counts partition the file
  test('added + matched + skipped equals entryCount and store grows by exactly added', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ReferenceFormat>('bibtex', 'ris'),
        fc.constantFrom<'json' | 'raw'>('json', 'raw'),
        fc.array(seedEntryArb, { minLength: 0, maxLength: 4 }),
        fc.array(fileEntryArb, { minLength: 1, maxLength: 12 }),
        unreadableTailArb,
        async (format, delivery, seedSpecs, entrySpecs, tail) => {
          const sql = memorySql();
          const store = createLibraryStore(sql, memoryBlobStore());
          mountStore(store);

          // Pre-seed distinct-DOI entries in the library.
          const seededDois: string[] = [];
          const seenSeed = new Set<string>();
          for (const seed of seedSpecs) {
            const norm = normaliseDoi(seed.doi);
            if (!norm || seenSeed.has(norm)) continue;
            seenSeed.add(norm);
            seededDois.push(norm);
            await store.create(USER_ID, 'pro', {
              origin: 'researcher',
              contentState: seed.contentState,
              metadata: { title: seed.title, doi: norm },
            });
          }

          const beforeCount = (await store.list(USER_ID)).length;
          const file = buildReferenceFile(format, seededDois, entrySpecs, tail);
          const { status, body } = await postReferenceImport(file.filename, file.content, delivery);

          const allSkipped = file.expectedAdded === 0 && file.expectedMatched === 0;
          if (allSkipped) {
            expect(status).toBe(400);
            expect(body.code).toBe('no-readable-references');
          } else {
            expect(status).toBe(200);
            expect(body.incomplete).toBe(false);
          }

          // Partition invariant (Requirement 8.3): added + matched + skipped === entryCount.
          expect(body.entryCount).toBe(file.totalEntryCount);
          expect(body.added + body.matched + body.skipped.length).toBe(file.totalEntryCount);
          expect(body.added + body.matched + body.skipped.length).toBe(body.entryCount);

          // Exact breakdown matches independent oracle.
          expect(body.added).toBe(file.expectedAdded);
          expect(body.matched).toBe(file.expectedMatched);
          expect(body.skipped.length).toBe(file.expectedSkipped);
          expect(body.entries.length).toBe(body.added);

          // Every skipped entry carries valid 1-based position, line and non-empty reason.
          for (const skipped of body.skipped) {
            expect(skipped.position).toBeGreaterThanOrEqual(1);
            expect(skipped.position).toBeLessThanOrEqual(file.totalEntryCount);
            expect(skipped.line).toBeGreaterThanOrEqual(1);
            expect(skipped.reason.trim().length).toBeGreaterThan(0);
          }

          // Stored library entry count increased by exactly `added`.
          const afterCount = (await store.list(USER_ID)).length;
          expect(afterCount - beforeCount).toBe(body.added);
        },
      ),
      { numRuns: 100 },
    );
  }, 30_000);

  // Feature: evidence-library, Property 10: Reference import counts partition the file
  test('all-skipped reference files return 400 with counts partitioning entryCount and zero entries stored', async () => {
    const skippedOnlyEntryArb = fc.record({
      variant: fc.constantFrom<'no-title' | 'empty-title'>('no-title', 'empty-title'),
      author: safeAuthorArb,
      year: fc.integer({ min: 1970, max: 2026 }),
      title: safeTitleArb,
    });

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ReferenceFormat>('bibtex', 'ris'),
        fc.array(skippedOnlyEntryArb, { minLength: 1, maxLength: 6 }),
        unreadableTailArb,
        async (format, badEntries, tail) => {
          const sql = memorySql();
          const store = createLibraryStore(sql, memoryBlobStore());
          mountStore(store);

          const rawEntries = badEntries.map((entry, idx) =>
            renderUnreadable(format, entry.variant, idx + 1, entry.author, entry.year, entry.title),
          );
          if (tail.includeSyntaxError) {
            rawEntries.push(
              renderUnreadable(format, 'syntax-error', badEntries.length + 1, 'Bad, Entry', tail.year, tail.title),
            );
          }

          const totalEntryCount = rawEntries.length;
          const filename = format === 'bibtex' ? 'all-bad.bib' : 'all-bad.ris';
          const content = `${rawEntries.join('\n\n')}\n`;

          const beforeCount = (await store.list(USER_ID)).length;
          const { status, body } = await postReferenceImport(filename, content, 'json');

          expect(status).toBe(400);
          expect(body.code).toBe('no-readable-references');
          expect(body.added).toBe(0);
          expect(body.matched).toBe(0);
          expect(body.skipped.length).toBe(totalEntryCount);
          expect(body.entryCount).toBe(totalEntryCount);
          expect(body.added + body.matched + body.skipped.length).toBe(totalEntryCount);

          const afterCount = (await store.list(USER_ID)).length;
          expect(afterCount - beforeCount).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  }, 30_000);
});
