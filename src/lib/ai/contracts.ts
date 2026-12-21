/**
 * The shapes that cross the wire for AI features: what the browser sends to
 * `/api/ai/*`, what the models must return, and what the server answers.
 *
 * One Zod schema per shape, shared by both sides so a request the browser
 * builds is exactly what the server validates. React-free and Node-free.
 */

import { z } from 'zod';

import { passageAnchorSchema } from '../../data/anchor';
import type { PassageAnchor } from '../../data/anchor';
import { nodeTypeSchema } from '../../data/schema';
import { NODE_TITLE_MAX } from '../../data/limits';
import type { EnabledNodeTypeId } from '../../data/model/enabled';
import { aiRationaleSchema } from '../../data/model/provenance';
import { relationIdSchema } from '../../data/model/relations';
import type { RelationId } from '../../data/model/relations';
import type { AssessmentSeverity, RuleId } from '../../data/model/rules';
import {
  DIMENSION_REASON_MAX,
  confidenceSchema,
  dimensionIdSchema,
  dimensionStateSchema,
  itemKindSchema,
} from '../evidence-record';
import type {
  DimensionId,
  DimensionState,
  EvidenceItem,
  EvidenceRecord,
} from '../evidence-record';
import type { LibraryEntry, ProjectInclusion } from '../library-store';
import { ANALYSIS_COLUMN_ROLES, POWER_TEST_IDS } from '../analysis-methods';
import type { AnalysisColumnRole, PowerTest } from '../analysis-methods';
import { typesFor } from './vocabulary';
import type { AiModel, AiProvider, KeyedProvider } from './models';
import type { AiFeature, Feature, Plan } from './plans';

/* -------------------------------------------------------------------------- */
/* Canvas context sent with a request                                         */
/* -------------------------------------------------------------------------- */

/** Longest idea notes sent to a model; the rest is cut (images are never sent). */
export const PROMPT_BODY_MAX = 2_000;
export const PROMPT_NODES_MAX = 600;

/**
 * A canvas reduced to what a model needs: no images, positions or styling.
 * Connectors carry what they mean; one sent without a relation (a tab from
 * before typed connectors) reads as `related-to`.
 */
