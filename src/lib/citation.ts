/**
 * Formatting a source as a reference in APA (7th), Harvard, MLA (9th), IEEE or
 * Chicago (17th, bibliography form), and as a BibTeX entry.
 *
 * A reference is a list of runs, some italic, so the Word and PDF exports can
 * set titles in italics and the Markdown export can wrap them in `*`. Fields a
 * source lacks are left out rather than guessed, so a source that is only a
 * link still gives a usable reference. Pure.
 */

import { SOURCE_AUTHORS_MAX, SOURCE_TEXT_MAX, SOURCE_URL_MAX } from '../data/limits';
import type { Source } from '../data';

export type CitationStyle =
  | 'apa'
  | 'harvard'
  | 'mla'
  | 'ieee'
  | 'chicago'
  | 'vancouver'
  | 'ama'
  | 'nature'
  | 'chicago-notes';

/**
 * A citation source enriched with optional scholarly publication locator fields
 * (`volume`, `issue`, `pages`) resolved from an Evidence Library entry.
 */
export interface ReferenceSource extends Source {
  readonly volume?: string;
  readonly issue?: string;
  readonly pages?: string;
}

export interface Run {
  readonly text: string;
  readonly italic?: true;
}

export const CITATION_STYLES: ReadonlyArray<{
  readonly style: CitationStyle;
  readonly label: string;
  readonly listTitle: string;
  /** True when the reference list is numbered in order of appearance rather than sorted alphabetically. */
  readonly ordered?: true;
  /** True when this is a notes/footnote style where citations appear as numbered footnotes. */
  readonly notes?: true;
}> = [
  { style: 'apa', label: 'APA (7th ed.)', listTitle: 'References' },
  { style: 'harvard', label: 'Harvard', listTitle: 'Reference List' },
  { style: 'mla', label: 'MLA (9th ed.)', listTitle: 'Works Cited' },
  { style: 'ieee', label: 'IEEE', listTitle: 'References', ordered: true },
  { style: 'chicago', label: 'Chicago (Author-Date)', listTitle: 'References' },
  { style: 'vancouver', label: 'Vancouver', listTitle: 'References', ordered: true },
  { style: 'ama', label: 'AMA (American Medical Association)', listTitle: 'References', ordered: true },
  { style: 'nature', label: 'Nature', listTitle: 'References', ordered: true },
  { style: 'chicago-notes', label: 'Chicago (Notes & Bibliography)', listTitle: 'Bibliography', notes: true },
];

/* -------------------------------------------------------------------------- */
/* Names and dates                                                            */
/* -------------------------------------------------------------------------- */

export interface Name {
  /** Family name, or the whole name of an organisation. */
  readonly family: string;
  readonly given: string;
  readonly organisation: boolean;
}

const ORG_WORDS =
  /\b(organi[sz]ation|institute|university|college|association|agency|department|ministry|council|foundation|society|bureau|office|commission|committee|group|cent(er|re)|company|corporation|inc|ltd|llc|news|times|press|government|bank|service|trust|network|team|project|lab|laboratory)\b/i;

/** "Lovelace, Ada", "Ada Lovelace", or an organisation such as "World Health Organization". */
export function parseName(raw: string): Name {
  const name = raw.trim();
  const comma = name.indexOf(',');
  if (comma > 0) return { family: name.slice(0, comma).trim(), given: name.slice(comma + 1).trim(), organisation: false };
  const words = name.split(/\s+/);
  if (words.length === 1 || words.length > 4 || ORG_WORDS.test(name)) return { family: name, given: '', organisation: true };
  return { family: words[words.length - 1]!, given: words.slice(0, -1).join(' '), organisation: false };
}

/** "Ada Byron" → "A. B." */
function initials(given: string): string {
  return given
    .split(/\s+/)
    .filter(Boolean)
    .map((part) =>
      part
        .split('-')
        .filter(Boolean)
        .map((p) => `${p[0]!.toUpperCase()}.`)
        .join('-'),
    )
    .filter(Boolean)
    .join(' ');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MLA_MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];

interface DateParts {
  readonly year: string;
  readonly month?: number;
  readonly day?: number;
}

function dateParts(value: string | undefined): DateParts | null {
  const m = value?.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
  if (!m) return null;
  const month = m[2] ? Number(m[2]) : undefined;
  const day = m[3] ? Number(m[3]) : undefined;
  return {
    year: m[1]!,
    ...(month && month >= 1 && month <= 12 ? { month } : {}),
    ...(month && day ? { day } : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Add closing punctuation unless the text already ends with some. */
function close(text: string, mark = '.'): string {
  return /[.?!]$/.test(text) ? text : `${text}${mark}`;
}

function joinList(items: readonly string[], conj: string, serialComma = true): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}${serialComma ? ',' : ''} ${conj} ${items[items.length - 1]}`;
}

function link(source: Source): string | undefined {
  if (source.doi) return `https://doi.org/${source.doi}`;
  return source.url;
}

/** Runs with neighbouring plain text merged and empty runs dropped. */
function tidy(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && !last.italic && !r.italic) out[out.length - 1] = { text: last.text + r.text };
    else out.push(r);
  }
  return out;
}

