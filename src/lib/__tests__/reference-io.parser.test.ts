import { describe, expect, it } from 'vitest';

import {
  REFERENCE_MAX_BYTES,
  REFERENCE_MAX_ENTRIES,
  ReferenceLimitError,
  decodeLatex,
  formatForFilename,
  parseReferenceFile,
  parseReferences,
} from '../reference-io';

/**
 * Parser-specific coverage complementing `reference-io.test.ts`. These tests
 * exercise edge cases the lighter file does not: container and author
 * fallbacks, quoted vs braced vs bare values, case-insensitive field names,
 * date-vs-year precedence, the full accent/token decode table, RIS tag
 * accumulation and continuation lines, extension-based format selection and
 * the file-level limits — asserted against the module's actual behaviour.
 */

/* -------------------------------------------------------------------------- */
/* formatForFilename                                                          */
/* -------------------------------------------------------------------------- */

describe('formatForFilename edge cases', () => {
  it('trims and lowercases before matching the extension', () => {
    expect(formatForFilename('  Refs.BiB  ')).toBe('bibtex');
    expect(formatForFilename('data.RiS')).toBe('ris');
  });

  it('returns null for names with no recognised extension', () => {
    expect(formatForFilename('refs')).toBeNull();
    expect(formatForFilename('refs.bibtex')).toBeNull();
    expect(formatForFilename('bib')).toBeNull();
    expect(formatForFilename('')).toBeNull();
  });

  it('matches only a trailing extension, not one embedded in the name', () => {
    expect(formatForFilename('my.bib.notes')).toBeNull();
    expect(formatForFilename('archive.ris.zip')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* decodeLatex                                                                */
/* -------------------------------------------------------------------------- */

describe('decodeLatex accent commands', () => {
  it('handles braced-letter accents', () => {
    expect(decodeLatex('{\\"o}')).toBe('ö');
    expect(decodeLatex('G\\"{o}del')).toBe('Gödel');
  });

  it('handles accent commands followed by a bare letter', () => {
    expect(decodeLatex("caf\\'e")).toBe('café');
    expect(decodeLatex('fa\\c{c}ade')).toBe('façade');
    expect(decodeLatex('Erd\\H{o}s')).toBe('Erdős');
    expect(decodeLatex('ma\\~nana')).toBe('mañana');
  });

  it('decodes the grave, circumflex, macron, dot and breve accents', () => {
    expect(decodeLatex('\\`a')).toBe('à');
    expect(decodeLatex('\\^e')).toBe('ê');
    expect(decodeLatex('\\=o')).toBe('ō');
    expect(decodeLatex('\\.z')).toBe('ż');
    expect(decodeLatex('\\u{g}')).toBe('ğ');
  });
});

describe('decodeLatex standalone tokens', () => {
  it('decodes alphabetic tokens and swallows a trailing {} or single space', () => {
    expect(decodeLatex('\\ss')).toBe('ß');
    expect(decodeLatex('Wei\\ss{}bier')).toBe('Weißbier');
    expect(decodeLatex('\\o slo')).toBe('øslo');
    expect(decodeLatex('\\ae ther')).toBe('æther');
  });

  it('keeps the space after a symbol escape but not after an alphabetic token', () => {
    // Symbol escape \& does not swallow the following space.
    expect(decodeLatex('R\\&D team')).toBe('R&D team');
    expect(decodeLatex('a\\_b')).toBe('a_b');
  });

  it('passes an unknown command through by dropping only the backslash', () => {
    // The command must not begin with an accent key (u, v, H, c, k, r) — those
    // are treated as accents — so use words that start elsewhere.
    expect(decodeLatex('\\foobar')).toBe('foobar');
    expect(decodeLatex('\\emph text')).toBe('emph text');
  });

  it('removes grouping braces used for case protection', () => {
    expect(decodeLatex('{NASA} and {DNA}')).toBe('NASA and DNA');
    expect(decodeLatex('{{Nested}}')).toBe('Nested');
  });

  it('normalises combined diacritics to NFC single code points', () => {
    const decoded = decodeLatex('{\\"o}');
    expect(decoded).toHaveLength(1);
    expect(decoded.normalize('NFC')).toBe(decoded);
  });
});

/* -------------------------------------------------------------------------- */
/* BibTeX parsing specifics                                                   */
/* -------------------------------------------------------------------------- */

describe('BibTeX value forms and field handling', () => {
  it('reads quoted, braced and bare values and nested braces', () => {
    const text = `@article{k,
      TITLE = "A {Quoted} Title",
      Author = {Doe, Jane},
      Year = 1999,
      note = {outer {inner} brace}
    }`;
    const { records } = parseReferences(text, 'bibtex');
    // Nested braces inside a braced value are preserved, then stripped by
    // decodeLatex when the field is read.
    expect(records[0]).toMatchObject({ title: 'A Quoted Title', authors: ['Doe, Jane'], year: 1999 });
  });

  it('treats field names case-insensitively', () => {
    const text = '@misc{k, TiTlE = {Mixed Case Field}, YEAR = {2010} }';
    const { records } = parseReferences(text, 'bibtex');
    expect(records[0]).toMatchObject({ title: 'Mixed Case Field', year: 2010 });
  });

  it('falls back from author to editor when author is absent', () => {
    const text = '@book{k, title = {Edited Volume}, editor = {Smith, Pat and Jones, Lee} }';
    const { records } = parseReferences(text, 'bibtex');
    expect(records[0]!.authors).toEqual(['Smith, Pat', 'Jones, Lee']);
  });

  it('prefers author over editor when both are present', () => {
    const text = '@book{k, title = {T}, author = {A, One}, editor = {B, Two} }';
    const { records } = parseReferences(text, 'bibtex');
    expect(records[0]!.authors).toEqual(['A, One']);
  });

  it('splits authors on a case-insensitive " and "', () => {
    const text = '@article{k, title = {T}, author = {A, One AND B, Two and C, Three} }';
    const { records } = parseReferences(text, 'bibtex');
    expect(records[0]!.authors).toEqual(['A, One', 'B, Two', 'C, Three']);
  });

  it('uses the first present container field in journal/booktitle/publisher/institution/organization order', () => {
    expect(parseReferences('@x{k, title={T}, booktitle={BT}, publisher={P}}', 'bibtex').records[0]!.container).toBe(
      'BT',
    );
    expect(parseReferences('@x{k, title={T}, publisher={P}, institution={I}}', 'bibtex').records[0]!.container).toBe(
      'P',
    );
    expect(parseReferences('@x{k, title={T}, institution={I}, organization={O}}', 'bibtex').records[0]!.container).toBe(
      'I',
    );
    expect(parseReferences('@x{k, title={T}, organization={O}}', 'bibtex').records[0]!.container).toBe('O');
    expect(parseReferences('@x{k, title={T}, journal={J}, booktitle={BT}}', 'bibtex').records[0]!.container).toBe('J');
  });

  it('falls back from number to issue for the issue field', () => {
    expect(parseReferences('@x{k, title={T}, number={7}}', 'bibtex').records[0]!.issue).toBe('7');
    expect(parseReferences('@x{k, title={T}, issue={9}}', 'bibtex').records[0]!.issue).toBe('9');
    // number wins when both are present.
    expect(parseReferences('@x{k, title={T}, number={7}, issue={9}}', 'bibtex').records[0]!.issue).toBe('7');
  });

  it('converts a double hyphen in pages to an en-dash', () => {
    expect(parseReferences('@x{k, title={T}, pages={100--200}}', 'bibtex').records[0]!.pages).toBe('100–200');
    // A single hyphen is left unchanged.
    expect(parseReferences('@x{k, title={T}, pages={100-200}}', 'bibtex').records[0]!.pages).toBe('100-200');
  });

  it('prefers a well-formed date field over year', () => {
    const rec = parseReferences('@x{k, title={T}, date={2021-03-15}, year={1999}}', 'bibtex').records[0]!;
    expect(rec.date).toBe('2021-03-15');
    expect(rec.year).toBeUndefined();
  });

  it('falls back to year when the date field is not a YYYY[-MM[-DD]] form', () => {
    const rec = parseReferences('@x{k, title={T}, date={spring}, year={1988}}', 'bibtex').records[0]!;
    expect(rec.date).toBeUndefined();
    expect(rec.year).toBe(1988);
  });

  it('decodes LaTeX accents in title and author fields', () => {
    const text = '@article{k, title = {Caf\\\'e {NASA}}, author = {M\\"uller, Hans} }';
    const { records } = parseReferences(text, 'bibtex');
    expect(records[0]!.title).toBe('Café NASA');
    expect(records[0]!.authors).toEqual(['Müller, Hans']);
  });

  it('ignores a leading @-sign that is not a valid entry header', () => {
    const text = 'email me @ work\n@article{k, title = {Real Entry} }';
    const { records, entryCount } = parseReferences(text, 'bibtex');
    expect(entryCount).toBe(1);
    expect(records[0]!.title).toBe('Real Entry');
  });
});

describe('BibTeX skip reporting', () => {
  it('reports an unterminated-brace entry with position, line and a brace reason', () => {
    const text = '@article{ok, title = {Fine}, year = {2000} }\n\n@article{broken, title = {Unterminated';
    const { records, skipped } = parseReferences(text, 'bibtex');
    expect(records.map((r) => r.title)).toEqual(['Fine']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ position: 2, line: 3 });
    expect(skipped[0]!.reason).toMatch(/closing brace/);
    // The raw text is retained for display.
    expect(skipped[0]!.raw).toContain('Unterminated');
  });

  it('reports a title-less entry with a no-title reason and 1-based position/line', () => {
    const text = '@misc{notitle,\n  year = {1999}\n}\n@article{ok, title = {Has} }';
    const { records, skipped } = parseReferences(text, 'bibtex');
    expect(records.map((r) => r.title)).toEqual(['Has']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ position: 1, line: 1, reason: 'entry has no title' });
  });
});

/* -------------------------------------------------------------------------- */
/* RIS parsing specifics                                                      */
/* -------------------------------------------------------------------------- */

describe('RIS record handling', () => {
  it('accumulates AU, A1 and A2 authors in that tag order', () => {
    const text = [
      'TY  - JOUR',
      'A1  - Primary, One',
      'AU  - Author, Two',
      'A2  - Secondary, Three',
      'TI  - Ordered Authors',
      'ER  - ',
    ].join('\n');
    const { records } = parseReferences(text, 'ris');
    // all('AU') then all('A1') then all('A2') — AU first regardless of file order.
    expect(records[0]!.authors).toEqual(['Author, Two', 'Primary, One', 'Secondary, Three']);
  });

  it('uses the first present title tag among TI, T1 and BT', () => {
    expect(parseReferences('TY  - JOUR\nT1  - From T1\nER  - ', 'ris').records[0]!.title).toBe('From T1');
    expect(parseReferences('TY  - BOOK\nBT  - From BT\nER  - ', 'ris').records[0]!.title).toBe('From BT');
  });

  it('uses the container fallback JO, JF, T2, J2 then PB', () => {
    expect(parseReferences('TY  - JOUR\nTI  - T\nJF  - JournalFull\nER  - ', 'ris').records[0]!.container).toBe(
      'JournalFull',
    );
    expect(parseReferences('TY  - CONF\nTI  - T\nT2  - Proceedings\nER  - ', 'ris').records[0]!.container).toBe(
      'Proceedings',
    );
    expect(parseReferences('TY  - BOOK\nTI  - T\nPB  - Publisher\nER  - ', 'ris').records[0]!.container).toBe(
      'Publisher',
    );
  });

  it('joins SP and EP into an en-dash page range, else uses the lone value or PG', () => {
    expect(parseReferences('TY  - JOUR\nTI  - T\nSP  - 5\nEP  - 9\nER  - ', 'ris').records[0]!.pages).toBe('5–9');
    expect(parseReferences('TY  - JOUR\nTI  - T\nSP  - 42\nER  - ', 'ris').records[0]!.pages).toBe('42');
    expect(parseReferences('TY  - JOUR\nTI  - T\nPG  - 12\nER  - ', 'ris').records[0]!.pages).toBe('12');
  });

  it('prefers a DA date over PY and normalises it to YYYY-MM-DD', () => {
    const rec = parseReferences('TY  - JOUR\nTI  - T\nDA  - 2019/4/7\nPY  - 2001\nER  - ', 'ris').records[0]!;
    expect(rec.date).toBe('2019-04-07');
    expect(rec.year).toBeUndefined();
  });

  it('falls back to PY (or Y1) for the year when there is no DA', () => {
    expect(parseReferences('TY  - JOUR\nTI  - T\nPY  - 2003\nER  - ', 'ris').records[0]!.year).toBe(2003);
    expect(parseReferences('TY  - JOUR\nTI  - T\nY1  - 2004\nER  - ', 'ris').records[0]!.year).toBe(2004);
  });

  it('appends a continuation line to the previous tag value', () => {
    const text = ['TY  - JOUR', 'TI  - A title that', 'continues here', 'ER  - '].join('\n');
    const { records } = parseReferences(text, 'ris');
    expect(records[0]!.title).toBe('A title that continues here');
  });

  it('collects a record with no ER terminator best-effort', () => {
    const text = ['TY  - JOUR', 'TI  - No Terminator', 'AU  - Solo, Author'].join('\n');
    const { records, entryCount } = parseReferences(text, 'ris');
    expect(entryCount).toBe(1);
    expect(records[0]).toMatchObject({ title: 'No Terminator', authors: ['Solo, Author'] });
  });

  it('closes an open record when a new TY starts without an ER', () => {
    const text = ['TY  - JOUR', 'TI  - First', 'TY  - BOOK', 'TI  - Second', 'ER  - '].join('\n');
    const { records, entryCount } = parseReferences(text, 'ris');
    expect(entryCount).toBe(2);
    expect(records.map((r) => r.title)).toEqual(['First', 'Second']);
  });

  it('skips a record without any title tag, reporting position, line and reason', () => {
    const text = ['TY  - JOUR', 'AU  - Nobody', 'ER  - ', 'TY  - JOUR', 'TI  - Kept', 'ER  - '].join('\n');
    const { records, skipped } = parseReferences(text, 'ris');
    expect(records.map((r) => r.title)).toEqual(['Kept']);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ position: 1, line: 1 });
    expect(skipped[0]!.reason).toMatch(/title/);
  });
});

/* -------------------------------------------------------------------------- */
/* parseReferenceFile and limits                                              */
/* -------------------------------------------------------------------------- */

describe('parseReferenceFile format selection', () => {
  it('parses a .bib name as BibTeX', () => {
    const { records } = parseReferenceFile('refs.BIB', '@article{k, title = {Chosen By Extension} }');
    expect(records[0]!.title).toBe('Chosen By Extension');
  });

  it('parses a .ris name as RIS', () => {
    const { records } = parseReferenceFile('refs.ris', 'TY  - JOUR\nTI  - RIS File\nER  - ');
    expect(records[0]!.title).toBe('RIS File');
  });

  it('throws ReferenceLimitError with code bad-extension for an unsupported name', () => {
    expect.assertions(2);
    try {
      parseReferenceFile('notes.txt', 'anything');
    } catch (err) {
      expect(err).toBeInstanceOf(ReferenceLimitError);
      expect((err as ReferenceLimitError).code).toBe('bad-extension');
    }
  });
});

describe('file-level limits', () => {
  it('throws too-large before parsing a file over 5 MB', () => {
    expect.assertions(2);
    const big = 'x'.repeat(REFERENCE_MAX_BYTES + 1);
    try {
      parseReferences(big, 'bibtex');
    } catch (err) {
      expect(err).toBeInstanceOf(ReferenceLimitError);
      expect((err as ReferenceLimitError).code).toBe('too-large');
    }
  });

  it('accepts a file exactly at the byte limit', () => {
    const padding = 'x'.repeat(REFERENCE_MAX_BYTES);
    expect(() => parseReferences(padding, 'bibtex')).not.toThrow();
  });

  it('throws too-many-entries when there are more than the entry limit', () => {
    expect.assertions(2);
    const entry = '@misc{k, title = {t} }\n';
    const text = entry.repeat(REFERENCE_MAX_ENTRIES + 1);
    try {
      parseReferences(text, 'bibtex');
    } catch (err) {
      expect(err).toBeInstanceOf(ReferenceLimitError);
      expect((err as ReferenceLimitError).code).toBe('too-many-entries');
    }
  });

  it('accepts a file with exactly the entry limit', () => {
    const text = '@misc{k, title = {t} }\n'.repeat(REFERENCE_MAX_ENTRIES);
    const { entryCount } = parseReferences(text, 'bibtex');
    expect(entryCount).toBe(REFERENCE_MAX_ENTRIES);
  });
});
