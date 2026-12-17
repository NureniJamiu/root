/**
 * `ChapterGeneratorDrawer` — inspect grounded stage subgraphs, Evidence Library
 * sources, and deterministic warnings, then render individual chapters into the
 * open academic document (either deterministically or with AI).
 */

import { useMemo, useState } from 'react';

import { aiApi, AiRequestError } from '../ai/api';
import { showError, showLoading, showSuccess } from '../app/Toasts';
import { aiConfigActions, useAiEnabled, useAiFeature } from '../ai';
import { useCanvasStore } from '../data';
import {
  CHAPTER_SLOTS,
  CHAPTER_SLOT_META,
  assembleChapterContext,
} from '../lib/ai/chapter-context';
import type { ChapterLibraryEntry, ChapterSlot } from '../lib/ai/chapter-context';
import { toPromptCanvas } from '../lib/ai/project-content';
import type { PublicationMetadataInput } from '../lib/citation';
import { useLibraryStore } from '../library';
import { emitSaveError } from '../persistence';

import type { DraftLibrarySource } from './aiDraft';
import {
  buildAiChapterPayload,
  buildDeterministicChapterPayload,
} from './chapterInsertion';
import type { ChapterBuildPayload } from './chapterInsertion';

export interface ChapterGeneratorDrawerProps {
  readonly projectId: string;
  readonly onClose: () => void;
  readonly onApplyChapter: (payload: ChapterBuildPayload) => void;
}

type ReviewStyle = 'narrative' | 'systematic' | 'scoping' | 'integrative';

