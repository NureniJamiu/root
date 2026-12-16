/**
 * `SectionSyncPanel` & `SectionDiffModal` — deterministic canvas <-> document
 * consistency alerts and diff-previewed section regeneration.
 *
 * Principles enforced:
 *   - Deterministic detection only (never AI judgment).
 *   - Never silently overwrites prose: regenerating an existing anchored section
 *     opens a paragraph-level diff preview requiring an explicit researcher accept.
 *   - Free prose outside `structure.regions` is never flagged or touched.
 */

import { useState } from 'react';

import type { RegionSyncIssue } from '../data';

import type { DocumentSyncReport, RegionDiffPreview } from './reverseSync';
import type { AnchoredRegion } from './structure';

export interface SectionSyncPanelProps {
  readonly report: DocumentSyncReport;
  readonly regions: readonly AnchoredRegion[];
  readonly sectionLabelsByHeadingId: Readonly<Record<string, string>>;
  readonly onJumpToHeading: (headingBlockId: string) => void;
  readonly onAcknowledgeRegion: (regionId: string) => void;
  readonly onPreviewRegenerate: (region: AnchoredRegion) => void;
  readonly onFocusCanvasNode?: (nodeId: string) => void;
}

const KIND_BADGES: Record<
  RegionSyncIssue['kind'],
  { readonly label: string; readonly className: string }
> = {
  'stale-upstream': {
    label: 'Affected by canvas edit',
    className: 'bg-warning-soft text-warning border border-warning/30',
  },
  'diverges-from-source': {
    label: 'Edited in document',
    className: 'bg-sunken text-ink-read border border-rule-strong',
  },
  'missing-target': {
    label: 'Missing source target',
    className: 'bg-danger-soft text-danger border border-danger/30',
  },
};

