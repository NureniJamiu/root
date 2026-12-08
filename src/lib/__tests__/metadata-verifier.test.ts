import { describe, expect, test } from 'vitest';

import {
  authorsMatch,
  decideStatus,
  fieldsMatch,
  fillFromRegistry,
  textFieldMatches,
} from '../metadata-verifier';
import type { PublicationMetadata } from '../library-store';

/* -------------------------------------------------------------------------- */
/* Field-match predicate (Requirement 7.1)                                    */
/* -------------------------------------------------------------------------- */

describe('fieldsMatch', () => {
  test('title and container match ignoring case, punctuation and repeated whitespace', () => {
    expect(textFieldMatches('The Study:  A  Review!', 'the study a review')).toBe(true);
    expect(textFieldMatches('Neuron', 'Neurons')).toBe(false);
  });

  test('authors match on ordered family names, case-insensitively', () => {
    expect(authorsMatch(['Ada Lovelace', 'Charles Babbage'], ['lovelace, a', 'babbage, c'])).toBe(true);
    expect(authorsMatch(['Ada Lovelace'], ['Ada Lovelace', 'Charles Babbage'])).toBe(false);
    expect(authorsMatch(['Charles Babbage', 'Ada Lovelace'], ['Ada Lovelace', 'Charles Babbage'])).toBe(false);
  });

  test('year matches when equal, accepting a numeric string', () => {
    const a: PublicationMetadata = { year: 2004 };
    const b: PublicationMetadata = { year: '2004-08' };
    expect(fieldsMatch(a, b).find((f) => f.field === 'year')!.matches).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Registry fill (Requirement 7.8)                                            */
/* -------------------------------------------------------------------------- */

describe('fillFromRegistry', () => {
  test('fills only empty fields and records fromRegistry', () => {
    const meta: PublicationMetadata = { title: 'Mine' };
    const record: PublicationMetadata = { title: 'Registry', container: 'Neuron', year: 2004 };
    const filled = fillFromRegistry(meta, record);
    expect(filled.title).toBe('Mine'); // present value kept
    expect(filled.container).toBe('Neuron'); // gap filled
    expect(filled.year).toBe(2004);
    expect(filled.fromRegistry).toEqual(expect.arrayContaining(['container', 'year']));
    expect(filled.fromRegistry).not.toContain('title');
    expect(meta).toEqual({ title: 'Mine' }); // input not mutated
  });

  test('never overwrites a Researcher_Set_Value even when empty', () => {
    const meta: PublicationMetadata = { container: '', researcherSet: ['container'] };
    const filled = fillFromRegistry(meta, { container: 'Neuron' });
    expect(filled.container).toBe('');
    expect(filled.fromRegistry ?? []).not.toContain('container');
  });
});

/* -------------------------------------------------------------------------- */
/* Status decision (Requirements 7.2–7.5)                                     */
/* -------------------------------------------------------------------------- */

describe('decideStatus', () => {
  const complete: PublicationMetadata = {
    title: 'A Study',
    authors: ['Ada Lovelace'],
    year: 2004,
    container: 'Neuron',
  };

  test('all fields match → verified', () => {
    expect(decideStatus(complete, { ...complete }).status).toBe('verified');
  });

  test('a differing year → mismatch with both values', () => {
    const decision = decideStatus(complete, { ...complete, year: 2005 });
    expect(decision.status).toBe('mismatch');
    const diff = decision.diffs.find((d) => d.field === 'year')!;
    expect(diff.entryValue).toBe('2004');
    expect(diff.registryValue).toBe('2005');
  });

  test('no record → unverified with a reason', () => {
    const decision = decideStatus(complete, null);
    expect(decision.status).toBe('unverified');
    expect(decision.reason).toBeTruthy();
  });

  test('a missing required field → incomplete, keeping diffs', () => {
    const meta: PublicationMetadata = { ...complete, container: '' };
    const decision = decideStatus(meta, { ...complete, container: 'Neuron', year: 2005 });
    expect(decision.status).toBe('incomplete');
    expect(decision.missing).toContain('container');
    expect(decision.diffs.find((d) => d.field === 'year')).toBeTruthy();
  });
});
