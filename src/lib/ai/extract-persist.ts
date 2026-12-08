/**
 * Persistence and pipeline adapter for `ai.extract` (Requirements 6.4, 11.4,
 * 11.5, 11.9, 11.15, 12.9, 12.10; design D8).
 *
 * Shared by:
 *   - `POST /api/ai/extract` in `src/lib/ai/routes.ts`
 *   - the `extracting` Pipeline_Stage via {@link createAiEvidenceExtractor}
 *
 * Keeps `extract-validate.ts` strictly pure while centralising provenance
 * stamping, Evidence_Record merging, and store persistence in one place.
 */

import type { LanguageModel } from 'ai';

import { PROVENANCE_MODEL_MAX } from '../../data/limits';
import { extractedProvenance } from '../../data/model/provenance';
import type { Dimension, DimensionId, EvidenceItem, EvidenceRecord } from '../evidence-record';
import type { EvidenceExtractor, StageDeps, StageInput } from '../ingestion';
import type { LibraryEntry, LibraryStore } from '../library-store';
import { keySourceFor, resolveModel } from './access';
import { monthWindow } from './ai-store';
import type { AiStore } from './ai-store';
import type { ExtractOutput } from './contracts';
import { validateExtractOutput } from './extract-validate';
import type { DiscardedExtractItem, ExtractDiscardReason } from './extract-validate';
import type {
  ExtractablePaperText,
  ValidateExtractResult,
  ValidatedDimensionState,
} from './extract-validate';
import { extractEvidence } from './features';
import { deriveKeyFromSecret, openKey } from './keys';
import {
  AI_PROVIDERS,
  KEYED_PROVIDERS,
  estimateCostMicros,
  modelCatalog,
} from './models';
import type { AiModel, AiProvider, KeyedProvider } from './models';
import { PLAN_DEFINITIONS, planAllows } from './plans';
import type { AiFeature, Plan } from './plans';
import { languageModelFor } from './providers';
import type { AiEnv } from './providers';

/* -------------------------------------------------------------------------- */
/* Pure merge + store persistence                                             */
/* -------------------------------------------------------------------------- */

export interface ApplyExtractParams {
  readonly existingRecord: EvidenceRecord;
  readonly validated: ValidateExtractResult;
  /** Human-readable model label recorded on Extracted_Provenance. */
  readonly model: string;
  /** ISO timestamp recorded on Extracted_Provenance. */
  readonly nowIso: string;
}

export interface ApplyExtractResult {
  readonly record: EvidenceRecord;
  readonly addedItems: readonly EvidenceItem[];
}

/**
 * Merge validated `ai.extract` output onto an existing `EvidenceRecord`
 * without mutating any existing items or any Researcher-set Dimension_States
 * (Requirements 11.5, 11.16, 11.17, 12.9, 12.10).
 *
 * Pure: returns a new `EvidenceRecord` and the list of newly created
 * `candidate` items.
 */
export function applyExtractOutput(params: ApplyExtractParams): ApplyExtractResult {
  const { existingRecord, validated, model, nowIso } = params;
  const safeModel = (model.trim() || 'unknown').slice(0, PROVENANCE_MODEL_MAX);

  const addedItems: EvidenceItem[] = [];
  const addedByDim = new Map<DimensionId, EvidenceItem[]>();

  for (const item of validated.survivingItems) {
    const provenance = extractedProvenance(item.anchor, {
      by: 'ai',
      ai: {
        feature: 'ai.extract',
        model: safeModel,
        acceptedAt: nowIso,
      },
    });

    const created: EvidenceItem = {
      id: item.id,
      entryId: item.entryId,
      dimensionId: item.dimensionId,
      text: item.text,
      itemKind: item.itemKind,
      confidence: item.confidence,
      reviewStatus: 'candidate',
      ...(item.variableRole !== undefined ? { variableRole: item.variableRole } : {}),
      ...(item.derivesFrom !== undefined ? { derivesFrom: [...item.derivesFrom] } : {}),
      anchor: { ...item.anchor },
      provenance,
    };

    addedItems.push(created);
    const list = addedByDim.get(item.dimensionId) ?? [];
    list.push(created);
    addedByDim.set(item.dimensionId, list);
  }

  const stateByDim = new Map<DimensionId, ValidatedDimensionState>(
    validated.dimensionStates.map((s) => [s.dimensionId, s]),
  );

  const nextDimensions: Dimension[] = existingRecord.dimensions.map((dim) => {
    const added = addedByDim.get(dim.dimensionId) ?? [];
    const stateUpdate = stateByDim.get(dim.dimensionId);
    if (added.length === 0 && !stateUpdate) return dim;

    const nextDim: Dimension = {
      dimensionId: dim.dimensionId,
      state: stateUpdate ? stateUpdate.state : dim.state,
      setByResearcher: dim.setByResearcher,
      items: [...dim.items, ...added],
    };

    if (stateUpdate) {
      if (stateUpdate.state !== 'found' && stateUpdate.reason !== undefined) {
        nextDim.reason = stateUpdate.reason;
      }
    } else if (dim.reason !== undefined) {
      nextDim.reason = dim.reason;
    }

    return nextDim;
  });

  return {
    record: { entryId: existingRecord.entryId, dimensions: nextDimensions },
    addedItems,
  };
}

