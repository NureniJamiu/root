/**
 * The source reader: a panel over the canvas where a web page is read
 * without leaving Root. Select a passage and choose "Finding" or "Question"
 * to put it on the canvas as a card, quoted, with the page filled in as its
 * source, so the citation is right from the start.
 *
 * The page is fetched by the server (`/api/reader`) and arrives as plain
 * text blocks, so nothing from the page runs or renders as markup here.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import type { NodeType, Source } from '../data';
import { resolveAnchor } from '../data/anchor';
import type { PassageAnchor } from '../data/anchor';
import { ANCHORED_DIMENSION_IDS } from '../lib/evidence-record';
import type { DimensionId, EvidenceItem } from '../lib/evidence-record';
import type { PaperTextBlock, PaperTextVersion } from '../lib/library-store';
import { readPdfFile, readSource } from '../lib/reader-api';
import type { ReadResult, ReaderPage } from '../lib/reader-api';
import { createEvidenceItem, getEntryText, LibraryRequestError } from '../library/api';
import { useLibraryStore } from '../library/useLibraryStore';
import { today } from '../nodes/SourceFields';
import { Button } from '../ui/Button';

/** Human-readable labels for the eleven fixed Evidence_Record Dimensions. */
export const DIMENSION_LABELS: Readonly<Record<DimensionId, string>> = {
  publication: 'Publication',
  'research-problem': 'Research problem',
  objectives: 'Objectives',
  'theoretical-framework': 'Theoretical framework',
  methodology: 'Methodology',
  'population-sample': 'Population & sample',
  variables: 'Variables',
  'data-collection': 'Data collection',
  findings: 'Findings',
  limitations: 'Limitations',
  recommendations: 'Recommendations',
};

/**
 * Target for Paper_Text mode: renders a Library_Entry's stored Paper_Text
 * version (never a live fetch), optionally scrolling to and highlighting a
 * Passage_Anchor's exact `[start, end)` span (Requirements 10.7–10.9).
 */
export interface PaperTextTarget {
  readonly entryId: string;
  /** Specific Paper_Text version to display; defaults to `anchor?.version` when omitted. */
  readonly version?: number;
  /** Optional Passage_Anchor to scroll to and highlight `[start, end)`. */
  readonly anchor?: PassageAnchor;
  /** Optional title to show in the header (falls back to library store metadata). */
  readonly title?: string;
  /**
   * When true, the reader was opened from a Passage_Prompt to pick a backing
   * passage for a connector (Requirement 10.11).
   */
  readonly pickPassage?: boolean;
}

export interface SourceReaderProps {
  readonly open: boolean;
  /** An address to load when the panel opens (from an idea's "Read source"). */
  readonly initialUrl: string | null;
  readonly onClose: () => void;
  /** Put a passage on the canvas; returns false when it could not be added. */
  readonly onExtract: (type: Extract<NodeType, 'finding' | 'question'>, passage: string, source: Source) => boolean;
  /**
   * When provided, switches the reader into Paper_Text mode for the named
   * Library_Entry and Paper_Text version instead of the web/PDF URL reader.
   */
  readonly paperTextTarget?: PaperTextTarget | null;
  /**
   * Current project id used to check whether the entry has an `accepted`
   * Project_Inclusion (Requirements 13.11, 13.14). Falls back to
   * `useLibraryStore`'s `activeProjectId` when omitted.
   */
  readonly projectId?: string | null;
  /**
   * Called after a manual `stated` Evidence_Item is created from a Paper_Text
   * selection (Requirements 11.10, 13.11).
   */
  readonly onEvidenceItemCreated?: (item: EvidenceItem) => void;
  /**
   * Called when the Researcher chooses "Finding" on a Paper_Text selection for
   * an entry with an `accepted` Project_Inclusion so the canvas can add the
   * `finding` Evidence_Card (and Source_Card / `extracted-from` connector) as
   * one undo step (Requirements 13.11, 13.14).
   */
  readonly onExtractFinding?: (item: EvidenceItem) => void;
  /**
   * Called when the Researcher confirms a passage selection in Paper_Text mode
   * (e.g. from Passage_Prompt, Requirement 10.11).
   */
  readonly onSelectPassage?: (anchor: PassageAnchor) => void;
}

/** The page as a source record, quoting `passage`. */
export function sourceFromPage(page: ReaderPage, passage: string): Source {
  return {
    kind: page.kind,
    ...(page.title && page.title !== 'Pasted text' ? { title: page.title } : {}),
    ...(page.authors.length > 0 ? { authors: [...page.authors] } : {}),
    ...(page.published ? { published: page.published } : {}),
    ...(page.siteName ? { container: page.siteName } : {}),
    ...(page.url ? { url: page.url } : {}),
    ...(page.doi ? { doi: page.doi } : {}),
    accessed: today(),
    quote: passage,
  };
}

