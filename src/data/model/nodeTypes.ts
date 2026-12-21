/**
 * The node-type registry: the single source of truth for what kinds of idea a
 * canvas can hold (M0 plan D2, D3).
 *
 * One entry per type. Everything else (the type enum, per-type `fields`
 * validation, the type picker, card labels and styles, the AI types guide)
 * derives from these entries, so adding a type means adding one entry and its
 * field schema here.
 *
 * Every per-type field is optional: unset means "not yet specified", never a
 * default value. The four general types keep the ids they had before M0
 * (D1), so old canvases migrate as an identity mapping.
 */

import { z } from 'zod';

import type { AiFeature } from '../../lib/ai/plans';
import type { StageId } from './stages';

/** Type families, in the order a picker lists them. */
export const NODE_FAMILIES = {
  general: { label: 'General' },
  framing: { label: 'Problem framing' },
  evidence: { label: 'Evidence' },
  methodology: { label: 'Methodology' },
} as const satisfies Record<string, { readonly label: string }>;

export type NodeFamilyId = keyof typeof NODE_FAMILIES;

export interface NodeTypeDefinition {
  readonly id: string;
  /** Shown on the card and in the type picker. */
  readonly label: string;
  readonly family: NodeFamilyId;
  /** The stages of the research journey this type belongs to. */
  readonly stages: readonly StageId[];
  /** The type's own fields, stored in `node.fields`. Every key optional. */
  readonly fields: z.AnyZodObject;
  /** One line describing the type, used to build AI prompts. */
  readonly aiGuide: string;
  /** The AI features that may propose an idea of this type. */
  readonly ai: readonly AiFeature[];
}

/** AI features that propose general ideas today. */
const GENERAL_AI: readonly AiFeature[] = ['ai.map', 'ai.expand', 'ai.capture', 'ai.tidy'];

/** Problem-framing types come only from captured text, as ghost cards (D9). */
const FRAMING_AI: readonly AiFeature[] = ['ai.capture'];

/** Methodology types are proposed by `ai.methodology` (M2 §7b). */
const METHODOLOGY_AI: readonly AiFeature[] = ['ai.methodology'];

const noFields = z.object({});