export function ChapterGeneratorDrawer({
  projectId,
  onClose,
  onApplyChapter,
}: ChapterGeneratorDrawerProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const libEntries = useLibraryStore((s) => s.entries);
  const inclusions = useLibraryStore((s) => (projectId ? s.inclusionsByProject[projectId] : undefined));
  const aiEnabled = useAiEnabled();
  const draftAllowed = useAiFeature('ai.draft');

  const [busySlot, setBusySlot] = useState<ChapterSlot | null>(null);
  const [reviewStyle, setReviewStyle] = useState<ReviewStyle>('narrative');
  const [guidance, setGuidance] = useState('');

  const { acceptedEntries, libraryById } = useMemo(() => {
    const acceptedIds = new Set<string>();
    for (const inc of inclusions ?? []) {
      if (inc.status === 'accepted') acceptedIds.add(inc.entryId);
    }
    const entries: ChapterLibraryEntry[] = [];
    const byId = new Map<string, DraftLibrarySource>();
    for (const e of libEntries) {
      if (inclusions && !acceptedIds.has(e.id)) continue;
      const meta = e.metadata as PublicationMetadataInput;
      const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : 'Untitled source';
      const authors = Array.isArray(meta.authors)
        ? meta.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '')
        : [];
      const year = typeof meta.year === 'number' || typeof meta.year === 'string' ? meta.year : null;
      entries.push({
        id: e.id,
        title,
        ...(authors.length > 0 ? { authors } : {}),
        year,
      });
      byId.set(e.id, { id: e.id, metadata: meta });
    }
    return { acceptedEntries: entries, libraryById: byId };
  }, [inclusions, libEntries]);

  const promptCanvas = useMemo(() => toPromptCanvas(canvas), [canvas]);

  const contextsBySlot = useMemo(() => {
    const out = {} as Record<ChapterSlot, ReturnType<typeof assembleChapterContext>>;
    for (const slot of CHAPTER_SLOTS) {
      out[slot] = assembleChapterContext({
        slot,
        canvas: promptCanvas,
        libraryEntries: acceptedEntries,
        reviewStyle,
        ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
      });
    }
    return out;
  }, [acceptedEntries, guidance, promptCanvas, reviewStyle]);

  const handleDeterministic = (slot: ChapterSlot): void => {
    const payload = buildDeterministicChapterPayload(
      canvas,
      slot,
      acceptedEntries.map((e) => e.id),
    );
    if (!payload) {
      emitSaveError({ message: contextsBySlot[slot].emptyReason ?? 'Add research cards for this chapter first.' });
      return;
    }
    onApplyChapter(payload);
  };

  const handleGenerateAi = async (slot: ChapterSlot): Promise<void> => {
    if (!projectId || busySlot) return;
    const key = `chapter-generate-${slot}`;
    setBusySlot(slot);
    showLoading(`Drafting ${CHAPTER_SLOT_META[slot].label}…`, { key });
    try {
      const res = await aiApi.draftChapter({
        projectId,
        slot,
        ...(slot === 'literature-review' ? { reviewStyle } : {}),
        ...(guidance.trim() ? { guidance: guidance.trim() } : {}),
      });
      aiConfigActions.setAllowance(res.allowance);
      const payload = buildAiChapterPayload(canvas, libraryById, {
        slot,
        chapter: res.chapter,
        includedNodeIds: res.includedNodeIds,
        includedLibraryEntryIds: res.includedLibraryEntryIds,
        aiModel: res.model.label,
      });
      onApplyChapter(payload);
      showSuccess(`${CHAPTER_SLOT_META[slot].label} drafted.`, { key });
    } catch (err) {
      showError(
        err instanceof AiRequestError ? err.message : 'Chapter generation failed. Try again.',
        {
          key,
          retry: () => {
            void handleGenerateAi(slot);
          },
        },
      );
    } finally {
      setBusySlot(null);
    }
  };

  return (
    <aside
      className="border-b border-rule bg-panel px-4 py-3 max-h-[54vh] overflow-y-auto shrink-0"
      aria-label="Generate chapters from project"
      data-testid="chapter-generator-drawer"
    >
      <div className="flex items-center justify-between gap-3 pb-2 border-b border-rule">
        <div>
          <span className="block font-sans text-[11px] uppercase tracking-[0.08em] text-accent">
            Chapters from Research Graph
          </span>
          <h3 className="m-0 font-sans text-[17px] font-medium text-ink-strong">
            Render verified project stages into document chapters
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="h-7 px-2 rounded-[6px] font-sans text-[11px] text-muted hover:text-ink-strong hover:bg-sunken cursor-pointer"
          data-testid="btn-close-chapter-drawer"
        >
          Close
        </button>
      </div>

      <div className="mt-2.5 mb-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 font-sans text-[11px] text-muted">
          <span>Lit. Review Type:</span>
          <select
            value={reviewStyle}
            onChange={(e) => setReviewStyle(e.target.value as ReviewStyle)}
            className="h-6 px-1.5 rounded-[6px] border border-rule bg-paper font-sans text-[11px] text-ink"
            data-testid="select-chapter-review-style"
          >
            <option value="narrative">Narrative</option>
            <option value="systematic">Systematic</option>
            <option value="scoping">Scoping</option>
            <option value="integrative">Integrative</option>
          </select>
        </label>
        <input
          type="text"
          value={guidance}
          onChange={(e) => setGuidance(e.target.value)}
          placeholder="Optional chapter focus or tone guidance…"
          maxLength={400}
          className="flex-1 min-w-[200px] h-6 px-2 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink"
          data-testid="input-chapter-guidance"
        />
      </div>

      <ul className="m-0 p-0 list-none flex flex-col gap-2">
        {CHAPTER_SLOTS.map((slot) => {
          const meta = CHAPTER_SLOT_META[slot];
          const ctx = contextsBySlot[slot];
          const nodeCount = ctx.includedNodeIds.length;
          const libCount = ctx.includedLibraryEntryIds.length;
          const canGenerate = !ctx.emptyReason || ctx.empiricalFindingsPending;
          const isBusy = busySlot === slot;

          return (
            <li
              key={slot}
              className="p-2.5 rounded-[6px] border border-rule bg-paper flex flex-col gap-1.5"
              data-testid={`chapter-slot-card-${slot}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-sans text-[15px] font-medium text-ink-strong">{meta.label}</span>
                <span className="font-sans text-[11px] text-muted">
                  {nodeCount} canvas {nodeCount === 1 ? 'object' : 'objects'}
                  {libCount > 0 ? ` · ${libCount} library ${libCount === 1 ? 'source' : 'sources'}` : ''}
                </span>
              </div>
              <p className="m-0 font-sans text-[13px] text-ink-3">{meta.description}</p>

              {ctx.systematicScreeningMissing && (
                <div
                  className="px-2 py-1 rounded-[6px] bg-warning-soft text-warning font-sans text-[12.5px]"
                  data-testid="chapter-systematic-warning"
                >
                  Systematic review selected, but no screening-decision records exist yet. No PRISMA diagram or screening counts will be fabricated.
                </div>
              )}

              {ctx.activeWarnings.length > 0 && (
                <div className="px-2 py-1 rounded-[6px] bg-sunken text-ink-read font-sans text-[11px]">
                  {ctx.activeWarnings.length} active structural {ctx.activeWarnings.length === 1 ? 'gap' : 'gaps'}:{' '}
                  {ctx.activeWarnings[0]}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={!canGenerate || busySlot !== null}
                  onClick={() => handleDeterministic(slot)}
                  className="h-7 px-2.5 rounded-[6px] border border-rule-strong bg-panel font-sans text-[11px] text-ink hover:border-ink disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  data-testid={`btn-outline-chapter-${slot}`}
                >
                  Outline from graph
                </button>
                {aiEnabled && draftAllowed && (
                  <button
                    type="button"
                    disabled={!canGenerate || busySlot !== null}
                    onClick={() => void handleGenerateAi(slot)}
                    className="h-7 px-2.5 rounded-[6px] bg-accent text-on-accent font-sans text-[11px] hover:bg-accent-strong disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                    data-testid={`btn-generate-chapter-ai-${slot}`}
                  >
                    {isBusy ? 'Generating…' : '✦ Generate with AI'}
                  </button>
                )}
                {!canGenerate && ctx.emptyReason && (
                  <span className="font-sans text-[12px] italic text-faint">{ctx.emptyReason}</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
