/**
 * `NodeCard` — the presentational card rendered for each research node.
 *
 * Registered as the single `'research'` custom node type on `<ReactFlow>`
 * by `canvas/CanvasView`.
 *
 * Connection handles:
 * - Every side (top, right, bottom, left) has a handle, so a connector can be
 *   dragged out of any side and dropped on any side of another card.
 * - Each side carries a source and a target handle at the same spot. Only the
 *   source handle starts a drag; both accept a drop. They are hidden until the
 *   card is hovered or selected, or a connector is being dragged (see the
 *   `.rf-handle` rules in `app/index.css`).
 * - A card takes any number of connectors.
 *
 * Visual hierarchy mirrors DESIGN.md and attached visual guide:
 * - Top colored taxonomy accent bar (3px)
 * - High-contrast editorial container with 1px border (2px cobalt when selected/dragging)
 * - Classification badge
 * - Scholarly Serif typography for titles and evidentiary notes
 * - Microscopy plate image preview with title/caption overlay
 * - Connection count and collapsed-branch indicator
 */

import { Fragment, memo } from 'react';
import { Handle, Position as RFPosition } from 'reactflow';
import type { NodeProps } from 'reactflow';

import {
  badgeIssuesFor,
  formatNodeLabel,
  graphWithLibrary,
  hasHiddenChildren,
  hiddenDescendantCount,
  nodeOrdinal,
  nodeTypeLabel,
  useCanvasStore,
  useDocLinksStore,
} from '../data';
import type { Node, Side, UUID } from '../data';
import { qualityLabel, relevanceLabel, useLibraryStore } from '../library';

import { NodeCommentBadge } from '../comments/FeedbackPanel';
import { CollapseBadge } from './CollapseBadge';
import { HoverToolbar } from './HoverToolbar';
import { MarkdownText } from './MarkdownText';
import {
  extractPublicationAuthors,
  extractPublicationTitle,
  extractPublicationYear,
  libraryEntryIdOf,
  sourceCardContentStateLabel,
  verificationStatusLabel,
} from './sourceMeta';
import {
  SELECTION_BORDER_COLOR,
  evidenceCardVariant,
  typeColor,
  typeColorToken,
  typeStyles,
} from './typeStyles';
import type { EvidenceCardVariant } from './typeStyles';

/**
 * The data payload React Flow attaches to a `'research'` node.
 */
export interface NodeCardData {
  readonly nodeId: UUID;
  readonly isDragging?: boolean;
  readonly dx?: number;
  readonly dy?: number;
}

/**
 * Memoized selector: return the `Node` matching `nodeId`.
 */
function selectNode(nodeId: UUID) {
  return (s: { canvas: { nodes: readonly Node[] } }): Node | undefined =>
    s.canvas.nodes.find((n) => n.id === nodeId);
}