const italicTitle = (s: Source) => s.kind !== 'article' && s.kind !== 'web';

/* -------------------------------------------------------------------------- */
/* APA 7                                                                      */
/* -------------------------------------------------------------------------- */

function apaName(n: Name): string {
  return n.organisation || !n.given ? n.family : `${n.family}, ${initials(n.given)}`;
}

function apaAuthors(names: readonly Name[]): string {
  const list = names.map(apaName);
  if (list.length === 1) return list[0]!;
  if (list.length <= 20) return `${list.slice(0, -1).join(', ')}, & ${list[list.length - 1]}`;
  return `${list.slice(0, 19).join(', ')}, … ${list[list.length - 1]}`;
}

function apa(s: ReferenceSource): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const date =
    d === null
      ? '(n.d.).'
      : s.kind === 'web' && d.month
        ? `(${d.year}, ${MONTHS[d.month - 1]}${d.day ? ` ${d.day}` : ''}).`
        : `(${d.year}).`;
  const title = s.title ? close(s.title) : '';
  const runs: Run[] = [];
  if (names.length > 0) runs.push({ text: `${close(apaAuthors(names))} ${date} ` });
  else if (title) {
    runs.push(italicTitle(s) || s.kind === 'web' ? { text: title, italic: true } : { text: title }, { text: ` ${date} ` });
  } else runs.push({ text: `${date} ` });
  if (names.length > 0 && title) runs.push(italicTitle(s) || s.kind === 'web' ? { text: title, italic: true } : { text: title }, { text: ' ' });
  if (s.container) {
    const sameAsAuthor = names.length === 1 && names[0]!.organisation && names[0]!.family === s.container;
    if (s.kind === 'article') {
      runs.push({ text: s.container, italic: true });
      if (s.volume) {
        runs.push({ text: ', ' }, { text: s.volume, italic: true });
        if (s.issue) runs.push({ text: `(${s.issue})` });
      } else if (s.issue) {
        runs.push({ text: `, (${s.issue})` });
      }
      if (s.pages) runs.push({ text: `, ${s.pages}` });
      runs.push({ text: '. ' });
    } else if (!sameAsAuthor) runs.push({ text: `${close(s.container)} ` });
  }
  const url = link(s);
  if (url) runs.push({ text: url });
  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* Harvard (Cite Them Right)                                                  */
/* -------------------------------------------------------------------------- */

function harvardName(n: Name): string {
  return n.organisation || !n.given ? n.family : `${n.family}, ${initials(n.given)}`;
}

function harvardAuthors(names: readonly Name[]): string {
  const list = names.map(harvardName);
  if (list.length === 1) return list[0]!;
  if (list.length <= 3) return joinList(list, 'and', false);
  return `${list[0]!} et al.`;
}

function harvardDate(d: DateParts): string {
  return `${d.day ? `${d.day} ` : ''}${d.month ? `${MONTHS[d.month - 1]} ` : ''}${d.year}`;
}

function harvard(s: ReferenceSource): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const year = d ? `(${d.year})` : '(no date)';
  const runs: Run[] = [];
  if (names.length > 0) {
    runs.push({ text: `${harvardAuthors(names)} ${year} ` });
  } else if (s.title) {
    if (italicTitle(s)) runs.push({ text: s.title, italic: true }, { text: ` ${year} ` });
    else runs.push({ text: `'${s.title}' ${year} ` });
  } else {
    runs.push({ text: `${year} ` });
  }

  if (names.length > 0 && s.title) {
    if (italicTitle(s)) {
      runs.push({ text: close(s.title), italic: true }, { text: ' ' });
    } else {
      const hasMore = Boolean(s.container || s.volume || s.issue || s.pages);
      runs.push({ text: `'${s.title.replace(/[.]+$/, '')}'${hasMore ? ', ' : '. '}` });
    }
  }

  if (s.container) {
    if (s.kind === 'article') {
      runs.push({ text: s.container, italic: true });
      const loc: string[] = [];
      if (s.volume && s.issue) loc.push(`${s.volume}(${s.issue})`);
      else if (s.volume) loc.push(s.volume);
      else if (s.issue) loc.push(`(${s.issue})`);
      if (s.pages) loc.push(`pp. ${s.pages}`);
      runs.push({ text: loc.length > 0 ? `, ${loc.join(', ')}. ` : '. ' });
    } else {
      runs.push({ text: `${close(s.container)} ` });
    }
  } else if (!italicTitle(s) && (s.volume || s.pages)) {
    const loc = [s.volume, s.pages ? `pp. ${s.pages}` : undefined].filter(Boolean).join(', ');
    if (loc) runs.push({ text: `${loc}. ` });
  }

  if (s.doi) {
    runs.push({ text: `doi: ${s.doi}.` });
  } else if (s.url) {
    const accessed = dateParts(s.accessed);
    runs.push({
      text: accessed ? `Available at: ${s.url} (Accessed: ${harvardDate(accessed)}).` : `Available at: ${s.url}.`,
    });
  }
  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* MLA 9                                                                      */
