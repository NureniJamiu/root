/**
 * `ReadinessDrawer` — the on-demand Research Readiness Assessment workspace
 * lens (`product-decisions.md` §10g, §0.1, §0.2).
 *
 * Docked as a right-side lens over the workspace (not a separate route) so
 * clicking any object link immediately focuses the underlying card, connector,
 * library entry, `SourceReader` passage, or `DocumentEditor` block.
 *
 * Uses the exact same `buildDeterministicObservations` + `buildReadinessReport`
 * engine as `ObservationsPanel` and separates findings strictly into:
 *   - `Actual error` (deterministic only)
 *   - `Potential weakness` (AI semantic review)
 *   - `Needs human judgment` (deterministic conflicts + AI abstentions)
 * Never computes or displays a numeric score out of 100.
 */

import { useMemo, useState } from 'react';

import { useAiFeature } from '../ai/aiConfig';
import { showError, showLoading, showSuccess } from './Toasts';
import {
  STAGES,
  buildReadinessReport,
  stageForNodeIds,
  useCanvasStore,
} from '../data';
import type {
  AssessmentSeverity,
  Node,
  PassageAnchor,
  ReadinessAiItemInput,
  ReadinessItem,
  ReadinessLibraryStats,
  StageId,
  UUID,
} from '../data';
import { downloadReadinessReport } from '../editor/export/readinessExport';
import type { ReviewIssue } from '../lib/ai/contracts';
import { useLibraryStore } from '../library';
import {
  buildDeterministicObservations,
  getProjectAiReview,
  getProjectDismissed,
  hashFingerprint,
  observationsActions,
  useObservationsStore,
} from '../observations';
import { Button } from '../ui/Button';

export interface ReadinessDrawerProps {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onFocusNode: (nodeId: UUID) => void;
  readonly onSelectEdge?: ((edgeId: UUID) => void) | undefined;
  readonly onFocusStage?: ((stage: StageId | null) => void) | undefined;
  readonly onOpenEntry?: ((entryId: string) => void) | undefined;
  readonly onOpenAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  readonly onOpenDocument?: ((documentId: string, blockId: string | null) => void) | undefined;
  readonly onOpenInterpretation?: ((findingId?: UUID) => void) | undefined;
  readonly onOpenMethodology?: (() => void) | undefined;
  /** Optional override for plan gate (`useAiFeature('ai.review')` by default). */
  readonly aiReviewAllowed?: boolean | undefined;
}

const SHORT_STAGE: Record<StageId, string> = {
  topic: 'Topic',
  problem: 'Problem',
  literature: 'Literature',
  framework: 'Framework',
  methodology: 'Methodology',
  data: 'Data',
  interpretation: 'Interpretation',
  documentation: 'Writing',
};

const SEVERITY_LABEL: Record<AssessmentSeverity, string> = {
  error: 'Actual error',
  weakness: 'Potential weakness',
  'needs-human-judgment': 'Needs human judgment',
};

const SEVERITY_BADGE_STYLE: Record<AssessmentSeverity, string> = {
  error: 'border-danger/40 text-danger bg-danger-soft',
  weakness: 'border-rule-strong text-ink-read bg-sunken-2',
  'needs-human-judgment': 'border-evidence/40 text-evidence bg-evidence-soft',
};

