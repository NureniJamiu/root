/**
 * `MethodologyDrawer` — Stage 5 Methodology workspace drawer (Milestone 2,
 * `product-decisions.md` §7, §7a–7c):
 *
 *   1. Deterministic consistency & traceability issues currently active on the
 *      canvas, with an on-demand AI "Explain & suggest alternatives" helper
 *      (AI explains and recommends; deterministic rules detect).
 *   2. Lightweight C-then-B context-aware methodology diagnostic (`goal`,
 *      `dataKind`, `constraints`) that calls `POST /api/ai/methodology`.
 *   3. Node-by-node Candidate Subgraph reviewer: every proposed node displays
 *      its justification and ruled-out alternatives, can be edited inline
 *      before acceptance (stamping `edited: true`), and connects automatically
 *      to existing framing cards and already-accepted candidates.
 *   4. Optional `footerSlot` for Instrument Export controls (Slice 5).
 */

import { useCallback, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { aiApi } from '../ai/api';
import { showError, showLoading, showSuccess } from './Toasts';
import { toPromptCanvas } from '../ai/promptCanvas';
import {
  canvasActions,
  fieldDescriptors,
  nodeTypeLabel,
  runRules,
  useCanvasStore,
} from '../data';
import type { Issue, RuleId, UUID } from '../data';
import type {
  MethodologyAlternative,
  MethodologyCandidateEdge,
  MethodologyCandidateNode,
  MethodologyDataKind,
  MethodologyGoal,
} from '../lib/ai/contracts';
import { Button } from '../ui';
import {
  buildInstrumentModel,
  downloadInstrument,
} from '../editor/export/instrumentExport';
import type { InstrumentExportFormat } from '../editor/export/instrumentExport';

export interface MethodologyDrawerProps {
  readonly open: boolean;
  readonly aiAvailable: boolean;
  readonly onClose: () => void;
  readonly onShowNode: (nodeId: UUID) => void;
  readonly footerSlot?: ReactNode;
}

const METHODOLOGY_RULE_SET: ReadonlySet<RuleId> = new Set<RuleId>([
  'methodology-approach-design-mismatch',
  'methodology-design-instrument-mismatch',
  'methodology-analysis-mismatch',
  'instrument-item-unlinked',
  'objective-without-instrument-item',
  'instrument-without-items',
  'experimental-missing-control',
]);

const GOALS: ReadonlyArray<{ readonly id: MethodologyGoal; readonly label: string; readonly hint: string }> = [
  {
    id: 'measure-relationships',
    label: 'Measure variables or relationships',
    hint: 'Correlate factors, test hypotheses or survey a population',
  },
  {
    id: 'explore-experiences',
    label: 'Explore lived experiences or context',
    hint: 'Understand perspectives, meanings, cases or practices in depth',
  },
  {
    id: 'evaluate-intervention',
    label: 'Evaluate a treatment or intervention',
    hint: 'Compare experimental and control conditions over a protocol',
  },
  {
    id: 'mixed-inquiry',
    label: 'Combine quantitative & qualitative inquiry',
    hint: 'Pair numerical breadth with qualitative explanation (mixed methods)',
  },
];

const DATA_KINDS: ReadonlyArray<{ readonly id: MethodologyDataKind; readonly label: string }> = [
  { id: 'numbers', label: 'Numerical / structured' },
  { id: 'words-observations', label: 'Interviews / text / observations' },
  { id: 'both', label: 'Both quantitative & qualitative' },
];

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';

function humanize(id: string): string {
  const words = id.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface CandidateDraftState {
  readonly node: MethodologyCandidateNode;
  readonly status: 'pending' | 'accepted' | 'dismissed';
  readonly edited: boolean;
  readonly editingOpen: boolean;
  readonly placedNodeId?: UUID;
}

interface ProposalSession {
  readonly summary: string;
  readonly modelLabel: string;
  readonly selfChecked: boolean;
  readonly candidates: Record<string, CandidateDraftState>;
  readonly order: readonly string[];
  readonly edges: readonly MethodologyCandidateEdge[];
}

interface ExplainResultState {
  readonly explanation: string;
  readonly alternatives: readonly MethodologyAlternative[];
}

export function MethodologyDrawer({
  open,
  aiAvailable,
  onClose,
  onShowNode,
  footerSlot,
}: MethodologyDrawerProps): JSX.Element | null {
  const canvas = useCanvasStore((s) => s.canvas);

  const [goal, setGoal] = useState<MethodologyGoal>('measure-relationships');
  const [dataKind, setDataKind] = useState<MethodologyDataKind>('numbers');
  const [constraints, setConstraints] = useState('');
  const [loading, setLoading] = useState(false);
  const [session, setSession] = useState<ProposalSession | null>(null);

  const [explainingKey, setExplainingKey] = useState<string | null>(null);
  const [explanations, setExplanations] = useState<Record<string, ExplainResultState>>({});

  const methodologyIssues: readonly Issue[] = runRules(canvas).filter((i) =>
    METHODOLOGY_RULE_SET.has(i.ruleId),
  );
  const instruments = canvas.nodes.filter((n) => n.type === 'instrument');

  const handleExportInstrument = useCallback((instrumentId: UUID, format: InstrumentExportFormat) => {
    void downloadInstrument(useCanvasStore.getState().canvas, instrumentId, format);
  }, []);

  const framingCounts = {
    objectives: canvas.nodes.filter((n) => n.type === 'objective').length,
    questions: canvas.nodes.filter((n) => n.type === 'research-question').length,
    hypotheses: canvas.nodes.filter((n) => n.type === 'hypothesis').length,
    variables: canvas.nodes.filter((n) => n.type === 'variable').length,
  };

  async function runProposal(): Promise<void> {
    setLoading(true);
    showLoading('Proposing a methodology…', { key: 'methodology-propose' });
    try {
      const currentCanvas = useCanvasStore.getState().canvas;
      const res = await aiApi.methodology({
        intake: {
          goal,
          dataKind,
          ...(constraints.trim() ? { constraints: constraints.trim() } : {}),
        },
        canvas: toPromptCanvas(currentCanvas),
      });
      const candidates: Record<string, CandidateDraftState> = {};
      const order: string[] = [];
      for (const n of res.nodes) {
        candidates[n.key] = {
          node: n,
          status: 'pending',
          edited: false,
          editingOpen: false,
        };
        order.push(n.key);
      }
      setSession({
        summary: res.summary,
        modelLabel: res.model?.label || 'AI Assistant',
        selfChecked: res.selfChecked,
        candidates,
        order,
        edges: res.edges,
      });
      const count = res.nodes.length;
      showSuccess(
        count === 0
          ? 'Methodology proposal ready.'
          : `Proposed ${count} methodology ${count === 1 ? 'card' : 'cards'} to review.`,
        { key: 'methodology-propose' },
      );
    } catch (err) {
      showError(
        err instanceof Error ? err.message : 'Could not propose a methodology right now.',
        {
          key: 'methodology-propose',
          retry: () => {
            void runProposal();
          },
        },
      );
    } finally {
      setLoading(false);
    }
  }

  const handleSubmit = (e: FormEvent): void => {
    e.preventDefault();
    void runProposal();
  };

  const updateCandidate = useCallback(
    (key: string, updater: (prev: CandidateDraftState) => CandidateDraftState) => {
      setSession((prev) => {
        if (!prev || !prev.candidates[key]) return prev;
        return {
          ...prev,
          candidates: {
            ...prev.candidates,
            [key]: updater(prev.candidates[key]!),
          },
        };
      });
    },
    [],
  );

  const handleAccept = useCallback(
    (key: string) => {
      if (!session) return;
      const item = session.candidates[key];
      if (!item || item.status === 'accepted') return;

      const acceptedByKey = new Map<string, UUID>();
      for (const [k, st] of Object.entries(session.candidates)) {
        if (st.status === 'accepted' && st.placedNodeId) {
          acceptedByKey.set(k, st.placedNodeId);
        }
      }

      const placed = canvasActions.acceptMethodologyNode({
        candidate: item.node,
        edges: session.edges,
        acceptedByKey,
        model: session.modelLabel,
        editedBeforeAccept: item.edited,
      });

      if (placed) {
        updateCandidate(key, (prev) => ({
          ...prev,
          status: 'accepted',
          editingOpen: false,
          placedNodeId: placed.nodeId,
        }));
        // A methodology grid can land beside the visible canvas; bring the
        // freshly accepted card into view so it is never accepted unseen.
        onShowNode(placed.nodeId);
      }
    },
    [session, updateCandidate, onShowNode],
  );

  const handleExplain = useCallback(async (issue: Issue) => {
    const subjectId = issue.nodeIds[0];
    if (!subjectId) return;
    const issueKey = `${issue.ruleId}:${subjectId}`;
    setExplainingKey(issueKey);
    showLoading('Explaining this check…', { key: `methodology-explain-${issueKey}` });
    try {
      const currentCanvas = useCanvasStore.getState().canvas;
      const res = await aiApi.explainMethodology({
        nodeId: subjectId,
        ruleId: issue.ruleId,
        hint: issue.hint,
        canvas: toPromptCanvas(currentCanvas, [subjectId]),
      });
      setExplanations((prev) => ({
        ...prev,
        [issueKey]: { explanation: res.explanation, alternatives: res.alternatives },
      }));
      showSuccess('Explanation ready.', { key: `methodology-explain-${issueKey}` });
    } catch (err) {
      showError(
        err instanceof Error ? err.message : 'Could not fetch explanation.',
        { key: `methodology-explain-${issueKey}` },
      );
    } finally {
      setExplainingKey(null);
    }
  }, []);

  if (!open) return null;

  const nodeTitleById = (ref: string): string => {
    const cand = session?.candidates[ref];
    if (cand) return `${nodeTypeLabel(cand.node.type)}: ${cand.node.title}`;
    const existing = canvas.nodes.find((n) => n.id === ref);
    if (existing) return `${nodeTypeLabel(existing.type)}: ${existing.title || 'Untitled'}`;
    return ref;
  };

  return (
    <aside
      className="fixed top-12 right-0 bottom-0 z-40 w-[440px] max-w-full bg-panel border-l border-rule flex flex-col overflow-hidden"
      aria-label="Methodology design workspace"
      data-testid="methodology-drawer"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-rule bg-panel-2">
        <div className="flex flex-col gap-0.5">
          <span className={`${MONO} text-methodology`}>Stage 5 · Methodology</span>
          <h2 className="m-0 font-sans text-[18px] font-normal text-ink-strong">
            Methodology &amp; Experimental Design
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close methodology drawer"
          className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] border-0 bg-transparent text-muted hover:text-ink-strong hover:bg-sunken cursor-pointer"
          data-testid="methodology-drawer-close"
        >
          ✕
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-5">
        {/* 1. Active Deterministic Consistency Checks */}
        {methodologyIssues.length > 0 && (
          <section className="flex flex-col gap-2" data-testid="methodology-issues-section">
            <span className={`${MONO} text-danger`}>
              Consistency checks ({methodologyIssues.length})
            </span>
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {methodologyIssues.map((iss, idx) => {
                const subjectId = iss.nodeIds[0];
                const issueKey = `${iss.ruleId}:${subjectId ?? idx}`;
                const explained = explanations[issueKey];
                return (
                  <li
                    key={issueKey}
                    className="p-2.5 rounded-[6px] border border-danger/40 bg-danger-soft/50 flex flex-col gap-1.5"
                    data-testid={`methodology-issue-${iss.ruleId}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-[11px] font-medium uppercase text-danger">
                        {iss.label}
                      </span>
                      {subjectId && (
                        <button
                          type="button"
                          onClick={() => onShowNode(subjectId)}
                          className={`bg-transparent border-0 p-0 text-topic hover:text-ink-strong cursor-pointer ${MONO}`}
                        >
                          Show card
                        </button>
                      )}
                    </div>
                    <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink">
                      {iss.hint}
                    </p>
                    {aiAvailable && subjectId && (
                      <div className="pt-1 flex flex-col gap-2">
                        <button
                          type="button"
                          disabled={explainingKey === issueKey}
                          onClick={() => void handleExplain(iss)}
                          className={`self-start bg-transparent border-0 p-0 text-methodology hover:text-ink-strong cursor-pointer ${MONO}`}
                          data-testid={`methodology-explain-${iss.ruleId}`}
                        >
                          {explainingKey === issueKey ? 'Explaining…' : 'Explain & suggest alternatives'}
                        </button>
                        {explained && (
                          <div
                            className="p-2 rounded-[6px] border border-rule bg-panel flex flex-col gap-2"
                            data-testid={`methodology-explanation-${iss.ruleId}`}
                          >
                            <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink">
                              {explained.explanation}
                            </p>
                            {explained.alternatives.map((alt, aIdx) => (
                              <div
                                key={`${alt.label}-${aIdx}`}
                                className="pt-1.5 border-t border-rule flex items-start justify-between gap-2"
                              >
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-sans text-[11.5px] font-medium text-ink-strong">
                                    {alt.label}
                                  </span>
                                  <span className="font-sans text-[12px] leading-[17px] text-ink-read">
                                    {alt.reason}
                                  </span>
                                </div>
                                {alt.patch && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                      const patch = alt.patch!;
                                      canvasActions.updateNode(patch.nodeId, {
                                        ...(patch.type ? { type: patch.type } : {}),
                                        ...(patch.fields ? { fields: patch.fields } : {}),
                                      });
                                    }}
                                    data-testid={`methodology-apply-alt-${aIdx}`}
                                  >
                                    Apply
                                  </Button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 2. Context-aware C-then-B Intake */}
        <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className={`${MONO} text-ink-3`}>Methodology diagnostic</span>
            <span className="font-sans text-[11px] text-muted">
              {framingCounts.objectives} obj · {framingCounts.questions} RQ · {framingCounts.variables} var
            </span>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3" data-testid="methodology-intake-form">
            <div className="flex flex-col gap-1">
              <span className="font-sans text-[13px] text-ink-strong">1. What is your primary inquiry goal?</span>
              <div className="flex flex-col gap-1">
                {GOALS.map((g) => (
                  <label
                    key={g.id}
                    className={`flex items-start gap-2 p-2 rounded-[6px] border cursor-pointer ${
                      goal === g.id ? 'border-methodology bg-sunken/60' : 'border-rule bg-panel hover:border-rule-strong'
                    }`}
                    data-testid={`methodology-goal-${g.id}`}
                  >
                    <input
                      type="radio"
                      name="methodology-goal"
                      value={g.id}
                      checked={goal === g.id}
                      onChange={() => setGoal(g.id)}
                      className="mt-1"
                    />
                    <span className="flex flex-col">
                      <span className="font-sans text-[13px] font-medium text-ink-strong">{g.label}</span>
                      <span className="font-sans text-[11.5px] text-ink-3">{g.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-sans text-[13px] text-ink-strong">2. What kind of data will you analyse?</span>
              <select
                value={dataKind}
                onChange={(e) => setDataKind(e.target.value as MethodologyDataKind)}
                className="h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[11.5px] text-ink"
                data-testid="methodology-data-kind"
              >
                {DATA_KINDS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-sans text-[13px] text-ink-strong">
                3. Any practical constraints? <span className="text-ink-3">(optional)</span>
              </span>
              <input
                type="text"
                value={constraints}
                maxLength={500}
                onChange={(e) => setConstraints(e.target.value)}
                placeholder="e.g., No random assignment; 8-week semester; archival data…"
                className="h-8 px-2.5 bg-panel border border-rule-strong rounded-[6px] font-sans text-[13px] text-ink"
                data-testid="methodology-constraints"
              />
            </label>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className={`bg-transparent border-0 p-0 text-ink-3 hover:text-ink-strong cursor-pointer ${MONO}`}
                data-testid="methodology-intake-skip"
              >
                Skip to canvas
              </button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!aiAvailable || loading}
                data-testid="methodology-propose-submit"
              >
                {loading ? 'Checking & proposing…' : session ? 'Re-propose methodology' : 'Propose methodology'}
              </Button>
            </div>
          </form>
        </section>

        {/* 3. Candidate Subgraph Reviewer (Node-by-node acceptance, §7b) */}
        {session && (
          <section className="border-t border-rule pt-4 flex flex-col gap-3" data-testid="methodology-candidates">
            <div className="flex items-center justify-between gap-2">
              <span className={`${MONO} text-ink-3`}>Candidate methodology</span>
              {session.selfChecked && (
                <span
                  className="px-1.5 py-0.5 rounded-[6px] border border-finding/40 bg-sunken font-sans text-[11px] uppercase text-finding"
                  data-testid="methodology-self-checked"
                >
                  Consistency-checked
                </span>
              )}
            </div>
            <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
              {session.summary}
            </p>

            <div className="flex flex-col gap-2.5">
              {session.order.map((key) => {
                const entry = session.candidates[key];
                if (!entry || entry.status === 'dismissed') return null;
                const { node, status, editingOpen } = entry;
                const linkedEdges = session.edges.filter((e) => e.from === key || e.to === key);
                const descriptors = fieldDescriptors(node.type).filter(
                  (d) => d.kind === 'enum' || d.kind === 'string' || d.kind === 'number',
                );

                return (
                  <div
                    key={key}
                    className={`p-3 rounded-[6px] border flex flex-col gap-2 ${
                      status === 'accepted'
                        ? 'border-finding/40 bg-sunken/40'
                        : 'border-rule-strong bg-panel'
                    }`}
                    data-testid={`methodology-candidate-${key}`}
                    data-candidate-type={node.type}
                    data-candidate-status={status}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`${MONO} text-methodology`}>
                        {nodeTypeLabel(node.type)}
                      </span>
                      {status === 'accepted' && entry.placedNodeId ? (
                        <button
                          type="button"
                          onClick={() => onShowNode(entry.placedNodeId!)}
                          className={`bg-transparent border-0 p-0 text-finding hover:text-ink-strong cursor-pointer ${MONO}`}
                          data-testid={`methodology-show-${key}`}
                        >
                          Accepted · Show
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updateCandidate(key, (prev) => ({ ...prev, editingOpen: !prev.editingOpen }))
                          }
                          className={`bg-transparent border-0 p-0 text-ink-3 hover:text-ink-strong cursor-pointer ${MONO}`}
                          data-testid={`methodology-edit-toggle-${key}`}
                        >
                          {editingOpen ? 'Done' : 'Edit'}
                        </button>
                      )}
                    </div>

                    {editingOpen && status === 'pending' ? (
                      <div className="flex flex-col gap-2" data-testid={`methodology-edit-pane-${key}`}>
                        <input
                          type="text"
                          value={node.title}
                          onChange={(e) =>
                            updateCandidate(key, (prev) => ({
                              ...prev,
                              edited: true,
                              node: { ...prev.node, title: e.target.value },
                            }))
                          }
                          className="h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[13.5px] text-ink"
                          data-testid={`methodology-edit-title-${key}`}
                        />
                        {descriptors.map((d) =>
                          d.kind === 'enum' ? (
                            <label key={d.key} className="flex items-center justify-between gap-2">
                              <span className={MONO}>{humanize(d.key)}</span>
                              <select
                                value={String(node.fields[d.key] ?? '')}
                                onChange={(e) =>
                                  updateCandidate(key, (prev) => ({
                                    ...prev,
                                    edited: true,
                                    node: {
                                      ...prev.node,
                                      fields: { ...prev.node.fields, [d.key]: e.target.value || undefined },
                                    },
                                  }))
                                }
                                className="h-7 px-1.5 bg-panel border border-rule-strong rounded-[6px] font-sans text-[11px]"
                                data-testid={`methodology-edit-field-${key}-${d.key}`}
                              >
                                <option value="">Not specified</option>
                                {d.options.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {humanize(opt)}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : (
                            <label key={d.key} className="flex items-center justify-between gap-2">
                              <span className={MONO}>{humanize(d.key)}</span>
                              <input
                                type={d.kind === 'number' ? 'number' : 'text'}
                                step={d.kind === 'number' && !d.integer ? 'any' : undefined}
                                value={String(node.fields[d.key] ?? '')}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  let value: unknown = raw || undefined;
                                  if (d.kind === 'number') {
                                    const parsed = Number(raw);
                                    value = raw.trim() !== '' && Number.isFinite(parsed) ? parsed : undefined;
                                  }
                                  updateCandidate(key, (prev) => ({
                                    ...prev,
                                    edited: true,
                                    node: {
                                      ...prev.node,
                                      fields: { ...prev.node.fields, [d.key]: value },
                                    },
                                  }));
                                }}
                                className="h-7 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[11px]"
                                data-testid={`methodology-edit-field-${key}-${d.key}`}
                              />
                            </label>
                          ),
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="font-sans text-[15px] font-medium text-ink-strong">
                          {node.title}
                        </div>
                        {Object.keys(node.fields).length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {Object.entries(node.fields)
                              .filter(([, v]) => v !== undefined && v !== '')
                              .map(([k, v]) => (
                                <span
                                  key={k}
                                  className="px-1.5 py-[1px] rounded-[6px] border border-rule bg-sunken font-sans text-[11px] text-ink-2"
                                >
                                  {humanize(k)}: {Array.isArray(v) ? v.join(', ') : String(v)}
                                </span>
                              ))}
                          </div>
                        )}
                      </>
                    )}

                    {/* Justification & Ruled-out alternatives (§7b) */}
                    <div className="p-2 rounded-[6px] bg-sunken/70 border border-rule flex flex-col gap-1">
                      <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-ink-3">
                        Justification
                      </span>
                      <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink">
                        {node.rationale.justification}
                      </p>
                      {node.rationale.ruledOut.length > 0 && (
                        <div className="pt-1 mt-0.5 border-t border-rule flex flex-col gap-0.5">
                          <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-ink-3">
                            Ruled out
                          </span>
                          {node.rationale.ruledOut.map((alt, idx) => (
                            <span key={`${alt.option}-${idx}`} className="font-sans text-[12px] leading-[17px] text-ink-read">
                              <strong>{alt.option}:</strong> {alt.reason}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {linkedEdges.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {linkedEdges.map((e, idx) => {
                          const other = e.from === key ? e.to : e.from;
                          return (
                            <span
                              key={`${e.from}-${e.to}-${idx}`}
                              className="font-sans text-[11px] text-muted"
                            >
                              {e.relationType} → {nodeTitleById(other)}
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {status === 'pending' && (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            updateCandidate(key, (prev) => ({ ...prev, status: 'dismissed' }))
                          }
                          data-testid={`methodology-dismiss-${key}`}
                        >
                          Dismiss
                        </Button>
                        <Button
                          size="sm"
                          variant="cobalt"
                          onClick={() => handleAccept(key)}
                          data-testid={`methodology-accept-${key}`}
                        >
                          Accept
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 4. Instruments & Export (§7c) */}
        {instruments.length > 0 && (
          <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="methodology-instruments-export">
            <span className={`${MONO} text-ink-3`}>Instruments &amp; export ({instruments.length})</span>
            {instruments.map((inst) => {
              const model = buildInstrumentModel(canvas, inst.id);
              const itemCount = model?.items.length ?? 0;
              return (
                <div
                  key={inst.id}
                  className="p-2.5 rounded-[6px] border border-rule bg-panel-2 flex flex-col gap-2"
                  data-testid={`instrument-export-card-${inst.id}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-[14px] font-medium text-ink-strong truncate">
                      {inst.title || 'Untitled instrument'}
                    </span>
                    <span className="font-sans text-[11px] text-muted shrink-0">
                      {itemCount} {itemCount === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'markdown')}
                      data-testid={`btn-export-instrument-markdown-${inst.id}`}
                    >
                      Markdown
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'docx')}
                      data-testid={`btn-export-instrument-docx-${inst.id}`}
                    >
                      Word (.docx)
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'json')}
                      data-testid={`btn-export-instrument-json-${inst.id}`}
                    >
                      JSON
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'questionnaire')}
                      data-testid={`btn-export-instrument-questionnaire-${inst.id}`}
                    >
                      Questionnaire
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'interview-guide')}
                      data-testid={`btn-export-instrument-interview-guide-${inst.id}`}
                    >
                      Interview guide
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleExportInstrument(inst.id, 'observation-protocol')}
                      data-testid={`btn-export-instrument-observation-protocol-${inst.id}`}
                    >
                      Observation protocol
                    </Button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {footerSlot}
      </div>
    </aside>
  );
}
