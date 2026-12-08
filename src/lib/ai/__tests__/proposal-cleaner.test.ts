// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { PassageAnchor } from '../../../data/anchor';
import type { EnabledNodeTypeId } from '../../../data/model/enabled';
import type { RelationId } from '../../../data/model/relations';
import {
  anchorKey,
  cleanConnectorProposal,
  cleanSuggestions,
  type ProposalLibraryGate,
} from '../features';
import { libraryChunks } from '../project-content';
import { isEvidenceRelation, keptRelation } from '../vocabulary';

const ENTRY_ACCEPTED = '00000000-0000-4000-8000-000000000001';
const ENTRY_CANDIDATE = '00000000-0000-4000-8000-000000000002';
const ENTRY_REJECTED = '00000000-0000-4000-8000-000000000003';
const ENTRY_MISSING = '00000000-0000-4000-8000-000000000004';

const FULL_TEXT = 'Sleep consolidates procedural memory across REM cycles.\nNaps improve recall.';

const INDEXED_CHUNKS = libraryChunks({
  entryId: ENTRY_ACCEPTED,
  version: 2,
  title: 'Sleep and Memory (2024)',
  fullText: FULL_TEXT,
  blocks: [
    { page: 1, start: 0, end: 55 },
    { page: 2, start: 56, end: FULL_TEXT.length },
  ],
});

const VALID_ANCHOR: PassageAnchor = {
  libraryEntryId: ENTRY_ACCEPTED,
  version: 2,
  page: 1,
  start: 0,
  end: 55,
  quote: 'Sleep consolidates procedural memory across REM cycles.',
};

const VALID_SUBSPAN_ANCHOR: PassageAnchor = {
  libraryEntryId: ENTRY_ACCEPTED,
  version: 2,
  page: 1,
  start: 6,
  end: 36,
  quote: 'consolidates procedural memory',
};

const UNINDEXED_ANCHOR_WRONG_ENTRY: PassageAnchor = {
  ...VALID_ANCHOR,
  libraryEntryId: ENTRY_CANDIDATE,
};

const UNINDEXED_ANCHOR_WRONG_VERSION: PassageAnchor = {
  ...VALID_ANCHOR,
  version: 1,
};

const UNINDEXED_ANCHOR_WRONG_PAGE: PassageAnchor = {
  ...VALID_ANCHOR,
  page: 2,
};

const UNINDEXED_ANCHOR_WRONG_QUOTE: PassageAnchor = {
  ...VALID_ANCHOR,
  quote: 'Fabricated quote that does not match the indexed chunk.',
};

const LIBRARY_GATE: ProposalLibraryGate = {
  inclusions: new Map([
    [ENTRY_ACCEPTED, 'accepted'],
    [ENTRY_CANDIDATE, 'candidate'],
    [ENTRY_REJECTED, 'rejected'],
  ]),
  indexedChunks: INDEXED_CHUNKS,
};

const ALL_TYPES: readonly EnabledNodeTypeId[] = [
  'topic',
  'finding',
  'question',
  'conclusion',
  'problem',
  'objective',
  'research-question',
  'hypothesis',
  'variable',
  'source',
  'theme',
  'interpretation',
];

function suggestion(
  overrides: {
    key: string;
    type: EnabledNodeTypeId;
    parent: string | null;
    relation?: RelationId | null;
    title?: string;
    body?: string;
    libraryEntryId?: string;
    anchor?: PassageAnchor;
  },
) {
  return {
    title: overrides.title ?? `Card ${overrides.key}`,
    body: overrides.body ?? 'Notes.',
    ...overrides,
  };
}

