/**
 * One drawer for project integrity (decision D10).
 *
 * Five sections, in the order a careful reader checks them: what came from an
 * AI, whether the citations hold, what the AI review flagged as a potential
 * weakness, what the deterministic rules found, and which limitations remain.
 *
 * It shows counts and lists, never a score, and says plainly that Root does not
 * detect plagiarism or AI authorship.
 */

import { useMemo } from 'react';

import { useCanvasStore } from '../data';
import type { UUID } from '../data';
import { useLibraryStore } from '../library';
import { LIMITATIONS_POLICY } from '../lib/ai/limitations';
import { buildDeterministicObservations, getProjectAiReview, useObservationsStore } from '../observations';
import { Button } from '../ui/Button';
import { ASSESSMENT_SEVERITY_LABELS } from '../ui/assessmentLabels';

import {
  INTEGRITY_NON_GOAL,
  canvasLimitations,
  citationIntegrity,
  claimSummary,
  consistencySummary,
  provenanceReport,
} from './model';

export interface IntegrityDrawerProps {
  readonly projectId: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onFocusNode?: ((nodeId: UUID) => void) | undefined;
}

const MONO = 'font-sans text-[11px] uppercase tracking-[0.08em] text-muted';
const SECTION = 'border-t border-rule pt-3 flex flex-col gap-2';

function Count({ n, label }: { readonly n: number; readonly label: string }): JSX.Element {
  return (
    <span className="inline-flex items-baseline gap-1 font-sans text-[13px] text-ink-2">
      <span className="font-sans text-[12px] text-ink-strong">{n}</span>
      {label}
    </span>
  );
}

function List({ children }: { readonly children: React.ReactNode }): JSX.Element {
  return <ul className="m-0 p-0 list-none flex flex-col gap-1.5">{children}</ul>;
}

function Row({ children }: { readonly children: React.ReactNode }): JSX.Element {
  return <li className="px-2 py-1.5 rounded-[6px] bg-sunken/60 font-sans text-[12.5px] leading-[18px] text-ink-2">{children}</li>;
}

