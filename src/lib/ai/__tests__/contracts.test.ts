import { describe, expect, it } from 'vitest';

import { NODE_TITLE_MAX, SOURCE_QUOTE_MAX } from '../../../data/limits';
import { DIMENSION_REASON_MAX } from '../../evidence-record';
import {
  DISCOVER_REASON_MAX,
  DISCOVER_WORKS_MAX,
  PROMPT_BODY_MAX,
  discoverOutputSchema,
  discoverRequestSchema,
  extractOutputSchema,
  extractRequestSchema,
  observeOutputSchema,
  observeRequestSchema,
} from '../contracts';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

const VALID_EXTRACT_ANCHOR = {
  version: 1,
  page: 3,
  start: 120,
  end: 185,
  quote: 'Participants showed a 14% reduction in error rates across trials.',
};

const VALID_PASSAGE_ANCHOR = {
  libraryEntryId: UUID_A,
  ...VALID_EXTRACT_ANCHOR,
};

describe('M1 AI request schemas', () => {
  it('accepts valid UUIDs for extract, discover and observe requests', () => {
    expect(extractRequestSchema.parse({ entryId: UUID_A })).toEqual({ entryId: UUID_A });
    expect(discoverRequestSchema.parse({ projectId: UUID_A })).toEqual({ projectId: UUID_A });
    expect(observeRequestSchema.parse({ projectId: UUID_B })).toEqual({ projectId: UUID_B });
  });

  it('rejects missing or non-UUID ids', () => {
    expect(extractRequestSchema.safeParse({ entryId: 'not-a-uuid' }).success).toBe(false);
    expect(extractRequestSchema.safeParse({}).success).toBe(false);
    expect(discoverRequestSchema.safeParse({ projectId: '123' }).success).toBe(false);
    expect(observeRequestSchema.safeParse({ projectId: '' }).success).toBe(false);
  });
});