export const NODE_TYPES = {
  /* ----- General (the four pre-M0 types, ids unchanged) ------------------ */
  topic: {
    id: 'topic',
    label: 'Topic',
    family: 'general',
    stages: ['topic'],
    fields: noFields,
    aiGuide: 'a subject or theme that organises other ideas',
    ai: GENERAL_AI,
  },
  question: {
    id: 'question',
    label: 'Question',
    family: 'general',
    stages: ['topic', 'literature'],
    fields: noFields,
    aiGuide: 'an open question worth investigating',
    ai: [...GENERAL_AI, 'ai.research'],
  },
  finding: {
    id: 'finding',
    label: 'Finding',
    family: 'general',
    stages: ['literature', 'data', 'interpretation'],
    // Keeps the node-level `source` citation; M7 adds optional traceability
    // pointers back to the dataset version, analysis result or qualitative theme
    // an empirical finding was promoted from.
    fields: z.object({
      datasetId: z.string().uuid().optional(),
      datasetVersionNumber: z.number().int().positive().optional(),
      dataSha256: z.string().min(1).max(128).optional(),
      analysisResultId: z.string().uuid().optional(),
      qualitativeThemeId: z.string().uuid().optional(),
    }),
    aiGuide: 'something learned, observed or supported by evidence',
    ai: [...GENERAL_AI, 'ai.research'],
  },
  conclusion: {
    id: 'conclusion',
    label: 'Conclusion',
    family: 'general',
    stages: ['interpretation'],
    fields: noFields,
    aiGuide: 'a judgement drawn from findings',
    ai: GENERAL_AI,
  },

  /* ----- Problem framing ------------------------------------------------- */
  problem: {
    id: 'problem',
    label: 'Problem statement',
    family: 'framing',
    stages: ['problem'],
    fields: noFields,
    aiGuide: 'the gap, difficulty or need the research responds to',
    ai: FRAMING_AI,
  },
  objective: {
    id: 'objective',
    label: 'Objective',
    family: 'framing',
    stages: ['problem'],
    fields: z.object({
      scope: z.enum(['general', 'specific']).optional(),
    }),
    aiGuide: 'what the research sets out to achieve, either the general aim or a specific objective',
    ai: FRAMING_AI,
  },
  'research-question': {
    id: 'research-question',
    label: 'Research question',
    family: 'framing',
    stages: ['problem'],
    fields: noFields,
    aiGuide: 'a formal question the study is designed to answer',
    ai: FRAMING_AI,
  },
  hypothesis: {
    id: 'hypothesis',
    label: 'Hypothesis',
    family: 'framing',
    stages: ['problem'],
    fields: z.object({
      form: z.enum(['null', 'alternative']).optional(),
      direction: z.enum(['directional', 'non-directional']).optional(),
    }),
    aiGuide: 'a testable prediction about how variables relate',
    ai: FRAMING_AI,
  },
  variable: {
    id: 'variable',
    label: 'Variable',
    family: 'framing',
    stages: ['problem', 'methodology'],
    fields: z.object({
      role: z.enum(['independent', 'dependent', 'control', 'moderator', 'mediator', 'other']).optional(),
      // Included now because M2's analysis-compatibility rules depend on it.
      measurementLevel: z.enum(['nominal', 'ordinal', 'interval', 'ratio']).optional(),
      // Optional manipulation levels or operational categories (M2 §7a).
      levels: z.string().min(1).max(300).optional(),
    }),
    aiGuide: 'a characteristic the study measures, manipulates or controls',
    ai: FRAMING_AI,
  },

  /* ----- Evidence (M1) --------------------------------------------------- */
  source: {
    id: 'source',
    label: 'Source',
    family: 'evidence',
    stages: ['literature'],
    // Points at the Library_Entry the card stands for; unset until linked.
    fields: z.object({
      libraryEntryId: z.string().uuid().optional(),
    }),
    aiGuide: 'a scholarly work from the library that evidence is drawn from',
    ai: [],
  },
  theme: {
    id: 'theme',
    label: 'Theme',
    family: 'evidence',
    stages: ['literature', 'framework'],
    fields: noFields,
    aiGuide: 'a recurring pattern or idea observed across the evidence',
    ai: ['ai.observe'],
  },
  interpretation: {
    id: 'interpretation',
    label: 'Interpretation',
    family: 'evidence',
    stages: ['literature', 'interpretation'],
    fields: noFields,
    aiGuide: 'a reading of what findings mean, derived from the findings it rests on',
    ai: ['ai.interpret'],
  },

  /* ----- Methodology & experimental design (M2) -------------------------- */
  approach: {
    id: 'approach',
    label: 'Research approach',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      paradigm: z.enum(['quantitative', 'qualitative', 'mixed']).optional(),
    }),
    aiGuide: 'the overall inquiry paradigm (quantitative, qualitative or mixed)',
    ai: METHODOLOGY_AI,
  },
  design: {
    id: 'design',
    label: 'Research design',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      category: z
        .enum([
          'experimental',
          'quasi-experimental',
          'correlational',
          'descriptive',
          'survey',
          'case-study',
          'phenomenological',
          'grounded-theory',
          'ethnographic',
          'mixed-sequential',
          'mixed-concurrent',
          'other',
        ])
        .optional(),
    }),
    aiGuide: 'the methodological blueprint structuring data collection and comparison',
    ai: METHODOLOGY_AI,
  },
  population: {
    id: 'population',
    label: 'Target population',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      unit: z.enum(['individuals', 'organizations', 'artifacts', 'events', 'other']).optional(),
    }),
    aiGuide: 'the broader group, entities or artifacts the study generalises or speaks to',
    ai: METHODOLOGY_AI,
  },
  sample: {
    id: 'sample',
    label: 'Sample & strategy',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      strategy: z
        .enum([
          'probability-simple',
          'probability-stratified',
          'probability-cluster',
          'non-probability-purposive',
          'non-probability-convenience',
          'non-probability-snowball',
          'census',
          'other',
        ])
        .optional(),
      targetSize: z.string().min(1).max(120).optional(),
    }),
    aiGuide: 'who or what is selected from the population, the sampling strategy, and target size',
    ai: METHODOLOGY_AI,
  },
  instrument: {
    id: 'instrument',
    label: 'Instrument',
    family: 'methodology',
    stages: ['methodology', 'data'],
    fields: z.object({
      kind: z
        .enum([
          'questionnaire',
          'interview-guide',
          'observation-checklist',
          'rubric',
          'apparatus-protocol',
          'test-battery',
          'other',
        ])
        .optional(),
    }),
    aiGuide: 'a tool used to gather data, such as a questionnaire, interview guide or apparatus protocol',
    ai: METHODOLOGY_AI,
  },
  'instrument-item': {
    id: 'instrument-item',
    label: 'Instrument item',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      responseFormat: z
        .enum(['likert', 'multiple-choice', 'numeric', 'open-ended', 'binary', 'observation-rating'])
        .optional(),
      scalePoints: z.enum(['4', '5', '7', '10', 'other']).optional(),
      options: z.array(z.string().min(1).max(200)).max(20).optional(),
      required: z.boolean().optional(),
      validationMin: z.number().finite().optional(),
      validationMax: z.number().finite().optional(),
      maxLength: z.number().int().min(1).max(10000).optional(),
    }),
    aiGuide: 'a single question, prompt or measurement item inside an instrument, traceable to an objective or variable',
    ai: METHODOLOGY_AI,
  },
  procedure: {
    id: 'procedure',
    label: 'Data collection procedure',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      mode: z
        .enum([
          'self-administered',
          'interviewer-administered',
          'observation',
          'archival',
          'lab-measurement',
          'other',
        ])
        .optional(),
    }),
    aiGuide: 'how data collection is operationalised and administered step by step',
    ai: METHODOLOGY_AI,
  },
  'analysis-technique': {
    id: 'analysis-technique',
    label: 'Analysis technique',
    family: 'methodology',
    stages: ['methodology', 'data'],
    fields: z.object({
      family: z
        .enum([
          'descriptive',
          'parametric-comparison',
          'non-parametric-comparison',
          'correlation-pearson',
          'correlation-spearman',
          'regression',
          'advanced-modeling',
          'factor-analysis',
          'anova',
          'chi-square',
          'thematic-coding',
          'content-analysis',
          'grounded-coding',
          'discourse-analysis',
          'other',
        ])
        .optional(),
    }),
    aiGuide: 'a statistical or qualitative analytical technique applied to answer questions or test hypotheses',
    ai: METHODOLOGY_AI,
  },
  'validity-check': {
    id: 'validity-check',
    label: 'Validity & trustworthiness',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      aspect: z
        .enum([
          'internal',
          'external',
          'construct',
          'reliability',
          'credibility',
          'transferability',
          'dependability',
          'confirmability',
        ])
        .optional(),
    }),
    aiGuide: 'a safeguard or check addressing validity, reliability or qualitative trustworthiness threats',
    ai: METHODOLOGY_AI,
  },
  ethics: {
    id: 'ethics',
    label: 'Ethical consideration',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      aspect: z
        .enum(['consent', 'anonymity', 'risk-mitigation', 'data-stewardship', 'irb-approval', 'other'])
        .optional(),
    }),
    aiGuide: 'an ethical safeguard, approval requirement or data-stewardship plan',
    ai: METHODOLOGY_AI,
  },
  treatment: {
    id: 'treatment',
    label: 'Treatment / condition',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      kind: z.enum(['experimental', 'control', 'placebo', 'waitlist']).optional(),
    }),
    aiGuide: 'an experimental intervention, treatment level or control condition',
    ai: METHODOLOGY_AI,
  },
  randomization: {
    id: 'randomization',
    label: 'Randomization scheme',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      method: z.enum(['simple', 'block', 'stratified', 'cluster', 'none']).optional(),
    }),
    aiGuide: 'how units or participants are assigned to experimental conditions',
    ai: METHODOLOGY_AI,
  },
  'protocol-step': {
    id: 'protocol-step',
    label: 'Protocol step',
    family: 'methodology',
    stages: ['methodology'],
    fields: z.object({
      phase: z.enum(['baseline', 'intervention', 'post-test', 'follow-up']).optional(),
    }),
    aiGuide: 'a structural phase in an experimental or data-collection protocol',
    ai: METHODOLOGY_AI,
  },
} as const satisfies Record<string, NodeTypeDefinition>;