function aiIssueToReadinessInput(
  issue: ReviewIssue,
  index: number,
  nodeById: ReadonlyMap<UUID, Node>,
): ReadinessAiItemInput {
  const nodeIds: UUID[] = [];
  const entryIds: string[] = [];
  const docRefs: Array<{ readonly documentId: string; readonly blockId: string | null }> = [];
  const anchors: Array<{ readonly label: string; readonly anchor: PassageAnchor }> = [];

  for (const s of issue.sources) {
    if (s.kind === 'idea') nodeIds.push(s.ideaId);
    else if (s.kind === 'doc') docRefs.push({ documentId: s.documentId, blockId: s.blockId });
    else if (s.kind === 'anchor') {
      entryIds.push(s.anchor.libraryEntryId);
      anchors.push({ label: `p. ${s.anchor.page}`, anchor: s.anchor });
    }
  }

  const fallbackStage: StageId =
    issue.kind === 'uncited'
      ? 'documentation'
      : issue.kind === 'claim-mismatch'
        ? 'interpretation'
        : issue.kind === 'judgment'
          ? 'methodology'
          : 'interpretation';

  const severity: Exclude<AssessmentSeverity, 'error'> =
    issue.kind === 'judgment' || issue.severity === 'needs-human-judgment'
      ? 'needs-human-judgment'
      : 'weakness';

  const key = `ai:review:${index}:${hashFingerprint(`${issue.kind}:${issue.message}`)}`;
  const fingerprint = hashFingerprint(
    JSON.stringify({ kind: issue.kind, message: issue.message, suggestion: issue.suggestion }),
  );

  return {
    key,
    fingerprint,
    severity,
    stage: stageForNodeIds(nodeIds, nodeById, fallbackStage),
    aiKind: issue.kind,
    title: issue.message,
    description: issue.message,
    ...(issue.suggestion ? { suggestion: issue.suggestion } : {}),
    nodeIds,
    entryIds,
    docRefs,
    anchors,
  };
}

function isMethodologyRule(ruleId: string | undefined): boolean {
  return (
    ruleId === 'methodology-approach-design-mismatch' ||
    ruleId === 'methodology-design-instrument-mismatch' ||
    ruleId === 'methodology-analysis-mismatch' ||
    ruleId === 'instrument-item-unlinked' ||
    ruleId === 'objective-without-instrument-item' ||
    ruleId === 'instrument-without-items' ||
    ruleId === 'experimental-missing-control'
  );
}

function isInterpretationItem(item: ReadinessItem): boolean {
  return (
    item.kind === 'conflict' ||
    item.ruleId === 'finding-uncompared' ||
    item.ruleId === 'conclusion-ignores-conflict'
  );
}