/**
 * A page made from pasted text, for sites the reader cannot open. The
 * address (if any) still becomes the source's link; details can be filled
 * in on the card afterwards.
 */
export function pageFromPaste(text: string, address: string): ReaderPage {
  let url = '';
  let host = '';
  try {
    const parsed = new URL(/^[a-z]+:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
    if (address.trim() && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      url = parsed.href;
      host = parsed.hostname.replace(/^www\./, '');
    }
  } catch {
    /* no usable address: the source keeps the quote only */
  }
  const blocks = text
    .split(/\n\s*\n|\r?\n/)
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((t) => ({ kind: 'paragraph' as const, text: t }));
  return { url, title: host || 'Pasted text', authors: [], published: null, siteName: host || null, doi: null, kind: 'web', blocks };
}

/** Half the width of the floating "Extract as" actions, so they stay inside the reader. */
const ACTIONS_HALF_WIDTH = 124;

interface Selected {
  readonly text: string;
  /** Where to float the actions, inside the scrolling body. */
  readonly top: number;
  readonly left: number;
  /** Exact Passage_Anchor when selecting inside Paper_Text mode. */
  readonly anchor?: PassageAnchor;
}

interface PaperTextPageGroup {
  readonly page: number;
  readonly blocks: readonly { readonly block: PaperTextBlock; readonly index: number }[];
}

function groupBlocksByPage(blocks: readonly PaperTextBlock[]): PaperTextPageGroup[] {
  const groups: { page: number; blocks: { block: PaperTextBlock; index: number }[] }[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    const last = groups[groups.length - 1];
    if (last && last.page === block.page) {
      last.blocks.push({ block, index });
    } else {
      groups.push({ page: block.page, blocks: [{ block, index }] });
    }
  }
  return groups;
}

function findEnclosingBlock(node: Node, container: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== container) {
    if (cur instanceof HTMLElement && cur.hasAttribute('data-paper-block-index')) {
      return cur;
    }
    cur = cur.parentNode;
  }
  return null;
}

function offsetInsideBlock(blockEl: HTMLElement, node: Node, offset: number): number {
  const prefix = document.createRange();
  prefix.setStart(blockEl, 0);
  prefix.setEnd(node, offset);
  return prefix.toString().length;
}

/**
 * Compute an exact `PassageAnchor` for a DOM `Range` inside the rendered
 * Paper_Text container, guaranteed to satisfy `resolveAnchor` against
 * `paperText` (Requirements 10.5, 10.11, 11.10, 13.11).
 */
export function anchorFromPaperTextRange(
  range: Range,
  container: HTMLElement,
  paperText: PaperTextVersion,
): PassageAnchor | null {
  if (range.collapsed || !range.intersectsNode(container)) return null;

  const blockEls = Array.from(container.querySelectorAll<HTMLElement>('[data-paper-block-index]'));
  if (blockEls.length === 0) return null;

  const intersecting = blockEls.filter((el) => range.intersectsNode(el));
  if (intersecting.length === 0) return null;

  const startEl = findEnclosingBlock(range.startContainer, container);
  const endEl = findEnclosingBlock(range.endContainer, container);

  let start: number;
  if (startEl) {
    const blockStart = Number(startEl.dataset.paperBlockStart);
    const blockEnd = Number(startEl.dataset.paperBlockEnd);
    const local = offsetInsideBlock(startEl, range.startContainer, range.startOffset);
    start = Math.min(blockStart + local, blockEnd);
  } else {
    start = Number(intersecting[0]!.dataset.paperBlockStart);
  }

  let end: number;
  if (endEl) {
    const blockStart = Number(endEl.dataset.paperBlockStart);
    const blockEnd = Number(endEl.dataset.paperBlockEnd);
    const local = offsetInsideBlock(endEl, range.endContainer, range.endOffset);
    end = Math.min(blockStart + local, blockEnd);
  } else {
    end = Number(intersecting[intersecting.length - 1]!.dataset.paperBlockEnd);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || end > paperText.length || start >= end) return null;

  const quote = paperText.fullText.slice(start, end);
  if (quote.trim().length === 0) return null;

  const containerBlock = paperText.blocks.find((b) => b.start <= start && start < b.end);
  if (!containerBlock) return null;

  const anchor: PassageAnchor = {
    libraryEntryId: paperText.entryId,
    version: paperText.version,
    page: containerBlock.page,
    start,
    end,
    quote,
  };
  return resolveAnchor(paperText, anchor).resolved ? anchor : null;
}

function renderPaperBlockContent(
  fullText: string,
  block: PaperTextBlock,
  highlightRange: { readonly start: number; readonly end: number } | null,
): JSX.Element | string {
  const blockText = fullText.slice(block.start, block.end);
  if (!highlightRange) return blockText;

  const overlapStart = Math.max(highlightRange.start, block.start);
  const overlapEnd = Math.min(highlightRange.end, block.end);
  if (overlapStart >= overlapEnd) return blockText;

  const before = fullText.slice(block.start, overlapStart);
  const highlighted = fullText.slice(overlapStart, overlapEnd);
  const after = fullText.slice(overlapEnd, block.end);

  return (
    <>
      {before}
      <mark
        className="bg-amber-200/80 text-ink-strong rounded-[2px] px-0.5"
        data-testid="paper-text-anchor-highlight"
        data-anchor-start={overlapStart}
        data-anchor-end={overlapEnd}
      >
        {highlighted}
      </mark>
      {after}
    </>
  );
}

export function SourceReader({
  open,
  initialUrl,
  onClose,
  onExtract,
  paperTextTarget = null,
  projectId,
  onEvidenceItemCreated,
  onExtractFinding,
  onSelectPassage,
}: SourceReaderProps): JSX.Element {
  const isPaperTextMode = paperTextTarget !== null;

  // Web / PDF reader state
  const [address, setAddress] = useState('');
  const [page, setPage] = useState<ReaderPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [extracted, setExtracted] = useState(0);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState('');

  // Paper_Text mode state
  const [paperText, setPaperText] = useState<PaperTextVersion | null>(null);
  const [paperLoading, setPaperLoading] = useState(false);
  const [paperUnavailable, setPaperUnavailable] = useState(false);
  const [paperError, setPaperError] = useState<string | null>(null);
  const [extractingItem, setExtractingItem] = useState(false);
  const [dimensionMenuOpen, setDimensionMenuOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const pointerDownRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const paperAbortRef = useRef<AbortController | null>(null);
  const paperTextRef = useRef<PaperTextVersion | null>(null);
  const isPaperTextModeRef = useRef(isPaperTextMode);
  paperTextRef.current = paperText;
  isPaperTextModeRef.current = isPaperTextMode;

  // Library store lookups for title & accepted inclusion status (Req 13.10, 13.11, 13.14)
  const storeActiveProjectId = useLibraryStore((s) => s.activeProjectId);
  const resolvedProjectId = projectId !== undefined ? projectId : storeActiveProjectId;
  const projectInclusions = useLibraryStore((s) =>
    resolvedProjectId ? s.inclusionsByProject[resolvedProjectId] : undefined,
  );
  const libraryEntrySummary = useLibraryStore((s) =>
    paperTextTarget ? s.entries.find((e) => e.id === paperTextTarget.entryId) : undefined,
  );
  const hasAcceptedInclusion = Boolean(
    paperTextTarget &&
      projectInclusions?.some((inc) => inc.entryId === paperTextTarget.entryId && inc.status === 'accepted'),
  );

  const load = useCallback(async (url: string) => {
    const target = url.trim();
    if (!target) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    setSelected(null);
    const result = await readSource(/^[a-z]+:\/\//i.test(target) ? target : `https://${target}`, controller.signal);
    if (controller.signal.aborted) return;
    show(result);
  }, []);

  const show = (result: ReadResult): void => {
    setLoading(false);
    if (result.ok) {
      setPage(result.page);
      setAddress(result.page.url);
      setExtracted(0);
      setPasting(false);
      bodyRef.current?.scrollTo({ top: 0 });
    } else if (result.message) {
      setError(result.message);
    }
  };

  /** A PDF from the person's computer, read in the browser. */
  const openFile = async (file: File): Promise<void> => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(true);
    setError(null);
    setSelected(null);
    show(await readPdfFile(file));
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Opening on an idea's source loads it straight away (web/PDF mode only).
  useEffect(() => {
    if (open && !isPaperTextMode && initialUrl && initialUrl !== page?.url) {
      setAddress(initialUrl);
      void load(initialUrl);
    }
    // Only when asked to open somewhere new, not on every page change.
  }, [open, isPaperTextMode, initialUrl]);

  // Paper_Text mode: fetch the exact stored Paper_Text version named by the target/anchor (Req 10.7–10.9).
  const targetEntryId = paperTextTarget?.entryId ?? null;
  const targetVersion = paperTextTarget?.version ?? paperTextTarget?.anchor?.version;
  useEffect(() => {
    paperAbortRef.current?.abort();
    paperAbortRef.current = null;
    if (!open || !targetEntryId) {
      if (!targetEntryId) {
        setPaperText(null);
        setPaperUnavailable(false);
        setPaperError(null);
        setPaperLoading(false);
      }
      return;
    }

    const controller = new AbortController();
    paperAbortRef.current = controller;
    setPaperLoading(true);
    setPaperUnavailable(false);
    setPaperError(null);
    setPaperText(null);
    setSelected(null);
    setDimensionMenuOpen(false);
    setStatusMessage(null);

    void getEntryText(targetEntryId, targetVersion, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return;
        if (!loaded) {
          setPaperUnavailable(true);
        } else {
          setPaperText(loaded);
        }
        setPaperLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof LibraryRequestError && err.code === 'aborted') return;
        if (err instanceof LibraryRequestError && (err.status === 404 || err.code === 'not_found')) {
          setPaperUnavailable(true);
        } else {
          setPaperError(err instanceof Error ? err.message : 'Failed to load paper text.');
        }
        setPaperLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [open, targetEntryId, targetVersion]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      paperAbortRef.current?.abort();
    },
    [],
  );

  // Anchor resolution & highlight range for Paper_Text mode (Req 10.7).
  const targetAnchor = paperTextTarget?.anchor ?? null;
  const anchorResolution = useMemo(
    () => (paperText && targetAnchor ? resolveAnchor(paperText, targetAnchor) : null),
    [paperText, targetAnchor],
  );
  const highlightRange = useMemo(() => {
    if (!paperText || !targetAnchor) return null;
    if (targetAnchor.version !== paperText.version) return null;
    if (targetAnchor.start < 0 || targetAnchor.start >= targetAnchor.end || targetAnchor.end > paperText.length) {
      return null;
    }
    return { start: targetAnchor.start, end: targetAnchor.end };
  }, [paperText, targetAnchor]);

  const paperPages = useMemo(() => (paperText ? groupBlocksByPage(paperText.blocks) : []), [paperText]);

  // Scroll to the anchored page / highlight when Paper_Text loads or the anchor changes (Req 10.7).
  useEffect(() => {
    if (!open || !paperText || !targetAnchor) return;
    const container = textRef.current;
    if (!container) return;
    const markEl = container.querySelector<HTMLElement>('[data-testid="paper-text-anchor-highlight"]');
    const pageEl = container.querySelector<HTMLElement>(`[data-paper-page="${targetAnchor.page}"]`);
    const scrollTarget = markEl ?? pageEl;
    if (scrollTarget && typeof scrollTarget.scrollIntoView === 'function') {
      scrollTarget.scrollIntoView({ block: 'center' });
    }
  }, [open, paperText, targetAnchor?.page, targetAnchor?.start, targetAnchor?.end]);

  /**
   * Track a selection made inside the page text or Paper_Text blocks.
   * A triple-click selects a whole paragraph and may end the selection in
   * whatever follows the text, so the selection is trimmed to the text container
   * rather than rejected.
   */
  const onSelectionEnd = useCallback((): void => {
    const sel = window.getSelection();
    const body = bodyRef.current;
    const pageText = textRef.current;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !body || !pageText) {
      setSelected(null);
      setDimensionMenuOpen(false);
      return;
    }
    const range = sel.getRangeAt(0).cloneRange();
    const bounds = document.createRange();
    bounds.selectNodeContents(pageText);
    if (!range.intersectsNode(pageText)) {
      setSelected(null);
      setDimensionMenuOpen(false);
      return;
    }
    if (range.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) range.setStart(bounds.startContainer, bounds.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) range.setEnd(bounds.endContainer, bounds.endOffset);

    if (isPaperTextModeRef.current) {
      const currentPaperText = paperTextRef.current;
      if (!currentPaperText) {
        setSelected(null);
        setDimensionMenuOpen(false);
        return;
      }
      const anchor = anchorFromPaperTextRange(range, pageText, currentPaperText);
      if (!anchor) {
        setSelected(null);
        setDimensionMenuOpen(false);
        return;
      }
      const rect =
        typeof range.getBoundingClientRect === 'function'
          ? range.getBoundingClientRect()
          : { top: 0, left: 0, width: 0 };
      const box = body.getBoundingClientRect();
      setSelected({
        text: anchor.quote,
        top: rect.top - box.top + body.scrollTop - 38,
        left: Math.min(Math.max(rect.left - box.left + rect.width / 2, ACTIONS_HALF_WIDTH), Math.max(ACTIONS_HALF_WIDTH, box.width - ACTIONS_HALF_WIDTH)),
        anchor,
      });
      return;
    }

    const text = range.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 3) {
      setSelected(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const box = body.getBoundingClientRect();
    setSelected({
      text,
      top: rect.top - box.top + body.scrollTop - 38,
      left: Math.min(Math.max(rect.left - box.left + rect.width / 2, ACTIONS_HALF_WIDTH), box.width - ACTIONS_HALF_WIDTH),
    });
  }, []);

  // Follow the selection as it settles (a multi-click can finish after the last
  // mouseup), but not while a drag is still extending it.
  useEffect(() => {
    const onChange = (): void => {
      if (!pointerDownRef.current) onSelectionEnd();
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, [onSelectionEnd]);

  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    void load(address);
  };

  const extract = (type: 'finding' | 'question'): void => {
    if (!page || !selected) return;
    if (onExtract(type, selected.text, sourceFromPage(page, selected.text))) {
      setExtracted((n) => n + 1);
      window.getSelection()?.removeAllRanges();
      setSelected(null);
    }
  };

  /** Create a manual `stated` Evidence_Item in the chosen Dimension (Req 11.10). */
  const extractToDimension = async (dimensionId: DimensionId): Promise<void> => {
    if (!paperText || !selected?.anchor || extractingItem) return;
    setExtractingItem(true);
    setPaperError(null);
    try {
      const created = await createEvidenceItem(paperText.entryId, {
        dimensionId,
        text: selected.anchor.quote,
        anchor: selected.anchor,
      });
      onEvidenceItemCreated?.(created);
      setExtracted((n) => n + 1);
      setStatusMessage(`Added to ${DIMENSION_LABELS[dimensionId]}.`);
      window.getSelection()?.removeAllRanges();
      setSelected(null);
      setDimensionMenuOpen(false);
    } catch (err: unknown) {
      setPaperError(err instanceof Error ? err.message : 'The evidence item was not saved.');
    } finally {
      setExtractingItem(false);
    }
  };

  /**
   * Create a manual `findings` Evidence_Item and add the `finding` Evidence_Card
   * on the canvas for an entry with an `accepted` inclusion (Req 13.11, 13.14).
   */
  const extractPaperFinding = async (): Promise<void> => {
    if (!paperText || !selected?.anchor || extractingItem || !hasAcceptedInclusion) return;
    setExtractingItem(true);
    setPaperError(null);
    try {
      const created = await createEvidenceItem(paperText.entryId, {
        dimensionId: 'findings',
        text: selected.anchor.quote,
        anchor: selected.anchor,
      });
      onEvidenceItemCreated?.(created);
      onExtractFinding?.(created);
      setExtracted((n) => n + 1);
      setStatusMessage('Added finding to library and canvas.');
      window.getSelection()?.removeAllRanges();
      setSelected(null);
      setDimensionMenuOpen(false);
    } catch (err: unknown) {
      setPaperError(err instanceof Error ? err.message : 'The evidence item was not saved.');
    } finally {
      setExtractingItem(false);
    }
  };

  /** Confirm passage selection for Passage_Prompt (Req 10.11). */
  const confirmSelectPassage = (): void => {
    if (!selected?.anchor || !onSelectPassage) return;
    onSelectPassage(selected.anchor);
    window.getSelection()?.removeAllRanges();
    setSelected(null);
    setDimensionMenuOpen(false);
    setStatusMessage(`Selected passage on page ${selected.anchor.page}.`);
  };

  const entryTitle =
    typeof libraryEntrySummary?.metadata.title === 'string' && libraryEntrySummary.metadata.title.trim()
      ? libraryEntrySummary.metadata.title
      : null;
  const paperTitle = paperTextTarget?.title ?? entryTitle ?? 'Stored paper text';

  const meta = page
    ? [page.authors.slice(0, 3).join(', ') + (page.authors.length > 3 ? ' et al.' : ''), page.siteName, page.published]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <aside
      className={`absolute top-0 right-0 bottom-0 z-[45] w-[460px] max-w-full bg-panel border-l border-rule-strong flex flex-col ${
        open ? '' : 'hidden'
      }`}
      style={{ boxShadow: '-10px 0 28px rgb(var(--shadow) / 0.10)' }}
      aria-label="Source reader"
      aria-hidden={!open}
      data-testid="source-reader"
      data-dragging={dragging ? 'true' : 'false'}
      onDragOver={(e) => {
        if (isPaperTextMode || ![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (isPaperTextMode) return;
        const file = e.dataTransfer.files[0];
        if (!file) return;
        e.preventDefault();
        setDragging(false);
        void openFile(file);
      }}
    >
      {dragging && (
        <div className="absolute inset-0 z-20 m-3 flex items-center justify-center border-2 border-dashed border-topic bg-panel/90 rounded-[4px] pointer-events-none">
          <span className="font-serif text-[16px] text-ink-strong">Drop a PDF to read it</span>
        </div>
      )}
      <div className="flex items-center gap-2 px-3 h-11 border-b border-rule shrink-0">
        <span className="flex-1 font-mono text-[11px] font-medium tracking-[0.04em] uppercase text-ink">
          {isPaperTextMode ? 'Paper text' : 'Reader'}
          {isPaperTextMode && paperText && (
            <span className="ml-2 text-muted font-normal" data-testid="paper-text-version">
              v{paperText.version}
            </span>
          )}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close reader" data-testid="source-reader-close">
          Close
        </Button>
      </div>

      {!isPaperTextMode && (
        <form onSubmit={onSubmit} className="flex gap-2 px-3 py-2.5 border-b border-rule shrink-0">
          <input
            type="text"
            inputMode="url"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Address of an article, page or PDF"
            aria-label="Page address"
            className="flex-1 min-w-0 h-8 px-2.5 bg-panel text-ink border border-rule-strong rounded-[2px] font-mono text-[11.5px] outline-none placeholder:text-faint focus:border-topic"
            data-testid="source-reader-url"
          />
          <Button size="sm" variant="cobalt" type="submit" disabled={loading || !address.trim()} data-testid="source-reader-go">
            {loading ? 'Reading…' : 'Read'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            type="button"
            disabled={loading}
            onClick={() => fileRef.current?.click()}
            title="Open a PDF from your computer (or drop one here)"
            data-testid="source-reader-open-pdf"
          >
            PDF…
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void openFile(file);
            }}
            data-testid="source-reader-file"
          />
        </form>
      )}

      {isPaperTextMode && paperTextTarget?.pickPassage && (
        <div
          className="px-4 py-2 border-b border-rule bg-topic/10 font-mono text-[10.5px] text-ink shrink-0"
          data-testid="paper-text-pick-banner"
        >
          Select a passage in the paper text to anchor the connector.
        </div>
      )}

      <div
        ref={bodyRef}
        className="relative flex-1 min-h-0 overflow-y-auto px-6 py-5"
        onMouseDown={() => {
          pointerDownRef.current = true;
        }}
        onMouseUp={() => {
          pointerDownRef.current = false;
          onSelectionEnd();
        }}
        onKeyUp={onSelectionEnd}
      >
        {isPaperTextMode ? (
          <>
            {paperLoading && (
              <p className="m-0 font-mono text-[11px] text-muted" data-testid="paper-text-loading">
                Loading paper text…
              </p>
            )}

            {paperUnavailable && (
              <div
                className="flex flex-col gap-3 px-3.5 py-3 bg-danger-soft text-danger rounded-[2px]"
                role="alert"
                data-testid="paper-text-unavailable"
              >
                <p className="m-0 font-serif text-[13.5px] leading-[20px]">
                  This source passage is no longer available — the library entry or paper text version no longer exists.
                </p>
                {targetAnchor?.quote && (
                  <blockquote
                    className="m-0 pl-3 border-l-2 border-danger/50 font-serif text-[14px] leading-[22px] italic text-ink-strong"
                    data-testid="paper-text-unavailable-quote"
                  >
                    {targetAnchor.quote}
                  </blockquote>
                )}
              </div>
            )}

            {paperError && !paperUnavailable && (
              <div className="flex flex-col gap-2 mb-4 px-3 py-2 bg-danger-soft text-danger font-serif text-[13px] rounded-[2px]" role="alert" data-testid="paper-text-error">
                <p className="m-0">{paperError}</p>
                {targetAnchor?.quote && !paperText && (
                  <blockquote
                    className="m-0 pl-3 border-l-2 border-danger/50 italic text-ink-strong"
                    data-testid="paper-text-unavailable-quote"
                  >
                    {targetAnchor.quote}
                  </blockquote>
                )}
              </div>
            )}

            {paperText && (
              <article data-testid="paper-text-article" data-paper-version={paperText.version}>
                <h2 className="m-0 font-serif text-[23px] leading-[1.25] font-medium text-ink-strong" data-testid="source-reader-title">
                  {paperTitle}
                </h2>
                <p className="m-0 mt-1.5 font-mono text-[10px] text-muted" data-testid="paper-text-meta">
                  {`Version ${paperText.version} · ${paperText.pageCount} ${paperText.pageCount === 1 ? 'page' : 'pages'}`}
                </p>

                {anchorResolution && !anchorResolution.resolved && targetAnchor && (
                  <div
                    className="mt-3 px-3 py-2 bg-danger-soft text-danger rounded-[2px] font-serif text-[12.5px]"
                    role="alert"
                    data-testid="paper-text-anchor-mismatch"
                  >
                    <p className="m-0">The stored passage does not match the paper text.</p>
                    <blockquote className="m-0 mt-1.5 pl-2.5 border-l-2 border-danger/40 italic text-ink-strong">
                      {targetAnchor.quote}
                    </blockquote>
                  </div>
                )}

                <div
                  ref={textRef}
                  className="mt-5 flex flex-col gap-4 font-serif text-[15px] leading-[25px] text-ink select-text"
                  data-testid="paper-text-body"
                >
                  {paperPages.map((pageGroup) => (
                    <section
                      key={pageGroup.page}
                      data-paper-page={pageGroup.page}
                      data-testid={`paper-text-page-${pageGroup.page}`}
                      className="flex flex-col gap-3.5"
                    >
                      <div
                        className="flex items-center gap-2 mt-2 font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint select-none"
                        aria-label={`Page ${pageGroup.page}`}
                      >
                        <span className="h-px flex-1 bg-rule" />
                        {`Page ${pageGroup.page}`}
                        <span className="h-px flex-1 bg-rule" />
                      </div>
                      {pageGroup.blocks.map(({ block, index }) => {
                        const content = renderPaperBlockContent(paperText.fullText, block, highlightRange);
                        const dataProps = {
                          'data-paper-block-index': index,
                          'data-paper-block-start': block.start,
                          'data-paper-block-end': block.end,
                          'data-paper-block-page': block.page,
                        };
                        if (block.kind === 'heading') {
                          return (
                            <h3 key={index} {...dataProps} className="m-0 mt-2 font-serif text-[17px] font-medium text-ink-strong">
                              {content}
                            </h3>
                          );
                        }
                        if (block.kind === 'quote') {
                          return (
                            <blockquote key={index} {...dataProps} className="m-0 pl-3 border-l-2 border-rule-strong italic text-ink-read">
                              {content}
                            </blockquote>
                          );
                        }
                        return (
                          <p
                            key={index}
                            {...dataProps}
                            className={`m-0 ${block.kind === 'item' ? 'pl-4 relative before:content-["•"] before:absolute before:left-0 before:text-muted' : ''}`}
                          >
                            {content}
                          </p>
                        );
                      })}
                    </section>
                  ))}
                </div>
              </article>
            )}
          </>
        ) : (
          <>
            {error && (
              <p className="m-0 mb-4 px-3 py-2 bg-danger-soft text-danger font-serif text-[13px] rounded-[2px]" role="alert" data-testid="source-reader-error">
                {error}
              </p>
            )}

            {pasting && (
              <div className="flex flex-col gap-2 mb-5" data-testid="source-reader-paste">
                <p className="m-0 font-serif text-[13px] leading-[19px] text-ink-3">
                  Copy the article from your browser and paste it here. The address above becomes the source&apos;s link;
                  you can add the author and date on the card.
                </p>
                <textarea
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  rows={8}
                  placeholder="Paste the text of the page"
                  aria-label="Pasted text"
                  className="w-full px-2.5 py-2 bg-panel text-ink border border-rule-strong rounded-[2px] font-serif text-[14px] leading-[21px] outline-none focus:border-topic resize-y"
                  data-testid="source-reader-paste-text"
                />
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="cobalt"
                    disabled={!pasted.trim()}
                    onClick={() => {
                      setPage(pageFromPaste(pasted, address));
                      setExtracted(0);
                      setError(null);
                      setPasting(false);
                    }}
                    data-testid="source-reader-paste-go"
                  >
                    Use this text
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setPasting(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {!pasting && (error || !page) && !loading && (
              <button
                type="button"
                onClick={() => setPasting(true)}
                className={`font-mono text-[10px] text-topic hover:underline cursor-pointer ${error ? 'mb-4 block' : 'hidden'}`}
                data-testid="source-reader-paste-open"
              >
                Paste the text instead
              </button>
            )}

            {!page && !loading && !error && !pasting && (
              <div className="pt-6 text-center">
                <h3 className="m-0 mb-1.5 font-serif text-[18px] font-normal text-ink-strong">Read a source here</h3>
                <p className="m-0 mx-auto max-w-[320px] font-serif text-[13px] leading-[20px] text-ink-3">
                  Open a web page or a PDF, select a passage, and turn it into a Finding or a Question. The card keeps the
                  quote and the page as its source, ready to cite.
                </p>
                <button
                  type="button"
                  onClick={() => setPasting(true)}
                  className="mt-3 font-mono text-[10px] text-topic hover:underline cursor-pointer"
                  data-testid="source-reader-paste-start"
                >
                  Or paste text from a page
                </button>
              </div>
            )}

            {page && (
              <article className={loading ? 'opacity-50' : ''} data-testid="source-reader-page">
                <h2 className="m-0 font-serif text-[23px] leading-[1.25] font-medium text-ink-strong" data-testid="source-reader-title">
                  {page.title}
                </h2>
                {meta && <p className="m-0 mt-1.5 font-mono text-[10px] text-muted">{meta}</p>}
                {page.url && (
                  <a
                    href={page.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block mt-1 font-mono text-[10px] text-topic hover:underline"
                  >
                    Open the original ↗
                  </a>
                )}
                <div ref={textRef} className="mt-5 flex flex-col gap-3.5 font-serif text-[15px] leading-[25px] text-ink select-text" data-testid="source-reader-text">
                  {page.blocks.map((b, i) =>
                    b.kind === 'page' ? (
                      <div key={i} className="flex items-center gap-2 mt-2 font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint select-none" aria-hidden="true">
                        <span className="h-px flex-1 bg-rule" />
                        {b.text}
                        <span className="h-px flex-1 bg-rule" />
                      </div>
                    ) : b.kind === 'heading' ? (
                      <h3 key={i} className="m-0 mt-2 font-serif text-[17px] font-medium text-ink-strong">
                        {b.text}
                      </h3>
                    ) : b.kind === 'quote' ? (
                      <blockquote key={i} className="m-0 pl-3 border-l-2 border-rule-strong italic text-ink-read">
                        {b.text}
                      </blockquote>
                    ) : (
                      <p key={i} className={`m-0 ${b.kind === 'item' ? 'pl-4 relative before:content-["•"] before:absolute before:left-0 before:text-muted' : ''}`}>
                        {b.text}
                      </p>
                    ),
                  )}
                </div>
              </article>
            )}
          </>
        )}

        {selected && !isPaperTextMode && (
          <div
            className="absolute z-10 -translate-x-1/2 flex items-center gap-1 p-1 whitespace-nowrap select-none bg-inverse rounded-[3px] shadow-[0_8px_20px_-8px_rgb(var(--shadow)/0.5)]"
            style={{ top: Math.max(selected.top, 4), left: selected.left }}
            onMouseDown={(e) => e.preventDefault()}
            data-testid="source-reader-actions"
          >
            <span className="px-1.5 font-mono text-[9.5px] text-on-inverse/70">Extract as</span>
            {(['finding', 'question'] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => extract(type)}
                className="h-6 px-2 rounded-[2px] font-mono text-[10.5px] text-on-inverse hover:bg-on-inverse/15 cursor-pointer inline-flex items-center gap-1.5"
                data-testid={`source-reader-extract-${type}`}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: `rgb(var(--${type}))` }} aria-hidden="true" />
                {type === 'finding' ? 'Finding' : 'Question'}
              </button>
            ))}
          </div>
        )}

        {selected && isPaperTextMode && selected.anchor && (
          <div
            className="absolute z-10 -translate-x-1/2 flex flex-col items-stretch select-none"
            style={{ top: Math.max(selected.top, 4), left: selected.left }}
            onMouseDown={(e) => e.preventDefault()}
            data-testid="source-reader-actions"
          >
            <div className="flex items-center gap-1 p-1 whitespace-nowrap bg-inverse rounded-[3px] shadow-[0_8px_20px_-8px_rgb(var(--shadow)/0.5)]">
              {onSelectPassage && (
                <button
                  type="button"
                  onClick={confirmSelectPassage}
                  disabled={extractingItem}
                  className="h-6 px-2 rounded-[2px] font-mono text-[10.5px] bg-topic text-on-inverse hover:opacity-90 cursor-pointer inline-flex items-center gap-1.5"
                  data-testid="paper-text-select-passage"
                >
                  Use passage
                </button>
              )}
              <span className="px-1.5 font-mono text-[9.5px] text-on-inverse/70">Extract as</span>
              {hasAcceptedInclusion && (
                <button
                  type="button"
                  onClick={() => void extractPaperFinding()}
                  disabled={extractingItem}
                  className="h-6 px-2 rounded-[2px] font-mono text-[10.5px] text-on-inverse hover:bg-on-inverse/15 cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
                  data-testid="source-reader-extract-finding"
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'rgb(var(--finding))' }} aria-hidden="true" />
                  Finding
                </button>
              )}
              <button
                type="button"
                onClick={() => setDimensionMenuOpen((v) => !v)}
                disabled={extractingItem}
                aria-expanded={dimensionMenuOpen}
                aria-haspopup="menu"
                className="h-6 px-2 rounded-[2px] font-mono text-[10.5px] text-on-inverse hover:bg-on-inverse/15 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                data-testid="paper-text-extract-dimension-trigger"
              >
                Dimension ▾
              </button>
            </div>
            {dimensionMenuOpen && (
              <div
                role="menu"
                className="mt-1 py-1 bg-panel border border-rule-strong rounded-[3px] shadow-[0_8px_20px_-8px_rgb(var(--shadow)/0.35)] max-h-[220px] overflow-y-auto min-w-[190px]"
                data-testid="paper-text-dimension-menu"
              >
                {ANCHORED_DIMENSION_IDS.map((dimId) => (
                  <button
                    key={dimId}
                    type="button"
                    role="menuitem"
                    disabled={extractingItem}
                    onClick={() => void extractToDimension(dimId)}
                    className="w-full text-left px-2.5 py-1.5 font-mono text-[10.5px] text-ink hover:bg-canvas cursor-pointer block disabled:opacity-50"
                    data-testid={`paper-text-extract-dim-${dimId}`}
                  >
                    {DIMENSION_LABELS[dimId]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {!isPaperTextMode && page && (
        <div className="px-4 py-2.5 border-t border-rule font-mono text-[10px] text-muted shrink-0" role="status" data-testid="source-reader-status">
          {extracted === 0
            ? 'Select a passage to put it on the canvas.'
            : `${extracted} ${extracted === 1 ? 'card' : 'cards'} added from this page, each citing it.`}
        </div>
      )}

      {isPaperTextMode && paperText && (
        <div className="px-4 py-2.5 border-t border-rule font-mono text-[10px] text-muted shrink-0" role="status" data-testid="source-reader-status">
          {statusMessage ??
            (extracted === 0
              ? 'Select a passage to extract to a dimension.'
              : `${extracted} ${extracted === 1 ? 'item' : 'items'} extracted from this paper.`)}
        </div>
      )}
    </aside>
  );
}
