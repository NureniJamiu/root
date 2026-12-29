/**
 * `DocumentPane` — the writing side of the workbench: the open document's
 * title, save state, word count and outline toggle above the editor, or,
 * with nothing open, a start page (templates, recent documents, drafting
 * from the selected idea).
 *
 * The TipTap editor itself is loaded on demand the first time a document is
 * opened, so the canvas never pays for it.
 */

import { lazy, Suspense, useEffect, useRef, useState } from 'react';

import { useCanvasStore } from '../data';
import { ChapterGeneratorDrawer } from '../editor/ChapterGeneratorDrawer';
import { placeChapterInDocument } from '../editor/chapterInsertion';
import type { ChapterBuildPayload } from '../editor/chapterInsertion';
import type { CitationMode, ExportFormat } from '../editor/export';
import { FormattingDrawer } from '../editor/FormattingDrawer';
import type { FormattingProfile, FormattingRules } from '../editor/formattingProfile';
import { applyRegionDiffPreview } from '../editor/reverseSync';
import { LearnLink } from '../ui/LearnLink';
import { showError, showLoading, showSuccess } from './Toasts';
import type { RegionDiffPreview } from '../editor/reverseSync';
import { SectionDiffModal } from '../editor/SectionSyncPanel';
import { SubmissionDialog } from './SubmissionDialog';
import { VersionHistoryPanel } from '../editor/VersionHistoryPanel';
import type { DocumentStructure } from '../editor/structure';
import { DOCUMENT_TEMPLATES } from '../editor/templates';
import type { DocumentSummary } from '../lib/documents-api';
import { fetchFormattingProfiles } from '../lib/formatting-api';
import type { SaveStatus } from '../lib/save-queue';

import type { UseDocuments } from './useDocuments';

const DocumentEditor = lazy(() => import('../editor/DocumentEditor'));

const OUTLINE_KEY = 'root-ui:doc-outline-open';

const SAVE_LABELS: Record<SaveStatus, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  error: 'Not saved, retrying',
};