export type NodeTypeId = keyof typeof NODE_TYPES;

/** Every type id, in registry order (general family first). */
export const NODE_TYPE_IDS = Object.keys(NODE_TYPES) as [NodeTypeId, ...NodeTypeId[]];

/** Parses a type id against the full registry. */
export const nodeTypeIdSchema = z.enum(NODE_TYPE_IDS);

/** The shape of `node.fields` for a given type. */
export type NodeFields<T extends NodeTypeId> = z.infer<(typeof NODE_TYPES)[T]['fields']>;

/** The schema that validates `node.fields` for a given type. */
export function fieldsSchemaFor<T extends NodeTypeId>(type: T): (typeof NODE_TYPES)[T]['fields'] {
  return NODE_TYPES[type].fields;
}

/** The type's name as shown on cards and in pickers ("Research question"). */
export function nodeTypeLabel(type: NodeTypeId): string {
  return NODE_TYPES[type].label;
}

/** One field of a type, as a choice between fixed values. */
export interface NodeFieldChoice {
  readonly key: string;
  readonly options: readonly string[];
}

/**
 * The fields of a type, in registry order, as the choices an editor offers.
 * Every M0 field is an optional choice between fixed values; a field of any
 * other kind is left out (the registry test keeps that from happening).
 */
export function fieldChoices(type: NodeTypeId): NodeFieldChoice[] {
  const shape = (NODE_TYPES[type].fields as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
  const choices: NodeFieldChoice[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodTypeAny) : schema;
    if (inner instanceof z.ZodEnum) choices.push({ key, options: inner.options as string[] });
  }
  return choices;
}

