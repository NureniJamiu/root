// Feature: evidence-library, Property 28: AI answer citations resolve or are dropped

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { PassageAnchor } from '../../../data/anchor';
import { SOURCE_QUOTE_MAX } from '../../../data/limits';
import {
  createCitationRewriter,
  parseSourceMarker,
  resolveRefs,
  sourceMarker,
} from '../citations';
import type { AiSource } from '../contracts';
import {
  LIBRARY_PASSAGES_MAX,
  libraryChunkAnchor,
  libraryChunkKey,
  numberChunks,
} from '../project-content';
import type { Chunk, ChunkSource } from '../project-content';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function uuidFor(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

const INDEXED_ENTRY_IDS = Array.from({ length: 10 }, (_, i) => uuidFor('11111111', i + 1));
const UNINDEXED_ENTRY_IDS = Array.from({ length: 6 }, (_, i) => uuidFor('99999999', i + 1));

function anchorKey(a: PassageAnchor): string {
  return `${a.libraryEntryId}|${a.version}|${a.page}|${a.start}|${a.end}|${a.quote}`;
}

function rewriteSingle(text: string, refs: ReadonlyMap<string, AiSource>): string {
  const rewriter = createCitationRewriter(refs);
  return rewriter.push(text) + rewriter.flush();
}

function rewriteStreamed(
  text: string,
  cutPoints: readonly number[],
  refs: ReadonlyMap<string, AiSource>,
): string {
  const sorted = [...new Set(cutPoints.filter((i) => i > 0 && i < text.length))].sort(
    (a, b) => a - b,
  );
  const rewriter = createCitationRewriter(refs);
  let out = '';
  let prev = 0;
  for (const cut of sorted) {
    out += rewriter.push(text.slice(prev, cut));
    prev = cut;
  }
  out += rewriter.push(text.slice(prev));
  out += rewriter.flush();
  return out;
}

/** Extract every `[[anchor:...]]` marker emitted in rewritten output. */
function extractAnchorMarkers(output: string): string[] {
  const markers: string[] = [];
  for (const match of output.matchAll(/\[\[(anchor:[^\]]*)\]\]/g)) {
    markers.push(match[1]!);
  }
  return markers;
}

/* -------------------------------------------------------------------------- */
/* Generators                                                                 */
/* -------------------------------------------------------------------------- */

/** Passage quote text containing ASCII, punctuation, brackets, colons, Markdown chars, and Unicode. */
const quoteCharArb = fc.constantFrom(
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-_~*()[]%?!\'"\n/\\éüñΩ—αβ研究'.split(
    '',
  ),
);

const passageTextArb = fc
  .stringOf(quoteCharArb, { minLength: 1, maxLength: 160 })
  .filter((s) => s.trim().length > 0);

/** Plain answer prose guaranteed to contain no `[` or `]` so adjacent tokens never fuse. */
const proseCharArb = fc.constantFrom(
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-_*~()?!\'"\n/éü—α'.split(
    '',
  ),
);

const plainProseArb = fc.stringOf(proseCharArb, { minLength: 0, maxLength: 60 });

/** Ordinary non-citation bracketed text that must pass through unchanged. */
const ordinaryBracketArb = fc.constantFrom(
  '[see Figure 1]',
  '[Note: prelim data]',
  '[a link](https://example.com/paper)',
  '[Table 2, p. 4]',
  '[[unrelated heading]]',
  '[p < 0.05]',
);

type LibraryChunk = Chunk & { readonly source: Extract<ChunkSource, { kind: 'library' }> };

