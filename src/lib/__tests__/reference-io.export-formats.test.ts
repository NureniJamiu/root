import { describe, expect, it } from 'vitest';

import {
  REFERENCE_MAX_BYTES,
  ReferenceLimitError,
  formatForFilename,
  parseReferenceFile,
  parseReferences,
  printReferences,
  type ReferenceMetadata,
} from '../reference-io';

describe('formatForFilename extensions', () => {
  it('recognizes all supported reference format extensions', () => {
    expect(formatForFilename('library.bib')).toBe('bibtex');
    expect(formatForFilename('library.biblatex')).toBe('biblatex');
    expect(formatForFilename('library.ris')).toBe('ris');
    expect(formatForFilename('export.enw')).toBe('endnote');
    expect(formatForFilename('zotero.json')).toBe('csl-json');
    expect(formatForFilename('zotero.csl')).toBe('csl-json');
    expect(formatForFilename('archive.pdf')).toBeNull();
  });
});

describe('EndNote (.enw) import and export', () => {
  it('parses EndNote tagged records with multiple authors', () => {
    const text = [
      '%0 Journal Article',
      '%A Lovelace, Ada',
      '%A Babbage, Charles',
      '%T On the Analytical Engine',
      '%J Notes',
      '%D 1843',
      '%V 3',
      '%N 1',
      '%P 1-10',
      '%R 10.1000/xyz',
      '%U https://example.org/analytical-engine',
    ].join('\n');

    const { records, skipped, entryCount } = parseReferences(text, 'endnote');
    expect(entryCount).toBe(1);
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
      url: 'https://example.org/analytical-engine',
    });
  });

  it('prints and parses EndNote entries preserving key metadata', () => {
    const sample: ReferenceMetadata = {
      title: 'Quantum Computing Foundations',
      authors: ['Feynman, Richard P.'],
      year: 1982,
      container: 'International Journal of Theoretical Physics',
      volume: '21',
      issue: '6',
      pages: '467–488',
      doi: '10.1007/BF02650179',
      url: 'https://doi.org/10.1007/BF02650179',
    };

    const printed = printReferences([sample], 'endnote');
    expect(printed).toContain('%0 Journal Article');
    expect(printed).toContain('%A Feynman, Richard P.');
    expect(printed).toContain('%T Quantum Computing Foundations');
    expect(printed).toContain('%R 10.1007/BF02650179');

    const parsed = parseReferences(printed, 'endnote');
    expect(parsed.records[0]).toMatchObject({
      title: sample.title,
      authors: sample.authors,
      year: sample.year,
      container: sample.container,
      volume: sample.volume,
      issue: sample.issue,
      pages: sample.pages,
      doi: sample.doi,
      url: sample.url,
    });
  });

  it('skips EndNote records with missing titles', () => {
    const text = ['%0 Journal Article', '%A Smith, John', '%D 2021'].join('\n');
    const { records, skipped } = parseReferences(text, 'endnote');
    expect(records).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toContain('title');
  });
});

describe('BibLaTeX import and export', () => {
  it('parses BibLaTeX with journaltitle and date', () => {
    const text = `
@article{turing1936,
  author = {Turing, Alan Mathison},
  title = {On Computable Numbers, with an Application to the Entscheidungsproblem},
  journaltitle = {Proceedings of the London Mathematical Society},
  date = {1936-11-12},
  volume = {s2-42},
  number = {1},
  pages = {230--265},
  doi = {10.1112/plms/s2-42.1.230}
}
`;
    const { records } = parseReferences(text, 'biblatex');
    expect(records[0]).toMatchObject({
      title: 'On Computable Numbers, with an Application to the Entscheidungsproblem',
      authors: ['Turing, Alan Mathison'],
      container: 'Proceedings of the London Mathematical Society',
      date: '1936-11-12',
      volume: 's2-42',
      issue: '1',
      pages: '230–265',
      doi: '10.1112/plms/s2-42.1.230',
    });
  });

  it('prints BibLaTeX format with journaltitle and date fields', () => {
    const sample: ReferenceMetadata = {
      title: 'Neural Networks',
      authors: ['Hopfield, John J.'],
      date: '1982-04',
      container: 'PNAS',
      volume: '79',
      issue: '8',
      pages: '2554–2558',
    };
    const printed = printReferences([sample], 'biblatex');
    expect(printed).toContain('@article{');
    expect(printed).toContain('journaltitle = {PNAS}');
    expect(printed).toContain('date = {1982-04}');
  });
});

