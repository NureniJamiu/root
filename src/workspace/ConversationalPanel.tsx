/**
 * Conversational dataset query panel inside the Data Workspace drawer
 * (`data-workspace-decisions.md` §7, §8f):
 *
 *   - Ask a natural-language question about one dataset version.
 *   - The server (`ai.query`) returns an inspectable analysis plan validated
 *     deterministically against the dataset columns, mapped Variable levels,
 *     sample size and methodology compatibility gate.
 *   - Nothing runs until the researcher accepts the plan; acceptance sends the
 *     exact plan through the ordinary inspectable Python pipeline
 *     (`/analyses/run`) with the question, rationale and cautions attached as
 *     provenance in the stored parameters.
 */

import { useEffect, useMemo, useState } from 'react';

import { showError, showSuccess } from '../app/Toasts';
import type { QuantitativeTechnique } from '../lib/analysis-methods';
import type {
  AnalysisResult,
  DataSetSummary,
  DatasetDetail,
  DatasetVersionDetail,
  QueryPlanResponse,
} from './api';
import {
  analysisScriptUrl,
  getDataset,
  getDatasetVersion,
  listDatasets,
  planConversationalQuery,
  runAnalysis,
} from './api';
import { Button } from '../ui/Button';

export interface ConversationalPanelProps {
  readonly projectId: string;
  readonly canEdit: boolean;
  readonly aiAvailable: boolean;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';
const INPUT =
  'h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink min-w-0';
const TEXTAREA =
  'min-h-[70px] px-2 py-1.5 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink';

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

function formatValue(value: number | string | null): string {
  if (value === null) return '—';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toPrecision(4);
  return value;
}

export function ConversationalPanel({
  projectId,
  canEdit,
  aiAvailable,
}: ConversationalPanelProps): JSX.Element {
  const [datasets, setDatasets] = useState<DataSetSummary[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [version, setVersion] = useState<DatasetVersionDetail | null>(null);
  const [query, setQuery] = useState('');
  const [planResponse, setPlanResponse] = useState<QueryPlanResponse | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const list = await listDatasets(projectId);
        if (!alive) return;
        setDatasets(list);
        const firstTabular = list.find((d) => d.kind === 'tabular') ?? list[0];
        if (firstTabular) setDatasetId(firstTabular.id);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load datasets'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!datasetId) {
      setDetail(null);
      setVersion(null);
      setVersionNumber(null);
      return;
    }
    let alive = true;
    setDetail(null);
    setVersion(null);
    setVersionNumber(null);
    setPlanResponse(null);
    setResult(null);
    void (async () => {
      try {
        const d = await getDataset(projectId, datasetId);
        if (!alive) return;
        setDetail(d);
        setVersionNumber(d.latestVersion ?? d.versions[d.versions.length - 1]?.versionNumber ?? null);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the dataset'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, datasetId]);

  useEffect(() => {
    if (!datasetId || versionNumber === null) return;
    let alive = true;
    void (async () => {
      try {
        const v = await getDatasetVersion(projectId, datasetId, versionNumber);
        if (!alive) return;
        setVersion(v);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the dataset version'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, datasetId, versionNumber]);

  const plan = planResponse?.plan ?? null;
  const optionsSummary = useMemo(() => {
    if (!plan) return [];
    const parts: string[] = [`α = ${plan.alpha}`];
    if (plan.factors !== undefined) parts.push(`factors = ${plan.factors}`);
    if (plan.powerTest) parts.push(`power test = ${plan.powerTest}`);
    if (plan.effectSize !== undefined) parts.push(`effect size = ${plan.effectSize}`);
    if (plan.targetPower !== undefined) parts.push(`target power = ${plan.targetPower}`);
    return parts;
  }, [plan]);

  const handlePlan = async (): Promise<void> => {
    if (!canEdit || busy !== null) return;
    const question = query.trim();
    if (!question) {
      setError('Type a question about the dataset before planning.');
      return;
    }
    if (!datasetId) {
      setError('Upload a dataset in the Datasets tab before asking a question.');
      return;
    }
    setBusy('plan');
    setError(null);
    setResult(null);
    try {
      const planned = await planConversationalQuery(projectId, {
        datasetId,
        ...(versionNumber !== null ? { versionNumber } : {}),
        query: question,
      });
      setPlanResponse(planned);
    } catch (err) {
      const message = messageOf(err, 'Failed to plan the analysis');
      setError(message);
      showError(message, { key: 'conversational-plan' });
    } finally {
      setBusy(null);
    }
  };

  const handleRun = async (): Promise<void> => {
    if (!planResponse || !detail || version === null || !canEdit || busy !== null) return;
    if (!planResponse.gate.ok) return;
    setBusy('run');
    setError(null);
    try {
      const { plan: p } = planResponse;
      const created = await runAnalysis(projectId, {
        datasetId: planResponse.datasetId,
        versionNumber: planResponse.datasetVersionNumber,
        title: p.title,
        technique: p.technique as QuantitativeTechnique,
        columns: p.columns,
        alpha: p.alpha,
        ...(p.factors !== undefined ? { factors: p.factors } : {}),
        ...(p.powerTest !== undefined ? { powerTest: p.powerTest } : {}),
        ...(p.effectSize !== undefined ? { effectSize: p.effectSize } : {}),
        ...(p.targetPower !== undefined ? { targetPower: p.targetPower } : {}),
        conversational: {
          query: planResponse.query,
          rationale: p.rationale,
          cautions: p.cautions,
        },
      });
      setResult(created);
      showSuccess(`Ran ${created.title} on v${created.datasetVersionNumber}.`, {
        key: 'conversational-run',
      });
    } catch (err) {
      const message = messageOf(err, 'Failed to run the planned analysis');
      setError(message);
      showError(message, { key: 'conversational-run' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="conversational-panel">
      <section className="flex flex-col gap-2" data-testid="conversational-dataset-section">
        <span className={`${MONO} text-ink-3`}>Ask a dataset</span>
        <p className="m-0 font-sans text-[11px] text-ink-3">
          Turn a natural-language question into an inspectable analysis plan. The plan is checked
          against the dataset columns, Variable measurement levels and methodology gate, and
          nothing runs until you accept it.
        </p>
        {loading && <span className="font-sans text-[12px] text-muted">Loading datasets…</span>}
        {datasets.length === 0 && !loading ? (
          <p className="m-0 font-sans text-[12px] text-ink-3">
            Upload a dataset in the Datasets tab before asking a question.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <select
              value={datasetId}
              onChange={(e) => {
                setDatasetId(e.target.value);
                setPlanResponse(null);
                setResult(null);
                setError(null);
              }}
              className={INPUT}
              data-testid="conversational-dataset-select"
              aria-label="Dataset to ask about"
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.kind})
                </option>
              ))}
            </select>
            <select
              value={versionNumber ?? ''}
              onChange={(e) => {
                setVersionNumber(Number(e.target.value));
                setPlanResponse(null);
                setResult(null);
                setError(null);
              }}
              className={INPUT}
              disabled={!detail}
              data-testid="conversational-version-select"
              aria-label="Dataset version to ask about"
            >
              {(detail?.versions ?? []).map((v) => (
                <option key={v.versionNumber} value={v.versionNumber}>
                  v{v.versionNumber} · {v.label}
                </option>
              ))}
            </select>
          </div>
        )}
        {version && (
          <div className="font-sans text-[11px] text-ink-3 flex flex-wrap gap-x-3 gap-y-0.5" data-testid="conversational-version-meta">
            <span>
              {version.rowCount} rows · {version.columnCount} columns
            </span>
            <span>
              Data SHA-256: <span className="font-mono" title={version.dataSha256}>{shortHash(version.dataSha256)}</span>
            </span>
          </div>
        )}
        {!aiAvailable && (
          <p
            className="m-0 rounded-[6px] border border-rule bg-sunken px-3 py-2 font-sans text-[12px] text-ink-3"
            data-testid="conversational-ai-unavailable"
          >
            Ask a dataset needs an AI plan that includes conversational dataset queries.
          </p>
        )}
        <label className="flex flex-col gap-1">
          <span className="font-sans text-[11.5px] text-ink-strong">Question about this dataset</span>
          <textarea
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPlanResponse(null);
              setResult(null);
            }}
            placeholder="e.g., Compare trust scores across team groups"
            className={TEXTAREA}
            maxLength={1000}
            data-testid="conversational-query-input"
          />
        </label>
        <div>
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={busy === 'plan'}
            disabled={!canEdit || !aiAvailable || busy !== null || !datasetId || !query.trim()}
            onClick={() => void handlePlan()}
            data-testid="conversational-plan-submit"
          >
            Plan analysis
          </Button>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-[6px] border border-danger/40 bg-danger-soft/40 px-3 py-2 font-sans text-[12px] text-danger"
          data-testid="conversational-error"
        >
          {error}
        </div>
      )}

      {planResponse && plan && (
        <section
          className="border-t border-rule pt-4 flex flex-col gap-2.5"
          data-testid="conversational-plan-section"
        >
          <span className={`${MONO} text-ink-3`}>Proposed analysis plan (awaiting your acceptance)</span>
          <div className="flex flex-col gap-1">
            <span className="font-sans text-[12.5px] font-medium text-ink-strong" data-testid="conversational-plan-title">
              {plan.title}
            </span>
            <span className="font-sans text-[11.5px] text-ink" data-testid="conversational-plan-technique">
              {plan.techniqueLabel ?? plan.technique}
              {plan.techniqueLabel ? ` (${plan.technique})` : ''}
            </span>
            <span className="font-sans text-[11px] text-ink-3">
              Dataset: {planResponse.datasetTitle} · v{planResponse.datasetVersionNumber} ·{' '}
              <span className="font-mono" title={planResponse.dataSha256}>
                {shortHash(planResponse.dataSha256)}
              </span>
            </span>
          </div>

          <div className="flex flex-col gap-1" data-testid="conversational-plan-columns">
            <span className="font-sans text-[11.5px] text-ink-strong">Columns &amp; roles</span>
            {plan.columns.length === 0 ? (
              <span className="font-sans text-[11.5px] text-ink-3">No columns selected.</span>
            ) : (
              <ul className="m-0 pl-4 font-sans text-[11.5px] text-ink flex flex-col gap-0.5">
                {plan.columns.map((c) => (
                  <li key={`${c.column}:${c.role}`}>
                    <span className="font-mono text-[11px]">{c.column}</span> → {c.role}
                    {c.factor ? ` · factor “${c.factor}”` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="font-sans text-[11.5px] text-ink-3" data-testid="conversational-plan-options">
            {optionsSummary.join(' · ')}
          </div>

          <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-3">Rationale</span>
            <p className="m-0 font-sans text-[12px] text-ink whitespace-pre-wrap" data-testid="conversational-plan-rationale">
              {plan.rationale}
            </p>
          </div>

          {plan.cautions.length > 0 && (
            <div
              className="rounded-[6px] border border-warning/50 bg-warning/10 px-2.5 py-2"
              data-testid="conversational-plan-cautions"
            >
              <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-warning">Cautions</span>
              <ul className="m-0 mt-1 pl-4 font-sans text-[11.5px] text-warning flex flex-col gap-0.5">
                {plan.cautions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          <div
            className={`rounded-[6px] border px-2.5 py-2 font-sans text-[11.5px] ${
              planResponse.gate.ok
                ? 'border-accent/50 bg-sunken/60 text-ink-strong'
                : 'border-warning/50 bg-warning/10 text-warning'
            }`}
            data-testid="conversational-gate-status"
            data-gate-ok={planResponse.gate.ok ? 'true' : 'false'}
          >
            {planResponse.gate.ok ? (
              <span>Deterministic methodology gate passed. Accept the plan to run the Python script on this immutable version.</span>
            ) : (
              <ul className="m-0 pl-4 flex flex-col gap-0.5">
                {planResponse.gate.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy === 'run'}
              disabled={!canEdit || busy !== null || !planResponse.gate.ok}
              onClick={() => void handleRun()}
              data-testid="conversational-run-submit"
            >
              Accept plan &amp; run analysis
            </Button>
          </div>
        </section>
      )}

      {result && (
        <section
          className="border-t border-rule pt-4 flex flex-col gap-2.5"
          data-testid="conversational-result-section"
        >
          <div className="flex flex-col gap-0.5">
            <span className={`${MONO} text-ink-3`}>Executed result</span>
            <span className="font-sans text-[12.5px] font-medium text-ink-strong" data-testid="conversational-result-title">
              {result.title}
            </span>
            <span className="font-sans text-[11px] text-ink-3">
              {result.technique} · v{result.datasetVersionNumber} ·{' '}
              <span className="font-mono" title={result.dataSha256}>{shortHash(result.dataSha256)}</span>
              {result.scriptVersion ? ` · script ${result.scriptVersion}` : ''}
            </span>
          </div>

          <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-3">Summary</span>
            <p className="m-0 font-sans text-[12px] text-ink whitespace-pre-wrap" data-testid="conversational-result-summary">
              {result.result.summary}
            </p>
          </div>

          {typeof result.parameters.conversational === 'object' && result.parameters.conversational !== null && (
            <div className="font-sans text-[11px] text-ink-3" data-testid="conversational-result-provenance">
              Question stored with result:{' '}
              <span className="text-ink">
                “{String((result.parameters.conversational as { query?: unknown }).query ?? '')}”
              </span>
            </div>
          )}

          {result.result.warnings.length > 0 && (
            <div className="rounded-[6px] border border-warning/50 bg-warning/10 px-2.5 py-2">
              <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-warning">Warnings</span>
              <ul className="m-0 mt-1 pl-4 font-sans text-[11.5px] text-warning">
                {result.result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {result.result.statistics.length > 0 && (
            <div className="overflow-auto rounded-[6px] border border-rule" data-testid="conversational-result-statistics">
              <table className="border-collapse w-full font-sans text-[11.5px]">
                <thead className="bg-panel-2">
                  <tr>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Statistic</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Value</th>
                    <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Method</th>
                  </tr>
                </thead>
                <tbody>
                  {result.result.statistics.map((stat, idx) => (
                    <tr key={`${stat.id ?? stat.label}:${idx}`}>
                      <td className="border-b border-rule px-2 py-1 text-ink-strong">{stat.label}</td>
                      <td className="border-b border-rule px-2 py-1 font-mono text-ink">
                        {formatValue(stat.value)}
                      </td>
                      <td className="border-b border-rule px-2 py-1 text-ink-3">{stat.method ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {result.assumptions.length > 0 && (
            <ul className="m-0 p-0 list-none flex flex-col gap-1" data-testid="conversational-result-assumptions">
              {result.assumptions.map((a, idx) => (
                <li
                  key={`${a.id ?? a.label}:${idx}`}
                  className="rounded-[6px] border border-rule bg-panel px-2 py-1.5 font-sans text-[11.5px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink-strong">{a.label}</span>
                    <span className="font-sans text-[10.5px] uppercase text-ink-3">
                      {a.passed === true ? 'Met' : a.passed === false ? 'Check' : 'Info'}
                    </span>
                  </div>
                  {a.detail && <p className="m-0 text-ink-3">{a.detail}</p>}
                </li>
              ))}
            </ul>
          )}

          {result.script && (
            <div className="flex flex-col gap-1" data-testid="conversational-result-script">
              <div className="flex items-center justify-between gap-2">
                <span className={`${MONO} text-ink-3`}>Executed Python script</span>
                <a
                  href={analysisScriptUrl(projectId, result.id)}
                  download
                  className="font-sans text-[11.5px] text-accent hover:underline"
                  data-testid="conversational-script-download"
                >
                  Download script
                </a>
              </div>
              <pre className="m-0 max-h-[200px] overflow-auto rounded-[6px] border border-rule bg-sunken p-2 font-mono text-[10.5px] text-ink whitespace-pre">
                {result.script}
              </pre>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
