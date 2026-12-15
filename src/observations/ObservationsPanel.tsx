/**
 * `ObservationsPanel` and `ObservationsToggle` — the researcher-controlled
 * Observations surface for a project (Requirements 14.9, 14.14, 17.1–17.13).
 *
 * Key invariants:
 *   - Closed by default and opens ONLY when the researcher activates
 *     `ObservationsToggle` (Req 17.1).
 *   - While closed, `ObservationsToggle` displays the `Current_Observation`
 *     count badge ONLY when count > 0, hidden at 0 (Req 17.2).
 *   - Lists deterministic Observations (all rule issues including
 *     `finding-unsourced` and `objective-without-evidence`, contradiction
 *     entries with both titles and Passage_Anchors, and incomplete-citation
 *     entries for accepted inclusions) (Reqs 14.9, 14.14, 17.3, 17.4).
 *   - Dismissals persist per project and reappear automatically when the
 *     observation's fingerprint changes (Req 17.10).
 *   - AI Observations section shows a runnable button on Pro (with 60 s
 *     timeout and error display) and a Pro-required label on Free (Reqs 17.5,
 *     17.8, 17.11, 17.12), plus ghost staging/accept via `aiProposalActions`
 *     with `observeNotice` for stale endpoints (Reqs 17.7, 17.13).
 */

import { useMemo, useState } from 'react';

import { useAiFeature } from '../ai/aiConfig';
import { aiProposalActions, useAiProposalStore, useCanvasStore } from '../data';
import type { ObserveValidationContext } from '../data/aiProposals';
import type { AssessmentSeverity, PassageAnchor, UUID } from '../data';
import { useLibraryStore } from '../library';
import { Button } from '../ui/Button';
import { buildDeterministicObservations, filterActiveObservations } from './deterministic';
import type { DeterministicObservation } from './deterministic';
import {
  getProjectAiObservations,
  getProjectDismissed,
  observationsActions,
  useObservationsStore,
} from './useObservationsStore';
import type { AiObservationEntry } from './useObservationsStore';

/* -------------------------------------------------------------------------- */
/* Toggle control for AppHeader (Reqs 17.1, 17.2)                             */
/* -------------------------------------------------------------------------- */

export interface ObservationsToggleProps {
  readonly open: boolean;
  readonly count: number;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

export function ObservationsToggle({
  open,
  count,
  onClick,
  disabled = false,
}: ObservationsToggleProps): JSX.Element {
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={open}
      aria-pressed={open}
      className={`text-[11px] px-2 ${open ? 'bg-sunken-2 text-ink-strong' : ''}`}
      title="Open Observations panel"
      icon={
        <svg
          className="w-3.5 h-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      }
      data-testid="observations-toggle"
    >
      <span>Observations</span>
      {!open && count > 0 && (
        <span
          className="ml-1 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-accent text-white font-mono text-[10px] leading-none"
          data-testid="observations-count"
          aria-label={`${count} current ${count === 1 ? 'observation' : 'observations'}`}
        >
          {count}
        </span>
      )}
    </Button>
  );
}

/* -------------------------------------------------------------------------- */
/* Hook: compute active observations + Current_Observation count              */
/* -------------------------------------------------------------------------- */

export function useProjectObservations(projectId: string | null): {
  readonly deterministic: readonly DeterministicObservation[];
  readonly aiObservations: readonly AiObservationEntry[];
  readonly currentCount: number;
} {
  const canvas = useCanvasStore((s) => s.canvas);
  const entries = useLibraryStore((s) => s.entries);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);
  const activeProjectId = useLibraryStore((s) => s.activeProjectId);
  const entryVersions = useLibraryStore((s) => s.entryVersions);
  const loaded = useLibraryStore((s) => s.loaded);
  const libraryGraphView = useLibraryStore((s) => s.libraryGraphView);

  const dismissed = useObservationsStore((s) => getProjectDismissed(s, projectId));
  const aiState = useObservationsStore((s) => getProjectAiObservations(s, projectId));

  const allDeterministic = useMemo(
    () =>
      buildDeterministicObservations(
        canvas,
        {
          entries,
          inclusionsByProject,
          activeProjectId,
          entryVersions,
          loaded,
          libraryGraphView,
        },
        projectId,
      ),
    [canvas, entries, inclusionsByProject, activeProjectId, entryVersions, loaded, libraryGraphView, projectId],
  );

  const deterministic = useMemo(
    () => filterActiveObservations(allDeterministic, dismissed),
    [allDeterministic, dismissed],
  );

