import { describe, expect, test } from 'vitest';

import type { PassageAnchor } from '../../data/anchor';
import { extractedProvenance } from '../../data/model/provenance';
import {
  ANCHORED_DIMENSION_IDS,
  DIMENSION_IDS,
  METADATA_ONLY_DIMENSION,
  canSetDimensionState,
  dimensionOf,
  evidenceItemSchema,
  isCompleteRecord,
  metadataOnlyRecord,
  parseRecord,
  pendingRecord,
  serialiseRecord,
  validateRecord,
} from '../evidence-record';
import type { EvidenceItem, EvidenceRecord } from '../evidence-record';

const ENTRY = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';

const anchor: PassageAnchor = {
  libraryEntryId: ENTRY,
  version: 1,
  page: 1,
  start: 0,
  end: 5,
  quote: 'hello',
};

function statedItem(overrides: Partial<EvidenceItem> = {}): EvidenceItem {
  return {
    id: ITEM,
    entryId: ENTRY,
    dimensionId: 'findings',
    text: 'a finding',
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'accepted',
    anchor,
    provenance: extractedProvenance(anchor, { by: 'researcher' }),
    ...overrides,
  };
}

describe('dimension constants', () => {
  test('there are exactly eleven Dimension_Ids and publication is the only metadata-only one', () => {
    expect(DIMENSION_IDS).toHaveLength(11);
    expect(METADATA_ONLY_DIMENSION).toBe('publication');
    expect(ANCHORED_DIMENSION_IDS).toHaveLength(10);
    expect(ANCHORED_DIMENSION_IDS).not.toContain('publication');
  });
});

describe('evidenceItemSchema anchor rule', () => {
  test('rejects a null anchor outside publication', () => {
    const r = evidenceItemSchema.safeParse(statedItem({ anchor: null }));
    expect(r.success).toBe(false);
  });

  test('accepts a null anchor in the publication dimension', () => {
    const pubItem = statedItem({ dimensionId: 'publication', anchor: null });
    expect(evidenceItemSchema.safeParse(pubItem).success).toBe(true);
  });
});

describe('pendingRecord / validateRecord', () => {
  test('a pending record is complete and valid', () => {
    const rec = pendingRecord(ENTRY);
    expect(rec.dimensions).toHaveLength(11);
    expect(rec.dimensions.every((d) => d.state === 'pending' && d.items.length === 0)).toBe(true);
    expect(isCompleteRecord(rec)).toBe(true);
    expect(validateRecord(rec)).toEqual({ ok: true });
  });

  test('rejects a record missing a Dimension, naming it', () => {
    const rec: EvidenceRecord = {
      entryId: ENTRY,
      dimensions: pendingRecord(ENTRY).dimensions.filter((d) => d.dimensionId !== 'methodology'),
    };
    const result = validateRecord(rec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('methodology');
  });

  test('rejects a duplicate Dimension_Id', () => {
    const base = pendingRecord(ENTRY);
    const rec: EvidenceRecord = {
      entryId: ENTRY,
      dimensions: [...base.dimensions, base.dimensions[0]!],
    };
    const result = validateRecord(rec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('duplicate');
  });
});

describe('serialise/parse round-trip', () => {
  test('a record with an item survives serialise then parse', () => {
    const base = pendingRecord(ENTRY);
    const rec: EvidenceRecord = {
      entryId: ENTRY,
      dimensions: base.dimensions.map((d) =>
        d.dimensionId === 'findings' ? { ...d, state: 'found', items: [statedItem()] } : d,
      ),
    };
    expect(parseRecord(serialiseRecord(rec))).toEqual(rec);
  });
});

describe('metadataOnlyRecord', () => {
  test('sets the ten non-publication dimensions to not-extractable with no items', () => {
    const rec = metadataOnlyRecord(pendingRecord(ENTRY));
    for (const id of ANCHORED_DIMENSION_IDS) {
      const dim = dimensionOf(rec, id)!;
      expect(dim.state).toBe('not-extractable');
      expect(dim.items).toHaveLength(0);
    }
    expect(dimensionOf(rec, 'publication')!.state).toBe('pending');
  });

  test('does not mutate the input', () => {
    const input = pendingRecord(ENTRY);
    metadataOnlyRecord(input);
    expect(input.dimensions.every((d) => d.state === 'pending')).toBe(true);
  });
});

describe('canSetDimensionState', () => {
  test('found requires a non-rejected item', () => {
    expect(canSetDimensionState('found', [])).toBe(false);
    expect(canSetDimensionState('found', [statedItem({ reviewStatus: 'rejected' })])).toBe(false);
    expect(canSetDimensionState('found', [statedItem({ reviewStatus: 'candidate' })])).toBe(true);
  });

  test('absent/not-extractable/not-applicable forbidden with accepted or verified items', () => {
    const accepted = [statedItem({ reviewStatus: 'accepted' })];
    const rejected = [statedItem({ reviewStatus: 'rejected' })];
    for (const state of ['absent', 'not-extractable', 'not-applicable'] as const) {
      expect(canSetDimensionState(state, accepted)).toBe(false);
      expect(canSetDimensionState(state, rejected)).toBe(true);
      expect(canSetDimensionState(state, [])).toBe(true);
    }
  });

  test('pending is never a Researcher-set state', () => {
    expect(canSetDimensionState('pending', [])).toBe(false);
  });
});
