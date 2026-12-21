/**
 * Qualitative coding & thematic synthesis panel inside the Data Workspace:
 *
 *   - Exact span anchoring into an immutable transcript version. Selecting
 *     text in a row fills the character offsets; the server re-verifies every
 *     quote against the stored transcript before saving.
 *   - AI proposals (`ai.code`) enter as `candidate` rows and stay inert until
 *     the researcher accepts them. Researchers can rename, annotate, reject or
 *     merge codes; merged codes are rewritten in themes to their target.
 *   - Themes group accepted codes, link to Objective / Research Question
 *     cards, nest as sub-themes, and record contrasting perspectives and
 *     negative cases explicitly.
 *   - Accepted themes promote to traceable researcher `Finding` cards that
 *     enter M3's literature comparison flow.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

import { showError, showSuccess } from '../app/Toasts';
import { canvasActions, promoteThemeFinding, useCanvasStore } from '../data';
import type { QualitativeCode, QualitativeTheme } from '../lib/qualitative-store';
import type { DatasetDetail, DatasetVersionDetail, DataSetSummary } from './api';
import {
  createQualitativeCode,
  createQualitativeTheme,
  datasetMediaUrl,
  getDataset,
  getDatasetVersion,
  listDatasets,
  listQualitative,
  mergeQualitativeCode,
  requestCodeProposals,
  setQualitativeCodeStatus,
  setQualitativeThemeStatus,
  updateQualitativeCode,
} from './api';
import { Button } from '../ui/Button';

export interface QualitativePanelProps {
  readonly projectId: string;
  readonly canEdit: boolean;
  readonly aiAvailable: boolean;
  readonly onShowNode?: ((nodeId: string) => void) | undefined;
  readonly onCompareFinding?: ((findingId: string) => void) | undefined;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em]';
const INPUT =
  'h-8 px-2 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink min-w-0';
const TEXTAREA =
  'min-h-[70px] px-2 py-1.5 bg-panel border border-rule-strong rounded-[6px] font-sans text-[12px] text-ink';

interface TranscriptRowView {
  readonly rowIndex: number;
  readonly line: string | null;
  readonly speaker: string | null;
  readonly text: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
}

interface SpanSelection {
  readonly rowIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function parseMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function formatMs(ms: number): string {
  const totalTenths = Math.round(ms / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const base = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${base}` : base;
}

function rowsOf(version: DatasetVersionDetail | null): TranscriptRowView[] {
  if (!version || !version.table.columns.includes('text')) return [];
  return version.table.rows.map((row, rowIndex) => ({
    rowIndex,
    line: row.line?.trim() || null,
    speaker: row.speaker?.trim() || null,
    text: row.text ?? '',
    startMs: parseMs(row.startMs),
    endMs: parseMs(row.endMs),
  }));
}

const STATUS_STYLE: Record<string, string> = {
  candidate: 'border-warning/50 bg-warning/10 text-warning',
  accepted: 'border-accent/40 bg-sunken/60 text-ink-strong',
  rejected: 'border-rule bg-sunken text-ink-3 line-through',
  merged: 'border-rule bg-sunken text-ink-3',
};

export function QualitativePanel({
  projectId,
  canEdit,
  aiAvailable,
  onShowNode,
  onCompareFinding,
}: QualitativePanelProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const objectives = useMemo(() => canvas.nodes.filter((n) => n.type === 'objective'), [canvas.nodes]);
  const researchQuestions = useMemo(
    () => canvas.nodes.filter((n) => n.type === 'research-question'),
    [canvas.nodes],
  );

  const [datasets, setDatasets] = useState<DataSetSummary[]>([]);
  const [datasetId, setDatasetId] = useState('');
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [version, setVersion] = useState<DatasetVersionDetail | null>(null);
  const [codes, setCodes] = useState<QualitativeCode[]>([]);
  const [themes, setThemes] = useState<QualitativeTheme[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Span-anchored code form.
  const [selection, setSelection] = useState<SpanSelection>({ rowIndex: 0, startOffset: 0, endOffset: 0 });
  const [codeLabel, setCodeLabel] = useState('');
  const [codeNotes, setCodeNotes] = useState('');

  // Inline code editing.
  const [editingCodeId, setEditingCodeId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [mergeTargets, setMergeTargets] = useState<Record<string, string>>({});

  // AI coding guidance.
  const [aiGuidance, setAiGuidance] = useState('');

  // Media playback for audio/video transcript versions.
  const mediaRef = useRef<HTMLAudioElement | HTMLVideoElement | null>(null);
  const [seekMs, setSeekMs] = useState<number | null>(null);

  // Theme builder.
  const [themeTitle, setThemeTitle] = useState('');
  const [themeDescription, setThemeDescription] = useState('');
  const [themeCodeIds, setThemeCodeIds] = useState<string[]>([]);
  const [themeRqIds, setThemeRqIds] = useState<string[]>([]);
  const [themeObjectiveIds, setThemeObjectiveIds] = useState<string[]>([]);
  const [themeParentId, setThemeParentId] = useState('');
  const [themeContrast, setThemeContrast] = useState('');
  const [themeNegativeIds, setThemeNegativeIds] = useState<string[]>([]);

  const refreshQualitative = useCallback(
    async (dsId: string, versionNum: number) => {
      const data = await listQualitative(projectId, { datasetId: dsId, versionNumber: versionNum });
      setCodes(data.codes);
      setThemes(data.themes);
      return data;
    },
    [projectId],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const list = await listDatasets(projectId);
        if (!alive) return;
        setDatasets(list);
        const firstTranscript = list.find(
          (d) => d.kind === 'transcript' || (d.kind === 'media' && d.latestVersion !== null),
        );
        if (firstTranscript) setDatasetId(firstTranscript.id);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load datasets for coding'));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!datasetId) return;
    let alive = true;
    setDetail(null);
    setVersion(null);
    setVersionNumber(null);
    setCodes([]);
    setThemes([]);
    setSelection({ rowIndex: 0, startOffset: 0, endOffset: 0 });
    setSeekMs(null);
    void (async () => {
      try {
        const d = await getDataset(projectId, datasetId);
        if (!alive) return;
        setDetail(d);
        setVersionNumber(d.latestVersion ?? d.versions[d.versions.length - 1]?.versionNumber ?? null);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the transcript'));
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
        const [v, data] = await Promise.all([
          getDatasetVersion(projectId, datasetId, versionNumber),
          listQualitative(projectId, { datasetId, versionNumber }),
        ]);
        if (!alive) return;
        setVersion(v);
        setCodes(data.codes);
        setThemes(data.themes);
      } catch (err) {
        if (alive) setError(messageOf(err, 'Failed to load the transcript version'));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId, datasetId, versionNumber]);

  const rows = useMemo(() => rowsOf(version), [version]);
  const acceptedCodes = useMemo(() => codes.filter((c) => c.status === 'accepted'), [codes]);
  const codeById = useMemo(() => new Map(codes.map((c) => [c.id, c])), [codes]);

  const quotePreview = useMemo(() => {
    const row = rows[selection.rowIndex];
    if (!row) return '';
    if (
      !Number.isInteger(selection.startOffset) ||
      !Number.isInteger(selection.endOffset) ||
      selection.startOffset < 0 ||
      selection.endOffset <= selection.startOffset ||
      selection.endOffset > row.text.length
    ) {
      return '';
    }
    return row.text.slice(selection.startOffset, selection.endOffset);
  }, [rows, selection]);

  const promotedFinding = useMemo(() => {
    const promotedByTheme = new Map<string, string>();
    for (const node of canvas.nodes) {
      if (node.type !== 'finding') continue;
      const themeId = node.fields.qualitativeThemeId;
      if (typeof themeId === 'string') promotedByTheme.set(themeId, node.id);
    }
    return promotedByTheme;
  }, [canvas.nodes]);

  const seekTo = (ms: number): void => {
    setSeekMs(ms);
    const media = mediaRef.current;
    if (media) {
      try {
        media.currentTime = Math.max(0, ms / 1000);
      } catch {
        /* ignore unloadable media in tests */
      }
    }
  };

  const handlePickText = (rowIndex: number, event: ReactMouseEvent): void => {
    const selectionObj = window.getSelection();
    if (!selectionObj || selectionObj.rangeCount === 0 || selectionObj.isCollapsed) return;
    const range = selectionObj.getRangeAt(0);
    const target = event.currentTarget as HTMLElement;
    if (!target.contains(range.commonAncestorContainer)) return;
    const pre = document.createRange();
    pre.selectNodeContents(target);
    pre.setEnd(range.startContainer, range.startOffset);
    const startOffset = pre.toString().length;
    const quote = selectionObj.toString();
    if (!quote) return;
    setSelection({ rowIndex, startOffset, endOffset: startOffset + quote.length });
  };

  const handleAddCode = async (): Promise<void> => {
    if (!detail || version === null) return;
    const quote = quotePreview;
    if (!quote.trim()) {
      setError('Select text in a transcript row (or enter a valid span) before adding a code.');
      return;
    }
    if (!codeLabel.trim()) {
      setError('Give the code a label.');
      return;
    }
    setBusy('add-code');
    setError(null);
    try {
      await createQualitativeCode(projectId, {
        datasetId: detail.id,
        versionNumber: version.versionNumber,
        rowIndex: selection.rowIndex,
        startOffset: selection.startOffset,
        endOffset: selection.endOffset,
        quote,
        label: codeLabel.trim(),
        ...(codeNotes.trim() ? { notes: codeNotes.trim() } : {}),
      });
      await refreshQualitative(detail.id, version.versionNumber);
      setCodeLabel('');
      setCodeNotes('');
      setSelection((prev) => ({ ...prev, startOffset: 0, endOffset: 0 }));
      showSuccess('Code saved at the verified transcript span.', { key: 'code-add' });
    } catch (err) {
      const message = messageOf(err, 'Failed to save the code');
      setError(message);
      showError(message, { key: 'code-add' });
    } finally {
      setBusy(null);
    }
  };

  const handleAiCode = async (): Promise<void> => {
    if (!detail || version === null) return;
    setBusy('ai-code');
    setError(null);
    try {
      const res = await requestCodeProposals(projectId, {
        datasetId: detail.id,
        versionNumber: version.versionNumber,
        ...(aiGuidance.trim() ? { guidance: aiGuidance.trim() } : {}),
      });
      await refreshQualitative(detail.id, version.versionNumber);
      showSuccess(
        `AI proposed ${res.codes.length} candidate code${res.codes.length === 1 ? '' : 's'} for human review (${res.discardedCount} discarded).`,
        { key: 'code-ai' },
      );
    } catch (err) {
      const message = messageOf(err, 'Failed to propose candidate codes');
      setError(message);
      showError(message, { key: 'code-ai' });
    } finally {
      setBusy(null);
    }
  };

  const handleCodeStatus = async (code: QualitativeCode, action: 'accept' | 'reject'): Promise<void> => {
    if (!detail || version === null) return;
    setBusy(`code-status:${code.id}`);
    setError(null);
    try {
      await setQualitativeCodeStatus(projectId, code.id, action);
      await refreshQualitative(detail.id, version.versionNumber);
      showSuccess(`${action === 'accept' ? 'Accepted' : 'Rejected'} code “${code.label}”.`, { key: 'code-status' });
    } catch (err) {
      const message = messageOf(err, 'Failed to update the code');
      setError(message);
      showError(message, { key: 'code-status' });
    } finally {
      setBusy(null);
    }
  };

  const handleSaveCodeEdit = async (code: QualitativeCode): Promise<void> => {
    if (!detail || version === null) return;
    setBusy(`code-edit:${code.id}`);
    setError(null);
    try {
      await updateQualitativeCode(projectId, code.id, {
        label: editLabel.trim() || code.label,
        notes: editNotes,
      });
      await refreshQualitative(detail.id, version.versionNumber);
      setEditingCodeId(null);
      showSuccess('Code updated.', { key: 'code-edit' });
    } catch (err) {
      const message = messageOf(err, 'Failed to update the code');
      setError(message);
      showError(message, { key: 'code-edit' });
    } finally {
      setBusy(null);
    }
  };

  const handleMergeCode = async (code: QualitativeCode): Promise<void> => {
    if (!detail || version === null) return;
    const target = mergeTargets[code.id];
    if (!target) {
      setError('Choose an accepted target code to merge into.');
      return;
    }
    setBusy(`code-merge:${code.id}`);
    setError(null);
    try {
      await mergeQualitativeCode(projectId, code.id, target);
      await refreshQualitative(detail.id, version.versionNumber);
      showSuccess('Merged code into the target; themes now point at the target code.', { key: 'code-merge' });
    } catch (err) {
      const message = messageOf(err, 'Failed to merge the code');
      setError(message);
      showError(message, { key: 'code-merge' });
    } finally {
      setBusy(null);
    }
  };

  const handleCreateTheme = async (): Promise<void> => {
    if (!detail || version === null) return;
    if (!themeTitle.trim()) {
      setError('Give the theme a title.');
      return;
    }
    if (themeCodeIds.length === 0) {
      setError('Select at least one accepted code for the theme.');
      return;
    }
    setBusy('theme-create');
    setError(null);
    try {
      await createQualitativeTheme(projectId, {
        datasetId: detail.id,
        versionNumber: version.versionNumber,
        title: themeTitle.trim(),
        ...(themeDescription.trim() ? { description: themeDescription.trim() } : {}),
        codeIds: themeCodeIds,
        ...(themeObjectiveIds.length > 0 ? { objectiveNodeIds: themeObjectiveIds } : {}),
        ...(themeRqIds.length > 0 ? { researchQuestionNodeIds: themeRqIds } : {}),
        ...(themeParentId ? { parentThemeId: themeParentId } : {}),
        ...(themeContrast.trim() ? { contrastingPerspective: themeContrast.trim() } : {}),
        ...(themeNegativeIds.length > 0 ? { negativeCaseCodeIds: themeNegativeIds } : {}),
      });
      await refreshQualitative(detail.id, version.versionNumber);
      setThemeTitle('');
      setThemeDescription('');
      setThemeCodeIds([]);
      setThemeRqIds([]);
      setThemeObjectiveIds([]);
      setThemeParentId('');
      setThemeContrast('');
      setThemeNegativeIds([]);
      showSuccess('Theme created from accepted codes.', { key: 'theme-create' });
    } catch (err) {
      const message = messageOf(err, 'Failed to create the theme');
      setError(message);
      showError(message, { key: 'theme-create' });
    } finally {
      setBusy(null);
    }
  };

  const handleThemeStatus = async (theme: QualitativeTheme, action: 'accept' | 'reject'): Promise<void> => {
    if (!detail || version === null) return;
    setBusy(`theme-status:${theme.id}`);
    setError(null);
    try {
      await setQualitativeThemeStatus(projectId, theme.id, action);
      await refreshQualitative(detail.id, version.versionNumber);
      showSuccess(`${action === 'accept' ? 'Accepted' : 'Rejected'} theme “${theme.title}”.`, { key: 'theme-status' });
    } catch (err) {
      const message = messageOf(err, 'Failed to update the theme');
      setError(message);
      showError(message, { key: 'theme-status' });
    } finally {
      setBusy(null);
    }
  };

  const handlePromoteTheme = async (theme: QualitativeTheme, compare: boolean): Promise<void> => {
    const existing = promotedFinding.get(theme.id);
    if (existing) {
      onShowNode?.(existing);
      if (compare) onCompareFinding?.(existing);
      return;
    }
    const anchorId = theme.researchQuestionNodeIds[0] ?? theme.objectiveNodeIds[0];
    const result = promoteThemeFinding(
      canvas,
      {
        id: theme.id,
        title: theme.title,
        description: theme.description,
        datasetId: theme.datasetId,
        datasetVersionNumber: theme.datasetVersionNumber,
        ...(version && version.dataSha256 ? { dataSha256: version.dataSha256 } : {}),
        contrastingPerspective: theme.contrastingPerspective,
        objectiveNodeIds: theme.objectiveNodeIds,
        researchQuestionNodeIds: theme.researchQuestionNodeIds,
      },
      anchorId ? { anchorNodeId: anchorId } : {},
    );
    if (result.canvas === canvas) {
      setError('Could not promote this theme to a finding.');
      return;
    }
    canvasActions.applyCanvas(result.canvas);
    showSuccess('Promoted theme to a researcher Finding card with traceability.', { key: 'theme-promote' });
    onShowNode?.(result.nodeId);
    if (compare) onCompareFinding?.(result.nodeId);
  };

  const toggle = (list: string[], id: string): string[] =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

  const transcripts = datasets.filter(
    (d) => d.kind === 'transcript' || (d.kind === 'media' && d.latestVersion !== null),
  );

  return (
    <div className="flex flex-col gap-5" data-testid="qualitative-panel">
      <section className="flex flex-col gap-2" data-testid="qualitative-dataset-section">
        <span className={`${MONO} text-ink-3`}>Transcript dataset &amp; version</span>
        {loading && <span className="font-sans text-[12px] text-muted">Loading transcripts…</span>}
        {transcripts.length === 0 && !loading ? (
          <p className="m-0 font-sans text-[12px] text-ink-3">
            Upload a plain-text, Markdown, Word, SRT/VTT transcript or audio/video file in the Datasets tab, then derive a transcript to begin coding.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <select
              value={datasetId}
              onChange={(e) => setDatasetId(e.target.value)}
              className={INPUT}
              data-testid="qualitative-dataset-select"
              aria-label="Transcript to code"
            >
              {transcripts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
            <select
              value={versionNumber ?? ''}
              onChange={(e) => setVersionNumber(Number(e.target.value))}
              className={INPUT}
              disabled={!detail}
              data-testid="qualitative-version-select"
              aria-label="Transcript version to code"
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
          <div className="font-sans text-[11px] text-ink-3 flex flex-wrap gap-x-3 gap-y-0.5">
            <span>{rows.length} transcript rows</span>
            <span>
              Data SHA-256: <span className="font-mono" title={version.dataSha256}>{version.dataSha256.slice(0, 12)}…</span>
            </span>
          </div>
        )}
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-[6px] border border-danger/40 bg-danger-soft/40 px-3 py-2 font-sans text-[12px] text-danger"
          data-testid="qualitative-error"
        >
          {error}
        </div>
      )}

      {version && rows.length > 0 && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="qualitative-transcript-section">
          {detail?.kind === 'media' && (
            <div className="rounded-[6px] border border-rule bg-panel-2 p-2 flex flex-col gap-1.5" data-testid="qualitative-media-section">
              <span className={`${MONO} text-ink-3`}>Media playback</span>
              {detail.sourceMime.startsWith('video/') ? (
                <video
                  key={detail.id}
                  ref={(el) => {
                    mediaRef.current = el;
                  }}
                  controls
                  preload="metadata"
                  src={datasetMediaUrl(projectId, detail.id)}
                  className="w-full max-h-[220px] rounded-[6px] border border-rule bg-black"
                  data-testid="qualitative-media-player"
                />
              ) : (
                <audio
                  key={detail.id}
                  ref={(el) => {
                    mediaRef.current = el;
                  }}
                  controls
                  preload="metadata"
                  src={datasetMediaUrl(projectId, detail.id)}
                  className="w-full"
                  data-testid="qualitative-media-player"
                />
              )}
              <span className="font-sans text-[11px] text-ink-3" data-testid="qualitative-media-status">
                {seekMs !== null
                  ? `Media cue: ${formatMs(seekMs)}. Click another row's timestamp to seek.`
                  : 'Click a row timestamp below to seek the recording to that segment.'}
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className={`${MONO} text-ink-3`}>Transcript rows (select text to anchor a code)</span>
            {aiAvailable && canEdit && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={busy === 'ai-code'}
                disabled={busy !== null}
                onClick={() => void handleAiCode()}
                data-testid="qualitative-ai-code"
              >
                Propose codes with AI
              </Button>
            )}
          </div>
          {aiAvailable && canEdit && (
            <input
              type="text"
              value={aiGuidance}
              onChange={(e) => setAiGuidance(e.target.value)}
              placeholder="Optional coding focus for AI (e.g., coordination problems)"
              className={INPUT}
              data-testid="qualitative-ai-guidance"
            />
          )}
          <div className="flex flex-col gap-1.5 max-h-[300px] overflow-y-auto rounded-[6px] border border-rule bg-panel p-2">
            {rows.map((row) => {
              const rowCodes = codes.filter((c) => c.rowIndex === row.rowIndex);
              return (
                <div key={row.rowIndex} className="flex flex-col gap-1 border-b border-rule/60 pb-1.5 last:border-b-0" data-testid={`transcript-row-${row.rowIndex}`}>
                  <div className="flex items-start gap-2 font-sans text-[12px]">
                    <span className="shrink-0 font-mono text-[10.5px] text-ink-3 w-10">
                      {row.line ? `L${row.line}` : `#${row.rowIndex + 1}`}
                    </span>
                    {row.startMs !== null && row.endMs !== null && (
                      <button
                        type="button"
                        onClick={() => seekTo(row.startMs!)}
                        className="shrink-0 rounded-[4px] border border-rule bg-sunken px-1 py-0.5 font-mono text-[10px] text-accent hover:border-accent cursor-pointer"
                        title={`Seek media to ${formatMs(row.startMs)}–${formatMs(row.endMs)}`}
                        data-testid={`transcript-timestamp-${row.rowIndex}`}
                        data-start-ms={row.startMs}
                        data-end-ms={row.endMs}
                      >
                        {formatMs(row.startMs)}–{formatMs(row.endMs)}
                      </button>
                    )}
                    {row.speaker && (
                      <span className="shrink-0 font-medium text-accent">{row.speaker}</span>
                    )}
                    <span
                      className="whitespace-pre-wrap text-ink select-text cursor-text"
                      data-transcript-row={row.rowIndex}
                      onMouseUp={(e) => handlePickText(row.rowIndex, e)}
                    >
                      {row.text}
                    </span>
                  </div>
                  {rowCodes.length > 0 && (
                    <div className="pl-12 flex flex-wrap gap-1">
                      {rowCodes.map((code) => (
                        <span
                          key={code.id}
                          className={`rounded-[4px] border px-1.5 py-0.5 font-sans text-[10.5px] ${STATUS_STYLE[code.status] ?? STATUS_STYLE.accepted}`}
                          title={`${code.origin === 'ai' ? 'AI candidate' : 'Researcher'} · offsets ${code.startOffset}–${code.endOffset}${code.startMs !== null && code.endMs !== null ? ` · ${formatMs(code.startMs)}–${formatMs(code.endMs)}` : ''}`}
                        >
                          “{code.quote}” → {code.label} ({code.status})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {version && rows.length > 0 && canEdit && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="qualitative-code-form">
          <span className={`${MONO} text-ink-3`}>Add a researcher code</span>
          <div className="grid grid-cols-3 gap-2">
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Row (1-based)</span>
              <input
                type="number"
                min={1}
                max={rows.length}
                value={selection.rowIndex + 1}
                onChange={(e) =>
                  setSelection((prev) => ({
                    ...prev,
                    rowIndex: Math.max(0, Math.min(rows.length - 1, Number(e.target.value) - 1)),
                    startOffset: 0,
                    endOffset: 0,
                  }))
                }
                className={INPUT}
                data-testid="qualitative-code-row"
              />
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">Start offset</span>
              <input
                type="number"
                min={0}
                value={selection.startOffset}
                onChange={(e) => setSelection((prev) => ({ ...prev, startOffset: Number(e.target.value) }))}
                className={INPUT}
                data-testid="qualitative-code-start"
              />
            </label>
            <label className="flex flex-col gap-1 min-w-0">
              <span className="font-sans text-[11.5px] text-ink-strong">End offset</span>
              <input
                type="number"
                min={0}
                value={selection.endOffset}
                onChange={(e) => setSelection((prev) => ({ ...prev, endOffset: Number(e.target.value) }))}
                className={INPUT}
                data-testid="qualitative-code-end"
              />
            </label>
          </div>
          <div
            className="rounded-[6px] border border-rule bg-sunken px-2 py-1.5 font-sans text-[11.5px] text-ink"
            data-testid="qualitative-code-quote-preview"
          >
            {quotePreview ? `“${quotePreview}”` : 'No exact span selected yet.'}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={codeLabel}
              onChange={(e) => setCodeLabel(e.target.value)}
              placeholder="Code label"
              className={INPUT}
              data-testid="qualitative-code-label"
            />
            <input
              type="text"
              value={codeNotes}
              onChange={(e) => setCodeNotes(e.target.value)}
              placeholder="Notes (optional)"
              className={INPUT}
              data-testid="qualitative-code-notes"
            />
          </div>
          <div>
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={busy === 'add-code'}
              disabled={busy !== null || !quotePreview.trim() || !codeLabel.trim()}
              onClick={() => void handleAddCode()}
              data-testid="qualitative-code-submit"
            >
              Save anchored code
            </Button>
          </div>
        </section>
      )}

      {version && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="qualitative-codes-section">
          <span className={`${MONO} text-ink-3`}>
            Codes ({codes.length}: {codes.filter((c) => c.status === 'accepted').length} accepted,{' '}
            {codes.filter((c) => c.status === 'candidate').length} candidate)
          </span>
          {codes.length === 0 ? (
            <p className="m-0 font-sans text-[12px] text-ink-3">
              No codes yet. Select a transcript span or ask AI for candidate codes.
            </p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {codes.map((code) => {
                const editing = editingCodeId === code.id;
                const merged = code.status === 'merged';
                const target = mergeTargets[code.id] ?? '';
                const mergeOptions = acceptedCodes.filter((c) => c.id !== code.id);
                return (
                  <li
                    key={code.id}
                    className={`rounded-[6px] border px-2.5 py-2 flex flex-col gap-1.5 ${STATUS_STYLE[code.status] ?? STATUS_STYLE.accepted}`}
                    data-testid={`qualitative-code-${code.id}`}
                    data-code-status={code.status}
                    data-code-origin={code.origin}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex flex-col gap-0.5">
                        {editing ? (
                          <input
                            type="text"
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            className={INPUT}
                            data-testid={`code-edit-label-${code.id}`}
                          />
                        ) : (
                          <span className="font-sans text-[12.5px] font-medium text-ink-strong">{code.label}</span>
                        )}
                        <span className="font-sans text-[11px] text-ink-3">
                          Row {code.rowIndex + 1}
                          {code.startMs !== null && code.endMs !== null
                            ? ` · ${formatMs(code.startMs)}–${formatMs(code.endMs)}`
                            : ''}
                          {code.speaker ? ` · ${code.speaker}` : ''} · chars {code.startOffset}–{code.endOffset} ·{' '}
                          {code.origin === 'ai' ? `AI (${code.aiModel ?? 'model'})` : 'Researcher'}
                          {code.status === 'merged' && code.mergedIntoId && codeById.get(code.mergedIntoId)
                            ? ` → ${codeById.get(code.mergedIntoId)!.label}`
                            : ''}
                        </span>
                      </div>
                      <span className="shrink-0 font-sans text-[10.5px] uppercase tracking-[0.04em]">
                        {code.status}
                      </span>
                    </div>
                    <blockquote className="m-0 border-l-2 border-rule-strong pl-2 font-sans text-[11.5px] text-ink whitespace-pre-wrap">
                      “{code.quote}”
                    </blockquote>
                    {editing ? (
                      <div className="flex flex-col gap-1.5">
                        <textarea
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          placeholder="Notes"
                          className={TEXTAREA}
                          data-testid={`code-edit-notes-${code.id}`}
                        />
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            variant="primary"
                            loading={busy === `code-edit:${code.id}`}
                            onClick={() => void handleSaveCodeEdit(code)}
                            data-testid={`code-edit-save-${code.id}`}
                          >
                            Save
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditingCodeId(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : code.notes ? (
                      <p className="m-0 font-sans text-[11.5px] text-ink-3">{code.notes}</p>
                    ) : null}
                    {!merged && !editing && canEdit && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {code.status !== 'accepted' && (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy !== null}
                            loading={busy === `code-status:${code.id}`}
                            onClick={() => void handleCodeStatus(code, 'accept')}
                            data-testid={`code-accept-${code.id}`}
                          >
                            Accept
                          </Button>
                        )}
                        {code.status !== 'rejected' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            loading={busy === `code-status:${code.id}`}
                            onClick={() => void handleCodeStatus(code, 'reject')}
                            data-testid={`code-reject-${code.id}`}
                          >
                            Reject
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy !== null}
                          onClick={() => {
                            setEditingCodeId(code.id);
                            setEditLabel(code.label);
                            setEditNotes(code.notes);
                          }}
                          data-testid={`code-edit-open-${code.id}`}
                        >
                          Rename / notes
                        </Button>
                        {mergeOptions.length > 0 && (
                          <>
                            <select
                              value={target}
                              onChange={(e) =>
                                setMergeTargets((prev) => ({ ...prev, [code.id]: e.target.value }))
                              }
                              className={INPUT}
                              data-testid={`code-merge-target-${code.id}`}
                              aria-label={`Merge ${code.label} into`}
                            >
                              <option value="">Merge into…</option>
                              {mergeOptions.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={!target || busy !== null}
                              loading={busy === `code-merge:${code.id}`}
                              onClick={() => void handleMergeCode(code)}
                              data-testid={`code-merge-${code.id}`}
                            >
                              Merge
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {version && canEdit && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2.5" data-testid="qualitative-theme-builder">
          <span className={`${MONO} text-ink-3`}>Thematic synthesis</span>
          <p className="m-0 font-sans text-[11px] text-ink-3">
            Group accepted codes into a theme or sub-theme. Link it to Objectives / Research Questions and keep
            contrasting perspectives and negative cases visible.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={themeTitle}
              onChange={(e) => setThemeTitle(e.target.value)}
              placeholder="Theme title"
              className={INPUT}
              data-testid="theme-title"
            />
            <select
              value={themeParentId}
              onChange={(e) => setThemeParentId(e.target.value)}
              className={INPUT}
              data-testid="theme-parent-select"
              aria-label="Parent theme"
            >
              <option value="">Top-level theme</option>
              {themes
                .filter((t) => t.status === 'accepted')
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    Sub-theme of: {t.title}
                  </option>
                ))}
            </select>
          </div>
          <textarea
            value={themeDescription}
            onChange={(e) => setThemeDescription(e.target.value)}
            placeholder="Theme description / analytic memo"
            className={TEXTAREA}
            data-testid="theme-description"
          />
          <div className="flex flex-col gap-1">
            <span className="font-sans text-[11.5px] text-ink-strong">Accepted codes in this theme</span>
            {acceptedCodes.length === 0 ? (
              <span className="font-sans text-[11px] text-warning">Accept at least one code first.</span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {acceptedCodes.map((c) => (
                  <label
                    key={c.id}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-rule bg-panel px-1.5 py-0.5 font-sans text-[11px] text-ink"
                  >
                    <input
                      type="checkbox"
                      checked={themeCodeIds.includes(c.id)}
                      onChange={() => setThemeCodeIds((prev) => toggle(prev, c.id))}
                      data-testid={`theme-code-${c.id}`}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">Objectives</span>
              {objectives.length === 0 ? (
                <span className="font-sans text-[11px] text-ink-3">No Objective cards.</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {objectives.map((o) => (
                    <label key={o.id} className="inline-flex items-center gap-1 font-sans text-[11px] text-ink">
                      <input
                        type="checkbox"
                        checked={themeObjectiveIds.includes(o.id)}
                        onChange={() => setThemeObjectiveIds((prev) => toggle(prev, o.id))}
                        data-testid={`theme-objective-${o.id}`}
                      />
                      {o.title.trim() || 'Untitled objective'}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">Research questions</span>
              {researchQuestions.length === 0 ? (
                <span className="font-sans text-[11px] text-ink-3">No Research Question cards.</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {researchQuestions.map((rq) => (
                    <label key={rq.id} className="inline-flex items-center gap-1 font-sans text-[11px] text-ink">
                      <input
                        type="checkbox"
                        checked={themeRqIds.includes(rq.id)}
                        onChange={() => setThemeRqIds((prev) => toggle(prev, rq.id))}
                        data-testid={`theme-rq-${rq.id}`}
                      />
                      {rq.title.trim() || 'Untitled RQ'}
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>
          <textarea
            value={themeContrast}
            onChange={(e) => setThemeContrast(e.target.value)}
            placeholder="Contrasting perspective (what complicates or contradicts this theme?)"
            className={TEXTAREA}
            data-testid="theme-contrast"
          />
          {acceptedCodes.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="font-sans text-[11.5px] text-ink-strong">Negative cases (accepted codes)</span>
              <div className="flex flex-wrap gap-1.5">
                {acceptedCodes.map((c) => (
                  <label
                    key={c.id}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-rule bg-panel px-1.5 py-0.5 font-sans text-[11px] text-ink"
                  >
                    <input
                      type="checkbox"
                      checked={themeNegativeIds.includes(c.id)}
                      onChange={() => setThemeNegativeIds((prev) => toggle(prev, c.id))}
                      data-testid={`theme-negative-${c.id}`}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </div>
          )}
          <div>
            <Button
              type="button"
              size="sm"
              variant="primary"
              loading={busy === 'theme-create'}
              disabled={busy !== null || !themeTitle.trim() || themeCodeIds.length === 0}
              onClick={() => void handleCreateTheme()}
              data-testid="theme-create-submit"
            >
              Create theme
            </Button>
          </div>
        </section>
      )}

      {version && (
        <section className="border-t border-rule pt-4 flex flex-col gap-2" data-testid="qualitative-themes-section">
          <span className={`${MONO} text-ink-3`}>Themes ({themes.length})</span>
          {themes.length === 0 ? (
            <p className="m-0 font-sans text-[12px] text-ink-3">No themes yet.</p>
          ) : (
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {themes.map((theme) => {
                const parent = theme.parentThemeId ? themes.find((t) => t.id === theme.parentThemeId) : undefined;
                const promotedId = promotedFinding.get(theme.id);
                return (
                  <li
                    key={theme.id}
                    className={`rounded-[6px] border px-2.5 py-2 flex flex-col gap-1.5 ${
                      theme.status === 'rejected'
                        ? 'border-rule bg-sunken text-ink-3'
                        : 'border-rule bg-panel'
                    }`}
                    data-testid={`qualitative-theme-${theme.id}`}
                    data-theme-status={theme.status}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex flex-col gap-0.5">
                        <span className="font-sans text-[12.5px] font-medium text-ink-strong">{theme.title}</span>
                        <span className="font-sans text-[11px] text-ink-3">
                          {theme.codeIds.length} code{theme.codeIds.length === 1 ? '' : 's'}
                          {parent ? ` · sub-theme of ${parent.title}` : ''}
                          {theme.negativeCaseCodeIds.length > 0
                            ? ` · ${theme.negativeCaseCodeIds.length} negative case${theme.negativeCaseCodeIds.length === 1 ? '' : 's'}`
                            : ''}
                        </span>
                      </div>
                      <span className="shrink-0 font-sans text-[10.5px] uppercase tracking-[0.04em] text-ink-3">
                        {theme.status}
                      </span>
                    </div>
                    {theme.description && (
                      <p className="m-0 font-sans text-[11.5px] text-ink">{theme.description}</p>
                    )}
                    <div className="flex flex-wrap gap-1">
                      {theme.codeIds.map((id) => (
                        <span
                          key={id}
                          className="rounded-[4px] border border-rule bg-sunken px-1.5 py-0.5 font-sans text-[10.5px] text-ink-3"
                        >
                          {codeById.get(id)?.label ?? 'Missing code'}
                        </span>
                      ))}
                    </div>
                    {(theme.objectiveNodeIds.length > 0 || theme.researchQuestionNodeIds.length > 0) && (
                      <div className="flex flex-wrap gap-1 font-sans text-[10.5px] text-ink-3">
                        {theme.objectiveNodeIds.map((id) => (
                          <span key={`obj:${id}`} className="rounded-[4px] bg-sunken px-1.5 py-0.5">
                            Objective: {canvas.nodes.find((n) => n.id === id)?.title.trim() || id}
                          </span>
                        ))}
                        {theme.researchQuestionNodeIds.map((id) => (
                          <span key={`rq:${id}`} className="rounded-[4px] bg-sunken px-1.5 py-0.5">
                            RQ: {canvas.nodes.find((n) => n.id === id)?.title.trim() || id}
                          </span>
                        ))}
                      </div>
                    )}
                    {theme.contrastingPerspective && (
                      <div className="rounded-[6px] border border-rule bg-panel-2 px-2 py-1.5 font-sans text-[11.5px] text-ink">
                        <span className="font-medium text-ink-strong">Contrasting perspective: </span>
                        {theme.contrastingPerspective}
                      </div>
                    )}
                    {theme.negativeCaseCodeIds.length > 0 && (
                      <div className="font-sans text-[11px] text-ink-3">
                        Negative cases:{' '}
                        {theme.negativeCaseCodeIds
                          .map((id) => `“${codeById.get(id)?.quote ?? id}”`)
                          .join(', ')}
                      </div>
                    )}
                    {canEdit && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {theme.status !== 'accepted' && (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy !== null}
                            loading={busy === `theme-status:${theme.id}`}
                            onClick={() => void handleThemeStatus(theme, 'accept')}
                            data-testid={`theme-accept-${theme.id}`}
                          >
                            Accept
                          </Button>
                        )}
                        {theme.status !== 'rejected' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={busy !== null}
                            loading={busy === `theme-status:${theme.id}`}
                            onClick={() => void handleThemeStatus(theme, 'reject')}
                            data-testid={`theme-reject-${theme.id}`}
                          >
                            Reject
                          </Button>
                        )}
                        {theme.status === 'accepted' && !promotedId && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => void handlePromoteTheme(theme, false)}
                              data-testid={`theme-promote-${theme.id}`}
                            >
                              Promote to Finding
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => void handlePromoteTheme(theme, true)}
                              data-testid={`theme-promote-and-compare-${theme.id}`}
                            >
                              Promote &amp; compare
                            </Button>
                          </>
                        )}
                        {promotedId && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => onShowNode?.(promotedId)}
                              data-testid={`theme-show-finding-${theme.id}`}
                            >
                              Show finding
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => void handlePromoteTheme(theme, true)}
                              data-testid={`theme-compare-finding-${theme.id}`}
                            >
                              Compare with literature
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
