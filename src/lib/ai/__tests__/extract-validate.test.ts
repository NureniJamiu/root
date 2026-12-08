import { describe, expect, it } from 'vitest';

import { extractedProvenance } from '../../../data/model/provenance';
import { pendingRecord } from '../../evidence-record';
import type { Dimension, EvidenceItem, EvidenceRecord } from '../../evidence-record';
import type { ExtractOutput } from '../contracts';
import { validateExtractOutput } from '../extract-validate';
import type { ExtractablePaperText } from '../extract-validate';

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const EXISTING_STATED_ID = '22222222-2222-4222-8222-222222222222';
const REJECTED_STATED_ID = '33333333-3333-4333-8333-333333333333';
const EXISTING_INTERP_ID = '44444444-4444-4444-8444-444444444444';

function makePaperText(version = 2): ExtractablePaperText {
  const block1 = 'Sample size was 120 participants across three clinics.';
  const block2 = 'Treatment reduced symptom scores by 35 percent (p < 0.01).';
  const block3 = 'Follow-up lasted only six weeks, limiting long-term conclusions.';
  const fullText = `${block1}\n${block2}\n${block3}`;
  const start1 = 0;
  const end1 = block1.length;
  const start2 = end1 + 1;
  const end2 = start2 + block2.length;
  const start3 = end2 + 1;
  const end3 = start3 + block3.length;

  return {
    version,
    fullText,
    length: fullText.length,
    blocks: [
      { page: 1, start: start1, end: end1 },
      { page: 2, start: start2, end: end2 },
      { page: 3, start: start3, end: end3 },
    ],
  };
}

