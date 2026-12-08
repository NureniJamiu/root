/**
 * The Reference_Parser and Reference_Printer for BibTeX (`.bib`) and RIS
 * (`.ris`) reference files (Requirement 8).
 *
 * Pure and dependency-free. It works from Publication_Metadata records — a
 * permissive `Record<string, unknown>` aligned with library-store's
 * `PublicationMetadata` and the metadata-verifier's shape — not from the
 * `Source` type `citation.ts` uses. The author-name splitting and BibTeX
 * key logic mirror `citation.ts` (`parseName`, `bibKey`, `bibtexEntry`), kept
 * here in metadata terms so neither module constrains the other.
 *
 * Parsing never throws on bad input: a malformed or title-less entry is
 * skipped with a 1-based position, start line and a plain-language reason, and
 * parsing continues. Only the file-level limits (5 MB, 2,000 entries) are
 * raised as typed `ReferenceLimitError`s, since those reject the whole file
 * (Requirement 8.9).
 *
 * The parse↔print pair round-trips the fields the formats support: title,
 * authors (in order), year or date, container, DOI, URL, volume, issue and
 * pages (Requirements 8.5, 8.6).
 */

import { parseName } from './citation';

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A Publication_Metadata record. Permissive by design (library-store stores it
 * as opaque JSON); the parser produces and the printer consumes the fields
 * below, ignoring any others.
 */
export type ReferenceMetadata = Record<string, unknown>;

/** The reference file format, chosen by file extension. */
export type ReferenceFormat = 'bibtex' | 'ris';

/** One entry the Reference_Parser could not turn into a record (Requirement 8.2). */
export interface SkippedEntry {
  /** 1-based position of the entry among all entries found in the file. */
  position: number;
  /** 1-based line number where the entry starts. */
  line: number;
  /** Plain-language reason the entry was skipped. */
  reason: string;
  /** The raw entry text, shown as plain text (never as markup) by the view. */
  raw: string;
}

/** Whether a per-entry result is a skip report rather than a parsed record. */
function isSkipped(result: ReferenceMetadata | SkippedEntry): result is SkippedEntry {
  return (
    typeof (result as SkippedEntry).reason === 'string' &&
    typeof (result as SkippedEntry).position === 'number' &&
    typeof (result as SkippedEntry).line === 'number'
  );
}

/** The result of parsing a Reference_File. */
export interface ParseResult {
  /** The records parsed, in file order. */
  records: ReferenceMetadata[];
  /** The entries skipped, in file order (Requirement 8.2). */
  skipped: SkippedEntry[];
  /** The total number of entries found (parsed + skipped). */
  entryCount: number;
}

/** The file-level limits (Requirement 8.8). */
export const REFERENCE_MAX_BYTES = 5_242_880; // 5 MB
export const REFERENCE_MAX_ENTRIES = 2_000;

/** A whole-file rejection: too large or too many entries (Requirement 8.9). */
export class ReferenceLimitError extends Error {
  constructor(
    readonly code: 'too-large' | 'too-many-entries' | 'bad-extension',
    message: string,
  ) {
    super(message);
    this.name = 'ReferenceLimitError';
  }
}

/* -------------------------------------------------------------------------- */
/* Format selection                                                           */
/* -------------------------------------------------------------------------- */

/** The format for a file name, or `null` when the extension is neither. */
export function formatForFilename(name: string): ReferenceFormat | null {
  const lower = name.toLowerCase().trim();
  if (lower.endsWith('.bib')) return 'bibtex';
  if (lower.endsWith('.ris')) return 'ris';
  return null;
}

/* -------------------------------------------------------------------------- */
/* Shared metadata helpers                                                    */
/* -------------------------------------------------------------------------- */

/** A trimmed, non-empty string, else `undefined`. */
function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** A finite, positive integer year, else `undefined`. */
function yearOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{1,4})/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n > 0) return n;
    }
  }
  return undefined;
}

/** A clean list of author strings in order, else `undefined`. */
function authorsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.map((a) => str(a)).filter((a): a is string => a !== undefined);
  return out.length ? out : undefined;
}

