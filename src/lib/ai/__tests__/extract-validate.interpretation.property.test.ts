import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { extractedProvenance } from '../../../data/model/provenance';
import { ANCHORED_DIMENSION_IDS, pendingRecord } from '../../evidence-record';
import type {
  DimensionId,
  EvidenceItem,
  EvidenceRecord,
  ItemKind,
  ReviewStatus,
} from '../../evidence-record';
import type { ExtractItem, ExtractOutput } from '../contracts';
import { validateExtractOutput } from '../extract-validate';
import type { ExtractablePaperText } from '../extract-validate';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const VERSION = 3;

const BLOCKS = [
  'Sample size was 120 participants across three clinics.',
  'Treatment reduced symptom scores by 35 percent (p < 0.01).',
  'Follow-up lasted only six weeks, limiting long-term conclusions.',
] as const;

function makePaperText(): ExtractablePaperText {
  const fullText = BLOCKS.join('\n');
  const blocks: { page: number; start: number; end: number }[] = [];
  let cursor = 0;
  BLOCKS.forEach((b, i) => {
    blocks.push({ page: i + 1, start: cursor, end: cursor + b.length });
    cursor += b.length + 1;
  });
  return { version: VERSION, fullText, length: fullText.length, blocks };
}

const PAPER_TEXT = makePaperText();

/** A valid extract anchor on block `blockIdx` of the highest Paper_Text version. */
function validAnchor(blockIdx: number): ExtractItem['anchor'] {
  const block = PAPER_TEXT.blocks[blockIdx % PAPER_TEXT.blocks.length]!;
  return {
    version: VERSION,
    page: block.page,
    start: block.start,
    end: block.end,
    quote: PAPER_TEXT.fullText.slice(block.start, block.end),
  };
}

/** An anchor that fails `resolveAnchor` (quote does not match the passage). */
function invalidAnchor(blockIdx: number): ExtractItem['anchor'] {
  return { ...validAnchor(blockIdx), quote: 'This passage does not appear in the paper text at all.' };
}

