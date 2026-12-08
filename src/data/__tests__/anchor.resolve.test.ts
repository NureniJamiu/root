import { describe, expect, test } from 'vitest';

import type { PassageAnchor, ResolvableText } from '../anchor';
import { resolveAnchor } from '../anchor';

// A two-block Paper_Text: block A on page 1 ("Hello world"), block B on page 2
// ("Second page"), joined by exactly one "\n".
//   offsets: "Hello world" = [0, 11); "\n" at 11; "Second page" = [12, 23).
const fullText = 'Hello world\nSecond page';
const paperText: ResolvableText = {
  fullText,
  length: fullText.length,
  blocks: [
    { page: 1, start: 0, end: 11 },
    { page: 2, start: 12, end: 23 },
  ],
};

function anchor(overrides: Partial<PassageAnchor> = {}): PassageAnchor {
  return {
    libraryEntryId: '00000000-0000-4000-8000-000000000001',
    version: 1,
    page: 1,
    start: 0,
    end: 11,
    quote: 'Hello world',
    ...overrides,
  };
}

describe('resolveAnchor', () => {
  test('resolves a valid anchor and returns the current slice', () => {
    expect(resolveAnchor(paperText, anchor())).toEqual({ resolved: true, text: 'Hello world' });
  });

  test('resolves an anchor into the second block on its page', () => {
    expect(
      resolveAnchor(paperText, anchor({ page: 2, start: 12, end: 23, quote: 'Second page' })),
    ).toEqual({ resolved: true, text: 'Second page' });
  });

  test('negative start is out of range', () => {
    expect(resolveAnchor(paperText, anchor({ start: -1 }))).toEqual({
      resolved: false,
      reason: 'out-of-range',
    });
  });

  test('empty span (start === end) is out of range', () => {
    expect(resolveAnchor(paperText, anchor({ start: 5, end: 5 }))).toEqual({
      resolved: false,
      reason: 'out-of-range',
    });
  });

  test('end past the text length is out of range', () => {
    expect(resolveAnchor(paperText, anchor({ end: fullText.length + 1 }))).toEqual({
      resolved: false,
      reason: 'out-of-range',
    });
  });

  test('a one-character quote drift is a mismatch (exact, not tolerant)', () => {
    expect(resolveAnchor(paperText, anchor({ quote: 'Hello World' }))).toEqual({
      resolved: false,
      reason: 'quote-mismatch',
    });
  });

  test('offsets that no longer frame the quote are a mismatch', () => {
    expect(resolveAnchor(paperText, anchor({ end: 5, quote: 'Hello world' }))).toEqual({
      resolved: false,
      reason: 'quote-mismatch',
    });
  });

  test('a correct slice on the wrong page is a page mismatch', () => {
    expect(resolveAnchor(paperText, anchor({ page: 2 }))).toEqual({
      resolved: false,
      reason: 'page-mismatch',
    });
  });

  test('an offset in no block is a page mismatch', () => {
    // Offset 11 is the "\n" separator, covered by no block.
    expect(resolveAnchor(paperText, anchor({ start: 11, end: 12, quote: '\n' }))).toEqual({
      resolved: false,
      reason: 'page-mismatch',
    });
  });
});
