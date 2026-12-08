/**
 * A Passage_Anchor pins an idea to an exact span of a library entry's
 * Paper_Text: which entry and processed version, the page it sits on, the
 * character offsets into the full text, and a copy of the quoted passage.
 *
 * This module defines the anchor's shape only. Resolving an anchor against a
 * Paper_Text (checking the offsets line up and the quote still matches) is a
 * rule added later; the schema here validates structure alone, so an anchor
 * naming a deleted entry or version still parses (Requirement 10.14).
 */

import { z } from 'zod';

import { SOURCE_QUOTE_MAX } from './limits';

/** Shape of a passage anchor: where in a library entry's text an idea comes from. */
export const passageAnchorSchema = z.object({
  /** The Library_Entry the passage is drawn from. */
  libraryEntryId: z.string().uuid(),
  /** The Paper_Text version the offsets refer to. */
  version: z.number().int().positive(),
  /** The 1-based page the passage sits on. */
  page: z.number().int().positive(),
  /** Character offset of the passage start into the full text (inclusive). */
  start: z.number().int().nonnegative(),
  /** Character offset of the passage end into the full text (exclusive). */
  end: z.number().int().positive(),
  /** A copy of the quoted passage, used to detect text drift on resolution. */
  quote: z.string().max(SOURCE_QUOTE_MAX),
});

/** A passage anchor pinning an idea to a span of a library entry's Paper_Text. */
export type PassageAnchor = z.infer<typeof passageAnchorSchema>;

/**
 * The slice of a Paper_Text block `resolveAnchor` needs: the 1-based page the
 * block sits on and its `[start, end)` character offsets into the full text.
 * Structural, so a caller can pass a stored `PaperTextVersion` block or any
 * compatible shape without `src/data` depending on the server-side store.
 */
export interface AnchorBlock {
  /** 1-based page number. */
  readonly page: number;
  /** Character offset of the block's start into the full text (inclusive). */
  readonly start: number;
  /** Character offset of the block's end into the full text (exclusive). */
  readonly end: number;
}

/**
 * The slice of a Paper_Text version `resolveAnchor` resolves an anchor against:
 * the full text, its character length and the ordered blocks. A plain structural
 * type (not the store's `PaperTextVersion`) keeps this module free of a
 * server-only dependency while accepting one directly.
 */
export interface ResolvableText {
  /** The concatenated full text the anchor's offsets index into. */
  readonly fullText: string;
  /** The character length of `fullText`. */
  readonly length: number;
  /** Blocks in reading order, each with a page and `[start, end)` offsets. */
  readonly blocks: readonly AnchorBlock[];
}

/** Why an anchor failed to resolve against a Paper_Text (Requirement 10.6). */
export type AnchorFailure =
  /** `start < 0`, `start >= end`, or `end` past the text length. */
  | 'out-of-range'
  /** The text between the offsets no longer equals the quoted passage. */
  | 'quote-mismatch'
  /** The anchor's page differs from the page of the block holding `start`. */
  | 'page-mismatch';

/** The outcome of resolving a Passage_Anchor against a Paper_Text version. */
export type AnchorResolution =
  /** The anchor resolves; `text` is the current slice (equal to the quote). */
  | { readonly resolved: true; readonly text: string }
  /** The anchor no longer resolves; `reason` says which condition failed. */
  | { readonly resolved: false; readonly reason: AnchorFailure };

/**
 * Resolve a Passage_Anchor against a Paper_Text version (the anchor-resolution
 * invariant, Requirements 10.5 and 10.6). The anchor resolves when, and only
 * when, every one of these holds for the given text:
 *
 * - `start >= 0`,
 * - `start < end`,
 * - `end <= length`,
 * - `fullText.slice(start, end)` equals the anchor's `quote` character for
 *   character (an exact match, not a tolerant one), and
 * - the anchor's `page` equals the page of the block that contains `start`
 *   (the block whose `[start, end)` covers the offset).
 *
 * On success it returns the current text slice; on failure it returns a typed
 * reason so the caller can show the "passage does not match the paper text"
 * message. Pure: it reads only its arguments and never mutates them. A dangling
 * anchor (entry or version gone) is the caller's concern — this resolves an
 * anchor against a Paper_Text it is already given.
 */
export function resolveAnchor(paperText: ResolvableText, anchor: PassageAnchor): AnchorResolution {
  const { start, end, quote, page } = anchor;

  // Offsets must name a non-empty span that lies within the full text.
  if (start < 0 || start >= end || end > paperText.length) {
    return { resolved: false, reason: 'out-of-range' };
  }

  // The current text between the offsets must still equal the stored quote
  // exactly — any drift (even one character) is a mismatch.
  const text = paperText.fullText.slice(start, end);
  if (text !== quote) {
    return { resolved: false, reason: 'quote-mismatch' };
  }

  // The anchor's page must match the page of the block covering `start`. A
  // block covers `start` when `block.start <= start < block.end`.
  const container = paperText.blocks.find((block) => block.start <= start && start < block.end);
  if (!container || container.page !== page) {
    return { resolved: false, reason: 'page-mismatch' };
  }

  return { resolved: true, text };
}