/* -------------------------------------------------------------------------- */

function mlaDate(d: DateParts): string {
  return `${d.day ? `${d.day} ` : ''}${d.month ? `${MLA_MONTHS[d.month - 1]} ` : ''}${d.year}`;
}

function mlaAuthors(names: readonly Name[]): string {
  const first = names[0]!;
  const head = first.organisation || !first.given ? first.family : `${first.family}, ${first.given}`;
  if (names.length === 1) return head;
  if (names.length === 2) {
    const second = names[1]!;
    return `${head}, and ${second.organisation || !second.given ? second.family : `${second.given} ${second.family}`}`;
  }
  return `${head}, et al`;
}

function mla(s: ReferenceSource): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (names.length > 0) runs.push({ text: `${close(mlaAuthors(names))} ` });
  if (s.title) {
    runs.push(italicTitle(s) ? { text: close(s.title), italic: true } : { text: `“${close(s.title)}” ` });
    if (italicTitle(s)) runs.push({ text: ' ' });
  }
  const tail: string[] = [];
  if (s.container && s.kind !== 'book') runs.push({ text: s.container, italic: true });
  if (s.container && s.kind === 'book') tail.push(s.container);
  if (s.volume) tail.push(`vol. ${s.volume}`);
  if (s.issue) tail.push(`no. ${s.issue}`);
  if (d) tail.push(mlaDate(d));
  if (s.pages) tail.push(`pp. ${s.pages}`);
  const url = s.doi ? `https://doi.org/${s.doi}` : s.url?.replace(/^https?:\/\//i, '');
  if (url) tail.push(url);
  if (tail.length > 0) runs.push({ text: `${s.container && s.kind !== 'book' ? ', ' : ''}${tail.join(', ')}.` });
  else if (s.container && s.kind !== 'book') runs.push({ text: '.' });
  const accessed = s.kind === 'web' && !d ? dateParts(s.accessed) : null;
  if (accessed) runs.push({ text: ` Accessed ${mlaDate(accessed)}.` });
  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* IEEE                                                                       */
/* -------------------------------------------------------------------------- */

const IEEE_MONTHS = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'Jun.', 'Jul.', 'Aug.', 'Sep.', 'Oct.', 'Nov.', 'Dec.'];

function ieeeName(n: Name): string {
  return n.organisation || !n.given ? n.family : `${initials(n.given)} ${n.family}`;
}

function ieeeAuthors(names: readonly Name[]): string {
  const list = names.map(ieeeName);
  if (list.length > 6) return `${list[0]!} et al.`;
  return joinList(list, 'and');
}

function ieeeDate(d: DateParts): string {
  if (!d.month) return d.year;
  return `${IEEE_MONTHS[d.month - 1]} ${d.day ? `${d.day}, ` : ''}${d.year}`;
}