function uuidFor(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function makeNextId(): () => string {
  let n = 1;
  return () => uuidFor('00000000', n++);
}

/* -------------------------------------------------------------------------- */
/* Generators                                                                 */
/* -------------------------------------------------------------------------- */

const dimensionArb = fc.constantFrom<DimensionId>(...ANCHORED_DIMENSION_IDS);
const statusArb = fc.constantFrom<ReviewStatus>('candidate', 'accepted', 'verified', 'rejected');
const blockArb = fc.nat({ max: BLOCKS.length - 1 });

interface StoredSpec {
  readonly dimensionId: DimensionId;
  readonly itemKind: ItemKind;
  readonly reviewStatus: ReviewStatus;
  readonly block: number;
}

const storedSpecArb: fc.Arbitrary<StoredSpec> = fc.record({
  dimensionId: dimensionArb,
  itemKind: fc.constantFrom<ItemKind>('stated', 'interpretation'),
  reviewStatus: statusArb,
  block: blockArb,
});

interface BatchStatedSpec {
  readonly dimensionId: DimensionId;
  readonly block: number;
}

const batchStatedArb: fc.Arbitrary<BatchStatedSpec> = fc.record({
  dimensionId: dimensionArb,
  block: blockArb,
});

/** Category of a single `derivesFrom` reference. */
type RefChoice =
  | { readonly kind: 'unknown-id'; readonly n: number }
  | { readonly kind: 'unknown-key'; readonly n: number }
  | { readonly kind: 'stored'; readonly pick: number }
  | { readonly kind: 'surviving-key'; readonly pick: number }
  | { readonly kind: 'discarded-key'; readonly pick: number };

const refChoiceArb: fc.Arbitrary<RefChoice> = fc.oneof(
  fc.record({ kind: fc.constant('unknown-id' as const), n: fc.nat({ max: 999 }) }),
  fc.record({ kind: fc.constant('unknown-key' as const), n: fc.nat({ max: 999 }) }),
  // `stored` picks any stored item: valid stated, rejected stated, or stored interpretation.
  fc.record({ kind: fc.constant('stored' as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant('surviving-key' as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant('discarded-key' as const), pick: fc.nat() }),
);

interface InterpSpec {
  readonly dimensionId: DimensionId;
  readonly block: number;
  /** `undefined` models an omitted `derivesFrom`; `[]` models an empty array. */
  readonly refs: readonly RefChoice[] | undefined;
}

const interpSpecArb: fc.Arbitrary<InterpSpec> = fc.record({
  dimensionId: dimensionArb,
  block: blockArb,
  refs: fc.option(fc.array(refChoiceArb, { maxLength: 5 }), { nil: undefined, freq: 8 }),
});

const scenarioArb = fc.record({
  stored: fc.array(storedSpecArb, { maxLength: 8 }),
  surviving: fc.array(batchStatedArb, { maxLength: 5 }),
  discarded: fc.array(batchStatedArb, { maxLength: 4 }),
  interps: fc.array(interpSpecArb, { minLength: 1, maxLength: 8 }),
});

/* -------------------------------------------------------------------------- */
/* Scenario builder                                                           */
/* -------------------------------------------------------------------------- */

function buildExistingRecord(stored: readonly StoredSpec[]): {
  record: EvidenceRecord;
  storedIds: string[];
  validStoredStatedIds: Set<string>;
} {
  const base = pendingRecord(ENTRY_ID);
  const storedIds: string[] = [];
  const validStoredStatedIds = new Set<string>();
  const byDim = new Map<DimensionId, EvidenceItem[]>();

  stored.forEach((spec, i) => {
    const id = uuidFor('aaaaaaaa', i + 1);
    storedIds.push(id);
    if (spec.itemKind === 'stated' && spec.reviewStatus !== 'rejected') {
      validStoredStatedIds.add(id);
    }
    const a = validAnchor(spec.block);
    const anchor = { libraryEntryId: ENTRY_ID, ...a };
    const item: EvidenceItem = {
      id,
      entryId: ENTRY_ID,
      dimensionId: spec.dimensionId,
      text: `Stored item ${i}`,
      itemKind: spec.itemKind,
      confidence: 'supported',
      reviewStatus: spec.reviewStatus,
      anchor,
      provenance: extractedProvenance(anchor, { by: 'researcher' }),
    };
    const list = byDim.get(spec.dimensionId) ?? [];
    list.push(item);
    byDim.set(spec.dimensionId, list);
  });

  const record: EvidenceRecord = {
    ...base,
    dimensions: base.dimensions.map((d) => {
      const items = byDim.get(d.dimensionId);
      return items ? { ...d, state: 'found', items } : d;
    }),
  };
  return { record, storedIds, validStoredStatedIds };
}

function resolveRef(
  choice: RefChoice,
  storedIds: readonly string[],
  survivingKeys: readonly string[],
  discardedKeys: readonly string[],
): string {
  switch (choice.kind) {
    case 'unknown-id':
      return uuidFor('ffffffff', choice.n);
    case 'unknown-key':
      return `unknown-${choice.n}`;
    case 'stored':
      return storedIds.length > 0
        ? storedIds[choice.pick % storedIds.length]!
        : uuidFor('ffffffff', 1000);
    case 'surviving-key':
      return survivingKeys.length > 0
        ? survivingKeys[choice.pick % survivingKeys.length]!
        : 'unknown-surviving';
    case 'discarded-key':
      return discardedKeys.length > 0
        ? discardedKeys[choice.pick % discardedKeys.length]!
        : 'unknown-discarded';
  }
}

/* -------------------------------------------------------------------------- */
/* Property                                                                   */
/* -------------------------------------------------------------------------- */

describe('validateExtractOutput — interpretation rooting (Requirement 11.7)', () => {
  // Feature: evidence-library, Property 15: Extractor discards unrooted interpretations
  it('keeps only interpretations rooted in stored non-rejected or surviving batch stated items', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const { record, storedIds, validStoredStatedIds } = buildExistingRecord(scenario.stored);

        const survivingKeys = scenario.surviving.map((_, i) => `s${i + 1}`);
        const discardedKeys = scenario.discarded.map((_, i) => `d${i + 1}`);

        // Collect proposed items per Dimension.
        const itemsByDim = new Map<DimensionId, ExtractItem[]>();
        const push = (dim: DimensionId, item: ExtractItem): void => {
          const list = itemsByDim.get(dim) ?? [];
          list.push(item);
          itemsByDim.set(dim, list);
        };

        scenario.surviving.forEach((spec, i) => {
          push(spec.dimensionId, {
            key: survivingKeys[i],
            text: `Batch stated survivor ${i}`,
            itemKind: 'stated',
            confidence: 'supported',
            anchor: validAnchor(spec.block),
          });
        });
        scenario.discarded.forEach((spec, i) => {
          push(spec.dimensionId, {
            key: discardedKeys[i],
            text: `Batch stated discarded ${i}`,
            itemKind: 'stated',
            confidence: 'supported',
            anchor: invalidAnchor(spec.block),
          });
        });

        interface InterpExpectation {
          readonly text: string;
          readonly refs: readonly string[] | undefined;
        }
        const interpExpectations: InterpExpectation[] = [];
        scenario.interps.forEach((spec, i) => {
          const refs = spec.refs?.map((c) => resolveRef(c, storedIds, survivingKeys, discardedKeys));
          const text = `Interpretation ${i}`;
          interpExpectations.push({ text, refs });
          push(spec.dimensionId, {
            text,
            itemKind: 'interpretation',
            confidence: 'partially-supported',
            ...(refs !== undefined ? { derivesFrom: refs } : {}),
            anchor: validAnchor(spec.block),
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
          paperText: PAPER_TEXT,
          existingRecord: record,
          nextId: makeNextId(),
        });

        // Sanity: the generated batch stated items behave as intended.
        const survivingStated = result.survivingItems.filter((it) => it.itemKind === 'stated');
        expect(survivingStated).toHaveLength(scenario.surviving.length);
        const discardedStated = result.discardedItems.filter((d) => d.item.itemKind === 'stated');
        expect(discardedStated).toHaveLength(scenario.discarded.length);
        for (const d of discardedStated) expect(d.reason).toBe('anchor-invalid');

        // Map batch keys to the ids assigned to surviving stated items.
        const keyToSurvivorId = new Map<string, string>();
        for (const it of survivingStated) {
          const idx = Number(it.text.replace('Batch stated survivor ', ''));
          keyToSurvivorId.set(survivingKeys[idx]!, it.id);
        }
        const survivingStatedIds = new Set(survivingStated.map((it) => it.id));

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

        // Every surviving interpretation is rooted only in valid stated items.
        for (const interp of survivingInterps.values()) {
          expect(interp.derivesFrom).toBeDefined();
          expect(interp.derivesFrom!.length).toBeGreaterThan(0);
          for (const ref of interp.derivesFrom!) {
            expect(validStoredStatedIds.has(ref) || survivingStatedIds.has(ref)).toBe(true);
          }
        }

        // Each interpretation either survives with exactly its valid roots or is
        // discarded as unrooted.
        for (const { text, refs } of interpExpectations) {
          const expectedRoots: string[] = [];
          for (const ref of refs ?? []) {
            const target = validStoredStatedIds.has(ref) ? ref : keyToSurvivorId.get(ref);
            if (target !== undefined && !expectedRoots.includes(target)) {
              expectedRoots.push(target);
            }
          }

          if (expectedRoots.length === 0) {
            expect(survivingInterps.has(text)).toBe(false);
            expect(discardedInterps.get(text)?.reason).toBe('unrooted-interpretation');
          } else {
            expect(discardedInterps.has(text)).toBe(false);
            expect(survivingInterps.get(text)?.derivesFrom).toEqual(expectedRoots);
          }
        }

        // No interpretation is lost or double-counted.
        expect(survivingInterps.size + discardedInterps.size).toBe(interpExpectations.length);
      }),
      { numRuns: 100 },
    );
  }, 30_000);
});