/** The YYYY, YYYY-MM or YYYY-MM-DD parts of a `date` string, else `null`. */
function dateParts(value: string | undefined): { year: string; month?: string; day?: string } | null {
  const m = value?.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
  if (!m) return null;
  return { year: m[1]!, ...(m[2] ? { month: m[2] } : {}), ...(m[2] && m[3] ? { day: m[3] } : {}) };
}

/* -------------------------------------------------------------------------- */
/* BibTeX decoding (accents, braces)                                          */
/* -------------------------------------------------------------------------- */

/** LaTeX accent command → combining diacritic (applied to the following letter). */
const ACCENT_COMBINING: Record<string, string> = {
  '`': '\u0300', // grave
  "'": '\u0301', // acute
  '^': '\u0302', // circumflex
  '"': '\u0308', // diaeresis / umlaut
  '~': '\u0303', // tilde
  '=': '\u0304', // macron
  '.': '\u0307', // dot above
  u: '\u0306', // breve
  v: '\u030C', // caron / háček
  H: '\u030B', // double acute
  c: '\u0327', // cedilla
  k: '\u0328', // ogonek
  r: '\u030A', // ring above
};

/** Standalone LaTeX commands → Unicode. */
const SPECIAL_TOKENS: Record<string, string> = {
  '\\ss': 'ß',
  '\\o': 'ø',
  '\\O': 'Ø',
  '\\l': 'ł',
  '\\L': 'Ł',
  '\\aa': 'å',
  '\\AA': 'Å',
  '\\ae': 'æ',
  '\\AE': 'Æ',
  '\\oe': 'œ',
  '\\OE': 'Œ',
  '\\i': 'ı',
  '\\j': 'ȷ',
  '\\&': '&',
  '\\%': '%',
  '\\$': '$',
  '\\#': '#',
  '\\_': '_',
  '\\textbackslash': '\\',
  '\\textasciitilde': '~',
  '\\textasciicircum': '^',
};

/**
 * Decode LaTeX accent commands in a BibTeX value to Unicode and remove the
 * grouping braces BibTeX uses for case protection (Requirement 8.1). Combines
 * the diacritic onto its letter then normalises to NFC so `{\"o}` becomes `ö`.
 */
