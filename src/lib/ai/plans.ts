/**
 * Plans and what they unlock: the one place a paywall decides anything.
 *
 * Every gated route asks `planAllows(plan, feature)` on the server; the
 * browser asks the same question only to show an upgrade hint, never to
 * protect anything. Billing (who is on which plan) is not decided here: a
 * plan is stored per user and defaults to `AI_DEFAULT_PLAN`.
 *
 * Dependency-free so the server and the browser share it.
 */

export const PLANS = ['free', 'pro'] as const;
export type Plan = (typeof PLANS)[number];

/** Everything a plan can unlock. Future paid features join this list. */
export const FEATURES = [
  /** Turn a topic into a starting map of ideas. */
  'ai.map',
  /** Suggest connected ideas for one idea. */
  'ai.expand',
  /** Rewrite, shorten, expand or continue selected document text. */
  'ai.rewrite',
  /** Write a whole document from a branch of the canvas. */
  'ai.draft',
  /** Answer questions about a project, citing its ideas and documents. */
  'ai.ask',
  /** Check a project for unsupported conclusions, uncited claims and contradictions. */
  'ai.review',
  /** Turn selected document text into several connected ideas. */
  'ai.capture',
  /** Suggest better types, titles and missing connectors for ideas. */
  'ai.tidy',
  /** Look a question up on the web and suggest findings with their sources. */
  'ai.research',
  /** Mine a library source for structured evidence, each item anchored to its passage. */
  'ai.extract',
  /** Read scanned, image-only PDF pages with OCR. */
  'ai.ocr',
  /** Find works in the scholarly registry that fit a project's topic and questions. */
  'ai.discover',
  /** Watch a project for gaps and suggest themes worth drawing out. */
  'ai.observe',
  /** Propose a consistency-checked methodology subgraph or explain incompatibilities. */
  'ai.methodology',
  /** Compare researcher findings against accepted library literature and propose interpretations. */
  'ai.interpret',
  /** Propose span-anchored candidate codes for a transcript. */
  'ai.code',
  /** Transcribe and diarize an audio or video upload into timestamped segments. */
  'ai.transcribe',
  /** Translate a natural-language dataset question into an inspectable analysis plan. */
  'ai.query',
  /** Write speaker notes for a walkthrough. */
  'ai.script',
  /** Caption card images and read the text in them. */
  'ai.describe',
  /** Use premium models (such as Claude) on the app's keys. */
  'models.premium',
] as const;
export type Feature = (typeof FEATURES)[number];

/** The AI features, i.e. the ones that spend a monthly AI action. */
export type AiFeature = Extract<Feature, `ai.${string}`>;

export interface PlanDefinition {
  readonly label: string;
  readonly features: readonly Feature[];
  /** AI actions per calendar month on the app's keys. Own-key calls are not counted. */
  readonly monthlyActions: number;
}

export const PLAN_DEFINITIONS: Record<Plan, PlanDefinition> = {
  free: {
    label: 'Free',
    features: ['ai.map', 'ai.expand', 'ai.rewrite', 'ai.ask', 'ai.capture', 'ai.tidy', 'ai.extract', 'ai.ocr', 'ai.methodology', 'ai.interpret', 'ai.code', 'ai.transcribe', 'ai.query', 'ai.script', 'ai.describe'],
    monthlyActions: 30,
  },
  pro: {
    label: 'Pro',
    features: [
      'ai.map',
      'ai.expand',
      'ai.rewrite',
      'ai.ask',
      'ai.capture',
      'ai.tidy',
      'ai.extract',
      'ai.ocr',
      'ai.methodology',
      'ai.interpret',
      'ai.code',
      'ai.transcribe',
      'ai.query',
      'ai.script',
      'ai.describe',
      'ai.draft',
      'ai.review',
      'ai.research',
      'ai.discover',
      'ai.observe',
      'models.premium',
    ],
    monthlyActions: 1000,
  },
};

export function isPlan(value: unknown): value is Plan {
  return typeof value === 'string' && (PLANS as readonly string[]).includes(value);
}

export function planAllows(plan: Plan, feature: Feature): boolean {
  return PLAN_DEFINITIONS[plan].features.includes(feature);
}

/** The plan that unlocks `feature` most cheaply, for upgrade hints. */
export function cheapestPlanFor(feature: Feature): Plan | null {
  return PLANS.find((p) => planAllows(p, feature)) ?? null;
}

export const FEATURE_LABELS: Record<Feature, string> = {
  'ai.map': 'Map a topic',
  'ai.expand': 'Expand an idea',
  'ai.rewrite': 'Rewrite text',
  'ai.draft': 'Draft with AI',
  'ai.ask': 'Ask your project',
  'ai.review': 'Gap check',
  'ai.capture': 'Make ideas from text',
  'ai.tidy': 'Tidy suggestions',
  'ai.research': 'Research a question',
  'ai.extract': 'Extract evidence',
  'ai.ocr': 'Read scanned PDFs',
  'ai.discover': 'Discover literature',
  'ai.observe': 'AI checks',
  'ai.methodology': 'Methodology proposal',
  'ai.interpret': 'Compare with literature',
  'ai.code': 'Code a transcript',
  'ai.transcribe': 'Transcribe media',
  'ai.query': 'Ask a dataset',
  'ai.script': 'Walkthrough script',
  'ai.describe': 'Describe images',
  'models.premium': 'Premium models',
};