function ieee(s: ReferenceSource, index?: number): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (index !== undefined) runs.push({ text: `[${index}] ` });
  if (names.length > 0) runs.push({ text: `${ieeeAuthors(names)}, ` });

  if (s.title) {
    const cleanTitle = s.title.replace(/[.]+$/, '');
    if (s.kind === 'book') {
      runs.push({ text: cleanTitle, italic: true });
    } else {
      runs.push({ text: `“${cleanTitle},” ` });
    }
  }

  const parts: string[] = [];
  if (s.container) {
    if (s.kind === 'book') {
      parts.push(s.container);
    } else {
      runs.push({ text: s.container, italic: true });
    }
  }
  if (s.volume) parts.push(`vol. ${s.volume}`);
  if (s.issue) parts.push(`no. ${s.issue}`);
  if (s.pages) parts.push(`pp. ${s.pages}`);
  if (d) parts.push(ieeeDate(d));
  if (s.doi) parts.push(`doi: ${s.doi}`);

  const hasPreceding = Boolean(s.title && s.kind === 'book') || Boolean(s.container && s.kind !== 'book');
  if (parts.length > 0) {
    runs.push({ text: `${hasPreceding ? ', ' : ''}${parts.join(', ')}.` });
  } else if (hasPreceding) {
    runs.push({ text: '.' });
  } else if (runs.length > 0 && !s.url) {
    const last = runs[runs.length - 1]!;
    runs[runs.length - 1] = {
      ...last,
      text: last.text.replace(/,\s*$/, '.').replace(/,”\s*$/, '.”'),
    };
  }

  if (!s.doi && s.url) {
    const accessed = dateParts(s.accessed);
    const prefix = runs.length > 0 && !/[.”]$/.test(runs[runs.length - 1]!.text.trimEnd()) ? '' : ' ';
    runs.push({
      text: `${prefix}[Online]. Available: ${s.url}${accessed ? ` (accessed ${ieeeDate(accessed)})` : ''}`,
    });
  }

  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* Chicago 17 (bibliography)                                                  */
/* -------------------------------------------------------------------------- */

function chicagoAuthors(names: readonly Name[]): string {
  const list = names.map((n, i) =>
    n.organisation || !n.given ? n.family : i === 0 ? `${n.family}, ${n.given}` : `${n.given} ${n.family}`,
  );
  if (list.length > 10) return `${list.slice(0, 7).join(', ')}, et al`;
  // The first name is inverted ("Walker, Matthew"), so even two names take a comma.
  if (list.length === 2) return `${list[0]}, and ${list[1]}`;
  return joinList(list, 'and');
}

function chicagoDate(d: DateParts): string {
  if (!d.month) return d.year;
  return `${MONTHS[d.month - 1]}${d.day ? ` ${d.day},` : ''} ${d.year}`;
}

function chicago(s: ReferenceSource): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (names.length > 0) runs.push({ text: `${close(chicagoAuthors(names))} ` });
  if (s.title) {
    if (italicTitle(s)) runs.push({ text: close(s.title), italic: true }, { text: ' ' });
    else runs.push({ text: `“${close(s.title)}” ` });
  }
  if (s.container) {
    if (s.kind === 'book' || s.kind === 'report') runs.push({ text: `${s.container}${d ? `, ${d.year}` : ''}. ` });
    else if (s.kind === 'article') {
      const volIssue = [s.volume, s.issue ? `no. ${s.issue}` : undefined].filter(Boolean).join(', ');
      const yearPart = d ? ` (${d.year})` : '';
      const pagesPart = s.pages ? `: ${s.pages}` : '';
      runs.push(
        { text: s.container, italic: true },
        { text: `${volIssue ? ` ${volIssue}` : ''}${yearPart}${pagesPart}. ` },
      );
    } else runs.push({ text: `${s.container}${d ? `, ${chicagoDate(d)}` : ''}. ` });
  } else if (d) runs.push({ text: `${chicagoDate(d)}. ` });
  const accessed = s.kind === 'web' && !d ? dateParts(s.accessed) : null;
  if (accessed) runs.push({ text: `Accessed ${chicagoDate(accessed)}. ` });
  const url = link(s);
  if (url) runs.push({ text: `${url}.` });
  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* Vancouver                                                                  */
/* -------------------------------------------------------------------------- */

function vancouverName(n: Name): string {
  if (n.organisation || !n.given) return n.family;
  const inits = n.given
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  return `${n.family} ${inits}`;
}

function vancouverAuthors(names: readonly Name[]): string {
  const list = names.map(vancouverName);
  if (list.length > 6) return `${list.slice(0, 6).join(', ')}, et al.`;
  return list.join(', ');
}

function vancouver(s: ReferenceSource, index?: number): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (index !== undefined) runs.push({ text: `${index}. ` });
  if (names.length > 0) runs.push({ text: `${close(vancouverAuthors(names))} ` });
  if (s.title) runs.push({ text: `${close(s.title)} ` });

  if (s.container) {
    if (s.kind === 'book') {
      runs.push({ text: `${s.container}; ` });
      if (d) runs.push({ text: `${d.year}.` });
    } else if (s.kind === 'article') {
      runs.push({ text: `${s.container}. ` });
      const yearPart = d ? d.year : '';
      const volPart = s.volume ?? '';
      const issuePart = s.issue ? `(${s.issue})` : '';
      const pagesPart = s.pages ? `:${s.pages}` : '';
      runs.push({ text: `${yearPart};${volPart}${issuePart}${pagesPart}.` });
    } else {
      runs.push({ text: `${s.container}. ` });
      if (d) runs.push({ text: `${d.year}.` });
    }
  } else if (d) {
    runs.push({ text: `${d.year}.` });
  }

  if (s.doi) runs.push({ text: ` doi: ${s.doi}.` });
  else if (s.url) {
    const accessed = dateParts(s.accessed);
    runs.push({
      text: accessed
        ? ` Available from: ${s.url}. Accessed ${accessed.year}.`
        : ` Available from: ${s.url}.`,
    });
  }

  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* AMA (American Medical Association)                                         */