function NodeCardImpl(props: NodeProps<NodeCardData>): JSX.Element | null {
  const { data, selected } = props;
  const node = useCanvasStore(selectNode(data.nodeId));
  // Primitive selectors: the card re-renders only when its own numbers change,
  // not on every edit to any other idea.
  const connectionCount = useCanvasStore(
    (s) => s.canvas.edges.reduce((n, e) => (e.source === data.nodeId || e.target === data.nodeId ? n + 1 : n), 0),
  );
  const ordinal = useCanvasStore((s) => nodeOrdinal(s.canvas, data.nodeId));
  // Collapsed, or partway through revealing its connected ideas one at a time.
  const showsHiddenBadge = useCanvasStore(
    (s) => hasHiddenChildren(s.canvas, data.nodeId) && hiddenDescendantCount(s.canvas, data.nodeId) > 0,
  );

  // Transiently deleted node guard
  if (node === undefined) return null;

  const style = typeStyles[node.type];
  const variant = evidenceCardVariant(node.type);
  const isDragging = !!data.isDragging;
  const isSelectedOrDragging = selected || isDragging;
  const borderWidth = isSelectedOrDragging ? 2 : 1;
  const borderColor = isSelectedOrDragging ? SELECTION_BORDER_COLOR : style.border;
  const isConclusion = node.type === 'conclusion';
  const isInterpretation = variant === 'interpretation';

  // Short label, unique within the canvas
  const shortId = formatNodeLabel(node, ordinal);

  // Top accent bar color: always the idea's type (or its family), so selection is carried by the border alone
  const topAccentColor = typeColor(node.type);

  return (
    <div
      className="group relative transition-shadow duration-150"
      style={{
        border: `${borderWidth}px solid ${borderColor}`,
        background: 'rgb(var(--panel))',
        color: style.text,
        borderRadius: 8,
        boxShadow: 'none',
        width: 290,
        minWidth: 260,
        maxWidth: 320,
        padding: 0,
        overflow: 'visible',
      }}
      data-testid={`node-card-${node.id}`}
      data-node-type={node.type}
      data-card-variant={variant ?? undefined}
      data-selected={selected ? 'true' : 'false'}
    >
      {/* Actions float above the top-right corner on hover (hidden while dragging,
          where the drag badge takes that spot). */}
      {!isDragging && <HoverToolbar node={node} />}

      {/* Real-time dragging coordinate delta badge */}
      {isDragging && (
        <div
          className="absolute -top-7 right-0 z-30 font-sans text-[11px] px-2 py-0.5 rounded-[6px] flex items-center gap-2 pointer-events-none whitespace-nowrap"
          style={{
            background: 'rgb(var(--accent-deep))',
            color: 'rgb(var(--on-accent))',
            border: '1px solid rgb(var(--topic))',
          }}
        >
          <span>
            dx: {data.dx && data.dx >= 0 ? `+${data.dx}` : data.dx ?? 0}px, dy:{' '}
            {data.dy && data.dy >= 0 ? `+${data.dy}` : data.dy ?? 0}px
          </span>
          <span className="text-[#a0c4ff]">Shift snaps</span>
        </div>
      )}

      <SideHandles />

      {/* Top colored accent bar (distinct structural motifs for theme and interpretation) */}
      <TopAccentBar color={topAccentColor} variant={variant} />

      {/* Card body. The whole card is a drag surface; the toolbar buttons stop their own mousedown. */}
      <div className="p-3 flex flex-col gap-2">
        {variant === 'source' ? (
          <SourceCardContent node={node} />
        ) : (
          <Header node={node} isConclusion={isConclusion} isTheme={variant === 'theme'} />
        )}

        <BodyPreview
          body={node.body}
          isConclusion={isConclusion}
          isInterpretation={isInterpretation}
        />

        {/* Image / Asset preview */}
        {node.images.length > 0 && (
          <div className="relative w-full h-[115px] bg-black rounded-[6px] overflow-hidden border border-rule flex items-center justify-center my-0.5">
            <img
              src={node.images[0]?.dataUrl}
              alt="Attached Visual"
              className="w-full h-full object-cover"
            />
            <div className="absolute bottom-0 inset-x-0 bg-black/75 px-2 py-0.5 flex items-center justify-between font-sans text-[11px] text-white tracking-wider">
              <span>Visual Asset • Reference</span>
            </div>
          </div>
        )}

        {/* Card Footer: Metadata, Branch Stats, and Clean Collapsed Badge */}
        <div className="flex items-center justify-between pt-1.5 border-t border-rule font-sans text-[11px] text-muted tracking-wide select-none">
          <span className="inline-flex items-center gap-2">
            {shortId}
            {node.source && <SourceBadge source={node.source} />}
            {node.provenance.origin === 'ai' && node.provenance.ai.rationale && (
              <span
                className="inline-flex items-center px-1 rounded-[6px] bg-sunken text-ink-3"
                title={node.provenance.ai.rationale.justification}
                data-testid="node-rationale-badge"
              >
                Rationale
              </span>
            )}
            <DocCountBadge nodeId={node.id} />
            <NodeCommentBadge nodeId={node.id} />
          </span>
          {node.collapsed || showsHiddenBadge ? (
            <CollapseBadge nodeId={node.id} />
          ) : (
            <span>
              {connectionCount > 0
                ? `${connectionCount} ${connectionCount === 1 ? 'connection' : 'connections'}`
                : ''}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

const SIDES: ReadonlyArray<readonly [Side, RFPosition]> = [
  ['top', RFPosition.Top],
  ['right', RFPosition.Right],
  ['bottom', RFPosition.Bottom],
  ['left', RFPosition.Left],
];

/** Source and target handles on all four sides. Styled by `.rf-handle` in `app/index.css`. */
function SideHandles(): JSX.Element {
  return (
    <>
      {SIDES.map(([side, position]) => (
        <Fragment key={side}>
          <Handle
            id={`target-${side}`}
            type="target"
            position={position}
            isConnectableStart={false}
            isConnectableEnd
            className={`rf-handle rf-handle-${side}`}
            data-testid={`handle-target-${side}`}
          />
          <Handle
            id={`source-${side}`}
            type="source"
            position={position}
            isConnectableStart
            isConnectableEnd
            className={`rf-handle rf-handle-${side} rf-handle-source`}
            data-testid={`handle-source-${side}`}
          />
        </Fragment>
      ))}
    </>
  );
}

export const NodeCard = memo(NodeCardImpl);
NodeCard.displayName = 'NodeCard';

/* -------------------------------------------------------------------------- */
/* TopAccentBar — Distinct structural accent per Evidence family variant      */
/* -------------------------------------------------------------------------- */

function TopAccentBar({
  color,
  variant,
}: {
  readonly color: string;
  readonly variant: EvidenceCardVariant | null;
}): JSX.Element {
  if (variant === 'theme') {
    return (
      <div data-testid="card-accent-theme">
        <div
          style={{
            height: 3,
            width: '100%',
            background: color,
            borderTopLeftRadius: 2,
            borderTopRightRadius: 2,
          }}
        />
        <div
          style={{
            height: 2,
            width: '100%',
            background: 'rgb(var(--panel))',
          }}
        />
        <div
          style={{
            height: 1,
            width: '100%',
            background: 'rgb(var(--evidence) / 0.45)',
          }}
        />
      </div>
    );
  }
  if (variant === 'interpretation') {
    return (
      <div
        data-testid="card-accent-interpretation"
        style={{
          height: 3,
          width: '100%',
          backgroundImage: 'repeating-linear-gradient(90deg, rgb(var(--evidence)) 0 6px, transparent 6px 9px)',
          borderTopLeftRadius: 2,
          borderTopRightRadius: 2,
        }}
      />
    );
  }
  return (
    <div
      data-testid={variant === 'source' ? 'card-accent-source' : undefined}
      style={{
        height: 3,
        width: '100%',
        background: color,
        borderTopLeftRadius: 2,
        borderTopRightRadius: 2,
      }}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* SourceCardContent — Reactive Source_Card header + library status           */
/* -------------------------------------------------------------------------- */

function SourceCardContent({ node }: { readonly node: Node }): JSX.Element {
  const entryId = libraryEntryIdOf(node);
  const entry = useLibraryStore((s) =>
    entryId ? s.entries.find((e) => e.id === entryId) : undefined,
  );
  const inclusion = useLibraryStore((s) => {
    if (!entryId || !s.activeProjectId) return undefined;
    return s.inclusionsByProject[s.activeProjectId]?.find((i) => i.entryId === entryId);
  });

  const metaTitle = entry ? extractPublicationTitle(entry.metadata) : '';
  const displayTitle = entry ? metaTitle || node.title : node.title;
  const authors = entry ? extractPublicationAuthors(entry.metadata) : '';
  const year = entry ? extractPublicationYear(entry.metadata) : '';
  const hasBibMeta = authors.length > 0 || year.length > 0;

  return (
    <div className="flex flex-col gap-1.5">
      {/* Upper metadata row: Type Pill + Evidence check badge */}
      <div className="flex flex-row items-center justify-between gap-1">
        <div className="flex items-center gap-1.5">
          <TypeBadge type={node.type} />
        </div>
        <EvidenceBadge nodeId={node.id} />
      </div>

      {/* Title (empty when Publication_Metadata lacks title on a linked entry, Req 13.1) */}
      <div
        className="font-sans leading-tight"
        data-testid="node-title"
        style={{
          fontSize: '16.5px',
          fontWeight: 500,
          color: 'rgb(var(--ink-strong))',
          letterSpacing: '-0.01em',
          wordBreak: 'break-word',
        }}
      >
        {displayTitle ? (
          displayTitle
        ) : entry ? null : (
          <span style={{ opacity: 0.45, fontStyle: 'italic' }}>Untitled idea</span>
        )}
      </div>

      {/* Authors & publication year from Publication_Metadata */}
      {hasBibMeta && (
        <div
          className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-sans text-[12px] leading-[17px] text-ink-3"
          data-testid="source-card-bib"
        >
          {authors && (
            <span className="break-words" data-testid="source-card-authors">
              {authors}
            </span>
          )}
          {authors && year && <span aria-hidden="true">·</span>}
          {year && (
            <span className="font-sans text-[11px] text-muted" data-testid="source-card-year">
              {year}
            </span>
          )}
        </div>
      )}

      {/* Reactive Library_Store status row (Requirements 6.5, 6.6, 13.7) */}
      {entry && (
        <div
          className="flex flex-wrap items-center gap-1 pt-1.5 border-t border-rule font-sans text-[11px] leading-[12px] tracking-[0.04em]"
          data-testid="source-card-status"
        >
          <span
            className="inline-flex items-center px-1.5 py-[1px] rounded-[6px] border border-rule bg-sunken text-ink-2"
            data-testid="source-card-verification"
          >
            {verificationStatusLabel(entry.verificationStatus)}
          </span>
          <span
            className={`inline-flex items-center px-1.5 py-[1px] rounded-[6px] border ${
              entry.contentState === 'metadata-only'
                ? 'border-dashed border-ink-3 bg-panel-2 text-ink'
                : entry.contentState === 'failed'
                  ? 'border-danger/40 bg-danger-soft text-danger'
                  : 'border-rule bg-sunken text-ink-2'
            }`}
            data-testid="source-card-content-state"
          >
            {sourceCardContentStateLabel(entry.contentState)}
          </span>
          <span
            className="inline-flex items-center px-1.5 py-[1px] rounded-[6px] border border-rule bg-panel text-ink-3"
            data-testid="source-card-quality"
          >
            Quality: {qualityLabel(entry.sourceQuality)}
          </span>
          <span
            className="inline-flex items-center px-1.5 py-[1px] rounded-[6px] border border-rule bg-panel text-ink-3"
            data-testid="source-card-relevance"
          >
            Relevance: {relevanceLabel(inclusion?.relevance ?? 'not-assessed')}
          </span>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Header                                                                     */
/* -------------------------------------------------------------------------- */

interface HeaderProps {
  readonly node: Node;
  readonly isConclusion: boolean;
  readonly isTheme?: boolean;
}

function Header({ node, isConclusion, isTheme = false }: HeaderProps): JSX.Element {
  return (
    <div
      className={`flex flex-col gap-1.5 ${isTheme ? '-mx-3 -mt-3 px-3 pt-2.5 pb-2 border-b border-rule' : ''}`}
      style={isTheme ? { background: 'rgb(var(--evidence) / 0.05)' } : undefined}
    >
      {/* Upper metadata row: Type Pill */}
      <div className="flex flex-row items-center justify-between gap-1">
        <div className="flex items-center gap-1.5">
          <TypeBadge type={node.type} />
        </div>
        <EvidenceBadge nodeId={node.id} />
      </div>

      {/* Title */}
      <div
        className={`font-sans leading-tight ${isConclusion ? 'italic' : ''}`}
        data-testid="node-title"
        style={{
          fontSize: '16.5px',
          fontWeight: isTheme ? 600 : 500,
          color: 'rgb(var(--ink-strong))',
          letterSpacing: '-0.01em',
          wordBreak: 'break-word',
        }}
      >
        {node.title || (
          <span style={{ opacity: 0.45, fontStyle: 'italic' }}>
            Untitled idea
          </span>
        )}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* TypeBadge — Architectural classification tag                               */
/* -------------------------------------------------------------------------- */

/** The type's name in small sans capitals, in its type or family colour (D11). */
function TypeBadge({ type }: { readonly type: Node['type'] }): JSX.Element {
  const token = typeColorToken(type);
  const color = `rgb(var(--${token}))`;
  return (
    <div
      className="inline-flex items-center gap-1 select-none font-sans"
      style={{
        fontSize: '11px',
        lineHeight: '15px',
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        fontWeight: 600,
        padding: '2px 5px',
        borderRadius: 6,
        background: `rgb(var(--${token}) / ${token === 'finding' ? 0.1 : 0.08})`,
        color,
        border: `1px solid ${color}`,
      }}
      data-testid="node-type-label"
    >
      <span
        style={{
          width: 4,
          height: 4,
          borderRadius: '50%',
          background: color,
        }}
      />
      {nodeTypeLabel(type).toUpperCase()}
    </div>
  );
}

/**
 * Evidence checks for this idea ("No evidence", "Open question", "Not used").
 * Selects strings, so the card re-renders only when its own issues change.
 */
function EvidenceBadge({ nodeId }: { readonly nodeId: UUID }): JSX.Element | null {
  const library = useLibraryStore((s) => s.libraryGraphView);
  const label = useCanvasStore((s) =>
    badgeIssuesFor(graphWithLibrary(s.canvas, library), nodeId)
      .map((i) => i.label)
      .join(' · '),
  );
  const hint = useCanvasStore((s) =>
    badgeIssuesFor(graphWithLibrary(s.canvas, library), nodeId)
      .map((i) => i.hint)
      .join('\n'),
  );
  const ruleIds = useCanvasStore((s) =>
    badgeIssuesFor(graphWithLibrary(s.canvas, library), nodeId)
      .map((i) => i.ruleId)
      .join(','),
  );
  if (label === '') return null;
  return (
    <span
      className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded-[6px] font-sans text-[11px] leading-[12px] tracking-[0.04em] bg-danger-soft text-danger border border-dashed border-danger/40 select-none whitespace-nowrap"
      title={hint}
      data-testid="node-evidence-badge"
      data-rule-ids={ruleIds}
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      </svg>
      {label}
    </span>
  );
}

/** Where the idea came from, in a word: the site, publication or first author. */
function SourceBadge({ source }: { readonly source: NonNullable<Node['source']> }): JSX.Element {
  let label = source.container ?? source.authors?.[0] ?? '';
  if (!label && source.url) {
    try {
      label = new URL(source.url).hostname.replace(/^www\./, '');
    } catch {
      label = 'Source';
    }
  }
  return (
    <span
      className="inline-flex items-center gap-1 px-1 rounded-[6px] bg-sunken text-ink-3 max-w-[120px]"
      title={source.title ? `Source: ${source.title}` : 'Has a source'}
      data-testid="node-source-badge"
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true" className="shrink-0">
        <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
        <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      </svg>
      <span className="truncate">{label || 'Source'}</span>
    </span>
  );
}

/** "In 2 docs": how many research documents cite this idea. */
function DocCountBadge({ nodeId }: { readonly nodeId: UUID }): JSX.Element | null {
  const count = useDocLinksStore((s) => s.byIdea[nodeId]?.length ?? 0);
  if (count === 0) return null;
  return (
    <span
      className="inline-flex items-center gap-1 px-1 rounded-[6px] bg-sunken text-ink-3"
      title={`Cited in ${count} ${count === 1 ? 'document' : 'documents'}`}
      data-testid="node-doc-count"
    >
      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
      In {count} {count === 1 ? 'doc' : 'docs'}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* BodyPreview                                                                */
/* -------------------------------------------------------------------------- */

interface BodyPreviewProps {
  readonly body: string;
  readonly isConclusion: boolean;
  readonly isInterpretation?: boolean;
}

function BodyPreview({ body, isConclusion, isInterpretation = false }: BodyPreviewProps): JSX.Element | null {
  if (body.trim().length === 0) return null;
  return (
    <div
      className={`mt-0.5 leading-[20px] font-sans ${isConclusion || isInterpretation ? 'italic' : ''} ${
        isInterpretation ? 'pl-2.5 border-l-2' : ''
      }`}
      data-testid="node-body-preview"
      style={{
        fontSize: '13px',
        color: 'rgb(var(--ink-read))',
        ...(isInterpretation ? { borderLeftColor: 'rgb(var(--evidence) / 0.65)' } : {}),
        // About three lines; longer notes fade out rather than cut mid-line.
        maxHeight: 62,
        overflow: 'hidden',
        overflowWrap: 'anywhere',
        WebkitMaskImage: 'linear-gradient(to bottom, black 70%, transparent)',
        maskImage: 'linear-gradient(to bottom, black 70%, transparent)',
      }}
    >
      <MarkdownText source={body} />
    </div>
  );
}