describe('extractOutputSchema', () => {
  it('accepts valid per-dimension items and non-found states', () => {
    const payload = {
      dimensions: [
        {
          dimensionId: 'findings',
          state: 'found',
          items: [
            {
              key: 's1',
              text: 'Error rates dropped by 14% across trials.',
              itemKind: 'stated',
              confidence: 'supported',
              anchor: VALID_EXTRACT_ANCHOR,
            },
            {
              text: 'This suggests the intervention improves consistency.',
              itemKind: 'interpretation',
              confidence: 'partially-supported',
              derivesFrom: ['s1'],
              anchor: VALID_EXTRACT_ANCHOR,
            },
          ],
        },
        {
          dimensionId: 'variables',
          items: [
            {
              text: 'Trial error rate',
              itemKind: 'stated',
              confidence: 'uncertain',
              variableRole: 'dependent',
              anchor: VALID_EXTRACT_ANCHOR,
            },
          ],
        },
        {
          dimensionId: 'theoretical-framework',
          state: 'absent',
          reason: 'No explicit theoretical framework is named in the paper.',
        },
        {
          dimensionId: 'recommendations',
          state: 'not-applicable',
          reason: 'A'.repeat(DIMENSION_REASON_MAX),
        },
      ],
    };

    const parsed = extractOutputSchema.parse(payload);
    expect(parsed.dimensions).toHaveLength(4);
    expect(parsed.dimensions[0]?.items).toHaveLength(2);
  });

  it('rejects reason longer than 300 characters', () => {
    const res = extractOutputSchema.safeParse({
      dimensions: [
        {
          dimensionId: 'limitations',
          state: 'absent',
          reason: 'x'.repeat(DIMENSION_REASON_MAX + 1),
        },
      ],
    });
    expect(res.success).toBe(false);
  });

  it('rejects unknown dimensionId, state, itemKind, or confidence', () => {
    expect(
      extractOutputSchema.safeParse({
        dimensions: [{ dimensionId: 'not-a-dimension', state: 'absent' }],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [{ dimensionId: 'findings', state: 'missing' }],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'A claim',
                itemKind: 'guess',
                confidence: 'supported',
                anchor: VALID_EXTRACT_ANCHOR,
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'A claim',
                itemKind: 'stated',
                confidence: 0.9,
                anchor: VALID_EXTRACT_ANCHOR,
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects blank item text and malformed or oversized anchors', () => {
    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: '   ',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: VALID_EXTRACT_ANCHOR,
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Valid claim',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { ...VALID_EXTRACT_ANCHOR, version: 0 },
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Valid claim',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { ...VALID_EXTRACT_ANCHOR, start: -1 },
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      extractOutputSchema.safeParse({
        dimensions: [
          {
            dimensionId: 'findings',
            items: [
              {
                text: 'Valid claim',
                itemKind: 'stated',
                confidence: 'supported',
                anchor: { ...VALID_EXTRACT_ANCHOR, quote: 'q'.repeat(SOURCE_QUOTE_MAX + 1) },
              },
            ],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('discoverOutputSchema', () => {
  it('accepts up to 10 works with reasons up to 500 characters', () => {
    const works = Array.from({ length: DISCOVER_WORKS_MAX }, (_, i) => ({
      ref: `W${i + 1}`,
      reason: i === 0 ? 'R'.repeat(DISCOVER_REASON_MAX) : `Directly addresses research question Q1 ("Sleep quality").`,
      cardRefs: ['I1'],
    }));
    const parsed = discoverOutputSchema.parse({ works });
    expect(parsed.works).toHaveLength(DISCOVER_WORKS_MAX);
  });

  it('accepts an empty works list when no registry results fit', () => {
    expect(discoverOutputSchema.parse({ works: [] })).toEqual({ works: [] });
  });

  it('rejects more than 10 works', () => {
    const works = Array.from({ length: DISCOVER_WORKS_MAX + 1 }, (_, i) => ({
      ref: `W${i + 1}`,
      reason: 'Matches topic card T1.',
    }));
    expect(discoverOutputSchema.safeParse({ works }).success).toBe(false);
  });

  it('rejects reason over 500 characters or empty ref/reason', () => {
    expect(
      discoverOutputSchema.safeParse({
        works: [{ ref: 'W1', reason: 'r'.repeat(DISCOVER_REASON_MAX + 1) }],
      }).success,
    ).toBe(false);

    expect(
      discoverOutputSchema.safeParse({
        works: [{ ref: '   ', reason: 'Matches card I1.' }],
      }).success,
    ).toBe(false);

    expect(
      discoverOutputSchema.safeParse({
        works: [{ ref: 'W1', reason: '   ' }],
      }).success,
    ).toBe(false);
  });
});

describe('observeOutputSchema', () => {
  it('accepts observations with cited anchors and optional themes and connectors', () => {
    const payload = {
      observations: [
        {
          title: 'Two studies agree on error reduction',
          text: 'Both Smith (2023) and Lee (2024) report lower error rates under spaced practice.',
          citedAnchors: [VALID_PASSAGE_ANCHOR],
          themes: [
            {
              key: 't1',
              title: 'Spaced practice reduces errors',
              body: 'Recurring effect across two independent cohorts.',
            },
          ],
          connectors: [
            {
              source: UUID_B,
              target: 't1',
              relation: 'supports',
              anchor: VALID_PASSAGE_ANCHOR,
            },
            {
              source: 't1',
              target: UUID_A,
              relation: null,
            },
          ],
        },
        {
          title: 'Potential methodological gap',
          text: 'Neither study measures retention beyond 30 days.',
          citedAnchors: [VALID_PASSAGE_ANCHOR],
        },
      ],
    };

    const parsed = observeOutputSchema.parse(payload);
    expect(parsed.observations).toHaveLength(2);
    expect(parsed.observations[0]?.themes).toHaveLength(1);
    expect(parsed.observations[0]?.connectors).toHaveLength(2);
  });

  it('accepts an empty observations array', () => {
    expect(observeOutputSchema.parse({ observations: [] })).toEqual({ observations: [] });
  });

  it('rejects observations with no cited anchors', () => {
    expect(
      observeOutputSchema.safeParse({
        observations: [
          {
            title: 'Uncited observation',
            text: 'No backing passages.',
            citedAnchors: [],
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects invalid cited anchor, unknown relation, or over-length fields', () => {
    expect(
      observeOutputSchema.safeParse({
        observations: [
          {
            title: 'Bad anchor',
            text: 'Anchor lacks libraryEntryId.',
            citedAnchors: [VALID_EXTRACT_ANCHOR],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      observeOutputSchema.safeParse({
        observations: [
          {
            title: 'Bad relation',
            text: 'Uses an unknown relation id.',
            citedAnchors: [VALID_PASSAGE_ANCHOR],
            connectors: [{ source: UUID_A, target: UUID_B, relation: 'invents' }],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      observeOutputSchema.safeParse({
        observations: [
          {
            title: 't'.repeat(NODE_TITLE_MAX + 1),
            text: 'Valid text',
            citedAnchors: [VALID_PASSAGE_ANCHOR],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      observeOutputSchema.safeParse({
        observations: [
          {
            title: 'Valid title',
            text: 'b'.repeat(PROMPT_BODY_MAX + 1),
            citedAnchors: [VALID_PASSAGE_ANCHOR],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
