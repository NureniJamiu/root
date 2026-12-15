import { describe, expect, test } from 'vitest';

import { SOURCE_AUTHORS_MAX, SOURCE_TEXT_MAX, SOURCE_URL_MAX } from '../../data';
import type { Source } from '../../data';
import {
  bibKey,
  bibtexEntry,
  citationFromMetadata,
  formatReference,
  parseName,
  referenceSourceFromMetadata,
  referenceText,
} from '../citation';

const article: Source = {
  kind: 'article',
  title: 'Sleep and memory consolidation',
  authors: ['Matthew Walker', 'Stickgold, Robert'],
  published: '2004',
  container: 'Neuron',
  doi: '10.1016/j.neuron.2004.08.031',
};

const web: Source = {
  kind: 'web',
  title: 'Why we sleep',
  authors: ['World Health Organization'],
  published: '2023-03-18',
  container: 'WHO',
  url: 'https://www.who.int/sleep',
};

const book: Source = { kind: 'book', title: 'Why We Sleep', authors: ['Matthew Walker'], published: '2017', container: 'Scribner' };

describe('names', () => {
  test('people and organisations', () => {
    expect(parseName('Ada Lovelace')).toEqual({ family: 'Lovelace', given: 'Ada', organisation: false });
    expect(parseName('Lovelace, Ada King')).toEqual({ family: 'Lovelace', given: 'Ada King', organisation: false });
    expect(parseName('World Health Organization').organisation).toBe(true);
    expect(parseName('NASA').organisation).toBe(true);
  });
});

describe('APA', () => {
  test('journal article with DOI', () => {
    expect(formatReference(article, 'apa')).toEqual([
      { text: 'Walker, M., & Stickgold, R. (2004). Sleep and memory consolidation. ' },
      { text: 'Neuron', italic: true },
      { text: '. https://doi.org/10.1016/j.neuron.2004.08.031' },
    ]);
  });

  test('web page by an organisation, with a full date', () => {
    expect(referenceText(web, 'apa')).toBe('World Health Organization. (2023, March 18). Why we sleep. WHO. https://www.who.int/sleep');
  });

  test('book', () => {
    expect(formatReference(book, 'apa')).toEqual([
      { text: 'Walker, M. (2017). ' },
      { text: 'Why We Sleep.', italic: true },
      { text: ' Scribner.' },
    ]);
  });

  test('a bare link still gives a reference', () => {
    expect(referenceText({ kind: 'web', url: 'https://example.com/a' }, 'apa')).toBe('(n.d.). https://example.com/a');
  });
});

describe('MLA', () => {
  test('journal article', () => {
    expect(referenceText(article, 'mla')).toBe(
      'Walker, Matthew, and Robert Stickgold. “Sleep and memory consolidation.” Neuron, 2004, https://doi.org/10.1016/j.neuron.2004.08.031.',
    );
  });

  test('web page with no date notes when it was read', () => {
    expect(referenceText({ kind: 'web', title: 'Sleep tips', container: 'NHS', url: 'https://nhs.uk/sleep', accessed: '2026-10-15' }, 'mla')).toBe(
      '“Sleep tips.” NHS, nhs.uk/sleep. Accessed 15 Oct. 2026.',
    );
  });

  test('three or more authors become et al.', () => {
    expect(referenceText({ kind: 'book', title: 'T', authors: ['A One', 'B Two', 'C Three'] }, 'mla')).toBe('One, A, et al. T.');
  });
});

describe('Chicago', () => {
  test('journal article', () => {
    expect(referenceText(article, 'chicago')).toBe(
      'Walker, Matthew, and Robert Stickgold. “Sleep and memory consolidation.” Neuron (2004). https://doi.org/10.1016/j.neuron.2004.08.031.',
    );
  });

  test('book', () => {
    expect(referenceText(book, 'chicago')).toBe('Walker, Matthew. Why We Sleep. Scribner, 2017.');
  });
});

