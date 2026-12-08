import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { resolveAnchor } from '../../../data/anchor';
import type { AnchorFailure, PassageAnchor } from '../../../data/anchor';
import { extractedProvenance } from '../../../data/model/provenance';
import { ANCHORED_DIMENSION_IDS, CONFIDENCES, pendingRecord } from '../../evidence-record';
import type {
  Confidence,
  DimensionId,
  EvidenceItem,
  EvidenceRecord,
  ReviewStatus,
} from '../../evidence-record';
import { buildPaperText } from '../../pdf-extract';
import type { ExtractedPage, SourceBlock } from '../../pdf-extract';
import type { ExtractItem, ExtractOutput } from '../contracts';
import { validateExtractOutput } from '../extract-validate';
import type { ExtractablePaperText } from '../extract-validate';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const ENTRY_ID = '22222222-2222-4222-8222-222222222222';

function uuidFor(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeNextId(): () => string {
  let n = 1;
  return () => uuidFor('10000000', n++);
}

/** Non-empty readable block text (guaranteed at least one non-whitespace char). */
const blockTextArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[A-Za-z0-9][A-Za-z0-9 ,.;:()-]{2,36}[A-Za-z0-9.]$/)
  .filter((s) => s.trim().length > 0);

const sourceBlockArb: fc.Arbitrary<SourceBlock> = fc.record({
  kind: fc.constantFrom<'heading' | 'paragraph' | 'quote' | 'item'>(
    'heading',
    'paragraph',
    'quote',
    'item',
  ),
  text: blockTextArb,
});

const extractedPageArb: fc.Arbitrary<ExtractedPage> = fc.record({
  blocks: fc.array(sourceBlockArb, { minLength: 1, maxLength: 4 }),
});

/** Multi-page Paper_Text version built through `buildPaperText`. */
const paperTextArb: fc.Arbitrary<ExtractablePaperText> = fc
  .record({
    version: fc.integer({ min: 1, max: 20 }),
    pages: fc.array(extractedPageArb, { minLength: 1, maxLength: 6 }),
  })
  .map(({ version, pages }) => {
    const built = buildPaperText(pages);
    return {
      version,
      fullText: built.fullText,
      length: built.length,
      blocks: built.blocks,
    };
  });

const dimensionArb = fc.constantFrom<DimensionId>(...ANCHORED_DIMENSION_IDS);
const confidenceArb = fc.constantFrom<Confidence>(...CONFIDENCES);
const statusArb = fc.constantFrom<ReviewStatus>('candidate', 'accepted', 'verified', 'rejected');

type AnchorCorruption =
  | 'valid'
  | 'wrong-version-lower'
  | 'wrong-version-higher'
  | 'negative-start'
  | 'empty-span'
  | 'inverted-span'
  | 'end-past-length'
  | 'wrong-quote'
  | 'wrong-page'
  | 'separator-gap';

const anchorCorruptionArb = fc.constantFrom<AnchorCorruption>(
  'valid',
  'wrong-version-lower',
  'wrong-version-higher',
  'negative-start',
  'empty-span',
  'inverted-span',
  'end-past-length',
  'wrong-quote',
  'wrong-page',
  'separator-gap',
);

interface ProposalSpec {
  readonly dimensionId: DimensionId;
  readonly confidence: Confidence;
  readonly blockPick: number;
  readonly startFrac: number;
  readonly endFrac: number;
  readonly corruption: AnchorCorruption;
  readonly versionDelta: number;
  readonly pageDelta: number;
}

const proposalSpecArb: fc.Arbitrary<ProposalSpec> = fc.record({
  dimensionId: dimensionArb,
  confidence: confidenceArb,
  blockPick: fc.nat({ max: 100 }),
  startFrac: fc.double({ min: 0, max: 0.5, noNaN: true }),
  endFrac: fc.double({ min: 0.5, max: 1, noNaN: true }),
  corruption: anchorCorruptionArb,
  versionDelta: fc.integer({ min: 1, max: 5 }),
  pageDelta: fc.integer({ min: 1, max: 5 }),
});

interface ExistingItemSpec {
  readonly dimensionId: DimensionId;
  readonly reviewStatus: ReviewStatus;
  readonly blockPick: number;
}

const existingItemSpecArb: fc.Arbitrary<ExistingItemSpec> = fc.record({
  dimensionId: dimensionArb,
  reviewStatus: statusArb,
  blockPick: fc.nat({ max: 100 }),
});

