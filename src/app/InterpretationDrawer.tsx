/**
 * `InterpretationDrawer` — Stage 7 Interpretation-against-literature workflow
 * (Milestone 3, `product-decisions.md` §8c, §0.3, §9f, §10b-E):
 *
 *   1. Lists researcher-originated `Finding` cards (with existing literature
 *      comparison counts) and lets the researcher compare one or all against
 *      accepted Evidence Library literature via `POST /api/ai/interpret`.
 *   2. Displays grounded synthesis + an explicit, non-collapsible
 *      **Limitations & caveats** section (§10b-E).
 *   3. Presents candidate `consistent-with` / `conflicts-with` comparisons
 *      with clickable verbatim `PassageAnchor` quotes (opening `SourceReader`)
 *      and item-by-item Accept / Dismiss.
 *   4. Presents candidate `Interpretation` cards with justification + ruled-out
 *      alternatives, inline editing before accept (`edited: true`), and
 *      single-undo placement (`derived-from` backing findings).
 */

import { useEffect, useMemo, useState } from 'react';

import { aiApi } from '../ai/api';
import { showError, showLoading, showSuccess } from './Toasts';
import {
  applyComparisonProposal,
  applyInterpretationProposal,
  canvasActions,
  orient,
  useCanvasStore,
} from '../data';
import type { Node, PassageAnchor, UUID } from '../data';
import type { InterpretComparison, InterpretProposal } from '../lib/ai/contracts';
import { useLibraryStore } from '../library';
import { Button } from '../ui/Button';

export interface InterpretationDrawerProps {
  readonly projectId: string;
  readonly open: boolean;
  readonly initialFindingId?: UUID | null;
  readonly aiAvailable: boolean;
  readonly onClose: () => void;
  readonly onShowNode: (nodeId: UUID) => void;
  readonly onOpenAnchor?: ((anchor: PassageAnchor) => void) | undefined;
}

interface ComparisonItemState {
  readonly comparison: InterpretComparison;
  readonly status: 'pending' | 'accepted' | 'dismissed';
}

interface ProposalItemState {
  readonly proposal: InterpretProposal;
  readonly status: 'pending' | 'accepted' | 'dismissed';
  readonly edited: boolean;
  readonly editingOpen: boolean;
}

interface InterpretSession {
  readonly summary: string;
  readonly limitations: readonly string[];
  readonly modelLabel: string;
  readonly discardedCount: number;
  readonly comparisons: Record<string, ComparisonItemState>;
  readonly comparisonOrder: readonly string[];
  readonly proposals: Record<string, ProposalItemState>;
  readonly proposalOrder: readonly string[];
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';

function isResearcherFindingNode(node: Node, sourceIds: ReadonlySet<UUID>, derivedFromEdges: ReadonlySet<UUID>): boolean {
  if (node.type !== 'finding') return false;
  if (node.provenance.origin === 'extracted') return false;
  if (derivedFromEdges.has(node.id) || sourceIds.has(node.id)) return false;
  return true;
}

export function InterpretationDrawer({
  projectId,
  open,
  initialFindingId = null,
  aiAvailable,
  onClose,
  onShowNode,
  onOpenAnchor,
}: InterpretationDrawerProps): JSX.Element | null {
  const canvas = useCanvasStore((s) => s.canvas);
  const entries = useLibraryStore((s) => s.entries);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);

  const [selectedIds, setSelectedIds] = useState<ReadonlySet<UUID>>(new Set());
  const [loading, setLoading] = useState(false);
  const [session, setSession] = useState<InterpretSession | null>(null);

  const researcherFindings = useMemo(() => {
    const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
    const extractedFromSource = new Set<UUID>();
    for (const e of canvas.edges) {
      if (e.relationType !== 'extracted-from') continue;
      const o = orient({ source: e.source, target: e.target, relationType: e.relationType }, (id) => byId.get(id)?.type);
      if (o && byId.get(o.object)?.type === 'source') extractedFromSource.add(o.subject);
    }
    return canvas.nodes.filter((n) => isResearcherFindingNode(n, new Set(), extractedFromSource));
  }, [canvas.nodes, canvas.edges]);