export function ReadinessDrawer({
  projectId,
  projectTitle,
  open,
  onClose,
  onFocusNode,
  onSelectEdge,
  onFocusStage,
  onOpenEntry,
  onOpenAnchor,
  onOpenDocument,
  onOpenInterpretation,
  onOpenMethodology,
  aiReviewAllowed: aiReviewAllowedProp,
}: ReadinessDrawerProps): JSX.Element | null {
  const planAllowsReview = useAiFeature('ai.review');
  const aiReviewAllowed = aiReviewAllowedProp ?? planAllowsReview;

  const canvas = useCanvasStore((s) => s.canvas);
  const entries = useLibraryStore((s) => s.entries);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);
  const activeProjectId = useLibraryStore((s) => s.activeProjectId);
  const entryVersions = useLibraryStore((s) => s.entryVersions);
  const loaded = useLibraryStore((s) => s.loaded);
  const libraryGraphView = useLibraryStore((s) => s.libraryGraphView);

  const dismissed = useObservationsStore((s) => getProjectDismissed(s, projectId));
  const aiReviewState = useObservationsStore((s) => getProjectAiReview(s, projectId));

  const [severityFilter, setSeverityFilter] = useState<AssessmentSeverity | 'all'>('all');
  const [stageFilter, setStageFilter] = useState<StageId | 'all'>('all');
  const [showDismissed, setShowDismissed] = useState(false);

  const nodeById = useMemo(() => new Map<UUID, Node>(canvas.nodes.map((n) => [n.id, n])), [canvas.nodes]);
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

  const deterministic = useMemo(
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

  const libraryStats = useMemo<ReadinessLibraryStats>(() => {
    const inclusions = inclusionsByProject[projectId] ?? [];
    const acceptedIds = new Set(inclusions.filter((i) => i.status === 'accepted').map((i) => i.entryId));
    let metadataOnlySources = 0;
    let incompleteCitations = 0;
    for (const e of entries) {
      if (!acceptedIds.has(e.id)) continue;
      if (e.contentState === 'metadata-only') metadataOnlySources += 1;
      if (e.verificationStatus === 'incomplete') incompleteCitations += 1;
    }
    return {
      acceptedSources: acceptedIds.size,
      metadataOnlySources,
      incompleteCitations,
    };
  }, [entries, inclusionsByProject, projectId]);

  const aiItems = useMemo<ReadinessAiItemInput[]>(
    () =>
      aiReviewState.items
        .filter((i) => !i.ruleId)
        .map((issue, idx) => aiIssueToReadinessInput(issue, idx, nodeById)),
    [aiReviewState.items, nodeById],
  );

  const runAiReview = async (): Promise<void> => {
    showLoading('Running the AI semantic check…', { key: 'ai-review' });
    const issues = await observationsActions.runAiReview(projectId);
    if (issues !== null) {
      const message =
        issues.length === 0
          ? 'AI check finished with no issues found.'
          : `AI check found ${issues.length} ${issues.length === 1 ? 'item' : 'items'} to review.`;
      showSuccess(message, { key: 'ai-review' });
      return;
    }
    const error = getProjectAiReview(useObservationsStore.getState(), projectId).error;
    if (error) {
      showError(error, {
        key: 'ai-review',
        retry: () => {
          void runAiReview();
        },
      });
    }
  };

  const report = useMemo(
    () =>
      buildReadinessReport({
        canvas,
        deterministicItems: deterministic,
        aiItems,
        dismissed,
        libraryStats,
      }),
    [canvas, deterministic, aiItems, dismissed, libraryStats],
  );

  const visibleItems = useMemo(() => {
    const base = showDismissed ? report.items : report.activeItems;
    return base.filter((item) => {
      if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
      if (stageFilter !== 'all' && item.stage !== stageFilter) return false;
      return true;
    });
  }, [report.items, report.activeItems, showDismissed, severityFilter, stageFilter]);

  if (!open) return null;

  const toggleSeverity = (sev: AssessmentSeverity): void => {
    setSeverityFilter((prev) => (prev === sev ? 'all' : sev));
  };

  const toggleStage = (stage: StageId): void => {
    setStageFilter((prev) => (prev === stage ? 'all' : stage));
  };

  return (
    <aside
      className="absolute top-0 right-0 bottom-0 z-30 w-[520px] max-w-full bg-panel border-l border-rule-strong flex flex-col"
      aria-label="Research Readiness Assessment"
      data-testid="readiness-drawer"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 h-11 border-b border-rule shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-sans text-[15px] font-medium text-ink-strong m-0 truncate">
            Readiness Assessment
          </h2>
          <span className="font-sans text-[11px] uppercase tracking-wider text-muted">
            No score · Evidence-anchored
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              downloadReadinessReport(projectTitle, report, {
                ...(aiReviewState.modelLabel ? { modelLabel: aiReviewState.modelLabel } : {}),
              })
            }
            data-testid="readiness-export-md"
          >
            Export Markdown
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label="Close Readiness Assessment"
            data-testid="readiness-close"
          >
            Close
          </Button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 select-text">
        {/* Three-way severity summary strip */}
        <section
          className="grid grid-cols-3 gap-2"
          aria-label="Severity summary"
          data-testid="readiness-summary"
        >
          {(
            [
              ['error', 'Actual errors', report.counts.error, 'readiness-count-error'],
              ['weakness', 'Potential weaknesses', report.counts.weakness, 'readiness-count-weakness'],
              [
                'needs-human-judgment',
                'Needs human judgment',
                report.counts.needsHumanJudgment,
                'readiness-count-judgment',
              ],
            ] as const
          ).map(([sev, label, count, testId]) => {
            const active = severityFilter === sev;
            return (
              <button
                key={sev}
                type="button"
                onClick={() => toggleSeverity(sev)}
                aria-pressed={active}
                className={`text-left border rounded-[6px] p-2.5 cursor-pointer transition-colors ${
                  active
                    ? 'border-ink-strong bg-sunken-2'
                    : 'border-rule bg-canvas hover:border-rule-strong'
                }`}
                data-testid={testId}
              >
                <span className="block font-sans text-[18px] leading-tight text-ink-strong">{count}</span>
                <span className="block font-sans text-[11px] uppercase tracking-wide text-muted mt-0.5">
                  {label}
                </span>
              </button>
            );
          })}
        </section>

        {/* 8-stage rollup grid */}
        <section aria-label="Stage breakdown" data-testid="readiness-stages">
          <div className="flex items-center justify-between mb-1.5">
            <h3 className="font-sans text-[11px] uppercase tracking-wider text-muted m-0">
              8-Stage Coverage
            </h3>
            {stageFilter !== 'all' && (
              <div className="flex items-center gap-2">
                {onFocusStage && (
                  <button
                    type="button"
                    onClick={() => onFocusStage(stageFilter)}
                    className="font-sans text-[11px] text-topic hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    data-testid="readiness-focus-stage-canvas"
                  >
                    Focus on canvas
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setStageFilter('all')}
                  className="font-sans text-[11px] text-muted hover:text-ink-strong bg-transparent border-0 p-0 cursor-pointer"
                  data-testid="readiness-clear-stage-filter"
                >
                  All stages
                </button>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {report.stages.map((s) => {
              const selected = stageFilter === s.stage;
              const total = s.counts.error + s.counts.weakness + s.counts.needsHumanJudgment;
              return (
                <button
                  key={s.stage}
                  type="button"
                  onClick={() => toggleStage(s.stage)}
                  aria-pressed={selected}
                  className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-[6px] border text-left cursor-pointer ${
                    selected
                      ? 'border-ink-strong bg-sunken-2'
                      : 'border-rule bg-canvas hover:border-rule-strong'
                  }`}
                  data-testid={`readiness-stage-${s.stage}`}
                >
                  <span className="min-w-0 truncate font-sans text-[12.5px] text-ink-strong">
                    <span className="font-sans text-[11px] text-muted mr-1">{STAGES[s.stage].order}.</span>
                    {SHORT_STAGE[s.stage]}
                  </span>
                  <span className="font-sans text-[11px] text-muted shrink-0">
                    {s.cards}c{total > 0 ? ` · ${total}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Provenance & Integrity Ledger */}
        <section
          className="border border-rule rounded-[6px] bg-canvas p-2.5 flex flex-col gap-1"
          aria-label="Provenance and integrity ledger"
          data-testid="readiness-provenance"
        >
          <h3 className="font-sans text-[11px] uppercase tracking-wider text-muted m-0">
            Provenance &amp; Integrity
          </h3>
          <p className="m-0 font-sans text-[11.5px] text-ink-read leading-relaxed">
            Cards: {report.provenance.totalNodes} ({report.provenance.byOrigin.researcher} researcher ·{' '}
            {report.provenance.byOrigin.ai} AI · {report.provenance.aiEdited} AI-edited ·{' '}
            {report.provenance.byOrigin.extracted} extracted)
          </p>
          <p className="m-0 font-sans text-[11.5px] text-ink-read leading-relaxed">
            Library: {report.provenance.acceptedSources} accepted ({report.provenance.metadataOnlySources}{' '}
            metadata-only · {report.provenance.incompleteCitations} incomplete citations)
          </p>
          <p className="m-0 font-sans text-[11.5px] text-ink-read leading-relaxed">
            Literature links: {report.provenance.consistentLinks} consistent · {report.provenance.conflictLinks}{' '}
            conflicts · {report.provenance.contradictionLinks} contradictions
          </p>
        </section>

        {/* On-demand AI semantic & judgment audit */}
        <section
          className="border border-rule rounded-[6px] bg-canvas p-2.5 flex flex-col gap-2"
          aria-label="AI semantic and judgment check"
          data-testid="readiness-ai-section"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="font-sans text-[11px] uppercase tracking-wider text-muted m-0">
                AI Semantic &amp; Judgment Check
              </h3>
              <p className="m-0 font-sans text-[12px] text-ink-3">
                Checks claim-to-passage fit and flags questions needing human judgment.
              </p>
            </div>
            {aiReviewAllowed && (
              <Button
                size="sm"
                variant="cobalt"
                loading={aiReviewState.loading}
                onClick={() => void runAiReview()}
                data-testid="readiness-ai-run"
              >
                {aiReviewState.loading ? 'Checking…' : aiReviewState.checkedAt ? 'Re-run check' : 'Run semantic check'}
              </Button>
            )}
          </div>
          {!aiReviewAllowed && (
            <p className="m-0 font-sans text-[12.5px] text-ink-read" data-testid="readiness-ai-pro-note">
              Deterministic structural checks run automatically on Free. Semantic &amp; judgment audit requires Pro.
            </p>
          )}
          {aiReviewState.checkedAt && !aiReviewState.loading && (
            <span className="font-sans text-[11px] text-muted" data-testid="readiness-ai-meta">
              Last checked with {aiReviewState.modelLabel || 'AI'}
            </span>
          )}
        </section>

        {/* Object-anchored issues */}
        <section aria-label="Assessment items" data-testid="readiness-issues">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h3 className="font-sans text-[11px] uppercase tracking-wider text-muted m-0">
              Object-Anchored Issues ({visibleItems.length})
            </h3>
            {report.counts.dismissed > 0 && (
              <label className="flex items-center gap-1.5 font-sans text-[11px] text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={showDismissed}
                  onChange={(e) => setShowDismissed(e.target.checked)}
                  data-testid="readiness-show-dismissed"
                />
                <span>Show dismissed ({report.counts.dismissed})</span>
              </label>
            )}
          </div>

          {visibleItems.length === 0 ? (
            <p className="m-0 font-sans text-[13px] text-muted py-2" data-testid="readiness-issues-empty">
              No assessment items match the current filters.
            </p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {visibleItems.map((item) => (
                <li
                  key={item.key}
                  className={`border rounded-[6px] p-2.5 flex flex-col gap-1.5 ${
                    item.dismissed ? 'border-rule bg-sunken opacity-75' : 'border-rule bg-canvas'
                  }`}
                  data-testid={`readiness-item-${item.key}`}
                  data-severity={item.severity}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        className={`font-sans text-[11px] uppercase tracking-wide px-1.5 py-0.5 rounded-[6px] border ${SEVERITY_BADGE_STYLE[item.severity]}`}
                      >
                        {SEVERITY_LABEL[item.severity]}
                      </span>
                      <span className="font-sans text-[11px] uppercase tracking-wide px-1.5 py-0.5 rounded-[6px] bg-sunken-2 text-muted">
                        {item.origin === 'deterministic' ? item.ruleId ?? item.kind : `AI · ${item.aiKind ?? 'review'}`}
                      </span>
                      <span className="font-sans text-[11px] uppercase tracking-wide px-1.5 py-0.5 rounded-[6px] border border-rule text-muted">
                        {SHORT_STAGE[item.stage]}
                      </span>
                    </div>
                    {item.origin === 'deterministic' && !item.dismissed && (
                      <button
                        type="button"
                        onClick={() => void observationsActions.dismiss(projectId, item.key, item.fingerprint)}
                        className="font-sans text-[11px] text-muted hover:text-ink-strong px-1.5 py-0.5 rounded-[6px] hover:bg-sunken-2 cursor-pointer shrink-0 bg-transparent border-0"
                        data-testid={`readiness-dismiss-${item.key}`}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>

                  <p className="m-0 font-sans text-[13px] font-medium text-ink-strong leading-snug">
                    {item.title}
                  </p>
                  {item.description !== item.title && (
                    <p className="m-0 font-sans text-[12.5px] text-ink-read leading-relaxed">
                      {item.description}
                    </p>
                  )}
                  {item.suggestion && (
                    <p className="m-0 font-sans text-[12px] text-ink-3 leading-relaxed">
                      {item.suggestion}
                    </p>
                  )}

                  {item.anchors.length > 0 && (
                    <div className="flex flex-col gap-1 mt-0.5">
                      {item.anchors.map((a, idx) => (
                        <button
                          key={`${a.anchor.libraryEntryId}:${a.anchor.page}:${a.anchor.start}:${idx}`}
                          type="button"
                          onClick={() => onOpenAnchor?.(a.anchor)}
                          className="text-left border-l-2 border-rule-strong pl-2 py-0.5 hover:bg-sunken rounded-r-[6px] cursor-pointer bg-transparent border-t-0 border-r-0 border-b-0"
                        >
                          <span className="block font-sans text-[11px] text-muted">
                            {a.label} · p. {a.anchor.page}
                          </span>
                          <span className="block font-sans text-[12px] italic text-ink-read">
                            “{a.anchor.quote}”
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Object jump links */}
                  {(item.nodeIds.length > 0 ||
                    item.edgeIds.length > 0 ||
                    item.entryIds.length > 0 ||
                    item.docRefs.length > 0 ||
                    (onOpenInterpretation && isInterpretationItem(item)) ||
                    (onOpenMethodology && isMethodologyRule(item.ruleId))) && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {item.nodeIds.map((nodeId) => (
                        <button
                          key={nodeId}
                          type="button"
                          onClick={() => onFocusNode(nodeId)}
                          className="font-sans text-[11.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                          data-testid={`readiness-focus-node-${nodeId}`}
                        >
                          {nodeTitleById.get(nodeId) ?? 'View card'}
                        </button>
                      ))}
                      {onSelectEdge &&
                        item.edgeIds.map((edgeId) => (
                          <button
                            key={edgeId}
                            type="button"
                            onClick={() => onSelectEdge(edgeId)}
                            className="font-sans text-[11.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                          >
                            Inspect connector
                          </button>
                        ))}
                      {item.entryIds.map((entryId) => (
                        <button
                          key={entryId}
                          type="button"
                          onClick={() => onOpenEntry?.(entryId)}
                          className="font-sans text-[11.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                        >
                          {entryTitleById.get(entryId) ?? 'Open in Library'}
                        </button>
                      ))}
                      {onOpenDocument &&
                        item.docRefs.map((d, idx) => (
                          <button
                            key={`${d.documentId}:${d.blockId ?? idx}`}
                            type="button"
                            onClick={() => onOpenDocument(d.documentId, d.blockId)}
                            className="font-sans text-[11.5px] text-accent hover:underline cursor-pointer bg-transparent border-0 p-0"
                          >
                            Open document passage
                          </button>
                        ))}
                      {onOpenInterpretation && isInterpretationItem(item) && (
                        <button
                          type="button"
                          onClick={() => onOpenInterpretation(item.nodeIds[0])}
                          className="font-sans text-[11.5px] text-topic hover:underline cursor-pointer bg-transparent border-0 p-0"
                          data-testid={`readiness-open-interpret-${item.key}`}
                        >
                          Compare with literature →
                        </button>
                      )}
                      {onOpenMethodology && isMethodologyRule(item.ruleId) && (
                        <button
                          type="button"
                          onClick={onOpenMethodology}
                          className="font-sans text-[11.5px] text-methodology hover:underline cursor-pointer bg-transparent border-0 p-0"
                        >
                          Open methodology →
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}
