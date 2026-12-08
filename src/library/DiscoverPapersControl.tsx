/**
 * `DiscoverPapersControl` — UI control for `ai.discover` literature discovery
 * (Requirements 15.1, 15.4, 15.5, 15.6, 15.10, 15.11).
 *
 * Key invariants:
 *   - Pro-gated via `useAiFeature('ai.discover')`: Free users see a clear
 *     Pro-required label (`data-testid="discover-papers-pro-required"`) and
 *     cannot invoke `/api/ai/discover` (Req 15.10).
 *   - Requires at least one framing card (`topic`, `problem`, `objective`, or
 *     `research-question`) on the active project canvas; when none is present,
 *     shows a clear plain-language reason and does not invoke the API (Req 15.10).
 *   - On registry failure or API error, displays a clear plain-language error
 *     stating that suggestions could not be retrieved and can be retried (Req 15.11).
 *   - On success, refreshes entries and project inclusions in `useLibraryStore`
 *     so new candidate inclusions appear in `Library_View` for accept or reject
 *     (Reqs 15.4–15.6), and offers a direct button to open `Library_View`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { aiConfigActions, useAiFeature } from '../ai/aiConfig';
import { useCanvasStore } from '../data';
import { Button } from '../ui/Button';
import * as libraryApi from './api';
import { libraryActions } from './useLibraryStore';

/** Node types that provide the framing context required by `ai.discover` (Req 15.1, 15.10). */
export const DISCOVER_FRAMING_TYPES = [
  'topic',
  'problem',
  'objective',
  'research-question',
] as const;

const DISCOVER_FRAMING_TYPE_SET: ReadonlySet<string> = new Set(DISCOVER_FRAMING_TYPES);

/** Returns true when at least one card is a topic, problem, objective, or research-question. */
export function hasDiscoverFramingCard(
  nodes: readonly { readonly type?: string }[],
): boolean {
  return nodes.some((n) => typeof n.type === 'string' && DISCOVER_FRAMING_TYPE_SET.has(n.type));
}

export interface DiscoverPapersControlProps {
  /** Active project id. When null/empty, the control is disabled. */
  readonly projectId: string | null;
  /** Optional callback to open Library_View (e.g. from the canvas workspace). */
  readonly onOpenLibrary?: () => void;
  /** Optional override for framing-card presence; defaults to reading `useCanvasStore`. */
  readonly hasFramingCard?: boolean;
  /**
   * Presentation variant:
   * - `'inline'` (default): renders the control directly (used in Library_View and standalone).
   * - `'compact'`: renders a header trigger button that opens a popover with the control.
   */
  readonly variant?: 'inline' | 'compact';
}

interface DiscoverResultSummary {
  readonly candidateCount: number;
  readonly skippedCount: number;
}

function formatDiscoverError(err: unknown): string {
  const fallback = 'Paper suggestions could not be retrieved. You can try again.';
  if (!(err instanceof Error)) return fallback;
  const msg = err.message.trim();
  if (!msg) return fallback;
  if (/try again|retry/i.test(msg)) return msg;
  return `${msg} You can try again.`;
}

function DiscoverIcon({ className }: { readonly className?: string }): JSX.Element {
  return (
    <svg
      className={className ?? 'w-3.5 h-3.5'}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
      <path d="M11 8v6M8 11h6" />
    </svg>
  );
}