export function decodeLatex(input: string): string {
  let out = '';
  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i]!;
    if (ch === '\\') {
      // A backslash command: an accent (\"o, \'e, \c{c}, ...) or a token (\ss).
      const rest = input.slice(i);
      // Accent command: \<sym>{letter} or \<sym> letter, or \<word>{letter}.
      const accent = rest.match(/^\\([`'^"~=.]|[a-zA-Z])(?:\{([^{}]*)\}|\s*([A-Za-z]))?/);
      const combining = accent ? ACCENT_COMBINING[accent[1]!] : undefined;
      if (accent && combining !== undefined) {
        const letter = accent[2] !== undefined ? accent[2] : (accent[3] ?? '');
        out += (decodeLatex(letter) + combining).normalize('NFC');
        i += accent[0].length;
        continue;
      }
      // Standalone token such as \ss, \o, \&. Match the longest known command.
      const token = rest.match(/^\\[a-zA-Z]+|^\\[^a-zA-Z]/);
      if (token) {
        const key = token[0];
        if (SPECIAL_TOKENS[key] !== undefined) {
          out += SPECIAL_TOKENS[key];
          i += key.length;
          // An alphabetic command (\ss, \textbackslash) swallows a trailing
          // `{}` or the single space that delimited it; a symbol escape (\&,
          // \%) does not, so the following space is kept.
          if (/^\\[a-zA-Z]/.test(key)) {
            if (input.slice(i, i + 2) === '{}') i += 2;
            else if (input[i] === ' ') i += 1;
          }
          continue;
        }
        // Unknown command: drop the backslash, keep the letters.
        out += key.slice(1);
        i += key.length;
        continue;
      }
      // A lone backslash before nothing useful: drop it.
      i += 1;
      continue;
    }
    if (ch === '{' || ch === '}') {
      // Grouping braces are removed (case protection, Requirement 8.1).
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.normalize('NFC');
}

/* -------------------------------------------------------------------------- */
/* BibTeX parsing                                                             */
/* -------------------------------------------------------------------------- */

/** The BibTeX field name → Publication_Metadata field for each entry type. */
const BIBTEX_CONTAINER_FIELDS = ['journal', 'booktitle', 'publisher', 'institution', 'organization'];

interface RawBibEntry {
  type: string;
  key: string;
  fields: Map<string, string>;
  position: number;
  line: number;
  raw: string;
}

/**
 * Split a BibTeX file into top-level `@type{...}` entries, tracking where each
 * begins. Brace-balanced so an entry's inner braces do not end it. Entries
 * whose braces never close are returned with their text so the caller reports
 * a syntax error.
 */
function splitBibtexEntries(text: string): RawBibEntry[] {
  const entries: RawBibEntry[] = [];
  let i = 0;
  let position = 0;
  const n = text.length;
  const lineAt = (index: number): number => {
    let line = 1;
    for (let k = 0; k < index && k < n; k++) if (text[k] === '\n') line++;
    return line;
  };
  while (i < n) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    const header = text.slice(at).match(/^@([A-Za-z]+)\s*\{/);
    if (!header) {
      i = at + 1;
      continue;
    }
    position++;
    const line = lineAt(at);
    const type = header[1]!.toLowerCase();
    const bodyStart = at + header[0].length;
    // Walk braces to the matching close.
    let depth = 1;
    let j = bodyStart;
    for (; j < n && depth > 0; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
    }
    const closed = depth === 0;
    const raw = text.slice(at, closed ? j : n);
    const body = text.slice(bodyStart, closed ? j - 1 : n);
    const entry = parseBibtexBody(type, body, position, line, raw);
    if (!closed) entry.fields.set('__unterminated__', '1');
    entries.push(entry);
    i = closed ? j : n;
  }
  return entries;
}

/** Parse `key, field = value, ...` into a RawBibEntry (value braces/quotes stripped). */
function parseBibtexBody(type: string, body: string, position: number, line: number, raw: string): RawBibEntry {
  const fields = new Map<string, string>();
  // First token up to the first comma is the citation key.
  const firstComma = body.indexOf(',');
  const key = (firstComma < 0 ? body : body.slice(0, firstComma)).trim();
  let i = firstComma < 0 ? body.length : firstComma + 1;
  const n = body.length;
  while (i < n) {
    // field name
    const eq = body.indexOf('=', i);
    if (eq < 0) break;
    const name = body.slice(i, eq).trim().toLowerCase();
    // value: {...}, "...", or a bare token up to a comma
    let k = eq + 1;
    while (k < n && /\s/.test(body[k]!)) k++;
    let value = '';
    if (body[k] === '{') {
      let depth = 1;
      k++;
      for (; k < n && depth > 0; k++) {
        if (body[k] === '{') depth++;
        else if (body[k] === '}') depth--;
        if (depth > 0) value += body[k];
      }
    } else if (body[k] === '"') {
      k++;
      for (; k < n && body[k] !== '"'; k++) value += body[k];
      if (body[k] === '"') k++;
    } else {
      for (; k < n && body[k] !== ',' && body[k] !== '\n'; k++) value += body[k];
    }
    if (name) fields.set(name, value.trim());
    // advance past the next comma
    const nextComma = body.indexOf(',', k);
    i = nextComma < 0 ? n : nextComma + 1;
  }
  return { type, key, fields, position, line, raw };
}

/** Turn one parsed BibTeX entry into a Publication_Metadata record, or skip it. */
function bibEntryToRecord(entry: RawBibEntry): ReferenceMetadata | SkippedEntry {
  const skip = (reason: string): SkippedEntry => ({
    position: entry.position,
    line: entry.line,
    reason,
    raw: entry.raw,
  });
  if (entry.fields.has('__unterminated__')) return skip('entry is missing its closing brace');

  const field = (name: string): string | undefined => {
    const v = entry.fields.get(name);
    if (v === undefined) return undefined;
    const decoded = decodeLatex(v).trim();
    return decoded ? decoded : undefined;
  };

  const title = field('title');
  if (!title) return skip('entry has no title');

  const record: ReferenceMetadata = { title };

  const authorField = entry.fields.get('author') ?? entry.fields.get('editor');
  if (authorField) {
    const authors = authorField
      .split(/\s+and\s+/i)
      .map((a) => decodeLatex(a).trim())
      .filter(Boolean);
    if (authors.length) record.authors = authors;
  }

  const container = BIBTEX_CONTAINER_FIELDS.map((f) => field(f)).find((v) => v !== undefined);
  if (container) record.container = container;

  const doi = field('doi');
  if (doi) record.doi = doi;
  const url = field('url');
  if (url) record.url = url;
  const volume = field('volume');
  if (volume) record.volume = volume;
  const number = field('number') ?? field('issue');
  if (number) record.issue = number;
  const pages = field('pages');
  if (pages) record.pages = pages.replace(/--/g, '–');

  // Date: a `date` field (YYYY[-MM[-DD]]) takes precedence; else year (+month).
  const dateField = field('date');
  const parts = dateParts(dateField);
  if (parts) {
    record.date = dateField!;
  } else {
    const year = yearOf(field('year'));
    if (year !== undefined) record.year = year;
  }

  return record;
}

/* -------------------------------------------------------------------------- */
/* RIS parsing                                                                */
/* -------------------------------------------------------------------------- */

interface RawRisEntry {
  tags: Array<[string, string]>;
  position: number;
  line: number;
  raw: string;
}

/**
 * Split an RIS file into records. A record starts at a `TY  - ` line and ends
 * at an `ER  - ` line. Lines are `XX  - value`. A record without an `ER`
 * terminator is still collected (best-effort) and flagged.
 */
function splitRisEntries(text: string): RawRisEntry[] {
  const lines = text.split(/\r\n|\r|\n/);
  const entries: RawRisEntry[] = [];
  let current: { tags: Array<[string, string]>; line: number; rawLines: string[] } | null = null;
  let position = 0;
  const tagRe = /^([A-Z][A-Z0-9])\s{2}-\s?(.*)$/;
  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx]!;
    const m = raw.match(tagRe);
    if (m && m[1] === 'TY') {
      // A new record; if one was open without ER, close it as-is.
      if (current) entries.push({ tags: current.tags, position, line: current.line, raw: current.rawLines.join('\n') });
      position++;
      current = { tags: [['TY', m[2]!.trim()]], line: idx + 1, rawLines: [raw] };
      continue;
    }
    if (!current) continue;
    current.rawLines.push(raw);
    if (m && m[1] === 'ER') {
      entries.push({ tags: current.tags, position, line: current.line, raw: current.rawLines.join('\n') });
      current = null;
      continue;
    }
    if (m) {
      current.tags.push([m[1]!, m[2]!.trim()]);
    } else if (raw.trim() && current.tags.length) {
      // A continuation line: append to the previous tag's value.
      const last = current.tags[current.tags.length - 1]!;
      last[1] = `${last[1]} ${raw.trim()}`.trim();
    }
  }
  if (current) entries.push({ tags: current.tags, position, line: current.line, raw: current.rawLines.join('\n') });
  return entries;
}

/** Turn one parsed RIS record into a Publication_Metadata record, or skip it. */
function risEntryToRecord(entry: RawRisEntry): ReferenceMetadata | SkippedEntry {
  const skip = (reason: string): SkippedEntry => ({
    position: entry.position,
    line: entry.line,
    reason,
    raw: entry.raw,
  });

  const first = (tag: string): string | undefined => {
    for (const [t, v] of entry.tags) if (t === tag && v.trim()) return v.trim();
    return undefined;
  };
  const all = (tag: string): string[] => entry.tags.filter(([t, v]) => t === tag && v.trim()).map(([, v]) => v.trim());

  const title = first('TI') ?? first('T1') ?? first('BT');
  if (!title) return skip('record has no title (TI)');

  const record: ReferenceMetadata = { title };

  const authors = [...all('AU'), ...all('A1'), ...all('A2')];
  if (authors.length) record.authors = authors;

  const container = first('JO') ?? first('JF') ?? first('T2') ?? first('J2') ?? first('PB');
  if (container) record.container = container;

  const doi = first('DO') ?? first('DI');
  if (doi) record.doi = doi;
  const url = first('UR') ?? first('L1');
  if (url) record.url = url;
  const volume = first('VL');
  if (volume) record.volume = volume;
  const issue = first('IS');
  if (issue) record.issue = issue;

  const sp = first('SP');
  const ep = first('EP');
  const pages = sp && ep ? `${sp}–${ep}` : (sp ?? ep ?? first('PG'));
  if (pages) record.pages = pages;

  // Date: DA (YYYY/MM/DD) is richest; else PY/Y1 give the year.
  const da = first('DA');
  const daParts = da?.match(/^(\d{4})(?:[/-](\d{1,2}))?(?:[/-](\d{1,2}))?/);
  if (daParts) {
    const y = daParts[1]!;
    const mo = daParts[2] ? daParts[2].padStart(2, '0') : undefined;
    const d = daParts[3] ? daParts[3].padStart(2, '0') : undefined;
    record.date = `${y}${mo ? `-${mo}` : ''}${mo && d ? `-${d}` : ''}`;
  } else {
    const year = yearOf(first('PY') ?? first('Y1'));
    if (year !== undefined) record.year = year;
  }

  return record;
}

/* -------------------------------------------------------------------------- */
/* Reference_Parser (public)                                                  */
/* -------------------------------------------------------------------------- */

/** The byte length of a string as UTF-8 (the limit is in bytes, Requirement 8.8). */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Parse a Reference_File's text in the given format, returning the records,
 * the skipped entries and the entry count. Never throws on bad entry content;
 * raises `ReferenceLimitError` only for the whole-file limits (Requirement
 * 8.8, 8.9).
 */
export function parseReferences(text: string, format: ReferenceFormat): ParseResult {
  if (byteLength(text) > REFERENCE_MAX_BYTES) {
    throw new ReferenceLimitError('too-large', `The file is larger than the ${REFERENCE_MAX_BYTES}-byte (5 MB) limit.`);
  }
  const raw = format === 'bibtex' ? splitBibtexEntries(text) : splitRisEntries(text);
  if (raw.length > REFERENCE_MAX_ENTRIES) {
    throw new ReferenceLimitError('too-many-entries', `The file has more than the ${REFERENCE_MAX_ENTRIES}-entry limit.`);
  }
  const records: ReferenceMetadata[] = [];
  const skipped: SkippedEntry[] = [];
  const results =
    format === 'bibtex'
      ? (raw as RawBibEntry[]).map(bibEntryToRecord)
      : (raw as RawRisEntry[]).map(risEntryToRecord);
  for (const result of results) {
    if (isSkipped(result)) skipped.push(result);
    else records.push(result);
  }
  return { records, skipped, entryCount: raw.length };
}

/** Parse by file name, choosing the format from `.bib`/`.ris`. */
export function parseReferenceFile(name: string, text: string): ParseResult {
  const format = formatForFilename(name);
  if (!format) {
    throw new ReferenceLimitError(
      'bad-extension',
      'Only .bib (BibTeX) and .ris (RIS) files can be imported, up to 5 MB and 2,000 entries.',
    );
  }
  return parseReferences(text, format);
}

/* -------------------------------------------------------------------------- */
/* Reference_Printer — BibTeX                                                 */
/* -------------------------------------------------------------------------- */

/** Escape the characters BibTeX treats as special inside a braced value. */
function bibEscape(value: string): string {
  return value.replace(/([\\{}%&$#_^~])/g, (c) =>
    c === '\\'
      ? '\\textbackslash{}'
      : c === '~'
        ? '\\textasciitilde{}'
        : c === '^'
          ? '\\textasciicircum{}'
          : `\\${c}`,
  );
}

/** A BibTeX citation key from the record, unique within `taken` (updated). */
function bibtexKey(record: ReferenceMetadata, taken: Set<string>): string {
  const firstAuthor = authorsOf(record.authors)?.[0];
  const who = (firstAuthor ? parseName(firstAuthor).family : '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z]/g, '');
  const year = yearOf(record.year) ?? dateParts(str(record.date))?.year ?? '';
  const word =
    str(record.title)
      ?.toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z\s]/g, '')
      .split(/\s+/)
      .find((w) => w.length > 3 && !['this', 'that', 'with', 'from', 'their', 'what'].includes(w)) ?? '';
  const base = `${who}${year}${word}` || 'ref';
  let key = base;
  for (let i = 0; taken.has(key); i++) {
    key = `${base}${String.fromCharCode(97 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`;
  }
  taken.add(key);
  return key;
}

/** One record as a BibTeX `@misc` entry (non-empty fields only). */
function printBibtexEntry(record: ReferenceMetadata, key: string): string {
  const fields: Array<[string, string]> = [];
  const authors = authorsOf(record.authors);
  if (authors) {
    // Each author is written verbatim inside its own braces and the list is
    // joined by ` and `. Wrapping the whole name protects any comma or `and`
    // in it, so parsing (split on ` and `, strip braces) returns the exact
    // author string — the round-trip property (Requirement 8.5).
    fields.push(['author', authors.map((a) => `{${bibEscape(a)}}`).join(' and ')]);
  }
  const title = str(record.title);
  if (title) fields.push(['title', `{${bibEscape(title)}}`]);
  const container = str(record.container);
  if (container) fields.push(['journal', bibEscape(container)]);

  // Date or year. A full/partial `date` survives round-trip through `date`;
  // a bare year goes to `year`.
  const parts = dateParts(str(record.date));
  if (parts) fields.push(['date', str(record.date)!]);
  else {
    const year = yearOf(record.year);
    if (year !== undefined) fields.push(['year', String(year)]);
  }

  const volume = str(record.volume);
  if (volume) fields.push(['volume', bibEscape(volume)]);
  const issue = str(record.issue);
  if (issue) fields.push(['number', bibEscape(issue)]);
  const pages = str(record.pages);
  if (pages) fields.push(['pages', bibEscape(pages)]);
  const doi = str(record.doi);
  if (doi) fields.push(['doi', bibEscape(doi)]);
  const url = str(record.url);
  if (url) fields.push(['url', url]);

  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n');
  return `@misc{${key}${body ? `,\n${body}` : ''}\n}`;
}

/* -------------------------------------------------------------------------- */
/* Reference_Printer — RIS                                                    */
/* -------------------------------------------------------------------------- */

/** One record as an RIS record (non-empty fields only, `ER` terminated). */
function printRisEntry(record: ReferenceMetadata): string {
  const lines: string[] = [];
  const emit = (tag: string, value: string): void => {
    lines.push(`${tag}  - ${value}`);
  };
  emit('TY', 'JOUR');
  const authors = authorsOf(record.authors);
  if (authors) for (const a of authors) emit('AU', a);
  const title = str(record.title);
  if (title) emit('TI', title);
  const container = str(record.container);
  if (container) emit('JO', container);

  const parts = dateParts(str(record.date));
  if (parts) {
    emit('PY', parts.year);
    emit('DA', `${parts.year}${parts.month ? `/${parts.month}` : '/'}${parts.month && parts.day ? `/${parts.day}` : '/'}`);
  } else {
    const year = yearOf(record.year);
    if (year !== undefined) emit('PY', String(year));
  }

  const volume = str(record.volume);
  if (volume) emit('VL', volume);
  const issue = str(record.issue);
  if (issue) emit('IS', issue);
  const pages = str(record.pages);
  if (pages) {
    const m = pages.match(/^(.+?)\s*[–-]\s*(.+)$/);
    if (m) {
      emit('SP', m[1]!.trim());
      emit('EP', m[2]!.trim());
    } else {
      emit('SP', pages);
    }
  }
  const doi = str(record.doi);
  if (doi) emit('DO', doi);
  const url = str(record.url);
  if (url) emit('UR', url);
  emit('ER', '');
  return lines.join('\n');
}

/* -------------------------------------------------------------------------- */
/* Reference_Printer (public)                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Print records as a Reference_File in the given format, one entry per record,
 * non-empty fields only. BibTeX citation keys are distinct across the file
 * (Requirement 8.4). Pure: the input records are not mutated.
 */
export function printReferences(records: readonly ReferenceMetadata[], format: ReferenceFormat): string {
  if (format === 'bibtex') {
    const taken = new Set<string>();
    return records.map((r) => printBibtexEntry(r, bibtexKey(r, taken))).join('\n\n') + (records.length ? '\n' : '');
  }
  return records.map(printRisEntry).join('\n\n') + (records.length ? '\n' : '');
}