function readOutlinePref(): boolean {
  try {
    return localStorage.getItem(OUTLINE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function formatUpdated(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const EXPORT_OPTIONS: ReadonlyArray<{ readonly format: ExportFormat; readonly label: string; readonly hint: string }> = [
  { format: 'docx', label: 'Word (.docx)', hint: 'Citations become footnotes' },
  { format: 'pdf', label: 'PDF (.pdf)', hint: 'Paginated print-ready document with notes' },
  { format: 'markdown', label: 'Markdown (.md)', hint: 'Citations become [^1] footnotes' },
  { format: 'latex', label: 'LaTeX (.tex)', hint: 'Captions, lists and references with native LaTeX numbering' },
  { format: 'overleaf', label: 'Overleaf (.zip)', hint: 'Complete LaTeX and BibTeX package ready for Overleaf' },
  { format: 'bibtex', label: 'BibTeX (.bib)', hint: 'The sources this document cites' },
];

const CITATION_MODES: ReadonlyArray<{ readonly mode: CitationMode; readonly label: string; readonly title: string }> = [
  { mode: 'notes', label: 'Idea notes', title: 'Footnotes say what each idea is, with the links in its notes' },
  { mode: 'apa', label: 'APA', title: 'Footnotes and a reference list in APA style' },
  { mode: 'harvard', label: 'Harvard', title: 'Footnotes and a Reference List in Harvard style' },
  { mode: 'mla', label: 'MLA', title: 'Footnotes and a Works Cited list in MLA style' },
  { mode: 'ieee', label: 'IEEE', title: 'Footnotes and a numbered References list in IEEE style' },
  { mode: 'vancouver', label: 'Vancouver', title: 'Footnotes and a numbered References list in Vancouver style' },
  { mode: 'ama', label: 'AMA', title: 'Footnotes and a numbered References list in AMA style' },
  { mode: 'nature', label: 'Nature', title: 'Footnotes and a numbered References list in Nature style' },
  { mode: 'chicago', label: 'Chicago', title: 'Footnotes and a bibliography in Chicago (author-date) style' },
  { mode: 'chicago-notes', label: 'Chicago Notes', title: 'Full footnote citations and bibliography in Chicago Notes & Bibliography style' },
];

const CITATION_KEY = 'root-ui:export-citations';

function readCitationPref(): CitationMode {
  try {
    const v = localStorage.getItem(CITATION_KEY);
    return CITATION_MODES.some((m) => m.mode === v) ? (v as CitationMode) : 'notes';
  } catch {
    return 'notes';
  }
}

/** "Export" and its menu of formats. Exporters load only when one is picked. */
function ExportMenu({
  docs,
  formattingRules,
}: {
  readonly docs: UseDocuments;
  readonly formattingRules?: FormattingRules | null;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [citations, setCitations] = useState<CitationMode>(readCitationPref);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (formattingRules?.citationStyle) {
      setCitations(formattingRules.citationStyle);
    }
  }, [formattingRules?.citationStyle]);

  const pickCitations = (mode: CitationMode): void => {
    setCitations(mode);
    try {
      localStorage.setItem(CITATION_KEY, mode);
    } catch {
      /* best-effort */
    }
  };

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as globalThis.Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = async (format: ExportFormat): Promise<void> => {
    setOpen(false);
    const doc = docs.current();
    if (!doc) return;
    setBusy(true);
    showLoading('Exporting document…', { key: 'doc-export' });
    try {
      const { exportDocument, NothingToExport } = await import('../editor/export');
      try {
        await exportDocument(format, doc, citations, formattingRules ?? null);
        showSuccess('Document exported.', { key: 'doc-export' });
      } catch (err) {
        const message = err instanceof NothingToExport ? err.message : 'Export failed. Try again.';
        showError(message, {
          key: 'doc-export',
          ...(err instanceof NothingToExport
            ? {}
            : {
                retry: () => {
                  void run(format);
                },
              }),
        });
      }
    } catch {
      showError('Export failed. Try again.', {
        key: 'doc-export',
        retry: () => {
          void run(format);
        },
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 ${
          open ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
        }`}
        title="Download this document with its citations as footnotes"
        data-testid="btn-doc-export"
      >
        {busy ? 'Exporting…' : 'Export'}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 z-30 w-[280px] bg-panel border border-rule rounded-[6px] shadow-[0_10px_30px_-12px_rgb(var(--shadow)/0.35)] py-1"
          data-testid="doc-export-menu"
        >
          <div className="px-3 pt-1.5 pb-2 border-b border-rule">
            <span className="block font-sans text-[11px] uppercase tracking-[0.08em] text-faint mb-1.5">Citations</span>
            <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-sunken rounded-[6px]" role="radiogroup" aria-label="Citation style">
              {CITATION_MODES.map((m) => (
                <button
                  key={m.mode}
                  type="button"
                  role="radio"
                  aria-checked={citations === m.mode}
                  onClick={() => pickCitations(m.mode)}
                  title={m.title}
                  className={`h-6 rounded-[6px] font-sans text-[11px] cursor-pointer whitespace-nowrap ${
                    citations === m.mode ? 'bg-panel text-ink-strong shadow-[0_0_0_1px_rgb(var(--rule-strong))]' : 'text-muted hover:text-ink-strong'
                  }`}
                  data-testid={`btn-citations-${m.mode}`}
                >
                  {m.mode === 'notes' ? 'Notes' : m.label}
                </button>
              ))}
            </div>
          </div>
          {EXPORT_OPTIONS.map((o) => (
            <button
              key={o.format}
              type="button"
              role="menuitem"
              onClick={() => void run(o.format)}
              className="w-full text-left px-3 py-2 flex flex-col gap-0.5 hover:bg-sunken cursor-pointer"
              data-testid={`btn-export-${o.format}`}
            >
              <span className="font-sans text-[14px] text-ink-strong">{o.label}</span>
              <span className="font-sans text-[11px] text-muted">{o.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface DocumentPaneProps {
  readonly projectId?: string | null;
  readonly docs: UseDocuments;
  /** Title of the selected idea, when one is selected (offers "Draft from"). */
  readonly selectedIdeaTitle: string | null;
  readonly onDraftFromSelected: () => void;
  /** Cards selected on the canvas (Ctrl/⌘-click or drag box). */
  readonly selectedCount?: number;
  readonly onDraftFromSelection?: (() => void) | undefined;
  readonly onDraftWithAiFromSelection?: (() => void) | undefined;
  /** Have AI write a draft from the selected idea; absent when AI drafting is unavailable. */
  readonly onDraftWithAiFromSelected?: (() => void) | undefined;
  readonly isDraftingWithAi?: boolean;
  readonly onClosePane?: () => void;
  /** Shared project: read the text and export nothing; no edits or generation. */
  readonly readOnly?: boolean;
  /** Collaborator with comment permission on this document. */
  readonly canComment?: boolean;
  readonly isOwner?: boolean;
}

export function DocumentPane({
  projectId,
  docs,
  selectedIdeaTitle,
  onDraftFromSelected,
  selectedCount = 0,
  onDraftFromSelection,
  onDraftWithAiFromSelection,
  onDraftWithAiFromSelected,
  isDraftingWithAi = false,
  onClosePane,
  readOnly = false,
  canComment = !readOnly,
  isOwner = false,
}: DocumentPaneProps): JSX.Element {
  const { active, conflict } = docs;
  const [showOutline, setShowOutline] = useState(readOutlinePref);
  const [showChapters, setShowChapters] = useState(false);
  const [showFormatting, setShowFormatting] = useState(false);
  const [showSubmission, setShowSubmission] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [activeFormattingProfile, setActiveFormattingProfile] = useState<FormattingProfile | null>(null);
  const [chapterDiff, setChapterDiff] = useState<{
    readonly preview: RegionDiffPreview;
    readonly pendingStructure: DocumentStructure;
  } | null>(null);
  const [titleDraft, setTitleDraft] = useState(active?.title ?? '');

  useEffect(() => {
    const profileId = active?.structure.formattingProfileId ?? null;
    if (!projectId || !profileId) {
      setActiveFormattingProfile(null);
      return;
    }
    let cancelled = false;
    void fetchFormattingProfiles(projectId).then((list) => {
      if (cancelled) return;
      const found = list.find((p) => p.id === profileId && p.status === 'confirmed') ?? null;
      setActiveFormattingProfile(found);
    });
    return () => {
      cancelled = true;
    };
  }, [active?.id, active?.structure.formattingProfileId, projectId]);

  const handleSelectFormattingProfile = (profile: FormattingProfile | null): void => {
    setActiveFormattingProfile(profile?.status === 'confirmed' ? profile : null);
    if (active) {
      docs.changeStructure({
        ...active.structure,
        formattingProfileId: profile?.status === 'confirmed' ? profile.id : null,
      });
    }
  };

  const handleApplyChapter = (payload: ChapterBuildPayload): void => {
    const current = docs.current();
    if (!current) return;
    const canvas = useCanvasStore.getState().canvas;
    const outcome = placeChapterInDocument(canvas, current.content, current.structure, payload);
    if (outcome.kind === 'applied') {
      docs.replaceContentAndStructure(outcome.content, outcome.structure);
      setShowChapters(false);
    } else {
      setChapterDiff({ preview: outcome.preview, pendingStructure: outcome.pendingStructure });
    }
  };

  const handleAcceptChapterDiff = (): void => {
    const current = docs.current();
    if (!current || !chapterDiff) return;
    const canvas = useCanvasStore.getState().canvas;
    const applied = applyRegionDiffPreview(canvas, current.content, chapterDiff.pendingStructure, chapterDiff.preview);
    docs.replaceContentAndStructure(applied.content, applied.structure);
    setChapterDiff(null);
    setShowChapters(false);
  };

  useEffect(() => {
    setTitleDraft(active?.title ?? '');
    // Only when another document opens; typing updates the draft directly.
  }, [active?.id, active?.version]);

  const toggleOutline = (): void => {
    setShowOutline((v) => {
      try {
        localStorage.setItem(OUTLINE_KEY, String(!v));
      } catch {
        /* best-effort */
      }
      return !v;
    });
  };

  return (
    <section className="h-full w-full flex flex-col bg-paper min-w-0 relative" aria-label="Document" data-testid="document-pane">
      <div className="h-11 px-3 border-b border-rule bg-panel flex items-center gap-2 shrink-0">
        {active ? (
          <>
            <button
              type="button"
              onClick={docs.close}
              className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-muted hover:text-ink-strong hover:bg-sunken transition-colors cursor-pointer shrink-0"
              title="All documents"
              aria-label="All documents"
              data-testid="btn-doc-back"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <input
              value={titleDraft}
              readOnly={readOnly}
              onChange={(e) => {
                if (readOnly) return;
                setTitleDraft(e.target.value);
                docs.rename(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  (document.querySelector('[data-testid="doc-editor"]') as HTMLElement | null)?.focus();
                }
              }}
              maxLength={200}
              placeholder="Untitled document"
              aria-label="Document title"
              className="flex-1 min-w-0 bg-transparent border-0 outline-none font-sans text-[17px] font-medium text-ink-strong placeholder:text-faint px-1 focus:bg-sunken rounded-[6px]"
              data-testid="doc-title-input"
            />
            <span className="font-sans text-[11px] text-muted whitespace-nowrap shrink-0" data-testid="doc-word-count">
              {docs.wordCount} {docs.wordCount === 1 ? 'word' : 'words'}
            </span>
            <span
              className="flex items-center gap-1.5 font-sans text-[11px] text-muted whitespace-nowrap shrink-0"
              role="status"
              data-testid="doc-save-status"
              data-status={docs.saveStatus}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  docs.saveStatus === 'error' ? 'bg-danger-fill' : docs.saveStatus === 'saving' ? 'bg-muted' : 'bg-accent'
                }`}
              />
              <span className={docs.saveStatus === 'error' ? 'text-danger' : undefined}>
                {SAVE_LABELS[docs.saveStatus]}
              </span>
            </span>
            {!readOnly && (
            <button
              type="button"
              onClick={() => {
                setShowChapters((v) => !v);
                setShowFormatting(false);
              }}
              aria-pressed={showChapters}
              className={`h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer shrink-0 ${
                showChapters ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
              }`}
              title="Generate or update chapters from your research graph"
              data-testid="btn-doc-chapters"
            >
              Chapters
            </button>
            )}
            {!readOnly && (
            <button
              type="button"
              onClick={() => {
                setShowFormatting((v) => !v);
                setShowChapters(false);
              }}
              aria-pressed={showFormatting}
              className={`h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer shrink-0 ${
                showFormatting ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
              }`}
              title="Institutional formatting profile and compliance checks"
              data-testid="btn-doc-formatting"
            >
              Format
            </button>
            )}
            <button
              type="button"
              onClick={toggleOutline}
              aria-pressed={showOutline}
              className={`h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer shrink-0 ${
                showOutline ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
              }`}
              title="Show or hide the outline"
              data-testid="btn-doc-outline"
            >
              Outline
            </button>
            {projectId && (
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                aria-pressed={showHistory}
                className={`h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer shrink-0 ${
                  showHistory ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
                }`}
                title="Version history: compare and restore saved versions"
                data-testid="btn-doc-history"
              >
                History
              </button>
            )}
            {!readOnly && (
              <>
                <ExportMenu
                  docs={docs}
                  formattingRules={
                    activeFormattingProfile?.status === 'confirmed' ? activeFormattingProfile.rules : null
                  }
                />
                <button
                  type="button"
                  onClick={() => setShowSubmission(true)}
                  className="h-7 px-2 rounded-[6px] font-sans text-[11px] transition-colors cursor-pointer shrink-0 text-muted hover:text-ink-strong hover:bg-sunken"
                  title="Build a submission package: cover letter, title page and anonymised manuscript"
                  data-testid="btn-doc-submit"
                >
                  Submit
                </button>
              </>
            )}
          </>
        ) : (
          <span className="flex-1 font-sans text-[11px] font-medium tracking-[0.04em] uppercase text-ink">Documents</span>
        )}
        {onClosePane && (
          <button
            type="button"
            onClick={onClosePane}
            className="w-7 h-7 inline-flex items-center justify-center rounded-[6px] text-muted hover:text-ink-strong hover:bg-sunken transition-colors cursor-pointer shrink-0"
            title="Back to the canvas"
            aria-label="Back to the canvas"
            data-testid="btn-doc-close-pane"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {conflict && active && conflict.documentId === active.id && (
        <div
          className="px-4 py-2.5 border-b border-rule bg-danger-soft flex flex-wrap items-center gap-3 shrink-0"
          role="alert"
          data-testid="doc-conflict"
        >
          <span className="font-sans text-[14px] text-ink flex-1 min-w-[200px]">
            This document was changed in another tab or window. Which version do you want to keep?
          </span>
          <button
            type="button"
            onClick={() => docs.resolveConflict('stored')}
            className="h-7 px-3 rounded-[6px] border border-rule-strong bg-panel font-sans text-[11px] text-ink hover:border-ink cursor-pointer"
            data-testid="btn-conflict-load"
          >
            Load the other version
          </button>
          <button
            type="button"
            onClick={() => docs.resolveConflict('mine')}
            className="h-7 px-3 rounded-[6px] bg-accent text-on-accent font-sans text-[11px] hover:bg-accent-strong cursor-pointer"
            data-testid="btn-conflict-keep"
          >
            Keep mine
          </button>
        </div>
      )}

      {active && showChapters && projectId && (
        <ChapterGeneratorDrawer
          projectId={projectId}
          onClose={() => setShowChapters(false)}
          onApplyChapter={handleApplyChapter}
        />
      )}

      {active && showFormatting && projectId && (
        <FormattingDrawer
          projectId={projectId}
          content={active.content}
          structure={active.structure}
          activeProfile={activeFormattingProfile}
          onSelectProfile={handleSelectFormattingProfile}
          onClose={() => setShowFormatting(false)}
        />
      )}

      {active && showSubmission && projectId && (
        <SubmissionDialog
          projectId={projectId}
          documentId={active.id}
          title={active.title}
          rules={
            activeFormattingProfile?.status === 'confirmed' ? activeFormattingProfile.rules : null
          }
          formattingProfileId={
            activeFormattingProfile?.status === 'confirmed' ? activeFormattingProfile.id : null
          }
          prepare={async () => {
            await docs.flush();
            return docs.current();
          }}
          onClose={() => setShowSubmission(false)}
        />
      )}

      {active && showHistory && projectId && (
        <VersionHistoryPanel
          projectId={projectId}
          documentId={active.id}
          canRestore={!readOnly}
          onRestore={docs.restoreVersion}
          onClose={() => setShowHistory(false)}
        />
      )}

      {chapterDiff && (
        <SectionDiffModal
          preview={chapterDiff.preview}
          onAccept={handleAcceptChapterDiff}
          onCancel={() => setChapterDiff(null)}
        />
      )}

      <div className="flex-1 min-h-0">
        {active ? (
          <Suspense fallback={<div className="p-8 font-sans text-[11px] text-muted">Opening the editor…</div>}>
            <DocumentEditor
              key={`${active.id}:${active.version}`}
              documentId={active.id}
              {...(projectId ? { projectId } : {})}
              initialContent={active.content}
              structure={active.structure}
              onChange={docs.changeContent}
              onChangeStructure={docs.changeStructure}
              onReplaceDocument={docs.replaceContentAndStructure}
              showOutline={showOutline}
              readOnly={readOnly}
              canComment={canComment}
              isOwner={isOwner}
            />
          </Suspense>
        ) : readOnly ? (
          <p className="p-8 font-sans text-[14px] text-muted">
            Choose a document from the sidebar to read it.
          </p>
        ) : (
          <StartPage
            documents={docs.documents}
            isOpening={docs.isOpening}
            onOpen={(id) => void docs.open(id)}
            onCreate={(title, content, structure) =>
              void docs.create({
                ...(title ? { title } : {}),
                content,
                ...(structure ? { structure } : {}),
              })
            }
            selectedIdeaTitle={selectedIdeaTitle}
            onDraftFromSelected={onDraftFromSelected}
            selectedCount={selectedCount}
            onDraftFromSelection={onDraftFromSelection}
            onDraftWithAiFromSelection={onDraftWithAiFromSelection}
            onDraftWithAiFromSelected={onDraftWithAiFromSelected}
            isDraftingWithAi={isDraftingWithAi}
          />
        )}
      </div>
    </section>
  );
}

export function StartPage({
  documents,
  isOpening,
  onOpen,
  onCreate,
  selectedIdeaTitle,
  onDraftFromSelected,
  selectedCount,
  onDraftFromSelection,
  onDraftWithAiFromSelection,
  onDraftWithAiFromSelected,
  isDraftingWithAi,
}: {
  readonly documents: readonly DocumentSummary[];
  readonly isOpening: boolean;
  readonly onOpen: (id: string) => void;
  readonly onCreate: (
    title: string | null,
    content: ReturnType<(typeof DOCUMENT_TEMPLATES)[number]['content']>,
    structure?: DocumentStructure,
  ) => void;
  readonly selectedIdeaTitle: string | null;
  readonly onDraftFromSelected: () => void;
  readonly selectedCount: number;
  readonly onDraftFromSelection: (() => void) | undefined;
  readonly onDraftWithAiFromSelection: (() => void) | undefined;
  readonly onDraftWithAiFromSelected: (() => void) | undefined;
  readonly isDraftingWithAi: boolean;
}): JSX.Element {
  return (
    <div className="h-full overflow-y-auto" data-testid="doc-start">
      <div className="max-w-[680px] mx-auto px-6 py-10 flex flex-col gap-8">
        <div className="flex flex-col gap-2">
          <h2 className="m-0 font-sans text-[28px] font-normal text-ink-strong">Write up your research</h2>
          <p className="m-0 font-sans text-[15px] leading-[23px] text-ink-read">
            Documents live next to your canvas. Type @ to link an idea or source, drag a card in to embed it, and
            select text to turn it into a new idea.
          </p>
          {documents.length === 0 && selectedIdeaTitle === null && selectedCount <= 1 && (
            <p className="m-0 font-sans text-[13px] leading-[20px] text-ink-3" data-testid="doc-start-empty-hint">
              No documents yet. Pick a template below to create your first one, or select an idea on the canvas to
              draft from it.
            </p>
          )}
          <LearnLink testId="doc-start-learn" className="self-start">
            New to writing in Root? See how it works
          </LearnLink>
        </div>

        {selectedIdeaTitle !== null && (
          <button
            type="button"
            onClick={onDraftFromSelected}
            className="text-left p-4 rounded-[8px] border border-accent/50 bg-panel hover:bg-subtle transition-colors cursor-pointer"
            data-testid="btn-start-draft-from-selected"
          >
            <span className="block font-sans text-[12px] font-medium text-accent">Draft from the canvas</span>
            <span className="block mt-1 font-sans text-[16px] text-ink-strong">
              Outline a document from “{selectedIdeaTitle || 'Untitled idea'}” and the ideas below it
            </span>
          </button>
        )}

        {selectedCount > 1 && onDraftFromSelection && (
          <button
            type="button"
            onClick={onDraftFromSelection}
            className="text-left p-4 rounded-[8px] border border-accent/50 bg-panel hover:bg-subtle transition-colors cursor-pointer"
            data-testid="btn-start-draft-from-selection"
          >
            <span className="block font-sans text-[12px] font-medium text-accent">
              Draft from {selectedCount} selected objects
            </span>
            <span className="block mt-1 font-sans text-[16px] text-ink-strong">
              One section per card, grouped by type, linked to the canvas so edits there flag these sections
            </span>
          </button>
        )}

        {selectedCount > 1 && onDraftWithAiFromSelection && (
          <button
            type="button"
            onClick={onDraftWithAiFromSelection}
            disabled={isDraftingWithAi}
            className="text-left p-4 rounded-[8px] border border-rule-2 bg-panel hover:border-accent hover:bg-subtle transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-70"
            data-testid="btn-start-draft-selection-with-ai"
          >
            <span className="block font-sans text-[12px] font-medium text-accent">
              {isDraftingWithAi ? 'Drafting…' : `✦ Draft with AI (${selectedCount} selected)`}
            </span>
            <span className="block mt-1 font-sans text-[16px] text-ink-strong">
              Have AI write a first draft across your {selectedCount} selected objects, citing each object
            </span>
          </button>
        )}

        {selectedIdeaTitle !== null && onDraftWithAiFromSelected && (
          <button
            type="button"
            onClick={onDraftWithAiFromSelected}
            disabled={isDraftingWithAi}
            className="text-left p-4 rounded-[8px] border border-rule-2 bg-panel hover:border-accent hover:bg-subtle transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-70"
            data-testid="btn-start-draft-with-ai"
          >
            <span className="block font-sans text-[12px] font-medium text-accent">
              {isDraftingWithAi ? 'Drafting…' : '✦ Draft with AI'}
            </span>
            <span className="block mt-1 font-sans text-[16px] text-ink-strong">
              Have AI write a first draft from “{selectedIdeaTitle || 'Untitled idea'}”, citing each idea
            </span>
          </button>
        )}

        <div className="flex flex-col gap-3">
          <span className="font-sans text-[12px] font-medium text-muted">Choose a starting point</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {DOCUMENT_TEMPLATES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  const built = t.build();
                  onCreate(t.id === 'blank' ? null : t.name, built.content, built.structure);
                }}
                className="text-left p-3 rounded-[8px] border border-rule bg-panel hover:border-rule-strong hover:bg-subtle transition-colors cursor-pointer"
                data-testid={`doc-template-${t.id}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="block font-sans text-[15px] text-ink-strong">{t.name}</span>
                  {t.academic && (
                    <span className="font-sans text-[11px] px-1.5 py-0.5 rounded-[6px] bg-subtle text-accent shrink-0">
                      Structured
                    </span>
                  )}
                </div>
                <span className="block mt-0.5 font-sans text-[13px] leading-[18px] text-ink-3">{t.description}</span>
              </button>
            ))}
          </div>
        </div>

        {documents.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="font-sans text-[12px] font-medium text-muted">Continue writing</span>
            <ul className="m-0 p-0 list-none flex flex-col border-t border-rule">
              {documents.map((d) => (
                <li key={d.id} className="border-b border-rule">
                  <button
                    type="button"
                    disabled={isOpening}
                    onClick={() => onOpen(d.id)}
                    className="w-full text-left flex items-baseline gap-3 py-2.5 px-1 hover:bg-sunken transition-colors cursor-pointer disabled:cursor-wait"
                    data-testid={`doc-start-open-${d.id}`}
                  >
                    <span className="flex-1 min-w-0 truncate font-sans text-[16px] text-ink-strong">
                      {d.title || 'Untitled document'}
                    </span>
                    <span className="font-sans text-[11px] text-muted shrink-0">
                      {d.wordCount} words · {formatUpdated(d.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