describe('CSL-JSON (Zotero sync & export)', () => {
  const sampleZoteroCsl = [
    {
      id: 'item1',
      type: 'article-journal',
      title: 'Attention Is All You Need',
      author: [
        { family: 'Vaswani', given: 'Ashish' },
        { family: 'Shazeer', given: 'Noam' },
        { literal: 'Google Research' },
      ],
      'container-title': 'Advances in Neural Information Processing Systems',
      issued: {
        'date-parts': [[2017, 12]],
      },
      volume: '30',
      page: '5998-6008',
      DOI: '10.48550/arXiv.1706.03762',
      URL: 'https://arxiv.org/abs/1706.03762',
    },
  ];

  it('parses Zotero CSL-JSON items accurately', () => {
    const jsonStr = JSON.stringify(sampleZoteroCsl);
    const { records, skipped } = parseReferences(jsonStr, 'csl-json');
    expect(skipped).toHaveLength(0);
    expect(records[0]).toMatchObject({
      title: 'Attention Is All You Need',
      authors: ['Vaswani, Ashish', 'Shazeer, Noam', 'Google Research'],
      container: 'Advances in Neural Information Processing Systems',
      date: '2017-12',
      volume: '30',
      pages: '5998–6008',
      doi: '10.48550/arXiv.1706.03762',
      url: 'https://arxiv.org/abs/1706.03762',
    });
  });

  it('prints records as CSL-JSON compatible with Zotero without leaking file blobs', () => {
    const record: ReferenceMetadata = {
      title: 'Deep Residual Learning',
      authors: ['He, Kaiming', 'Sun, Jian'],
      year: 2016,
      container: 'CVPR',
      pages: '770–778',
      doi: '10.1109/CVPR.2016.90',
    };
    const printed = printReferences([record], 'csl-json');
    const parsedJson = JSON.parse(printed) as Array<Record<string, unknown>>;
    expect(Array.isArray(parsedJson)).toBe(true);
    expect(parsedJson[0]!.title).toBe('Deep Residual Learning');
    expect(parsedJson[0]!.author).toEqual([
      { family: 'He', given: 'Kaiming' },
      { family: 'Sun', given: 'Jian' },
    ]);
    expect(parsedJson[0]!.DOI).toBe('10.1109/CVPR.2016.90');
    // Ensure no raw blobs or full proprietary content is exported
    expect(parsedJson[0]).not.toHaveProperty('blob');
    expect(parsedJson[0]).not.toHaveProperty('fileBytes');
  });

  it('roundtrips records through CSL-JSON', () => {
    const original: ReferenceMetadata = {
      title: 'Spike Timing Dependent Plasticity',
      authors: ['Bi, Guo-qiang', 'Poo, Mu-ming'],
      year: 1998,
      container: 'Journal of Neuroscience',
      volume: '18',
      issue: '24',
      pages: '10464–10472',
      doi: '10.1523/JNEUROSCI.18-24-10464.1998',
    };

    const printed = printReferences([original], 'csl-json');
    const { records } = parseReferences(printed, 'csl-json');
    expect(records[0]).toMatchObject({
      title: original.title,
      authors: original.authors,
      year: original.year,
      container: original.container,
      volume: original.volume,
      issue: original.issue,
      pages: original.pages,
      doi: original.doi,
    });
  });

  it('handles invalid JSON gracefully without throwing', () => {
    const { records, skipped } = parseReferences('{ bad-json', 'csl-json');
    expect(records).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.reason).toContain('Invalid JSON');
  });
});

describe('Deterministic serialization', () => {
  it('orders exported records deterministically by author, year, title', () => {
    const r1: ReferenceMetadata = { title: 'Zebra Research', authors: ['Smith, Alex'], year: 2020 };
    const r2: ReferenceMetadata = { title: 'Alpha Research', authors: ['Brown, Bob'], year: 2019 };
    const r3: ReferenceMetadata = { title: 'Beta Research', authors: ['Brown, Bob'], year: 2018 };

    const out1 = printReferences([r1, r2, r3], 'csl-json');
    const out2 = printReferences([r3, r1, r2], 'csl-json');
    expect(out1).toBe(out2);

    const parsed = JSON.parse(out1) as Array<{ title: string }>;
    expect(parsed.map((p) => p.title)).toEqual(['Beta Research', 'Alpha Research', 'Zebra Research']);
  });
});
