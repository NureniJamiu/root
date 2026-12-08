/**
 * Turning the short references a model cites ("[[I3]]", "[[D2]]", "[[L1]]")
 * into references to real ideas, document passages and anchored library
 * passages, as text streams in.
 *
 * The model only ever sees short references (see `project-content.ts`). This
 * rewrites each one to `[[idea:<id>]]`, `[[doc:<document id>#<block id>]]` or
 * `[[anchor:<entryId>:<version>:<page>:<start>:<end>:<encodedQuote>]]` and
 * drops any it made up (including any unindexed `[[anchor:...]]`), so every
 * citation that reaches the browser points at something that exists in the
 * project's index (Requirements 18.3, 18.4; Property 28). Pure: no I/O.
 */

import { passageAnchorSchema } from '../../data/anchor';
import type { AiSource } from './contracts';
import type { SourceRefs } from './project-content';

/**
 * Percent-encode a quoted passage so the resulting marker payload contains
 * only `[A-Za-z0-9.%-]` — never brackets, colons, whitespace, or Markdown
 * formatting characters (`*`, `_`, `~`, `(`, `)`).
 */
function encodeAnchorQuote(quote: string): string {
  return encodeURIComponent(quote).replace(
    /[!'()*~_]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** The marker the browser reads for a source. */
export function sourceMarker(source: AiSource): string {
  if (source.kind === 'idea') return `[[idea:${source.ideaId}]]`;
  if (source.kind === 'doc') return `[[doc:${source.documentId}#${source.blockId ?? ''}]]`;
  const { libraryEntryId, version, page, start, end, quote } = source.anchor;
  return `[[anchor:${libraryEntryId}:${version}:${page}:${start}:${end}:${encodeAnchorQuote(quote)}]]`;
}

/** Read a marker written by `sourceMarker`. */
export function parseSourceMarker(inner: string): AiSource | null {
  if (inner.startsWith('idea:')) return { kind: 'idea', ideaId: inner.slice(5) };
  if (inner.startsWith('doc:')) {
    const [documentId, blockId] = inner.slice(4).split('#');
    return documentId ? { kind: 'doc', documentId, blockId: blockId || null } : null;
  }
  if (inner.startsWith('anchor:')) {
    const parts = inner.slice(7).split(':');
    if (parts.length !== 6) return null;
    const [libraryEntryId, versionRaw, pageRaw, startRaw, endRaw, encodedQuote] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    if (!/^\d+$/.test(versionRaw) || !/^\d+$/.test(pageRaw) || !/^\d+$/.test(startRaw) || !/^\d+$/.test(endRaw)) {
      return null;
    }
    let quote: string;
    try {
      quote = decodeURIComponent(encodedQuote);
    } catch {
      return null;
    }
    const parsed = passageAnchorSchema.safeParse({
      libraryEntryId,
      version: Number(versionRaw),
      page: Number(pageRaw),
      start: Number(startRaw),
      end: Number(endRaw),
      quote,
    });
    return parsed.success ? { kind: 'anchor', anchor: parsed.data } : null;
  }
  return null;
}

/** "I3", "[I3]", "I3, D2, L1" → the sources they name, unknown ones dropped. */
export function resolveRefs(text: string, refs: SourceRefs): AiSource[] {
  const out: AiSource[] = [];
  for (const m of text.matchAll(/\b([IDL])\s?(\d{1,4})\b/g)) {
    const source = refs.get(`${m[1]}${m[2]}`);
    if (source && !out.some((s) => sourceMarker(s) === sourceMarker(source))) out.push(source);
  }
  return out;
}

/** Longest short-ref bracket run held back while waiting for it to close. */
const HOLD_MAX = 48;
/** Longest `[[anchor:...]]` bracket run held back while waiting for it to close. */
const ANCHOR_HOLD_MAX = 16_384;

/**
 * A stateful rewriter: feed it text as it streams with `push`, then `flush`
 * at the end. Citations are written as `[[I3]]`, `[[D2]]`, `[[L1]]` (or `[I3]`,
 * or several in one bracket: `[[I3, D2, L1]]`); raw `[[anchor:…]]` markers are
 * kept only if they match an indexed anchor in `refs` and dropped otherwise.
 * Anything else passes through unchanged.
 */
export function createCitationRewriter(refs: SourceRefs): { push(text: string): string; flush(): string } {
  let held = '';
  const validAnchorMarkers = new Set<string>();
  for (const source of refs.values()) {
    if (source.kind === 'anchor') validAnchorMarkers.add(sourceMarker(source));
  }

  const rewrite = (bracket: string): string => {
    const inner = bracket.replace(/^\[+|\]+$/g, '');
    if (/^\s*[IDL]\s?\d{1,4}(\s*[,;]\s*[IDL]\s?\d{1,4})*\s*$/.test(inner)) {
      return resolveRefs(inner, refs).map(sourceMarker).join('');
    }
    if (inner.startsWith('anchor:')) {
      const parsed = parseSourceMarker(inner);
      if (parsed && parsed.kind === 'anchor') {
        const marker = sourceMarker(parsed);
        if (validAnchorMarkers.has(marker)) return marker;
      }
      return '';
    }
    return bracket;
  };

  const drain = (final: boolean): string => {
    let out = '';
    while (held.length > 0) {
      const open = held.indexOf('[');
      if (open === -1) {
        out += held;
        held = '';
        break;
      }
      out += held.slice(0, open);
      held = held.slice(open);
      const double = held.startsWith('[[');
      const close = double ? held.indexOf(']]') : held.indexOf(']');
      const reopened = held.indexOf('[', double ? 2 : 1);
      if (reopened !== -1 && (close === -1 || reopened < close)) {
        // Another bracket opens first, so this one is plain text.
        out += held[0];
        held = held.slice(1);
        continue;
      }
      if (close !== -1) {
        const end = close + (double ? 2 : 1);
        out += rewrite(held.slice(0, end));
        held = held.slice(end);
        continue;
      }
      // Still open: wait for the rest, unless it has grown too long to be a citation.
      const limit = held.startsWith('[[anchor:') || held.startsWith('[anchor:') ? ANCHOR_HOLD_MAX : HOLD_MAX;
      if (!final && held.length < limit) break;
      out += held[0];
      held = held.slice(1);
    }
    return out;
  };

  return {
    push(text) {
      held += text;
      return drain(false);
    },
    flush() {
      return drain(true);
    },
  };
}
