/**
 * Experimental protocol logs panel inside the Data Workspace drawer
 * (`data-workspace-decisions.md` §2c, M8):
 *
 *   - Create protocol logs linked to a dataset, collecting Instrument,
 *     contributing Objectives and canvas Design / Randomization cards.
 *   - Define experimental/control conditions mapped to Treatment cards.
 *   - Log trial rows (subject code, trial index, condition, outcome, notes)
 *     and inspect the deterministic audit: condition counts and planned
 *     allocation, duplicate rows, incomplete repeated-measures cells,
 *     between-subjects crossover, unknown conditions, and randomization
 *     balance/predictability over the assignment order.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';

import { showError, showSuccess } from '../app/Toasts';
import { useCanvasStore } from '../data';
import type { DataSetSummary, ProtocolConditionPayload, ProtocolDetail, ProtocolSummary } from './api';
import {
  addProtocolTrial,
  createProtocol,
  deleteProtocol,
  getProtocol,
  listDatasets,
  listProtocols,
  protocolTrialsCsvUrl,
  removeProtocolTrial,
  setProtocolConditions,
} from './api';
import { Button } from '../ui/Button';

export interface ProtocolPanelProps {
  readonly projectId: string;
  readonly canEdit: boolean;
  readonly onShowNode?: ((nodeId: string) => void) | undefined;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';
const INPUT =
  'h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink min-w-0';

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function formatOutcome(outcome: number | null): string {
  if (outcome === null) return '—';
  return Number.isInteger(outcome) ? String(outcome) : outcome.toPrecision(4);
}

export function ProtocolPanel({
  projectId,
  canEdit,
  onShowNode,
}: ProtocolPanelProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const [protocols, setProtocols] = useState<ProtocolSummary[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<ProtocolDetail | null>(null);
  const [datasets, setDatasets] = useState<DataSetSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Create protocol form.
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [design, setDesign] = useState<'between' | 'within'>('between');
  const [datasetId, setDatasetId] = useState('');
  const [instrumentId, setInstrumentId] = useState('');
  const [designNodeId, setDesignNodeId] = useState('');
  const [randomizationNodeId, setRandomizationNodeId] = useState('');
  const [objectiveIds, setObjectiveIds] = useState<string[]>([]);

  // Condition draft.
  const [conditionName, setConditionName] = useState('');
  const [conditionRole, setConditionRole] = useState<'experimental' | 'control' | 'other'>('experimental');
  const [conditionPlannedN, setConditionPlannedN] = useState('');
  const [conditionTreatmentId, setConditionTreatmentId] = useState('');

  // Trial draft.
  const [subjectCode, setSubjectCode] = useState('');
  const [trialIndex, setTrialIndex] = useState('1');
  const [trialCondition, setTrialCondition] = useState('');
  const [trialOutcome, setTrialOutcome] = useState('');
  const [trialNotes, setTrialNotes] = useState('');

  const instruments = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'instrument'),
    [canvas.nodes],
  );
  const objectives = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'objective'),
    [canvas.nodes],
  );
  const treatments = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'treatment'),
    [canvas.nodes],
  );
  const designs = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'design'),
    [canvas.nodes],
  );
  const randomizations = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'randomization'),
    [canvas.nodes],
  );
  const nodeTitleById = useMemo(
    () => new Map(canvas.nodes.map((node) => [node.id, node.title.trim() || 'Untitled card'])),
    [canvas.nodes],
  );

  const refreshList = useCallback(async (): Promise<ProtocolSummary[]> => {
    const list = await listProtocols(projectId);
    setProtocols(list);
    return list;
  }, [projectId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const [list, ds] = await Promise.all([listProtocols(projectId), listDatasets(projectId)]);
        if (!alive) return;
        setProtocols(list);
        setDatasets(ds);
        if (list[0]) setSelectedId(list[0].id);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load protocol logs'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let alive = true;
    setError(null);
    void (async () => {
      try {
        const next = await getProtocol(projectId, selectedId);
        if (!alive) return;
        setDetail(next);
        setTrialCondition(next.conditions[0]?.name ?? '');
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the protocol log'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, selectedId]);

  const applyDetail = useCallback(
    async (updated: ProtocolDetail): Promise<void> => {
      setDetail(updated);
      setTrialCondition((current) =>
        updated.conditions.some((condition) => condition.name === current)
          ? current
          : updated.conditions[0]?.name ?? '',
      );
      await refreshList();
    },
    [refreshList],
  );

  const handleCreate = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!canEdit || busy !== null) return;
    if (!title.trim()) {
      setError('Give the protocol log a title.');
      return;
    }
    setBusy('create');
    setError(null);
    try {
      const created = await createProtocol(projectId, {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        design,
        datasetId: datasetId || null,
        instrumentNodeId: instrumentId || null,
        objectiveNodeIds: objectiveIds,
        designNodeId: designNodeId || null,
        randomizationNodeId: randomizationNodeId || null,
      });
      setDetail(created);
      setSelectedId(created.id);
      setTrialCondition(created.conditions[0]?.name ?? '');
      setTitle('');
      setDescription('');
      setObjectiveIds([]);
      await refreshList();
      showSuccess(`Created protocol “${created.title}”.`, { key: 'protocol-create' });
    } catch (err) {
      const message = messageOf(err, 'Failed to create the protocol log');
      setError(message);
      showError(message, { key: 'protocol-create' });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (!detail || !canEdit || busy !== null) return;
    if (typeof window !== 'undefined' && !window.confirm(`Delete protocol “${detail.title}” and its trial log?`)) {
      return;
    }
    setBusy('delete');
    setError(null);
    try {
      await deleteProtocol(projectId, detail.id);
      const list = await refreshList();
      setDetail(null);
      setSelectedId(list[0]?.id ?? '');
      showSuccess('Deleted the protocol log.', { key: 'protocol-delete' });
    } catch (err) {
      const message = messageOf(err, 'Failed to delete the protocol log');
      setError(message);
      showError(message, { key: 'protocol-delete' });
    } finally {
      setBusy(null);
    }
  };

  const handleAddCondition = async (): Promise<void> => {
    if (!detail || !canEdit || busy !== null) return;
    const name = conditionName.trim();
    if (!name) {
      setError('Give the condition a name.');
      return;
    }
    if (detail.conditions.some((condition) => condition.name.toLowerCase() === name.toLowerCase())) {
      setError(`Condition “${name}” already exists.`);
      return;
    }
    let plannedN: number | null = null;
    if (conditionPlannedN.trim()) {
      const parsed = Number(conditionPlannedN);
      if (!Number.isInteger(parsed) || parsed < 1) {
        setError('Planned allocation must be a positive whole number.');
        return;
      }
      plannedN = parsed;
    }
    const next: ProtocolConditionPayload[] = [
      ...detail.conditions.map((condition) => ({
        name: condition.name,
        role: condition.role,
        treatmentNodeId: condition.treatmentNodeId,
        plannedN: condition.plannedN,
      })),
      {
        name,
        role: conditionRole,
        treatmentNodeId: conditionTreatmentId || null,
        plannedN,
      },
    ];
    setBusy('condition');
    setError(null);
    try {
      const updated = await setProtocolConditions(projectId, detail.id, next);
      // Reset the draft before publishing the new detail: the row can render
      // immediately, and someone may start typing the next condition then.
      setConditionName('');
      setConditionPlannedN('');
      await applyDetail(updated);
      showSuccess(`Added condition “${name}”.`, { key: 'protocol-condition' });
    } catch (err) {
      const message = messageOf(err, 'Failed to save the protocol conditions');
      setError(message);
      showError(message, { key: 'protocol-condition' });
    } finally {
      setBusy(null);
    }
  };

  const handleRemoveCondition = async (name: string): Promise<void> => {
    if (!detail || !canEdit || busy !== null) return;
    const next: ProtocolConditionPayload[] = detail.conditions
      .filter((condition) => condition.name !== name)
      .map((condition) => ({
        name: condition.name,
        role: condition.role,
        treatmentNodeId: condition.treatmentNodeId,
        plannedN: condition.plannedN,
      }));
    setBusy(`condition:${name}`);
    setError(null);
    try {
      const updated = await setProtocolConditions(projectId, detail.id, next);
      await applyDetail(updated);
    } catch (err) {
      const message = messageOf(err, 'Failed to remove the condition');
      setError(message);
      showError(message, { key: 'protocol-condition' });
    } finally {
      setBusy(null);
    }
  };

  const handleAddTrial = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!detail || !canEdit || busy !== null) return;
    const subject = subjectCode.trim();
    if (!subject) {
      setError('Enter a subject code (pseudonymous is fine).');
      return;
    }
    const idx = Number(trialIndex);
    if (!Number.isInteger(idx) || idx < 1) {
      setError('Trial index must be a positive whole number.');
      return;
    }
    const condition = trialCondition || detail.conditions[0]?.name || '';
    if (!condition) {
      setError('Define at least one condition before logging trials.');
      return;
    }
    let outcome: number | null = null;
    if (trialOutcome.trim()) {
      const parsed = Number(trialOutcome);
      if (!Number.isFinite(parsed)) {
        setError('Outcome must be a number or left blank.');
        return;
      }
      outcome = parsed;
    }
    setBusy('trial');
    setError(null);
    try {
      const updated = await addProtocolTrial(projectId, detail.id, {
        subjectCode: subject,
        trialIndex: idx,
        conditionName: condition,
        outcome,
        ...(trialNotes.trim() ? { notes: trialNotes.trim() } : {}),
      });
      // Reset the draft before publishing the new detail so the next log
      // entry cannot be wiped by this handler finishing.
      setSubjectCode('');
      setTrialOutcome('');
      setTrialNotes('');
      setTrialIndex('1');
      await applyDetail(updated);
      showSuccess(`Logged ${subject} · ${condition} (trial ${idx}).`, { key: 'protocol-trial' });
    } catch (err) {
      const message = messageOf(err, 'Failed to log the trial');
      setError(message);
      showError(message, { key: 'protocol-trial' });
    } finally {
      setBusy(null);
    }
  };

  const handleRemoveTrial = async (trialId: string): Promise<void> => {
    if (!detail || !canEdit || busy !== null) return;
    setBusy(`trial:${trialId}`);
    setError(null);
    try {
      const updated = await removeProtocolTrial(projectId, detail.id, trialId);
      await applyDetail(updated);
    } catch (err) {
      const message = messageOf(err, 'Failed to remove the trial');
      setError(message);
      showError(message, { key: 'protocol-trial' });
    } finally {
      setBusy(null);
    }
  };

  const audit = detail?.audit ?? null;
  const auditErrors = audit?.checks.filter((c) => !c.passed && c.severity === 'error').length ?? 0;
  const auditWarnings = audit?.checks.filter((c) => !c.passed && c.severity === 'warning').length ?? 0;

  return (
    <div className="flex flex-col gap-5" data-testid="protocol-panel">
      <section className="flex flex-col gap-2.5" data-testid="protocol-create-section">
        <span className={`${MONO} text-ink-3`}>Experimental protocol logs</span>
        <p className="m-0 font-sans text-[11px] text-ink-3">
          Track apparatus conditions, randomization and repeated-measures trial rows alongside the
          dataset, Instrument, Objectives and canvas design cards.
        </p>
        {error && (
          <div
            role="alert"
            className="rounded-[6px] border border-danger/40 bg-danger-soft/40 px-3 py-2 font-sans text-[12px] text-danger"
            data-testid="protocol-error"
          >
            {error}
          </div>
        )}
        <label className="flex flex-col gap-1">
          <span className="font-sans text-[11.5px] text-ink-strong">
            Protocol log <span className="text-ink-3">({protocols.length})</span>
          </span>
          <select
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              setError(null);
            }}
            className={INPUT}
            disabled={protocols.length === 0}
            data-testid="protocol-select"
            aria-label="Protocol log to inspect"
          >
            {protocols.length === 0 ? (
              <option value="">No protocol logs yet</option>
            ) : (
              protocols.map((protocol) => (
                <option key={protocol.id} value={protocol.id}>
                  {protocol.title} · {protocol.design} · {protocol.trialCount} trials
                </option>
              ))
            )}
          </select>
        </label>
        {loading && <span className="font-sans text-[11px] text-muted">Loading protocol logs…</span>}
      </section>

      {canEdit && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="protocol-create-form-section">
          <span className={`${MONO} text-ink-3`}>Create a protocol log</span>
          <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">Title</span>
              <input
                type="text"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Checklist intervention pilot"
                className={INPUT}
                data-testid="protocol-title"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Description <span className="text-ink-3">(optional)</span>
              </span>
              <input
                type="text"
                value={description}
                maxLength={2000}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Apparatus, procedure or allocation notes"
                className={INPUT}
                data-testid="protocol-description"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">Design</span>
                <select
                  value={design}
                  onChange={(e) => setDesign(e.target.value as 'between' | 'within')}
                  className={INPUT}
                  data-testid="protocol-design"
                >
                  <option value="between">Between-subjects</option>
                  <option value="within">Within-subjects (repeated measures)</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">
                  Linked dataset <span className="text-ink-3">(optional)</span>
                </span>
                <select
                  value={datasetId}
                  onChange={(e) => setDatasetId(e.target.value)}
                  className={INPUT}
                  data-testid="protocol-dataset"
                >
                  <option value="">None</option>
                  {datasets.map((dataset) => (
                    <option key={dataset.id} value={dataset.id}>
                      {dataset.title} ({dataset.kind})
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">
                  Instrument <span className="text-ink-3">(optional)</span>
                </span>
                <select
                  value={instrumentId}
                  onChange={(e) => setInstrumentId(e.target.value)}
                  className={INPUT}
                  data-testid="protocol-instrument"
                >
                  <option value="">None</option>
                  {instruments.map((node) => (
                    <option key={node.id} value={node.id}>
                      {nodeTitleById.get(node.id)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">
                  Design card <span className="text-ink-3">(optional)</span>
                </span>
                <select
                  value={designNodeId}
                  onChange={(e) => setDesignNodeId(e.target.value)}
                  className={INPUT}
                  data-testid="protocol-design-node"
                >
                  <option value="">None</option>
                  {designs.map((node) => (
                    <option key={node.id} value={node.id}>
                      {nodeTitleById.get(node.id)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0 col-span-2">
                <span className="font-sans text-[11.5px] text-ink-strong">
                  Randomization card <span className="text-ink-3">(optional)</span>
                </span>
                <select
                  value={randomizationNodeId}
                  onChange={(e) => setRandomizationNodeId(e.target.value)}
                  className={INPUT}
                  data-testid="protocol-randomization-node"
                >
                  <option value="">None</option>
                  {randomizations.map((node) => (
                    <option key={node.id} value={node.id}>
                      {nodeTitleById.get(node.id)}
                      {typeof node.fields.method === 'string' ? ` — ${node.fields.method}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Contributing objectives <span className="text-ink-3">(optional)</span>
              </span>
              <div className="max-h-[84px] overflow-y-auto rounded-[6px] border border-rule-strong bg-panel px-2 py-1.5 flex flex-col gap-1">
                {objectives.length === 0 ? (
                  <span className="font-sans text-[11px] text-ink-3">No objective cards on the canvas yet.</span>
                ) : (
                  objectives.map((node) => {
                    const checked = objectiveIds.includes(node.id);
                    return (
                      <label key={node.id} className="flex items-center gap-1.5 font-sans text-[11.5px] text-ink">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setObjectiveIds((prev) =>
                              checked ? prev.filter((id) => id !== node.id) : [...prev, node.id],
                            )
                          }
                          data-testid={`protocol-objective-${node.id}`}
                        />
                        <span className="truncate">{nodeTitleById.get(node.id)}</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
            <div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={busy === 'create'}
                disabled={busy !== null || !title.trim()}
                data-testid="protocol-create-submit"
              >
                Create protocol log
              </Button>
            </div>
          </form>
        </section>
      )}

      {detail && audit && (
        <>
          <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="protocol-detail-section">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="font-sans text-[13px] font-medium text-ink-strong" data-testid="protocol-detail-title">
                  {detail.title}
                </span>
                <span className="font-sans text-[11px] text-ink-3" data-testid="protocol-detail-meta">
                  {detail.design === 'within' ? 'Within-subjects (repeated measures)' : 'Between-subjects'} ·{' '}
                  {detail.conditions.length} condition{detail.conditions.length === 1 ? '' : 's'} ·{' '}
                  {detail.trials.length} trial{detail.trials.length === 1 ? '' : 's'} · {audit.subjectCount}{' '}
                  subject{audit.subjectCount === 1 ? '' : 's'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={protocolTrialsCsvUrl(projectId, detail.id)}
                  download
                  className="font-sans text-[11.5px] text-accent hover:underline"
                  data-testid="protocol-trials-download"
                >
                  Download CSV
                </a>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => void handleDelete()}
                    disabled={busy !== null}
                    className="font-sans text-[11px] text-danger bg-transparent border-0 cursor-pointer p-0 disabled:opacity-50"
                    data-testid="protocol-delete"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
            {detail.description && (
              <p className="m-0 font-sans text-[11.5px] text-ink-3">{detail.description}</p>
            )}
            <div className="flex flex-wrap gap-x-3 gap-y-1 font-sans text-[11px] text-ink-3" data-testid="protocol-links">
              {detail.datasetId && (
                <span>
                  Dataset: {datasets.find((d) => d.id === detail.datasetId)?.title ?? detail.datasetId}
                </span>
              )}
              {detail.instrumentNodeId && (
                <button
                  type="button"
                  className="bg-transparent border-0 p-0 font-sans text-[11px] text-accent hover:underline cursor-pointer"
                  onClick={() => onShowNode?.(detail.instrumentNodeId!)}
                  data-testid="protocol-instrument-link"
                >
                  Instrument: {nodeTitleById.get(detail.instrumentNodeId) ?? detail.instrumentNodeId}
                </button>
              )}
              {detail.designNodeId && (
                <button
                  type="button"
                  className="bg-transparent border-0 p-0 font-sans text-[11px] text-accent hover:underline cursor-pointer"
                  onClick={() => onShowNode?.(detail.designNodeId!)}
                >
                  Design: {nodeTitleById.get(detail.designNodeId) ?? detail.designNodeId}
                </button>
              )}
              {detail.randomizationNodeId && (
                <button
                  type="button"
                  className="bg-transparent border-0 p-0 font-sans text-[11px] text-accent hover:underline cursor-pointer"
                  onClick={() => onShowNode?.(detail.randomizationNodeId!)}
                  data-testid="protocol-randomization-link"
                >
                  Randomization: {nodeTitleById.get(detail.randomizationNodeId) ?? detail.randomizationNodeId}
                </button>
              )}
              {detail.objectiveNodeIds.map((objectiveId) => (
                <button
                  key={objectiveId}
                  type="button"
                  className="bg-transparent border-0 p-0 font-sans text-[11px] text-accent hover:underline cursor-pointer"
                  onClick={() => onShowNode?.(objectiveId)}
                >
                  Objective: {nodeTitleById.get(objectiveId) ?? objectiveId}
                </button>
              ))}
            </div>
          </section>

          <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="protocol-audit-section">
            <span className={`${MONO} text-ink-3`}>Deterministic protocol audit</span>
            <div
              className={`rounded-[6px] border px-2.5 py-2 font-sans text-[11.5px] ${
                audit.ok
                  ? 'border-accent/50 bg-sunken/60 text-ink-strong'
                  : 'border-warning/50 bg-warning/10 text-warning'
              }`}
              data-testid="protocol-audit-status"
              data-audit-ok={audit.ok ? 'true' : 'false'}
            >
              {audit.ok
                ? 'All protocol log checks passed.'
                : `${auditErrors} error${auditErrors === 1 ? '' : 's'} · ${auditWarnings} warning${auditWarnings === 1 ? '' : 's'}`}
            </div>
            <ul className="m-0 p-0 list-none flex flex-col gap-1" data-testid="protocol-checks">
              {audit.checks.map((check) => (
                <li
                  key={check.code}
                  className={`rounded-[6px] border px-2 py-1.5 font-sans text-[11px] ${
                    check.passed
                      ? 'border-rule bg-panel text-ink-3'
                      : check.severity === 'error'
                        ? 'border-danger/40 bg-danger-soft/40 text-danger'
                        : 'border-warning/50 bg-warning/10 text-warning'
                  }`}
                  data-testid={`protocol-check-${check.code}`}
                  data-check-passed={check.passed ? 'true' : 'false'}
                >
                  <span className="font-medium">{check.code}</span> · {check.message}
                </li>
              ))}
            </ul>
            {audit.incompleteSubjects.length > 0 && (
              <div
                className="rounded-[6px] border border-warning/50 bg-warning/10 px-2.5 py-2 font-sans text-[11px] text-warning"
                data-testid="protocol-incomplete-subjects"
              >
                Incomplete repeated-measures cells:{' '}
                {audit.incompleteSubjects
                  .map((entry) => `${entry.subjectCode} missing ${entry.missingConditions.join(', ')}`)
                  .join('; ')}
              </div>
            )}
            <div
              className="rounded-[6px] border border-rule bg-panel-2 px-2.5 py-2 font-sans text-[11px] text-ink-3 flex flex-col gap-1"
              data-testid="protocol-randomization-audit"
            >
              <span className={`${MONO} text-ink-3`}>Randomization audit</span>
              <span>
                Method: {audit.randomization.method ?? 'not linked'} · Assignment order:{' '}
                <span className="font-mono text-[10.5px] text-ink">
                  {audit.randomization.assignmentOrder.join(' → ') || '—'}
                </span>
              </span>
              <span>
                Runs: {audit.randomization.runs}
                {audit.randomization.expectedRuns !== null
                  ? ` (expected ${audit.randomization.expectedRuns.toFixed(2)})`
                  : ''}{' '}
                · Longest run: {audit.randomization.maxRun} · Balanced:{' '}
                {audit.randomization.balanced ? 'yes' : 'no'} · Predictable:{' '}
                {audit.randomization.predictable ? 'yes' : 'no'}
              </span>
            </div>
          </section>

          <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="protocol-conditions-section">
            <span className={`${MONO} text-ink-3`}>Conditions</span>
            <div className="overflow-auto rounded-[6px] border border-rule" data-testid="protocol-condition-stats">
              <table className="border-collapse w-full font-sans text-[11.5px]">
                <thead className="bg-panel-2">
                  <tr>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Condition</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Role</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Logged</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Planned</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Treatment card</th>
                    {canEdit && <th className="border-b border-rule px-2 py-1" />}
                  </tr>
                </thead>
                <tbody>
                  {detail.conditions.length === 0 ? (
                    <tr>
                      <td className="px-2 py-2 text-ink-3" colSpan={canEdit ? 6 : 5}>
                        No conditions defined yet.
                      </td>
                    </tr>
                  ) : (
                    audit.conditionStats.map((stat) => (
                      <tr key={stat.name} data-testid={`protocol-condition-row-${stat.name}`}>
                        <td className="border-b border-rule px-2 py-1 text-ink-strong">{stat.name}</td>
                        <td className="border-b border-rule px-2 py-1 text-ink-3">{stat.role}</td>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink">{stat.count}</td>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink-3">
                          {stat.plannedN ?? '—'}
                        </td>
                        <td className="border-b border-rule px-2 py-1 text-ink-3">
                          {stat.treatmentNodeId ? (
                            <button
                              type="button"
                              className="bg-transparent border-0 p-0 font-sans text-[11px] text-accent hover:underline cursor-pointer"
                              onClick={() => onShowNode?.(stat.treatmentNodeId!)}
                            >
                              {nodeTitleById.get(stat.treatmentNodeId) ?? stat.treatmentNodeId}
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                        {canEdit && (
                          <td className="border-b border-rule px-2 py-1 text-right">
                            <button
                              type="button"
                              onClick={() => void handleRemoveCondition(stat.name)}
                              disabled={busy !== null}
                              className="font-sans text-[10.5px] text-danger bg-transparent border-0 cursor-pointer p-0 disabled:opacity-50"
                              data-testid={`protocol-condition-remove-${stat.name}`}
                            >
                              Remove
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {canEdit && (
              <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-2">
                <span className="font-sans text-[11.5px] text-ink-strong">Add a condition</span>
                <div className="grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Name</span>
                    <input
                      type="text"
                      value={conditionName}
                      maxLength={80}
                      onChange={(e) => setConditionName(e.target.value)}
                      placeholder="e.g., Checklist"
                      className={INPUT}
                      data-testid="protocol-condition-name"
                    />
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Role</span>
                    <select
                      value={conditionRole}
                      onChange={(e) =>
                        setConditionRole(e.target.value as 'experimental' | 'control' | 'other')
                      }
                      className={INPUT}
                      data-testid="protocol-condition-role"
                    >
                      <option value="experimental">Experimental</option>
                      <option value="control">Control</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Planned N (optional)</span>
                    <input
                      type="number"
                      min={1}
                      value={conditionPlannedN}
                      onChange={(e) => setConditionPlannedN(e.target.value)}
                      className={INPUT}
                      data-testid="protocol-condition-planned"
                    />
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Treatment card (optional)</span>
                    <select
                      value={conditionTreatmentId}
                      onChange={(e) => setConditionTreatmentId(e.target.value)}
                      className={INPUT}
                      data-testid="protocol-condition-treatment"
                    >
                      <option value="">None</option>
                      {treatments.map((node) => (
                        <option key={node.id} value={node.id}>
                          {nodeTitleById.get(node.id)}
                          {typeof node.fields.kind === 'string' ? ` — ${node.fields.kind}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={busy === 'condition'}
                    disabled={busy !== null || !conditionName.trim()}
                    onClick={() => void handleAddCondition()}
                    data-testid="protocol-condition-add"
                  >
                    Add condition
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="protocol-trials-section">
            <span className={`${MONO} text-ink-3`}>Trial log</span>
            {canEdit && (
              <form
                onSubmit={(e) => void handleAddTrial(e)}
                className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-2"
                data-testid="protocol-trial-form"
              >
                <div className="grid grid-cols-3 gap-2">
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Subject code</span>
                    <input
                      type="text"
                      value={subjectCode}
                      maxLength={60}
                      onChange={(e) => setSubjectCode(e.target.value)}
                      placeholder="e.g., S01"
                      className={INPUT}
                      data-testid="protocol-trial-subject"
                    />
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Trial #</span>
                    <input
                      type="number"
                      min={1}
                      value={trialIndex}
                      onChange={(e) => setTrialIndex(e.target.value)}
                      className={INPUT}
                      data-testid="protocol-trial-index"
                    />
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Condition</span>
                    <select
                      value={trialCondition}
                      onChange={(e) => setTrialCondition(e.target.value)}
                      className={INPUT}
                      disabled={detail.conditions.length === 0}
                      data-testid="protocol-trial-condition"
                    >
                      {detail.conditions.length === 0 ? (
                        <option value="">Define a condition first</option>
                      ) : (
                        detail.conditions.map((condition) => (
                          <option key={condition.id} value={condition.name}>
                            {condition.name}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 min-w-0 col-span-2">
                    <span className="font-sans text-[11px] text-ink-3">Outcome (optional numeric)</span>
                    <input
                      type="number"
                      step="any"
                      value={trialOutcome}
                      onChange={(e) => setTrialOutcome(e.target.value)}
                      className={INPUT}
                      data-testid="protocol-trial-outcome"
                    />
                  </label>
                  <label className="flex flex-col gap-1 min-w-0">
                    <span className="font-sans text-[11px] text-ink-3">Notes (optional)</span>
                    <input
                      type="text"
                      value={trialNotes}
                      maxLength={2000}
                      onChange={(e) => setTrialNotes(e.target.value)}
                      className={INPUT}
                      data-testid="protocol-trial-notes"
                    />
                  </label>
                </div>
                <div>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={busy === 'trial'}
                    disabled={busy !== null || !subjectCode.trim() || detail.conditions.length === 0}
                    data-testid="protocol-trial-submit"
                  >
                    Log trial
                  </Button>
                </div>
              </form>
            )}
            <div className="overflow-auto rounded-[6px] border border-rule" data-testid="protocol-trial-table">
              <table className="border-collapse w-full font-sans text-[11.5px]">
                <thead className="bg-panel-2">
                  <tr>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">#</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Subject</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Trial</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Condition</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Outcome</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Notes</th>
                    {canEdit && <th className="border-b border-rule px-2 py-1" />}
                  </tr>
                </thead>
                <tbody>
                  {detail.trials.length === 0 ? (
                    <tr>
                      <td className="px-2 py-2 text-ink-3" colSpan={canEdit ? 7 : 6}>
                        No trial rows logged yet.
                      </td>
                    </tr>
                  ) : (
                    detail.trials.map((trial) => (
                      <tr key={trial.id} data-testid={`protocol-trial-row-${trial.id}`}>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink-3">{trial.sequence}</td>
                        <td className="border-b border-rule px-2 py-1 text-ink-strong">{trial.subjectCode}</td>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink">{trial.trialIndex}</td>
                        <td className="border-b border-rule px-2 py-1 text-ink">{trial.conditionName}</td>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink">
                          {formatOutcome(trial.outcome)}
                        </td>
                        <td className="border-b border-rule px-2 py-1 text-ink-3">{trial.notes || '—'}</td>
                        {canEdit && (
                          <td className="border-b border-rule px-2 py-1 text-right">
                            <button
                              type="button"
                              onClick={() => void handleRemoveTrial(trial.id)}
                              disabled={busy !== null}
                              className="font-sans text-[10.5px] text-danger bg-transparent border-0 cursor-pointer p-0 disabled:opacity-50"
                              data-testid={`protocol-trial-remove-${trial.id}`}
                            >
                              Remove
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
