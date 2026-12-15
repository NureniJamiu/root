/**
 * Client-side state for the Observations_Panel (Requirements 17.2, 17.5,
 * 17.6, 17.10, 17.12).
 *
 * Holds per-project:
 *   - Persisted dismissed observation fingerprints (`key -> fingerprint`)
 *   - Most recent AI Observations (`ai.observe`) + loading/error state
 *
 * Keeping this in a small zustand store lets the closed header control show
 * the exact `Current_Observation` count (deterministic + AI, minus dismissed)
 * without ever opening the panel (Requirements 17.1, 17.2).
 */

import { create } from 'zustand';

import type { ObserveItem, ReviewIssue } from '../lib/ai/contracts';
import { dropUncitedObservations } from '../lib/ai/observe-validate';
import type { ObserveEvidenceState } from '../lib/ai/observe-validate';
import { aiConfigActions } from '../ai/aiConfig';
import { AiRequestError, aiApi } from '../ai/api';
import * as observationsApi from './api';
import { hashFingerprint } from './deterministic';

export interface AiObservationEntry {
  readonly key: string;
  readonly fingerprint: string;
  readonly item: ObserveItem;
}

export interface ProjectAiObservationsState {
  readonly items: readonly AiObservationEntry[];
  readonly modelLabel: string;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface ProjectAiReviewState {
  readonly items: readonly ReviewIssue[];
  readonly modelLabel: string;
  readonly checkedAt: string | null;
  readonly loading: boolean;
  readonly error: string | null;
}

export interface ObservationsState {
  readonly dismissedByProject: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly loadedDismissalsByProject: Readonly<Record<string, boolean>>;
  readonly aiByProject: Readonly<Record<string, ProjectAiObservationsState>>;
  readonly reviewByProject: Readonly<Record<string, ProjectAiReviewState>>;
}

const EMPTY_DISMISSED: Readonly<Record<string, string>> = {};
const EMPTY_AI_STATE: ProjectAiObservationsState = {
  items: [],
  modelLabel: '',
  loading: false,
  error: null,
};
const EMPTY_REVIEW_STATE: ProjectAiReviewState = {
  items: [],
  modelLabel: '',
  checkedAt: null,
  loading: false,
  error: null,
};

function initialState(): ObservationsState {
  return {
    dismissedByProject: {},
    loadedDismissalsByProject: {},
    aiByProject: {},
    reviewByProject: {},
  };
}

export const useObservationsStore = create<ObservationsState>(initialState);

/** Build a stable key and fingerprint for one AI Observation item. */
export function toAiObservationEntry(item: ObserveItem, index: number): AiObservationEntry {
  const payload = JSON.stringify({
    title: item.title,
    text: item.text,
    citedAnchors: item.citedAnchors,
    themes: item.themes ?? [],
    connectors: item.connectors ?? [],
  });
  const fingerprint = hashFingerprint(payload);
  const key = `ai:${index}:${hashFingerprint(`${item.title}:${item.citedAnchors.map((a) => `${a.libraryEntryId}:${a.page}:${a.start}`).join(',')}`)}`;
  return { key, fingerprint, item };
}

export function getProjectDismissed(
  state: ObservationsState,
  projectId: string | null | undefined,
): Readonly<Record<string, string>> {
  if (!projectId) return EMPTY_DISMISSED;
  return state.dismissedByProject[projectId] ?? EMPTY_DISMISSED;
}

export function getProjectAiObservations(
  state: ObservationsState,
  projectId: string | null | undefined,
): ProjectAiObservationsState {
  if (!projectId) return EMPTY_AI_STATE;
  return state.aiByProject[projectId] ?? EMPTY_AI_STATE;
}

export function getProjectAiReview(
  state: ObservationsState,
  projectId: string | null | undefined,
): ProjectAiReviewState {
  if (!projectId) return EMPTY_REVIEW_STATE;
  return state.reviewByProject[projectId] ?? EMPTY_REVIEW_STATE;
}

export const observationsActions = {
  reset(): void {
    useObservationsStore.setState(initialState());
  },

  setDismissedMap(projectId: string, dismissed: Readonly<Record<string, string>>): void {
    useObservationsStore.setState((prev) => ({
      dismissedByProject: {
        ...prev.dismissedByProject,
        [projectId]: { ...dismissed },
      },
      loadedDismissalsByProject: {
        ...prev.loadedDismissalsByProject,
        [projectId]: true,
      },
    }));
  },

  /** Load persisted dismissals for `projectId` (best-effort; never throws on mount). */
  async loadDismissed(projectId: string, signal?: AbortSignal): Promise<void> {
    if (!projectId) return;
    try {
      const list = await observationsApi.listDismissedObservations(projectId, signal);
      const map: Record<string, string> = {};
      for (const row of list) {
        map[row.key] = row.fingerprint;
      }
      observationsActions.setDismissedMap(projectId, map);
    } catch {
      /* keep current state on transient failure */
    }
  },

  /**
   * Dismiss an observation for `projectId`, updating local state immediately
   * and persisting via `POST /api/projects/:pid/observations/dismiss` (Req 17.10).
   */
  async dismiss(projectId: string, key: string, fingerprint: string): Promise<boolean> {
    if (!projectId) return false;
    const prevMap = useObservationsStore.getState().dismissedByProject[projectId] ?? {};
    const hadPrevious = Object.prototype.hasOwnProperty.call(prevMap, key);
    const previousFp = prevMap[key];

    useObservationsStore.setState((prev) => ({
      dismissedByProject: {
        ...prev.dismissedByProject,
        [projectId]: {
          ...(prev.dismissedByProject[projectId] ?? {}),
          [key]: fingerprint,
        },
      },
    }));

    try {
      await observationsApi.dismissObservation(projectId, key, fingerprint);
      return true;
    } catch {
      // Revert optimistic dismissal if persistence fails.
      useObservationsStore.setState((prev) => {
        const current = { ...(prev.dismissedByProject[projectId] ?? {}) };
        if (hadPrevious && previousFp !== undefined) {
          current[key] = previousFp;
        } else {
          delete current[key];
        }
        return {
          dismissedByProject: {
            ...prev.dismissedByProject,
            [projectId]: current,
          },
        };
      });
      return false;
    }
  },

  /**
   * Request AI observations for `projectId` (`POST /api/ai/observe`).
   * On failure or 60 s timeout, preserves previously shown AI observations and
   * records an error message (Requirement 17.12).
   */
  async runAiObserve(
    projectId: string,
    opts?: {
      readonly evidenceState?: ObserveEvidenceState;
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
    },
  ): Promise<readonly AiObservationEntry[] | null> {
    if (!projectId) return null;

    useObservationsStore.setState((prev) => {
      const existing = prev.aiByProject[projectId] ?? EMPTY_AI_STATE;
      return {
        aiByProject: {
          ...prev.aiByProject,
          [projectId]: {
            ...existing,
            loading: true,
            error: null,
          },
        },
      };
    });

    try {
      const response = await observationsApi.requestAiObservations(projectId, {
        ...(opts?.signal ? { signal: opts.signal } : {}),
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      });
      if (response.allowance) {
        aiConfigActions.setAllowance(response.allowance);
      }
      // Requirement 17.6: drop any uncited passage / observation silently when evidence state is known.
      const filtered = opts?.evidenceState
        ? dropUncitedObservations(response.observations, opts.evidenceState)
        : response.observations;
      const entries = filtered.map((item, idx) => toAiObservationEntry(item, idx));
      const modelLabel = response.model ?? '';

      useObservationsStore.setState((prev) => ({
        aiByProject: {
          ...prev.aiByProject,
          [projectId]: {
            items: entries,
            modelLabel,
            loading: false,
            error: null,
          },
        },
      }));
      return entries;
    } catch (err) {
      const message =
        err instanceof observationsApi.ObservationRequestError
          ? err.code === 'aborted'
            ? null
            : err.message
          : observationsApi.OBSERVE_FAILURE_MESSAGE;

      // Requirement 17.12: leave previously shown AI Observations unchanged.
      useObservationsStore.setState((prev) => {
        const existing = prev.aiByProject[projectId] ?? EMPTY_AI_STATE;
        return {
          aiByProject: {
            ...prev.aiByProject,
            [projectId]: {
              ...existing,
              loading: false,
              error: message,
            },
          },
        };
      });
      return null;
    }
  },

  clearAiError(projectId: string): void {
    useObservationsStore.setState((prev) => {
      const existing = prev.aiByProject[projectId];
      if (!existing) return prev;
      return {
        aiByProject: {
          ...prev.aiByProject,
          [projectId]: { ...existing, error: null },
        },
      };
    });
  },

  /** Store a completed AI review result (shared between `AiPanel` Gap check and `ReadinessDrawer`). */
  setAiReview(projectId: string, items: readonly ReviewIssue[], modelLabel: string): void {
    if (!projectId) return;
    useObservationsStore.setState((prev) => ({
      reviewByProject: {
        ...prev.reviewByProject,
        [projectId]: {
          items,
          modelLabel,
          checkedAt: new Date().toISOString(),
          loading: false,
          error: null,
        },
      },
    }));
  },

  /** Run `POST /api/ai/review` and cache the result for both `ReadinessDrawer` and `AiPanel`. */
  async runAiReview(
    projectId: string,
    signal?: AbortSignal,
  ): Promise<readonly ReviewIssue[] | null> {
    if (!projectId) return null;

    useObservationsStore.setState((prev) => {
      const existing = prev.reviewByProject[projectId] ?? EMPTY_REVIEW_STATE;
      return {
        reviewByProject: {
          ...prev.reviewByProject,
          [projectId]: { ...existing, loading: true, error: null },
        },
      };
    });

    try {
      const res = await aiApi.review(projectId, signal);
      aiConfigActions.setAllowance(res.allowance);
      useObservationsStore.setState((prev) => ({
        reviewByProject: {
          ...prev.reviewByProject,
          [projectId]: {
            items: res.issues,
            modelLabel: res.model.label,
            checkedAt: new Date().toISOString(),
            loading: false,
            error: null,
          },
        },
      }));
      return res.issues;
    } catch (err) {
      const message =
        err instanceof AiRequestError
          ? err.code === 'aborted'
            ? null
            : err.message
          : 'The AI semantic check failed.';
      useObservationsStore.setState((prev) => {
        const existing = prev.reviewByProject[projectId] ?? EMPTY_REVIEW_STATE;
        return {
          reviewByProject: {
            ...prev.reviewByProject,
            [projectId]: { ...existing, loading: false, error: message },
          },
        };
      });
      return null;
    }
  },
};