describe('Harvard', () => {
  test('journal article with DOI and volume/issue/pages', () => {
    const rich = referenceSourceFromMetadata({
      title: 'Sleep and memory consolidation',
      authors: ['Matthew Walker', 'Stickgold, Robert'],
      year: 2004,
      container: 'Neuron',
      volume: '44',
      issue: '1',
      pages: '121-133',
      doi: '10.1016/j.neuron.2004.08.031',
    });
    expect(formatReference(rich, 'harvard')).toEqual([
      { text: "Walker, M. and Stickgold, R. (2004) 'Sleep and memory consolidation', " },
      { text: 'Neuron', italic: true },
      { text: ', 44(1), pp. 121-133. doi: 10.1016/j.neuron.2004.08.031.' },
    ]);
  });

  test('four or more authors collapse to et al.', () => {
    expect(
      referenceText(
        {
          kind: 'article',
          title: 'Multi-author study',
          authors: ['Ada Lovelace', 'Charles Babbage', 'Grace Hopper', 'Alan Turing'],
          published: '2025',
          container: 'Nature',
        },
        'harvard',
      ),
    ).toBe("Lovelace, A. et al. (2025) 'Multi-author study', Nature.");
  });

  test('book and web source with accessed date', () => {
    expect(referenceText(book, 'harvard')).toBe('Walker, M. (2017) Why We Sleep. Scribner.');
    expect(
      referenceText(
        { kind: 'web', title: 'Sleep tips', authors: ['NHS'], url: 'https://nhs.uk/sleep', accessed: '2026-10-15' },
        'harvard',
      ),
    ).toBe("NHS (no date) 'Sleep tips'. Available at: https://nhs.uk/sleep (Accessed: 15 October 2026).");
  });
});

describe('IEEE', () => {
  test('numbered journal article with volume, issue, pages and DOI', () => {
    const rich = referenceSourceFromMetadata({
      title: 'Sleep and memory consolidation',
      authors: ['Matthew Walker', 'Stickgold, Robert'],
      year: 2004,
      container: 'Neuron',
      volume: '44',
      issue: '1',
      pages: '121-133',
      doi: '10.1016/j.neuron.2004.08.031',
    });
    expect(referenceText(rich, 'ieee', { index: 1 })).toBe(
      '[1] M. Walker and R. Stickgold, “Sleep and memory consolidation,” Neuron, vol. 44, no. 1, pp. 121-133, 2004, doi: 10.1016/j.neuron.2004.08.031.',
    );
  });

  test('book and online resource', () => {
    expect(referenceText(book, 'ieee', { index: 2 })).toBe('[2] M. Walker, Why We Sleep, Scribner, 2017.');
    expect(
      referenceText(
        { kind: 'web', title: 'Sleep tips', authors: ['World Health Organization'], published: '2023-03-18', url: 'https://www.who.int/sleep' },
        'ieee',
      ),
    ).toBe('World Health Organization, “Sleep tips,” Mar. 18, 2023. [Online]. Available: https://www.who.int/sleep');
  });
});

describe('BibTeX', () => {
  test('entries with unique keys and escaped values', () => {
    const taken = new Set<string>();
    const key = bibKey(article, taken);
    expect(key).toBe('walker2004sleep');
    expect(bibKey(article, taken)).toBe('walker2004sleepa');
    expect(bibtexEntry(article, key)).toBe(
      [
        '@article{walker2004sleep,',
        '  author = {Walker, Matthew and Stickgold, Robert},',
        '  title = {{Sleep and memory consolidation}},',
        '  journal = {Neuron},',
        '  year = {2004},',
        '  doi = {10.1016/j.neuron.2004.08.031}',
        '}',
      ].join('\n'),
    );
    expect(bibtexEntry({ kind: 'web', title: '50% & more', authors: ['World Health Organization'] }, 'k')).toContain(
      'author = {{World Health Organization}}',
    );
    expect(bibtexEntry({ kind: 'web', title: '50% & more' }, 'k')).toContain('title = {{50\\% \\& more}}');
  });
});