function makeNextId(): () => string {
  let n = 1;
  return () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}`;
}

function makeExistingItem(
  paperText: ExtractablePaperText,
  overrides: Partial<EvidenceItem> & { id: string; dimensionId: EvidenceItem['dimensionId'] },
): EvidenceItem {
  const block = paperText.blocks[0]!;
  const quote = paperText.fullText.slice(block.start, block.end);
  const anchor =
    overrides.anchor !== undefined
      ? overrides.anchor
      : {
          libraryEntryId: ENTRY_ID,
          version: paperText.version,
          page: block.page,
          start: block.start,
          end: block.end,
          quote,
        };
  return {
    entryId: ENTRY_ID,
    text: 'Existing statement',
    itemKind: 'stated',
    confidence: 'supported',
    reviewStatus: 'accepted',
    anchor,
    provenance: extractedProvenance(anchor!, { by: 'researcher' }),
    ...overrides,
  };
}

function withDimension(record: EvidenceRecord, patch: Partial<Dimension> & { dimensionId: Dimension['dimensionId'] }): EvidenceRecord {
  return {
    ...record,
    dimensions: record.dimensions.map((d) =>
      d.dimensionId === patch.dimensionId ? { ...d, ...patch } : d,
    ),
  };
}

describe('validateExtractOutput', () => {
  describe('anchor validation (Requirements 11.6, 11.13)', () => {
    it('keeps valid items with full Passage_Anchor pinned to entryId and highest version', () => {
      const paperText = makePaperText(2);
      const b2 = paperText.blocks[1]!;
      const quote = paperText.fullText.slice(b2.start, b2.end);
      const existingRecord = pendingRecord(ENTRY_ID);

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Treatment reduced symptom scores by 35%.',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: {
                  version: 2,
                  page: b2.page,
                  start: b2.start,
                  end: b2.end,
                  quote,
                },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      expect(res.discardedItems).toEqual([]);
      expect(res.survivingItems).toHaveLength(1);
      expect(res.survivingItems[0]).toEqual({
        id: '00000000-0000-4000-8000-000000000001',
        entryId: ENTRY_ID,
        dimensionId: 'findings',
        text: 'Treatment reduced symptom scores by 35%.',
        itemKind: 'stated',
        confidence: 'supported',
        anchor: {
          libraryEntryId: ENTRY_ID,
          version: 2,
          page: 2,
          start: b2.start,
          end: b2.end,
          quote,
        },
      });
      expect(res.dimensionStates).toEqual([{ dimensionId: 'findings', state: 'found' }]);
    });

    it('discards items naming a version other than the highest and leaves valid siblings intact', () => {
      const paperText = makePaperText(3);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'From older version',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 2, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
              {
                text: 'From highest version',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 3, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord: pendingRecord(ENTRY_ID),
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toHaveLength(1);
      expect(res.survivingItems[0]!.text).toBe('From highest version');
      expect(res.discardedItems).toHaveLength(1);
      expect(res.discardedItems[0]!.reason).toBe('wrong-version');
    });

    it('discards items failing resolveAnchor for out-of-range, quote-mismatch, and page-mismatch', () => {
      const paperText = makePaperText(1);
      const b2 = paperText.blocks[1]!;
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Out of range',
                itemKind: 'stated',
                confidence: 'uncertain',
                anchor: { version: 1, page: 2, start: b2.start, end: paperText.length + 5, quote: q2 },
              },
              {
                text: 'Quote mismatch',
                itemKind: 'stated',
                confidence: 'uncertain',
                anchor: { version: 1, page: 2, start: b2.start, end: b2.end, quote: `${q2.slice(0, -1)}!` },
              },
              {
                text: 'Page mismatch',
                itemKind: 'stated',
                confidence: 'uncertain',
                anchor: { version: 1, page: 1, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord: pendingRecord(ENTRY_ID),
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toEqual([]);
      expect(res.discardedItems.map((d) => [d.reason, d.anchorFailure])).toEqual([
        ['anchor-invalid', 'out-of-range'],
        ['anchor-invalid', 'quote-mismatch'],
        ['anchor-invalid', 'page-mismatch'],
      ]);
      expect(res.dimensionStates).toEqual([]);
    });
  });

  describe('duplicate suppression (Requirement 12.10)', () => {
    it('discards proposals duplicating existing items of any Review_Status (including rejected)', () => {
      const paperText = makePaperText(2);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      let existingRecord = pendingRecord(ENTRY_ID);
      existingRecord = withDimension(existingRecord, {
        dimensionId: 'population-sample',
        state: 'found',
        items: [
          makeExistingItem(paperText, {
            id: EXISTING_STATED_ID,
            dimensionId: 'population-sample',
            text: '120 participants across three clinics',
            reviewStatus: 'accepted',
          }),
          makeExistingItem(paperText, {
            id: REJECTED_STATED_ID,
            dimensionId: 'population-sample',
            text: 'Rejected duplicate',
            reviewStatus: 'rejected',
            anchor: {
              libraryEntryId: ENTRY_ID,
              version: 2,
              page: b2.page,
              start: b2.start,
              end: b2.end,
              quote: q2,
            },
          }),
        ],
      });

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'population-sample',
            items: [
              {
                text: '120 participants across three clinics',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 2, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
              {
                text: 'Rejected duplicate',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 2, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
              {
                // Same anchor as accepted item, but different text => NOT a duplicate
                text: 'Three clinics enrolled 120 participants in total',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 2, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toHaveLength(1);
      expect(res.survivingItems[0]!.text).toBe('Three clinics enrolled 120 participants in total');
      expect(res.discardedItems.map((d) => d.reason)).toEqual(['duplicate', 'duplicate']);
    });

    it('deduplicates identical proposals within the same output batch', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);

      const item = {
        text: '120 participants',
        itemKind: 'stated' as const,
        confidence: 'supported' as const,
        anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
      };

      const res = validateExtractOutput(
        { dimensions: [{ dimensionId: 'population-sample', items: [item, { ...item }] }] },
        { entryId: ENTRY_ID, paperText, existingRecord: pendingRecord(ENTRY_ID), nextId: makeNextId() },
      );

      expect(res.survivingItems).toHaveLength(1);
      expect(res.discardedItems).toHaveLength(1);
      expect(res.discardedItems[0]!.reason).toBe('duplicate');
    });
  });

  describe('interpretation rooting (Requirement 11.7)', () => {
    it('keeps interpretations rooted in stored non-rejected stated items or surviving batch stated items', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const b3 = paperText.blocks[2]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);
      const q3 = paperText.fullText.slice(b3.start, b3.end);

      const existingRecord = withDimension(pendingRecord(ENTRY_ID), {
        dimensionId: 'population-sample',
        state: 'found',
        items: [
          makeExistingItem(paperText, {
            id: EXISTING_STATED_ID,
            dimensionId: 'population-sample',
            text: '120 participants',
            reviewStatus: 'accepted',
          }),
          makeExistingItem(paperText, {
            id: REJECTED_STATED_ID,
            dimensionId: 'population-sample',
            text: 'Rejected stated item',
            reviewStatus: 'rejected',
          }),
        ],
      });

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                key: 's1',
                text: 'Scores dropped 35%.',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 1, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
          {
            dimensionId: 'recommendations',
            items: [
              {
                // Cross-dimension reference to batch key 's1' + existing accepted id + rejected id + unknown id
                text: 'Longer follow-up trials should verify durability of the 35% drop.',
                itemKind: 'interpretation',
                confidence: 'partially-supported',
                derivesFrom: ['s1', EXISTING_STATED_ID, REJECTED_STATED_ID, 'nonexistent-key', 's1'],
                anchor: { version: 1, page: b3.page, start: b3.start, end: b3.end, quote: q3 },
              },
              {
                // Only references a rejected stated item => discarded
                text: 'Unrooted via rejected',
                itemKind: 'interpretation',
                confidence: 'uncertain',
                derivesFrom: [REJECTED_STATED_ID],
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toHaveLength(2);
      const stated = res.survivingItems[0]!;
      const interp = res.survivingItems[1]!;
      expect(stated.itemKind).toBe('stated');
      expect(interp.itemKind).toBe('interpretation');
      expect(interp.derivesFrom).toEqual([stated.id, EXISTING_STATED_ID]);
      expect(res.discardedItems).toHaveLength(1);
      expect(res.discardedItems[0]!.reason).toBe('unrooted-interpretation');
    });

    it('discards interpretations whose only stated basis was discarded or is another interpretation', () => {
      const paperText = makePaperText(2);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      const existingRecord = withDimension(pendingRecord(ENTRY_ID), {
        dimensionId: 'findings',
        state: 'found',
        items: [
          makeExistingItem(paperText, {
            id: EXISTING_INTERP_ID,
            dimensionId: 'findings',
            text: 'Existing interpretation',
            itemKind: 'interpretation',
            reviewStatus: 'accepted',
          }),
        ],
      });

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                key: 'bad-stated',
                text: 'Bad anchor stated',
                itemKind: 'stated',
                confidence: 'supported',
                // Wrong version => discarded in pass 1
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
              {
                text: 'Derives only from discarded stated',
                itemKind: 'interpretation',
                confidence: 'uncertain',
                derivesFrom: ['bad-stated'],
                anchor: { version: 2, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
              {
                text: 'Derives only from existing interpretation',
                itemKind: 'interpretation',
                confidence: 'uncertain',
                derivesFrom: [EXISTING_INTERP_ID],
                anchor: { version: 2, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
              {
                text: 'Empty derivesFrom',
                itemKind: 'interpretation',
                confidence: 'uncertain',
                anchor: { version: 2, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toEqual([]);
      expect(res.discardedItems.map((d) => d.reason)).toEqual([
        'wrong-version',
        'unrooted-interpretation',
        'unrooted-interpretation',
        'unrooted-interpretation',
      ]);
    });

    it('resolves batch key of a deduplicated stated item to the existing non-rejected stated id', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      const existingRecord = withDimension(pendingRecord(ENTRY_ID), {
        dimensionId: 'population-sample',
        state: 'found',
        items: [
          makeExistingItem(paperText, {
            id: EXISTING_STATED_ID,
            dimensionId: 'population-sample',
            text: '120 participants',
            reviewStatus: 'accepted',
          }),
        ],
      });

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'population-sample',
            items: [
              {
                key: 's1',
                text: '120 participants',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Sample size supports moderate statistical power.',
                itemKind: 'interpretation',
                confidence: 'partially-supported',
                derivesFrom: ['s1'],
                anchor: { version: 1, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      expect(res.discardedItems).toHaveLength(1);
      expect(res.discardedItems[0]!.reason).toBe('duplicate');
      expect(res.survivingItems).toHaveLength(1);
      expect(res.survivingItems[0]!.derivesFrom).toEqual([EXISTING_STATED_ID]);
    });
  });

  describe('dimension state protection (Requirements 11.16, 11.17, 12.9)', () => {
    it('accepts absent/not-extractable/not-applicable on empty non-researcher-set dimensions', () => {
      const paperText = makePaperText(1);
      const output: ExtractOutput = {
        dimensions: [
          { dimensionId: 'theoretical-framework', state: 'absent', reason: 'No explicit theoretical framework stated.' },
          { dimensionId: 'data-collection', state: 'not-extractable', reason: 'Appendix methods table is an image.' },
          { dimensionId: 'variables', state: 'not-applicable', reason: 'Conceptual review without empirical variables.' },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord: pendingRecord(ENTRY_ID),
        nextId: makeNextId(),
      });

      expect(res.ignoredStates).toEqual([]);
      expect(res.dimensionStates).toEqual([
        { dimensionId: 'theoretical-framework', state: 'absent', reason: 'No explicit theoretical framework stated.' },
        { dimensionId: 'variables', state: 'not-applicable', reason: 'Conceptual review without empirical variables.' },
        { dimensionId: 'data-collection', state: 'not-extractable', reason: 'Appendix methods table is an image.' },
      ]);
    });

    it('ignores absent/not-extractable/not-applicable when dimension already holds items or is researcher-set', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);

      let existingRecord = pendingRecord(ENTRY_ID);
      existingRecord = withDimension(existingRecord, {
        dimensionId: 'findings',
        state: 'found',
        setByResearcher: false,
        items: [
          makeExistingItem(paperText, {
            id: EXISTING_STATED_ID,
            dimensionId: 'findings',
            text: 'Accepted finding',
            reviewStatus: 'accepted',
          }),
        ],
      });
      existingRecord = withDimension(existingRecord, {
        dimensionId: 'limitations',
        state: 'not-applicable',
        setByResearcher: true,
        items: [],
      });

      const output: ExtractOutput = {
        dimensions: [
          { dimensionId: 'findings', state: 'absent', reason: 'Model missed it' },
          {
            dimensionId: 'limitations',
            state: 'absent',
            items: [
              {
                text: 'Six-week follow-up',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
          { dimensionId: 'publication', state: 'absent', reason: 'Should never touch publication' },
          { dimensionId: 'methodology', state: 'found' },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord,
        nextId: makeNextId(),
      });

      // Candidate item in researcher-set dimension still survives as candidate (Req 12.10),
      // while the researcher-set Dimension_State is left unchanged (Req 12.9).
      expect(res.survivingItems).toHaveLength(1);
      expect(res.survivingItems[0]!.dimensionId).toBe('limitations');

      // No state updates should be emitted for any of these four dimensions.
      expect(res.dimensionStates).toEqual([]);
      expect(res.ignoredStates).toEqual([
        { dimensionId: 'publication', proposedState: 'absent', reason: 'publication-dimension' },
        { dimensionId: 'methodology', proposedState: 'found', reason: 'invalid-proposed-state' },
        { dimensionId: 'findings', proposedState: 'absent', reason: 'has-existing-items' },
        { dimensionId: 'limitations', proposedState: 'absent', reason: 'researcher-set' },
      ]);
    });

    it('sets state to found and ignores proposed absent when dimension has surviving new items', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'objectives',
            state: 'absent',
            reason: 'Contradictory state',
            items: [
              {
                text: 'Evaluate symptom reduction.',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord: pendingRecord(ENTRY_ID),
        nextId: makeNextId(),
      });

      expect(res.survivingItems).toHaveLength(1);
      expect(res.dimensionStates).toEqual([{ dimensionId: 'objectives', state: 'found' }]);
      expect(res.ignoredStates).toEqual([
        { dimensionId: 'objectives', proposedState: 'absent', reason: 'has-surviving-items' },
      ]);
    });

    it('discards items proposed for the publication dimension and preserves variableRole only on variables', () => {
      const paperText = makePaperText(1);
      const b1 = paperText.blocks[0]!;
      const b2 = paperText.blocks[1]!;
      const q1 = paperText.fullText.slice(b1.start, b1.end);
      const q2 = paperText.fullText.slice(b2.start, b2.end);

      const output: ExtractOutput = {
        dimensions: [
          {
            dimensionId: 'publication',
            items: [
              {
                text: 'Should be discarded',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
          {
            dimensionId: 'variables',
            items: [
              {
                text: 'Symptom score',
                itemKind: 'stated',
                confidence: 'supported',
                variableRole: 'dependent',
                anchor: { version: 1, page: b2.page, start: b2.start, end: b2.end, quote: q2 },
              },
            ],
          },
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Finding with spurious role',
                itemKind: 'stated',
                confidence: 'supported',
                variableRole: 'independent',
                anchor: { version: 1, page: b1.page, start: b1.start, end: b1.end, quote: q1 },
              },
            ],
          },
        ],
      };

      const res = validateExtractOutput(output, {
        entryId: ENTRY_ID,
        paperText,
        existingRecord: pendingRecord(ENTRY_ID),
        nextId: makeNextId(),
      });

      expect(res.discardedItems).toHaveLength(1);
      expect(res.discardedItems[0]!.reason).toBe('publication-dimension');
      expect(res.survivingItems).toHaveLength(2);
      expect(res.survivingItems.find((i) => i.dimensionId === 'variables')?.variableRole).toBe('dependent');
      expect(res.survivingItems.find((i) => i.dimensionId === 'findings')?.variableRole).toBeUndefined();
    });
  });
});