/** Generate a list of 1..20 indexed library chunks with distinct `(entryId, version, start)`. */
const indexedLibraryChunksArb: fc.Arbitrary<LibraryChunk[]> = fc
  .array(
    fc.record({
      entryId: fc.constantFrom(...INDEXED_ENTRY_IDS),
      version: fc.integer({ min: 1, max: 5 }),
      page: fc.integer({ min: 1, max: 50 }),
      gap: fc.integer({ min: 0, max: 50 }),
      title: fc.constantFrom('Sleep Study', 'Clinical Trial', 'Meta-Analysis', 'Field Report'),
      text: passageTextArb,
    }),
    { minLength: 1, maxLength: LIBRARY_PASSAGES_MAX },
  )
  .map((specs) => {
    const offsets = new Map<string, number>();
    return specs.map((spec) => {
      const bucket = `${spec.entryId}:v${spec.version}`;
      const start = (offsets.get(bucket) ?? 0) + spec.gap;
      const end = start + spec.text.length;
      offsets.set(bucket, end + 1);
      const source: Extract<ChunkSource, { kind: 'library' }> = {
        kind: 'library',
        entryId: spec.entryId,
        version: spec.version,
        page: spec.page,
        start,
        end,
      };
      return {
        key: libraryChunkKey(spec.entryId, spec.version, start),
        source,
        title: spec.title,
        text: spec.text,
        ideaIds: [],
      };
    });
  });

type AnchorMutation = 'entryId' | 'version' | 'page' | 'start' | 'end' | 'quote';

const anchorMutationArb = fc.constantFrom<AnchorMutation>(
  'entryId',
  'version',
  'page',
  'start',
  'end',
  'quote',
);

function mutateAnchor(anchor: PassageAnchor, kind: AnchorMutation): PassageAnchor {
  switch (kind) {
    case 'entryId':
      return { ...anchor, libraryEntryId: UNINDEXED_ENTRY_IDS[0]! };
    case 'version':
      return { ...anchor, version: anchor.version + 10 };
    case 'page':
      return { ...anchor, page: anchor.page + 100 };
    case 'start':
      return { ...anchor, start: anchor.start + 1, end: anchor.end + 1 };
    case 'end':
      return { ...anchor, end: anchor.end + 7 };
    case 'quote':
      return { ...anchor, quote: `${anchor.quote} [fabricated]` };
  }
}

/** Build a fabricated `[[anchor:...]]` marker guaranteed not to be in `indexedKeys`. */
function fabricatedAnchorMarkerArb(
  indexedAnchors: readonly PassageAnchor[],
  indexedKeys: ReadonlySet<string>,
): fc.Arbitrary<string> {
  const unindexedValidShape = fc
    .record({
      entryId: fc.constantFrom(...UNINDEXED_ENTRY_IDS),
      version: fc.integer({ min: 1, max: 5 }),
      page: fc.integer({ min: 1, max: 50 }),
      start: fc.integer({ min: 0, max: 5000 }),
      quote: passageTextArb,
    })
    .map(({ entryId, version, page, start, quote }) =>
      sourceMarker({
        kind: 'anchor',
        anchor: {
          libraryEntryId: entryId,
          version,
          page,
          start,
          end: start + quote.length,
          quote,
        },
      }),
    );

  const mutatedIndexed = fc
    .tuple(fc.constantFrom(...indexedAnchors), anchorMutationArb)
    .map(([anchor, mutation]) => mutateAnchor(anchor, mutation))
    .filter((mutated) => !indexedKeys.has(anchorKey(mutated)))
    .map((anchor) => sourceMarker({ kind: 'anchor', anchor }));

  const malformed = fc.constantFrom(
    '[[anchor:not-a-uuid:1:1:0:5:hello]]',
    '[[anchor:bad]]',
    `[[anchor:${INDEXED_ENTRY_IDS[0]}:0:1:0:5:zero-version]]`,
    `[[anchor:${INDEXED_ENTRY_IDS[0]}:1:0:0:5:zero-page]]`,
    `[[anchor:${INDEXED_ENTRY_IDS[0]}:1:1:-1:5:neg-start]]`,
    `[[anchor:${INDEXED_ENTRY_IDS[0]}:1:1:0:5:%E0%A4%A]]`,
    `[anchor:${UNINDEXED_ENTRY_IDS[0]}:1:1:0:5:single-bracket]`,
  );

  return fc.oneof(unindexedValidShape, mutatedIndexed, malformed);
}

interface AnswerToken {
  readonly raw: string;
  readonly expected: string;
  readonly emittedAnchors: readonly PassageAnchor[];
}