export function IntegrityDrawer({ projectId, open, onClose, onFocusNode }: IntegrityDrawerProps): JSX.Element | null {
  const canvas = useCanvasStore((s) => s.canvas);
  const entries = useLibraryStore((s) => s.entries);
  const inclusionsByProject = useLibraryStore((s) => s.inclusionsByProject);
  const activeProjectId = useLibraryStore((s) => s.activeProjectId);
  const entryVersions = useLibraryStore((s) => s.entryVersions);
  const loaded = useLibraryStore((s) => s.loaded);
  const libraryGraphView = useLibraryStore((s) => s.libraryGraphView);
  const aiReviewState = useObservationsStore((s) => getProjectAiReview(s, projectId));

  const deterministic = useMemo(
    () =>
      buildDeterministicObservations(
        canvas,
        {
          entries,
          inclusionsByProject,
          activeProjectId,
          entryVersions,
          loaded,
          libraryGraphView,
        },
        projectId,
      ),
    [canvas, entries, inclusionsByProject, activeProjectId, entryVersions, loaded, libraryGraphView, projectId],
  );

  const provenance = useMemo(() => provenanceReport(canvas), [canvas]);
  const citations = useMemo(
    () => citationIntegrity(entries, inclusionsByProject[projectId] ?? []),
    [entries, inclusionsByProject, projectId],
  );
  const consistency = useMemo(() => consistencySummary(deterministic), [deterministic]);
  const claims = useMemo(
    () =>
      claimSummary(
        aiReviewState.items
          .filter((issue) => !issue.ruleId)
          .map((issue) => ({ title: issue.message, description: issue.suggestion })),
      ),
    [aiReviewState.items],
  );
  const limitations = useMemo(() => canvasLimitations(canvas), [canvas]);

  if (!open) return null;

  const unresolvedSources = consistency.rules.get('source-unresolved') ?? 0;
  const unresolvedPassages = consistency.rules.get('anchor-unresolved') ?? 0;
  const unanchoredEvidence = consistency.rules.get('evidence-edge-unanchored') ?? 0;

  return (
    <aside
      className="absolute top-0 right-0 bottom-0 z-30 w-[520px] max-w-full bg-panel border-l border-rule-strong flex flex-col"
      aria-label="Project integrity"
      data-testid="integrity-drawer"
    >
      <div className="flex items-center justify-between gap-2 px-4 h-11 border-b border-rule shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="font-sans text-[15px] font-medium text-ink-strong m-0 truncate">Integrity</h2>
          <span className="font-sans text-[11px] uppercase tracking-wider text-muted">No score · Traced, not detected</span>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close integrity" data-testid="integrity-close">
          Close
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4 flex flex-col gap-4 select-text">
        <p className="m-0 px-2 py-1.5 border border-rule rounded-[6px] font-sans text-[12px] leading-[18px] text-ink-3" data-testid="integrity-non-goal">
          {INTEGRITY_NON_GOAL}
        </p>

        {/* A. AI contributions */}
        <section className={SECTION} aria-label="AI contributions" data-testid="integrity-ai">
          <h3 className={`${MONO} m-0`}>A · AI contributions</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <Count n={provenance.byOrigin.researcher} label="from you" />
            <Count n={provenance.byOrigin.ai} label="from AI" />
            <Count n={provenance.byOrigin.extracted} label="extracted" />
            <Count n={provenance.byOrigin.import} label="imported" />
            <Count n={provenance.unrecorded} label="unrecorded" />
          </div>
          <p className="m-0 font-sans text-[12px] leading-[17px] text-ink-3">
            {provenance.cards} cards and {provenance.connectors} connectors.
            {provenance.unrecorded > 0
              ? ` ${provenance.unrecorded} predate provenance, so their origin was not recorded.`
              : ''}
          </p>
          {provenance.ai.length === 0 ? (
            <p className="m-0 font-sans text-[12.5px] text-ink-3" data-testid="integrity-ai-empty">
              Nothing here came from an AI.
            </p>
          ) : (
            <List>
              {provenance.ai.map((item) => (
                <Row key={`${item.kind}-${item.id}`}>
                  <button
                    type="button"
                    onClick={() => onFocusNode?.(item.id)}
                    className="p-0 m-0 bg-transparent border-0 text-left font-sans text-[12.5px] text-ink hover:underline cursor-pointer"
                    data-testid={`integrity-ai-${item.id}`}
                  >
                    {item.title}
                  </button>
                  <span className="block font-sans text-[11px] text-muted">
                    {item.kind === 'connector' ? 'connector · ' : ''}
                    {item.feature} · {item.model} · {item.acceptedAt.slice(0, 10)}
                    {item.edited ? ' · edited since' : ''}
                    {item.extracted ? ' · extracted from a passage' : ''}
                  </span>
                </Row>
              ))}
            </List>
          )}
        </section>

        {/* B. Citation verification */}
        <section className={SECTION} aria-label="Citation verification" data-testid="integrity-citations">
          <h3 className={`${MONO} m-0`}>B · Citation verification</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <Count n={citations.accepted} label="accepted sources" />
            <Count n={citations.acceptedWithContent} label="with full text" />
            <Count n={citations.metadataOnly} label="metadata only" />
            <Count n={citations.incomplete} label="incomplete metadata" />
          </div>
          <p className="m-0 font-sans text-[12px] leading-[17px] text-ink-3">
            Unresolved source links: {unresolvedSources} · unresolved passages: {unresolvedPassages} · evidence
            connectors without a passage: {unanchoredEvidence}.
          </p>

          {citations.missingMetadata.length > 0 && (
            <List>
              {citations.missingMetadata.map((issue) => (
                <Row key={`missing-${issue.entryId}`}>
                  <span className="text-ink">{issue.title}</span>
                  <span className="block font-sans text-[11px] text-muted">
                    Missing {issue.missing.join(', ')} · source-missing-metadata
                  </span>
                </Row>
              ))}
            </List>
          )}

          {citations.duplicates.length > 0 ? (
            <List>
              {citations.duplicates.map((group) => (
                <Row key={`duplicate-${group.key}`}>
                  <span className="text-ink">Possible duplicate</span>
                  <span className="block text-ink-2">{group.titles.join(' · ')}</span>
                  <span className="block font-sans text-[11px] text-muted">
                    Matched by {group.kind === 'doi' ? 'DOI' : 'title and year'} · source-duplicate
                  </span>
                </Row>
              ))}
            </List>
          ) : (
            citations.missingMetadata.length === 0 && (
              <p className="m-0 font-sans text-[12.5px] text-ink-3" data-testid="integrity-citations-clean">
                Accepted sources carry citation details, with no duplicates found.
              </p>
            )
          )}
        </section>

        {/* C. Claim verification */}
        <section className={SECTION} aria-label="Claim verification" data-testid="integrity-claims">
          <h3 className={`${MONO} m-0`}>C · Claim verification</h3>
          <p className="m-0 font-sans text-[12px] leading-[17px] text-ink-3">
            From the latest AI review. These are worth strengthening, not missing or broken.
          </p>
          {claims.length === 0 ? (
            <p className="m-0 font-sans text-[12.5px] text-ink-3" data-testid="integrity-claims-empty">
              No AI review yet. Run the gap check in Research Review to add one.
            </p>
          ) : (
            <List>
              {claims.map((claim, i) => (
                <Row key={`claim-${i}`}>
                  <span className="text-ink">{claim.title}</span>
                  <span className="block">{claim.description}</span>
                  <span className="block font-sans text-[11px] text-muted">
                    {ASSESSMENT_SEVERITY_LABELS.weakness.toLowerCase()}
                  </span>
                </Row>
              ))}
            </List>
          )}
        </section>

        {/* D. Consistency checks */}
        <section className={SECTION} aria-label="Consistency checks" data-testid="integrity-consistency">
          <h3 className={`${MONO} m-0`}>D · Consistency checks</h3>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <Count n={consistency.contradictions} label="contradictions" />
            <Count n={consistency.conflicts} label="conflicts" />
            <Count n={[...consistency.rules.values()].reduce((sum, n) => sum + n, 0)} label="rule findings" />
          </div>
          {consistency.rules.size > 0 && (
            <p className="m-0 font-sans text-[11px] leading-[16px] text-muted" data-testid="integrity-rules">
              {[...consistency.rules.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([rule, n]) => `${rule} ×${n}`)
                .join(' · ')}
            </p>
          )}
          {consistency.items.length > 0 ? (
            <List>
              {consistency.items.map((item, i) => (
                <Row key={`det-${i}`}>
                  <span className="text-ink">{item.title}</span>
                  <span className="block">{item.description}</span>
                  <span className="block font-sans text-[11px] text-muted">
                    {item.severity === 'error'
                      ? ASSESSMENT_SEVERITY_LABELS.error.toLowerCase()
                      : ASSESSMENT_SEVERITY_LABELS['needs-human-judgment'].toLowerCase()}
                  </span>
                </Row>
              ))}
            </List>
          ) : (
            <p className="m-0 font-sans text-[12.5px] text-ink-3">
              No contradictions or conflicts recorded on the canvas.
            </p>
          )}
        </section>

        {/* E. Limitations */}
        <section className={SECTION} aria-label="Limitations" data-testid="integrity-limitations">
          <h3 className={`${MONO} m-0`}>E · Limitations</h3>
          {limitations.length === 0 ? (
            <p className="m-0 font-sans text-[12.5px] text-ink-3" data-testid="integrity-limitations-empty">
              No limitation connectors on the canvas. The AI is still asked to state the limitations it finds, and
              Compare with literature lists the ones it returns.
            </p>
          ) : (
            <List>
              {limitations.map((limitation, i) => (
                <Row key={`lim-${i}`}>
                  <span className="text-ink">{limitation.title}</span>{' '}
                  <span>{limitation.description}</span>
                </Row>
              ))}
            </List>
          )}
          <details className="font-sans text-[12px] leading-[17px] text-ink-3">
            <summary className="cursor-pointer text-ink-2">What the AI is told about limitations</summary>
            <p className="m-0 mt-1 whitespace-pre-line font-sans text-[11px] leading-[15px] text-muted">
              {LIMITATIONS_POLICY}
            </p>
          </details>
        </section>
      </div>
    </aside>
  );
}