/* -------------------------------------------------------------------------- */

function ama(s: ReferenceSource, index?: number): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (index !== undefined) runs.push({ text: `${index}. ` });
  if (names.length > 0) runs.push({ text: `${close(vancouverAuthors(names))} ` });
  if (s.title) runs.push({ text: `${close(s.title)} ` });

  if (s.container) {
    if (s.kind === 'book') {
      runs.push({ text: s.container, italic: true });
      if (d) runs.push({ text: `; ${d.year}.` });
      else runs.push({ text: '.' });
    } else if (s.kind === 'article') {
      runs.push({ text: s.container, italic: true });
      const yearPart = d ? ` ${d.year}` : '';
      const volPart = s.volume ? `;${s.volume}` : '';
      const issuePart = s.issue ? `(${s.issue})` : '';
      const pagesPart = s.pages ? `:${s.pages}` : '';
      runs.push({ text: `.${yearPart}${volPart}${issuePart}${pagesPart}.` });
    } else {
      runs.push({ text: s.container, italic: true });
      if (d) runs.push({ text: `. Published ${d.year}.` });
      else runs.push({ text: '.' });
    }
  } else if (d) {
    runs.push({ text: `${d.year}.` });
  }

  if (s.doi) runs.push({ text: ` doi:${s.doi}.` });
  else if (s.url) {
    const accessed = dateParts(s.accessed);
    runs.push({
      text: accessed
        ? ` ${s.url}. Accessed ${accessed.year}.`
        : ` ${s.url}.`,
    });
  }

  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* Nature                                                                     */
/* -------------------------------------------------------------------------- */

function natureName(n: Name): string {
  return n.organisation || !n.given ? n.family : `${n.family}, ${initials(n.given)}`;
}

function natureAuthors(names: readonly Name[]): string {
  const list = names.map(natureName);
  if (list.length > 5) return `${list[0]!} et al.`;
  if (list.length === 2) return `${list[0]!} & ${list[1]!}`;
  return joinList(list, '&');
}

function nature(s: ReferenceSource, index?: number): Run[] {
  const names = (s.authors ?? []).map(parseName);
  const d = dateParts(s.published);
  const runs: Run[] = [];
  if (index !== undefined) runs.push({ text: `${index}. ` });
  if (names.length > 0) runs.push({ text: `${natureAuthors(names)} ` });
  if (s.title) runs.push({ text: `${close(s.title)} ` });

  if (s.container) {
    runs.push({ text: s.container, italic: true });
    const vol = s.volume ? ` ${s.volume},` : '';
    const pages = s.pages ? ` ${s.pages}` : '';
    const year = d ? ` (${d.year})` : '';
    runs.push({ text: `${vol}${pages}${year}.` });
  } else if (d) {
    runs.push({ text: `(${d.year}).` });
  }

  const url = link(s);
  if (url) runs.push({ text: ` ${url}` });

  return tidy(runs).map((r, i, all) => (i === all.length - 1 && !r.italic ? { text: r.text.trimEnd() } : r));
}

/* -------------------------------------------------------------------------- */
/* Chicago Notes & Bibliography                                               */
/* -------------------------------------------------------------------------- */

function chicagoNoteAuthors(names: readonly Name[]): string {
  const list = names.map((n) => (n.organisation || !n.given ? n.family : `${n.given} ${n.family}`));
  if (list.length > 3) return `${list[0]!} et al.`;
  if (list.length === 2) return `${list[0]!} and ${list[1]!}`;
  return joinList(list, 'and');
}

function chicagoNotes(s: ReferenceSource, index?: number): Run[] {
  if (index !== undefined) {
    const names = (s.authors ?? []).map(parseName);
    const d = dateParts(s.published);
    const runs: Run[] = [{ text: `${index}. ` }];
    if (names.length > 0) runs.push({ text: `${chicagoNoteAuthors(names)}, ` });
    if (s.title) {
      if (italicTitle(s)) runs.push({ text: s.title, italic: true }, { text: ', ' });
      else runs.push({ text: `“${s.title},” ` });
    }
    if (s.container) {
      if (s.kind === 'article') {
        runs.push({ text: s.container, italic: true });
        const vol = s.volume ? ` ${s.volume}` : '';
        const no = s.issue ? `, no. ${s.issue}` : '';
        const year = d ? ` (${d.year})` : '';
        const pages = s.pages ? `: ${s.pages}` : '';
        runs.push({ text: `${vol}${no}${year}${pages}.` });
      } else {
        runs.push({ text: `(${s.container}${d ? `, ${d.year}` : ''}).` });
      }
    } else if (d) {
      runs.push({ text: `(${d.year}).` });
    }
    const url = link(s);
    if (url) runs.push({ text: ` ${url}.` });
    return tidy(runs);
  }
  return chicago(s);
}