  const comparisonCounts = useMemo(() => {
    const counts = new Map<UUID, { consistent: number; conflicts: number }>();
    for (const e of canvas.edges) {
      if (e.relationType !== 'consistent-with' && e.relationType !== 'conflicts-with') continue;
      for (const id of [e.source, e.target]) {
        const cur = counts.get(id) ?? { consistent: 0, conflicts: 0 };
        if (e.relationType === 'consistent-with') cur.consistent += 1;
        else cur.conflicts += 1;
        counts.set(id, cur);
      }
    }
    return counts;
  }, [canvas.edges]);

  const acceptedSourceCount = useMemo(
    () => (inclusionsByProject[projectId] ?? []).filter((inc) => inc.status === 'accepted').length,
    [inclusionsByProject, projectId],
  );

  // Sync selection when drawer opens or initialFindingId changes.
  useEffect(() => {
    if (!open) return;
    if (initialFindingId && researcherFindings.some((f) => f.id === initialFindingId)) {
      setSelectedIds(new Set([initialFindingId]));
    } else {
      setSelectedIds(new Set(researcherFindings.map((f) => f.id)));
    }
  }, [open, initialFindingId, researcherFindings]);

  if (!open) return null;

  const nodeTitleById = new Map(canvas.nodes.map((n) => [n.id, n.title.trim() || 'Untitled idea']));
  const entryTitleById = new Map(
    entries.map((e) => [
      e.id,
      typeof e.metadata.title === 'string' && e.metadata.title.trim().length > 0
        ? e.metadata.title.trim()
        : 'Library source',
    ]),
  );

  const toggleFinding = (id: UUID): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRun = async (): Promise<void> => {
    if (!aiAvailable || loading) return;
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setLoading(true);
    showLoading('Comparing findings against the literature…', { key: 'interpret' });
    try {
      const res = await aiApi.interpret({ projectId, findingIds: ids });
      const comparisons: Record<string, ComparisonItemState> = {};
      const comparisonOrder: string[] = [];
      for (const c of res.comparisons) {
        comparisons[c.key] = { comparison: c, status: 'pending' };
        comparisonOrder.push(c.key);
      }
      const proposals: Record<string, ProposalItemState> = {};
      const proposalOrder: string[] = [];
      for (const p of res.interpretations) {
        proposals[p.key] = { proposal: p, status: 'pending', edited: false, editingOpen: false };
        proposalOrder.push(p.key);
      }
      setSession({
        summary: res.summary,
        limitations: res.limitations,
        modelLabel: res.model.label,
        discardedCount: res.discardedCount,
        comparisons,
        comparisonOrder,
        proposals,
        proposalOrder,
      });
      const count = res.comparisons.length + res.interpretations.length;
      showSuccess(
        count === 0
          ? 'Comparison finished with nothing new to review.'
          : `Compared ${ids.length} ${ids.length === 1 ? 'finding' : 'findings'} against the literature.`,
        { key: 'interpret' },
      );
    } catch (err) {
      showError(
        err instanceof Error ? err.message : 'Could not compare findings against literature.',
        {
          key: 'interpret',
          retry: () => {
            void handleRun();
          },
        },
      );
    } finally {
      setLoading(false);
    }
  };

  const handleAcceptComparison = (key: string): void => {
    if (!session) return;
    const item = session.comparisons[key];
    if (!item || item.status !== 'pending') return;
    const entry = entries.find((e) => e.id === item.comparison.libraryEntryId);
    const res = applyComparisonProposal(useCanvasStore.getState().canvas, item.comparison, {
      modelLabel: session.modelLabel,
      ...(entry ? { sourceEntry: { id: entry.id, metadata: entry.metadata } } : {}),
    });
    if (res.canvas !== useCanvasStore.getState().canvas) {
      canvasActions.applyCanvas(res.canvas);
    }
    setSession((prev) =>
      prev
        ? {
            ...prev,
            comparisons: {
              ...prev.comparisons,
              [key]: { ...item, status: 'accepted' },
            },
          }
        : null,
    );
  };