/**
 * The fields `type` keeps from `fields`: each one the type defines, with a
 * value it accepts. Everything else is dropped. Used when a card is retyped.
 */
export function fieldsForType(type: NodeTypeId, fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const shape = (NODE_TYPES[type].fields as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
  const kept: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(shape)) {
    if (!(key in fields)) continue;
    const parsed = schema.safeParse(fields[key]);
    if (parsed.success && parsed.data !== undefined) kept[key] = parsed.data;
  }
  return kept;
}

/** Editable field descriptor for `NodeEditor` (enum choice, text, boolean or string list). */
export type NodeFieldDescriptor =
  | { readonly kind: 'enum'; readonly key: string; readonly options: readonly string[] }
  | { readonly kind: 'string'; readonly key: string; readonly maxLength: number | null }
  | { readonly kind: 'boolean'; readonly key: string }
  | { readonly kind: 'number'; readonly key: string; readonly min: number | null; readonly max: number | null; readonly integer: boolean }
  | { readonly kind: 'string-list'; readonly key: string; readonly maxItems: number | null };

/**
 * Editable field descriptors for `type`, skipping internal UUID pointers such
 * as `source.libraryEntryId` (managed by `SourceCardInspector`).
 */
const INTERNAL_FIELD_KEYS = new Set([
  'datasetId',
  'datasetVersionNumber',
  'dataSha256',
  'analysisResultId',
  'qualitativeThemeId',
]);

export function fieldDescriptors(type: NodeTypeId): NodeFieldDescriptor[] {
  const shape = (NODE_TYPES[type].fields as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
  const out: NodeFieldDescriptor[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    if (INTERNAL_FIELD_KEYS.has(key)) continue;
    const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodTypeAny) : schema;
    if (inner instanceof z.ZodEnum) {
      out.push({ kind: 'enum', key, options: inner.options as string[] });
    } else if (inner instanceof z.ZodString) {
      if (inner.isUUID) continue;
      out.push({ kind: 'string', key, maxLength: inner.maxLength });
    } else if (inner instanceof z.ZodBoolean) {
      out.push({ kind: 'boolean', key });
    } else if (inner instanceof z.ZodNumber) {
      const checks = (inner._def.checks ?? []) as Array<{ kind?: string; value?: number }>;
      const min = checks.find((c) => c.kind === 'min')?.value ?? null;
      const max = checks.find((c) => c.kind === 'max')?.value ?? null;
      out.push({ kind: 'number', key, min, max, integer: checks.some((c) => c.kind === 'int') });
    } else if (inner instanceof z.ZodArray && inner.element instanceof z.ZodString) {
      out.push({ kind: 'string-list', key, maxItems: inner._def.maxLength?.value ?? null });
    }
  }
  return out;
}

function sameFieldValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => Object.is(item, b[idx]));
  }
  return false;
}

/** Whether two `fields` records hold the same values. */
export function sameFields(a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && sameFieldValue(a[k], b[k]));
}
