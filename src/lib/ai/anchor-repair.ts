/**
 * Deterministic anchor offset repair for `ai.extract` output.
 *
 * Language models copy quotes from the paper reliably but often miscount the
 * character offsets of those quotes by a few characters. `resolveAnchor` is
 * deliberately exact, so an off-by-one offset would discard a genuine passage.
 *
 * This module fixes only the offsets (and the page derived from them) when the
 * model's quote can be found in the paper text:
 *
 * 1. Exact match: the quote occurs verbatim in `fullText`.
 * 2. Whitespace-tolerant match: the quote's words occur in the same order with
 *    only whitespace differences (models often turn line breaks into spaces).
 *    The stored quote is then replaced by the exact paper slice, so the saved
 *    anchor always quotes the paper character for character.
 *
 * It never invents text. A quote that cannot be found is left untouched, so
 * `validateExtractOutput` still discards it as `anchor-invalid`. An anchor that
 * names another Paper_Text version is also left untouched, so it is still
 * discarded as `wrong-version` (Requirement 11.6).
 *
 * Pure and runtime-agnostic.
 */

import { resolveAnchor } from '../../data/anchor';
import { SOURCE_QUOTE_MAX } from '../../data/limits';
import type { ExtractablePaperText } from './extract-validate';
import type { ExtractItem, ExtractOutput } from './contracts';

type ExtractAnchor = ExtractItem['anchor'];

/** A located span in `fullText`. */
interface Span {
  readonly start: number;
  readonly end: number;
}

/** Outcome of {@link repairExtractAnchors}. */
export interface AnchorRepairResult {
  /** The output with repaired anchors (a new object; the input is not mutated). */
  readonly output: ExtractOutput;
  /** Number of anchors whose offsets, page or quote were corrected. */
  readonly repairedCount: number;
}

/** Placeholder entry id used only to call `resolveAnchor` on a model anchor. */
const PROBE_ENTRY_ID = '00000000-0000-4000-8000-000000000000';

/** Cap on candidate occurrences examined per quote (keeps the work bounded). */
const MAX_OCCURRENCES = 50;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pageAt(paperText: ExtractablePaperText, offset: number): number | null {
  const block = paperText.blocks.find((b) => b.start <= offset && offset < b.end);
  return block ? block.page : null;
}

function resolves(paperText: ExtractablePaperText, anchor: ExtractAnchor): boolean {
  return resolveAnchor(paperText, { ...anchor, libraryEntryId: PROBE_ENTRY_ID }).resolved;
}

/** Every exact occurrence of `quote` in `fullText`. */
function exactOccurrences(fullText: string, quote: string): Span[] {
  const spans: Span[] = [];
  let from = 0;
  while (spans.length < MAX_OCCURRENCES) {
    const at = fullText.indexOf(quote, from);
    if (at < 0) break;
    spans.push({ start: at, end: at + quote.length });
    from = at + 1;
  }
  return spans;
}

/** Every occurrence of `quote`'s words in order, allowing any whitespace between them. */
function whitespaceTolerantOccurrences(fullText: string, quote: string): Span[] {
  const words = quote.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const pattern = new RegExp(words.map(escapeRegExp).join('\\s+'), 'g');
  const spans: Span[] = [];
  let match: RegExpExecArray | null;
  while (spans.length < MAX_OCCURRENCES && (match = pattern.exec(fullText)) !== null) {
    spans.push({ start: match.index, end: match.index + match[0].length });
    // Guard against zero-length matches (cannot happen with non-empty words).
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return spans;
}

/**
 * Choose the occurrence closest to what the model meant: prefer one on the
 * model's page, then the one whose start is nearest the model's start.
 */
function pickSpan(paperText: ExtractablePaperText, spans: readonly Span[], anchor: ExtractAnchor): Span | null {
  let best: Span | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const span of spans) {
    const page = pageAt(paperText, span.start);
    if (page === null) continue;
    const pagePenalty = page === anchor.page ? 0 : paperText.length + 1;
    const score = pagePenalty + Math.abs(span.start - anchor.start);
    if (score < bestScore) {
      best = span;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Repair one model anchor. Returns the anchor unchanged when it already
 * resolves, names another version, or its quote cannot be found.
 */
export function repairAnchor(paperText: ExtractablePaperText, anchor: ExtractAnchor): ExtractAnchor {
  if (anchor.version !== paperText.version) return anchor;
  if (resolves(paperText, anchor)) return anchor;

  const quote = anchor.quote;
  if (quote.trim().length === 0) return anchor;

  const exact = pickSpan(paperText, exactOccurrences(paperText.fullText, quote), anchor);
  const span =
    exact ?? pickSpan(paperText, whitespaceTolerantOccurrences(paperText.fullText, quote), anchor);
  if (!span) return anchor;

  const slice = paperText.fullText.slice(span.start, span.end);
  if (slice.length === 0 || slice.length > SOURCE_QUOTE_MAX) return anchor;
  const page = pageAt(paperText, span.start);
  if (page === null) return anchor;

  const repaired: ExtractAnchor = { ...anchor, page, start: span.start, end: span.end, quote: slice };
  return resolves(paperText, repaired) ? repaired : anchor;
}

/**
 * Repair the offsets of every anchor in an `ai.extract` output against the
 * Paper_Text version that was sent to the model.
 */
export function repairExtractAnchors(
  output: ExtractOutput,
  paperText: ExtractablePaperText,
): AnchorRepairResult {
  let repairedCount = 0;
  const dimensions = output.dimensions.map((dim) => {
    if (!dim.items) return dim;
    const items = dim.items.map((item) => {
      const anchor = repairAnchor(paperText, item.anchor);
      if (anchor === item.anchor) return item;
      repairedCount += 1;
      return { ...item, anchor };
    });
    return { ...dim, items };
  });
  return { output: { ...output, dimensions }, repairedCount };
}