  const aiObservations = useMemo(
    () => filterActiveObservations(aiState.items, dismissed),
    [aiState.items, dismissed],
  );

  return {
    deterministic,
    aiObservations,
    currentCount: deterministic.length + aiObservations.length,
  };
}

/* -------------------------------------------------------------------------- */
/* ObservationsPanel                                                          */
/* -------------------------------------------------------------------------- */

export interface ObservationsPanelProps {
  readonly projectId: string;
  readonly open: boolean;
  readonly onClose: () => void;
  /** Select/focus a card on the canvas (Req 17.3). */
  readonly onFocusNode?: ((nodeId: UUID) => void) | undefined;
  /** Open a Library_Entry in the Library_View (Reqs 14.14, 17.3). */
  readonly onOpenEntry?: ((entryId: string) => void) | undefined;
  /** Open a Passage_Anchor in the Source_Reader (Reqs 17.4, 17.5). */
  readonly onOpenAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  /** Open the full Research Readiness Assessment workspace lens (M3). */
  readonly onOpenReadiness?: (() => void) | undefined;
  /** Optional override for plan gate (`useAiFeature('ai.observe')` by default). */
  readonly aiObserveAllowed?: boolean | undefined;
  /** Optional override for the 60 s AI request timeout (useful in tests). */
  readonly observeTimeoutMs?: number | undefined;
}

const KIND_BADGE: Record<DeterministicObservation['kind'], string> = {
  rule: 'Rule',
  contradiction: 'Contradiction',
  conflict: 'Literature conflict',
  'incomplete-citation': 'Incomplete citation',
};

const SEVERITY_LABEL: Record<AssessmentSeverity, string> = {
  error: 'Actual error',
  weakness: 'Potential weakness',
  'needs-human-judgment': 'Needs human judgment',
};

const SEVERITY_PILL_STYLE: Record<AssessmentSeverity, string> = {
  error: 'border-danger/40 text-danger bg-danger-soft',
  weakness: 'border-rule-strong text-ink-read bg-sunken-2',
  'needs-human-judgment': 'border-evidence/40 text-evidence bg-evidence-soft',
};

type ObservationSeverityFilter = 'all' | 'error' | 'needs-human-judgment';

