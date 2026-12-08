import { describe, expect, it } from 'vitest';

import {
  REFERENCE_MAX_BYTES,
  ReferenceLimitError,
  decodeLatex,
  formatForFilename,
  parseReferenceFile,
  parseReferences,
  printReferences,
  type ReferenceMetadata,
} from '../reference-io';

describe('formatForFilename', () => {
  it('chooses by extension, case-insensitively', () => {
    expect(formatForFilename('refs.bib')).toBe('bibtex');
    expect(formatForFilename('REFS.RIS')).toBe('ris');
    expect(formatForFilename('refs.txt')).toBeNull();
  });
});

describe('decodeLatex', () => {
  it('decodes accent commands to Unicode and removes grouping braces', () => {
    expect(decodeLatex('{\\"o}')).toBe('ö');
    expect(decodeLatex("Erd\\H{o}s")).toBe('Erdős');
    expect(decodeLatex("caf\\'e")).toBe('café');
    expect(decodeLatex('{The} {Title}')).toBe('The Title');
    expect(decodeLatex('\\ss')).toBe('ß');
  });
});

describe('BibTeX parsing', () => {
  it('parses multiple entries and common fields', () => {
    const text = `
@article{a1,
  author = {Lovelace, Ada and Babbage, Charles},
  title = {{On the Analytical Engine}},
  journal = {Notes},
  year = {1843},
  volume = {3},
  number = {1},
  pages = {1--10},
  doi = {10.1000/xyz},
  url = {https://example.org/a}
}

@book{b1,
  title = {A Book},
  publisher = {Some Press},
  year = {2001}
}`;
    const { records, skipped, entryCount } = parseReferences(text, 'bibtex');
    expect(entryCount).toBe(2);
    expect(skipped).toHaveLength(0);
    expect(records[0]).toMatchObject({
      title: 'On the Analytical Engine',
      authors: ['Lovelace, Ada', 'Babbage, Charles'],
      container: 'Notes',
      year: 1843,
      volume: '3',
      issue: '1',
      pages: '1–10',
      doi: '10.1000/xyz',
      url: 'https://example.org/a',
    });
    expect(records[1]).toMatchObject({ title: 'A Book', container: 'Some Press', year: 2001 });
  });

  it('skips an entry with no title and one with a syntax error, reporting position and line', () => {
    const text = `@article{ok, title = {Has Title}, year = {2000} }
@misc{notitle, year = {1999} }
@article{broken, title = {Unterminated`;
    const { records, skipped } = parseReferences(text, 'bibtex');
    expect(records.map((r) => r.title)).toEqual(['Has Title']);
    expect(skipped).toHaveLength(2);
    expect(skipped[0]).toMatchObject({ position: 2, line: 2, reason: expect.stringContaining('title') });
    expect(skipped[1]).toMatchObject({ position: 3, line: 3 });
    expect(skipped[1]!.reason).toMatch(/brace/);
  });
});

describe('RIS parsing', () => {
  it('parses a line-tagged record with multiple authors', () => {
    const text = [
      'TY  - JOUR',
      'AU  - Lovelace, Ada',
      'AU  - Babbage, Charles',
      'TI  - On the Analytical Engine',
      'JO  - Notes',
      'PY  - 1843',
      'VL  - 3',
      'IS  - 1',
      'SP  - 1',
      'EP  - 10',
      'DO  - 10.1000/xyz',
      'UR  - https://example.org/a',
      'ER  - ',
    ].join('\n');
    const { records } = parseReferences(text, 'ris');
    expect(records[0]).toMatchObject({
      title: 'On the Analytical Engine',
      authors: ['Lovelace, Ada', 'Babbage, Charles'],
      container: 'Notes',
      year: 1843,
      volume: '3',
      issue: '1',
      pages: '1–10',
      doi: '10.1000/xyz',
      url: 'https://example.org/a',
    });
  });
});

describe('round-trip', () => {
  const sample: ReferenceMetadata = {
    title: 'A Study of Things & Stuff {with braces}',
    authors: ['Müller, Hans', 'World Health Organization'],
    date: '2020-05',
    container: 'Journal of Tests',
    doi: '10.1234/abc.def',
    url: 'https://example.com/paper',
    volume: '12',
    issue: '4',
    pages: '100–120',
  };

  for (const format of ['bibtex', 'ris'] as const) {
    it(`${format}: print then parse preserves supported fields`, () => {
      const [back] = parseReferences(printReferences([sample], format), format).records;
      expect(back).toMatchObject({
        title: sample.title,
        authors: sample.authors,
        date: sample.date,
        container: sample.container,
        doi: sample.doi,
        url: sample.url,
        volume: sample.volume,
        issue: sample.issue,
        pages: sample.pages,
      });
    });
  }

  it('does not mutate the input record', () => {
    const copy = JSON.parse(JSON.stringify(sample)) as ReferenceMetadata;
    printReferences([sample], 'bibtex');
    expect(sample).toEqual(copy);
  });

  it('gives distinct BibTeX keys to records that would collide', () => {
    const recs: ReferenceMetadata[] = [
      { title: 'Same Paper', authors: ['Smith, Jo'], year: 2000 },
      { title: 'Same Paper', authors: ['Smith, Jo'], year: 2000 },
    ];
    const out = printReferences(recs, 'bibtex');
    const keys = [...out.matchAll(/@misc\{([^,\n]+)/g)].map((m) => m[1]);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('limits', () => {
  it('rejects a bad extension', () => {
    expect(() => parseReferenceFile('refs.txt', '')).toThrow(ReferenceLimitError);
  });

  it('rejects a file over 5 MB without parsing', () => {
    const big = 'x'.repeat(REFERENCE_MAX_BYTES + 1);
    expect(() => parseReferences(big, 'bibtex')).toThrow(ReferenceLimitError);
  });
});