export function SectionSyncPanel({
  report,
  regions,
  sectionLabelsByHeadingId,
  onJumpToHeading,
  onAcknowledgeRegion,
  onPreviewRegenerate,
  onFocusCanvasNode,
}: SectionSyncPanelProps): JSX.Element | null {
  const [expanded, setExpanded] = useState(true);
  if (report.issues.length === 0) return null;

  const regionById = new Map(regions.map((r) => [r.id, r]));

  const summaryParts: string[] = [];
  if (report.staleCount > 0) {
    summaryParts.push(`${report.staleCount} ${report.staleCount === 1 ? 'section needs' : 'sections need'} review`);
  }
  if (report.divergedCount > 0) {
    summaryParts.push(`${report.divergedCount} diverged from canvas`);
  }
  if (report.missingCount > 0) {
    summaryParts.push(`${report.missingCount} missing target`);
  }

  return (
    <div
      className="border-b border-rule bg-panel px-4 py-2 shrink-0"
      data-testid="doc-sync-banner"
      role="region"
      aria-label="Canvas synchronization status"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              report.missingCount > 0
                ? 'bg-danger-fill'
                : report.staleCount > 0
                  ? 'bg-warning'
                  : 'bg-accent'
            }`}
          />
          <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-ink-strong truncate">
            Canvas Sync · {summaryParts.join(' · ')}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="font-mono text-[10px] text-muted hover:text-ink-strong cursor-pointer shrink-0"
          data-testid="btn-toggle-sync-banner"
        >
          {expanded ? 'Hide' : 'Review'}
        </button>
      </div>

      {expanded && (
        <ul className="m-0 mt-2 p-0 list-none flex flex-col gap-1.5" data-testid="doc-sync-issue-list">
          {report.issues.map((issue) => {
            const region = regionById.get(issue.regionId);
            const headingLabel = sectionLabelsByHeadingId[issue.headingBlockId] || 'Anchored section';
            const badge = KIND_BADGES[issue.kind];
            return (
              <li
                key={`${issue.regionId}:${issue.kind}`}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-[2px] border border-rule bg-paper"
                data-testid={`doc-sync-issue-${issue.kind}`}
                data-region-id={issue.regionId}
              >
                <div className="flex flex-col gap-0.5 min-w-[200px] flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => onJumpToHeading(issue.headingBlockId)}
                      className="font-serif text-[14px] font-medium text-ink-strong hover:underline cursor-pointer text-left"
                      data-testid={`btn-sync-jump-${issue.regionId}`}
                    >
                      {headingLabel}
                    </button>
                    <span className={`font-mono text-[9px] uppercase tracking-[0.05em] px-1.5 py-0.5 rounded-[2px] ${badge.className}`}>
                      {badge.label}
                    </span>
                  </div>
                  <span className="font-serif text-[13px] text-ink-read">{issue.summary}</span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {issue.changedNodeIds[0] && onFocusCanvasNode && (
                    <button
                      type="button"
                      onClick={() => onFocusCanvasNode(issue.changedNodeIds[0]!)}
                      className="h-6 px-2 rounded-[2px] border border-rule bg-panel font-mono text-[9.5px] text-muted hover:text-ink-strong hover:border-ink cursor-pointer"
                      data-testid={`btn-sync-inspect-${issue.regionId}`}
                    >
                      Show on canvas
                    </button>
                  )}
                  {region && region.sourceNodeIds.length > 0 && issue.kind !== 'missing-target' && (
                    <button
                      type="button"
                      onClick={() => onPreviewRegenerate(region)}
                      className="h-6 px-2 rounded-[2px] border border-accent bg-panel font-mono text-[9.5px] text-accent hover:bg-sunken cursor-pointer"
                      data-testid={`btn-sync-regenerate-${issue.regionId}`}
                    >
                      Diff &amp; regenerate
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onAcknowledgeRegion(issue.regionId)}
                    className="h-6 px-2 rounded-[2px] border border-rule-strong bg-panel font-mono text-[9.5px] text-ink hover:border-ink cursor-pointer"
                    data-testid={`btn-sync-acknowledge-${issue.regionId}`}
                  >
                    {issue.kind === 'diverges-from-source' ? 'Keep as written' : 'Mark reviewed'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface SectionDiffModalProps {
  readonly preview: RegionDiffPreview;
  readonly onAccept: () => void;
  readonly onCancel: () => void;
}

export function SectionDiffModal({ preview, onAccept, onCancel }: SectionDiffModalProps): JSX.Element {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Regenerate ${preview.headingTitle}`}
      data-testid="section-diff-modal"
    >
      <div className="w-full max-w-[680px] max-h-[82vh] flex flex-col bg-panel border border-rule-strong rounded-[2px] shadow-[0_20px_50px_-15px_rgb(var(--shadow)/0.45)]">
        <div className="px-4 py-3 border-b border-rule flex items-center justify-between gap-3">
          <div>
            <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em] text-accent">
              Explicit Diff-Previewed Regeneration
            </span>
            <h3 className="m-0 mt-0.5 font-serif text-[18px] font-medium text-ink-strong">
              {preview.headingTitle}
            </h3>
          </div>
          {preview.region.ownership === 'researcher-owned' && (
            <span
              className="font-mono text-[9.5px] px-2 py-0.5 rounded-[2px] bg-warning-soft text-warning border border-warning/30 shrink-0"
              data-testid="diff-ownership-warning"
            >
              Contains researcher edits
            </span>
          )}
        </div>

        <div className="p-4 overflow-y-auto flex-1 flex flex-col gap-2" data-testid="section-diff-lines">
          <p className="m-0 mb-1 font-serif text-[13.5px] text-ink-3">
            Review the proposed changes below. Surrounding sections and unanchored prose will not be touched.
          </p>
          {preview.diffLines.map((line, idx) => (
            <div
              key={idx}
              className={`px-3 py-1.5 rounded-[2px] font-serif text-[14px] leading-[21px] border ${
                line.kind === 'removed'
                  ? 'bg-danger-soft/50 border-danger/25 text-ink line-through'
                  : line.kind === 'added'
                    ? 'bg-sunken border-accent/40 text-ink-strong'
                    : 'bg-paper border-rule text-ink-read'
              }`}
              data-diff-kind={line.kind}
            >
              <span className="font-mono text-[10px] uppercase mr-2 select-none text-muted">
                {line.kind === 'removed' ? '−' : line.kind === 'added' ? '+' : '·'}
              </span>
              {line.text}
            </div>
          ))}
        </div>

        <div className="px-4 py-3 border-t border-rule flex items-center justify-end gap-2 bg-sunken">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 rounded-[2px] border border-rule-strong bg-panel font-mono text-[10.5px] text-ink hover:border-ink cursor-pointer"
            data-testid="btn-diff-cancel"
          >
            Keep current prose
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="h-8 px-3 rounded-[2px] bg-accent text-on-accent font-mono text-[10.5px] hover:bg-accent-strong cursor-pointer"
            data-testid="btn-diff-accept"
          >
            Accept replacement
          </button>
        </div>
      </div>
    </div>
  );
}
