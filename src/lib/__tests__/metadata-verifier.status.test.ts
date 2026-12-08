/**
 * Thorough unit tests for `decideStatus` in `src/lib/metadata-verifier.ts`,
 * covering the full Verification_Status decision table and every precedence
 * rule (Requirements 7.2–7.5, 7.9). `meta` is taken as post-`fillFromRegistry`.
 *
 * The companion `metadata-verifier.test.ts` keeps only light coverage; this
 * file exercises each branch and ordering rule exhaustively.
 */

import { describe, expect, test } from 'vitest';

import { decideStatus } from '../metadata-verifier';
import type { PublicationMetadata } from '../library-store';

/** A complete, Required_Citation_Field-satisfying metadata used as the base. */
const complete: PublicationMetadata = {
  title: 'A Study of Neurons',
  authors: ['Ada Lovelace', 'Charles Babbage'],
  year: 2004,
  container: 'Neuron',
};

/* -------------------------------------------------------------------------- */
/* verified (Requirement 7.2)                                                 */
/* -------------------------------------------------------------------------- */

describe('decideStatus → verified', () => {
  test('all four compared fields match and no required field is empty', () => {
    const decision = decideStatus(complete, { ...complete });
    expect(decision.status).toBe('verified');
    expect(decision.diffs).toEqual([]);
    expect(decision.missing).toEqual([]);
    expect(decision.reason).toBeUndefined();
  });

  test('matches tolerate case, punctuation and whitespace differences', () => {
    const record: PublicationMetadata = {
      title: 'A  STUDY, of   Neurons!',
      authors: ['Lovelace, A.', 'Babbage, C.'],
      year: 2004,
      container: 'neuron',
    };
    expect(decideStatus(complete, record).status).toBe('verified');
  });
});

/* -------------------------------------------------------------------------- */
/* mismatch (Requirement 7.3)                                                 */
/* -------------------------------------------------------------------------- */

describe('decideStatus → mismatch', () => {
  test('a differing title → mismatch with exactly that field', () => {
    const decision = decideStatus(complete, { ...complete, title: 'A Different Study' });
    expect(decision.status).toBe('mismatch');
    expect(decision.missing).toEqual([]);
    expect(decision.diffs).toHaveLength(1);
    const diff = decision.diffs[0]!;
    expect(diff.field).toBe('title');
    expect(diff.entryValue).toBe('A Study of Neurons');
    expect(diff.registryValue).toBe('A Different Study');
  });

  test('a differing authors list → mismatch carrying the joined display values', () => {
    const decision = decideStatus(complete, {
      ...complete,
      authors: ['Ada Lovelace', 'Grace Hopper'],
    });
    expect(decision.status).toBe('mismatch');
    expect(decision.diffs).toHaveLength(1);
    const diff = decision.diffs[0]!;
    expect(diff.field).toBe('authors');
    expect(diff.entryValue).toBe('Ada Lovelace, Charles Babbage');
    expect(diff.registryValue).toBe('Ada Lovelace, Grace Hopper');
  });

  test('a differing year → mismatch with both values as strings', () => {
    const decision = decideStatus(complete, { ...complete, year: 2005 });
    expect(decision.status).toBe('mismatch');
    expect(decision.diffs).toHaveLength(1);
    const diff = decision.diffs[0]!;
    expect(diff.field).toBe('year');
    expect(diff.entryValue).toBe('2004');
    expect(diff.registryValue).toBe('2005');
  });

  test('a differing container → mismatch with exactly that field', () => {
    const decision = decideStatus(complete, { ...complete, container: 'Cell' });
    expect(decision.status).toBe('mismatch');
    expect(decision.diffs).toHaveLength(1);
    const diff = decision.diffs[0]!;
    expect(diff.field).toBe('container');
    expect(diff.entryValue).toBe('Neuron');
    expect(diff.registryValue).toBe('Cell');
  });

  test('several differing fields → every one appears in diffs', () => {
    const decision = decideStatus(complete, {
      ...complete,
      title: 'Other Title',
      year: 1999,
      container: 'Cell',
    });
    expect(decision.status).toBe('mismatch');
    expect(decision.missing).toEqual([]);
    expect(decision.diffs.map((d) => d.field).sort()).toEqual(['container', 'title', 'year']);
    expect(decision.diffs.find((d) => d.field === 'year')!.entryValue).toBe('2004');
    expect(decision.diffs.find((d) => d.field === 'year')!.registryValue).toBe('1999');
  });
});

