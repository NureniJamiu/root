import { describe, expect, test } from 'vitest';

import type { Source } from '../../data';
import {
  CITATION_STYLES,
  formatInTextCitation,
  referenceSourceFromMetadata,
  referenceText,
} from '../citation';
import { extractCandidateGuidelinesFromPaperText } from '../../editor/formattingProfile';

const article: Source = {
  kind: 'article',
  title: 'Sleep and memory consolidation',
  authors: ['Matthew Walker', 'Stickgold, Robert'],
  published: '2004',
  container: 'Neuron',
  doi: '10.1016/j.neuron.2004.08.031',
};

const richArticle = referenceSourceFromMetadata({
  title: 'Sleep and memory consolidation',
  authors: ['Matthew Walker', 'Stickgold, Robert'],
  year: 2004,
  container: 'Neuron',
  volume: '44',
  issue: '1',
  pages: '121-133',
  doi: '10.1016/j.neuron.2004.08.031',
});

const multiAuthorArticle: Source = {
  kind: 'article',
  title: 'Multi-author clinical trial',
  authors: [
    'Alice Smith',
    'Bob Jones',
    'Charlie Brown',
    'David Miller',
    'Eve Taylor',
    'Frank White',
    'Grace Hall',
  ],
  published: '2025',
  container: 'Lancet',
};

const book: Source = {
  kind: 'book',
  title: 'Why We Sleep',
  authors: ['Matthew Walker'],
  published: '2017',
  container: 'Scribner',
};

const web: Source = {
  kind: 'web',
  title: 'Sleep tips',
  authors: ['World Health Organization'],
  published: '2023-03-18',
  container: 'WHO',
  url: 'https://www.who.int/sleep',
};

describe('CITATION_STYLES list', () => {
  test('includes newly added styles with correct metadata', () => {
    const vancouverDef = CITATION_STYLES.find((s) => s.style === 'vancouver');
    expect(vancouverDef).toBeDefined();
    expect(vancouverDef?.ordered).toBe(true);

    const amaDef = CITATION_STYLES.find((s) => s.style === 'ama');
    expect(amaDef).toBeDefined();
    expect(amaDef?.ordered).toBe(true);

    const natureDef = CITATION_STYLES.find((s) => s.style === 'nature');
    expect(natureDef).toBeDefined();
    expect(natureDef?.ordered).toBe(true);

    const chicagoNotesDef = CITATION_STYLES.find((s) => s.style === 'chicago-notes');
    expect(chicagoNotesDef).toBeDefined();
    expect(chicagoNotesDef?.notes).toBe(true);
  });
});

describe('Vancouver', () => {
  test('journal article with index and volume/issue/pages', () => {
    const text = referenceText(richArticle, 'vancouver', { index: 1 });
    expect(text).toBe(
      '1. Walker M, Stickgold R. Sleep and memory consolidation. Neuron. 2004;44(1):121-133. doi: 10.1016/j.neuron.2004.08.031.',
    );
  });

  test('truncates authors to 6 et al. when > 6 authors', () => {
    const text = referenceText(multiAuthorArticle, 'vancouver', { index: 2 });
    expect(text).toContain('Smith A, Jones B, Brown C, Miller D, Taylor E, White F, et al.');
  });

  test('book reference', () => {
    const text = referenceText(book, 'vancouver', { index: 3 });
    expect(text).toBe('3. Walker M. Why We Sleep. Scribner; 2017.');
  });

  test('web reference', () => {
    const text = referenceText(web, 'vancouver', { index: 4 });
    expect(text).toBe('4. World Health Organization. Sleep tips. WHO. 2023. Available from: https://www.who.int/sleep.');
    expect(text).toContain('World Health Organization');
    expect(text).toContain('https://www.who.int/sleep');
  });
});

describe('AMA', () => {
  test('journal article with index and citation details', () => {
    const text = referenceText(richArticle, 'ama', { index: 1 });
    expect(text).toBe(
      '1. Walker M, Stickgold R. Sleep and memory consolidation. Neuron. 2004;44(1):121-133. doi:10.1016/j.neuron.2004.08.031.',
    );
  });

  test('book reference', () => {
    const text = referenceText(book, 'ama', { index: 1 });
    expect(text).toBe('1. Walker M. Why We Sleep. Scribner; 2017.');
  });
});