describe('citationFromMetadata', () => {
  test('copies the fields and infers article from volume/issue/pages', () => {
    expect(
      citationFromMetadata({
        title: 'Sleep and memory',
        authors: ['Matthew Walker', 'Stickgold, Robert'],
        year: 2004,
        container: 'Neuron',
        doi: '10.1016/j.neuron.2004.08.031',
        url: 'https://doi.org/10.1016/j.neuron.2004.08.031',
        volume: '44',
        issue: '1',
        pages: '121-133',
      }),
    ).toEqual({
      kind: 'article',
      title: 'Sleep and memory',
      authors: ['Matthew Walker', 'Stickgold, Robert'],
      published: '2004',
      container: 'Neuron',
      doi: '10.1016/j.neuron.2004.08.031',
      url: 'https://doi.org/10.1016/j.neuron.2004.08.031',
    });
  });

  test('a bare container with no article signal is a book', () => {
    expect(citationFromMetadata({ title: 'Why We Sleep', container: 'Scribner', year: 2017 })).toEqual({
      kind: 'book',
      title: 'Why We Sleep',
      published: '2017',
      container: 'Scribner',
    });
  });

  test('no container is other, and absent fields are omitted', () => {
    expect(citationFromMetadata({ title: 'A note' })).toEqual({ kind: 'other', title: 'A note' });
    expect(citationFromMetadata({})).toEqual({ kind: 'other' });
  });

  test('keeps date precision and reads a string year or a full date', () => {
    expect(citationFromMetadata({ date: '2024-03' }).published).toBe('2024-03');
    expect(citationFromMetadata({ date: '2024-03-18' }).published).toBe('2024-03-18');
    expect(citationFromMetadata({ year: '2020' }).published).toBe('2020');
    expect(citationFromMetadata({ year: 'not a year' }).published).toBeUndefined();
  });

  test('a kind/type hint wins over the signal inference', () => {
    expect(citationFromMetadata({ container: 'Some Press', pages: '1-9', type: 'book-chapter' }).kind).toBe('book');
    expect(citationFromMetadata({ container: 'A Journal', kind: 'journal-article' }).kind).toBe('article');
  });

  test('caps text at 500 chars and keeps the first 30 authors', () => {
    const long = 'x'.repeat(SOURCE_TEXT_MAX + 50);
    const authors = Array.from({ length: SOURCE_AUTHORS_MAX + 5 }, (_, i) => `Author ${i}`);
    const out = citationFromMetadata({ title: long, container: long, doi: long, authors });
    expect(out.title).toHaveLength(SOURCE_TEXT_MAX);
    expect(out.container).toHaveLength(SOURCE_TEXT_MAX);
    expect(out.doi).toHaveLength(SOURCE_TEXT_MAX);
    expect(out.authors).toHaveLength(SOURCE_AUTHORS_MAX);
    expect(out.authors?.[0]).toBe('Author 0');
  });

  test('drops an over-long or non-http(s) URL', () => {
    expect(citationFromMetadata({ url: `https://e.com/${'a'.repeat(SOURCE_URL_MAX)}` }).url).toBeUndefined();
    expect(citationFromMetadata({ url: 'ftp://files.example/paper.pdf' }).url).toBeUndefined();
    expect(citationFromMetadata({ url: 'https://example.com/p' }).url).toBe('https://example.com/p');
  });

  test('never mutates the input', () => {
    const meta = { title: 'T', authors: ['A'], year: 2000 };
    const snapshot = JSON.parse(JSON.stringify(meta));
    citationFromMetadata(meta);
    expect(meta).toEqual(snapshot);
  });

  test('the derived record round-trips through the existing formatters', () => {
    const source: Source = citationFromMetadata({
      title: 'Sleep',
      authors: ['Matthew Walker'],
      year: 2017,
      container: 'Scribner',
    });
    expect(referenceText(source, 'apa')).toContain('Walker, M. (2017).');
  });
});
