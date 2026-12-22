/**
 * `DataWorkspaceDrawer` — M6 Data Workspace foundation:
 *
 *   1. Upload an immutable dataset (CSV, Excel .xlsx, text/.docx transcript)
 *      linked to its collecting Instrument and contributing Objectives.
 *   2. Inspect the original source and every versioned working copy, with
 *      explicit transformation logs.
 *   3. Map dataset columns to Variable cards so validation is deterministic.
 *   4. Review the deterministic quality report and dispose of every flag:
 *      ignore, exclude the row in a derived working copy, or transform the
 *      flagged cell in a derived working copy. Nothing is auto-deleted or
 *      imputed; pending flags clearly remain pending.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { showError, showSuccess } from '../app/Toasts';
import { useCanvasStore } from '../data';
import type { DatasetColumn, DatasetDetail, DatasetFlag, DatasetVersionDetail, DataSetSummary, TransformationEntry } from './api';
import {
  DatasetRequestError,
  datasetMediaUrl,
  datasetSourceUrl,
  disposeDatasetFlag,
  fileToBase64,
  getDataset,
  getDatasetVersion,
  importTranscriptSidecar,
  listDatasets,
  transcribeDataset,
  updateDatasetColumns,
  uploadDataset,
} from './api';
import { Button } from '../ui/Button';
import { ConversationalPanel } from './ConversationalPanel';
import { ProtocolPanel } from './ProtocolPanel';
import { QuantitativePanel } from './QuantitativePanel';
import { QualitativePanel } from './QualitativePanel';

export interface DataWorkspaceDrawerProps {
  readonly open: boolean;
  readonly projectId: string;
  readonly canEdit: boolean;
  readonly aiAvailable?: boolean;
  readonly transcribeAiAvailable?: boolean;
  readonly queryAiAvailable?: boolean;
  readonly onClose: () => void;
  readonly onShowNode?: (nodeId: string) => void;
  readonly onCompareFinding?: (findingId: string) => void;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';
const INPUT =
  'h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink min-w-0';

const SEVERITY_STYLE: Record<string, string> = {
  error: 'border-danger/40 bg-danger-soft/40 text-danger',
  warning: 'border-amber-500/40 bg-amber-50/60 text-amber-800',
  info: 'border-rule-strong bg-sunken text-ink-3',
};

const DISPOSITION_LABEL: Record<string, string> = {
  pending: 'Needs disposition',
  ignore: 'Ignored',
  exclude: 'Row excluded',
  transform: 'Cell transformed',
};

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof DatasetRequestError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

function describeLogEntry(entry: TransformationEntry): string {
  const at = typeof entry.at === 'string' ? entry.at.replace('T', ' ').slice(0, 19) : '';
  const by = typeof entry.by === 'string' ? entry.by : '';
  const suffix = [at, by].filter(Boolean).join(' · ');
  switch (entry.type) {
    case 'exclude-rows': {
      const rows = Array.isArray(entry.rowIndexes)
        ? (entry.rowIndexes as number[]).map((i) => i + 1).join(', ')
        : '';
      return `Excluded row${rows.includes(',') ? 's' : ''} ${rows}${suffix ? ` (${suffix})` : ''}`;
    }
    case 'transform-cell':
      return `Transformed row ${Number(entry.rowIndex) + 1}, “${String(entry.column)}”: “${String(entry.previousValue ?? '')}” → “${String(entry.value ?? '')}”${suffix ? ` (${suffix})` : ''}`;
    case 'flag-ignored':
      return `Ignored ${String(entry.code ?? 'flag')}${entry.columnName ? ` in “${String(entry.columnName)}”` : ''}${typeof entry.rowIndex === 'number' ? ` row ${entry.rowIndex + 1}` : ''}${suffix ? ` (${suffix})` : ''}`;
    case 'flag-excluded':
      return `Flag disposition: excluded row ${typeof entry.rowIndex === 'number' ? entry.rowIndex + 1 : ''} for ${String(entry.code ?? 'flag')} → v${String(entry.resolvedVersionNumber ?? '?')}${suffix ? ` (${suffix})` : ''}`;
    case 'flag-transformed':
      return `Flag disposition: transformed “${String(entry.columnName ?? '')}” row ${typeof entry.rowIndex === 'number' ? entry.rowIndex + 1 : ''} to “${String(entry.value ?? '')}” for ${String(entry.code ?? 'flag')} → v${String(entry.resolvedVersionNumber ?? '?')}${suffix ? ` (${suffix})` : ''}`;
    case 'transcript-created':
      return `AI transcript: ${String(entry.segmentCount ?? 0)} diarized segment${Number(entry.segmentCount ?? 0) === 1 ? '' : 's'}${entry.model ? ` via ${String(entry.model)}` : ''}${suffix ? ` (${suffix})` : ''}`;
    case 'transcript-imported':
      return `Imported transcript sidecar “${String(entry.fileName ?? 'transcript')}”: ${String(entry.rows ?? 0)} timed segment${Number(entry.rows ?? 0) === 1 ? '' : 's'}${suffix ? ` (${suffix})` : ''}`;
    default:
      return `${entry.type}${suffix ? ` (${suffix})` : ''}`;
  }
}

function emptyMapping(columns: readonly DatasetColumn[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const column of columns) out[column.name] = column.variableNodeId ?? '';
  return out;
}

export function DataWorkspaceDrawer({
  open,
  projectId,
  canEdit,
  aiAvailable = false,
  transcribeAiAvailable = false,
  queryAiAvailable = false,
  onClose,
  onShowNode,
  onCompareFinding,
}: DataWorkspaceDrawerProps): JSX.Element | null {
  const canvas = useCanvasStore((s) => s.canvas);
  const [tab, setTab] = useState<'datasets' | 'quantitative' | 'ask' | 'qualitative' | 'protocol'>('datasets');

  useEffect(() => {
    if (!open) setTab('datasets');
  }, [open]);

  const instruments = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'instrument'),
    [canvas.nodes],
  );
  const objectives = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'objective'),
    [canvas.nodes],
  );
  const variables = useMemo(
    () => canvas.nodes.filter((node) => node.type === 'variable'),
    [canvas.nodes],
  );
  const nodeTitleById = useMemo(
    () => new Map(canvas.nodes.map((node) => [node.id, node.title.trim() || 'Untitled card'])),
    [canvas.nodes],
  );

  const [datasets, setDatasets] = useState<DataSetSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [version, setVersion] = useState<DatasetVersionDetail | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [versionLoading, setVersionLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Upload form.
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [instrumentId, setInstrumentId] = useState('');
  const [objectiveIds, setObjectiveIds] = useState<string[]>([]);
  const [objectiveError, setObjectiveError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Media transcript derivation (audio/video datasets).
  const [sidecarFile, setSidecarFile] = useState<File | null>(null);
  const sidecarInputRef = useRef<HTMLInputElement>(null);
  const [transcribeGuidance, setTranscribeGuidance] = useState('');

  // Column mapping and transform editor.
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [transformingFlagId, setTransformingFlagId] = useState<string | null>(null);
  const [transformValue, setTransformValue] = useState('');

  const loadSeq = useRef(0);
  const detailSeq = useRef(0);

  useEffect(() => {
    if (!open) return;
    if (instruments.length > 0 && !instruments.some((inst) => inst.id === instrumentId)) {
      setInstrumentId(instruments[0]!.id);
    }
  }, [open, instruments, instrumentId]);

  const refreshDatasets = useCallback(
    async (selectId?: string | null) => {
      const list = await listDatasets(projectId);
      setDatasets(list);
      if (selectId !== undefined) {
        setSelectedId(selectId && list.some((d) => d.id === selectId) ? selectId : list[0]?.id ?? null);
      } else {
        setSelectedId((prev) =>
          prev && list.some((d) => d.id === prev) ? prev : list[0]?.id ?? null,
        );
      }
      return list;
    },
    [projectId],
  );

  useEffect(() => {
    if (!open) return;
    const seq = loadSeq.current + 1;
    loadSeq.current = seq;
    setError(null);
    setDatasets([]);
    setSelectedId(null);
    setDetail(null);
    setVersion(null);
    setVersionNumber(null);
    setListLoading(true);
    void (async () => {
      try {
        const list = await listDatasets(projectId);
        if (loadSeq.current !== seq) return;
        setDatasets(list);
        setSelectedId(list[0]?.id ?? null);
      } catch (err) {
        if (loadSeq.current !== seq) return;
        setError(messageOf(err, 'Failed to load datasets'));
      } finally {
        if (loadSeq.current === seq) setListLoading(false);
      }
    })();
  }, [open, projectId]);

  const loadDetail = useCallback(
    async (datasetId: string, preferVersion?: number) => {
      const seq = detailSeq.current + 1;
      detailSeq.current = seq;
      setDetailLoading(true);
      setError(null);
      try {
        const next = await getDataset(projectId, datasetId);
        if (detailSeq.current !== seq) return;
        setDetail(next);
        setMapping(emptyMapping(next.columns));
        const requested =
          preferVersion !== undefined && next.versions.some((v) => v.versionNumber === preferVersion)
            ? preferVersion
            : next.latestVersion ?? next.versions[next.versions.length - 1]?.versionNumber ?? null;
        setVersionNumber(requested);
      } catch (err) {
        if (detailSeq.current !== seq) return;
        setDetail(null);
        setVersion(null);
        setVersionNumber(null);
        setError(messageOf(err, 'Failed to load the dataset'));
      } finally {
        if (detailSeq.current === seq) setDetailLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (!open || !selectedId) {
      detailSeq.current += 1;
      setDetail(null);
      setVersion(null);
      setVersionNumber(null);
      return;
    }
    setVersion(null);
    void loadDetail(selectedId);
  }, [open, selectedId, loadDetail]);

  const loadVersion = useCallback(
    async (datasetId: string, number: number) => {
      setVersionLoading(true);
      try {
        const next = await getDatasetVersion(projectId, datasetId, number);
        setVersion(next);
        setTransformingFlagId(null);
        setTransformValue('');
      } catch (err) {
        setVersion(null);
        setError(messageOf(err, 'Failed to load the dataset version'));
      } finally {
        setVersionLoading(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    if (!open || !selectedId) return;
    if (versionNumber === null) {
      setVersion(null);
      setVersionLoading(false);
      return;
    }
    void loadVersion(selectedId, versionNumber);
  }, [open, selectedId, versionNumber, loadVersion]);

  const pendingCount = useMemo(
    () => (version ? version.flags.filter((flag) => flag.disposition === 'pending').length : 0),
    [version],
  );
  const flagCodes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const flag of version?.flags ?? []) counts.set(flag.code, (counts.get(flag.code) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [version]);
  const flaggedCells = useMemo(() => {
    const cells = new Set<string>();
    for (const flag of version?.flags ?? []) {
      if (flag.rowIndex !== null && flag.columnName) cells.add(`${flag.rowIndex}:${flag.columnName}`);
    }
    return cells;
  }, [version]);

  const handleUpload = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setError(null);
    setObjectiveError(null);
    if (!file) {
      setError('Choose a .csv, .xlsx, .txt, .md, .docx, .srt, .vtt, audio or video file to upload.');
      return;
    }
    if (!title.trim()) {
      setError('Give the dataset a title.');
      return;
    }
    if (!instrumentId) {
      setError('Choose the collecting instrument.');
      return;
    }
    if (objectiveIds.length === 0) {
      setObjectiveError('Select at least one objective this dataset contributes to.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Datasets can be at most 10 MB.');
      return;
    }
    setBusy('upload');
    try {
      const fileBase64 = await fileToBase64(file);
      const created = await uploadDataset(projectId, {
        title: title.trim(),
        description: description.trim(),
        fileName: file.name,
        fileBase64,
        instrumentNodeId: instrumentId,
        objectiveNodeIds: objectiveIds,
      });
      showSuccess(
        created.latestVersion !== null
          ? `Uploaded “${created.title}” as immutable version 1.`
          : `Uploaded “${created.title}” as immutable source. Transcribe it or import a sidecar to derive a transcript.`,
        { key: 'dataset-upload' },
      );
      setTitle('');
      setDescription('');
      setFile(null);
      setObjectiveIds([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
      // Let the selectedId effect fetch the canonical detail once. Setting an
      // optimistic copy here races that fetch, which resets the mapping choices
      // in the meantime and can save an empty column mapping.
      setDetail(null);
      setVersion(null);
      setVersionNumber(null);
      setMapping({});
      await refreshDatasets(created.id);
      setSidecarFile(null);
      setTranscribeGuidance('');
    } catch (err) {
      const message = messageOf(err, 'Failed to upload the dataset');
      setError(message);
      showError(message, { key: 'dataset-upload' });
    } finally {
      setBusy(null);
    }
  };

  const applyDerivedTranscript = async (datasetId: string, versionNumber: number): Promise<DatasetDetail> => {
    const updated = await getDataset(projectId, datasetId);
    setDetail(updated);
    setMapping(emptyMapping(updated.columns));
    setVersionNumber(versionNumber);
    await refreshDatasets(datasetId);
    return updated;
  };

  const handleTranscribe = async (): Promise<void> => {
    if (!detail || detail.kind !== 'media' || !canEdit) return;
    setBusy('transcribe');
    setError(null);
    try {
      const result = await transcribeDataset(projectId, detail.id, {
        ...(transcribeGuidance.trim() ? { guidance: transcribeGuidance.trim() } : {}),
      });
      const updated = await applyDerivedTranscript(detail.id, result.datasetVersionNumber);
      setTranscribeGuidance('');
      showSuccess(
        `Transcribed “${updated.title}” into v${result.datasetVersionNumber}: ${result.rows} timed segment${result.rows === 1 ? '' : 's'} (${result.discardedCount} discarded).`,
        { key: 'dataset-transcribe' },
      );
    } catch (err) {
      const message = messageOf(err, 'Failed to transcribe the media file');
      setError(message);
      showError(message, { key: 'dataset-transcribe' });
    } finally {
      setBusy(null);
    }
  };

  const handleImportSidecar = async (): Promise<void> => {
    if (!detail || detail.kind !== 'media' || !canEdit) return;
    if (!sidecarFile) {
      setError('Choose an .srt or .vtt transcript sidecar to import.');
      return;
    }
    if (sidecarFile.size > 10 * 1024 * 1024) {
      setError('Transcript files can be at most 10 MB.');
      return;
    }
    setBusy('import-transcript');
    setError(null);
    try {
      const fileBase64 = await fileToBase64(sidecarFile);
      const version = await importTranscriptSidecar(projectId, detail.id, {
        fileName: sidecarFile.name,
        fileBase64,
      });
      const updated = await applyDerivedTranscript(detail.id, version.versionNumber);
      setSidecarFile(null);
      if (sidecarInputRef.current) sidecarInputRef.current.value = '';
      showSuccess(
        `Imported ${sidecarFile.name} into v${version.versionNumber} of “${updated.title}”: ${version.rowCount} timed segment${version.rowCount === 1 ? '' : 's'}.`,
        { key: 'dataset-sidecar' },
      );
    } catch (err) {
      const message = messageOf(err, 'Failed to import the transcript sidecar');
      setError(message);
      showError(message, { key: 'dataset-sidecar' });
    } finally {
      setBusy(null);
    }
  };

  const handleSaveMapping = async (): Promise<void> => {
    if (!detail || !canEdit) return;
    setBusy('mapping');
    setError(null);
    try {
      const columns = detail.columns.map((column) => ({
        name: column.name,
        variableNodeId: mapping[column.name] ? mapping[column.name]! : null,
      }));
      const updated = await updateDatasetColumns(projectId, detail.id, columns);
      setDetail(updated);
      setMapping(emptyMapping(updated.columns));
      showSuccess('Column mapping saved. The quality report was refreshed.', { key: 'dataset-mapping' });
      if (versionNumber !== null) await loadVersion(detail.id, versionNumber);
      await refreshDatasets(detail.id);
    } catch (err) {
      const message = messageOf(err, 'Failed to save the column mapping');
      setError(message);
      showError(message, { key: 'dataset-mapping' });
    } finally {
      setBusy(null);
    }
  };

  const handleFlagDisposition = async (
    flag: DatasetFlag,
    action: 'ignore' | 'exclude' | 'transform',
    value?: string,
  ): Promise<void> => {
    if (!detail || version === null || !canEdit) return;
    setBusy(`flag:${flag.id}`);
    setError(null);
    try {
      const result = await disposeDatasetFlag(projectId, detail.id, version.versionNumber, flag.id, {
        action,
        ...(value !== undefined ? { value } : {}),
      });
      setVersion(result.version);
      setVersionNumber(result.version.versionNumber);
      setTransformingFlagId(null);
      setTransformValue('');
      await refreshDatasets(detail.id);
      if (result.version.versionNumber !== version.versionNumber) {
        const updated = await getDataset(projectId, detail.id);
        setDetail(updated);
        showSuccess(
          `Created working copy v${result.version.versionNumber} from v${version.versionNumber}.`,
          { key: 'dataset-disposition' },
        );
      } else {
        showSuccess(`Marked ${flag.code} as ignored (pending flags: ${result.version.flags.filter((f) => f.disposition === 'pending').length}).`, {
          key: 'dataset-disposition',
        });
      }
    } catch (err) {
      const message = messageOf(err, 'Failed to record the flag disposition');
      setError(message);
      showError(message, { key: 'dataset-disposition' });
    } finally {
      setBusy(null);
    }
  };

  if (!open) return null;

  const selectedSummary = datasets.find((dataset) => dataset.id === selectedId) ?? null;

  return (
    <aside
      className="fixed top-12 right-0 bottom-0 z-40 w-[560px] max-w-full bg-panel border-l border-rule flex flex-col overflow-hidden"
      aria-label="Data and analysis workspace"
      data-testid="data-workspace-drawer"
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-rule bg-panel-2">
        <div className="flex flex-col gap-0.5">
          <span className={`${MONO} text-methodology`}>Data workspace</span>
          <h2 className="m-0 font-sans text-[18px] font-normal text-ink-strong">
            Datasets, versions &amp; quality
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close data workspace drawer"
          className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] border-0 bg-transparent text-muted hover:text-ink-strong hover:bg-sunken cursor-pointer"
          data-testid="data-workspace-close"
        >
          ✕
        </button>
      </div>

      <div
        className="flex items-center gap-1 border-b border-rule bg-panel-2 px-3 pt-2 overflow-x-auto"
        role="tablist"
        aria-label="Data workspace sections"
      >
        {(
          [
            ['datasets', 'Datasets & quality'],
            ['quantitative', 'Quantitative analysis'],
            ['ask', 'Ask dataset'],
            ['qualitative', 'Qualitative coding'],
            ['protocol', 'Protocol logs'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`px-2.5 py-1.5 rounded-t-[6px] border border-b-0 font-sans text-[11.5px] cursor-pointer transition-colors shrink-0 whitespace-nowrap ${
              tab === key
                ? 'border-rule bg-panel text-ink-strong'
                : 'border-transparent bg-transparent text-ink-3 hover:text-ink'
            }`}
            data-testid={`data-tab-${key}`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-5">
        {tab === 'datasets' ? (
          <>
        {!canEdit && (
          <p className="m-0 rounded-[6px] border border-rule bg-sunken px-3 py-2 font-sans text-[12px] text-ink-3">
            Read-only access: only the project owner can upload, map, or create working copies.
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-[6px] border border-danger/40 bg-danger-soft/40 px-3 py-2 font-sans text-[12px] text-danger"
            data-testid="data-workspace-error"
          >
            {error}
          </div>
        )}

        {canEdit && (
          <section className="flex flex-col gap-2.5" data-testid="dataset-upload-section">
            <span className={`${MONO} text-ink-3`}>Upload an immutable dataset</span>
            <form onSubmit={(e) => void handleUpload(e)} className="flex flex-col gap-2.5" data-testid="dataset-upload-form">
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[12px] text-ink-strong">Title</span>
                <input
                  type="text"
                  value={title}
                  maxLength={200}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Week 1 survey responses"
                  className={INPUT}
                  data-testid="dataset-upload-title"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[12px] text-ink-strong">
                  Description <span className="text-ink-3">(optional)</span>
                </span>
                <input
                  type="text"
                  value={description}
                  maxLength={2000}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Collection wave, notes, or processing context"
                  className={INPUT}
                  data-testid="dataset-upload-description"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-sans text-[12px] text-ink-strong">Source file</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx,.txt,.md,.docx,.srt,.vtt,.mp3,.m4a,.wav,.ogg,.oga,.opus,.aac,.flac,.mp4,.m4v,.mov,.webm,.ogv,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/x-subrip,text/vtt,audio/*,video/*"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  className="font-sans text-[11.5px] text-ink"
                  data-testid="dataset-upload-file"
                />
                <span className="font-sans text-[11px] text-ink-3">
                  CSV, Excel (.xlsx), plain-text/Markdown/Word transcript, timed .srt/.vtt transcript, or audio/video for transcription · max 10 MB. The original file is stored untouched.
                </span>
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="font-sans text-[12px] text-ink-strong">Collecting instrument</span>
                  <select
                    value={instrumentId}
                    onChange={(e) => setInstrumentId(e.target.value)}
                    className={INPUT}
                    data-testid="dataset-upload-instrument"
                  >
                    <option value="">Choose…</option>
                    {instruments.map((inst) => (
                      <option key={inst.id} value={inst.id}>
                        {inst.title.trim() || 'Untitled instrument'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col gap-1 min-w-0">
                  <span className="font-sans text-[12px] text-ink-strong">Contributes to objectives</span>
                  <div
                    className="max-h-[92px] overflow-y-auto rounded-[6px] border border-rule-strong bg-panel px-2 py-1.5 flex flex-col gap-1"
                    data-testid="dataset-upload-objectives"
                  >
                    {objectives.length === 0 ? (
                      <span className="font-sans text-[11px] text-ink-3">No objective cards on the canvas yet.</span>
                    ) : (
                      objectives.map((objective) => {
                        const checked = objectiveIds.includes(objective.id);
                        return (
                          <label key={objective.id} className="flex items-center gap-1.5 font-sans text-[11.5px] text-ink">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setObjectiveIds((prev) =>
                                  checked ? prev.filter((id) => id !== objective.id) : [...prev, objective.id],
                                )
                              }
                              data-testid={`dataset-upload-objective-${objective.id}`}
                            />
                            <span className="truncate">{objective.title.trim() || 'Untitled objective'}</span>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
              {objectiveError && (
                <span className="font-sans text-[11.5px] text-danger">{objectiveError}</span>
              )}
              {instruments.length === 0 && (
                <span className="font-sans text-[11.5px] text-warning">
                  Add an Instrument card on the canvas before uploading a dataset.
                </span>
              )}
              <div>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busy === 'upload'}
                  disabled={busy !== null || instruments.length === 0}
                  data-testid="dataset-upload-submit"
                >
                  Upload dataset
                </Button>
              </div>
            </form>
          </section>
        )}

        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="dataset-list-section">
          <div className="flex items-center justify-between gap-2">
            <span className={`${MONO} text-ink-3`}>Datasets ({datasets.length})</span>
            {listLoading && <span className="font-sans text-[11px] text-muted">Loading…</span>}
          </div>
          {datasets.length === 0 && !listLoading ? (
            <p className="m-0 font-sans text-[12px] text-ink-3">
              No datasets uploaded yet. {canEdit ? 'Upload a CSV, Excel, transcript or media file to begin.' : ''}
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {datasets.map((dataset) => {
                const active = dataset.id === selectedId;
                return (
                  <button
                    key={dataset.id}
                    type="button"
                    onClick={() => setSelectedId(dataset.id)}
                    className={`text-left rounded-[6px] border px-2.5 py-2 transition-colors cursor-pointer ${
                      active ? 'border-accent bg-sunken/60' : 'border-rule bg-panel hover:border-rule-strong'
                    }`}
                    data-testid={`dataset-item-${dataset.id}`}
                    aria-pressed={active}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-[13px] font-medium text-ink-strong truncate">{dataset.title}</span>
                      <span className="font-sans text-[10.5px] uppercase text-muted shrink-0">
                        {dataset.kind} · {dataset.sourceFormat}
                      </span>
                    </div>
                    <div className="font-sans text-[11px] text-ink-3 truncate">
                      {dataset.sourceFileName} ·{' '}
                      {dataset.latestVersion !== null
                        ? `${dataset.rowCount ?? 0} rows × ${dataset.columnCount ?? 0} columns · v${dataset.latestVersion} · ${dataset.mappedColumnCount}/${dataset.columnCount ?? 0} mapped`
                        : 'immutable source · no transcript version yet'}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {detailLoading && <span className="font-sans text-[12px] text-muted">Loading dataset…</span>}

        {selectedSummary && detail && (
          <>
            <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="dataset-source-section">
              <div className="flex items-center justify-between gap-2">
                <span className={`${MONO} text-ink-3`}>Immutable source</span>
                <a
                  href={datasetSourceUrl(projectId, detail.id)}
                  download={detail.sourceFileName}
                  className="font-sans text-[11.5px] text-accent hover:underline"
                  data-testid="dataset-source-download"
                >
                  Download original
                </a>
              </div>
              <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-1 font-sans text-[11.5px]">
                <div className="col-span-2 truncate">
                  <dt className="inline text-ink-3">File: </dt>
                  <dd className="inline text-ink-strong">{detail.sourceFileName}</dd>
                </div>
                <div>
                  <dt className="inline text-ink-3">Format: </dt>
                  <dd className="inline text-ink-strong">{detail.sourceFormat.toUpperCase()}</dd>
                </div>
                <div>
                  <dt className="inline text-ink-3">Size: </dt>
                  <dd className="inline text-ink-strong">{formatBytes(detail.sourceByteSize)}</dd>
                </div>
                <div className="col-span-2">
                  <dt className="inline text-ink-3">SHA-256: </dt>
                  <dd className="inline font-mono text-[10.5px] text-ink-strong" title={detail.sourceSha256}>
                    {detail.sourceSha256}
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="inline text-ink-3">Instrument: </dt>
                  <dd className="inline">
                    <button
                      type="button"
                      className="bg-transparent border-0 p-0 font-sans text-[11.5px] text-accent hover:underline cursor-pointer"
                      onClick={() => onShowNode?.(detail.instrumentNodeId)}
                      data-testid="dataset-instrument-link"
                    >
                      {nodeTitleById.get(detail.instrumentNodeId) ?? detail.instrumentNodeId}
                    </button>
                  </dd>
                </div>
                <div className="col-span-2">
                  <dt className="inline text-ink-3">Objectives: </dt>
                  <dd className="inline text-ink-strong">
                    {detail.objectiveNodeIds
                      .map((id) => nodeTitleById.get(id) ?? id)
                      .join('; ')}
                  </dd>
                </div>
                {detail.description && (
                  <div className="col-span-2">
                    <dt className="inline text-ink-3">Notes: </dt>
                    <dd className="inline text-ink-strong">{detail.description}</dd>
                  </div>
                )}
              </dl>
            </section>

            {detail.kind === 'media' && (
              <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="dataset-media-section">
                <div className="flex items-center justify-between gap-2">
                  <span className={`${MONO} text-ink-3`}>Media source &amp; transcription</span>
                  <span className="font-sans text-[11px] text-ink-3">
                    {detail.sourceMime} · {formatBytes(detail.sourceByteSize)}
                  </span>
                </div>
                {detail.sourceMime.startsWith('video/') ? (
                  <video
                    key={detail.id}
                    controls
                    preload="metadata"
                    src={datasetMediaUrl(projectId, detail.id)}
                    className="w-full max-h-[240px] rounded-[6px] border border-rule bg-black"
                    data-testid="dataset-media-player"
                  />
                ) : (
                  <audio
                    key={detail.id}
                    controls
                    preload="metadata"
                    src={datasetMediaUrl(projectId, detail.id)}
                    className="w-full"
                    data-testid="dataset-media-player"
                  />
                )}
                {canEdit ? (
                  <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-2.5">
                    <div className="flex flex-col gap-1.5">
                      <span className="font-sans text-[12px] font-medium text-ink-strong">Derive a diarized, timestamped transcript</span>
                      {transcribeAiAvailable ? (
                        <>
                          <input
                            type="text"
                            value={transcribeGuidance}
                            onChange={(e) => setTranscribeGuidance(e.target.value)}
                            maxLength={500}
                            placeholder="Optional transcription focus (speakers, terms, language)"
                            className={INPUT}
                            data-testid="dataset-transcribe-guidance"
                          />
                          <div>
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              loading={busy === 'transcribe'}
                              disabled={busy !== null}
                              onClick={() => void handleTranscribe()}
                              data-testid="dataset-transcribe-submit"
                            >
                              Transcribe with AI
                            </Button>
                          </div>
                        </>
                      ) : (
                        <span className="font-sans text-[11px] text-ink-3">
                          AI transcription is unavailable for this project&apos;s plan or AI settings.
                        </span>
                      )}
                    </div>
                    <div className="border-t border-rule pt-2 flex flex-col gap-1.5">
                      <span className="font-sans text-[12px] font-medium text-ink-strong">Or import an .srt / .vtt sidecar</span>
                      <input
                        ref={sidecarInputRef}
                        type="file"
                        accept=".srt,.vtt,application/x-subrip,text/vtt"
                        onChange={(e) => setSidecarFile(e.target.files?.[0] ?? null)}
                        className="font-sans text-[11.5px] text-ink"
                        data-testid="dataset-sidecar-file"
                      />
                      <div>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          loading={busy === 'import-transcript'}
                          disabled={busy !== null || !sidecarFile}
                          onClick={() => void handleImportSidecar()}
                          data-testid="dataset-sidecar-submit"
                        >
                          Import transcript sidecar
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <span className="font-sans text-[11px] text-ink-3">
                    {detail.latestVersion !== null
                      ? 'A transcript version is available for coding.'
                      : 'The owner has not yet transcribed this media file.'}
                  </span>
                )}
              </section>
            )}

            <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="dataset-versions-section">
              <span className={`${MONO} text-ink-3`}>Versions ({detail.versions.length})</span>
              {detail.versions.length === 0 && (
                <p className="m-0 font-sans text-[12px] text-ink-3" data-testid="dataset-versions-empty">
                  No transcript versions yet. {canEdit ? 'Transcribe with AI or import an .srt/.vtt sidecar above.' : ''}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.versions.map((v) => (
                  <button
                    key={v.versionNumber}
                    type="button"
                    onClick={() => setVersionNumber(v.versionNumber)}
                    className={`rounded-[6px] border px-2 py-1 font-sans text-[11.5px] cursor-pointer transition-colors ${
                      v.versionNumber === versionNumber
                        ? 'border-accent bg-sunken text-ink-strong'
                        : 'border-rule bg-panel text-ink-3 hover:border-rule-strong'
                    }`}
                    title={v.label}
                    data-testid={`dataset-version-${v.versionNumber}`}
                  >
                    v{v.versionNumber}
                    {v.parentVersionNumber !== null ? ` ← v${v.parentVersionNumber}` : ' original'}
                  </button>
                ))}
              </div>
              {version && (
                <div className="rounded-[6px] border border-rule bg-panel-2 p-2.5 flex flex-col gap-1.5" data-testid="dataset-version-meta">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-[12.5px] font-medium text-ink-strong">
                      v{version.versionNumber} · {version.label}
                    </span>
                    <span className="font-sans text-[11px] text-muted">
                      {version.rowCount} rows × {version.columnCount} columns
                    </span>
                  </div>
                  <span className="font-sans text-[11px] text-ink-3">
                    Data SHA-256: <span className="font-mono" title={version.dataSha256}>{shortHash(version.dataSha256)}</span>
                  </span>
                  {version.transformationLog.length > 0 ? (
                    <ol className="m-0 pl-4 flex flex-col gap-0.5 font-sans text-[11px] text-ink-3" data-testid="dataset-transformation-log">
                      {version.transformationLog.map((entry, idx) => (
                        <li key={`${entry.type}:${idx}`}>{describeLogEntry(entry)}</li>
                      ))}
                    </ol>
                  ) : (
                    <span className="font-sans text-[11px] text-ink-3">No transformations: this is the parsed original upload.</span>
                  )}
                </div>
              )}
            </section>

            {detail.columns.length === 0 && detail.kind === 'media' ? (
              <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="dataset-mapping-section">
                <span className={`${MONO} text-ink-3`}>Column → Variable mapping</span>
                <p className="m-0 font-sans text-[11.5px] text-ink-3">
                  Columns (line, speaker, text, startMs, endMs) appear after a transcript version is derived.
                </p>
              </section>
            ) : (
            <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="dataset-mapping-section">
              <div className="flex items-center justify-between gap-2">
                <span className={`${MONO} text-ink-3`}>Column → Variable mapping</span>
                {canEdit && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === 'mapping'}
                    disabled={busy !== null}
                    onClick={() => void handleSaveMapping()}
                    data-testid="dataset-mapping-save"
                  >
                    Save mapping
                  </Button>
                )}
              </div>
              <p className="m-0 font-sans text-[11px] text-ink-3">
                Mapping a column to a Variable lets the quality report check its instrument-item validation rules (options, numeric range, length) and measurement level.
              </p>
              <div className="flex flex-col gap-1.5">
                {detail.columns.map((column) => (
                  <div key={column.name} className="grid grid-cols-[1fr_1.3fr] items-center gap-2">
                    <div className="min-w-0 flex items-center gap-1.5">
                      <span className="font-sans text-[12px] text-ink-strong truncate">{column.name}</span>
                      <span className="rounded-[4px] bg-sunken px-1.5 py-0.5 font-sans text-[10px] uppercase text-muted shrink-0">
                        {column.inferredType}
                      </span>
                    </div>
                    <select
                      value={mapping[column.name] ?? ''}
                      disabled={!canEdit || busy !== null}
                      onChange={(e) => setMapping((prev) => ({ ...prev, [column.name]: e.target.value }))}
                      className={INPUT}
                      data-testid={`dataset-mapping-select-${column.name}`}
                      aria-label={`Variable for column ${column.name}`}
                    >
                      <option value="">Unmapped</option>
                      {variables.map((variable) => {
                        const level =
                          typeof variable.fields.measurementLevel === 'string'
                            ? ` · ${variable.fields.measurementLevel}`
                            : '';
                        return (
                          <option key={variable.id} value={variable.id}>
                            {(variable.title.trim() || 'Untitled variable') + level}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                ))}
                {variables.length === 0 && (
                  <span className="font-sans text-[11px] text-warning">
                    Add Variable cards on the canvas to map dataset columns.
                  </span>
                )}
              </div>
            </section>
            )}

            <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="dataset-quality-section">
              <div className="flex items-center justify-between gap-2">
                <span className={`${MONO} text-ink-3`}>Data-quality report</span>
                {version && (
                  <span
                    className={`rounded-[4px] px-1.5 py-0.5 font-sans text-[10.5px] ${
                      pendingCount > 0 ? 'bg-danger-soft/60 text-danger' : 'bg-sunken text-ink-3'
                    }`}
                    data-testid="dataset-quality-pending-count"
                  >
                    {pendingCount} pending of {version.flags.length}
                  </span>
                )}
              </div>
              {versionLoading && <span className="font-sans text-[12px] text-muted">Loading quality report…</span>}
              {!version && !versionLoading && detail.kind === 'media' && (
                <p className="m-0 font-sans text-[11.5px] text-ink-3">
                  A data-quality report appears once a transcript version exists.
                </p>
              )}
              {version && (
                <>
                  <p className="m-0 font-sans text-[11px] text-ink-3">
                    Deterministic checks over this version’s rows, mapping, instrument rules and canvas sample/analysis cards. Flags are never auto-deleted or imputed; each needs your disposition.
                  </p>
                  {flagCodes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {flagCodes.map(([code, count]) => (
                        <span
                          key={code}
                          className="rounded-[4px] border border-rule bg-sunken px-1.5 py-0.5 font-sans text-[10.5px] text-ink-3"
                        >
                          {code}: {count}
                        </span>
                      ))}
                    </div>
                  )}
                  {version.flags.length === 0 ? (
                    <p className="m-0 font-sans text-[12px] text-ink-3" data-testid="dataset-quality-empty">
                      No quality flags were detected for this version.
                    </p>
                  ) : (
                    <ul className="m-0 p-0 list-none flex flex-col gap-1.5" data-testid="dataset-flag-list">
                      {version.flags.map((flag) => {
                        const pending = flag.disposition === 'pending';
                        const rowLevel = flag.rowIndex !== null;
                        const cellLevel = rowLevel && flag.columnName !== null;
                        const disabled = !canEdit || busy !== null || !pending;
                        const transforming = transformingFlagId === flag.id;
                        return (
                          <li
                            key={flag.id}
                            className={`rounded-[6px] border px-2.5 py-2 flex flex-col gap-1.5 ${
                              SEVERITY_STYLE[flag.severity] ?? SEVERITY_STYLE.info
                            }`}
                            data-testid={`dataset-flag-${flag.id}`}
                            data-flag-code={flag.code}
                            data-flag-disposition={flag.disposition}
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <span className="font-sans text-[11px] font-medium">
                                {flag.code}
                                {flag.columnName ? ` · ${flag.columnName}` : ''}
                                {rowLevel ? ` · row ${flag.rowIndex! + 1}` : ''}
                              </span>
                              <span className="font-sans text-[10.5px] uppercase tracking-[0.04em]">
                                {DISPOSITION_LABEL[flag.disposition] ?? flag.disposition}
                                {flag.resolvedVersionNumber !== null
                                  ? ` → v${flag.resolvedVersionNumber}`
                                  : ''}
                              </span>
                            </div>
                            <p className="m-0 font-sans text-[11.5px] text-ink">{flag.message}</p>
                            {flag.value !== null && flag.value !== '' && (
                              <span className="font-mono text-[10.5px] text-ink-3">value: {flag.value}</span>
                            )}
                            {pending && canEdit && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={disabled}
                                  loading={busy === `flag:${flag.id}`}
                                  onClick={() => void handleFlagDisposition(flag, 'ignore')}
                                  data-testid={`flag-ignore-${flag.id}`}
                                >
                                  Ignore
                                </Button>
                                {rowLevel && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={disabled}
                                    loading={busy === `flag:${flag.id}`}
                                    onClick={() => void handleFlagDisposition(flag, 'exclude')}
                                    data-testid={`flag-exclude-${flag.id}`}
                                  >
                                    Exclude row in working copy
                                  </Button>
                                )}
                                {cellLevel && !transforming && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={disabled}
                                    onClick={() => {
                                      setTransformingFlagId(flag.id);
                                      setTransformValue(flag.value ?? '');
                                    }}
                                    data-testid={`flag-transform-open-${flag.id}`}
                                  >
                                    Transform cell…
                                  </Button>
                                )}
                              </div>
                            )}
                            {pending && canEdit && cellLevel && transforming && (
                              <form
                                className="flex items-center gap-1.5 flex-wrap"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleFlagDisposition(flag, 'transform', transformValue);
                                }}
                                data-testid={`flag-transform-form-${flag.id}`}
                              >
                                <input
                                  type="text"
                                  value={transformValue}
                                  onChange={(e) => setTransformValue(e.target.value)}
                                  placeholder="New value"
                                  className={INPUT}
                                  data-testid={`flag-transform-input-${flag.id}`}
                                />
                                <Button
                                  type="submit"
                                  size="sm"
                                  variant="primary"
                                  disabled={disabled}
                                  loading={busy === `flag:${flag.id}`}
                                  data-testid={`flag-transform-apply-${flag.id}`}
                                >
                                  Apply transform
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setTransformingFlagId(null);
                                    setTransformValue('');
                                  }}
                                >
                                  Cancel
                                </Button>
                              </form>
                            )}
                            {!pending && (
                              <span className="font-sans text-[11px] text-ink-3">
                                Disposition recorded{flag.disposedAt ? ` at ${flag.disposedAt.replace('T', ' ').slice(0, 19)}` : ''}.
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              )}
            </section>

            {version && version.table.columns.length > 0 && (
              <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="dataset-preview-section">
                <span className={`${MONO} text-ink-3`}>
                  Data preview · v{version.versionNumber} ({version.table.rows.length > 100 ? 'first 100 rows' : `${version.table.rows.length} rows`})
                </span>
                <div className="overflow-auto max-h-[320px] rounded-[6px] border border-rule">
                  <table className="border-collapse w-full font-sans text-[11px]">
                    <thead className="sticky top-0 bg-panel-2">
                      <tr>
                        <th className="border-b border-rule px-2 py-1.5 text-left text-ink-3 font-medium">#</th>
                        {version.table.columns.map((column) => (
                          <th key={column} className="border-b border-rule px-2 py-1.5 text-left text-ink-strong font-medium whitespace-nowrap">
                            {column}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {version.table.rows.slice(0, 100).map((row, rowIndex) => (
                        <tr key={rowIndex} className="odd:bg-panel even:bg-panel-2/50">
                          <td className="border-b border-rule px-2 py-1 text-ink-3">{rowIndex + 1}</td>
                          {version.table.columns.map((column) => {
                            const flagged = flaggedCells.has(`${rowIndex}:${column}`);
                            return (
                              <td
                                key={column}
                                className={`border-b border-rule px-2 py-1 align-top whitespace-pre-wrap ${
                                  flagged ? 'bg-danger-soft/50 text-ink-strong' : 'text-ink'
                                }`}
                                data-flag-cell={flagged ? 'true' : undefined}
                              >
                                {row[column] ?? ''}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
          </>
        ) : tab === 'quantitative' ? (
          <QuantitativePanel
            projectId={projectId}
            canEdit={canEdit}
            onShowNode={onShowNode}
            onCompareFinding={onCompareFinding}
          />
        ) : tab === 'ask' ? (
          <ConversationalPanel
            projectId={projectId}
            canEdit={canEdit}
            aiAvailable={queryAiAvailable}
          />
        ) : tab === 'protocol' ? (
          <ProtocolPanel
            projectId={projectId}
            canEdit={canEdit}
            onShowNode={onShowNode}
          />
        ) : (
          <QualitativePanel
            projectId={projectId}
            canEdit={canEdit}
            aiAvailable={aiAvailable}
            onShowNode={onShowNode}
            onCompareFinding={onCompareFinding}
          />
        )}
      </div>
    </aside>
  );
}