export interface PersistExtractParams {
  readonly store: Pick<LibraryStore, 'getRecord' | 'putRecord'>;
  readonly userId: string;
  readonly entryId: string;
  readonly paperText: ExtractablePaperText;
  readonly output: ExtractOutput;
  readonly model: string;
  readonly nowIso?: string;
  readonly nextId?: () => string;
}

export interface PersistExtractResult {
  readonly record: EvidenceRecord;
  readonly addedItems: readonly EvidenceItem[];
  readonly updatedDimensions: readonly ValidatedDimensionState[];
  readonly discardedCount: number;
  /** Discarded proposals counted by reason, for user-facing summaries. */
  readonly discardedByReason: Partial<Record<ExtractDiscardReason, number>>;
}

/**
 * Validate raw `ai.extract` output against the entry's highest Paper_Text
 * version and existing Evidence_Record, then persist surviving `candidate`
 * items and accepted Dimension_States in one store write.
 *
 * Returns `null` when the entry no longer exists (or is not owned by `userId`).
 */
export async function persistExtractOutput(
  params: PersistExtractParams,
): Promise<PersistExtractResult | null> {
  const { store, userId, entryId, paperText, output, model, nextId } = params;
  const existingRecord = await store.getRecord(userId, entryId);
  if (!existingRecord) return null;

  const validated = validateExtractOutput(output, {
    entryId,
    paperText,
    existingRecord,
    ...(nextId ? { nextId } : {}),
  });

  const nowIso = params.nowIso ?? new Date().toISOString();
  const applied = applyExtractOutput({ existingRecord, validated, model, nowIso });

  let savedRecord = applied.record;
  if (applied.addedItems.length > 0 || validated.dimensionStates.length > 0) {
    const stored = await store.putRecord(userId, entryId, applied.record);
    if (!stored) return null;
    savedRecord = stored;
  }

  return {
    record: savedRecord,
    addedItems: applied.addedItems,
    updatedDimensions: validated.dimensionStates,
    discardedCount: validated.discardedItems.length,
    discardedByReason: countDiscardReasons(validated.discardedItems),
  };
}

function countDiscardReasons(
  items: readonly DiscardedExtractItem[],
): Partial<Record<ExtractDiscardReason, number>> {
  const counts: Partial<Record<ExtractDiscardReason, number>> = {};
  for (const { reason } of items) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}

/* -------------------------------------------------------------------------- */
/* Pipeline EvidenceExtractor backed by `ai.extract`                          */
/* -------------------------------------------------------------------------- */

/** Default time limit for one `ai.extract` call inside the ingestion pipeline. */
export const EXTRACT_TIMEOUT_MS = 150_000;

export interface AiEvidenceExtractorOptions {
  readonly aiStore: AiStore;
  readonly env: AiEnv;
  /** Secret used to derive the AES key for opening user-saved API keys. */
  readonly keySecret?: string;
  /** Pre-derived CryptoKey (takes precedence over `keySecret` when supplied). */
  readonly cryptoKey?: CryptoKey;
  /** Fallback plan when the user has none recorded in `aiStore`. */
  readonly defaultPlan?: Plan;
  /** Swappable for tests: builds the callable LanguageModel. */
  readonly buildModel?: (model: AiModel, apiKey: string, env: AiEnv) => LanguageModel;
  /** Swappable for tests: Plan_Gate check (defaults to `planAllows`). */
  readonly planAllows?: (plan: Plan, feature: AiFeature) => boolean;
  /** Time limit in milliseconds for one extraction call. */
  readonly timeoutMs?: number;
  /** Deterministic ID generator for surviving items (optional, for tests). */
  readonly nextId?: () => string;
}

function isKeyedProvider(value: string): value is KeyedProvider {
  return (KEYED_PROVIDERS as readonly string[]).includes(value);
}