describe('proposal cleaner gate (Requirements 18.7, 18.10)', () => {
  describe('disallowed relation downgrade to related-to (null)', () => {
    it('downgrades disallowed supports pairs to null via keptRelation', () => {
      expect(keptRelation('supports', 'topic', 'problem')).toBeNull();
      expect(keptRelation('supports', 'question', 'topic')).toBeNull();
      expect(keptRelation('supports', 'source', 'problem')).toBeNull();
      expect(keptRelation('supports', 'objective', 'variable')).toBeNull();
    });

    it('keeps allowed supports pairs in either orientation via keptRelation', () => {
      expect(keptRelation('supports', 'finding', 'conclusion')).toBe('supports');
      expect(keptRelation('supports', 'conclusion', 'finding')).toBe('supports');
      expect(keptRelation('supports', 'finding', 'theme')).toBe('supports');
      expect(keptRelation('supports', 'source', 'theme')).toBe('supports');
      expect(keptRelation('supports', 'theme', 'source')).toBe('supports');
    });

    it('downgrades a disallowed supports pair to related-to (null) in cleanSuggestions', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 't1', type: 'topic', parent: null, relation: null }),
          suggestion({ key: 'p1', type: 'problem', parent: 't1', relation: 'supports' }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES, library: LIBRARY_GATE },
      );

      expect(out).toHaveLength(2);
      expect(out[1]).toMatchObject({
        key: 'p1',
        type: 'problem',
        parent: 't1',
        relation: null,
      });
      expect(out[1]!.anchor).toBeUndefined();
    });

    it('downgrades a disallowed supports pair to related-to (null) in cleanConnectorProposal', () => {
      const cleaned = cleanConnectorProposal(
        { id: 'c1', relation: 'supports', anchor: UNINDEXED_ANCHOR_WRONG_QUOTE },
        'topic',
        'problem',
        LIBRARY_GATE,
      );

      expect(cleaned).toEqual({ id: 'c1', relation: null });
    });

    it('drops proposed cards whose node type is not proposable by the feature', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 't1', type: 'topic', parent: null }),
          suggestion({ key: 's1', type: 'source', parent: 't1', libraryEntryId: ENTRY_ACCEPTED }),
          suggestion({ key: 'f1', type: 'finding', parent: 't1' }),
        ],
        { max: 10, anchorAll: false, types: ['topic', 'finding'], library: LIBRARY_GATE },
      );

      expect(out.map((i) => i.key)).toEqual(['t1', 'f1']);
    });
  });

  describe('Source_Card inclusion gate (Requirement 18.10)', () => {
    it('drops Source_Cards for candidate, rejected, missing inclusions, or missing libraryEntryId', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 'root', type: 'theme', parent: null }),
          suggestion({ key: 'cand', type: 'source', parent: 'root', libraryEntryId: ENTRY_CANDIDATE }),
          suggestion({ key: 'rej', type: 'source', parent: 'root', libraryEntryId: ENTRY_REJECTED }),
          suggestion({ key: 'miss', type: 'source', parent: 'root', libraryEntryId: ENTRY_MISSING }),
          suggestion({ key: 'noid', type: 'source', parent: 'root' }),
          suggestion({ key: 'acc', type: 'source', parent: 'root', libraryEntryId: ENTRY_ACCEPTED }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES, library: LIBRARY_GATE },
      );

      expect(out.map((i) => i.key)).toEqual(['root', 'acc']);
      expect(out[1]).toMatchObject({
        key: 'acc',
        type: 'source',
        libraryEntryId: ENTRY_ACCEPTED,
        relation: null,
      });
    });

    it('drops Source_Cards when no library gate is supplied', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 'root', type: 'theme', parent: null }),
          suggestion({ key: 'acc', type: 'source', parent: 'root', libraryEntryId: ENTRY_ACCEPTED }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES },
      );

      expect(out.map((i) => i.key)).toEqual(['root']);
    });
  });

  describe('Evidence_Relation anchor gate (Requirement 18.10)', () => {
    it('identifies exactly supports, contradicts, and notes-limitation as Evidence_Relations', () => {
      expect(isEvidenceRelation('supports')).toBe(true);
      expect(isEvidenceRelation('contradicts')).toBe(true);
      expect(isEvidenceRelation('notes-limitation')).toBe(true);
      expect(isEvidenceRelation('related-to')).toBe(false);
      expect(isEvidenceRelation('addresses')).toBe(false);
      expect(isEvidenceRelation('answers')).toBe(false);
      expect(isEvidenceRelation('derived-from')).toBe(false);
      expect(isEvidenceRelation('extracted-from')).toBe(false);
      expect(isEvidenceRelation(null)).toBe(false);
      expect(isEvidenceRelation(undefined)).toBe(false);
    });

    it('drops Evidence_Relations with unindexed anchors in cleanSuggestions and keeps valid ones', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 'th', type: 'theme', parent: null }),
          suggestion({
            key: 'bad-entry',
            type: 'source',
            parent: 'th',
            relation: 'supports',
            libraryEntryId: ENTRY_ACCEPTED,
            anchor: UNINDEXED_ANCHOR_WRONG_ENTRY,
          }),
          suggestion({
            key: 'bad-ver',
            type: 'source',
            parent: 'th',
            relation: 'contradicts',
            libraryEntryId: ENTRY_ACCEPTED,
            anchor: UNINDEXED_ANCHOR_WRONG_VERSION,
          }),
          suggestion({
            key: 'bad-page',
            type: 'source',
            parent: 'th',
            relation: 'notes-limitation',
            libraryEntryId: ENTRY_ACCEPTED,
            anchor: UNINDEXED_ANCHOR_WRONG_PAGE,
          }),
          suggestion({
            key: 'bad-quote',
            type: 'finding',
            parent: 'th',
            relation: 'supports',
            anchor: UNINDEXED_ANCHOR_WRONG_QUOTE,
          }),
          suggestion({
            key: 'good-full',
            type: 'source',
            parent: 'th',
            relation: 'supports',
            libraryEntryId: ENTRY_ACCEPTED,
            anchor: VALID_ANCHOR,
          }),
          suggestion({
            key: 'good-subspan',
            type: 'finding',
            parent: 'th',
            relation: 'contradicts',
            anchor: VALID_SUBSPAN_ANCHOR,
          }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES, library: LIBRARY_GATE },
      );

      expect(out.map((i) => i.key)).toEqual(['th', 'good-full', 'good-subspan']);
      expect(out[1]).toMatchObject({
        key: 'good-full',
        relation: 'supports',
        libraryEntryId: ENTRY_ACCEPTED,
        anchor: VALID_ANCHOR,
      });
      expect(out[2]).toMatchObject({
        key: 'good-subspan',
        relation: 'contradicts',
        anchor: VALID_SUBSPAN_ANCHOR,
      });
    });

    it('drops Evidence_Relations involving a source card when anchor is missing', () => {
      const relations: readonly RelationId[] = ['supports', 'contradicts', 'notes-limitation'];

      for (const rel of relations) {
        const out = cleanSuggestions(
          [
            suggestion({ key: 'th', type: 'theme', parent: null }),
            suggestion({
              key: 'src',
              type: 'source',
              parent: 'th',
              relation: rel,
              libraryEntryId: ENTRY_ACCEPTED,
            }),
          ],
          { max: 10, anchorAll: false, types: ALL_TYPES, library: LIBRARY_GATE },
        );
        expect(out.map((i) => i.key)).toEqual(['th']);

        expect(cleanConnectorProposal({ relation: rel }, 'source', 'theme', LIBRARY_GATE)).toBeNull();
        expect(cleanConnectorProposal({ relation: rel }, 'theme', 'source', LIBRARY_GATE)).toBeNull();
      }
    });

    it('drops unindexed Evidence_Relations in cleanConnectorProposal and keeps indexed ones', () => {
      expect(
        cleanConnectorProposal(
          { source: 's1', target: 't1', relation: 'supports', anchor: UNINDEXED_ANCHOR_WRONG_ENTRY },
          'source',
          'theme',
          LIBRARY_GATE,
        ),
      ).toBeNull();

      expect(
        cleanConnectorProposal(
          { source: 's1', target: 't1', relation: 'notes-limitation', anchor: UNINDEXED_ANCHOR_WRONG_QUOTE },
          'source',
          'finding',
          LIBRARY_GATE,
        ),
      ).toBeNull();

      expect(
        cleanConnectorProposal(
          { source: 's1', target: 't1', relation: 'supports', anchor: VALID_ANCHOR },
          'source',
          'theme',
          undefined,
        ),
      ).toBeNull();

      const kept = cleanConnectorProposal(
        { source: 's1', target: 't1', relation: 'notes-limitation', anchor: VALID_ANCHOR },
        'source',
        'theme',
        LIBRARY_GATE,
      );
      expect(kept).toEqual({
        source: 's1',
        target: 't1',
        relation: 'notes-limitation',
        anchor: VALID_ANCHOR,
      });
    });

    it('supports indexedAnchors set and predicate in ProposalLibraryGate', () => {
      const gateWithSet: ProposalLibraryGate = {
        indexedAnchors: new Set([anchorKey(VALID_ANCHOR)]),
      };
      expect(
        cleanConnectorProposal(
          { relation: 'supports', anchor: VALID_ANCHOR },
          'source',
          'theme',
          gateWithSet,
        ),
      ).toEqual({ relation: 'supports', anchor: VALID_ANCHOR });
      expect(
        cleanConnectorProposal(
          { relation: 'supports', anchor: UNINDEXED_ANCHOR_WRONG_VERSION },
          'source',
          'theme',
          gateWithSet,
        ),
      ).toBeNull();

      const gateWithPredicate: ProposalLibraryGate = {
        indexedAnchors: (a) => a.libraryEntryId === ENTRY_ACCEPTED && a.page === 1,
      };
      expect(
        cleanConnectorProposal(
          { relation: 'contradicts', anchor: VALID_SUBSPAN_ANCHOR },
          'finding',
          'theme',
          gateWithPredicate,
        ),
      ).toEqual({ relation: 'contradicts', anchor: VALID_SUBSPAN_ANCHOR });
    });
  });

  describe('non-evidence M0 relations and cards remain unchanged', () => {
    it('preserves valid M0 relations and unanchored non-source supports/contradicts', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 'p1', type: 'problem', parent: null, relation: null }),
          suggestion({ key: 'o1', type: 'objective', parent: 'p1', relation: 'addresses' }),
          suggestion({ key: 'rq1', type: 'research-question', parent: 'o1', relation: 'addresses' }),
          suggestion({ key: 'v1', type: 'variable', parent: 'rq1', relation: 'involves' }),
          suggestion({ key: 'f1', type: 'finding', parent: 'rq1', relation: 'answers' }),
          suggestion({ key: 'c1', type: 'conclusion', parent: 'f1', relation: 'supports' }),
          suggestion({ key: 'f2', type: 'finding', parent: 'f1', relation: 'contradicts' }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES },
      );

      expect(out.map((i) => [i.key, i.relation])).toEqual([
        ['p1', null],
        ['o1', 'addresses'],
        ['rq1', 'addresses'],
        ['v1', 'involves'],
        ['f1', 'answers'],
        ['c1', 'supports'],
        ['f2', 'contradicts'],
      ]);
    });

    it('downgrades disallowed M0 relations to null while keeping the cards', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 't1', type: 'topic', parent: null, relation: null }),
          suggestion({ key: 'c1', type: 'conclusion', parent: 't1', relation: 'answers' }),
          suggestion({ key: 'q1', type: 'question', parent: 't1', relation: 'related-to' }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES },
      );

      expect(out.map((i) => [i.key, i.relation])).toEqual([
        ['t1', null],
        ['c1', null],
        ['q1', null],
      ]);
    });

    it('keeps non-evidence M1 relations like extracted-from and derived-from without requiring an anchor', () => {
      const out = cleanSuggestions(
        [
          suggestion({ key: 's1', type: 'source', parent: null, libraryEntryId: ENTRY_ACCEPTED }),
          suggestion({ key: 'f1', type: 'finding', parent: 's1', relation: 'extracted-from' }),
          suggestion({ key: 'i1', type: 'interpretation', parent: 'f1', relation: 'derived-from' }),
        ],
        { max: 10, anchorAll: false, types: ALL_TYPES, library: LIBRARY_GATE },
      );

      expect(out.map((i) => [i.key, i.relation])).toEqual([
        ['s1', null],
        ['f1', 'extracted-from'],
        ['i1', 'derived-from'],
      ]);
    });
  });
});