export function ObservationsPanel({
  projectId,
  open,
  onClose,
  onFocusNode,
  onOpenEntry,
  onOpenAnchor,
  onOpenReadiness,
  aiObserveAllowed: aiObserveAllowedProp,
  observeTimeoutMs,
}: ObservationsPanelProps): JSX.Element | null {
  const planAllowsObserve = useAiFeature('ai.observe');
  const aiObserveAllowed = aiObserveAllowedProp ?? planAllowsObserve;
  const [severityFilter, setSeverityFilter] = useState<ObservationSeverityFilter>('all');

  const canvas = useCanvasStore((s) => s.canvas);
  const libraryGraphView = useLibraryStore((s) => s.libraryGraphView);
  const entries = useLibraryStore((s) => s.entries);

  const aiState = useObservationsStore((s) => getProjectAiObservations(s, projectId));
  const observeProposal = useAiProposalStore((s) => s.observeProposal);
  const observeNotice = useAiProposalStore((s) => s.observeNotice);

  const { deterministic, aiObservations, currentCount } = useProjectObservations(projectId);

  const filteredDeterministic = useMemo(
    () =>
      severityFilter === 'all'
        ? deterministic
        : deterministic.filter((obs) => obs.severity === severityFilter),
    [deterministic, severityFilter],
  );

  const nodeTitleById = useMemo(
    () => new Map<UUID, string>(canvas.nodes.map((n) => [n.id, n.title.trim() || 'Untitled idea'])),
    [canvas.nodes],
  );
  const entryTitleById = useMemo(
    () =>
      new Map<string, string>(
        entries.map((e) => [
          e.id,
          typeof e.metadata.title === 'string' && e.metadata.title.trim().length > 0
            ? e.metadata.title.trim()
            : 'Untitled source',
        ]),
      ),
    [entries],
  );

  const validationContext = useMemo<ObserveValidationContext | undefined>(
    () => (libraryGraphView ? { library: libraryGraphView } : undefined),
    [libraryGraphView],
  );

  if (!open) return null;

  const handleRunAiObserve = (): void => {
    if (!aiObserveAllowed || aiState.loading) return;
    void observationsActions.runAiObserve(projectId, {
      ...(observeTimeoutMs !== undefined ? { timeoutMs: observeTimeoutMs } : {}),
    });
  };

  const handleProposeOnCanvas = (entry: AiObservationEntry): void => {
    aiProposalActions.proposeObserve(entry.item, {
      modelLabel: aiState.modelLabel || 'AI',
      ...(validationContext ? { context: validationContext } : {}),
    });
  };

  const handleAcceptStaged = (): void => {
    aiProposalActions.acceptObserve(validationContext ? { context: validationContext } : undefined);
  };

  return (
    <aside
      className="absolute top-0 right-0 bottom-0 z-30 w-[420px] max-w-full bg-panel border-l border-rule-strong flex flex-col"
      style={{ boxShadow: '-10px 0 28px rgb(var(--shadow) / 0.10)' }}
      aria-label="Observations"
      data-testid="observations-panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 h-11 border-b border-rule shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-serif text-[15px] font-medium text-ink-strong m-0 truncate">
            Observations
          </h2>
          {currentCount > 0 && (
            <span className="font-mono text-[10px] text-muted" data-testid="observations-panel-count">
              {currentCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onOpenReadiness && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onOpenReadiness}
              data-testid="observations-open-readiness"
            >
              Readiness
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label="Close Observations panel"
            data-testid="observations-close"
          >
            Close
          </Button>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-5 select-text">
        {/* Deterministic Observations */}
        <section aria-label="Deterministic observations" data-testid="observations-deterministic-section">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-mono text-[10px] uppercase tracking-wider text-muted m-0">
              Structural &amp; Citation Checks
            </h3>
            <span className="font-mono text-[10px] text-muted">{filteredDeterministic.length}</span>
          </div>

          {deterministic.length > 0 && (
            <div className="flex items-center gap-1 mb-2" role="group" aria-label="Filter by severity">
              {(
                [
                  ['all', 'All'],
                  ['error', 'Errors'],
                  ['needs-human-judgment', 'Judgment'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setSeverityFilter(value)}
                  aria-pressed={severityFilter === value}
                  className={`font-mono text-[9.5px] uppercase tracking-wide px-1.5 py-0.5 rounded-[2px] border cursor-pointer ${
                    severityFilter === value
                      ? 'border-ink-strong bg-sunken-2 text-ink-strong'
                      : 'border-rule bg-canvas text-muted hover:text-ink-strong'
                  }`}
                  data-testid={`observations-filter-${value}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {filteredDeterministic.length === 0 ? (
            <p
              className="font-serif text-[13px] text-muted m-0 py-2"
              data-testid="observations-deterministic-empty"
            >
              {deterministic.length === 0
                ? 'No structural observations right now.'
                : 'No observations match this filter.'}
            </p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {filteredDeterministic.map((obs) => (
                <li
                  key={obs.key}
                  className="border border-rule rounded-[2px] bg-canvas p-2.5 flex flex-col gap-1.5"
                  data-testid={`observation-item-${obs.key}`}
                  data-observation-kind={obs.kind}
                  data-severity={obs.severity}
                  data-rule-id={obs.ruleId}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1 mb-1">
                        <span
                          className={`inline-block font-mono text-[9.5px] uppercase tracking-wide px-1.5 py-0.5 rounded-[2px] border ${SEVERITY_PILL_STYLE[obs.severity]}`}
                          data-testid={`observation-severity-${obs.key}`}
                        >
                          {SEVERITY_LABEL[obs.severity]}
                        </span>
                        <span className="inline-block font-mono text-[9.5px] uppercase tracking-wide px-1.5 py-0.5 rounded-[2px] bg-sunken-2 text-muted">
                          {KIND_BADGE[obs.kind]}
                          {obs.ruleId ? ` · ${obs.ruleId}` : ''}
                        </span>
                      </div>
                      <p className="font-serif text-[13px] font-medium text-ink-strong m-0 leading-snug">
                        {obs.title}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void observationsActions.dismiss(projectId, obs.key, obs.fingerprint)}
                      className="font-mono text-[10px] text-muted hover:text-ink-strong px-1.5 py-0.5 rounded-[2px] hover:bg-sunken-2 cursor-pointer shrink-0"
                      aria-label={`Dismiss ${obs.title}`}
                      data-testid={`dismiss-observation-${obs.key}`}
                    >
                      Dismiss
                    </button>
                  </div>

                  <p className="font-serif text-[12.5px] text-ink-read m-0 leading-relaxed">
                    {obs.description}
                  </p>

                  {/* Contradiction passage anchors (Req 17.4) */}
                  {obs.anchors && obs.anchors.length > 0 && (
                    <div className="flex flex-col gap-1 mt-0.5">
                      {obs.anchors.map((item, idx) => (
                        <button
                          key={`${item.anchor.libraryEntryId}:${item.anchor.page}:${item.anchor.start}:${idx}`}
                          type="button"
                          onClick={() => onOpenAnchor?.(item.anchor)}
                          className="text-left border-l-2 border-rule-strong pl-2 py-0.5 hover:bg-sunken rounded-r-[2px] cursor-pointer"
                          data-testid={`contradiction-anchor-${idx}`}
                        >
                          <span className="block font-mono text-[10px] text-muted">
                            {item.label} · p. {item.anchor.page}
                          </span>
                          <span className="block font-serif text-[12px] italic text-ink-read">
                            “{item.anchor.quote}”
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Missing required citation fields (Req 14.14) */}
                  {obs.missingFields && obs.missingFields.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-0.5" data-testid={`missing-fields-${obs.entryIds[0] ?? obs.key}`}>
                      {obs.missingFields.map((field) => (
                        <span
                          key={field}
                          className="font-mono text-[10px] px-1.5 py-0.5 rounded-[2px] bg-sunken text-ink"
                        >
                          Missing: {field}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Clickable links to concerned cards / library entries (Req 17.3) */}
                  {(obs.nodeIds.length > 0 || obs.entryIds.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {obs.nodeIds.map((nodeId) => (
                        <button
                          key={nodeId}
                          type="button"
                          onClick={() => onFocusNode?.(nodeId)}
                          className="font-mono text-[10.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                          data-testid={`observation-focus-node-${nodeId}`}
                        >
                          {nodeTitleById.get(nodeId) ?? 'View card'}
                        </button>
                      ))}
                      {obs.entryIds.map((entryId) => (
                        <button
                          key={entryId}
                          type="button"
                          onClick={() => onOpenEntry?.(entryId)}
                          className="font-mono text-[10.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                          data-testid={`observation-open-entry-${entryId}`}
                        >
                          {entryTitleById.get(entryId) ?? 'Open in Library'}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="h-px bg-rule" />

        {/* AI Observations (Reqs 17.5–17.8, 17.11–17.13) */}
        <section aria-label="AI observations" data-testid="observations-ai-section">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h3 className="font-mono text-[10px] uppercase tracking-wider text-muted m-0">
              AI Observations
            </h3>
            {aiObserveAllowed && (
              <Button
                size="sm"
                variant="secondary"
                loading={aiState.loading}
                onClick={handleRunAiObserve}
                data-testid="ai-observe-run"
              >
                {aiState.loading ? 'Observing…' : 'Run AI observations'}
              </Button>
            )}
          </div>

          {!aiObserveAllowed ? (
            <p
              className="font-serif text-[13px] leading-[19px] text-ink-read m-0 border border-rule rounded-[2px] bg-canvas p-2.5"
              data-testid="ai-observe-pro-required"
            >
              AI observations require the Pro plan.
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {aiState.error && (
                <div
                  role="alert"
                  className="border border-rule-strong rounded-[2px] bg-sunken p-2.5 font-serif text-[12.5px] text-ink-strong"
                  data-testid="ai-observe-error"
                >
                  {aiState.error}
                </div>
              )}

              {observeNotice && (
                <div
                  role="status"
                  className="border border-rule-strong rounded-[2px] bg-sunken p-2.5 flex items-start justify-between gap-2"
                  data-testid="ai-observe-notice"
                >
                  <p className="font-serif text-[12.5px] text-ink-strong m-0">{observeNotice}</p>
                  <button
                    type="button"
                    onClick={() => aiProposalActions.dismissObserveNotice()}
                    className="font-mono text-[10px] text-muted hover:text-ink-strong cursor-pointer bg-transparent border-0 p-0 shrink-0"
                    aria-label="Dismiss notice"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Staged ghost proposal review bar (Req 17.7) */}
              {observeProposal && (
                <div
                  className="border border-accent rounded-[2px] bg-canvas p-2.5 flex flex-col gap-2"
                  data-testid="ai-observe-staged"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-accent">
                      Staged proposal · {observeProposal.observationTitle}
                    </span>
                  </div>

                  {observeProposal.themes.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <span className="font-mono text-[10px] text-muted">Proposed themes</span>
                      {observeProposal.themes.map((theme) => {
                        const included = !observeProposal.excludedThemes.includes(theme.key);
                        return (
                          <label
                            key={theme.key}
                            className="flex items-center gap-1.5 font-serif text-[12.5px] text-ink cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={() => aiProposalActions.toggleObserveTheme(theme.key)}
                            />
                            <span>{theme.title}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {observeProposal.connectors.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <span className="font-mono text-[10px] text-muted">Proposed connectors</span>
                      {observeProposal.connectors.map((conn) => {
                        const included = !observeProposal.excludedConnectors.includes(conn.key);
                        return (
                          <label
                            key={conn.key}
                            className="flex items-center gap-1.5 font-serif text-[12px] text-ink cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={included}
                              onChange={() => aiProposalActions.toggleObserveConnector(conn.key)}
                            />
                            <span>
                              {conn.relation} ({nodeTitleById.get(conn.source) ?? conn.source} →{' '}
                              {nodeTitleById.get(conn.target) ?? conn.target})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={handleAcceptStaged}
                      data-testid="ai-observe-accept"
                    >
                      Accept
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => aiProposalActions.clearObserve()}
                      data-testid="ai-observe-discard"
                    >
                      Discard
                    </Button>
                  </div>
                </div>
              )}

              {aiObservations.length === 0 && !aiState.loading && !aiState.error && (
                <p
                  className="font-serif text-[13px] text-muted m-0 py-1"
                  data-testid="observations-ai-empty"
                >
                  Run AI observations to look for cross-paper patterns grounded in your accepted evidence.
                </p>
              )}

              {aiObservations.length > 0 && (
                <ul className="m-0 p-0 list-none flex flex-col gap-2">
                  {aiObservations.map((entry) => {
                    const hasCanvasProposal =
                      (entry.item.themes?.length ?? 0) > 0 || (entry.item.connectors?.length ?? 0) > 0;
                    return (
                      <li
                        key={entry.key}
                        className="border border-rule rounded-[2px] bg-canvas p-2.5 flex flex-col gap-1.5"
                        data-testid={`ai-observation-${entry.key}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1 mb-1">
                              <span
                                className={`inline-block font-mono text-[9.5px] uppercase tracking-wide px-1.5 py-0.5 rounded-[2px] border ${SEVERITY_PILL_STYLE.weakness}`}
                              >
                                {SEVERITY_LABEL.weakness}
                              </span>
                              <span className="inline-block font-mono text-[9.5px] uppercase tracking-wide px-1.5 py-0.5 rounded-[2px] bg-sunken-2 text-muted">
                                AI proposal
                              </span>
                            </div>
                            <p className="font-serif text-[13px] font-medium text-ink-strong m-0 leading-snug">
                              {entry.item.title}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              void observationsActions.dismiss(projectId, entry.key, entry.fingerprint)
                            }
                            className="font-mono text-[10px] text-muted hover:text-ink-strong px-1.5 py-0.5 rounded-[2px] hover:bg-sunken-2 cursor-pointer shrink-0"
                            aria-label={`Dismiss ${entry.item.title}`}
                            data-testid={`dismiss-observation-${entry.key}`}
                          >
                            Dismiss
                          </button>
                        </div>

                        <p className="font-serif text-[12.5px] text-ink-read m-0 leading-relaxed">
                          {entry.item.text}
                        </p>

                        {/* Cited passages (Reqs 17.5, 17.8) */}
                        <div className="flex flex-col gap-1 mt-0.5">
                          {entry.item.citedAnchors.map((anchor, idx) => (
                            <button
                              key={`${anchor.libraryEntryId}:${anchor.page}:${anchor.start}:${idx}`}
                              type="button"
                              onClick={() => onOpenAnchor?.(anchor)}
                              className="text-left border-l-2 border-accent/50 pl-2 py-0.5 hover:bg-sunken rounded-r-[2px] cursor-pointer"
                              data-testid={`ai-observation-anchor-${idx}`}
                            >
                              <span className="block font-mono text-[10px] text-muted">
                                {entryTitleById.get(anchor.libraryEntryId) ?? 'Cited passage'} · p.{' '}
                                {anchor.page}
                              </span>
                              <span className="block font-serif text-[12px] italic text-ink-read">
                                “{anchor.quote}”
                              </span>
                            </button>
                          ))}
                        </div>

                        {hasCanvasProposal && (
                          <div className="pt-1">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => handleProposeOnCanvas(entry)}
                              data-testid={`ai-observe-propose-${entry.key}`}
                            >
                              Propose on canvas
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