/**
 * Build the production {@link EvidenceExtractor} plugged into the `extracting`
 * Pipeline_Stage (Requirements 6.4, 11.4, 11.5, 11.9, 11.11–11.13, 11.15,
 * 12.9, 12.10).
 *
 * Behaviour:
 * - Metadata-only entries return immediately with zero model calls and zero
 *   AI action charge (Requirement 6.4).
 * - Plan refusal (`planAllows(plan, 'ai.extract') === false`) or zero remaining
 *   monthly allowance (when not using the user's own key) returns cleanly,
 *   leaving every `pending` Dimension in `pending` with zero charge
 *   (Requirement 11.9).
 * - No configured model/key returns cleanly, leaving Dimensions `pending`.
 * - A model failure, timeout, or unparseable output throws without recording
 *   usage; `extracting()` in `ingestion.ts` catches it, leaves Dimensions
 *   `pending`, keeps stored items untouched, and continues the job
 *   (Requirement 11.15).
 */
export function createAiEvidenceExtractor(opts: AiEvidenceExtractorOptions): EvidenceExtractor {
  const catalog = modelCatalog(opts.env);
  const appProviders = new Set(
    AI_PROVIDERS.filter((p) => opts.env.appKeys[p]),
  ) as ReadonlySet<AiProvider>;
  const buildModel = opts.buildModel ?? languageModelFor;
  const checkPlanAllows = opts.planAllows ?? planAllows;
  const defaultPlan: Plan = opts.defaultPlan ?? 'free';
  const timeoutMs = opts.timeoutMs ?? EXTRACT_TIMEOUT_MS;

  let cachedKey: Promise<CryptoKey> | undefined;
  const getCryptoKey = (): Promise<CryptoKey> => {
    if (opts.cryptoKey) return Promise.resolve(opts.cryptoKey);
    cachedKey ??= deriveKeyFromSecret(opts.keySecret || 'root-development-only-secret');
    return cachedKey;
  };

  return {
    async extract(entry: LibraryEntry, deps: StageDeps, input?: StageInput): Promise<void> {
      // Requirement 6.4: metadata-only entries send nothing and charge zero.
      if (entry.contentState === 'metadata-only') return;
      if (!input) return;

      const userId = input.userId;
      const plan = (await opts.aiStore.getPlan(userId)) ?? input.context.plan ?? defaultPlan;

      // Requirement 11.9: Plan_Gate refusal leaves Dimensions `pending` with zero charge.
      if (!checkPlanAllows(plan, 'ai.extract')) return;

      // Read the highest-numbered Paper_Text version (Requirement 11.6, 11.13).
      const paperText = await deps.store.getLatestPaperText(userId, entry.id);
      if (!paperText) return;

      const keys = await opts.aiStore.listKeys(userId);
      const access = {
        catalog,
        plan,
        appProviders,
        ownProviders: new Set(keys.map((k) => k.provider)),
      };
      const model = resolveModel(
        access,
        {
          userModelId: await opts.aiStore.getModelId(userId),
          fastModelId: opts.env.defaultModelId ?? null,
          smartModelId: opts.env.smartModelId ?? null,
        },
        'fast',
      );
      const source = model ? keySourceFor(model, access) : null;
      if (!model || !source) return;

      const ownKey = source === 'own';
      const nowIso = deps.clock.now();
      const nowDate = new Date(nowIso);

      // Requirement 11.9: zero allowance remaining leaves Dimensions `pending` with zero charge.
      if (!ownKey) {
        const window = monthWindow(nowDate);
        const used = await opts.aiStore.countActions(userId, window.start);
        if (used >= PLAN_DEFINITIONS[plan].monthlyActions) return;
      }

      let apiKey: string;
      if (ownKey && isKeyedProvider(model.provider)) {
        const sealed = await opts.aiStore.getKey(userId, model.provider);
        if (!sealed) return;
        try {
          apiKey = await openKey(await getCryptoKey(), userId, sealed);
        } catch {
          return;
        }
      } else {
        apiKey = opts.env.appKeys[model.provider] ?? '';
      }

      const languageModel = buildModel(model, apiKey, opts.env);
      const title =
        typeof entry.metadata.title === 'string' && entry.metadata.title.trim().length > 0
          ? entry.metadata.title.trim()
          : undefined;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('Extraction timed out.')), timeoutMs);
      let result: Awaited<ReturnType<typeof extractEvidence>>;
      try {
        result = await extractEvidence(
          languageModel,
          { paperText, ...(title ? { title } : {}) },
          controller.signal,
        );
      } finally {
        clearTimeout(timer);
      }

      await opts.aiStore.recordUsage({
        userId,
        feature: 'ai.extract',
        provider: model.provider,
        model: model.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costMicros: estimateCostMicros(model, result.usage),
        ownKey,
      });

      await persistExtractOutput({
        store: deps.store,
        userId,
        entryId: entry.id,
        paperText,
        output: result.output,
        model: model.label,
        nowIso,
        ...(opts.nextId ? { nextId: opts.nextId } : {}),
      });
    },
  };
}