export const promptCanvasSchema = z.object({
  title: z.string().max(200),
  nodes: z
    .array(
      z.object({
        id: z.string().uuid(),
        title: z.string().max(NODE_TITLE_MAX),
        body: z.string().max(PROMPT_BODY_MAX),
        type: nodeTypeSchema,
        fields: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(PROMPT_NODES_MAX),
  edges: z
    .array(z.object({ source: z.string().uuid(), target: z.string().uuid(), relationType: relationIdSchema.optional() }))
    .max(PROMPT_NODES_MAX * 4),
});
export type PromptCanvas = z.infer<typeof promptCanvasSchema>;

/**
 * The types tidy may move a card between. Which features may propose which
 * types comes from the registry (`NodeTypeDefinition.ai`, see `vocabulary.ts`):
 * the problem-framing types come only from captured text (D9).
 */
export const tidyTypeSchema = z.enum(typesFor('ai.tidy'));

/* -------------------------------------------------------------------------- */
/* Requests                                                                   */
/* -------------------------------------------------------------------------- */

export const mapRequestSchema = z.object({
  topic: z.string().trim().min(1).max(500),
  /** What the person already knows or wants to focus on. */
  guidance: z.string().max(1_000).optional(),
});
export type MapRequest = z.infer<typeof mapRequestSchema>;

export const expandRequestSchema = z.object({
  focusId: z.string().uuid(),
  canvas: promptCanvasSchema,
  guidance: z.string().max(500).optional(),
});
export type ExpandRequest = z.infer<typeof expandRequestSchema>;

export const draftRequestSchema = z
  .object({
    rootId: z.string().uuid().optional(),
    nodeIds: z.array(z.string().uuid()).min(1).max(80).optional(),
    canvas: promptCanvasSchema,
    guidance: z.string().max(500).optional(),
  })
  .refine((d) => Boolean(d.rootId || (d.nodeIds && d.nodeIds.length > 0)), {
    message: 'rootId or nodeIds is required',
  });
export type DraftRequest = z.infer<typeof draftRequestSchema>;

export const REWRITE_ACTIONS = ['improve', 'shorten', 'expand', 'continue'] as const;
export type RewriteAction = (typeof REWRITE_ACTIONS)[number];

export const rewriteRequestSchema = z.object({
  action: z.enum(REWRITE_ACTIONS),
  text: z.string().trim().min(1).max(8_000),
  /** Text just before the selection, for tone and continuity. */
  before: z.string().max(2_000).optional(),
  after: z.string().max(2_000).optional(),
  title: z.string().max(200).optional(),
});
export type RewriteRequest = z.infer<typeof rewriteRequestSchema>;

/** One earlier turn of an Ask conversation, so follow-up questions make sense. */
export const askTurnSchema = z.object({
  question: z.string().max(2_000),
  answer: z.string().max(8_000),
});

export const askRequestSchema = z.object({
  projectId: z.string().uuid(),
  question: z.string().trim().min(1).max(2_000),
  /** Earlier turns, oldest first; only the last few are sent to the model. */
  history: z.array(askTurnSchema).max(10).optional(),
});
export type AskRequest = z.infer<typeof askRequestSchema>;

export const reviewRequestSchema = z.object({
  projectId: z.string().uuid(),
});
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const captureRequestSchema = z.object({
  text: z.string().trim().min(1).max(8_000),
  documentTitle: z.string().max(200).optional(),
  /** The canvas, so new ideas fit what is already there and do not repeat it. */
  canvas: promptCanvasSchema,
});
export type CaptureRequest = z.infer<typeof captureRequestSchema>;

export const tidyRequestSchema = z.object({
  canvas: promptCanvasSchema,
});
export type TidyRequest = z.infer<typeof tidyRequestSchema>;

export const researchRequestSchema = z.object({
  /** The question card to research. */
  focusId: z.string().uuid(),
  canvas: promptCanvasSchema,
  guidance: z.string().max(500).optional(),
});
export type ResearchRequest = z.infer<typeof researchRequestSchema>;

/** Extract structured evidence from one Library_Entry's highest Paper_Text version (`ai.extract`). */
export const extractRequestSchema = z.object({
  entryId: z.string().uuid(),
});
export type ExtractRequest = z.infer<typeof extractRequestSchema>;

/** Discover candidate works from the Scholarly_Registry for a project (`ai.discover`). */
export const discoverRequestSchema = z.object({
  projectId: z.string().uuid(),
});
export type DiscoverRequest = z.infer<typeof discoverRequestSchema>;

/** Propose cross-paper observations and optional themes/connectors for a project (`ai.observe`). */
export const observeRequestSchema = z.object({
  projectId: z.string().uuid(),
});
export type ObserveRequest = z.infer<typeof observeRequestSchema>;

export const INTERPRET_FINDINGS_MAX = 10;
export const INTERPRET_COMPARISONS_MAX = 12;
export const INTERPRET_PROPOSALS_MAX = 6;
export const INTERPRET_LIMITATIONS_MAX = 8;

/** Compare researcher findings against accepted Evidence Library passages (`ai.interpret`). */
export const interpretRequestSchema = z.object({
  projectId: z.string().uuid(),
  findingIds: z.array(z.string().uuid()).min(1).max(INTERPRET_FINDINGS_MAX).optional(),
});
export type InterpretRequest = z.infer<typeof interpretRequestSchema>;

export const QUERY_TEXT_MAX = 1000;
export const QUERY_CAUTIONS_MAX = 8;

/** Translate a natural-language dataset question into an inspectable analysis plan (`ai.query`). */
export const queryRequestSchema = z.object({
  projectId: z.string().uuid(),
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  query: z.string().trim().min(1).max(QUERY_TEXT_MAX),
});
export type QueryRequest = z.infer<typeof queryRequestSchema>;

export const queryPlanOutputSchema = z.object({
  technique: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200).optional(),
  columns: z
    .array(
      z.object({
        column: z.string().trim().min(1).max(300),
        role: z.enum(ANALYSIS_COLUMN_ROLES),
        factor: z.string().trim().max(40).optional(),
      }),
    )
    .max(50)
    .default([]),
  alpha: z.number().min(0.001).max(0.2).optional(),
  factors: z.number().int().min(1).max(10).optional(),
  powerTest: z.enum(POWER_TEST_IDS).optional(),
  effectSize: z.number().finite().min(0.01).max(5).optional(),
  targetPower: z.number().finite().min(0.5).max(0.999).optional(),
  rationale: z.string().trim().min(1).max(2_000),
  cautions: z.array(z.string().trim().min(1).max(500)).max(QUERY_CAUTIONS_MAX).default([]),
});
export type QueryPlanOutput = z.infer<typeof queryPlanOutputSchema>;

export interface QueryPlanColumn {
  readonly column: string;
  readonly role: AnalysisColumnRole;
  readonly factor?: string;
}

export interface QueryPlan {
  readonly title: string;
  readonly technique: string;
  readonly techniqueLabel: string | null;
  readonly columns: readonly QueryPlanColumn[];
  readonly alpha: number;
  readonly factors?: number;
  readonly powerTest?: PowerTest;
  readonly effectSize?: number;
  readonly targetPower?: number;
  readonly rationale: string;
  readonly cautions: readonly string[];
}

export const CODE_ROWS_MAX = 120;
export const CODE_PROPOSALS_MAX = 20;

/** Propose span-anchored candidate codes for a transcript dataset version (`ai.code`). */
export const codeRequestSchema = z.object({
  projectId: z.string().uuid(),
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  rowIndexes: z.array(z.number().int().nonnegative()).min(1).max(CODE_ROWS_MAX).optional(),
  guidance: z.string().max(500).optional(),
});
export type CodeRequest = z.infer<typeof codeRequestSchema>;

export const codeOutputSchema = z.object({
  summary: z.string().trim().min(1).max(2_000),
  codes: z
    .array(
      z.object({
        rowIndex: z.number().int().nonnegative(),
        startOffset: z.number().int().nonnegative(),
        endOffset: z.number().int().positive(),
        quote: z.string().min(1).max(5_000),
        label: z.string().trim().min(1).max(200),
        notes: z.string().max(4_000).optional(),
      }),
    )
    .max(CODE_PROPOSALS_MAX),
});
export type CodeOutput = z.infer<typeof codeOutputSchema>;

/** Media transcription (`ai.transcribe`). */
export const TRANSCRIBE_SEGMENTS_MAX = 4_000;

export const transcribeRequestSchema = z.object({
  projectId: z.string().uuid(),
  datasetId: z.string().min(1).max(100),
  guidance: z.string().max(500).optional(),
});
export type TranscribeRequest = z.infer<typeof transcribeRequestSchema>;

export const transcribeOutputSchema = z.object({
  summary: z.string().trim().min(1).max(2_000),
  segments: z
    .array(
      z.object({
        speaker: z.string().trim().min(1).max(120),
        text: z.string().trim().min(1).max(10_000),
        startMs: z.number().finite(),
        endMs: z.number().finite(),
      }),
    )
    .min(1)
    .max(TRANSCRIBE_SEGMENTS_MAX),
});
export type TranscribeOutput = z.infer<typeof transcribeOutputSchema>;

/** Most ideas one walkthrough script covers. */
export const SCRIPT_STEPS_MAX = 80;

export const scriptRequestSchema = z.object({
  canvas: promptCanvasSchema,
  /** The ideas in the order they are presented. */
  steps: z.array(z.string().uuid()).min(1).max(SCRIPT_STEPS_MAX),
  guidance: z.string().max(500).optional(),
});
export type ScriptRequest = z.infer<typeof scriptRequestSchema>;

/** Most images described in one request. */
export const DESCRIBE_IMAGES_MAX = 6;
/** Largest image accepted for description (browsers shrink them first). */
export const DESCRIBE_IMAGE_MAX_CHARS = 1_500_000;

export const describeRequestSchema = z.object({
  /** The idea the images belong to, for context. */
  ideaTitle: z.string().max(NODE_TITLE_MAX).optional(),
  images: z
    .array(
      z.object({
        id: z.string().uuid(),
        dataUrl: z
          .string()
          .max(DESCRIBE_IMAGE_MAX_CHARS)
          .regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/, 'Images must be PNG, JPEG, WebP or GIF.'),
      }),
    )
    .min(1)
    .max(DESCRIBE_IMAGES_MAX),
});
export type DescribeRequest = z.infer<typeof describeRequestSchema>;

/** Features whose suggestions the person accepts or not, for accept rates. */
export const FEEDBACK_FEATURES = ['ai.map', 'ai.expand', 'ai.capture', 'ai.rewrite', 'ai.tidy', 'ai.research'] as const;
export type FeedbackFeature = (typeof FEEDBACK_FEATURES)[number];

export const feedbackRequestSchema = z.object({
  feature: z.enum(FEEDBACK_FEATURES),
  /** Suggestions shown. */
  offered: z.number().int().min(0).max(100),
  /** Suggestions kept. */
  accepted: z.number().int().min(0).max(100),
});
export type FeedbackRequest = z.infer<typeof feedbackRequestSchema>;

export const settingsRequestSchema = z.object({
  modelId: z.string().max(200).nullable(),
});

export const keyRequestSchema = z.object({
  apiKey: z.string().trim().min(8).max(400),
});

/* -------------------------------------------------------------------------- */
/* What the models return                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One suggested idea. `key` is a short local name ("i1") so suggestions can
 * hang from each other; `parent` is another suggestion's key, or null.
 * `relation` is what the connector from its parent (or from the idea being
 * expanded) means, or null for a plain link; the clean-up keeps it only when
 * the validity map allows it between the two types.
 */
export const ideaSuggestionSchema = z.object({
  key: z.string().min(1).max(40),
  title: z.string().min(1),
  body: z.string(),
  type: nodeTypeSchema,
  parent: z.string().nullable(),
  relation: relationIdSchema.nullable(),
  /** For a proposed Source_Card: the Library_Entry it represents (Requirement 18.10). */
  libraryEntryId: z.string().uuid().optional(),
  /** For a proposed Evidence_Relation connector: the Passage_Anchor backing it (Requirement 18.10). */
  anchor: passageAnchorSchema.optional(),
});
export type IdeaSuggestion = z.infer<typeof ideaSuggestionSchema>;

/** What a model returns when it suggests ideas of `types` only. */
export function ideaSuggestionsSchemaFor<T extends EnabledNodeTypeId>(types: readonly [T, ...T[]]) {
  return z.object({
    ideas: z.array(ideaSuggestionSchema.extend({ type: z.enum(types as unknown as [T, ...T[]]) })).min(1),
  });
}

export const ideaSuggestionsSchema = z.object({
  ideas: z.array(ideaSuggestionSchema).min(1),
});
export type IdeaSuggestions = z.infer<typeof ideaSuggestionsSchema>;

/**
 * A drafted document: prose per idea of the branch. Text is Markdown; an idea
 * is cited inline as `[[<idea id>]]`.
 */
export const draftOutputSchema = z.object({
  title: z.string().min(1),
  intro: z.string(),
  sections: z.array(z.object({ ideaId: z.string(), text: z.string() })),
});
export type DraftOutput = z.infer<typeof draftOutputSchema>;

export const CHAPTER_SLOT_IDS = [
  'abstract',
  'introduction',
  'literature-review',
  'methodology',
  'results-discussion',
  'conclusion',
] as const;
export const chapterSlotSchema = z.enum(CHAPTER_SLOT_IDS);

export const draftChapterRequestSchema = z.object({
  projectId: z.string().uuid(),
  slot: chapterSlotSchema,
  reviewStyle: z.enum(['narrative', 'systematic', 'scoping', 'integrative']).optional(),
  guidance: z.string().max(800).optional(),
});
export type DraftChapterRequest = z.infer<typeof draftChapterRequestSchema>;

export const draftChapterOutputSchema = z.object({
  heading: z.string().min(1).max(200),
  subsections: z
    .array(
      z.object({
        title: z.string().min(1).max(200),
        prose: z.string().min(1),
      }),
    )
    .min(1)
    .max(12),
});
export type DraftChapterOutput = z.infer<typeof draftChapterOutputSchema>;

/**
 * What a gap check finds. `refs` name ideas ("I3") and document passages
 * ("D2") from the numbered context the model was given.
 */
export const REVIEW_KINDS = ['unsupported', 'uncited', 'contradiction', 'claim-mismatch', 'gap', 'judgment'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const reviewOutputSchema = z.object({
  issues: z.array(
    z.object({
      kind: z.enum(REVIEW_KINDS),
      refs: z.array(z.string()),
      message: z.string(),
      suggestion: z.string(),
    }),
  ),
});
export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

/** Tidy suggestions as the model writes them, with ideas named by ref ("I3"). */
export const tidyOutputSchema = z.object({
  suggestions: z.array(
    z.object({
      kind: z.enum(['retype', 'retitle', 'connect', 'relate']),
      ref: z.string(),
      /** retype: the better type. */
      type: tidyTypeSchema.nullable(),
      /** retitle: the better title. */
      title: z.string().nullable(),
      /** connect, relate: the other idea (ref is the one the connector leads from). */
      to: z.string().nullable(),
      /** connect: what the new connector means, or null. relate: the meaning for a plain connector. */
      relation: relationIdSchema.nullable(),
      reason: z.string(),
    }),
  ),
});
export type TidyOutput = z.infer<typeof tidyOutputSchema>;

/** The searches a research run plans before it looks anything up. */
export const researchPlanSchema = z.object({
  queries: z.array(z.string()),
});

/** Findings written from what the searches found; `sources` are refs ("S2"). */
export const researchOutputSchema = z.object({
  findings: z.array(
    z.object({
      title: z.string(),
      summary: z.string(),
      /** finding: backed by sources. question: something the sources leave open. */
      type: z.enum(['finding', 'question']),
      sources: z.array(z.string()),
    }),
  ),
});
export type ResearchOutput = z.infer<typeof researchOutputSchema>;

/** Speaker notes as the model writes them, with ideas named by ref ("I3"). */
export const scriptOutputSchema = z.object({
  opening: z.string(),
  steps: z.array(z.object({ ref: z.string(), note: z.string() })),
  closing: z.string(),
});

/** What each image shows, by ref ("P1"). */
export const describeOutputSchema = z.object({
  images: z.array(z.object({ ref: z.string(), caption: z.string(), text: z.string() })),
});

/**
 * Passage_Anchor slice proposed by `ai.extract`. `libraryEntryId` is omitted
 * because extraction runs on exactly one Library_Entry per request and draws
 * every anchor from that entry's Paper_Text (Requirement 11.13).
 */
export const extractAnchorSchema = passageAnchorSchema.omit({ libraryEntryId: true });
export type ExtractAnchor = z.infer<typeof extractAnchorSchema>;

/** One Evidence_Item proposed by `ai.extract` (Requirements 11.1, 11.5). */
export const extractItemSchema = z.object({
  /** Optional local key (e.g. "s1") so interpretation items in the same run can name this item in `derivesFrom`. */
  key: z.string().trim().min(1).max(40).optional(),
  text: z.string().trim().min(1),
  itemKind: itemKindSchema,
  confidence: confidenceSchema,
  /** Only meaningful for the `variables` Dimension. */
  variableRole: z.string().trim().min(1).max(200).optional(),
  /** For an `interpretation` item: ids or local keys of the `stated` items it derives from. */
  derivesFrom: z.array(z.string().trim().min(1)).optional(),
  anchor: extractAnchorSchema,
});
export type ExtractItem = z.infer<typeof extractItemSchema>;

/** Per-dimension result proposed by `ai.extract` (Requirements 11.1, 11.4, 11.5). */
export const extractDimensionOutputSchema = z.object({
  dimensionId: dimensionIdSchema,
  state: dimensionStateSchema.optional(),
  reason: z.string().max(DIMENSION_REASON_MAX).optional(),
  items: z.array(extractItemSchema).optional(),
});
export type ExtractDimensionOutput = z.infer<typeof extractDimensionOutputSchema>;

/** Structured output of `ai.extract`: per-dimension states and anchored items. */
export const extractOutputSchema = z.object({
  dimensions: z.array(extractDimensionOutputSchema),
});
export type ExtractOutput = z.infer<typeof extractOutputSchema>;

/** Most works `ai.discover` may propose in one request (Requirement 15.1). */
export const DISCOVER_WORKS_MAX = 10;
/** Maximum length of the plain-text reason recorded with a discovered work (Requirement 15.2). */
export const DISCOVER_REASON_MAX = 500;

/**
 * One work proposed by `ai.discover`, referencing a numbered result ("W1")
 * from the Scholarly_Registry response for this request, with a plain-text
 * reason (≤500 chars) naming at least one project card used in the query
 * (Requirements 15.2, 15.3).
 */
export const discoverProposalSchema = z.object({
  /** Ref to a work from the Scholarly_Registry response (e.g. "W1"). */
  ref: z.string().trim().min(1).max(40),
  /** Plain-text reason (≤500 chars) naming at least one topic/problem/objective/research-question card used. */
  reason: z.string().trim().min(1).max(DISCOVER_REASON_MAX),
  /** Optional refs to the project cards ("I1", …) used to justify this work. */
  cardRefs: z.array(z.string().trim().min(1).max(40)).optional(),
});
export type DiscoverProposal = z.infer<typeof discoverProposalSchema>;

/** Structured output of `ai.discover`: up to 10 proposed works from the registry response. */
export const discoverOutputSchema = z.object({
  works: z.array(discoverProposalSchema).max(DISCOVER_WORKS_MAX),
});
export type DiscoverOutput = z.infer<typeof discoverOutputSchema>;

/** One optional Theme_Card proposed by `ai.observe` (Requirement 17.7). */
export const observeThemeProposalSchema = z.object({
  /** Local key (e.g. "t1") so proposed connectors in the same observation can target this theme. */
  key: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(NODE_TITLE_MAX),
  body: z.string().max(PROMPT_BODY_MAX).optional(),
});
export type ObserveThemeProposal = z.infer<typeof observeThemeProposalSchema>;

/**
 * One optional connector proposed by `ai.observe` (Requirement 17.7).
 * Endpoints may name an existing canvas card (id/ref) or a proposed theme's `key`.
 */
export const observeConnectorProposalSchema = z.object({
  source: z.string().trim().min(1).max(80),
  target: z.string().trim().min(1).max(80),
  relation: relationIdSchema.nullable().optional(),
  /** Passage_Anchor backing an Evidence_Relation connector, when applicable. */
  anchor: passageAnchorSchema.optional(),
});
export type ObserveConnectorProposal = z.infer<typeof observeConnectorProposalSchema>;

/**
 * One AI Observation proposed by `ai.observe`: observation text, at least one
 * cited Passage_Anchor, and optional Theme_Card / connector proposals
 * (Requirements 17.5, 17.7).
 */
export const observeItemSchema = z.object({
  title: z.string().trim().min(1).max(NODE_TITLE_MAX),
  text: z.string().trim().min(1).max(PROMPT_BODY_MAX),
  citedAnchors: z.array(passageAnchorSchema).min(1),
  themes: z.array(observeThemeProposalSchema).optional(),
  connectors: z.array(observeConnectorProposalSchema).optional(),
});
export type ObserveItem = z.infer<typeof observeItemSchema>;

/** Structured output of `ai.observe`. */
export const observeOutputSchema = z.object({
  observations: z.array(observeItemSchema),
});
export type ObserveOutput = z.infer<typeof observeOutputSchema>;

/** One literature comparison proposed by `ai.interpret` (M3 §8c). */
export const interpretComparisonSchema = z.object({
  key: z.string().trim().min(1).max(40),
  findingId: z.string().uuid(),
  relation: z.enum(['consistent-with', 'conflicts-with']),
  /** Existing canvas `source` or extracted `finding` card id, when already placed. */
  targetNodeId: z.string().uuid().optional(),
  libraryEntryId: z.string().uuid(),
  citedAnchor: passageAnchorSchema,
  explanation: z.string().trim().min(1).max(600),
});
export type InterpretComparison = z.infer<typeof interpretComparisonSchema>;

/** One candidate `Interpretation` card proposed by `ai.interpret` (M3 §8c, §6c-B). */
export const interpretProposalSchema = z.object({
  key: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(NODE_TITLE_MAX),
  body: z.string().trim().min(1).max(PROMPT_BODY_MAX),
  derivedFromFindingIds: z.array(z.string().uuid()).min(1),
  citedAnchors: z.array(passageAnchorSchema),
  rationale: aiRationaleSchema,
});
export type InterpretProposal = z.infer<typeof interpretProposalSchema>;

/** Structured output of `ai.interpret`. */
export const interpretOutputSchema = z.object({
  summary: z.string().trim().min(1).max(2_000),
  limitations: z.array(z.string().trim().min(1).max(400)).max(INTERPRET_LIMITATIONS_MAX),
  comparisons: z.array(interpretComparisonSchema).max(INTERPRET_COMPARISONS_MAX),
  interpretations: z.array(interpretProposalSchema).max(INTERPRET_PROPOSALS_MAX),
});
export type InterpretOutput = z.infer<typeof interpretOutputSchema>;

/* -------------------------------------------------------------------------- */
/* Responses                                                                  */
/* -------------------------------------------------------------------------- */

/** Usage left this month, returned with every AI answer. */
export interface AiAllowance {
  readonly used: number;
  readonly limit: number;
  /** ISO time the count starts again. */
  readonly resetsAt: string;
}

export interface AiResultMeta {
  readonly model: { readonly id: string; readonly label: string };
  readonly allowance: AiAllowance;
  /** The call ran on the person's own key and was not counted. */
  readonly ownKey: boolean;
}

export interface QueryPlanResponse extends AiResultMeta {
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly datasetTitle: string;
  readonly query: string;
  readonly plan: QueryPlan;
  readonly gate: { readonly ok: boolean; readonly reasons: readonly string[] };
}

export interface SuggestionsResponse extends AiResultMeta {
  readonly ideas: IdeaSuggestion[];
}

export interface ResearchResponse extends SuggestionsResponse {
  /** What was searched for. */
  readonly queries: string[];
  /** Sources the findings were written from. */
  readonly sourcesRead: number;
  /** Where it looked, for people ("Wikipedia", "OpenAlex", "the web"). */
  readonly searched: string[];
}

/** Speaker notes for a walkthrough: an opening, a note per idea, a closing. */
export interface SpeakerScript {
  readonly opening: string;
  readonly steps: Array<{ readonly ideaId: string; readonly note: string }>;
  readonly closing: string;
}

export interface ScriptResponse extends AiResultMeta {
  readonly script: SpeakerScript;
}

export interface ImageDescription {
  readonly imageId: string;
  readonly caption: string;
  readonly text: string;
}

export interface DescribeResponse extends AiResultMeta {
  readonly descriptions: ImageDescription[];
}

export interface DraftResponse extends AiResultMeta {
  readonly draft: DraftOutput;
}

export interface DraftChapterResponse extends AiResultMeta {
  readonly projectId: string;
  readonly slot: (typeof CHAPTER_SLOT_IDS)[number];
  readonly chapter: DraftChapterOutput;
  readonly includedNodeIds: readonly string[];
  readonly includedLibraryEntryIds: readonly string[];
  readonly activeWarnings: readonly string[];
  readonly systematicScreeningMissing: boolean;
  readonly empiricalFindingsPending: boolean;
}

/** Something an answer or a finding points at: an idea, a document passage, or an anchored library passage. */
export type AiSource =
  | { readonly kind: 'idea'; readonly ideaId: string }
  | { readonly kind: 'doc'; readonly documentId: string; readonly blockId: string | null }
  | { readonly kind: 'anchor'; readonly anchor: PassageAnchor };

export interface ReviewIssue {
  readonly kind: ReviewKind;
  readonly severity?: AssessmentSeverity;
  readonly message: string;
  readonly suggestion: string;
  readonly sources: AiSource[];
  /** Set when Root's own rules found the issue rather than the model: which rule, and its version. */
  readonly ruleId?: RuleId;
  readonly ruleVersion?: number;
}

export interface ReviewResponse extends AiResultMeta {
  readonly issues: ReviewIssue[];
}

export type TidySuggestion =
  | { readonly kind: 'retype'; readonly ideaId: string; readonly type: z.infer<typeof tidyTypeSchema>; readonly reason: string }
  | { readonly kind: 'retitle'; readonly ideaId: string; readonly title: string; readonly reason: string }
  /** A new connector; `relation` null makes it a plain `related-to` link. */
  | {
      readonly kind: 'connect';
      readonly sourceId: string;
      readonly targetId: string;
      readonly relation: RelationId | null;
      readonly reason: string;
    }
  /** Give the `related-to` connector between two ideas a meaning. */
  | {
      readonly kind: 'relate';
      readonly sourceId: string;
      readonly targetId: string;
      readonly relation: RelationId;
      readonly reason: string;
    };

export interface TidyResponse extends AiResultMeta {
  readonly suggestions: TidySuggestion[];
}

export interface ExtractResponse extends AiResultMeta {
  readonly entryId: string;
  readonly record: EvidenceRecord;
  readonly addedItems: readonly EvidenceItem[];
  readonly updatedDimensions: readonly {
    readonly dimensionId: DimensionId;
    readonly state: Exclude<DimensionState, 'pending'>;
    readonly reason?: string;
  }[];
  readonly discardedCount: number;
  /** Discarded proposals counted by reason (e.g. `anchor-invalid`, `duplicate`). */
  readonly discardedByReason?: Readonly<Record<string, number>>;
}

/** One candidate work linked or created by `ai.discover` (Requirement 15). */
export interface DiscoveredCandidate {
  readonly inclusion: ProjectInclusion;
  readonly entry: LibraryEntry;
  /** True when linked to an existing Library_Entry by Normalised_DOI; false when a new metadata-only entry was created. */
  readonly linkedExisting: boolean;
}

export interface DiscoverResponse extends AiResultMeta {
  readonly projectId: string;
  readonly candidates: readonly DiscoveredCandidate[];
  readonly queries: readonly string[];
  /** Number of proposed works skipped because they already have an inclusion in this project. */
  readonly skippedCount: number;
  /** Number of model proposals discarded because they were not in the Scholarly_Registry response. */
  readonly discardedCount: number;
}

export interface ObserveResponse extends AiResultMeta {
  readonly projectId: string;
  readonly observations: readonly ObserveItem[];
}

export interface CodeResponse extends AiResultMeta {
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly summary: string;
  readonly codes: readonly import('../qualitative-store').QualitativeCode[];
  readonly discardedCount: number;
  readonly codedRows: number;
  readonly totalRows: number;
}

export interface TranscribeResponse extends AiResultMeta {
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly summary: string;
  readonly segments: readonly import('./transcribe').TranscribeSegment[];
  readonly discardedCount: number;
  readonly rows: number;
  readonly durationMs: number;
}

export interface InterpretResponse extends AiResultMeta {
  readonly projectId: string;
  readonly findingIds: readonly string[];
  readonly summary: string;
  readonly limitations: readonly string[];
  readonly comparisons: readonly InterpretComparison[];
  readonly interpretations: readonly InterpretProposal[];
  readonly discardedCount: number;
}

/* -------------------------------------------------------------------------- */
/* Methodology intake, candidate subgraph & issue explanation (`ai.methodology`) */
/* -------------------------------------------------------------------------- */

export const METHODOLOGY_GOALS = [
  'explore-experiences',
  'measure-relationships',
  'evaluate-intervention',
  'mixed-inquiry',
] as const;
export type MethodologyGoal = (typeof METHODOLOGY_GOALS)[number];

export const METHODOLOGY_DATA_KINDS = ['numbers', 'words-observations', 'both'] as const;
export type MethodologyDataKind = (typeof METHODOLOGY_DATA_KINDS)[number];

export const methodologyIntakeSchema = z.object({
  goal: z.enum(METHODOLOGY_GOALS),
  dataKind: z.enum(METHODOLOGY_DATA_KINDS),
  constraints: z.string().max(500).optional(),
});
export type MethodologyIntake = z.infer<typeof methodologyIntakeSchema>;

export const methodologyRequestSchema = z.object({
  intake: methodologyIntakeSchema,
  canvas: promptCanvasSchema,
});
export type MethodologyRequest = z.infer<typeof methodologyRequestSchema>;

export const methodologyNodeTypeSchema = z.enum(typesFor('ai.methodology'));
export type MethodologyNodeTypeId = z.infer<typeof methodologyNodeTypeSchema>;

export const methodologyCandidateNodeSchema = z.object({
  key: z.string().trim().min(1).max(40),
  type: methodologyNodeTypeSchema,
  title: z.string().trim().min(1).max(NODE_TITLE_MAX),
  body: z.string().max(1_500),
  fields: z.record(z.string(), z.unknown()),
  rationale: aiRationaleSchema,
});
export type MethodologyCandidateNode = z.infer<typeof methodologyCandidateNodeSchema>;

export const methodologyCandidateEdgeSchema = z.object({
  /** Candidate node `key` or existing canvas node UUID. */
  from: z.string().trim().min(1).max(64),
  /** Candidate node `key` or existing canvas node UUID. */
  to: z.string().trim().min(1).max(64),
  relationType: relationIdSchema,
});
export type MethodologyCandidateEdge = z.infer<typeof methodologyCandidateEdgeSchema>;

export interface MethodologyResponse extends AiResultMeta {
  readonly summary: string;
  readonly nodes: readonly MethodologyCandidateNode[];
  readonly edges: readonly MethodologyCandidateEdge[];
  /** True when the candidate subgraph passed the deterministic rule engine with zero methodology violations. */
  readonly selfChecked: boolean;
  /** Number of repair/sanitization steps applied before returning. */
  readonly repairedCount: number;
}

export const methodologyExplainRequestSchema = z.object({
  nodeId: z.string().uuid(),
  ruleId: z.string().trim().min(1).max(80),
  hint: z.string().max(600),
  canvas: promptCanvasSchema,
});
export type MethodologyExplainRequest = z.infer<typeof methodologyExplainRequestSchema>;

export interface MethodologyAlternative {
  readonly label: string;
  readonly reason: string;
  readonly patch?: {
    readonly nodeId: string;
    readonly type?: EnabledNodeTypeId;
    readonly fields?: Readonly<Record<string, unknown>>;
  };
}

export interface MethodologyExplainResponse extends AiResultMeta {
  readonly explanation: string;
  readonly alternatives: readonly MethodologyAlternative[];
}

/** How often suggestions were kept this month, per feature. */
export interface AcceptRate {
  readonly feature: FeedbackFeature;
  readonly offered: number;
  readonly accepted: number;
}

export interface AiModelOption extends AiModel {
  /** A key exists for its provider (the app's or the person's). */
  readonly available: boolean;
  /** The plan does not allow it (premium on the app's keys). */
  readonly locked: boolean;
}

export interface AiConfig {
  /** At least one model can be used right now. */
  readonly enabled: boolean;
  readonly plan: Plan;
  readonly planLabel: string;
  readonly features: Feature[];
  readonly allowance: AiAllowance;
  readonly models: AiModelOption[];
  /** The person's pick in settings, or null for the app default. */
  readonly selectedModelId: string | null;
  /** What actually runs for fast work (map, expand, rewrite) and for drafting. */
  readonly activeModels: { readonly fast: string | null; readonly smart: string | null };
  /** Providers the person added their own key for, with its last four characters. */
  readonly keys: Array<{ readonly provider: KeyedProvider; readonly last4: string }>;
  /** Providers the app itself has a key for. */
  readonly appProviders: AiProvider[];
  /** Suggestions kept this month, per feature. */
  readonly acceptRates: AcceptRate[];
  /** Ask can search by meaning (an embedding model and key exist), not only by words. */
  readonly semanticSearch: boolean;
  /** Where research looks things up ("Wikipedia", "OpenAlex", "the web"); empty when it is off. */
  readonly researchSources: string[];
}

/** One model checked by `POST /api/ai/test`. */
export interface AiTestResult {
  readonly role: 'fast' | 'smart';
  readonly modelId: string | null;
  readonly label: string | null;
  readonly ok: boolean;
  /** What the model answered, or why it failed, in words for the person. */
  readonly message: string;
  readonly ms: number;
}

/** The error codes `/api/ai` answers with, so the browser can explain them. */
export type AiErrorCode =
  | 'invalid'
  | 'upgrade'
  | 'quota'
  | 'rate-limit'
  | 'no-model'
  | 'provider'
  | 'bad-output';

export interface AiErrorBody {
  readonly error: string;
  readonly code: AiErrorCode;
  readonly feature?: AiFeature | 'models.premium';
}
