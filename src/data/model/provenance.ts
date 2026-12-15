/**
 * Provenance: where a node or edge came from (M0 plan D6, principle 0.1).
 *
 * Required on every node and edge. The union is discriminated on `origin`. M1
 * adds the `extracted` member, which pins an item or card to a passage anchor
 * and records who performed the extraction. The mutators stamp provenance
 * through the constructors below; feature code never builds it by hand.
 *
 * In M0 provenance is asserted by the client. The server checks its shape but
 * cannot verify it (server-side stamping arrives with M5).
 */

import { z } from 'zod';

import { FEATURES } from '../../lib/ai/plans';
import type { AiFeature } from '../../lib/ai/plans';
import { passageAnchorSchema } from '../anchor';
import type { PassageAnchor } from '../anchor';
import { PROVENANCE_MODEL_MAX } from '../limits';

const AI_FEATURES: readonly string[] = FEATURES.filter((f) => f.startsWith('ai.'));

export const aiFeatureSchema = z.custom<AiFeature>(
  (v) => typeof v === 'string' && AI_FEATURES.includes(v),
  { message: 'unknown AI feature' },
);

/** A ruled-out alternative recorded alongside an AI methodology choice (§7b). */
export const aiRationaleAlternativeSchema = z.object({
  option: z.string().min(1).max(300),
  reason: z.string().min(1).max(600),
});

/** Reasoning recorded on an AI-originated item: why this choice and what was ruled out (§7b). */
export const aiRationaleSchema = z.object({
  justification: z.string().min(1).max(1000),
  ruledOut: z.array(aiRationaleAlternativeSchema).max(6),
});

export type AiRationaleAlternative = z.infer<typeof aiRationaleAlternativeSchema>;
export type AiRationale = z.infer<typeof aiRationaleSchema>;

/** What an AI-originated item records about the suggestion it came from. */
export const aiOriginSchema = z.object({
  feature: aiFeatureSchema,
  /** The model label shown to the person when they accepted. */
  model: z.string().min(1).max(PROVENANCE_MODEL_MAX),
  acceptedAt: z.string().datetime(),
  /** Optional reasoning (justification + ruled-out alternatives) carried from the proposal. */
  rationale: aiRationaleSchema.optional(),
});

/**
 * `edited` turns true once the researcher edits something that originated
 * with AI (the 9f ownership rule). It stays false for every other origin.
 */
const edited = z.boolean();

/**
 * Who performed an extraction: the researcher by hand, or an AI feature. When
 * AI, the same `aiOriginSchema` carries the feature id (checked against
 * `FEATURES`), the model label and the acceptance time, so the discriminated
 * union rejects an AI extractor that lacks a value it requires (10.2).
 */
export const extractorSchema = z.discriminatedUnion('by', [
  z.object({ by: z.literal('researcher') }),
  z.object({ by: z.literal('ai'), ai: aiOriginSchema }),
]);

export type Extractor = z.infer<typeof extractorSchema>;

export const provenanceSchema = z.discriminatedUnion('origin', [
  /** Made by the researcher in the app. */
  z.object({ origin: z.literal('researcher'), edited }),
  /** Proposed by an AI feature and accepted by the researcher. */
  z.object({ origin: z.literal('ai'), ai: aiOriginSchema, edited }),
  /** Brought in from outside the app. */
  z.object({ origin: z.literal('import'), edited }),
  /** Saved before provenance was recorded; who made it is not known. */
  z.object({ origin: z.literal('unrecorded'), edited }),
  /**
   * Taken from a Library_Entry: an item or card pinned to the exact passage it
   * came from (M1 plan D for provenance). Carries a required Passage_Anchor and
   * the extractor (the researcher, or an AI feature with its model and
   * acceptance time).
   */
  z.object({
    origin: z.literal('extracted'),
    anchor: passageAnchorSchema,
    extractor: extractorSchema,
    edited,
  }),
]);

export type Provenance = z.infer<typeof provenanceSchema>;
export type ProvenanceOrigin = Provenance['origin'];
export type AiOrigin = z.infer<typeof aiOriginSchema>;

export function researcherProvenance(): Provenance {
  return { origin: 'researcher', edited: false };
}

export function unrecordedProvenance(): Provenance {
  return { origin: 'unrecorded', edited: false };
}

function copyAiOrigin(ai: AiOrigin): AiOrigin {
  if (!ai.rationale) return { ...ai };
  return {
    ...ai,
    rationale: {
      justification: ai.rationale.justification,
      ruledOut: ai.rationale.ruledOut.map((r) => ({ ...r })),
    },
  };
}

export function aiProvenance(ai: AiOrigin): Provenance {
  return { origin: 'ai', ai: copyAiOrigin(ai), edited: false };
}

/** Provenance for an item or card taken from a Library_Entry passage. */
export function extractedProvenance(anchor: PassageAnchor, extractor: Extractor): Provenance {
  const copied: Extractor =
    extractor.by === 'ai' ? { by: 'ai', ai: copyAiOrigin(extractor.ai) } : { by: 'researcher' };
  return { origin: 'extracted', anchor: { ...anchor }, extractor: copied, edited: false };
}

/** The provenance after a researcher edit: AI items (including AI-extracted ones) become `edited`, others are unchanged. */
export function markEdited(p: Provenance): Provenance {
  const isAi = p.origin === 'ai' || (p.origin === 'extracted' && p.extractor.by === 'ai');
  return isAi && !p.edited ? { ...p, edited: true } : p;
}