  const handleDismissComparison = (key: string): void => {
    setSession((prev) => {
      if (!prev || !prev.comparisons[key]) return prev;
      return {
        ...prev,
        comparisons: {
          ...prev.comparisons,
          [key]: { ...prev.comparisons[key]!, status: 'dismissed' },
        },
      };
    });
  };

  const handleToggleProposalEdit = (key: string): void => {
    setSession((prev) => {
      if (!prev || !prev.proposals[key]) return prev;
      const cur = prev.proposals[key]!;
      return {
        ...prev,
        proposals: {
          ...prev.proposals,
          [key]: { ...cur, editingOpen: !cur.editingOpen },
        },
      };
    });
  };

  const handlePatchProposal = (key: string, patch: { title?: string; body?: string }): void => {
    setSession((prev) => {
      if (!prev || !prev.proposals[key]) return prev;
      const cur = prev.proposals[key]!;
      return {
        ...prev,
        proposals: {
          ...prev.proposals,
          [key]: {
            ...cur,
            edited: true,
            proposal: {
              ...cur.proposal,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.body !== undefined ? { body: patch.body } : {}),
            },
          },
        },
      };
    });
  };

  const handleAcceptProposal = (key: string): void => {
    if (!session) return;
    const item = session.proposals[key];
    if (!item || item.status !== 'pending') return;
    const res = applyInterpretationProposal(useCanvasStore.getState().canvas, item.proposal, {
      modelLabel: session.modelLabel,
      edited: item.edited,
    });
    canvasActions.applyCanvas(res.canvas);
    setSession((prev) =>
      prev
        ? {
            ...prev,
            proposals: {
              ...prev.proposals,
              [key]: { ...item, status: 'accepted', editingOpen: false },
            },
          }
        : null,
    );
  };

  const handleDismissProposal = (key: string): void => {
    setSession((prev) => {
      if (!prev || !prev.proposals[key]) return prev;
      return {
        ...prev,
        proposals: {
          ...prev.proposals,
          [key]: { ...prev.proposals[key]!, status: 'dismissed' },
        },
      };
    });
  };

  return (
    <aside
      className="fixed top-12 right-0 bottom-0 z-30 w-[460px] max-w-full bg-panel border-l border-rule-strong flex flex-col"
      aria-label="Compare with literature"
      data-testid="interpretation-drawer"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 h-11 border-b border-rule shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-sans text-[15px] font-medium text-ink-strong m-0 truncate">
            Compare with literature
          </h2>
          <span className={`${MONO} text-evidence`}>Stage 7</span>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} data-testid="interpret-close">
          Close
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 select-text">
        {/* Researcher findings selection */}
        <section className="flex flex-col gap-2" data-testid="interpret-findings">
          <div className="flex items-center justify-between">
            <span className={`${MONO} text-muted`}>Your findings ({researcherFindings.length})</span>
            <span className="font-sans text-[11px] text-muted">{acceptedSourceCount} accepted sources</span>
          </div>

          {researcherFindings.length === 0 ? (
            <p className="m-0 font-sans text-[13px] text-ink-3" data-testid="interpret-no-findings">
              Add a researcher Finding card to your canvas first to compare it against accepted literature.
            </p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
              {researcherFindings.map((f) => {
                const counts = comparisonCounts.get(f.id) ?? { consistent: 0, conflicts: 0 };
                return (
                  <li
                    key={f.id}
                    className="border border-rule rounded-[6px] bg-canvas px-2.5 py-2 flex items-center justify-between gap-2"
                  >
                    <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(f.id)}
                        onChange={() => toggleFinding(f.id)}
                        data-testid={`interpret-select-${f.id}`}
                      />
                      <span className="font-sans text-[13px] text-ink-strong truncate">
                        {f.title.trim() || 'Untitled finding'}
                      </span>
                    </label>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-sans text-[11px] text-muted">
                        {counts.consistent} consistent · {counts.conflicts} conflict
                      </span>
                      <button
                        type="button"
                        onClick={() => onShowNode(f.id)}
                        className="font-sans text-[11px] text-accent hover:underline bg-transparent border-0 p-0 cursor-pointer"
                      >
                        Show
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex items-center gap-2 pt-1">
            <Button
              size="sm"
              variant="cobalt"
              loading={loading}
              disabled={!aiAvailable || researcherFindings.length === 0 || selectedIds.size === 0}
              onClick={() => void handleRun()}
              data-testid="interpret-run"
            >
              {loading ? 'Comparing…' : session ? 'Compare again' : 'Compare against literature'}
            </Button>
            {!aiAvailable && (
              <span className="font-sans text-[12px] text-muted">Configure AI in settings to run comparisons.</span>
            )}
          </div>
        </section>

        {session && (
          <>
            {/* Synthesis */}
            <section
              className="border border-rule rounded-[6px] bg-canvas p-3 flex flex-col gap-1.5"
              data-testid="interpret-summary"
            >
              <span className={`${MONO} text-muted`}>Grounded synthesis</span>
              <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-strong">{session.summary}</p>
            </section>

            {/* Mandatory Limitations & Caveats (§10b-E) */}
            <section
              className="border border-evidence/40 bg-evidence-soft rounded-[6px] p-3 flex flex-col gap-1.5"
              data-testid="interpret-limitations"
            >
              <span className={`${MONO} text-evidence`}>Limitations &amp; caveats</span>
              {session.limitations.length === 0 ? (
                <p className="m-0 font-sans text-[12.5px] text-ink-read">No additional limitations returned.</p>
              ) : (
                <ul className="m-0 pl-4 flex flex-col gap-1 font-sans text-[12.5px] text-ink-read">
                  {session.limitations.map((lim, idx) => (
                    <li key={idx}>{lim}</li>
                  ))}
                </ul>
              )}
            </section>

            {/* Candidate comparisons */}
            <section className="flex flex-col gap-2" data-testid="interpret-comparisons">
              <span className={`${MONO} text-muted`}>
                Candidate comparisons ({session.comparisonOrder.length})
              </span>
              {session.comparisonOrder.length === 0 ? (
                <p className="m-0 font-sans text-[12.5px] text-muted">
                  No passage-grounded comparisons were proposed.
                </p>
              ) : (
                <ul className="m-0 p-0 list-none flex flex-col gap-2">
                  {session.comparisonOrder.map((key) => {
                    const entry = session.comparisons[key]!;
                    const c = entry.comparison;
                    const srcTitle = entryTitleById.get(c.libraryEntryId) ?? 'Library source';
                    return (
                      <li
                        key={key}
                        className="border border-rule rounded-[6px] bg-canvas p-2.5 flex flex-col gap-1.5"
                        data-testid={`interpret-comparison-${key}`}
                        data-status={entry.status}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-sans text-[11px] uppercase tracking-wide px-1.5 py-0.5 rounded-[6px] border ${
                              c.relation === 'conflicts-with'
                                ? 'border-question/40 text-question bg-danger-soft'
                                : 'border-finding/40 text-finding bg-sunken'
                            }`}
                          >
                            {c.relation === 'conflicts-with' ? 'Conflicts with' : 'Consistent with'}
                          </span>
                          <span className="font-sans text-[11px] text-muted">{entry.status}</span>
                        </div>
                        <p className="m-0 font-sans text-[13px] font-medium text-ink-strong">
                          {nodeTitleById.get(c.findingId) ?? 'Finding'} ↔ {srcTitle}
                        </p>
                        <p className="m-0 font-sans text-[12.5px] text-ink-read">{c.explanation}</p>
                        <button
                          type="button"
                          onClick={() => onOpenAnchor?.(c.citedAnchor)}
                          className="text-left border-l-2 border-rule-strong pl-2 py-0.5 hover:bg-sunken rounded-r-[6px] cursor-pointer bg-transparent border-t-0 border-r-0 border-b-0"
                          data-testid={`interpret-anchor-${key}`}
                        >
                          <span className="block font-sans text-[11px] text-muted">
                            {srcTitle} · p. {c.citedAnchor.page}
                          </span>
                          <span className="block font-sans text-[12px] italic text-ink-read">
                            “{c.citedAnchor.quote}”
                          </span>
                        </button>
                        {entry.status === 'pending' && (
                          <div className="flex items-center gap-2 pt-1">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => handleAcceptComparison(key)}
                              data-testid={`interpret-accept-comparison-${key}`}
                            >
                              Accept link
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDismissComparison(key)}
                              data-testid={`interpret-dismiss-comparison-${key}`}
                            >
                              Dismiss
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Candidate Interpretation cards */}
            <section className="flex flex-col gap-2" data-testid="interpret-proposals">
              <span className={`${MONO} text-muted`}>
                Candidate interpretations ({session.proposalOrder.length})
              </span>
              {session.proposalOrder.length === 0 ? (
                <p className="m-0 font-sans text-[12.5px] text-muted">
                  No candidate interpretation cards proposed.
                </p>
              ) : (
                <ul className="m-0 p-0 list-none flex flex-col gap-2">
                  {session.proposalOrder.map((key) => {
                    const item = session.proposals[key]!;
                    const prop = item.proposal;
                    return (
                      <li
                        key={key}
                        className="border border-rule rounded-[6px] bg-canvas p-2.5 flex flex-col gap-1.5"
                        data-testid={`interpret-proposal-${key}`}
                        data-status={item.status}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`${MONO} text-evidence`}>
                            Interpretation{item.edited ? ' · edited' : ''}
                          </span>
                          <span className="font-sans text-[11px] text-muted">{item.status}</span>
                        </div>

                        {item.editingOpen ? (
                          <div className="flex flex-col gap-1.5">
                            <input
                              type="text"
                              value={prop.title}
                              onChange={(e) => handlePatchProposal(key, { title: e.target.value })}
                              className="w-full px-2 py-1 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong"
                              aria-label="Interpretation title"
                              data-testid={`interpret-edit-title-${key}`}
                            />
                            <textarea
                              value={prop.body}
                              onChange={(e) => handlePatchProposal(key, { body: e.target.value })}
                              rows={3}
                              className="w-full px-2 py-1 rounded-[6px] border border-rule bg-paper font-sans text-[12.5px] text-ink-read"
                              aria-label="Interpretation notes"
                              data-testid={`interpret-edit-body-${key}`}
                            />
                          </div>
                        ) : (
                          <>
                            <p className="m-0 font-sans text-[13.5px] font-medium text-ink-strong">{prop.title}</p>
                            <p className="m-0 font-sans text-[12.5px] text-ink-read">{prop.body}</p>
                          </>
                        )}

                        <p className="m-0 font-sans text-[12px] text-ink-3">
                          <strong className="font-medium">Why:</strong> {prop.rationale.justification}
                        </p>
                        {prop.rationale.ruledOut.length > 0 && (
                          <p className="m-0 font-sans text-[11.5px] text-muted">
                            Ruled out: {prop.rationale.ruledOut.map((r) => `${r.option} (${r.reason})`).join('; ')}
                          </p>
                        )}

                        {item.status === 'pending' && (
                          <div className="flex items-center gap-2 pt-1">
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => handleAcceptProposal(key)}
                              data-testid={`interpret-accept-proposal-${key}`}
                            >
                              Accept card
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => handleToggleProposalEdit(key)}
                              data-testid={`interpret-edit-proposal-${key}`}
                            >
                              {item.editingOpen ? 'Done editing' : 'Edit'}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleDismissProposal(key)}
                              data-testid={`interpret-dismiss-proposal-${key}`}
                            >
                              Dismiss
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