/** Build an arbitrary token stream for an AI answer given indexed library chunks. */
function answerTokensArb(
  chunks: readonly LibraryChunk[],
  refs: ReadonlyMap<string, AiSource>,
): fc.Arbitrary<AnswerToken[]> {
  const n = chunks.length;
  const indexedAnchors = chunks.map((c) => libraryChunkAnchor(c.source, c.text));
  const indexedKeys = new Set(indexedAnchors.map(anchorKey));

  const plainToken: fc.Arbitrary<AnswerToken> = plainProseArb.map((text) => ({
    raw: text,
    expected: text,
    emittedAnchors: [],
  }));

  const ordinaryBracketToken: fc.Arbitrary<AnswerToken> = ordinaryBracketArb.map((bracket) => ({
    raw: bracket,
    expected: bracket,
    emittedAnchors: [],
  }));

  const validRefToken: fc.Arbitrary<AnswerToken> = fc
    .tuple(fc.integer({ min: 1, max: n }), fc.boolean())
    .map(([idx, doubleBracket]) => {
      const ref = `L${idx}`;
      const source = refs.get(ref)!;
      const anchor = (source as Extract<AiSource, { kind: 'anchor' }>).anchor;
      return {
        raw: doubleBracket ? `[[${ref}]]` : `[${ref}]`,
        expected: sourceMarker(source),
        emittedAnchors: [anchor],
      };
    });

  const unknownRefToken: fc.Arbitrary<AnswerToken> = fc
    .tuple(
      fc.oneof(
        fc.constant(0),
        fc.constant(99),
        fc.integer({ min: n + 1, max: 9999 }),
      ),
      fc.boolean(),
    )
    .map(([idx, doubleBracket]) => ({
      raw: doubleBracket ? `[[L${idx}]]` : `[L${idx}]`,
      expected: '',
      emittedAnchors: [],
    }));

  const multiRefToken: fc.Arbitrary<AnswerToken> = fc
    .array(
      fc.oneof(
        fc.integer({ min: 1, max: n }).map((idx) => `L${idx}`),
        fc.constant('L0'),
        fc.constant('L99'),
        fc.integer({ min: n + 1, max: 999 }).map((idx) => `L${idx}`),
      ),
      { minLength: 2, maxLength: 4 },
    )
    .map((refList) => {
      const raw = `[[${refList.join(', ')}]]`;
      const resolved = resolveRefs(refList.join(', '), refs);
      const emittedAnchors = resolved
        .filter((s): s is Extract<AiSource, { kind: 'anchor' }> => s.kind === 'anchor')
        .map((s) => s.anchor);
      return {
        raw,
        expected: resolved.map(sourceMarker).join(''),
        emittedAnchors,
      };
    });

  const fabricatedAnchorToken: fc.Arbitrary<AnswerToken> = fabricatedAnchorMarkerArb(
    indexedAnchors,
    indexedKeys,
  ).map((raw) => ({
    raw,
    expected: '',
    emittedAnchors: [],
  }));

  return fc.array(
    fc.oneof(
      { weight: 3, arbitrary: plainToken },
      { weight: 1, arbitrary: ordinaryBracketToken },
      { weight: 3, arbitrary: validRefToken },
      { weight: 2, arbitrary: unknownRefToken },
      { weight: 2, arbitrary: multiRefToken },
      { weight: 2, arbitrary: fabricatedAnchorToken },
    ),
    { minLength: 1, maxLength: 24 },
  );
}

/* -------------------------------------------------------------------------- */
/* Property 28 tests                                                          */
/* -------------------------------------------------------------------------- */