/* -------------------------------------------------------------------------- */
/* Public                                                                     */
/* -------------------------------------------------------------------------- */

export interface FormatReferenceOptions {
  /** 1-based reference number for ordered numeric styles such as IEEE, Vancouver, AMA, Nature. */
  readonly index?: number;
}

/** The source as a reference in `style`. */
export function formatReference(source: ReferenceSource, style: CitationStyle, options?: FormatReferenceOptions): Run[] {
  switch (style) {
    case 'apa':
      return apa(source);
    case 'harvard':
      return harvard(source);
    case 'mla':
      return mla(source);
    case 'ieee':
      return ieee(source, options?.index);
    case 'chicago':
      return chicago(source);
    case 'vancouver':
      return vancouver(source, options?.index);
    case 'ama':
      return ama(source, options?.index);
    case 'nature':
      return nature(source, options?.index);
    case 'chicago-notes':
      return chicagoNotes(source, options?.index);
  }
}

/** Format in-text citation according to style conventions (Issue #44). */
export function formatInTextCitation(
  source: ReferenceSource,
  style: CitationStyle,
  options?: { index?: number; page?: string },
): string {
  const index = options?.index;
  const page = options?.page;
  const pageSuffix = page ? `, p. ${page}` : '';

  switch (style) {
    case 'ieee':
      return index !== undefined ? `[${index}${page ? `, p. ${page}` : ''}]` : '[1]';
    case 'vancouver':
      return index !== undefined ? `(${index})` : '(1)';
    case 'ama':
    case 'nature':
      return index !== undefined ? `[${index}]` : '[1]';
    case 'chicago-notes':
      return index !== undefined ? `${index}` : '1';
    case 'mla': {
      const names = (source.authors ?? []).map(parseName);
      const authorText =
        names.length === 0
          ? source.title?.slice(0, 30) ?? 'Anon.'
          : names.length === 1
            ? names[0]!.family
            : names.length === 2
              ? `${names[0]!.family} and ${names[1]!.family}`
              : `${names[0]!.family} et al.`;
      return page ? `(${authorText} ${page})` : `(${authorText})`;
    }
    case 'harvard':
    case 'chicago': {
      const names = (source.authors ?? []).map(parseName);
      const authorText =
        names.length === 0
          ? source.title?.slice(0, 30) ?? 'Anon.'
          : names.length === 1
            ? names[0]!.family
            : names.length === 2
              ? `${names[0]!.family} and ${names[1]!.family}`
              : `${names[0]!.family} et al.`;
      const year = dateParts(source.published)?.year ?? 'n.d.';
      return `(${authorText}, ${year}${pageSuffix})`;
    }
    case 'apa':
    default: {
      const names = (source.authors ?? []).map(parseName);
      const authorText =
        names.length === 0
          ? source.title?.slice(0, 30) ?? 'Anon.'
          : names.length === 1
            ? names[0]!.family
            : names.length === 2
              ? `${names[0]!.family} & ${names[1]!.family}`
              : `${names[0]!.family} et al.`;
      const year = dateParts(source.published)?.year ?? 'n.d.';
      return `(${authorText}, ${year}${pageSuffix})`;
    }
  }
}

/** The reference as plain text (no italics). */
export function referenceText(source: ReferenceSource, style: CitationStyle, options?: FormatReferenceOptions): string {
  return formatReference(source, style, options).map((r) => r.text).join('');
}

/** The key a reference list is sorted by: first author's family name, else the title. */
export function sortKey(source: Source): string {
  const first = source.authors?.[0];
  const key = first ? parseName(first).family : source.title ?? source.url ?? '';
  return key.replace(/^(the|a|an)\s+/i, '').toLowerCase();
}

/* -------------------------------------------------------------------------- */
/* BibTeX                                                                     */
/* -------------------------------------------------------------------------- */

const BIB_TYPES: Record<Source['kind'], string> = {
  web: 'online',
  article: 'article',
  book: 'book',
  report: 'techreport',
  other: 'misc',
};

