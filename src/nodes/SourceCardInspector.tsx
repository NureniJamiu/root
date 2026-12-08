/**
 * `SourceCardInspector` — inspector section for a selected `Source_Card`.
 *
 * Displays:
 *   - Reactive source metadata & status from `useLibraryStore`
 *     (authors, year, Verification_Status, Content_State including
 *     "Reference only" while metadata-only, Source_Quality, and the current
 *     project's Source_Relevance) (Requirements 6.5, 6.6, 13.7).
 *   - Inclusion gating notice whenever the entry's Project_Inclusion in the
 *     current project is `candidate`, `rejected`, or absent — offering no
 *     canvas placement actions (Requirements 13.10, 15.4, 15.9).
 *   - All eleven Dimensions of the entry's Evidence_Record with their
 *     Dimension_States and, under each Dimension, the unplaced `accepted` or
 *     `verified` Evidence_Items not yet on the current canvas, with an
 *     `onPlaceItem` action ready for Task 14.7 (Requirement 13.8).
 */

import { useEffect, useMemo, useState } from 'react';

import { useCanvasStore } from '../data';
import type { Node } from '../data';
import { DIMENSION_IDS } from '../lib/evidence-record';
import type { Dimension, DimensionId, EvidenceItem } from '../lib/evidence-record';
import {
  getEntry,
  inclusionStatusLabel,
  qualityLabel,
  relevanceLabel,
  useLibraryStore,
} from '../library';
import type { LibraryEntryDetail } from '../library';
import { Button } from '../ui/Button';

import {
  dimensionLabel,
  dimensionStateLabel,
  extractPublicationAuthors,
  extractPublicationYear,
  isItemPlacedOnCanvas,
  isPlaceableEvidenceItem,
  libraryEntryIdOf,
  sourceCardContentStateLabel,
  verificationStatusLabel,
} from './sourceMeta';

export interface SourceCardInspectorProps {
  /** The selected `source` node on the canvas. */
  readonly node: Node;
  /**
   * Invoked when the Researcher chooses to place an unplaced `accepted` or
   * `verified` Evidence_Item onto the canvas (wired in Task 14.7).
   */
  readonly onPlaceItem?: ((item: EvidenceItem, entry: LibraryEntryDetail) => void) | undefined;
  /**
   * Optional pre-loaded `LibraryEntryDetail` (useful when a parent already
   * fetched the entry or in unit tests). When omitted, the inspector loads the
   * detail via `getEntry(libraryEntryId)`.
   */
  readonly entryDetail?: LibraryEntryDetail | null | undefined;
}

function inclusionNoticeCopy(status: 'candidate' | 'rejected' | undefined): string {
  if (status === 'candidate') {
    return 'This source is a candidate inclusion in this project. Accept it in the Library before placing evidence on the canvas.';
  }
  if (status === 'rejected') {
    return 'This source is rejected in this project. Only accepted inclusions offer canvas placement.';
  }
  return 'This source is not included in this project. Include and accept it in the Library before placing evidence on the canvas.';
}

