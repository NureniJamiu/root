/**
 * `/api/ai/*`: the AI features over HTTP.
 *
 * Every feature call goes through the same gate, in this order:
 *   1. rate limit (429 `rate-limit`)
 *   2. a valid request (400 `invalid`)
 *   3. the plan allows the feature (403 `upgrade`)
 *   4. a model and key exist (503 `no-model`)
 *   5. monthly allowance left, unless the person's own key runs it (402 `quota`)
 * then the call, then one `ai_usage` row. Every call has a time limit, and a
 * draft that fails on the stronger model for a passing reason (busy, quota,
 * time limit) is retried once on the fast model. Provider errors reach the
 * browser with the provider's own explanation and are logged on the server.
 * The routes expect `requireUser` in front of them (`res.locals.userId`).
 */

import express from 'express';
import type { Request, Response } from 'express';
import { APICallError, NoObjectGeneratedError, RetryError } from 'ai';
import type { LanguageModel } from 'ai';
import type { z } from 'zod';

import { keySourceFor, modelOptions, resolveModel } from './access';
import type { AccessInput } from './access';
import { monthWindow } from './ai-store';
import type { AiStore, RateLimiter } from './ai-store';
import { createCitationRewriter } from './citations';
import { assembleChapterContext } from './chapter-context';
import type { ChapterLibraryEntry } from './chapter-context';
import {
  askRequestSchema,
  captureRequestSchema,
  codeRequestSchema,
  describeRequestSchema,
  discoverRequestSchema,
  draftChapterRequestSchema,
  draftRequestSchema,
  expandRequestSchema,
  extractRequestSchema,
  feedbackRequestSchema,
  interpretRequestSchema,
  keyRequestSchema,
  mapRequestSchema,
  methodologyExplainRequestSchema,
  methodologyRequestSchema,
  observeRequestSchema,
  queryRequestSchema,
  researchRequestSchema,
  reviewRequestSchema,
  rewriteRequestSchema,
  scriptRequestSchema,
  settingsRequestSchema,
  tidyRequestSchema,
  transcribeRequestSchema,
} from './contracts';
import type {
  AiAllowance,
  AiConfig,
  AiErrorBody,
  AiErrorCode,
  AiResultMeta,
  AiTestResult,
  DiscoveredCandidate,
  QueryPlanResponse,
  TranscribeResponse,
  ReviewIssue,
} from './contracts';
import {
  AiInputError,
  OBSERVE_PASSAGES_MAX,
  RegistryUnavailableError,
  captureIdeas,
  describeImages,
  discoverFramingCards,
  discoverLiterature,
  draftDocument,
  draftProjectChapter,
  extractEvidence,
  observeProject,
  pingModel,
  researchQuestion,
  reviewProject,
  ruleIssues,
  streamAnswer,
  streamRewrite,
  suggestExpansion,
  suggestMap,
  suggestTidy,
  withoutRuleDuplicates,
  writeScript,
} from './features';
import type { ObserveEvidenceItemInput, ObserveEvidenceState, ObservePassage, TokenUsage } from './features';
import { lastFour, openKey, sealKey } from './keys';
import { AI_PROVIDERS, KEYED_PROVIDERS, PROVIDER_LABELS, estimateCostMicros, findModel, modelCatalog } from './models';
import type { AiModel, AiProvider, KeyedProvider, ModelRole } from './models';
import { PLAN_DEFINITIONS } from './plans';
import type { AiFeature, Plan } from './plans';
import { embeddingModelFor, embeddingProviderOf, languageModelFor } from './providers';
import type { AiEnv } from './providers';
import { buildChunks, chunksSize, numberChunks } from './project-content';
import type { LoadedProject, ProjectContent } from './project-content';
import { gatherContext, sdkEmbedder, withinBudget } from './retrieval';
import type { Embedder } from './retrieval';
import type { SearchIndex } from './search-index';
import { SEARCH_PROVIDER_LABELS, searchAll } from './web-search';
import type { SearchProvider } from './web-search';
import { persistExtractOutput } from './extract-persist';
import { explainMethodologyIssue, proposeMethodology } from './methodology';
import { codeTranscript } from './code';
import { transcribeMedia } from './transcribe';
import { proposeQueryPlan, validateQueryPlan } from './query';
import { INTERPRET_PASSAGES_MAX, interpretFindings } from './interpret';
import type { Canvas } from '../../data/types';
import { DatasetError } from '../dataset-store';
import type { DatasetStore } from '../dataset-store';
import { normaliseDoi } from '../doi';
import type { LibraryStore } from '../library-store';
import { QualitativeError } from '../qualitative-store';
import type { QualitativeStore } from '../qualitative-store';
import type { ScholarlyRegistry } from '../scholarly-registry';

export interface AiRouterOptions {
  readonly store: AiStore;
  readonly env: AiEnv;
  /** Seals and opens people's own API keys. */
  readonly cryptoKey: CryptoKey;
  /** Plan for people who have none stored. */
  readonly defaultPlan: Plan;
  readonly limiter: RateLimiter;
  /** Swappable for tests: builds the callable model. */
  readonly buildModel?: (model: AiModel, apiKey: string, env: AiEnv) => LanguageModel;
  readonly now?: () => Date;
  /** Time limits in milliseconds; shorter in tests. */
  readonly timeouts?: Partial<Record<keyof typeof DEFAULT_TIMEOUTS, number>>;
  /**
   * Reads a project the person owns (its canvas and documents), for features
   * that look at the whole project. Without it, Ask and the gap check are off.
   */
  readonly loadProject?: (userId: string, projectId: string) => Promise<LoadedProject | null>;
  /** The project search index. Without it, Ask and the gap check read what fits from the top. */
  readonly index?: SearchIndex;
  /** Swappable for tests: builds the embedder for the search index. */
  readonly buildEmbedder?: (modelId: string, apiKey: string) => Embedder | null;
  /** Where "Research this question" looks things up. Without any, research is off. */
  readonly research?: readonly SearchProvider[];
  /** The Researcher's Evidence_Library store, for `ai.extract` / `ai.discover` / `ai.observe`. */
  readonly library?: LibraryStore;
  /** The Scholarly_Registry client, for `ai.discover`. */
  readonly registry?: ScholarlyRegistry;
  /** Transcript access for `ai.code`; without it, qualitative coding is off. */
  readonly qualitative?: QualitativeStore;
  /** Dataset version access for `ai.query`; without it, conversational planning is off. */
  readonly datasets?: DatasetStore;
}

const DEFAULT_TIMEOUTS = {
  suggest: 60_000,
  draft: 120_000,
  rewrite: 60_000,
  test: 30_000,
  ask: 90_000,
  review: 120_000,
  research: 150_000,
  describe: 90_000,
  extract: 150_000,
  discover: 120_000,
  observe: 60_000,
  methodology: 90_000,
  interpret: 90_000,
  code: 90_000,
  transcribe: 180_000,
  query: 90_000,
} as const;