describe('Nature', () => {
  test('journal article with 2 authors', () => {
    const text = referenceText(richArticle, 'nature', { index: 1 });
    expect(text).toContain('Walker, M. & Stickgold, R.');
    expect(text).toContain('Sleep and memory consolidation.');
    expect(text).toContain('44, 121-133 (2004).');
  });

  test('many authors collapses to et al.', () => {
    const text = referenceText(multiAuthorArticle, 'nature', { index: 2 });
    expect(text).toContain('Smith, A. et al.');
  });
});

describe('Chicago Notes', () => {
  test('footnote citation with index', () => {
    const text = referenceText(richArticle, 'chicago-notes', { index: 1 });
    expect(text).toContain('1. Matthew Walker and Robert Stickgold, “Sleep and memory consolidation,”');
    expect(text).toContain('Neuron 44, no. 1 (2004): 121-133.');
  });

  test('unindexed reference falls back to Chicago bibliography', () => {
    const text = referenceText(article, 'chicago-notes');
    expect(text).toBe(referenceText(article, 'chicago'));
  });
});

describe('formatInTextCitation', () => {
  test('numeric styles produce numbered citations', () => {
    expect(formatInTextCitation(richArticle, 'ieee', { index: 1 })).toBe('[1]');
    expect(formatInTextCitation(richArticle, 'ieee', { index: 1, page: '45' })).toBe('[1, p. 45]');
    expect(formatInTextCitation(richArticle, 'vancouver', { index: 2 })).toBe('(2)');
    expect(formatInTextCitation(richArticle, 'ama', { index: 3 })).toBe('[3]');
    expect(formatInTextCitation(richArticle, 'nature', { index: 4 })).toBe('[4]');
    expect(formatInTextCitation(richArticle, 'chicago-notes', { index: 5 })).toBe('5');
  });

  test('author-date styles produce (Author, Year) citations', () => {
    expect(formatInTextCitation(richArticle, 'apa')).toBe('(Walker & Stickgold, 2004)');
    expect(formatInTextCitation(richArticle, 'apa', { page: '12' })).toBe('(Walker & Stickgold, 2004, p. 12)');
    expect(formatInTextCitation(richArticle, 'harvard')).toBe('(Walker and Stickgold, 2004)');
    expect(formatInTextCitation(richArticle, 'mla')).toBe('(Walker and Stickgold)');
    expect(formatInTextCitation(richArticle, 'mla', { page: '12' })).toBe('(Walker and Stickgold 12)');
    expect(formatInTextCitation(multiAuthorArticle, 'apa')).toBe('(Smith et al., 2025)');
  });
});

describe('formattingProfile guideline extraction', () => {
  const toPaper = (text: string) => ({
    fullText: text,
    blocks: [{ kind: 'paragraph' as const, page: 1, start: 0, end: text.length, extractable: true }],
    length: text.length,
    pageCount: 1,
    totalPageCount: 1,
    droppedPages: [],
    notExtractablePages: [],
  });

  test('detects Vancouver style from author guidelines', () => {
    const profile = extractCandidateGuidelinesFromPaperText(
      toPaper('References must be numbered consecutively in order of appearance in Vancouver / ICMJE style.'),
    );
    expect(profile.rules.citationStyle).toBe('vancouver');
  });

  test('detects AMA style from author guidelines', () => {
    const profile = extractCandidateGuidelinesFromPaperText(
      toPaper('Cite references in the text using superscript Arabic numerals following AMA style.'),
    );
    expect(profile.rules.citationStyle).toBe('ama');
  });

  test('detects Nature style from author guidelines', () => {
    const profile = extractCandidateGuidelinesFromPaperText(
      toPaper('Format references according to Nature formatting guide.'),
    );
    expect(profile.rules.citationStyle).toBe('nature');
  });
});