export function SourceCardInspector({
  node,
  onPlaceItem,
  entryDetail: providedDetail,
}: SourceCardInspectorProps): JSX.Element {
  const entryId = libraryEntryIdOf(node);
  const canvasNodes = useCanvasStore((s) => s.canvas.nodes);

  const summary = useLibraryStore((s) =>
    entryId ? s.entries.find((e) => e.id === entryId) : undefined,
  );
  const activeProjectId = useLibraryStore((s) => s.activeProjectId);
  const storeInclusion = useLibraryStore((s) => {
    if (!entryId || !s.activeProjectId) return undefined;
    return s.inclusionsByProject[s.activeProjectId]?.find((i) => i.entryId === entryId);
  });

  const [fetchedDetail, setFetchedDetail] = useState<LibraryEntryDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const summaryContentState = summary?.contentState;
  const summaryUpdatedAt = summary?.updatedAt;

  useEffect(() => {
    if (providedDetail !== undefined || !entryId) {
      setFetchedDetail(null);
      setLoading(false);
      setLoadError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    getEntry(entryId, controller.signal)
      .then((detail) => {
        if (controller.signal.aborted) return;
        setFetchedDetail(detail);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message =
          err instanceof Error && err.message
            ? err.message
            : 'Library entry is no longer available.';
        setFetchedDetail(null);
        setLoadError(message);
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [entryId, providedDetail, summaryContentState, summaryUpdatedAt]);

  const detail = providedDetail !== undefined ? providedDetail : fetchedDetail;

  // Prefer live store summary fields when present so updates appear without reload.
  const metadata = summary?.metadata ?? detail?.metadata;
  const contentState = summary?.contentState ?? detail?.contentState;
  const verificationStatus = summary?.verificationStatus ?? detail?.verificationStatus;
  const sourceQuality = summary?.sourceQuality ?? detail?.sourceQuality;

  const resolvedInclusion =
    storeInclusion ??
    (activeProjectId
      ? detail?.inclusions.find((inc) => inc.projectId === activeProjectId)
      : undefined);

  const inclusionStatus = resolvedInclusion?.status;
  const isAcceptedInclusion = inclusionStatus === 'accepted';
  const relevance = resolvedInclusion?.relevance ?? 'not-assessed';

  const authors = extractPublicationAuthors(metadata);
  const year = extractPublicationYear(metadata);

  const dimensionsById = useMemo(() => {
    const map = new Map<DimensionId, Dimension>();
    if (detail) {
      for (const dim of detail.dimensions) {
        map.set(dim.dimensionId, dim);
      }
    }
    return map;
  }, [detail]);

  if (!entryId) {
    return (
      <section className="flex flex-col gap-2" data-testid="source-card-inspector">
        <h3 className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
          Library source
        </h3>
        <p className="m-0 font-serif text-[13px] italic text-faint">
          This source card is not linked to a library entry.
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4" data-testid="source-card-inspector">
      {/* Bibliographic & status summary */}
      <div className="flex flex-col gap-2">
        <h3 className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
          Library source
        </h3>

        {(authors || year) && (
          <p className="m-0 font-serif text-[13px] leading-[19px] text-ink-3" data-testid="source-inspector-bib">
            {authors}
            {authors && year ? ' · ' : ''}
            {year}
          </p>
        )}

        {(verificationStatus || contentState || sourceQuality) && (
          <div
            className="flex flex-wrap items-center gap-1 font-mono text-[9px] leading-[12px] tracking-[0.04em]"
            data-testid="source-inspector-status"
          >
            {verificationStatus && (
              <span
                className="inline-flex items-center px-1.5 py-[2px] rounded-[2px] border border-rule bg-sunken text-ink-2"
                data-testid="source-inspector-verification"
              >
                {verificationStatusLabel(verificationStatus)}
              </span>
            )}
            {contentState && (
              <span
                className={`inline-flex items-center px-1.5 py-[2px] rounded-[2px] border ${
                  contentState === 'metadata-only'
                    ? 'border-dashed border-ink-3 bg-panel-2 text-ink'
                    : contentState === 'failed'
                      ? 'border-danger/40 bg-danger-soft text-danger'
                      : 'border-rule bg-sunken text-ink-2'
                }`}
                data-testid="source-inspector-content-state"
              >
                {sourceCardContentStateLabel(contentState)}
              </span>
            )}
            {sourceQuality && (
              <span
                className="inline-flex items-center px-1.5 py-[2px] rounded-[2px] border border-rule bg-panel text-ink-3"
                data-testid="source-inspector-quality"
              >
                Quality: {qualityLabel(sourceQuality)}
              </span>
            )}
            <span
              className="inline-flex items-center px-1.5 py-[2px] rounded-[2px] border border-rule bg-panel text-ink-3"
              data-testid="source-inspector-relevance"
            >
              Relevance: {relevanceLabel(relevance)}
            </span>
            {inclusionStatus && (
              <span
                className="inline-flex items-center px-1.5 py-[2px] rounded-[2px] border border-rule bg-panel text-ink-3"
                data-testid="source-inspector-inclusion-status"
              >
                Inclusion: {inclusionStatusLabel(inclusionStatus)}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Inclusion gating notice (Requirements 13.10, 15.4, 15.9) */}
      {!isAcceptedInclusion && (
        <div
          className="border border-dashed border-danger/40 bg-danger-soft rounded-[2px] px-2.5 py-2 font-serif text-[12.5px] leading-[18px] text-ink"
          data-testid="source-inspector-inclusion-blocked"
        >
          {inclusionNoticeCopy(inclusionStatus)}
        </div>
      )}

      {/* Evidence Record: all eleven Dimensions (Requirement 13.8) */}
      <div className="flex flex-col gap-2">
        <h3 className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">
          Evidence dimensions
        </h3>

        {loading && !detail && (
          <p className="m-0 font-serif text-[13px] italic text-faint" data-testid="source-inspector-loading">
            Loading evidence record…
          </p>
        )}

        {loadError && !detail && (
          <p
            className="m-0 border border-dashed border-danger/40 bg-danger-soft rounded-[2px] px-2.5 py-2 font-serif text-[12.5px] leading-[18px] text-danger"
            data-testid="source-inspector-error"
          >
            {loadError}
          </p>
        )}

        {detail && (
          <ul
            className="m-0 p-0 list-none flex flex-col divide-y divide-rule border border-rule rounded-[2px] bg-paper"
            data-testid="source-inspector-dimensions"
          >
            {DIMENSION_IDS.map((dimId) => {
              const dim = dimensionsById.get(dimId);
              const state = dim?.state ?? 'pending';
              const reason = dim?.reason?.trim();
              const unplacedApprovedItems = (dim?.items ?? []).filter(
                (item) =>
                  (item.reviewStatus === 'accepted' || item.reviewStatus === 'verified') &&
                  !isItemPlacedOnCanvas(item, canvasNodes),
              );

              return (
                <li
                  key={dimId}
                  className="px-2.5 py-2 flex flex-col gap-1.5"
                  data-testid={`source-inspector-dim-${dimId}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-medium text-ink">
                      {dimensionLabel(dimId)}
                    </span>
                    <span
                      className="font-mono text-[8.5px] uppercase tracking-[0.05em] px-1.5 py-[1px] rounded-[2px] border border-rule bg-panel text-ink-3 shrink-0"
                      data-testid={`source-inspector-dim-state-${dimId}`}
                    >
                      {dimensionStateLabel(state)}
                    </span>
                  </div>

                  {reason && state !== 'found' && (
                    <p className="m-0 font-serif text-[12px] leading-[17px] italic text-ink-3">
                      {reason}
                    </p>
                  )}

                  {unplacedApprovedItems.length > 0 && (
                    <ul className="m-0 p-0 list-none flex flex-col gap-1.5 pt-0.5">
                      {unplacedApprovedItems.map((item) => {
                        const canPlace = isAcceptedInclusion && isPlaceableEvidenceItem(item);
                        return (
                          <li
                            key={item.id}
                            className="border border-rule bg-panel rounded-[2px] p-2 flex flex-col gap-1.5"
                            data-testid={`source-inspector-item-${item.id}`}
                          >
                            <p className="m-0 font-serif text-[12.5px] leading-[18px] text-ink break-words">
                              {item.text}
                            </p>
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex flex-wrap items-center gap-1 font-mono text-[8.5px] uppercase tracking-[0.04em] text-muted">
                                <span className="px-1 py-[1px] rounded-[2px] bg-sunken text-ink-3">
                                  {item.itemKind}
                                </span>
                                <span className="px-1 py-[1px] rounded-[2px] bg-sunken text-ink-3">
                                  {item.reviewStatus}
                                </span>
                                <span className="px-1 py-[1px] rounded-[2px] bg-sunken text-ink-3">
                                  {item.confidence}
                                </span>
                                {item.variableRole && (
                                  <span className="px-1 py-[1px] rounded-[2px] bg-sunken text-ink-3">
                                    {item.variableRole}
                                  </span>
                                )}
                              </div>

                              {canPlace && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => onPlaceItem?.(item, detail)}
                                  className="font-mono text-[9.5px] h-6 px-2"
                                  data-testid={`source-inspector-place-${item.id}`}
                                >
                                  Place on canvas
                                </Button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