/** Escape what BibTeX treats as special inside a braced value. */
function bib(value: string): string {
  return value.replace(/([\\{}%&$#_^~])/g, (c) => (c === '\\' ? '\\textbackslash{}' : c === '~' ? '\\textasciitilde{}' : c === '^' ? '\\textasciicircum{}' : `\\${c}`));
}

/** A citation key such as `lovelace2024analytical`, unique within `taken` (which it updates). */
export function bibKey(source: Source, taken: Set<string>): string {
  const first = source.authors?.[0];
  const who = (first ? parseName(first).family : '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  const year = dateParts(source.published)?.year ?? '';
  const word =
    (source.title ?? '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z\s]/g, '')
      .split(/\s+/)
      .find((w) => w.length > 3 && !['this', 'that', 'with', 'from', 'their', 'what'].includes(w)) ?? '';
  const base = `${who}${year}${word}` || 'source';
  let key = base;
  for (let i = 0; taken.has(key); i++) key = `${base}${String.fromCharCode(97 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`;
  taken.add(key);
  return key;
}

/** The source as a BibTeX entry. */
export function bibtexEntry(source: ReferenceSource, key: string): string {
  const fields: Array<[string, string]> = [];
  const names = (source.authors ?? []).map(parseName);
  if (names.length > 0) {
    fields.push(['author', names.map((n) => (n.organisation || !n.given ? `{${bib(n.family)}}` : `${bib(n.family)}, ${bib(n.given)}`)).join(' and ')]);
  }
  if (source.title) fields.push(['title', `{${bib(source.title)}}`]);
  if (source.container) {
    const field = source.kind === 'article' ? 'journal' : source.kind === 'book' ? 'publisher' : source.kind === 'report' ? 'institution' : 'organization';
    fields.push([field, bib(source.container)]);
  }
  if (source.volume) fields.push(['volume', bib(source.volume)]);
  if (source.issue) fields.push(['number', bib(source.issue)]);
  if (source.pages) fields.push(['pages', bib(source.pages)]);
  const d = dateParts(source.published);
  if (d) {
    fields.push(['year', d.year]);
    if (d.month) fields.push(['month', String(d.month)]);
  }
  if (source.doi) fields.push(['doi', bib(source.doi)]);
  if (source.url) fields.push(['url', source.url]);
  if (source.accessed) fields.push(['urldate', source.accessed]);
  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n');
  return `@${BIB_TYPES[source.kind]}{${key}${body ? `,\n${body}` : ''}\n}`;
}

/* -------------------------------------------------------------------------- */
/* From Publication_Metadata                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The Publication_Metadata of a Library_Entry, as a permissive, read-only
 * input. Its structured shape (see the design's Data Models and
 * `library-store.ts` `PublicationMetadata = Record<string, unknown>`) is still
 * settling across tasks 4.3/4.5, so this reads each field defensively rather
 * than requiring a fixed schema; unknown keys are ignored and nothing is
 * invented.
 */
export interface PublicationMetadataInput {
  readonly title?: unknown;
  readonly authors?: unknown;
  /** A publication year such as `2024`, or as a string. */
  readonly year?: unknown;
  /** A publication date: "2024", "2024-03" or "2024-03-18". */
  readonly date?: unknown;
  readonly container?: unknown;
  readonly doi?: unknown;
  readonly url?: unknown;
  /** Kept only on the Library_Entry; never copied onto the citation record. */
  readonly volume?: unknown;
  readonly issue?: unknown;
  readonly pages?: unknown;
  /** An optional publication-type hint (e.g. from a registry record). */
  readonly kind?: unknown;
  readonly type?: unknown;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Trim and cap a text field at `SOURCE_TEXT_MAX`; drop it when empty. */
function citeText(value: unknown): string | undefined {
  const s = asString(value)?.trim();
  return s ? s.slice(0, SOURCE_TEXT_MAX) : undefined;
}

/** The publication date at the precision held: "YYYY", "YYYY-MM" or "YYYY-MM-DD". */
function citeDate(meta: PublicationMetadataInput): string | undefined {
  const date = asString(meta.date)?.trim();
  if (date) {
    const m = date.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/);
    if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : m[2] ? `${m[1]}-${m[2]}` : m[1]!;
  }
  const year =
    typeof meta.year === 'number' && Number.isInteger(meta.year)
      ? String(meta.year)
      : asString(meta.year)?.trim().match(/^\d{4}$/)?.[0];
  return year && /^\d{4}$/.test(year) ? year : undefined;
}

/** A URL within the length limit and with an http(s) scheme, else dropped. */
function citeUrl(value: unknown): string | undefined {
  const url = asString(value)?.trim();
  if (!url || url.length > SOURCE_URL_MAX || !/^https?:\/\//i.test(url)) return undefined;
  return url;
}

/** Up to `SOURCE_AUTHORS_MAX` authors, each trimmed, capped and non-empty, in order. */
function citeAuthors(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const authors = value
    .map((a) => asString(a)?.trim())
    .filter((a): a is string => !!a)
    .slice(0, SOURCE_AUTHORS_MAX)
    .map((a) => a.slice(0, SOURCE_TEXT_MAX));
  return authors.length > 0 ? authors : undefined;
}

/**
 * The source kind for the citation layout, inferred from the metadata.
 *
 * With no container the work is a stand-alone `other`. With a container the
 * Publication_Metadata alone cannot always tell a journal from a publisher, so
 * an explicit `kind`/`type` hint wins first; failing that, journal-article
 * signals (volume, issue or pages) mark an `article`, and a bare container is
 * treated as a publisher, i.e. a `book`. (Requirement 9.11.)
 */
function citeKind(meta: PublicationMetadataInput, container: string | undefined): Source['kind'] {
  if (!container) return 'other';
  const hint = (asString(meta.kind) ?? asString(meta.type))?.toLowerCase();
  if (hint) {
    if (/journal|article|proceeding|conference|paper/.test(hint)) return 'article';
    if (/book|monograph|chapter/.test(hint)) return 'book';
    if (/report|thesis|dissertation|working.?paper|preprint/.test(hint)) return 'report';
    if (/web|online|page|post|blog/.test(hint)) return 'web';
  }
  const hasArticleSignal = [meta.volume, meta.issue, meta.pages].some((f) => !!asString(f)?.trim());
  return hasArticleSignal ? 'article' : 'book';
}

/**
 * Build a Source_Card `source` citation record from a Library_Entry's
 * Publication_Metadata (Requirements 9.11, 9.12).
 *
 * Copies title, authors (in order), the publication date at the precision
 * held, container, DOI and URL, leaving out any field the metadata lacks, and
 * sets the kind from the container (see `citeKind`). Volume, issue and pages
 * are deliberately not copied: they stay on the Library_Entry. Every text
 * field is capped at 500 characters, at most 30 authors are kept, and a URL
 * that is too long or has a non-http(s) scheme is dropped. The input is never
 * mutated; the result is a fresh object.
 */
export function citationFromMetadata(meta: PublicationMetadataInput): Source {
  const title = citeText(meta.title);
  const authors = citeAuthors(meta.authors);
  const published = citeDate(meta);
  const container = citeText(meta.container);
  const doi = citeText(meta.doi);
  const url = citeUrl(meta.url);
  return {
    kind: citeKind(meta, container),
    ...(title ? { title } : {}),
    ...(authors ? { authors } : {}),
    ...(published ? { published } : {}),
    ...(container ? { container } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
  };
}

/**
 * Build a full `ReferenceSource` for document reference lists and footnotes
 * from a `Library_Entry`'s `Publication_Metadata`, preserving `volume`,
 * `issue`, and `pages` alongside the base `Source` fields.
 */
export function referenceSourceFromMetadata(meta: PublicationMetadataInput): ReferenceSource {
  const base = citationFromMetadata(meta);
  const volume = citeText(meta.volume ?? (typeof meta.volume === 'number' ? String(meta.volume) : undefined));
  const issue = citeText(meta.issue ?? (typeof meta.issue === 'number' ? String(meta.issue) : undefined));
  const pages = citeText(meta.pages);
  return {
    ...base,
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(pages ? { pages } : {}),
  };
}

/** Succinct author-year or title chip label for an Evidence Library publication. */
export function formatLibraryChipLabel(meta: PublicationMetadataInput | undefined, fallback: string): string {
  if (!meta) return fallback || 'Source';
  const rawAuthors = Array.isArray(meta.authors)
    ? meta.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
    : [];
  const year =
    typeof meta.year === 'number'
      ? String(meta.year)
      : typeof meta.year === 'string' && /^\d{4}/.test(meta.year.trim())
        ? meta.year.trim().slice(0, 4)
        : typeof meta.date === 'string' && /^\d{4}/.test(meta.date.trim())
          ? meta.date.trim().slice(0, 4)
          : '';
  if (rawAuthors.length > 0) {
    const first = parseName(rawAuthors[0]!).family;
    const who =
      rawAuthors.length === 1
        ? first
        : rawAuthors.length === 2
          ? `${first} & ${parseName(rawAuthors[1]!).family}`
          : `${first} et al.`;
    return year ? `${who} (${year})` : who;
  }
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (title) return year ? `${title} (${year})` : title;
  return fallback || 'Source';
}