/** Results kept per search, and sources a research run reads at most. */
const RESEARCH_PER_QUERY = 4;
const RESEARCH_SOURCES_MAX = 14;

/** Most characters of project text an answer may read. */
const ASK_BUDGET = 40_000;
/** Most characters of project text a gap check may read. */
const REVIEW_BUDGET = 60_000;

class AiHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: AiErrorCode,
    message: string,
    readonly feature?: AiErrorBody['feature'],
  ) {
    super(message);
  }
}

function send(res: Response, status: number, body: AiErrorBody): void {
  if (!res.headersSent) res.status(status).json(body);
  else res.end();
}

function isKeyedProvider(value: string): value is KeyedProvider {
  return (KEYED_PROVIDERS as readonly string[]).includes(value);
}

/** The provider's own explanation of an error, short and without any key in it. */
export function providerDetail(error: InstanceType<typeof APICallError>): string {
  let detail = '';
  try {
    const body = JSON.parse(error.responseBody ?? '') as { error?: { message?: string } | string; message?: string };
    detail = (typeof body.error === 'string' ? body.error : body.error?.message) ?? body.message ?? '';
  } catch {
    /* not JSON */
  }
  return (detail || error.message)
    .replace(/(AIza|AQ\.|sk-[a-z]+-)[\w.-]{8,}/g, '[key]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error instanceof TimeoutReached);
}

class TimeoutReached extends Error {
  constructor() {
    super('The model took too long to answer.');
    this.name = 'TimeoutError';
  }
}

/** The provider error behind `error`, if there is one. */
function apiCallErrorOf(error: unknown): InstanceType<typeof APICallError> | null {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(cause) ? cause : null;
}

/** Worth retrying on another model: missing, busy, out of quota, a server error or too slow. */
function isPassingFailure(error: unknown): boolean {
  if (isTimeout(error)) return true;
  const status = apiCallErrorOf(error)?.statusCode ?? 0;
  // 404: the model was retired or isn't offered to this key, so another may still work.
  return status === 404 || status === 429 || status >= 500;
}

/** Turn anything a call threw into the answer the browser gets. */
function toHttpError(error: unknown, model?: AiModel): AiHttpError {
  if (error instanceof AiHttpError) return error;
  if (error instanceof AiInputError) return new AiHttpError(400, 'invalid', error.message);
  if (error instanceof RegistryUnavailableError) return new AiHttpError(502, 'provider', error.message);
  if (NoObjectGeneratedError.isInstance(error)) {
    return new AiHttpError(502, 'bad-output', 'The model answered in a shape Root could not use. Try again.');
  }
  const name = model ? model.label : 'The model';
  const provider = model ? PROVIDER_LABELS[model.provider] : 'The model provider';
  if (isTimeout(error)) {
    return new AiHttpError(
      504,
      'provider',
      `${name} took too long to answer. Try again, or pick a faster model in AI settings.`,
    );
  }
  const apiError = apiCallErrorOf(error);
  if (apiError) {
    const status = apiError.statusCode ?? 0;
    const detail = providerDetail(apiError);
    if (status === 401 || status === 403 || /api key/i.test(detail)) {
      return new AiHttpError(502, 'provider', `${provider} refused the API key: ${detail}`);
    }
    if (status === 404) {
      return new AiHttpError(
        502,
        'provider',
        `${name} isn't available to this API key (${detail}). Pick another model in AI settings.`,
      );
    }
    if (status === 429) {
      return new AiHttpError(502, 'provider', `${provider} says the quota is used up or it's busy: ${detail}`);
    }
    if (status >= 500) {
      return new AiHttpError(502, 'provider', `${provider} is having trouble right now (${status}): ${detail}`);
    }
    return new AiHttpError(502, 'provider', `${provider} returned an error (${status}): ${detail}`);
  }
  return new AiHttpError(500, 'provider', 'The AI request failed.');
}

/** Write a failed call to the server log, with the provider's explanation. */
function logFailure(what: string, model: AiModel | undefined, error: unknown): void {
  if (error instanceof AiHttpError || error instanceof AiInputError) return;
  const apiError = apiCallErrorOf(error);
  const where = model ? ` on ${model.id}` : '';
  if (apiError) {
    console.error(`[ai] ${what}${where} failed (${apiError.statusCode ?? 'no status'}): ${providerDetail(apiError)}`);
  } else if (isTimeout(error)) {
    console.error(`[ai] ${what}${where} timed out`);
  } else {
    console.error(`[ai] ${what}${where} failed:`, error);
  }
}

/**
 * A signal that aborts the model call when the browser goes away or the time
 * limit passes. A time-limit abort surfaces as a `TimeoutError`.
 */
function callSignal(req: Request, res: Response, ms: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new TimeoutReached()), ms);
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);
  req.on('aborted', onClose);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      res.off('close', onClose);
      req.off('aborted', onClose);
    },
  };
}

/** Run `work` with a time limit; a limit reached becomes a `TimeoutError`. */
async function withTimeLimit<T>(
  req: Request,
  res: Response,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const call = callSignal(req, res, ms);
  try {
    return await work(call.signal);
  } catch (error) {
    if (call.signal.aborted && call.signal.reason instanceof TimeoutReached) throw call.signal.reason;
    throw error;
  } finally {
    call.done();
  }
}