/** Build a valid subspan anchor inside `paperText.blocks[blockIdx]`. */
function buildValidSubspan(
  paperText: ExtractablePaperText,
  blockPick: number,
  startFrac: number,
  endFrac: number,
): ExtractItem['anchor'] {
  const block = paperText.blocks[blockPick % paperText.blocks.length]!;
  const blockLen = block.end - block.start;
  const relStart = Math.min(blockLen - 1, Math.floor(startFrac * blockLen));
  const relEnd = Math.max(relStart + 1, Math.min(blockLen, Math.ceil(endFrac * blockLen)));
  const start = block.start + relStart;
  const end = block.start + relEnd;
  return {
    version: paperText.version,
    page: block.page,
    start,
    end,
    quote: paperText.fullText.slice(start, end),
  };
}

/** Build either a valid or specifically corrupted anchor for `paperText`. */
function buildAnchor(
  paperText: ExtractablePaperText,
  spec: ProposalSpec,
): {
  readonly anchor: ExtractItem['anchor'];
  readonly expectedReason: 'survives' | 'wrong-version' | 'anchor-invalid';
  readonly expectedAnchorFailure?: AnchorFailure;
} {
  const base = buildValidSubspan(paperText, spec.blockPick, spec.startFrac, spec.endFrac);

  switch (spec.corruption) {
    case 'valid':
      return { anchor: base, expectedReason: 'survives' };

    case 'wrong-version-lower': {
      const wrongVersion =
        paperText.version > 1 ? Math.max(1, paperText.version - spec.versionDelta) : paperText.version + spec.versionDelta;
      return {
        anchor: { ...base, version: wrongVersion },
        expectedReason: 'wrong-version',
      };
    }

    case 'wrong-version-higher':
      return {
        anchor: { ...base, version: paperText.version + spec.versionDelta },
        expectedReason: 'wrong-version',
      };

    case 'negative-start':
      return {
        anchor: { ...base, start: -1 },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'out-of-range',
      };

    case 'empty-span':
      return {
        anchor: { ...base, end: base.start, quote: '' },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'out-of-range',
      };

    case 'inverted-span':
      return {
        anchor: { ...base, start: base.end, end: base.start },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'out-of-range',
      };

    case 'end-past-length':
      return {
        anchor: { ...base, end: paperText.length + spec.pageDelta },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'out-of-range',
      };

    case 'wrong-quote':
      return {
        anchor: { ...base, quote: `${base.quote} [corrupted]` },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'quote-mismatch',
      };

    case 'wrong-page':
      return {
        anchor: { ...base, page: base.page + spec.pageDelta },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'page-mismatch',
      };

    case 'separator-gap': {
      if (paperText.blocks.length >= 2) {
        // The single `\n` separator sits at `blocks[0].end`, outside every block.
        const gapOffset = paperText.blocks[0]!.end;
        return {
          anchor: {
            version: paperText.version,
            page: paperText.blocks[0]!.page,
            start: gapOffset,
            end: gapOffset + 1,
            quote: paperText.fullText.slice(gapOffset, gapOffset + 1),
          },
          expectedReason: 'anchor-invalid',
          expectedAnchorFailure: 'page-mismatch',
        };
      }
      return {
        anchor: { ...base, page: base.page + spec.pageDelta },
        expectedReason: 'anchor-invalid',
        expectedAnchorFailure: 'page-mismatch',
      };
    }
  }
}

function buildExistingRecord(
  paperText: ExtractablePaperText,
  specs: readonly ExistingItemSpec[],
): EvidenceRecord {
  const base = pendingRecord(ENTRY_ID);
  const byDim = new Map<DimensionId, EvidenceItem[]>();

  specs.forEach((spec, i) => {
    const block = paperText.blocks[spec.blockPick % paperText.blocks.length]!;
    const anchor: PassageAnchor = {
      libraryEntryId: ENTRY_ID,
      version: paperText.version,
      page: block.page,
      start: block.start,
      end: block.end,
      quote: paperText.fullText.slice(block.start, block.end),
    };
    const item: EvidenceItem = {
      id: uuidFor('eeeeeeee', i + 1),
      entryId: ENTRY_ID,
      dimensionId: spec.dimensionId,
      text: `Existing stored item ${i}`,
      itemKind: 'stated',
      confidence: 'supported',
      reviewStatus: spec.reviewStatus,
      anchor,
      provenance: extractedProvenance(anchor, { by: 'researcher' }),
    };
    const list = byDim.get(spec.dimensionId) ?? [];
    list.push(item);
    byDim.set(spec.dimensionId, list);
  });

  return {
    ...base,
    dimensions: base.dimensions.map((d) => {
      const items = byDim.get(d.dimensionId);
      return items ? { ...d, state: 'found', items } : d;
    }),
  };
}

