/**
 * Quantitative analysis panel inside the Data Workspace drawer:
 *
 *   - Methodology-gated native Phase 1 tests over immutable dataset versions.
 *     The same deterministic `evaluateAnalysisGate` used by the server shows
 *     every reason a test is unavailable before anything runs.
 *   - External R / SPSS / Stata / Python result import as the escape hatch.
 *   - Result inspection: statistics, tables, assumption checks, warnings, the
 *     exact executed Python script (downloadable) and the dataset version hash.
 *   - Promotion of a result into a traceable researcher `Finding` that enters
 *     M3's interpretation-against-literature flow.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { showError, showSuccess } from '../app/Toasts';
import { canvasActions, promoteAnalysisFinding, useCanvasStore } from '../data';
import {
  ANALYSIS_TECHNIQUES,
  POWER_TESTS,
  QUANTITATIVE_TECHNIQUES,
  evaluateAnalysisGate,
  techniqueAvailability,
} from '../lib/analysis-methods';
import type { AnalysisColumnRole, PowerTest, QuantitativeTechnique } from '../lib/analysis-methods';
import type { AnalysisResult, AnalysisResultSummary, AnalysisTool } from '../lib/analysis-store';
import type { DataSetSummary, DatasetDetail, DatasetVersionDetail } from './api';
import {
  analysisScriptUrl,
  getAnalysis,
  getDataset,
  getDatasetVersion,
  importAnalysis,
  listAnalyses,
  listDatasets,
  runAnalysis,
} from './api';
import { Button } from '../ui/Button';

export interface QuantitativePanelProps {
  readonly projectId: string;
  readonly canEdit: boolean;
  readonly onShowNode?: ((nodeId: string) => void) | undefined;
  readonly onCompareFinding?: ((findingId: string) => void) | undefined;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';
const INPUT =
  'h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink min-w-0';
const TEXTAREA =
  'min-h-[90px] px-2 py-1.5 bg-panel border border-rule-strong rounded-[6px] font-mono text-[11px] text-ink';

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

const EXAMPLE_RESULT = JSON.stringify(
  {
    summary: 'R² = .64; satisfaction predicts retention.',
    statistics: [{ statId: 'r2', label: 'R²', value: 0.64 }],
    tables: [
      {
        title: 'Coefficients',
        columns: ['Term', 'B', 'p'],
        rows: [['Satisfaction', 0.4, 0.001]],
      },
    ],
    warnings: [],
  },
  null,
  2,
);

export function QuantitativePanel({
  projectId,
  canEdit,
  onShowNode,
  onCompareFinding,
}: QuantitativePanelProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);

  const techniqueNodes = useMemo(
    () => canvas.nodes.filter((n) => n.type === 'analysis-technique'),
    [canvas.nodes],
  );

  const [datasets, setDatasets] = useState<DataSetSummary[]>([]);
  const [analyses, setAnalyses] = useState<AnalysisResultSummary[]>([]);
  const [datasetId, setDatasetId] = useState<string>('');
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [version, setVersion] = useState<DatasetVersionDetail | null>(null);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);
  const [selectedAnalysis, setSelectedAnalysis] = useState<AnalysisResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Native run form.
  const [technique, setTechnique] = useState<QuantitativeTechnique>('descriptives');
  const [columnRoles, setColumnRoles] = useState<Record<string, AnalysisColumnRole | ''>>({});
  const [techniqueNodeId, setTechniqueNodeId] = useState('');
  const [alpha, setAlpha] = useState('0.05');
  const [factorLabels, setFactorLabels] = useState<Record<string, string>>({});
  const [efaFactors, setEfaFactors] = useState('');
  const [powerTest, setPowerTest] = useState<PowerTest>('two-sample-t');
  const [powerEffect, setPowerEffect] = useState('0.5');
  const [powerTarget, setPowerTarget] = useState('0.8');

  // External import form.
  const [importTitle, setImportTitle] = useState('');
  const [importTechnique, setImportTechnique] = useState('linear-regression');
  const [importTool, setImportTool] = useState<AnalysisTool>('R');
  const [importSummary, setImportSummary] = useState('');
  const [importResultJson, setImportResultJson] = useState(EXAMPLE_RESULT);
  const [importAssumptionsJson, setImportAssumptionsJson] = useState('[]');
  const [importScript, setImportScript] = useState('');

  const refreshAnalyses = useCallback(async () => {
    const list = await listAnalyses(projectId);
    setAnalyses(list);
    return list;
  }, [projectId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void (async () => {
      try {
        const [ds, an] = await Promise.all([listDatasets(projectId), listAnalyses(projectId)]);
        if (!alive) return;
        setDatasets(ds);
        setAnalyses(an);
        const firstTabular = ds.find((d) => d.kind === 'tabular') ?? ds[0];
        if (firstTabular) setDatasetId(firstTabular.id);
        if (an[0]) setSelectedAnalysisId(an[0].id);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load analysis workspace'));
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
        setColumnRoles({});
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the dataset version'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, datasetId, versionNumber]);

  useEffect(() => {
    if (!selectedAnalysisId) {
      setSelectedAnalysis(null);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const result = await getAnalysis(projectId, selectedAnalysisId);
        if (alive) setSelectedAnalysis(result);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the analysis result'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, selectedAnalysisId]);

  const spec = ANALYSIS_TECHNIQUES[technique];
  const roleOptions = useMemo(() => {
    const seen = new Set<AnalysisColumnRole>();
    const out: AnalysisColumnRole[] = [];
    for (const r of spec.roles) {
      if (!seen.has(r.role)) {
        seen.add(r.role);
        out.push(r.role);
      }
    }
    return out;
  }, [spec]);

  const availability = useMemo(() => {
    if (!detail || !version) return null;
    return techniqueAvailability(canvas, detail.kind, version.columns);
  }, [canvas, detail, version]);

  const selectedColumns = useMemo(
    () =>
      Object.entries(columnRoles)
        .filter((entry): entry is [string, AnalysisColumnRole] => entry[1] !== '')
        .map(([column, role]) => ({
          column,
          role,
          ...(spec.requiresFactors && (factorLabels[column] ?? '').trim()
            ? { factor: (factorLabels[column] ?? '').trim() }
            : {}),
        })),
    [columnRoles, spec.requiresFactors, factorLabels],
  );

  const runOptions = useMemo(() => {
    const parsedAlpha = Number(alpha);
    const options: {
      alpha?: number;
      factors?: number;
      powerTest?: PowerTest;
      effectSize?: number;
      targetPower?: number;
    } = {};
    if (Number.isFinite(parsedAlpha)) options.alpha = parsedAlpha;
    if (spec.optionFields?.includes('factors') && efaFactors.trim() !== '') {
      const parsed = Number(efaFactors);
      if (Number.isFinite(parsed)) options.factors = parsed;
    }
    if (spec.optionFields?.includes('power')) {
      options.powerTest = powerTest;
      const effect = Number(powerEffect);
      if (Number.isFinite(effect)) options.effectSize = effect;
      const target = Number(powerTarget);
      if (Number.isFinite(target)) options.targetPower = target;
    }
    return options;
  }, [alpha, spec.optionFields, efaFactors, powerTest, powerEffect, powerTarget]);

  const columnSummary = useMemo(() => {
    if (!version || selectedColumns.length === 0) return undefined;
    const out: Record<string, { distinct: number }> = {};
    for (const { column } of selectedColumns) {
      const distinct = new Set<string>();
      for (const row of version.table.rows) {
        const value = (row[column] ?? '').trim();
        if (value !== '') distinct.add(value);
      }
      out[column] = { distinct: distinct.size };
    }
    return out;
  }, [version, selectedColumns]);

  const groupCounts = useMemo(() => {
    if (!version) return undefined;
    const groupColumn = selectedColumns.find((c) => c.role === 'group')?.column;
    if (!groupColumn) return undefined;
    const outcomeColumn = selectedColumns.find((c) => c.role === 'outcome')?.column;
    const counts: Record<string, number> = {};
    for (const row of version.table.rows) {
      const group = (row[groupColumn] ?? '').trim();
      if (group === '') continue;
      if (
        outcomeColumn &&
        ((row[outcomeColumn] ?? '').trim() === '' || !Number.isFinite(Number(row[outcomeColumn])))
      ) {
        continue;
      }
      counts[group] = (counts[group] ?? 0) + 1;
    }
    return counts;
  }, [version, selectedColumns]);

  const gate = useMemo(() => {
    if (!detail || !version) return null;
    return evaluateAnalysisGate({
      canvas,
      datasetKind: detail.kind,
      datasetColumns: version.columns,
      technique,
      columns: selectedColumns,
      analysisTechniqueNodeId: techniqueNodeId || null,
      rowCount: version.rowCount,
      ...(columnSummary ? { columnSummary } : {}),
      ...(groupCounts ? { groupCounts } : {}),
      options: runOptions,
    });
  }, [canvas, detail, version, technique, selectedColumns, techniqueNodeId, columnSummary, groupCounts, runOptions]);

  const promotedFinding = useMemo(() => {
    if (!selectedAnalysis) return null;
    return (
      canvas.nodes.find(
        (n) => n.type === 'finding' && n.fields.analysisResultId === selectedAnalysis.id,
      ) ?? null
    );
  }, [canvas.nodes, selectedAnalysis]);

  const handleRun = async (): Promise<void> => {
    if (!detail || version === null) return;
    setBusy('run');
    setError(null);
    try {
      const result = await runAnalysis(projectId, {
        datasetId: detail.id,
        versionNumber: version.versionNumber,
        technique,
        columns: selectedColumns,
        ...(techniqueNodeId ? { analysisTechniqueNodeId: techniqueNodeId } : {}),
        ...runOptions,
      });
      await refreshAnalyses();
      setSelectedAnalysisId(result.id);
      setSelectedAnalysis(result);
      showSuccess(`Ran ${result.title} on v${result.datasetVersionNumber}.`, { key: 'analysis-run' });
    } catch (err) {
      const message = messageOf(err, 'Failed to run the analysis');
      setError(message);
      showError(message, { key: 'analysis-run' });
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async (): Promise<void> => {
    if (!detail || version === null) return;
    setBusy('import');
    setError(null);
    try {
      let resultPayload: Record<string, unknown>;
      try {
        resultPayload = JSON.parse(importResultJson) as Record<string, unknown>;
      } catch {
        throw new Error('Result payload must be valid JSON.');
      }
      if (importSummary.trim()) resultPayload = { ...resultPayload, summary: importSummary.trim() };
      if (typeof resultPayload.summary !== 'string' || !resultPayload.summary.trim()) {
        throw new Error('Imported result needs a summary.');
      }
      let assumptions: unknown = [];
      try {
        assumptions = JSON.parse(importAssumptionsJson);
      } catch {
        throw new Error('Assumptions must be a valid JSON array.');
      }
      if (!Array.isArray(assumptions)) throw new Error('Assumptions must be a JSON array.');
      const created = await importAnalysis(projectId, {
        datasetId: detail.id,
        versionNumber: version.versionNumber,
        ...(importTitle.trim() ? { title: importTitle.trim() } : {}),
        technique: importTechnique.trim() || 'external-analysis',
        tool: importTool,
        result: resultPayload as unknown as Parameters<typeof importAnalysis>[1]['result'],
        assumptions: assumptions as NonNullable<Parameters<typeof importAnalysis>[1]['assumptions']>,
        ...(importScript.trim() ? { script: importScript } : {}),
      });
      await refreshAnalyses();
      setSelectedAnalysisId(created.id);
      setSelectedAnalysis(created);
      setImportTitle('');
      setImportSummary('');
      showSuccess(`Imported ${created.title}.`, { key: 'analysis-import' });
    } catch (err) {
      const message = messageOf(err, 'Failed to import the external analysis result');
      setError(message);
      showError(message, { key: 'analysis-import' });
    } finally {
      setBusy(null);
    }
  };

  const handlePromote = async (compare: boolean): Promise<void> => {
    if (!selectedAnalysis) return;
    if (promotedFinding) {
      onShowNode?.(promotedFinding.id);
      if (compare) onCompareFinding?.(promotedFinding.id);
      return;
    }
    const result = promoteAnalysisFinding(
      canvas,
      {
        id: selectedAnalysis.id,
        title: selectedAnalysis.title,
        technique: selectedAnalysis.technique,
        family: selectedAnalysis.family,
        datasetId: selectedAnalysis.datasetId,
        datasetVersionNumber: selectedAnalysis.datasetVersionNumber,
        dataSha256: selectedAnalysis.dataSha256,
        summary: selectedAnalysis.result.summary,
        warnings: selectedAnalysis.result.warnings,
      },
      techniqueNodeId ? { anchorNodeId: techniqueNodeId } : {},
    );
    if (result.canvas === canvas) {
      setError('Could not promote this result to a finding.');
      return;
    }
    canvasActions.applyCanvas(result.canvas);
    showSuccess('Promoted result to a researcher Finding card with full provenance.', {
      key: 'analysis-promote',
    });
    onShowNode?.(result.nodeId);
    if (compare) onCompareFinding?.(result.nodeId);
  };

  return (
    <div className="flex flex-col gap-5" data-testid="quantitative-panel">
      <section className="flex flex-col gap-2" data-testid="analysis-dataset-section">
        <span className={`${MONO} text-ink-3`}>Analysis dataset &amp; version</span>
        {loading && <span className="font-sans text-[12px] text-muted">Loading datasets and results…</span>}
        {datasets.length === 0 && !loading ? (
          <p className="m-0 font-sans text-[12px] text-ink-3">
            Upload a tabular dataset in the Datasets tab before running a quantitative test.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <select
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
              className={INPUT}
              data-testid="analysis-dataset-select"
              aria-label="Dataset to analyse"
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.kind})
                </option>
              ))}
            </select>
            <select
              value={versionNumber ?? ''}
              onChange={(e) => setVersionNumber(Number(e.target.value))}
              className={INPUT}
              disabled={!detail}
              data-testid="analysis-version-select"
              aria-label="Dataset version to analyse"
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
          <div className="font-sans text-[11px] text-ink-3 flex flex-wrap gap-x-3 gap-y-0.5" data-testid="analysis-version-meta">
            <span>
              {version.rowCount} rows · {version.columnCount} columns
            </span>
            <span>
              Data SHA-256: <span className="font-mono" title={version.dataSha256}>{shortHash(version.dataSha256)}</span>
            </span>
            {detail && <span>Kind: {detail.kind}</span>}
          </div>
        )}
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-[6px] border border-danger/40 bg-danger-soft/40 px-3 py-2 font-sans text-[12px] text-danger"
          data-testid="quantitative-error"
        >
          {error}
        </div>
      )}

      {detail && version && detail.kind === 'tabular' && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="analysis-run-section">
          <span className={`${MONO} text-ink-3`}>Run a methodology-gated test</span>
          <div className="grid grid-cols-[1.4fr_1fr_80px] gap-2">
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Technique</span>
              <select
                value={technique}
                onChange={(e) => {
                  setTechnique(e.target.value as QuantitativeTechnique);
                  setColumnRoles({});
                  setFactorLabels({});
                  setEfaFactors('');
                }}
                className={INPUT}
                data-testid="analysis-technique-select"
              >
                {QUANTITATIVE_TECHNIQUES.map((id) => {
                  const avail = availability?.[id];
                  return (
                    <option key={id} value={id} disabled={avail ? !avail.available : false}>
                      {ANALYSIS_TECHNIQUES[id].label}
                      {avail && !avail.available ? ` — unavailable` : ''}
                    </option>
                  );
                })}
              </select>
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Analysis technique card <span className="text-ink-3">(optional)</span>
              </span>
              <select
                value={techniqueNodeId}
                onChange={(e) => setTechniqueNodeId(e.target.value)}
                className={INPUT}
                data-testid="analysis-technique-card-select"
              >
                <option value="">None</option>
                {techniqueNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.title.trim() || 'Untitled technique'}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">α</span>
              <input
                type="number"
                min={0.001}
                max={0.2}
                step={0.01}
                value={alpha}
                onChange={(e) => setAlpha(e.target.value)}
                className={INPUT}
                data-testid="analysis-alpha-input"
              />
            </label>
          </div>
          <p className="m-0 font-sans text-[11px] text-ink-3">
            {spec.description} Requires {spec.minN}+ rows.
          </p>
          {spec.optionFields?.includes('factors') && (
            <label className="flex flex-col gap-1 max-w-[220px]">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Factors to extract <span className="text-ink-3">(optional; Kaiser criterion if blank)</span>
              </span>
              <input
                type="number"
                min={1}
                max={10}
                step={1}
                value={efaFactors}
                onChange={(e) => setEfaFactors(e.target.value)}
                className={INPUT}
                data-testid="analysis-factors-input"
              />
            </label>
          )}
          {spec.optionFields?.includes('power') && (
            <div className="grid grid-cols-3 gap-2" data-testid="analysis-power-options">
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">Power test</span>
                <select
                  value={powerTest}
                  onChange={(e) => setPowerTest(e.target.value as PowerTest)}
                  className={INPUT}
                  data-testid="analysis-power-test"
                >
                  {(Object.keys(POWER_TESTS) as PowerTest[]).map((id) => (
                    <option key={id} value={id}>
                      {POWER_TESTS[id]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">
                  Planned effect size (d or r)
                </span>
                <input
                  type="number"
                  min={0.01}
                  max={5}
                  step={0.01}
                  value={powerEffect}
                  onChange={(e) => setPowerEffect(e.target.value)}
                  className={INPUT}
                  data-testid="analysis-power-effect"
                />
              </label>
              <label className="flex flex-col gap-1 min-w-0">
                <span className="font-sans text-[11.5px] text-ink-strong">Target power</span>
                <input
                  type="number"
                  min={0.5}
                  max={0.999}
                  step={0.01}
                  value={powerTarget}
                  onChange={(e) => setPowerTarget(e.target.value)}
                  className={INPUT}
                  data-testid="analysis-power-target"
                />
              </label>
            </div>
          )}
          {availability && !availability[technique].available && (
            <span className="font-sans text-[11.5px] text-warning" data-testid="analysis-technique-unavailable">
              {availability[technique].reason}
            </span>
          )}
          <div className="flex flex-col gap-1.5" data-testid="analysis-column-roles">
            <span className="font-sans text-[11.5px] text-ink-strong">
              Columns &amp; roles <span className="text-ink-3">({roleOptions.join(', ')})</span>
            </span>
            {version.columns.map((col) => {
              const bound = col.variableNodeId
                ? canvas.nodes.find((n) => n.id === col.variableNodeId)
                : undefined;
              return (
                <div key={col.name} className="grid grid-cols-[1.3fr_1fr] items-center gap-2">
                  <div className="min-w-0 flex items-center gap-1.5">
                    <span className="font-sans text-[12px] text-ink-strong truncate">{col.name}</span>
                    <span className="rounded-[4px] bg-sunken px-1.5 py-0.5 font-sans text-[10px] uppercase text-muted shrink-0">
                      {col.inferredType} · {bound?.title.trim() || 'unmapped'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <select
                      value={columnRoles[col.name] ?? ''}
                      onChange={(e) =>
                        setColumnRoles((prev) => ({
                          ...prev,
                          [col.name]: e.target.value as AnalysisColumnRole | '',
                        }))
                      }
                      className={`${INPUT} flex-1`}
                      data-testid={`analysis-column-role-${col.name}`}
                      aria-label={`Role for column ${col.name}`}
                    >
                      <option value="">Not used</option>
                      {roleOptions.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                    {spec.requiresFactors && columnRoles[col.name] && (
                      <input
                        type="text"
                        value={factorLabels[col.name] ?? ''}
                        onChange={(e) =>
                          setFactorLabels((prev) => ({ ...prev, [col.name]: e.target.value }))
                        }
                        placeholder="Factor"
                        maxLength={40}
                        className={`${INPUT} w-[110px]`}
                        data-testid={`analysis-column-factor-${col.name}`}
                        aria-label={`Factor label for column ${col.name}`}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {gate && (
            <div
              className={`rounded-[6px] border px-2.5 py-2 font-sans text-[11.5px] ${
                gate.ok
                  ? 'border-accent/50 bg-sunken/60 text-ink-strong'
                  : 'border-warning/50 bg-warning/10 text-warning'
              }`}
              data-testid="analysis-gate-status"
              data-gate-ok={gate.ok ? 'true' : 'false'}
            >
              {gate.ok ? (
                <span>Methodology gate passed for {spec.label}.</span>
              ) : (
                <ul className="m-0 pl-4 flex flex-col gap-0.5">
                  {gate.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={busy === 'run'}
              disabled={!canEdit || busy !== null || !gate?.ok}
              onClick={() => void handleRun()}
              data-testid="analysis-run-submit"
            >
              Run analysis
            </Button>
          </div>
        </section>
      )}

      {detail && version && detail.kind === 'transcript' && (
        <p className="m-0 rounded-[6px] border border-rule bg-sunken px-3 py-2 font-sans text-[12px] text-ink-3">
          This is a transcript dataset. Use the Qualitative tab to code spans and build themes; quantitative tests run on tabular datasets.
        </p>
      )}

      {detail && version && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="analysis-import-section">
          <span className={`${MONO} text-ink-3`}>Import an external analysis result (R, SPSS, Stata, Python)</span>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Tool</span>
              <select
                value={importTool}
                onChange={(e) => setImportTool(e.target.value as AnalysisTool)}
                className={INPUT}
                data-testid="analysis-import-tool"
              >
                {(['R', 'SPSS', 'Stata', 'Python', 'other'] as const).map((tool) => (
                  <option key={tool} value={tool}>
                    {tool}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Technique</span>
              <input
                type="text"
                value={importTechnique}
                onChange={(e) => setImportTechnique(e.target.value)}
                className={INPUT}
                data-testid="analysis-import-technique"
              />
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Title <span className="text-ink-3">(optional)</span>
              </span>
              <input
                type="text"
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                className={INPUT}
                data-testid="analysis-import-title"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="font-sans text-[11.5px] text-ink-strong">Result payload (JSON: summary, statistics, tables, warnings)</span>
            <textarea
              value={importResultJson}
              onChange={(e) => setImportResultJson(e.target.value)}
              className={TEXTAREA}
              data-testid="analysis-import-result-json"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">
                Summary override <span className="text-ink-3">(optional)</span>
              </span>
              <input
                type="text"
                value={importSummary}
                onChange={(e) => setImportSummary(e.target.value)}
                className={INPUT}
                data-testid="analysis-import-summary"
              />
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Assumptions (JSON array)</span>
              <input
                type="text"
                value={importAssumptionsJson}
                onChange={(e) => setImportAssumptionsJson(e.target.value)}
                className={INPUT}
                data-testid="analysis-import-assumptions-json"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="font-sans text-[11.5px] text-ink-strong">
              Syntax / script used <span className="text-ink-3">(inspectable)</span>
            </span>
            <textarea
              value={importScript}
              onChange={(e) => setImportScript(e.target.value)}
              placeholder="e.g. REGRESSION /MISSING LISTWISE."
              className={TEXTAREA}
              data-testid="analysis-import-script"
            />
          </label>
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={busy === 'import'}
              disabled={!canEdit || busy !== null}
              onClick={() => void handleImport()}
              data-testid="analysis-import-submit"
            >
              Import result
            </Button>
          </div>
        </section>
      )}

      <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="analysis-results-section">
        <span className={`${MONO} text-ink-3`}>Analysis results ({analyses.length})</span>
        {analyses.length === 0 ? (
          <p className="m-0 font-sans text-[12px] text-ink-3">No analysis results yet.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {analyses.map((result) => {
              const active = result.id === selectedAnalysisId;
              return (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => setSelectedAnalysisId(result.id)}
                  className={`text-left rounded-[6px] border px-2.5 py-2 cursor-pointer transition-colors ${
                    active ? 'border-accent bg-sunken/60' : 'border-rule bg-panel hover:border-rule-strong'
                  }`}
                  data-testid={`analysis-result-item-${result.id}`}
                  aria-pressed={active}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-[12.5px] font-medium text-ink-strong truncate">{result.title}</span>
                    <span className="rounded-[4px] bg-sunken px-1.5 py-0.5 font-sans text-[10px] uppercase text-muted shrink-0">
                      {result.source === 'native' ? 'Python' : result.tool}
                    </span>
                  </div>
                  <div className="font-sans text-[11px] text-ink-3 truncate">
                    {result.technique} · v{result.datasetVersionNumber} · {shortHash(result.dataSha256)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {selectedAnalysis && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="analysis-result-detail">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className={`${MONO} text-ink-3`}>Result detail</span>
              <h3 className="m-0 font-sans text-[15px] font-medium text-ink-strong">
                {selectedAnalysis.title}
              </h3>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {promotedFinding ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onShowNode?.(promotedFinding.id)}
                    data-testid="analysis-show-finding"
                  >
                    Show finding
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => onCompareFinding?.(promotedFinding.id)}
                    data-testid="analysis-compare-finding"
                  >
                    Compare with literature
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!canEdit}
                    onClick={() => void handlePromote(false)}
                    data-testid="analysis-promote-finding"
                  >
                    Promote to Finding
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!canEdit}
                    onClick={() => void handlePromote(true)}
                    data-testid="analysis-promote-and-compare"
                  >
                    Promote &amp; compare
                  </Button>
                </>
              )}
            </div>
          </div>

          <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1 font-sans text-[11.5px]">
            <div>
              <dt className="inline text-ink-3">Technique: </dt>
              <dd className="inline text-ink-strong">{selectedAnalysis.technique}</dd>
            </div>
            <div>
              <dt className="inline text-ink-3">Family: </dt>
              <dd className="inline text-ink-strong">{selectedAnalysis.family}</dd>
            </div>
            <div>
              <dt className="inline text-ink-3">Source: </dt>
              <dd className="inline text-ink-strong">
                {selectedAnalysis.source === 'native' ? 'Native Python worker' : `External (${selectedAnalysis.tool})`}
              </dd>
            </div>
            <div>
              <dt className="inline text-ink-3">Dataset version: </dt>
              <dd className="inline text-ink-strong">v{selectedAnalysis.datasetVersionNumber}</dd>
            </div>
            <div className="col-span-2">
              <dt className="inline text-ink-3">Data SHA-256: </dt>
              <dd className="inline font-mono text-[10.5px] text-ink-strong" title={selectedAnalysis.dataSha256}>
                {selectedAnalysis.dataSha256}
              </dd>
            </div>
            <div>
              <dt className="inline text-ink-3">Created: </dt>
              <dd className="inline text-ink-strong">{selectedAnalysis.createdAt.replace('T', ' ').slice(0, 19)}</dd>
            </div>
            <div>
              <dt className="inline text-ink-3">Script version: </dt>
              <dd className="inline text-ink-strong">{selectedAnalysis.scriptVersion ?? '—'}</dd>
            </div>
          </dl>

          <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-ink-3">Summary</span>
            <p className="m-0 font-sans text-[12px] text-ink whitespace-pre-wrap">{selectedAnalysis.result.summary}</p>
          </div>

          {selectedAnalysis.result.warnings.length > 0 && (
            <div className="rounded-[6px] border border-warning/50 bg-warning/10 px-2.5 py-2" data-testid="analysis-warnings">
              <span className="font-sans text-[11px] uppercase tracking-[0.08em] text-warning">Warnings</span>
              <ul className="m-0 mt-1 pl-4 font-sans text-[11.5px] text-warning">
                {selectedAnalysis.result.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {selectedAnalysis.assumptions.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="analysis-assumptions">
              <span className={`${MONO} text-ink-3`}>Assumption checks ({selectedAnalysis.assumptions.length})</span>
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {selectedAnalysis.assumptions.map((a, idx) => (
                  <li
                    key={`${a.id ?? a.label}:${idx}`}
                    className="rounded-[6px] border border-rule bg-panel px-2 py-1.5 font-sans text-[11.5px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink-strong">{a.label}</span>
                      <span
                        className={`font-sans text-[10.5px] uppercase ${
                          a.passed === true
                            ? 'text-accent'
                            : a.passed === false
                              ? 'text-danger'
                              : 'text-ink-3'
                        }`}
                      >
                        {a.passed === true ? 'Met' : a.passed === false ? 'Check' : 'Info'}
                      </span>
                    </div>
                    {a.detail && <p className="m-0 text-ink-3">{a.detail}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {selectedAnalysis.result.statistics.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="analysis-statistics">
              <span className={`${MONO} text-ink-3`}>Statistics</span>
              <div className="overflow-auto rounded-[6px] border border-rule">
                <table className="border-collapse w-full font-sans text-[11.5px]">
                  <thead className="bg-panel-2">
                    <tr>
                      <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Statistic</th>
                      <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Value</th>
                      <th className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">Method</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedAnalysis.result.statistics.map((stat, idx) => (
                      <tr key={`${stat.id ?? stat.label}:${idx}`}>
                        <td className="border-b border-rule px-2 py-1 text-ink-strong">{stat.label}</td>
                        <td className="border-b border-rule px-2 py-1 font-mono text-ink" data-testid={`analysis-stat-${stat.id ?? idx}`}>
                          {formatValue(stat.value)}
                        </td>
                        <td className="border-b border-rule px-2 py-1 text-ink-3">{stat.method ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {selectedAnalysis.result.tables.map((table, idx) => (
            <div key={`${table.id ?? table.title}:${idx}`} className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">{table.title}</span>
              <div className="overflow-auto rounded-[6px] border border-rule">
                <table className="border-collapse w-full font-sans text-[11px]">
                  <thead className="bg-panel-2">
                    <tr>
                      {table.columns.map((column) => (
                        <th key={column} className="border-b border-rule px-2 py-1 text-left text-ink-3 font-medium">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.rows.map((row, rIdx) => (
                      <tr key={rIdx}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="border-b border-rule px-2 py-1 text-ink">
                            {formatValue(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          {selectedAnalysis.artifacts.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="analysis-artifacts">
              <span className={`${MONO} text-ink-3`}>Attached artifacts ({selectedAnalysis.artifacts.length})</span>
              <ul className="m-0 pl-4 font-sans text-[11.5px] text-ink">
                {selectedAnalysis.artifacts.map((artifact) => (
                  <li key={artifact.id}>{artifact.name} ({artifact.kind})</li>
                ))}
              </ul>
            </div>
          )}

          {selectedAnalysis.script ? (
            <div className="flex flex-col gap-1" data-testid="analysis-script-section">
              <div className="flex items-center justify-between gap-2">
                <span className={`${MONO} text-ink-3`}>Executed script / syntax</span>
                <a
                  href={analysisScriptUrl(projectId, selectedAnalysis.id)}
                  download
                  className="font-sans text-[11.5px] text-accent hover:underline"
                  data-testid="analysis-script-download"
                >
                  Download script
                </a>
              </div>
              <pre
                className="m-0 max-h-[220px] overflow-auto rounded-[6px] border border-rule bg-sunken p-2 font-mono text-[10.5px] text-ink whitespace-pre"
                data-testid="analysis-script-content"
              >
                {selectedAnalysis.script}
              </pre>
            </div>
          ) : (
            <span className="font-sans text-[11.5px] text-ink-3" data-testid="analysis-script-none">
              This result was imported without an attached script.
            </span>
          )}
        </section>
      )}
    </div>
  );
}