export function createAiRouter(opts: AiRouterOptions): express.Router {
  const router = express.Router();
  const json = express.json({ limit: '2mb' });
  // Images to describe, already shrunk by the browser.
  const imageJson = express.json({ limit: '10mb' });
  const researchProviders = opts.research ?? [];
  const now = opts.now ?? (() => new Date());
  const buildModel = opts.buildModel ?? languageModelFor;
  const timeouts = { ...DEFAULT_TIMEOUTS, ...opts.timeouts };
  const catalog = modelCatalog(opts.env);
  const appProviders = new Set(
    AI_PROVIDERS.filter((p) => opts.env.appKeys[p]),
  ) as ReadonlySet<AiProvider>;

  async function planOf(userId: string): Promise<Plan> {
    return (await opts.store.getPlan(userId)) ?? opts.defaultPlan;
  }

  async function accessFor(userId: string, plan: Plan): Promise<AccessInput> {
    const keys = await opts.store.listKeys(userId);
    return { catalog, plan, appProviders, ownProviders: new Set(keys.map((k) => k.provider)) };
  }

  async function allowanceOf(userId: string, plan: Plan): Promise<AiAllowance> {
    const window = monthWindow(now());
    return {
      used: await opts.store.countActions(userId, window.start),
      limit: PLAN_DEFINITIONS[plan].monthlyActions,
      resetsAt: window.resetsAt,
    };
  }

  async function buildConfig(userId: string): Promise<AiConfig> {
    const plan = await planOf(userId);
    const access = await accessFor(userId, plan);
    const selectedModelId = await opts.store.getModelId(userId);
    const defaults = {
      userModelId: selectedModelId,
      fastModelId: opts.env.defaultModelId ?? null,
      smartModelId: opts.env.smartModelId ?? null,
    };
    const fast = resolveModel(access, defaults, 'fast');
    const smart = resolveModel(access, defaults, 'smart');
    return {
      enabled: fast !== null,
      plan,
      planLabel: PLAN_DEFINITIONS[plan].label,
      features: [...PLAN_DEFINITIONS[plan].features],
      allowance: await allowanceOf(userId, plan),
      models: modelOptions(access),
      selectedModelId,
      activeModels: { fast: fast?.id ?? null, smart: smart?.id ?? null },
      keys: await opts.store.listKeys(userId),
      appProviders: [...appProviders],
      acceptRates: await opts.store.acceptRates(userId, monthWindow(now()).start),
      semanticSearch: !!opts.index && (await embedderFor(userId)) !== null,
      researchSources: researchProviders.map((p) => SEARCH_PROVIDER_LABELS[p.id]),
    };
  }

  /** The embedder for the search index, on the person's own key when they have one. */
  async function embedderFor(userId: string): Promise<Embedder | null> {
    const modelId = opts.env.embeddingModelId;
    const provider = embeddingProviderOf(modelId);
    if (!modelId || !provider) return null;
    let apiKey = opts.env.appKeys[provider] ?? '';
    const sealed = await opts.store.getKey(userId, provider);
    if (sealed) {
      try {
        apiKey = await openKey(opts.cryptoKey, userId, sealed);
      } catch {
        /* fall back to the app's key */
      }
    }
    if (!apiKey) return null;
    if (opts.buildEmbedder) return opts.buildEmbedder(modelId, apiKey);
    const model = embeddingModelFor(modelId, apiKey);
    return model ? sdkEmbedder(modelId, model) : null;
  }

  async function projectFor(userId: string, projectId: string): Promise<LoadedProject> {
    if (!opts.loadProject) throw new AiHttpError(503, 'no-model', 'This server cannot read projects for AI.');
    const content = await opts.loadProject(userId, projectId);
    if (!content) throw new AiHttpError(404, 'invalid', 'That project was not found.');
    return content;
  }

  interface Prepared {
    readonly userId: string;
    readonly plan: Plan;
    readonly model: AiModel;
    readonly languageModel: LanguageModel;
    readonly ownKey: boolean;
  }

  /** The model, key and callable model for `role`, without plan or quota checks. */
  async function resolveCall(userId: string, plan: Plan, role: ModelRole): Promise<Prepared> {
    const access = await accessFor(userId, plan);
    const model = resolveModel(
      access,
      {
        userModelId: await opts.store.getModelId(userId),
        fastModelId: opts.env.defaultModelId ?? null,
        smartModelId: opts.env.smartModelId ?? null,
      },
      role,
    );
    const source = model ? keySourceFor(model, access) : null;
    if (!model || !source) {
      throw new AiHttpError(503, 'no-model', 'No AI model is set up yet. Add an API key in AI settings.');
    }
    let apiKey: string;
    if (source === 'own' && isKeyedProvider(model.provider)) {
      const sealed = await opts.store.getKey(userId, model.provider);
      if (!sealed) throw new AiHttpError(503, 'no-model', 'Your API key is missing. Add it again in AI settings.');
      try {
        apiKey = await openKey(opts.cryptoKey, userId, sealed);
      } catch {
        throw new AiHttpError(503, 'no-model', 'Your saved API key could not be read. Add it again in AI settings.');
      }
    } else {
      apiKey = opts.env.appKeys[model.provider] ?? '';
    }
    return { userId, plan, model, languageModel: buildModel(model, apiKey, opts.env), ownKey: source === 'own' };
  }

  /** Steps 1 and 3 to 5 of the gate; the caller has validated the body. */
  async function prepare(res: Response, feature: AiFeature, role: ModelRole): Promise<Prepared> {
    const userId = res.locals.userId as string;
    const plan = await planOf(userId);
    if (!PLAN_DEFINITIONS[plan].features.includes(feature)) {
      throw new AiHttpError(403, 'upgrade', 'Your plan does not include this AI feature.', feature);
    }
    const p = await resolveCall(userId, plan, role);
    if (!p.ownKey) {
      const allowance = await allowanceOf(userId, plan);
      if (allowance.used >= allowance.limit) {
        throw new AiHttpError(402, 'quota', "You've used this month's AI actions.", feature);
      }
    }
    return p;
  }

  /**
   * Gate, then run `work` on the model for `role` within the time limit. A
   * draft that fails for a passing reason is tried once more on the fast model.
   * Records usage for whichever model answered.
   */
  async function runFeature<T extends { usage: TokenUsage }>(
    req: Request,
    res: Response,
    feature: AiFeature,
    role: ModelRole,
    ms: number,
    work: (model: LanguageModel, signal: AbortSignal) => Promise<T>,
  ): Promise<{ p: Prepared; result: T }> {
    const first = await prepare(res, feature, role);
    try {
      const result = await withTimeLimit(req, res, ms, (signal) => work(first.languageModel, signal));
      await record(first, feature, result.usage);
      return { p: first, result };
    } catch (error) {
      logFailure(feature, first.model, error);
      if (role !== 'smart' || !isPassingFailure(error) || res.writableEnded) throw toHttpError(error, first.model);
      const second = await resolveCall(first.userId, first.plan, 'fast').catch(() => null);
      if (!second || second.model.id === first.model.id) throw toHttpError(error, first.model);
      console.error(`[ai] ${feature}: retrying on ${second.model.id}`);
      try {
        const result = await withTimeLimit(req, res, ms, (signal) => work(second.languageModel, signal));
        await record(second, feature, result.usage);
        return { p: second, result };
      } catch (retryError) {
        logFailure(feature, second.model, retryError);
        throw toHttpError(retryError, second.model);
      }
    }
  }

  async function record(p: Prepared, feature: AiFeature, usage: TokenUsage): Promise<void> {
    await opts.store.recordUsage({
      userId: p.userId,
      feature,
      provider: p.model.provider,
      model: p.model.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costMicros: estimateCostMicros(p.model, usage),
      ownKey: p.ownKey,
    });
  }

  async function meta(p: Prepared): Promise<AiResultMeta> {
    return {
      model: { id: p.model.id, label: p.model.label },
      allowance: await allowanceOf(p.userId, p.plan),
      ownKey: p.ownKey,
    };
  }

  function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new AiHttpError(400, 'invalid', parsed.error.issues[0]?.message ?? 'Invalid request');
    }
    return parsed.data;
  }

  async function limit(res: Response): Promise<void> {
    if (!(await opts.limiter.take(res.locals.userId as string))) {
      throw new AiHttpError(429, 'rate-limit', 'Too many AI requests. Wait a moment and try again.');
    }
  }

  function fail(res: Response, error: unknown, model?: AiModel): void {
    const e = toHttpError(error, model);
    send(res, e.status, { error: e.message, code: e.code, ...(e.feature ? { feature: e.feature } : {}) });
  }

  /* ------------------------------------------------------------------------ */
  /* Settings                                                                 */
  /* ------------------------------------------------------------------------ */

  router.get('/config', async (_req, res) => {
    try {
      res.json(await buildConfig(res.locals.userId as string));
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/settings', json, async (req, res) => {
    try {
      const { modelId } = parse(settingsRequestSchema, req.body);
      if (modelId !== null && !findModel(catalog, modelId)) {
        throw new AiHttpError(400, 'invalid', 'Unknown model.');
      }
      await opts.store.setModelId(res.locals.userId as string, modelId);
      res.json(await buildConfig(res.locals.userId as string));
    } catch (error) {
      fail(res, error);
    }
  });

  router.put('/keys/:provider', json, async (req, res) => {
    try {
      const provider = String(req.params.provider);
      if (!isKeyedProvider(provider)) throw new AiHttpError(400, 'invalid', 'Unknown provider.');
      const { apiKey } = parse(keyRequestSchema, req.body);
      const userId = res.locals.userId as string;
      const sealed = await sealKey(opts.cryptoKey, userId, apiKey);
      await opts.store.putKey(userId, provider, sealed, lastFour(apiKey));
      res.json(await buildConfig(userId));
    } catch (error) {
      fail(res, error);
    }
  });

  router.delete('/keys/:provider', async (req, res) => {
    try {
      const provider = String(req.params.provider);
      if (!isKeyedProvider(provider)) throw new AiHttpError(400, 'invalid', 'Unknown provider.');
      await opts.store.deleteKey(res.locals.userId as string, provider);
      res.json(await buildConfig(res.locals.userId as string));
    } catch (error) {
      fail(res, error);
    }
  });

  /* ------------------------------------------------------------------------ */
  /* Features                                                                 */
  /* ------------------------------------------------------------------------ */

  router.post('/map', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(mapRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.map', 'fast', timeouts.suggest, (model, signal) =>
        suggestMap(model, body, signal),
      );
      res.json({ ideas: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/expand', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(expandRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.expand', 'fast', timeouts.suggest, (model, signal) =>
        suggestExpansion(model, body, signal),
      );
      res.json({ ideas: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/draft', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(draftRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.draft', 'smart', timeouts.draft, (model, signal) =>
        draftDocument(model, body, signal),
      );
      res.json({ draft: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/draft-chapter', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(draftChapterRequestSchema, req.body);
      const userId = res.locals.userId as string;

      const plan = await planOf(userId);
      if (!PLAN_DEFINITIONS[plan].features.includes('ai.draft')) {
        throw new AiHttpError(403, 'upgrade', 'Your plan does not include AI chapter drafting.', 'ai.draft');
      }

      const content = await projectFor(userId, body.projectId);
      const libraryEntries: ChapterLibraryEntry[] = [];
      let passages: ObservePassage[] = [];

      if (opts.library) {
        const inclusions = await opts.library.listInclusions(userId, body.projectId);
        const acceptedInclusions = inclusions.filter((inc) => inc.status === 'accepted');
        for (const inc of acceptedInclusions.slice(0, 30)) {
          const entry = await opts.library.get(userId, inc.entryId);
          if (!entry) continue;
          const metaObj = entry.metadata as Record<string, unknown>;
          const title = typeof metaObj.title === 'string' && metaObj.title.trim() ? metaObj.title.trim() : 'Untitled source';
          const authors = Array.isArray(metaObj.authors)
            ? metaObj.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
            : [];
          const year =
            typeof metaObj.year === 'number' || typeof metaObj.year === 'string' ? metaObj.year : null;
          const container = typeof metaObj.container === 'string' ? metaObj.container : undefined;
          libraryEntries.push({
            id: entry.id,
            title,
            ...(authors.length > 0 ? { authors } : {}),
            year,
            ...(container ? { container } : {}),
          });
        }
        const loaded = await loadAcceptedEvidenceContext(
          userId,
          body.projectId,
          24,
          body.slot === 'results-discussion',
        );
        passages = [...loaded.passages];
      }

      const chapterCtx = assembleChapterContext({
        slot: body.slot,
        canvas: content.canvas,
        libraryEntries,
        passages,
        ...(body.reviewStyle ? { reviewStyle: body.reviewStyle } : {}),
        ...(body.guidance ? { guidance: body.guidance } : {}),
      });

      if (chapterCtx.emptyReason && !chapterCtx.empiricalFindingsPending) {
        throw new AiInputError(chapterCtx.emptyReason);
      }

      const { p, result } = await runFeature(req, res, 'ai.draft', 'smart', timeouts.draft, (model, signal) =>
        draftProjectChapter(model, chapterCtx, signal),
      );

      res.json({
        projectId: body.projectId,
        slot: body.slot,
        chapter: result.output,
        includedNodeIds: chapterCtx.includedNodeIds,
        includedLibraryEntryIds: chapterCtx.includedLibraryEntryIds,
        activeWarnings: chapterCtx.activeWarnings,
        systematicScreeningMissing: chapterCtx.systematicScreeningMissing,
        empiricalFindingsPending: chapterCtx.empiricalFindingsPending,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  interface TextStream {
    readonly stream: AsyncIterable<{ readonly type: string; readonly text?: string; readonly error?: unknown }>;
    /** Tokens used, once the model finishes. */
    readonly usage: () => TokenUsage | null;
    /** Rewrites text on its way out (citations). */
    readonly transform?: { push(text: string): string; flush(): string };
    readonly headers?: Record<string, string>;
  }

  /**
   * Gate, then stream a model's text to the browser as plain text. Headers
   * wait for the first words, so a refused key or an empty answer still gets
   * a proper JSON error instead of an empty 200.
   */
  async function streamFeature(
    req: Request,
    res: Response,
    feature: AiFeature,
    ms: number,
    begin: (p: Prepared, signal: AbortSignal) => Promise<TextStream>,
  ): Promise<void> {
    let prepared: Prepared | null = null;
    let call: ReturnType<typeof callSignal> | null = null;
    try {
      const p = await prepare(res, feature, 'fast');
      prepared = p;
      call = callSignal(req, res, ms);
      const out = await begin(p, call.signal);
      let started = false;
      const write = (text: string): void => {
        if (!text) return;
        if (!started) {
          started = true;
          res.status(200);
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('X-AI-Model', encodeURIComponent(p.model.label));
          for (const [name, value] of Object.entries(out.headers ?? {})) res.setHeader(name, value);
        }
        res.write(text);
      };
      for await (const part of out.stream) {
        if (part.type === 'text-delta' && part.text) {
          write(out.transform ? out.transform.push(part.text) : part.text);
        } else if (part.type === 'error') {
          throw part.error;
        }
      }
      if (out.transform) write(out.transform.flush());
      if (call.signal.aborted && call.signal.reason instanceof TimeoutReached) throw call.signal.reason;
      if (!started) throw new AiHttpError(502, 'bad-output', 'The model returned no text. Try again.');
      res.end();
      await record(p, feature, out.usage() ?? NO_USAGE);
    } catch (error) {
      const reason = call?.signal.aborted && call.signal.reason instanceof TimeoutReached ? call.signal.reason : error;
      logFailure(feature, prepared?.model, reason);
      if (res.headersSent) {
        // Text already went out, so the action counts even though it stopped early.
        res.end();
        if (prepared) await record(prepared, feature, NO_USAGE).catch(() => undefined);
      } else {
        fail(res, reason, prepared?.model);
      }
    } finally {
      call?.done();
    }
  }

  router.post('/rewrite', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(rewriteRequestSchema, req.body);
      await streamFeature(req, res, 'ai.rewrite', timeouts.rewrite, async (p, signal) => {
        let usage: TokenUsage | null = null;
        const result = streamRewrite(p.languageModel, body, {
          signal,
          onUsage: (u) => {
            usage = u;
          },
        });
        return { stream: result.stream, usage: () => usage };
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /** The parts of a project a prompt reads, from the search index when there is one. */
  async function projectContext(
    userId: string,
    projectId: string,
    content: ProjectContent,
    query: string | null,
    budget: number,
    signal?: AbortSignal,
  ) {
    const gathered = opts.index
      ? await gatherContext({
          index: opts.index,
          userId,
          projectId,
          content,
          query,
          embedder: query === null ? null : await embedderFor(userId),
          budget,
          ...(signal ? { signal } : {}),
          onEmbedError: (error) => logFailure('search index embedding', undefined, error),
        })
      : null;
    const chunks = gathered?.chunks ?? withinBudget(buildChunks(content), budget);
    const partial = gathered ? gathered.mode === 'search' : chunksSize(buildChunks(content)) > budget;
    const intro = `Project: ${content.title.trim() || 'Untitled project'}${
      partial ? '\n(Only part of the project is shown: the parts that best match.)' : ''
    }`;
    return {
      context: numberChunks(chunks, intro),
      search: !partial ? 'whole' : gathered?.semantic ? 'meaning' : 'words',
    } as const;
  }

  /**
   * Answer a question about a project, streamed. Citations arrive as
   * `[[idea:<id>]]` and `[[doc:<document id>#<block id>]]`, only for ideas
   * and passages that exist. `X-AI-Search` says how the material was found:
   * `whole` (the project fit), `meaning` or `words`.
   */
  router.post('/ask', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(askRequestSchema, req.body);
      const userId = res.locals.userId as string;
      const content = await projectFor(userId, body.projectId);
      await streamFeature(req, res, 'ai.ask', timeouts.ask, async (p, signal) => {
        // A follow-up is searched together with the question before it.
        const query = [...(body.history ?? []).slice(-1).map((t) => t.question), body.question].join('\n');
        const { context, search } = await projectContext(userId, body.projectId, content, query, ASK_BUDGET, signal);
        let usage: TokenUsage | null = null;
        const result = streamAnswer(
          p.languageModel,
          { question: body.question, history: body.history, context: context.text },
          {
            signal,
            onUsage: (u) => {
              usage = u;
            },
          },
        );
        return {
          stream: result.stream,
          usage: () => usage,
          transform: createCitationRewriter(context.refs),
          headers: { 'X-AI-Search': search },
        };
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Check a project for weak spots: Root's own rules, then the model's review. */
  router.post('/review', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(reviewRequestSchema, req.body);
      const userId = res.locals.userId as string;
      const content = await projectFor(userId, body.projectId);
      const { context } = await projectContext(userId, body.projectId, content, null, REVIEW_BUDGET);
      const rules = ruleIssues(content.graph);
      const ruleCounts = new Map<string, number>();
      for (const r of rules) {
        if (r.ruleId) ruleCounts.set(r.ruleId, (ruleCounts.get(r.ruleId) ?? 0) + 1);
      }
      const activeRuleSummary =
        ruleCounts.size > 0
          ? [...ruleCounts.entries()].map(([id, n]) => `- ${id} (${n})`).join('\n')
          : undefined;
      const { p, result } = await runFeature(req, res, 'ai.review', 'smart', timeouts.review, (model, signal) =>
        reviewProject(model, context, signal, activeRuleSummary),
      );
      // Skip the model saying what a rule already says about the same one idea.
      const issues: ReviewIssue[] = [...rules, ...withoutRuleDuplicates(result.output, rules)];
      res.json({ issues, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/capture', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(captureRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.capture', 'fast', timeouts.suggest, (model, signal) =>
        captureIdeas(model, body, signal),
      );
      res.json({ ideas: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/tidy', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(tidyRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.tidy', 'fast', timeouts.suggest, (model, signal) =>
        suggestTidy(model, body, signal),
      );
      res.json({ suggestions: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Research a question card: plan searches, run them on the server's sources,
   * write findings with their links. Sources that fail are skipped; research
   * fails only when none of them answered.
   */
  router.post('/research', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(researchRequestSchema, req.body);
      if (researchProviders.length === 0) {
        throw new AiHttpError(503, 'no-model', 'Research has no sources set up on this server.');
      }
      const search = async (queries: readonly string[], signal?: AbortSignal) => {
        const outcome = await searchAll(researchProviders, queries, {
          perQuery: RESEARCH_PER_QUERY,
          max: RESEARCH_SOURCES_MAX,
          ...(signal ? { signal } : {}),
        });
        for (const f of outcome.failures) logFailure(`research search on ${f.provider}`, undefined, f.error);
        if (outcome.sources.length === 0 && outcome.failures.length >= queries.length * researchProviders.length) {
          throw new AiHttpError(502, 'provider', "Root couldn't reach its research sources. Try again in a moment.");
        }
        return outcome.sources;
      };
      const { p, result } = await runFeature(req, res, 'ai.research', 'fast', timeouts.research, (model, signal) =>
        researchQuestion(model, body, search, signal),
      );
      res.json({
        ideas: result.output.ideas,
        queries: result.output.queries,
        sourcesRead: result.output.sourcesRead,
        searched: researchProviders.map((r) => SEARCH_PROVIDER_LABELS[r.id]),
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/script', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(scriptRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.script', 'fast', timeouts.suggest, (model, signal) =>
        writeScript(model, body, signal),
      );
      res.json({ script: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/describe', imageJson, async (req, res) => {
    try {
      await limit(res);
      const body = parse(describeRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.describe', 'fast', timeouts.describe, (model, signal) =>
        describeImages(model, body, signal),
      );
      res.json({ descriptions: result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Extract structured evidence for one Library_Entry (Requirements 6.4, 11.4,
   * 11.5, 11.9, 11.11–11.13, 12.9, 12.10; design D8).
   *
   * Missing and foreign entries receive the same 404. Metadata-only entries are
   * refused before touching the model or charging an AI action.
   */
  router.post('/extract', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(extractRequestSchema, req.body);
      if (!opts.library) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read the evidence library for AI.');
      }
      const userId = res.locals.userId as string;
      const entry = await opts.library.get(userId, body.entryId);
      if (!entry) {
        throw new AiHttpError(404, 'invalid', 'That library entry was not found.');
      }
      // Requirement 6.4: metadata-only entries send nothing and charge zero.
      if (entry.contentState === 'metadata-only') {
        throw new AiHttpError(
          400,
          'invalid',
          'Cannot extract evidence from a metadata-only entry because no text is attached.',
        );
      }
      const paperText = await opts.library.getLatestPaperText(userId, entry.id);
      if (!paperText) {
        throw new AiHttpError(400, 'invalid', 'No paper text is available to extract evidence from.');
      }
      const title =
        typeof entry.metadata.title === 'string' && entry.metadata.title.trim().length > 0
          ? entry.metadata.title.trim()
          : undefined;

      const { p, result } = await runFeature(req, res, 'ai.extract', 'fast', timeouts.extract, (model, signal) =>
        extractEvidence(model, { paperText, ...(title ? { title } : {}) }, signal),
      );

      const persisted = await persistExtractOutput({
        store: opts.library,
        userId,
        entryId: entry.id,
        paperText,
        output: result.output,
        model: p.model.label,
        nowIso: now().toISOString(),
      });
      if (!persisted) {
        throw new AiHttpError(404, 'invalid', 'That library entry was not found.');
      }

      res.json({
        entryId: entry.id,
        record: persisted.record,
        addedItems: persisted.addedItems,
        updatedDimensions: persisted.updatedDimensions,
        discardedCount: persisted.discardedCount,
        discardedByReason: persisted.discardedByReason,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Discover candidate literature for a project from the Scholarly_Registry
   * (Requirements 3.8, 15.1, 15.2, 15.3, 15.7, 15.10, 15.11, 16.2, 16.7; design D8).
   *
   * Pro-gated; requires at least one topic, problem, objective or
   * research-question card. Sends no registry query and creates nothing when
   * blocked by the plan gate or missing framing cards.
   */
  router.post('/discover', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(discoverRequestSchema, req.body);
      const userId = res.locals.userId as string;

      // Requirement 15.10: block before querying the registry or creating anything.
      const plan = await planOf(userId);
      if (!PLAN_DEFINITIONS[plan].features.includes('ai.discover')) {
        throw new AiHttpError(403, 'upgrade', 'Your plan does not include this AI feature.', 'ai.discover');
      }
      if (!opts.library) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read the evidence library for AI.');
      }
      if (!opts.registry) {
        throw new AiHttpError(503, 'no-model', 'This server has no scholarly registry set up for literature discovery.');
      }

      const content = await projectFor(userId, body.projectId);
      if (discoverFramingCards(content.canvas).length === 0) {
        throw new AiHttpError(
          400,
          'invalid',
          'Add at least one topic, problem, objective, or research-question card to discover literature.',
        );
      }

      const registry = opts.registry;
      const { p, result } = await runFeature(req, res, 'ai.discover', 'fast', timeouts.discover, (model, signal) =>
        discoverLiterature(model, { canvas: content.canvas, registry }, signal),
      );

      // Persist surviving proposals: skip already-included works, link by Normalised_DOI
      // or create metadata-only ai-origin entries, and add candidate ai-origin inclusions.
      const existingInclusions = await opts.library.listInclusions(userId, body.projectId);
      const includedEntryIds = new Set(existingInclusions.map((inc) => inc.entryId));
      const candidates: DiscoveredCandidate[] = [];
      let skippedCount = 0;

      for (const work of result.output.works) {
        const normDoi = typeof work.record.doi === 'string' ? normaliseDoi(work.record.doi) : null;
        const existingEntry = normDoi ? await opts.library.findByDoi(userId, normDoi) : null;

        if (existingEntry) {
          if (includedEntryIds.has(existingEntry.id)) {
            skippedCount += 1;
            continue;
          }
          const inclusion = await opts.library.include(userId, body.projectId, existingEntry.id, {
            status: 'candidate',
            origin: 'ai',
            reason: work.reason,
          });
          if (inclusion) {
            includedEntryIds.add(existingEntry.id);
            candidates.push({ entry: existingEntry, inclusion, linkedExisting: true });
          }
          continue;
        }

        const created = await opts.library.create(userId, p.plan, {
          contentState: 'metadata-only',
          origin: 'ai',
          metadata: structuredClone(work.record),
        });
        await opts.library.setMetadataOnlyRecord(userId, created.id);
        const inclusion = await opts.library.include(userId, body.projectId, created.id, {
          status: 'candidate',
          origin: 'ai',
          reason: work.reason,
        });
        if (inclusion) {
          includedEntryIds.add(created.id);
          candidates.push({ entry: created, inclusion, linkedExisting: false });
        }
      }

      res.json({
        projectId: body.projectId,
        candidates,
        queries: result.output.queries,
        skippedCount,
        discardedCount: result.output.discardedCount,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  const INTERPRET_PRIORITY_DIMENSIONS = new Set(['findings', 'limitations', 'methodology', 'population-sample']);

  async function loadAcceptedEvidenceContext(
    userId: string,
    projectId: string,
    maxPassages: number,
    prioritizeInterpretation = false,
  ): Promise<{ passages: ObservePassage[]; evidenceState: ObserveEvidenceState }> {
    if (!opts.library) {
      throw new AiHttpError(503, 'no-model', 'This server cannot read the evidence library for AI.');
    }
    const inclusions = await opts.library.listInclusions(userId, projectId);
    const acceptedInclusions = inclusions.filter((inc) => inc.status === 'accepted');

    const allItems: ObserveEvidenceItemInput[] = [];
    const prioritizedPassages: ObservePassage[] = [];
    const verifiedPassages: ObservePassage[] = [];
    const acceptedPassages: ObservePassage[] = [];

    for (const inc of acceptedInclusions) {
      const [entry, record] = await Promise.all([
        opts.library.get(userId, inc.entryId),
        opts.library.getRecord(userId, inc.entryId),
      ]);
      if (!entry || !record) continue;
      const entryTitle =
        typeof entry.metadata.title === 'string' && entry.metadata.title.trim().length > 0
          ? entry.metadata.title.trim()
          : undefined;
      for (const dim of record.dimensions) {
        for (const item of dim.items) {
          allItems.push({
            entryId: item.entryId,
            reviewStatus: item.reviewStatus,
            anchor: item.anchor,
          });
          if (
            (item.reviewStatus === 'accepted' || item.reviewStatus === 'verified') &&
            item.anchor &&
            item.anchor.libraryEntryId === item.entryId
          ) {
            const passage: ObservePassage = {
              entryId: item.entryId,
              ...(entryTitle ? { entryTitle } : {}),
              dimensionId: dim.dimensionId,
              text: item.text,
              reviewStatus: item.reviewStatus,
              anchor: item.anchor,
            };
            if (prioritizeInterpretation && INTERPRET_PRIORITY_DIMENSIONS.has(dim.dimensionId)) {
              if (item.reviewStatus === 'verified') prioritizedPassages.unshift(passage);
              else prioritizedPassages.push(passage);
            } else if (item.reviewStatus === 'verified') {
              verifiedPassages.push(passage);
            } else {
              acceptedPassages.push(passage);
            }
          }
        }
      }
    }

    return {
      passages: [...prioritizedPassages, ...verifiedPassages, ...acceptedPassages].slice(0, maxPassages),
      evidenceState: {
        inclusions: inclusions.map((inc) => ({ entryId: inc.entryId, status: inc.status })),
        items: allItems,
      },
    };
  }

  /**
   * Propose cross-paper observations and optional Theme_Card / connector
   * proposals for a project (Requirements 17.5, 17.6, 17.8, 17.9, 17.11,
   * 17.12, 18.6; design D8).
   *
   * Pro-gated with a 60-second timeout; sends at most 20 passages from
   * `accepted`/`verified` Evidence_Items of `accepted` Project_Inclusions;
   * returns proposals only and writes nothing to the library or project
   * database as computed agreement.
   */
  router.post('/observe', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(observeRequestSchema, req.body);
      const userId = res.locals.userId as string;

      // Requirement 17.11: block before reading library or touching the model.
      const plan = await planOf(userId);
      if (!PLAN_DEFINITIONS[plan].features.includes('ai.observe')) {
        throw new AiHttpError(403, 'upgrade', 'Your plan does not include this AI feature.', 'ai.observe');
      }
      if (!opts.library) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read the evidence library for AI.');
      }

      const content = await projectFor(userId, body.projectId);
      const { passages, evidenceState } = await loadAcceptedEvidenceContext(
        userId,
        body.projectId,
        OBSERVE_PASSAGES_MAX,
      );

      const { p, result } = await runFeature(req, res, 'ai.observe', 'fast', timeouts.observe, (model, signal) =>
        observeProject(model, { canvas: content.canvas, passages, evidenceState }, signal),
      );

      // Proposals only — nothing is written to the database (Requirements 17.8, 17.9).
      res.json({
        projectId: body.projectId,
        observations: result.output,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Compare researcher findings against accepted Evidence Library passages (`ai.interpret`, M3 §8c). */
  router.post('/interpret', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(interpretRequestSchema, req.body);
      const userId = res.locals.userId as string;
      if (!opts.library) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read the evidence library for AI.');
      }

      const content = await projectFor(userId, body.projectId);
      const { passages, evidenceState } = await loadAcceptedEvidenceContext(
        userId,
        body.projectId,
        INTERPRET_PASSAGES_MAX,
        true,
      );

      const { p, result } = await runFeature(req, res, 'ai.interpret', 'smart', timeouts.interpret, (model, signal) =>
        interpretFindings(
          model,
          {
            canvas: content.canvas,
            graph: content.graph,
            ...(body.findingIds ? { findingIds: body.findingIds } : {}),
            passages,
            evidenceState,
          },
          signal,
        ),
      );

      res.json({
        projectId: body.projectId,
        findingIds: result.output.findingIds,
        summary: result.output.summary,
        limitations: result.output.limitations,
        comparisons: result.output.comparisons,
        interpretations: result.output.interpretations,
        discardedCount: result.output.discardedCount,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Propose span-anchored candidate codes for a transcript (`ai.code`, M7 §6a). */
  router.post('/code', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(codeRequestSchema, req.body);
      const userId = res.locals.userId as string;
      if (!opts.qualitative) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read transcripts for AI.');
      }

      const content = await projectFor(userId, body.projectId);
      let transcript;
      try {
        transcript = await opts.qualitative.loadTranscript(
          userId,
          body.projectId,
          body.datasetId,
          body.versionNumber,
        );
      } catch (error) {
        if (error instanceof QualitativeError) {
          throw new AiHttpError(
            error.status === 404 ? 404 : 422,
            'invalid',
            error.message,
          );
        }
        throw error;
      }

      const { p, result } = await runFeature(req, res, 'ai.code', 'smart', timeouts.code, (model, signal) =>
        codeTranscript(
          model,
          {
            projectTitle: content.canvas.title,
            datasetTitle: transcript.title,
            datasetVersionNumber: transcript.datasetVersionNumber,
            rows: transcript.rows,
            ...(body.rowIndexes ? { rowIndexes: body.rowIndexes } : {}),
            ...(body.guidance ? { guidance: body.guidance } : {}),
          },
          signal,
        ),
      );

      const persisted = await opts.qualitative.createAiCandidates(userId, body.projectId, userId, {
        datasetId: body.datasetId,
        versionNumber: transcript.datasetVersionNumber,
        aiModel: p.model.id,
        proposals: result.output.codes.map((c) => ({
          rowIndex: c.rowIndex,
          startOffset: c.startOffset,
          endOffset: c.endOffset,
          quote: c.quote,
          label: c.label,
          ...(c.notes ? { notes: c.notes } : {}),
        })),
      });

      res.json({
        projectId: body.projectId,
        datasetId: transcript.datasetId,
        datasetVersionNumber: transcript.datasetVersionNumber,
        dataSha256: transcript.dataSha256,
        summary: result.output.summary,
        codes: persisted.codes,
        discardedCount: result.output.discardedCount + persisted.discardedCount,
        codedRows: result.output.codedRows,
        totalRows: result.output.totalRows,
        ...(await meta(p)),
      });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Transcribe and diarize an audio or video dataset (`ai.transcribe`, M8 §6b). */
  router.post('/transcribe', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(transcribeRequestSchema, req.body);
      const userId = res.locals.userId as string;
      if (!opts.datasets) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read media datasets for AI.');
      }

      const content = await projectFor(userId, body.projectId);
      let dataset;
      let source;
      try {
        dataset = await opts.datasets.get(userId, body.projectId, body.datasetId);
        if (dataset.kind !== 'media') {
          throw new AiHttpError(422, 'invalid', 'Only uploaded audio or video datasets can be transcribed.');
        }
        source = await opts.datasets.readSource(userId, body.projectId, body.datasetId);
      } catch (error) {
        if (error instanceof AiHttpError) throw error;
        if (error instanceof DatasetError) {
          throw new AiHttpError(error.status === 404 ? 404 : 422, 'invalid', error.message);
        }
        throw error;
      }
      if (!/^(audio|video)\//i.test(source.mime)) {
        throw new AiHttpError(422, 'invalid', 'Only audio and video files can be transcribed.');
      }

      const { p, result } = await runFeature(
        req,
        res,
        'ai.transcribe',
        'smart',
        timeouts.transcribe,
        (model, signal) =>
          transcribeMedia(
            model,
            {
              projectTitle: content.canvas.title,
              datasetTitle: dataset.title,
              sourceFileName: source.fileName,
              mediaType: source.mime,
              mediaBytes: source.bytes,
              ...(body.guidance ? { guidance: body.guidance } : {}),
            },
            signal,
          ),
      );

      let version;
      try {
        version = await opts.datasets.createTranscriptVersion(
          userId,
          body.projectId,
          body.datasetId,
          userId,
          {
            segments: result.output.segments,
            label: 'AI transcript',
            log: {
              type: 'transcript-created',
              source: 'ai',
              model: p.model.id,
              summary: result.output.summary,
              segmentCount: result.output.segments.length,
              discardedCount: result.output.discardedCount,
              durationMs: result.output.durationMs,
              ...(body.guidance ? { guidance: body.guidance } : {}),
            },
          },
        );
      } catch (error) {
        if (error instanceof DatasetError) {
          throw new AiHttpError(error.status === 404 ? 404 : 422, 'invalid', error.message);
        }
        throw error;
      }

      const payload: TranscribeResponse = {
        projectId: body.projectId,
        datasetId: dataset.id,
        datasetVersionNumber: version.versionNumber,
        dataSha256: version.dataSha256,
        summary: result.output.summary,
        segments: result.output.segments,
        discardedCount: result.output.discardedCount,
        rows: version.rowCount,
        durationMs: result.output.durationMs,
        ...(await meta(p)),
      };
      res.json(payload);
    } catch (error) {
      fail(res, error);
    }
  });

  /** Translate a natural-language dataset question into an inspectable analysis plan (`ai.query`, M8 §7). */
  router.post('/query-plan', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(queryRequestSchema, req.body);
      const userId = res.locals.userId as string;
      if (!opts.datasets) {
        throw new AiHttpError(503, 'no-model', 'This server cannot read datasets for AI.');
      }

      const content = await projectFor(userId, body.projectId);
      let dataset;
      let version;
      try {
        dataset = await opts.datasets.get(userId, body.projectId, body.datasetId);
        const latest = dataset.versions[dataset.versions.length - 1];
        const versionNumber = body.versionNumber ?? latest?.versionNumber;
        if (versionNumber === undefined) {
          throw new AiHttpError(422, 'invalid', 'Upload a dataset version before asking about it.');
        }
        version = await opts.datasets.getVersion(userId, body.projectId, body.datasetId, versionNumber);
      } catch (error) {
        if (error instanceof AiHttpError) throw error;
        if (error instanceof DatasetError) {
          throw new AiHttpError(error.status === 404 ? 404 : 422, 'invalid', error.message);
        }
        throw error;
      }

      const canvas = content.graph as unknown as Canvas;
      const columnInfo = version.columns.map((column) => {
        const variable = column.variableNodeId
          ? canvas.nodes.find((n) => n.id === column.variableNodeId)
          : undefined;
        const level = variable?.fields?.measurementLevel;
        const role = variable?.fields?.role;
        return {
          name: column.name,
          inferredType: column.inferredType,
          variableTitle: variable?.title.trim() || null,
          measurementLevel: typeof level === 'string' ? level : null,
          role: typeof role === 'string' ? role : null,
        };
      });

      const { p, result } = await runFeature(req, res, 'ai.query', 'smart', timeouts.query, (model, signal) =>
        proposeQueryPlan(
          model,
          {
            projectTitle: content.title || content.canvas.title,
            datasetTitle: dataset.title,
            datasetVersionNumber: version.versionNumber,
            datasetKind: dataset.kind,
            rowCount: version.table.rows.length,
            columns: columnInfo,
            query: body.query,
          },
          signal,
        ),
      );

      const validated = validateQueryPlan(result.output, {
        canvas,
        datasetKind: dataset.kind,
        datasetColumns: version.columns.map((c) => ({
          name: c.name,
          variableNodeId: c.variableNodeId,
          ordinal: c.ordinal,
          inferredType: c.inferredType,
        })),
        version,
        datasetTitle: dataset.title,
        query: body.query,
      });
      const payload: QueryPlanResponse = {
        projectId: body.projectId,
        datasetId: dataset.id,
        datasetVersionNumber: version.versionNumber,
        dataSha256: version.dataSha256,
        datasetTitle: dataset.title,
        query: body.query,
        plan: validated.plan,
        gate: validated.gate,
        ...(await meta(p)),
      };
      res.json(payload);
    } catch (error) {
      fail(res, error);
    }
  });

  /** Propose a consistency-checked candidate methodology subgraph (`ai.methodology`, M2 §7b). */
  router.post('/methodology', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(methodologyRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.methodology', 'smart', timeouts.methodology, (model, signal) =>
        proposeMethodology(model, body, signal),
      );
      res.json({ ...result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** Explain a deterministic methodology warning and propose alternatives (`ai.methodology`, M2 §7). */
  router.post('/methodology/explain', json, async (req, res) => {
    try {
      await limit(res);
      const body = parse(methodologyExplainRequestSchema, req.body);
      const { p, result } = await runFeature(req, res, 'ai.methodology', 'fast', timeouts.methodology, (model, signal) =>
        explainMethodologyIssue(model, body, signal),
      );
      res.json({ ...result.output, ...(await meta(p)) });
    } catch (error) {
      fail(res, error);
    }
  });

  /** How many suggestions the person kept; not rate limited or counted. */
  router.post('/feedback', json, async (req, res) => {
    try {
      const body = parse(feedbackRequestSchema, req.body);
      await opts.store.recordFeedback(res.locals.userId as string, body.feature, body.offered, body.accepted);
      res.status(204).end();
    } catch (error) {
      fail(res, error);
    }
  });

  /**
   * Try the models this person's AI features run on with a one-word prompt,
   * and report what each provider says. Not counted against the allowance.
   */
  router.post('/test', async (req, res) => {
    try {
      await limit(res);
      const userId = res.locals.userId as string;
      const plan = await planOf(userId);
      const results: AiTestResult[] = [];
      const seen = new Set<string>();
      for (const role of ['fast', 'smart'] as const) {
        let p: Prepared;
        try {
          p = await resolveCall(userId, plan, role);
        } catch (error) {
          results.push({ role, modelId: null, label: null, ok: false, message: toHttpError(error).message, ms: 0 });
          continue;
        }
        if (seen.has(p.model.id)) continue;
        seen.add(p.model.id);
        const started = Date.now();
        try {
          const reply = await withTimeLimit(req, res, timeouts.test, (signal) => pingModel(p.languageModel, signal));
          results.push({ role, modelId: p.model.id, label: p.model.label, ok: true, message: `Answered “${reply.slice(0, 40)}”`, ms: Date.now() - started });
        } catch (error) {
          logFailure('test', p.model, error);
          results.push({ role, modelId: p.model.id, label: p.model.label, ok: false, message: toHttpError(error, p.model).message, ms: Date.now() - started });
        }
      }
      res.json({ results });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}

const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };
