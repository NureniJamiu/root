/**
 * `PassagePrompt` — offers a way to anchor a Source_Card evidence connector
 * (`supports`, `contradicts`, `notes-limitation`) to a backing passage
 * (Requirements 10.10–10.13).
 *
 * Triggered whenever a connector whose Validity_Map subject is a `Source_Card`
 * is created with or changed to `supports`, `contradicts`, or `notes-limitation`
 * without a `PassageAnchor`, or when opened from the connector inspector while
 * `evidence-edge-unanchored` is active.
 *
 * Choices:
 *   1. "Select a passage" — opens `SourceReader` in Paper_Text pick mode for
 *      the `Source_Card`'s `Library_Entry`; confirming a selection stores the
 *      `PassageAnchor` on the connector against the shown version (Req 10.11).
 *   2. "Pick an Evidence_Item" — lists the entry's `accepted` or `verified`
 *      `Evidence_Item`s that carry a `PassageAnchor`; picking one copies its
 *      anchor onto the connector (Req 10.12).
 *   3. Close / Escape / backdrop — closes without modifying the connector,
 *      leaving it unanchored so `evidence-edge-unanchored` stays active
 *      (Req 10.13).
 */

import { useEffect, useMemo, useState } from 'react';

import { canvasActions, orient, relationLabel, useCanvasStore } from '../data';
import type { Edge, Node, PassageAnchor, RelationId, UUID } from '../data';
import type { DimensionId, EvidenceItem } from '../lib/evidence-record';
import { getEntry } from '../library/api';
import type { LibraryEntryDetail } from '../library/api';
import { Button } from '../ui/Button';

/** Evidence and literature-comparison relations that require a backing Passage_Anchor with a Source_Card. */
export const PASSAGE_PROMPT_RELATIONS: readonly RelationId[] = [
  'supports',
  'contradicts',
  'notes-limitation',
  'consistent-with',
  'conflicts-with',
];

const PASSAGE_PROMPT_RELATION_SET: ReadonlySet<RelationId> = new Set(PASSAGE_PROMPT_RELATIONS);
const SOURCE_OBJECT_RELATIONS: ReadonlySet<RelationId> = new Set<RelationId>(['consistent-with', 'conflicts-with']);

const DIMENSION_LABELS: Readonly<Record<DimensionId, string>> = {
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
 * Return the `Source_Card` anchored by `edge`, or `null` when `edge` does not
 * have a valid orientation involving a `source` node in the anchor-requiring
 * role (`subject` for M1 evidence relations; `object` for M3 comparison
 * relations). Drawn direction does not matter (`orient()` resolves subject
 * and object from the Validity_Map).
 */
export function sourceCardForEvidenceEdge(
  edge: Pick<Edge, 'source' | 'target' | 'relationType'>,
  nodes: readonly Node[],
): Node | null {
  const byId = new Map<UUID, Node>(nodes.map((n) => [n.id, n]));
  const oriented = orient(
    { source: edge.source, target: edge.target, relationType: edge.relationType },
    (id) => byId.get(id)?.type,
  );
  if (oriented === null) return null;
  const candidateId = SOURCE_OBJECT_RELATIONS.has(edge.relationType) ? oriented.object : oriented.subject;
  const candidate = byId.get(candidateId);
  return candidate && candidate.type === 'source' ? candidate : null;
}

/**
 * Extract the non-empty `libraryEntryId` from a `Source_Card`, or `null` if
 * the card is not linked to a `Library_Entry`.
 */
export function sourceLibraryEntryId(node: Node | null | undefined): string | null {
  if (!node || node.type !== 'source') return null;
  const raw = node.fields?.libraryEntryId;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Pure predicate: does `edge` require a `Passage_Prompt` (Requirement 10.10)?
 *
 * True when all of the following hold:
 *   1. `edge` has no `PassageAnchor` (`edge.anchor === undefined`).
 *   2. `edge.relationType` is `supports`, `contradicts`, or `notes-limitation`.
 *   3. `edge`'s Validity_Map subject (independent of drawn direction) is a `source` card.
 */
export function needsPassagePrompt(
  edge: Pick<Edge, 'source' | 'target' | 'relationType' | 'anchor'>,
  nodes: readonly Node[],
): boolean {
  if (edge.anchor !== undefined) return false;
  if (!PASSAGE_PROMPT_RELATION_SET.has(edge.relationType)) return false;
  return sourceCardForEvidenceEdge(edge, nodes) !== null;
}

/**
 * Pure selector: return all `Evidence_Item`s from a `LibraryEntryDetail`'s
 * dimensions that are eligible for the Passage_Prompt picker — `accepted` or
 * `verified` and carrying a `PassageAnchor` (Requirement 10.10).
 */
export function pickableEvidenceItems(
  dimensions: readonly { readonly items: readonly EvidenceItem[] }[],
): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  for (const dim of dimensions) {
    for (const item of dim.items) {
      if (
        (item.reviewStatus === 'accepted' || item.reviewStatus === 'verified') &&
        item.anchor !== null
      ) {
        out.push(item);
      }
    }
  }
  return out;
}

export interface PassagePromptProps {
  /** The connector being anchored. */
  readonly edgeId: UUID;
  /**
   * Called when the Researcher chooses "Select a passage" (Requirement 10.11).
   * Parent opens `SourceReader` in Paper_Text pick mode for `entryId` and
   * stores the confirmed selection on `edgeId`.
   */
  readonly onSelectPassageInReader: (edgeId: UUID, entryId: string, title?: string) => void;
  /**
   * Optional notification called after the Researcher picks an Evidence_Item
   * and its `PassageAnchor` has been stored on `edgeId` (Requirement 10.12).
   */
  readonly onPickEvidenceItem?: (edgeId: UUID, item: EvidenceItem) => void;
  /**
   * Called when the prompt is dismissed or completed. Dismissing without
   * choosing leaves the connector unanchored (Requirement 10.13).
   */
  readonly onClose: () => void;
  /**
   * Optional injectable entry loader (defaults to `getEntry` from `../library/api`).
   */
  readonly loadEntry?: (entryId: string, signal?: AbortSignal) => Promise<LibraryEntryDetail>;
}

export function PassagePrompt({
  edgeId,
  onSelectPassageInReader,
  onPickEvidenceItem,
  onClose,
  loadEntry = getEntry,
}: PassagePromptProps): JSX.Element | null {
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const edge = useCanvasStore((s) => s.canvas.edges.find((e) => e.id === edgeId));

  const sourceNode = useMemo(
    () => (edge ? sourceCardForEvidenceEdge(edge, nodes) : null),
    [edge, nodes],
  );
  const entryId = useMemo(() => sourceLibraryEntryId(sourceNode), [sourceNode]);

  const [entryDetail, setEntryDetail] = useState<LibraryEntryDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Load the entry detail (including Evidence_Items) whenever entryId changes.
  useEffect(() => {
    if (!entryId) {
      setEntryDetail(null);
      setLoading(false);
      setLoadError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void loadEntry(entryId, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        setEntryDetail(detail);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setEntryDetail(null);
        setLoading(false);
        setLoadError(err instanceof Error ? err.message : 'Failed to load evidence items.');
      });
    return () => {
      controller.abort();
    };
  }, [entryId, loadEntry]);

  // Escape dismisses the prompt without modifying the connector (Req 10.13).
  useEffect(() => {
    if (!edge) return;
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [edge, onClose]);

  const items = useMemo(
    () => (entryDetail ? pickableEvidenceItems(entryDetail.dimensions) : []),
    [entryDetail],
  );

  if (!edge) return null;

  const fromNode = nodes.find((n) => n.id === edge.source);
  const toNode = nodes.find((n) => n.id === edge.target);
  const relText =
    fromNode && toNode
      ? relationLabel(edge.relationType, fromNode.type, toNode.type)
      : edge.relationType;
  const sourceTitle =
    (typeof entryDetail?.metadata.title === 'string' && entryDetail.metadata.title.trim()) ||
    sourceNode?.title.trim() ||
    'this source';
  const isMetadataOnly = entryDetail?.contentState === 'metadata-only';
  const canSelectInReader = entryId !== null && !isMetadataOnly;

  const handlePickItem = (item: EvidenceItem): void => {
    if (!item.anchor) return;
    const copiedAnchor: PassageAnchor = {
      libraryEntryId: item.anchor.libraryEntryId,
      version: item.anchor.version,
      page: item.anchor.page,
      start: item.anchor.start,
      end: item.anchor.end,
      quote: item.anchor.quote,
    };
    canvasActions.setEdgeAnchor(edge.id, copiedAnchor);
    onPickEvidenceItem?.(edge.id, item);
    onClose();
  };

  return (
    <div
      className="root-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="passage-prompt-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="passage-prompt-title"
        aria-describedby="passage-prompt-body"
        className="root-modal-panel w-[480px] max-w-full bg-panel text-ink border border-rule-2 rounded-[4px] overflow-hidden flex flex-col max-h-[85vh]"
        data-testid="passage-prompt"
      >
        {/* Header */}
        <div className="relative px-6 pt-5 pb-4 border-b border-rule">
          <span className="absolute left-0 top-0 h-[3px] w-full bg-topic" aria-hidden="true" />
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1 min-w-0">
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                Passage anchor
              </span>
              <h2
                id="passage-prompt-title"
                className="font-serif text-[20px] leading-[26px] font-normal text-ink-strong m-0"
              >
                Anchor this connector to a passage
              </h2>
              <p
                id="passage-prompt-body"
                className="font-serif text-[13.5px] leading-[20px] text-ink-read m-0"
              >
                Back &ldquo;{relText}&rdquo; from <span className="font-medium text-ink-strong">{sourceTitle}</span>{' '}
                with a passage from the paper or an existing evidence item.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close passage prompt"
              className="p-1 rounded-[2px] text-muted hover:text-ink-strong hover:bg-sunken transition-colors cursor-pointer shrink-0"
              data-testid="passage-prompt-x"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="px-6 py-4 flex flex-col gap-4 overflow-y-auto">
          {entryId === null ? (
            <p
              className="m-0 border border-dashed border-danger/40 bg-danger-soft rounded-[2px] px-3 py-2 font-serif text-[13px] leading-[19px] text-danger"
              data-testid="passage-prompt-no-entry"
            >
              This source card is not linked to a library entry. Close to keep the connector unanchored.
            </p>
          ) : (
            <>
              {/* Choice 1: Select a passage in SourceReader */}
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={!canSelectInReader}
                  onClick={() => onSelectPassageInReader(edge.id, entryId, sourceTitle)}
                  className="w-full text-left px-3.5 py-2.5 rounded-[3px] border border-rule-2 bg-paper hover:border-topic hover:bg-sunken transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex flex-col gap-0.5"
                  data-testid="passage-prompt-select-passage"
                >
                  <span className="font-mono text-[11px] font-medium text-ink-strong">
                    Select a passage
                  </span>
                  <span className="font-serif text-[12.5px] leading-[18px] text-ink-3">
                    {isMetadataOnly
                      ? 'Full text is not available for this metadata-only entry.'
                      : 'Open the paper in the Source Reader and highlight the backing passage.'}
                  </span>
                </button>
              </div>

              {/* Choice 2: Pick an accepted/verified Evidence_Item */}
              <div className="flex flex-col gap-2" data-testid="passage-prompt-items">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                    Pick an Evidence_Item
                  </span>
                  {!loading && !loadError && (
                    <span className="font-mono text-[9.5px] text-faint">
                      {items.length} {items.length === 1 ? 'item' : 'items'}
                    </span>
                  )}
                </div>

                {loading && (
                  <p className="m-0 font-serif text-[13px] italic text-faint" data-testid="passage-prompt-loading">
                    Loading evidence items…
                  </p>
                )}

                {loadError && (
                  <p
                    className="m-0 border border-dashed border-danger/40 bg-danger-soft rounded-[2px] px-2.5 py-2 font-serif text-[12.5px] text-danger"
                    role="alert"
                    data-testid="passage-prompt-error"
                  >
                    {loadError}
                  </p>
                )}

                {!loading && !loadError && items.length === 0 && (
                  <p
                    className="m-0 font-serif text-[13px] italic text-faint"
                    data-testid="passage-prompt-empty-items"
                  >
                    No accepted or verified evidence items with a passage anchor yet.
                  </p>
                )}

                {!loading && !loadError && items.length > 0 && (
                  <ul className="m-0 p-0 list-none flex flex-col gap-2 max-h-[240px] overflow-y-auto">
                    {items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => handlePickItem(item)}
                          className="w-full text-left px-3 py-2.5 rounded-[3px] border border-rule bg-paper hover:border-topic hover:bg-sunken transition-colors cursor-pointer flex flex-col gap-1"
                          data-testid={`passage-prompt-item-${item.id}`}
                        >
                          <div className="flex items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-[0.06em] text-muted">
                            <span>{DIMENSION_LABELS[item.dimensionId] ?? item.dimensionId}</span>
                            <span>
                              {item.reviewStatus} · p. {item.anchor!.page}
                            </span>
                          </div>
                          <span className="font-serif text-[13.5px] leading-[19px] text-ink-strong">
                            {item.text}
                          </span>
                          <blockquote className="m-0 pl-2.5 border-l-2 border-rule-strong font-serif italic text-[12px] leading-[17px] text-ink-3 line-clamp-2">
                            {item.anchor!.quote}
                          </blockquote>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-row items-center justify-between px-6 py-3.5 border-t border-rule bg-panel-2 shrink-0">
          <span className="font-mono text-[10px] text-muted">
            Closing keeps the connector unanchored.
          </span>
          <Button
            variant="secondary"
            size="md"
            onClick={onClose}
            data-testid="passage-prompt-close"
          >
            Keep unanchored
          </Button>
        </div>
      </div>
    </div>
  );
}
