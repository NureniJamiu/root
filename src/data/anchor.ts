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