export function DiscoverPapersControl({
  projectId,
  onOpenLibrary,
  hasFramingCard: hasFramingCardOverride,
  variant = 'inline',
}: DiscoverPapersControlProps): JSX.Element {
  const aiDiscoverAllowed = useAiFeature('ai.discover');
  const canvasNodes = useCanvasStore((s) => s.canvas.nodes);

  const hasFramingCard = useMemo(
    () =>
      hasFramingCardOverride !== undefined
        ? hasFramingCardOverride
        : hasDiscoverFramingCard(canvasNodes),
    [hasFramingCardOverride, canvasNodes],
  );

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DiscoverResultSummary | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Reset transient state and cancel any in-flight request when project changes or on unmount.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setError(null);
    setResult(null);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [projectId]);

  // Close compact popover on outside pointerdown or Escape.
  useEffect(() => {
    if (variant !== 'compact' || !popoverOpen) return undefined;
    const onDown = (e: PointerEvent): void => {
      if (!popoverRef.current?.contains(e.target as globalThis.Node)) {
        setPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [variant, popoverOpen]);

  const handleDiscover = useCallback(async () => {
    if (!aiDiscoverAllowed || !projectId || !hasFramingCard || loading) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const response = await libraryApi.discoverProjectLiterature(projectId, controller.signal);
      if (controller.signal.aborted) return;

      if (response.allowance) {
        aiConfigActions.setAllowance(response.allowance);
      }

      await Promise.all([
        libraryActions.refreshEntries(controller.signal).catch(() => {}),
        libraryActions.loadProjectInclusions(projectId, controller.signal).catch(() => {}),
      ]);

      if (controller.signal.aborted) return;
      setResult({
        candidateCount: response.candidates.length,
        skippedCount: response.skippedCount,
      });
    } catch (err) {
      if (err instanceof libraryApi.LibraryRequestError && err.code === 'aborted') return;
      if (controller.signal.aborted) return;
      setError(formatDiscoverError(err));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }, [aiDiscoverAllowed, projectId, hasFramingCard, loading]);

  const handleOpenLibrary = useCallback(() => {
    setPopoverOpen(false);
    onOpenLibrary?.();
  }, [onOpenLibrary]);

  const canRun = Boolean(projectId) && aiDiscoverAllowed && hasFramingCard && !loading;

  const body = (
    <div
      className="flex flex-col gap-2"
      data-testid="discover-papers-control"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          loading={loading}
          disabled={!aiDiscoverAllowed || !projectId || loading}
          aria-disabled={!canRun}
          onClick={() => void handleDiscover()}
          icon={<DiscoverIcon className="w-3.5 h-3.5" />}
          data-testid="discover-papers-btn"
        >
          {loading ? 'Finding papers…' : 'Suggest papers'}
        </Button>

        {!aiDiscoverAllowed && (
          <span
            className="font-serif text-[12.5px] leading-[18px] text-ink-read"
            data-testid="discover-papers-pro-required"
          >
            Paper suggestions require the Pro plan.
          </span>
        )}
      </div>

      {aiDiscoverAllowed && projectId && !hasFramingCard && (
        <p
          className="m-0 font-serif text-[12.5px] leading-[18px] text-ink-3"
          data-testid="discover-papers-missing-framing"
        >
          Add at least one topic, problem, objective, or research-question card to this project before requesting paper suggestions.
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="px-2.5 py-2 rounded-[2px] border border-danger/40 bg-danger-soft font-serif text-[12.5px] leading-[18px] text-danger"
          data-testid="discover-papers-error"
        >
          {error}
        </div>
      )}

      {result && (
        <div
          role="status"
          className="px-2.5 py-2 rounded-[2px] border border-rule-strong bg-canvas flex flex-wrap items-center justify-between gap-2"
          data-testid="discover-papers-result"
        >
          <p className="m-0 font-serif text-[12.5px] leading-[18px] text-ink-strong">
            {result.candidateCount > 0
              ? `Suggested ${result.candidateCount} ${result.candidateCount === 1 ? 'paper' : 'papers'} as candidate ${result.candidateCount === 1 ? 'inclusion' : 'inclusions'} for review.${onOpenLibrary ? '' : ' Accept or reject them below.'}`
              : result.skippedCount > 0
                ? `No new papers were suggested (${result.skippedCount} already in this project).`
                : 'No matching papers were found for this project\u2019s framing cards.'}
          </p>
          {onOpenLibrary && result.candidateCount > 0 && (
            <Button
              size="sm"
              variant="cobalt"
              onClick={handleOpenLibrary}
              data-testid="discover-papers-open-library"
            >
              Review in Library
            </Button>
          )}
        </div>
      )}
    </div>
  );

  if (variant === 'compact') {
    return (
      <div className="relative" ref={popoverRef}>
        <Button
          size="sm"
          variant="ghost"
          disabled={!projectId}
          aria-expanded={popoverOpen}
          onClick={() => setPopoverOpen((v) => !v)}
          className={`text-[11px] px-2 ${popoverOpen ? 'bg-sunken-2 text-ink-strong' : ''}`}
          title="Suggest papers from the scholarly registry for this project"
          icon={<DiscoverIcon className="w-3.5 h-3.5" />}
          data-testid="discover-papers-toggle"
        >
          Suggest papers
        </Button>

        {popoverOpen && (
          <div
            className="absolute right-0 top-[calc(100%+6px)] w-[340px] bg-panel border border-rule-strong rounded-[2px] p-3 z-50 flex flex-col gap-2"
            role="dialog"
            aria-label="Paper suggestions"
            data-testid="discover-papers-popover"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                Paper suggestions
              </span>
              <button
                type="button"
                onClick={() => setPopoverOpen(false)}
                className="font-mono text-[10px] text-muted hover:text-ink-strong cursor-pointer bg-transparent border-0 p-0"
                aria-label="Close paper suggestions"
              >
                ✕
              </button>
            </div>
            <p className="m-0 font-serif text-[12px] leading-[17px] text-ink-3">
              Finds up to 10 works from the scholarly registry using this project&apos;s framing cards. Suggestions appear as candidates in your Library for you to accept or reject.
            </p>
            {body}
          </div>
        )}
      </div>
    );
  }

  return body;
}