describe('Property 28: AI answer citations resolve or are dropped', () => {
  it(
    'rewrites valid [[Lk]] refs to exact indexed [[anchor:...]] markers, drops unknown refs and fabricated anchors, and is invariant to stream chunking',
    () => {
      const scenarioArb = indexedLibraryChunksArb.chain((chunks) => {
        const { refs } = numberChunks(chunks, 'Indexed library passages');
        return answerTokensArb(chunks, refs).chain((tokens) => {
          const fullInput = tokens.map((t) => t.raw).join('');
          const maxLen = Math.max(1, fullInput.length);
          const cutsArb = fc.array(fc.integer({ min: 0, max: maxLen }), {
            minLength: 0,
            maxLength: 40,
          });
          return cutsArb.map((cutPoints) => ({ chunks, refs, tokens, fullInput, cutPoints }));
        });
      });

      fc.assert(
        fc.property(scenarioArb, ({ chunks, refs, tokens, fullInput, cutPoints }) => {
          const expectedOutput = tokens.map((t) => t.expected).join('');
          const expectedAnchors = tokens.flatMap((t) => t.emittedAnchors);

          const singleOut = rewriteSingle(fullInput, refs);
          const streamedOut = rewriteStreamed(fullInput, cutPoints, refs);

          // 4. Streaming in arbitrary chunk splits matches single-chunk rewriting exactly.
          expect(streamedOut).toBe(singleOut);

          // 2 & 3. Valid refs become exact [[anchor:...]] markers; unknown refs and fabricated
          // markers are dropped; all other text passes through unchanged.
          expect(singleOut).toBe(expectedOutput);

          // 1. Every emitted [[anchor:...]] marker parses cleanly and matches an exact indexed passage.
          const indexedByKey = new Map<string, PassageAnchor>();
          for (const chunk of chunks) {
            const anchor = libraryChunkAnchor(chunk.source, chunk.text);
            indexedByKey.set(anchorKey(anchor), anchor);
          }

          const emittedInners = extractAnchorMarkers(streamedOut);
          expect(emittedInners).toHaveLength(expectedAnchors.length);

          emittedInners.forEach((inner, i) => {
            const parsed = parseSourceMarker(inner);
            expect(parsed).not.toBeNull();
            expect(parsed!.kind).toBe('anchor');
            if (parsed && parsed.kind === 'anchor') {
              const matched = indexedByKey.get(anchorKey(parsed.anchor));
              expect(matched).toBeDefined();
              expect(parsed.anchor).toEqual(expectedAnchors[i]);
            }
          });
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'round-trips every library PassageAnchor through sourceMarker and parseSourceMarker, including special characters and quotes beyond SOURCE_QUOTE_MAX',
    () => {
      const sourceAndTextArb = fc.record({
        entryId: fc.uuid(),
        version: fc.integer({ min: 1, max: 10 }),
        page: fc.integer({ min: 1, max: 400 }),
        start: fc.integer({ min: 0, max: 50_000 }),
        text: fc.oneof(
          passageTextArb,
          fc
            .stringOf(quoteCharArb, { minLength: 10, maxLength: 60 })
            .map((unit) => unit.repeat(Math.ceil((SOURCE_QUOTE_MAX + 50) / unit.length))),
        ),
      });

      fc.assert(
        fc.property(sourceAndTextArb, ({ entryId, version, page, start, text }) => {
          const source: Extract<ChunkSource, { kind: 'library' }> = {
            kind: 'library',
            entryId,
            version,
            page,
            start,
            end: start + text.length,
          };
          const anchor = libraryChunkAnchor(source, text);
          expect(anchor.quote.length).toBeLessThanOrEqual(SOURCE_QUOTE_MAX);
          expect(anchor.end - anchor.start).toBe(anchor.quote.length);

          const marker = sourceMarker({ kind: 'anchor', anchor });
          expect(marker.startsWith('[[anchor:')).toBe(true);
          expect(marker.endsWith(']]')).toBe(true);

          const inner = marker.slice(2, -2);
          // Encoded payload must never leak brackets, whitespace, or Markdown formatting chars.
          expect(inner).not.toMatch(/[\[\]\s*_~()]/);

          const parsed = parseSourceMarker(inner);
          expect(parsed).toEqual({ kind: 'anchor', anchor });
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'produces identical output when streamed 1 character at a time vs random splits vs single chunk (including raw indexed and fabricated anchors)',
    () => {
      const streamArb = indexedLibraryChunksArb.chain((chunks) => {
        const { refs } = numberChunks(chunks, 'Context');
        const indexedAnchors = chunks.map((c) => libraryChunkAnchor(c.source, c.text));
        const indexedKeys = new Set(indexedAnchors.map(anchorKey));

        const rawIndexedAnchorArb = fc
          .constantFrom(...indexedAnchors)
          .map((anchor) => sourceMarker({ kind: 'anchor', anchor }));

        const partArb = fc.oneof(
          plainProseArb,
          ordinaryBracketArb,
          fc.integer({ min: 1, max: chunks.length }).map((i) => `[[L${i}]]`),
          fc.constantFrom('[[L0]]', '[[L99]]', `[[L${chunks.length + 1}]]`),
          rawIndexedAnchorArb,
          fabricatedAnchorMarkerArb(indexedAnchors, indexedKeys),
        );

        return fc.array(partArb, { minLength: 1, maxLength: 10 }).chain((parts) => {
          const full = parts.join('');
          const cutsArb = fc.array(fc.integer({ min: 0, max: Math.max(1, full.length) }), {
            minLength: 0,
            maxLength: 25,
          });
          return cutsArb.map((cuts) => ({ refs, full, cuts }));
        });
      });

      fc.assert(
        fc.property(streamArb, ({ refs, full, cuts }) => {
          const single = rewriteSingle(full, refs);
          const randomSplit = rewriteStreamed(full, cuts, refs);
          const charByChar = rewriteStreamed(
            full,
            Array.from({ length: full.length }, (_, i) => i),
            refs,
          );

          expect(randomSplit).toBe(single);
          expect(charByChar).toBe(single);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );

  it(
    'resolveRefs resolves only indexed library refs, deduplicates repeats, and drops out-of-index refs (including beyond LIBRARY_PASSAGES_MAX)',
    () => {
      const overflowChunksArb = fc
        .array(
          fc.record({
            entryId: fc.constantFrom(...INDEXED_ENTRY_IDS),
            version: fc.integer({ min: 1, max: 3 }),
            page: fc.integer({ min: 1, max: 20 }),
            text: passageTextArb,
          }),
          { minLength: 1, maxLength: LIBRARY_PASSAGES_MAX + 5 },
        )
        .map((specs) => {
          let cursor = 0;
          return specs.map((s): LibraryChunk => {
            const start = cursor;
            const end = start + s.text.length;
            cursor = end + 1;
            return {
              key: libraryChunkKey(s.entryId, s.version, start),
              source: {
                kind: 'library',
                entryId: s.entryId,
                version: s.version,
                page: s.page,
                start,
                end,
              },
              title: 'Paper',
              text: s.text,
              ideaIds: [],
            };
          });
        });

      const queryArb = overflowChunksArb.chain((chunks) => {
        const indexedCount = Math.min(chunks.length, LIBRARY_PASSAGES_MAX);
        const refIdsArb = fc.array(
          fc.oneof(
            fc.integer({ min: 1, max: indexedCount }),
            fc.constant(0),
            fc.constant(LIBRARY_PASSAGES_MAX + 1),
            fc.integer({ min: indexedCount + 1, max: 150 }),
          ),
          { minLength: 1, maxLength: 12 },
        );
        return refIdsArb.map((refIds) => ({ chunks, indexedCount, refIds }));
      });

      fc.assert(
        fc.property(queryArb, ({ chunks, indexedCount, refIds }) => {
          const { refs } = numberChunks(chunks, 'Context');
          expect(refs.size).toBe(indexedCount);

          const text = refIds.map((id) => `L${id}`).join(', ');
          const resolved = resolveRefs(text, refs);

          // Reference expectation: unique valid ids in order of first appearance.
          const seen = new Set<string>();
          const expected: AiSource[] = [];
          for (const id of refIds) {
            if (id < 1 || id > indexedCount) continue;
            const src = refs.get(`L${id}`);
            if (!src) continue;
            const marker = sourceMarker(src);
            if (!seen.has(marker)) {
              seen.add(marker);
              expected.push(src);
            }
          }

          expect(resolved).toEqual(expected);
        }),
        { numRuns: 100 },
      );
    },
    30_000,
  );
});
