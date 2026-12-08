import { describe, expect, test } from 'vitest';

import { isDoiShape, normaliseDoi, normaliseTitle } from '../doi';

describe('isDoiShape', () => {
  test('accepts a bare DOI with a 4-9 digit registrant and a non-empty suffix', () => {
    expect(isDoiShape('10.1016/j.neuron.2004.08.031')).toBe(true);
    expect(isDoiShape('10.1000/xyz')).toBe(true);
    expect(isDoiShape('10.123456789/a')).toBe(true);
  });

  test('rejects strings that are not DOI-shaped', () => {
    expect(isDoiShape('10.123/x')).toBe(false); // registrant too short
    expect(isDoiShape('10.1234567890/x')).toBe(false); // registrant too long
    expect(isDoiShape('10.1000/')).toBe(false); // empty suffix
    expect(isDoiShape('10.1000')).toBe(false); // no slash
    expect(isDoiShape('11.1000/x')).toBe(false); // wrong directory indicator
    expect(isDoiShape('10.1000/with space')).toBe(false); // whitespace in suffix
    expect(isDoiShape('https://doi.org/10.1000/x')).toBe(false); // prefix not stripped by the predicate
    expect(isDoiShape('')).toBe(false);
  });
});

describe('normaliseDoi', () => {
  test('strips each resolver and doi: prefix case-insensitively and lowercases', () => {
    const want = '10.1016/j.neuron.2004.08.031';
    expect(normaliseDoi('10.1016/J.NEURON.2004.08.031')).toBe(want);
    expect(normaliseDoi('doi:10.1016/J.NEURON.2004.08.031')).toBe(want);
    expect(normaliseDoi('DOI:10.1016/j.neuron.2004.08.031')).toBe(want);
    expect(normaliseDoi('https://doi.org/10.1016/J.NEURON.2004.08.031')).toBe(want);
    expect(normaliseDoi('http://doi.org/10.1016/j.neuron.2004.08.031')).toBe(want);
    expect(normaliseDoi('https://dx.doi.org/10.1016/j.neuron.2004.08.031')).toBe(want);
    expect(normaliseDoi('HTTP://DX.DOI.ORG/10.1016/j.neuron.2004.08.031')).toBe(want);
  });

  test('trims surrounding whitespace', () => {
    expect(normaliseDoi('  10.1000/xyz  ')).toBe('10.1000/xyz');
    expect(normaliseDoi('\t doi:10.1000/xyz \n')).toBe('10.1000/xyz');
  });

  test('returns null for inputs that are not DOI-shaped after normalisation', () => {
    expect(normaliseDoi('not a doi')).toBeNull();
    expect(normaliseDoi('10.1000/')).toBeNull();
    expect(normaliseDoi('https://example.com/paper')).toBeNull();
    expect(normaliseDoi('')).toBeNull();
  });

  test('is idempotent on its own output', () => {
    for (const raw of [
      'https://doi.org/10.1016/J.NEURON.2004.08.031',
      '  DOI:10.1000/XYZ  ',
      '10.1234/Abc.Def',
    ]) {
      const once = normaliseDoi(raw);
      expect(once).not.toBeNull();
      expect(normaliseDoi(once!)).toBe(once);
    }
  });
});

describe('normaliseTitle', () => {
  test('lowercases, collapses whitespace and trims', () => {
    expect(normaliseTitle('  Sleep  AND\tMemory\n Consolidation ')).toBe('sleep and memory consolidation');
  });

  test('removes punctuation leaving a word boundary', () => {
    expect(normaliseTitle('Machine-learning: a survey (2020)')).toBe('machine learning a survey 2020');
    expect(normaliseTitle('A/B testing')).toBe('a b testing');
  });

  test('strips diacritics for comparison', () => {
    expect(normaliseTitle('Étude sur la mémoire')).toBe('etude sur la memoire');
    expect(normaliseTitle('Naïve Bayes')).toBe('naive bayes');
  });

  test('equates titles that differ only in punctuation, case and accents', () => {
    expect(normaliseTitle('Café — Résumé!')).toBe(normaliseTitle('cafe resume'));
  });

  test('is idempotent on its own output', () => {
    const once = normaliseTitle('Machine-Learning: A Survey (2020)');
    expect(normaliseTitle(once)).toBe(once);
  });
});