/* -------------------------------------------------------------------------- */
/* unverified (Requirements 7.4, 7.9)                                         */
/* -------------------------------------------------------------------------- */

describe('decideStatus → unverified', () => {
  test('no record with all required fields present → unverified with a default reason', () => {
    const decision = decideStatus(complete, null);
    expect(decision.status).toBe('unverified');
    expect(decision.diffs).toEqual([]);
    expect(decision.missing).toEqual([]);
    expect(decision.reason).toBeTruthy();
  });

  test('a caller-supplied reason is passed through (registry unreachable, Req 7.9)', () => {
    const reason = 'The registry could not be reached after 3 attempts.';
    const decision = decideStatus(complete, null, reason);
    expect(decision.status).toBe('unverified');
    expect(decision.reason).toBe(reason);
  });
});

/* -------------------------------------------------------------------------- */
/* incomplete + precedence (Requirement 7.5)                                  */
/* -------------------------------------------------------------------------- */

describe('decideStatus → incomplete', () => {
  test.each<[string, PublicationMetadata]>([
    ['title', { ...complete, title: '' }],
    ['authors', { ...complete, authors: [] }],
    ['year', { ...complete, year: undefined }],
    ['container', { ...complete, container: '' }],
  ])('an empty required %s → incomplete naming that field', (field, meta) => {
    const decision = decideStatus(meta, { ...complete });
    expect(decision.status).toBe('incomplete');
    expect(decision.missing).toContain(field);
  });

  test('incomplete takes precedence over an otherwise verified match', () => {
    // Container empty on the entry but present on the record: the compared
    // fields would match, yet the empty Required_Citation_Field wins.
    const meta: PublicationMetadata = { ...complete, container: '' };
    const decision = decideStatus(meta, { ...complete });
    expect(decision.status).toBe('incomplete');
    expect(decision.missing).toEqual(['container']);
  });

  test('incomplete takes precedence over mismatch while keeping the diffs', () => {
    const meta: PublicationMetadata = { ...complete, container: '' };
    const decision = decideStatus(meta, { ...complete, container: 'Neuron', year: 2005 });
    expect(decision.status).toBe('incomplete');
    expect(decision.missing).toContain('container');
    const diff = decision.diffs.find((d) => d.field === 'year')!;
    expect(diff.entryValue).toBe('2004');
    expect(diff.registryValue).toBe('2005');
  });

  test('incomplete takes precedence over unverified when a required field is empty and record is null', () => {
    const meta: PublicationMetadata = { ...complete, title: '' };
    const decision = decideStatus(meta, null);
    expect(decision.status).toBe('incomplete');
    expect(decision.missing).toEqual(['title']);
    expect(decision.diffs).toEqual([]);
    // No unverified reason is attached once the result is incomplete.
    expect(decision.reason).toBeUndefined();
  });

  test('several empty required fields are all named', () => {
    const meta: PublicationMetadata = { title: '', authors: [], year: undefined, container: '' };
    const decision = decideStatus(meta, null);
    expect(decision.status).toBe('incomplete');
    expect(decision.missing.sort()).toEqual(['authors', 'container', 'title', 'year']);
  });
});

/* -------------------------------------------------------------------------- */
/* Edge cases: value forms in comparison and display                         */
/* -------------------------------------------------------------------------- */

describe('decideStatus → edge cases', () => {
  test('numeric year vs numeric-string year compare equal → verified', () => {
    const meta: PublicationMetadata = { ...complete, year: 2004 };
    const record: PublicationMetadata = { ...complete, year: '2004-08-15' };
    expect(decideStatus(meta, record).status).toBe('verified');
  });

  test('authors differing only by given name and case still match → verified', () => {
    const meta: PublicationMetadata = { ...complete, authors: ['Ada Lovelace', 'Charles Babbage'] };
    const record: PublicationMetadata = { ...complete, authors: ['A. LOVELACE', 'c babbage'] };
    expect(decideStatus(meta, record).status).toBe('verified');
  });

  test('year diff renders the string form on both sides even when the record year is a string', () => {
    const meta: PublicationMetadata = { ...complete, year: 2004 };
    const record: PublicationMetadata = { ...complete, year: '1999' };
    const decision = decideStatus(meta, record);
    expect(decision.status).toBe('mismatch');
    const diff = decision.diffs.find((d) => d.field === 'year')!;
    expect(diff.entryValue).toBe('2004');
    expect(diff.registryValue).toBe('1999');
  });
});