/* -------------------------------------------------------------------------- */
/* Property                                                                   */
/* -------------------------------------------------------------------------- */

describe('validateExtractOutput — anchor-validation discard (Requirement 11.6)', () => {
  // Feature: evidence-library, Property 14: Extractor discards items failing anchor validation
  it('keeps exactly the non-duplicate stated items with highest-version valid anchors and discards all others with typed reasons', () => {
    const scenarioArb = fc.record({
      paperText: paperTextArb,
      existing: fc.array(existingItemSpecArb, { maxLength: 6 }),
      proposals: fc.array(proposalSpecArb, { minLength: 1, maxLength: 15 }),
    });

    fc.assert(
      fc.property(scenarioArb, ({ paperText, existing, proposals }) => {
        const existingRecord = buildExistingRecord(paperText, existing);
        const existingSnapshot = structuredClone(existingRecord);

        const itemsByDim = new Map<DimensionId, ExtractItem[]>();
        interface ProposalExpectation {
          readonly text: string;
          readonly dimensionId: DimensionId;
          readonly anchor: ExtractItem['anchor'];
          readonly expectedReason: 'survives' | 'wrong-version' | 'anchor-invalid';
          readonly expectedAnchorFailure: AnchorFailure | undefined;
        }
        const expectations: ProposalExpectation[] = [];

        proposals.forEach((spec, idx) => {
          const text = `Proposed stated claim ${idx}`;
          const built = buildAnchor(paperText, spec);
          const item: ExtractItem = {
            text,
            itemKind: 'stated',
            confidence: spec.confidence,
            anchor: built.anchor,
          };
          expectations.push({
            text,
            dimensionId: spec.dimensionId,
            anchor: built.anchor,
            expectedReason: built.expectedReason,
            expectedAnchorFailure: built.expectedAnchorFailure,
          });
          const list = itemsByDim.get(spec.dimensionId) ?? [];
          list.push(item);
          itemsByDim.set(spec.dimensionId, list);
        });

        const output: ExtractOutput = {
          dimensions: [...itemsByDim.entries()].map(([dimensionId, items]) => ({
            dimensionId,
            items,
          })),
        };

        const result = validateExtractOutput(output, {
          entryId: ENTRY_ID,
          paperText,
          existingRecord,
          nextId: makeNextId(),
        });

        // 1. Every surviving item has highest-version anchor pinned to entryId and passes resolveAnchor.
        for (const item of result.survivingItems) {
          expect(item.anchor.libraryEntryId).toBe(ENTRY_ID);
          expect(item.anchor.version).toBe(paperText.version);
          const res = resolveAnchor(paperText, item.anchor);
          expect(res).toEqual({ resolved: true, text: item.anchor.quote });
        }

        // 2. Partition invariant: no proposal is lost or double-counted.
        expect(result.survivingItems.length + result.discardedItems.length).toBe(
          expectations.length,
        );

        const survivingByText = new Map(result.survivingItems.map((it) => [it.text, it] as const));
        const discardedByText = new Map(
          result.discardedItems.map((d) => [d.item.text, d] as const),
        );

        // 3. Every valid non-duplicate stated item survives; every invalid one is discarded with the exact reason.
        for (const exp of expectations) {
          const fullAnchor: PassageAnchor = { libraryEntryId: ENTRY_ID, ...exp.anchor };
          const versionOk = fullAnchor.version === paperText.version;
          const resolution = resolveAnchor(paperText, fullAnchor);

          if (exp.expectedReason === 'survives') {
            expect(versionOk).toBe(true);
            expect(resolution.resolved).toBe(true);
            expect(discardedByText.has(exp.text)).toBe(false);
            const survivor = survivingByText.get(exp.text);
            expect(survivor).toBeDefined();
            expect(survivor!.dimensionId).toBe(exp.dimensionId);
            expect(survivor!.anchor).toEqual(fullAnchor);
          } else if (exp.expectedReason === 'wrong-version') {
            expect(versionOk).toBe(false);
            expect(survivingByText.has(exp.text)).toBe(false);
            const discard = discardedByText.get(exp.text);
            expect(discard).toBeDefined();
            expect(discard!.reason).toBe('wrong-version');
          } else {
            expect(versionOk).toBe(true);
            expect(resolution.resolved).toBe(false);
            expect(survivingByText.has(exp.text)).toBe(false);
            const discard = discardedByText.get(exp.text);
            expect(discard).toBeDefined();
            expect(discard!.reason).toBe('anchor-invalid');
            expect(discard!.anchorFailure).toBe(exp.expectedAnchorFailure);
          }
        }

        // 4. Existing record and its other items are left completely unchanged.
        expect(existingRecord).toEqual(existingSnapshot);
      }),
      { numRuns: 100 },
    );
  }, 30_000);

  // Feature: evidence-library, Property 14: Extractor discards items failing anchor validation
  it('also discards rooted interpretation items whose anchors fail version or resolveAnchor checks', () => {
    const scenarioArb = fc.record({
      paperText: paperTextArb,
      proposals: fc.array(proposalSpecArb, { minLength: 1, maxLength: 10 }),
    });

    fc.assert(
      fc.property(scenarioArb, ({ paperText, proposals }) => {
        const existingRecord = pendingRecord(ENTRY_ID);
        const rootAnchor = buildValidSubspan(paperText, 0, 0, 1);

        const itemsByDim = new Map<DimensionId, ExtractItem[]>();
        const push = (dim: DimensionId, item: ExtractItem): void => {
          const list = itemsByDim.get(dim) ?? [];
          list.push(item);
          itemsByDim.set(dim, list);
        };

        // One guaranteed-valid stated root item in this batch.
        push('findings', {
          key: 'root-stated',
          text: 'Root stated evidence item',
          itemKind: 'stated',
          confidence: 'supported',
          anchor: rootAnchor,
        });

        const interpExpectations: {
          readonly text: string;
          readonly expectedReason: 'survives' | 'wrong-version' | 'anchor-invalid';
          readonly expectedAnchorFailure: AnchorFailure | undefined;
        }[] = [];

        proposals.forEach((spec, idx) => {
          const text = `Proposed interpretation ${idx}`;
          const built = buildAnchor(paperText, spec);
          interpExpectations.push({
            text,
            expectedReason: built.expectedReason,
            expectedAnchorFailure: built.expectedAnchorFailure,
          });
          push(spec.dimensionId, {
            text,
            itemKind: 'interpretation',
            confidence: spec.confidence,
            derivesFrom: ['root-stated'],
            anchor: built.anchor,
          });
        });

        const output: ExtractOutput = {
          dimensions: [...itemsByDim.entries()].map(([dimensionId, items]) => ({
            dimensionId,
            items,
          })),
        };

        const result = validateExtractOutput(output, {
          entryId: ENTRY_ID,
          paperText,
          existingRecord,
          nextId: makeNextId(),
        });

        for (const item of result.survivingItems) {
          expect(item.anchor.version).toBe(paperText.version);
          expect(resolveAnchor(paperText, item.anchor).resolved).toBe(true);
        }

        const survivingInterps = new Map(
          result.survivingItems
            .filter((it) => it.itemKind === 'interpretation')
            .map((it) => [it.text, it] as const),
        );
        const discardedInterps = new Map(
          result.discardedItems
            .filter((d) => d.item.itemKind === 'interpretation')
            .map((d) => [d.item.text, d] as const),
        );

        expect(survivingInterps.size + discardedInterps.size).toBe(interpExpectations.length);

        for (const exp of interpExpectations) {
          if (exp.expectedReason === 'survives') {
            expect(survivingInterps.has(exp.text)).toBe(true);
            expect(discardedInterps.has(exp.text)).toBe(false);
          } else if (exp.expectedReason === 'wrong-version') {
            expect(survivingInterps.has(exp.text)).toBe(false);
            expect(discardedInterps.get(exp.text)?.reason).toBe('wrong-version');
          } else {
            expect(survivingInterps.has(exp.text)).toBe(false);
            const discard = discardedInterps.get(exp.text);
            expect(discard?.reason).toBe('anchor-invalid');
            expect(discard?.anchorFailure).toBe(exp.expectedAnchorFailure);
          }
        }
      }),
      { numRuns: 100 },
    );
  }, 30_000);
});
