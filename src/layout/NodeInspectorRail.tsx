import { useMemo, useState } from 'react';
import {
  allowedRelations,
  badgeIssuesByEdge,
  badgeIssuesByNode,
  canvasActions,
  graphWithLibrary,
  isRelationAllowed,
  nodeFingerprint,
  nodeLabel,
  nodeOrdinals,
  nodeTypeLabel,
  relationLabel,
  useCanvasStore,
  useDocLinksStore,
} from '../data';
import type { Edge, Issue, Node, PassageAnchor, RelationType, RuleId, Side, Source, UUID } from '../data';
import type { EvidenceItem } from '../lib/evidence-record';
import { useLibraryStore } from '../library';
import type { LibraryEntryDetail } from '../library';
import { needsPassagePrompt, sourceCardForEvidenceEdge } from '../canvas';
import type { DragState } from '../canvas';
import type { SaveStatus } from '../lib/save-queue';
import { formatReference } from '../lib/citation';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FeedbackPanel } from '../comments';
import { IDEA_DRAG_MIME, MarkdownText, SourceCardInspector, typeColor } from '../nodes';
import { ImageMosaic } from './ImageGallery';

export interface NodeInspectorRailProps {
  readonly onOpenEditor?: ((nodeId: UUID) => void) | undefined;
  /** No longer used by the read-only inspector; kept so callers still compile. */
  readonly onAddChild?: (parentId: UUID) => void;
  readonly onClose?: () => void;
  readonly dragInfo?: DragState | null;
  /** State of the project's save pipeline; drives the "Saved" indicator. */
  readonly saveStatus?: SaveStatus;
  /** Open a document and show where it cites `nodeId`. */
  readonly onOpenDocumentAt?: (documentId: string, nodeId: UUID) => void;
  /** Insert the idea's card into the open document (set only while one is open). */
  readonly onInsertInDocument?: ((nodeId: UUID) => void) | undefined;
  /** Start a new document from this idea and the ideas below it. */
  readonly onDraftFromBranch?: ((nodeId: UUID) => void) | undefined;
  /** Have AI write a document from this idea and the ideas below it. */
  readonly onDraftWithAi?: ((nodeId: UUID) => void) | undefined;
  /** An AI draft is being written. */
  readonly isDraftingWithAi?: boolean;
  /** Research a question card on the web with AI (shown on question cards). */
  readonly onResearchWithAi?: ((nodeId: UUID) => void) | undefined;
  /** A research run is in progress. */
  readonly isResearching?: boolean;
  /** Caption the idea's images with AI; `all` describes ones already described again. */
  readonly onDescribeImages?: ((nodeId: UUID, all: boolean) => void) | undefined;
  /** Images are being described. */
  readonly isDescribingImages?: boolean;
  /** Open an idea's source address in the reader. */
  readonly onReadSource?: ((url: string) => void) | undefined;
  /** Place an accepted/verified Evidence_Item from a selected Source_Card onto the canvas. */
  readonly onPlaceEvidenceItem?: ((item: EvidenceItem, entry: LibraryEntryDetail) => void) | undefined;
  /** Open the Passage_Prompt for an evidence connector from a Source_Card (Req 10.10). */
  readonly onRequestPassagePrompt?: ((edgeId: UUID) => void) | undefined;
  /** Open a connector's stored Passage_Anchor in the Source_Reader (Req 10.7). */
  readonly onOpenPassageAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  /** Open Stage 7 Compare with literature for a researcher finding (M3). */
  readonly onCompareWithLiterature?: ((findingId: UUID) => void) | undefined;
  /** Shared project: read and comment, but never edit the graph. */
  readonly readOnly?: boolean;
  readonly projectId?: string;
  readonly canComment?: boolean;
  readonly isOwner?: boolean;
}

const SAVE_LABELS: Record<SaveStatus, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  error: 'Not saved — retrying',
};

function SaveIndicator({ status }: { readonly status: SaveStatus }): JSX.Element {
  return (
    <div
      className="flex items-center gap-1.5 font-mono text-[9px] text-muted"
      role="status"
      data-testid="save-status"
      data-status={status}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${
          status === 'error' ? 'bg-danger-fill' : status === 'saving' ? 'bg-muted' : 'bg-accent'
        }`}
      />
      <span className={status === 'error' ? 'text-danger' : undefined}>{SAVE_LABELS[status]}</span>
    </div>
  );
}

/** Small uppercase heading over a section of the read-only view. */
function SectionLabel({ children }: { readonly children: string }): JSX.Element {
  return (
    <h3 className="m-0 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-faint">{children}</h3>
  );
}

const SIDE_OPTIONS: readonly Side[] = ['top', 'right', 'bottom', 'left'];

/**
 * What the selected connector means. Lists the relations the validity map
 * allows for its two cards, read from the first card to the second, plus the
 * current relation when it does not fit (it stays until the person changes it).
 */
function RelationPicker({
  edge,
  from,
  to,
  onRequestPassagePrompt,
  readOnly = false,
}: {
  readonly edge: Edge;
  readonly from: Node;
  readonly to: Node;
  readonly onRequestPassagePrompt?: ((edgeId: UUID) => void) | undefined;
  readonly readOnly?: boolean;
}): JSX.Element {
  const fits = isRelationAllowed(edge.relationType, from.type, to.type);
  const options: RelationType[] = allowedRelations(from.type, to.type);
  if (!fits) options.unshift(edge.relationType);
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-center justify-between gap-2">
        <span className="text-muted text-[8.5px] uppercase">Relation</span>
        {readOnly ? (
          <span className="font-mono text-[9px] text-ink">
            {relationLabel(edge.relationType, from.type, to.type)}
          </span>
        ) : (
        <select
          value={edge.relationType}
          onChange={(e) => {
            const nextRelation = e.target.value as RelationType;
            canvasActions.setEdgeRelation(edge.id, nextRelation);
            if (needsPassagePrompt({ ...edge, relationType: nextRelation }, [from, to])) {
              onRequestPassagePrompt?.(edge.id);
            }
          }}
          className="font-mono text-[9px] bg-panel border border-rule rounded-[2px] px-1 py-0.5 text-ink focus:outline-none focus:border-topic cursor-pointer"
          data-testid="connector-relation"
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {relationLabel(option, from.type, to.type)}
            </option>
          ))}
        </select>
        )}
      </label>
      {!fits && (
        <p
          className="m-0 border border-dashed border-danger/40 bg-danger-soft rounded-[2px] px-2 py-1.5 text-danger text-[9px] leading-[13px]"
          data-testid="connector-relation-invalid"
        >
          “{relationLabel(edge.relationType, from.type, to.type)}” does not fit these card types ({nodeTypeLabel(from.type)} →{' '}
          {nodeTypeLabel(to.type)}). Pick a relation that does.
        </p>
      )}
    </div>
  );
}

/** Details of the selected connector: its two cards, its relation, the sides it attaches to, and a remove button. */
function ConnectorPanel({
  edge,
  byId,
  labelOf,
  nameOf,
  edgeIssues,
  onRequestPassagePrompt,
  onOpenPassageAnchor,
  readOnly = false,
}: {
  readonly edge: Edge;
  readonly byId: ReadonlyMap<UUID, Node>;
  readonly labelOf: (node: Node) => string;
  readonly nameOf: (node: Node) => string;
  readonly edgeIssues: readonly Issue[];
  readonly onRequestPassagePrompt?: ((edgeId: UUID) => void) | undefined;
  readonly onOpenPassageAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  readonly readOnly?: boolean;
}): JSX.Element {
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const from = byId.get(edge.source);
  const to = byId.get(edge.target);
  const endpoints: readonly Node[] = from && to ? [from, to] : [];
  const hasSourceEvidenceSubject = endpoints.length === 2 && sourceCardForEvidenceEdge(edge, endpoints) !== null;
  const canAnchorEdge =
    edge.anchor === undefined &&
    (edgeIssues.some((i) => i.ruleId === 'evidence-edge-unanchored') ||
      (endpoints.length === 2 && needsPassagePrompt(edge, endpoints)));
  const row = (
    label: string,
    node: Node | undefined,
    side: Side,
    key: 'sourceSide' | 'targetSide',
    pinned: boolean,
  ) => (
    <div className="flex items-center justify-between gap-2">
      <div className="flex flex-col min-w-0">
        <span className="text-muted text-[8.5px] uppercase">
          {label} · {pinned ? 'pinned' : 'auto'}
        </span>
        <span className="font-semibold text-ink truncate" title={node ? nameOf(node) : undefined}>
          {node ? `${labelOf(node)} ${nameOf(node)}` : 'missing'}
        </span>
      </div>
      <select
        value={side}
        disabled={readOnly}
        onChange={(e) =>
          canvasActions.updateEdge(edge.id, {
            source: edge.source,
            target: edge.target,
            sourceSide: edge.sourceSide,
            targetSide: edge.targetSide,
            [key]: e.target.value as Side,
            // Choosing a side pins that end.
            [key === 'sourceSide' ? 'sourcePinned' : 'targetPinned']: true,
          })
        }
        className="font-mono text-[9px] bg-panel border border-rule rounded-[2px] px-1 py-0.5 text-ink focus:outline-none focus:border-topic cursor-pointer"
        aria-label={`${label} side`}
        data-testid={`connector-${key}`}
      >
        {SIDE_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  );
  return (
    <div className="flex flex-col gap-3" data-testid="connector-panel">
      <div className="border border-rule bg-paper rounded-[2px] p-2.5 flex flex-col gap-2.5 font-mono text-[9.5px]">
        {row('From', from, edge.sourceSide, 'sourceSide', edge.sourcePinned)}
        {row('To', to, edge.targetSide, 'targetSide', edge.targetPinned)}
        {from && to && (
          <RelationPicker
            edge={edge}
            from={from}
            to={to}
            onRequestPassagePrompt={onRequestPassagePrompt}
            readOnly={readOnly}
          />
        )}
      </div>
      {edge.anchor && (
        <section
          className="border border-rule bg-paper rounded-[2px] p-2.5 flex flex-col gap-1.5"
          data-testid="connector-anchor"
        >
          <div className="flex items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-[0.06em] text-muted">
            <span>Passage anchor</span>
            <span>p. {edge.anchor.page}</span>
          </div>
          <blockquote className="m-0 pl-2.5 border-l-2 border-topic font-serif italic text-[12.5px] leading-[18px] text-ink-3 whitespace-pre-wrap">
            {edge.anchor.quote}
          </blockquote>
          <div className="flex items-center gap-3 pt-0.5">
            {onOpenPassageAnchor && (
              <button
                type="button"
                onClick={() => onOpenPassageAnchor(edge.anchor!)}
                className="font-mono text-[10px] text-topic hover:underline cursor-pointer"
                data-testid="btn-connector-read-passage"
              >
                Read passage
              </button>
            )}
            {!readOnly && onRequestPassagePrompt && hasSourceEvidenceSubject && (
              <button
                type="button"
                onClick={() => onRequestPassagePrompt(edge.id)}
                className="font-mono text-[10px] text-muted hover:text-ink hover:underline cursor-pointer"
                data-testid="btn-anchor-connector"
              >
                Change passage
              </button>
            )}
          </div>
        </section>
      )}
      {!readOnly && canAnchorEdge && onRequestPassagePrompt && (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onRequestPassagePrompt(edge.id)}
          className="font-mono text-[10px] h-8 justify-center"
          data-testid="btn-anchor-connector"
        >
          Anchor to passage
        </Button>
      )}
      <p className="font-serif text-[12px] leading-[18px] text-ink-3 m-0">
        With the connector selected, drag either end to attach it to another card or side. A side you pick stays pinned when the card moves; double-click the connector, or use Auto-route, to let it follow the facing sides again.
      </p>
      {!readOnly && (
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={!edge.sourcePinned && !edge.targetPinned}
            onClick={() => canvasActions.autoRouteEdge(edge.id)}
            className="font-mono text-[10px] h-8 justify-center"
            data-testid="btn-auto-route"
          >
            Auto-route
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => setConfirmingRemove(true)}
            className="font-mono text-[10px] h-8 justify-center"
            data-testid="btn-remove-connector"
          >
            Remove connector
          </Button>
        </>
      )}

      {confirmingRemove && (
        <ConfirmDialog
          testId="confirm-remove-connector"
          confirmTestId="btn-confirm-remove-connector"
          title="Remove this connection?"
          description="The two ideas stay on the canvas."
          confirmLabel="Remove connection"
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() => {
            setConfirmingRemove(false);
            canvasActions.removeEdge(edge.id);
          }}
        />
      )}
    </div>
  );
}

/** Where the idea came from: the reference (APA), the quoted passage and a link out. */
function SourceSection({
  source,
  onRead,
}: {
  readonly source: Source;
  readonly onRead?: ((url: string) => void) | undefined;
}): JSX.Element {
  const href = source.doi ? `https://doi.org/${source.doi}` : source.url;
  return (
    <section className="flex flex-col gap-2" data-testid="inspector-source">
      <SectionLabel>Source</SectionLabel>
      <p className="m-0 font-serif text-[13.5px] leading-[20px] text-ink break-words" data-testid="inspector-source-reference">
        {formatReference(source, 'apa').map((r, i) => (r.italic ? <em key={i}>{r.text}</em> : <span key={i}>{r.text}</span>))}
      </p>
      {source.quote && (
        <blockquote className="m-0 pl-3 border-l-2 border-finding font-serif italic text-[13.5px] leading-[20px] text-ink-3 whitespace-pre-wrap">
          {source.quote}
        </blockquote>
      )}
      {href && (
        <div className="flex items-center gap-3">
          {onRead && source.url && (
            <button
              type="button"
              onClick={() => onRead(source.url!)}
              className="font-mono text-[10px] text-topic hover:underline cursor-pointer"
              data-testid="inspector-source-read"
            >
              Read in Root
            </button>
          )}
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-[10px] text-topic hover:underline"
            data-testid="inspector-source-link"
          >
            Open source ↗
          </a>
        </div>
      )}
    </section>
  );
}

/** Literature comparisons (`consistent-with` / `conflicts-with`) and Compare CTA on researcher Finding cards (M3). */
function FindingLiteratureSection({
  node,
  edges,
  byId,
  onOpenPassageAnchor,
  onCompareWithLiterature,
}: {
  readonly node: Node;
  readonly edges: readonly Edge[];
  readonly byId: ReadonlyMap<UUID, Node>;
  readonly onOpenPassageAnchor?: ((anchor: PassageAnchor) => void) | undefined;
  readonly onCompareWithLiterature?: ((findingId: UUID) => void) | undefined;
}): JSX.Element | null {
  const links = edges.filter(
    (e) =>
      (e.relationType === 'consistent-with' || e.relationType === 'conflicts-with') &&
      (e.source === node.id || e.target === node.id),
  );
  if (links.length === 0 && !onCompareWithLiterature) return null;

  return (
    <section className="flex flex-col gap-2" data-testid="inspector-literature-comparisons">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>Literature comparisons</SectionLabel>
        {onCompareWithLiterature && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onCompareWithLiterature(node.id)}
            className="font-mono text-[9.5px] h-7"
            data-testid="inspector-compare-literature"
          >
            Compare with literature
          </Button>
        )}
      </div>
      {links.length === 0 ? (
        <p className="m-0 font-serif text-[12.5px] italic text-faint">
          Not compared against accepted literature yet.
        </p>
      ) : (
        <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
          {links.map((edge) => {
            const otherId = edge.source === node.id ? edge.target : edge.source;
            const other = byId.get(otherId);
            const anchor =
              edge.anchor ?? (other?.provenance.origin === 'extracted' ? other.provenance.anchor : undefined);
            const isConflict = edge.relationType === 'conflicts-with';
            return (
              <li
                key={edge.id}
                className="border border-rule rounded-[2px] bg-paper p-2 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`font-mono text-[9px] uppercase tracking-wide ${
                      isConflict ? 'text-question' : 'text-finding'
                    }`}
                  >
                    {isConflict ? 'Conflicts with' : 'Consistent with'}
                  </span>
                  <span className="font-serif text-[12.5px] text-ink-strong truncate">
                    {other?.title.trim() || 'Literature card'}
                  </span>
                </div>
                {anchor && (
                  <button
                    type="button"
                    onClick={() => onOpenPassageAnchor?.(anchor)}
                    className="text-left border-l-2 border-rule-strong pl-2 py-0.5 hover:bg-sunken rounded-r-[2px] cursor-pointer bg-transparent border-t-0 border-r-0 border-b-0"
                  >
                    <span className="block font-mono text-[9.5px] text-muted">p. {anchor.page}</span>
                    <span className="block font-serif text-[12px] italic text-ink-read">“{anchor.quote}”</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A link that selects another idea on the canvas. */
function IdeaLink({ node, label }: { readonly node: Node; readonly label: string }): JSX.Element {
  return (
    <button
      type="button"
      onClick={() => canvasActions.select(node.id)}
      className="w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-[2px] border border-rule bg-paper hover:border-ink hover:bg-sunken transition-colors cursor-pointer font-serif text-[13.5px] text-ink"
      data-testid="evidence-idea-link"
    >
      <span className="font-mono text-[9px] text-muted shrink-0">{label}</span>
      <span className="truncate">{node.title || 'Untitled idea'}</span>
    </button>
  );
}

/** The selected idea's evidence checks, each with what to do about it. */
function EvidenceSection({
  issues,
  byId,
  labelOf,
}: {
  readonly issues: readonly Issue[];
  readonly byId: ReadonlyMap<UUID, Node>;
  readonly labelOf: (node: Node) => string;
}): JSX.Element {
  return (
    <section className="flex flex-col gap-2" data-testid="inspector-evidence">
      <SectionLabel>Evidence check</SectionLabel>
      <ul className="m-0 p-0 list-none flex flex-col gap-2">
        {issues.map((issue) => (
          <li
            key={issue.ruleId}
            className="border border-dashed border-danger/40 bg-danger-soft rounded-[2px] p-2.5 flex flex-col gap-1.5"
            data-testid={`evidence-issue-${issueSlug(issue.ruleId)}`}
          >
            <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.06em] text-danger">
              {issue.label}
            </span>
            <p className="m-0 font-serif text-[13px] leading-[19px] text-ink">{issue.hint}</p>
            {/* The cards the issue points at, after the one it is about. */}
            {issue.nodeIds.slice(1).map((nid) => {
              const n = byId.get(nid);
              return n ? <IdeaLink key={nid} node={n} label={labelOf(n)} /> : null;
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The overview's groups, in order. `slug` names the group in test ids. */
const ISSUE_GROUPS: readonly { readonly ruleId: RuleId; readonly slug: string; readonly title: string }[] = [
  { ruleId: 'conclusion-unbacked', slug: 'unbacked', title: 'Conclusions with no evidence' },
  { ruleId: 'conclusion-open-question', slug: 'open-question', title: 'Conclusions resting on open questions' },
  { ruleId: 'finding-dangling', slug: 'dangling', title: 'Findings nothing uses' },
  { ruleId: 'rq-without-objective', slug: 'rq-without-objective', title: 'Research questions with no objective' },
  { ruleId: 'objective-without-rq', slug: 'objective-without-rq', title: 'Objectives no research question addresses' },
  { ruleId: 'objective-off-problem', slug: 'objective-off-problem', title: 'Objectives not tied to the problem' },
  { ruleId: 'hypothesis-without-variable', slug: 'hypothesis-without-variable', title: 'Hypotheses with no variables' },
  { ruleId: 'relation-invalid', slug: 'relation-invalid', title: "Cards with connectors that don't fit" },
  { ruleId: 'source-unresolved', slug: 'source-unresolved', title: 'Sources not included in this project' },
  { ruleId: 'anchor-unresolved', slug: 'anchor-unresolved', title: 'Cards with unavailable passages' },
  { ruleId: 'interpretation-underived', slug: 'interpretation-underived', title: 'Interpretations with no backing finding' },
  { ruleId: 'theme-without-evidence', slug: 'theme-without-evidence', title: 'Themes with no supporting evidence' },
];

/** Types some check looks at; the overview shows once the canvas holds one of them. */
const CHECKED_TYPES: ReadonlySet<string> = new Set([
  'conclusion',
  'finding',
  'research-question',
  'objective',
  'hypothesis',
  'source',
  'theme',
  'interpretation',
]);

/** Types only the problem-framing checks look at. */
const FRAMING_CHECKED: ReadonlySet<string> = new Set(['research-question', 'objective', 'hypothesis']);

const issueSlug = (ruleId: RuleId): string => ISSUE_GROUPS.find((g) => g.ruleId === ruleId)?.slug ?? ruleId;

/** Every evidence check on the canvas, grouped, for when no idea is selected. */
function EvidenceOverview({
  issues,
  byId,
  labelOf,
}: {
  readonly issues: ReadonlyMap<UUID, readonly Issue[]>;
  readonly byId: ReadonlyMap<UUID, Node>;
  readonly labelOf: (node: Node) => string;
}): JSX.Element {
  const framing = [...byId.values()].some((n) => FRAMING_CHECKED.has(n.type));
  const groups = ISSUE_GROUPS.map(({ ruleId, slug, title }) => ({
    slug,
    title,
    nodes: [...issues]
      .filter(([, list]) => list.some((i) => i.ruleId === ruleId))
      .map(([id]) => byId.get(id))
      .filter((n): n is Node => n !== undefined),
  })).filter((g) => g.nodes.length > 0);

  return (
    <section className="flex flex-col gap-3 text-left" data-testid="evidence-overview">
      <SectionLabel>Evidence check</SectionLabel>
      {groups.length === 0 ? (
        <p className="m-0 font-serif text-[13px] leading-[19px] text-ink-3" data-testid="evidence-all-clear">
          {framing
            ? 'Every check passes: research questions, objectives and hypotheses are linked, and the argument is backed.'
            : 'Every conclusion has a finding behind it, and every finding is part of the argument.'}
        </p>
      ) : (
        groups.map((g) => (
          <div key={g.slug} className="flex flex-col gap-1.5" data-testid={`evidence-group-${g.slug}`}>
            <span className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-danger">
              {g.title} · {g.nodes.length}
            </span>
            {g.nodes.map((n) => (
              <IdeaLink key={n.id} node={n} label={labelOf(n)} />
            ))}
          </div>
        ))
      )}
    </section>
  );
}

/**
 * The inspector shows the selected idea as a clean read-only page: its type,
 * a large title, its notes and images. Changes are made in the
 * editor, opened with the edit button in the top-right corner. A selected
 * connector gets its own panel.
 */
export function NodeInspectorRail({
  onOpenEditor,
  onClose,
  dragInfo,
  saveStatus = 'saved',
  onOpenDocumentAt,
  onInsertInDocument,
  onDraftFromBranch,
  onDraftWithAi,
  isDraftingWithAi = false,
  onResearchWithAi,
  isResearching = false,
  onDescribeImages,
  isDescribingImages = false,
  onReadSource,
  onPlaceEvidenceItem,
  onRequestPassagePrompt,
  onOpenPassageAnchor,
  onCompareWithLiterature,
  readOnly = false,
  projectId,
  canComment = false,
  isOwner = false,
}: NodeInspectorRailProps): JSX.Element {
  const canvas = useCanvasStore((s) => s.canvas);
  const library = useLibraryStore((s) => s.libraryGraphView);
  const selectionId = useCanvasStore((s) => s.selection.nodeId);
  const selectedEdgeId = useCanvasStore((s) => s.selection.edgeId);

  // Indexes built once per canvas/library change, not once per lookup.
  const { byId, ordinals, issues, edgeIssues } = useMemo(() => {
    const graph = graphWithLibrary(canvas, library);
    return {
      byId: new Map(canvas.nodes.map((n) => [n.id, n])),
      ordinals: nodeOrdinals(canvas),
      issues: badgeIssuesByNode(graph),
      edgeIssues: badgeIssuesByEdge(graph),
    };
  }, [canvas, library]);

  const selectedNode: Node | undefined = selectionId ? byId.get(selectionId) : undefined;
  const citingDocs = useDocLinksStore((st) => (selectionId ? st.byIdea[selectionId] : undefined));
  const docTitles = useDocLinksStore((st) => st.titles);
  const regionsByDoc = useDocLinksStore((st) => st.regionsByDoc);
  const selectedFingerprint = selectedNode ? nodeFingerprint(selectedNode) : null;
  const staleDocIds = useMemo(() => {
    const out = new Set<string>();
    if (!selectedNode || !selectedFingerprint) return out;
    for (const [docId, regs] of Object.entries(regionsByDoc)) {
      if (regs.some((r) => r.nodeId === selectedNode.id && r.nodeFingerprint !== selectedFingerprint)) {
        out.add(docId);
      }
    }
    return out;
  }, [regionsByDoc, selectedFingerprint, selectedNode]);
  const linkedDocIds = useMemo(() => {
    const set = new Set<string>(citingDocs ?? []);
    if (selectedNode) {
      for (const [docId, regs] of Object.entries(regionsByDoc)) {
        if (regs.some((r) => r.nodeId === selectedNode.id)) set.add(docId);
      }
    }
    return [...set];
  }, [citingDocs, regionsByDoc, selectedNode]);
  const selectedEdge: Edge | undefined =
    !selectedNode && selectedEdgeId ? canvas.edges.find((e) => e.id === selectedEdgeId) : undefined;
  const labelOf = (node: Node): string => nodeLabel(node, ordinals);
  const nameOf = (node: Node): string => node.title || 'Untitled idea';

  const isSelectedDragging = dragInfo && selectedNode && dragInfo.nodeId === selectedNode.id;
  const type = selectedNode
    ? { label: nodeTypeLabel(selectedNode.type), color: typeColor(selectedNode.type) }
    : null;

  return (
    <aside
      className="w-[360px] min-w-[360px] max-w-[360px] h-full bg-panel border-l border-rule flex flex-col justify-between shrink-0 select-none z-20 overflow-hidden box-border"
      style={{ boxShadow: 'none' }}
      data-testid="node-inspector-rail"
    >
      {/* Header: name of the pane, edit and close */}
      <div className="h-11 px-4 border-b border-rule flex items-center justify-between bg-panel shrink-0">
        <span className="font-mono text-[11px] font-medium tracking-[0.04em] uppercase text-ink whitespace-nowrap">
          Node Inspector
        </span>

        <div className="flex items-center gap-1 shrink-0">
          {selectedNode && onOpenEditor && (
            <button
              type="button"
              onClick={() => onOpenEditor(selectedNode.id)}
              className="h-7 pl-2 pr-2.5 inline-flex items-center gap-1.5 rounded-[4px] border border-rule-2 bg-panel font-mono text-[10px] text-ink hover:border-ink hover:bg-sunken transition-colors cursor-pointer"
              title="Edit this idea"
              aria-label="Edit this idea"
              data-testid="btn-inspector-edit"
            >
              <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
              </svg>
              Edit
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-[2px] text-muted hover:text-ink-strong hover:bg-sunken transition-colors cursor-pointer"
              title="Collapse Inspector (Slide right)"
              aria-label="Collapse Inspector"
              data-testid="btn-close-inspector"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <path d="M15 3v18" />
                <path d="m10 15 3-3-3-3" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 px-5 py-5 flex flex-col gap-6 overflow-y-auto overflow-x-hidden select-text">
        {selectedNode && type ? (
          <>
            {/* Type and title */}
            <div className="flex flex-col gap-2.5">
              <span
                className="self-start inline-flex items-center gap-1.5 font-mono text-[9.5px] font-medium uppercase tracking-[0.08em]"
                style={{ color: type.color }}
                data-testid="inspector-type"
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: type.color }} aria-hidden="true" />
                {type.label}
              </span>
              <h2
                draggable={!readOnly}
                onDragStart={(e) => {
                  if (readOnly) return;
                  e.dataTransfer.setData(IDEA_DRAG_MIME, selectedNode.id);
                  e.dataTransfer.setData('text/plain', nameOf(selectedNode));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
                title={readOnly ? undefined : 'Drag into a document to embed this idea'}
                className={`m-0 font-serif text-[26px] font-medium leading-[1.2] break-words cursor-grab ${
                  selectedNode.title ? 'text-ink-strong' : 'text-faint italic'
                }`}
                data-testid="inspector-title"
              >
                {nameOf(selectedNode)}
              </h2>
            </div>

            {projectId && (
              <FeedbackPanel
                projectId={projectId}
                nodeId={selectedNode.id}
                canComment={canComment}
                isOwner={isOwner}
              />
            )}

            {issues.has(selectedNode.id) && (
              <EvidenceSection issues={issues.get(selectedNode.id) ?? []} byId={byId} labelOf={labelOf} />
            )}

            {selectedNode.type === 'source' && (
              <SourceCardInspector node={selectedNode} onPlaceItem={onPlaceEvidenceItem} />
            )}

            {selectedNode.type === 'finding' &&
              selectedNode.provenance.origin !== 'extracted' && (
                <FindingLiteratureSection
                  node={selectedNode}
                  edges={canvas.edges}
                  byId={byId}
                  onOpenPassageAnchor={onOpenPassageAnchor}
                  onCompareWithLiterature={onCompareWithLiterature}
                />
              )}

            {/* Notes */}
            <section className="flex flex-col gap-2">
              <SectionLabel>Notes</SectionLabel>
              {selectedNode.body.trim() ? (
                <MarkdownText
                  source={selectedNode.body}
                  className="m-0 font-serif text-[14px] leading-[22px] text-ink break-words"
                  testId="inspector-notes"
                />
              ) : (
                <p className="m-0 font-serif text-[13px] italic text-faint" data-testid="inspector-notes">
                  No notes yet.
                </p>
              )}
              {onResearchWithAi && selectedNode.type === 'question' && (
                <div className="pt-1">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onResearchWithAi(selectedNode.id)}
                    disabled={isResearching}
                    className="font-mono text-[10px] h-7"
                    title="Look this question up and suggest findings, each linked to its sources"
                    data-testid="btn-research-with-ai"
                  >
                    {isResearching ? 'Researching…' : '✦ Research this question'}
                  </Button>
                </div>
              )}
            </section>

            {selectedNode.source && <SourceSection source={selectedNode.source} onRead={onReadSource} />}

            {/* Images */}
            {selectedNode.images.length > 0 && (
              <section className="flex flex-col gap-2" data-testid="inspector-images">
                <SectionLabel>Images</SectionLabel>
                <ImageMosaic key={selectedNode.id} images={selectedNode.images} />
                {selectedNode.images.some((img) => img.caption) && (
                  <ol className="m-0 pl-4 flex flex-col gap-1 font-serif text-[13px] leading-[19px] text-ink-3" data-testid="inspector-image-captions">
                    {selectedNode.images.map((img) =>
                      img.caption ? (
                        <li key={img.id}>
                          {img.caption}
                          {img.text && (
                            <details className="mt-0.5">
                              <summary className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-faint cursor-pointer">Text in image</summary>
                              <p className="m-0 mt-1 whitespace-pre-wrap text-[12.5px]">{img.text}</p>
                            </details>
                          )}
                        </li>
                      ) : (
                        <li key={img.id} className="italic text-faint">Not described yet.</li>
                      ),
                    )}
                  </ol>
                )}
                {onDescribeImages && (
                  <div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onDescribeImages(selectedNode.id, selectedNode.images.every((img) => img.caption))}
                      disabled={isDescribingImages}
                      className="font-mono text-[10px] h-7"
                      title="Have AI caption these images and read the text in them, so search and Ask can find them"
                      data-testid="btn-describe-images"
                    >
                      {isDescribingImages
                        ? 'Describing…'
                        : selectedNode.images.every((img) => img.caption)
                          ? '✦ Describe again'
                          : '✦ Describe images'}
                    </Button>
                  </div>
                )}
              </section>
            )}

            {/* Documents that cite this idea */}
            {(onOpenDocumentAt || onInsertInDocument || onDraftFromBranch) && (
              <section className="flex flex-col gap-2" data-testid="inspector-documents">
                <SectionLabel>In documents</SectionLabel>
                {linkedDocIds.length > 0 ? (
                  <ul className="m-0 p-0 list-none flex flex-col gap-1">
                    {linkedDocIds.map((docId) => {
                      const isStale = staleDocIds.has(docId);
                      return (
                        <li key={docId}>
                          <button
                            type="button"
                            onClick={() => onOpenDocumentAt?.(docId, selectedNode.id)}
                            className="w-full text-left flex items-center justify-between gap-2 px-2 py-1.5 rounded-[2px] border border-rule bg-paper hover:border-ink hover:bg-sunken transition-colors cursor-pointer font-serif text-[14px] text-ink"
                            data-testid="inspector-document-link"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <svg className="w-3.5 h-3.5 shrink-0 text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                                <path d="M14 2v6h6" />
                              </svg>
                              <span className="truncate">{docTitles[docId] || 'Untitled document'}</span>
                            </span>
                            {isStale && (
                              <span
                                className="font-mono text-[9px] uppercase tracking-[0.05em] px-1.5 py-0.5 rounded-[2px] bg-warning-soft text-warning border border-warning/30 shrink-0"
                                data-testid="inspector-doc-stale-badge"
                              >
                                Needs review
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="m-0 font-serif text-[13px] italic text-faint">Not cited in any document yet.</p>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {onInsertInDocument && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onInsertInDocument(selectedNode.id)}
                      className="font-mono text-[10px] h-7"
                      data-testid="btn-insert-in-document"
                    >
                      Insert in document
                    </Button>
                  )}
                  {onDraftFromBranch && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onDraftFromBranch(selectedNode.id)}
                      className="font-mono text-[10px] h-7"
                      title="Start a document outlined from this idea and the ideas connected below it"
                      data-testid="btn-draft-from-branch"
                    >
                      Draft a document from here
                    </Button>
                  )}
                  {onDraftWithAi && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onDraftWithAi(selectedNode.id)}
                      disabled={isDraftingWithAi}
                      className="font-mono text-[10px] h-7"
                      title="Have AI write a first draft from this idea and the ideas connected below it, citing each one"
                      data-testid="btn-draft-with-ai"
                    >
                      {isDraftingWithAi ? 'Drafting…' : '✦ Draft with AI'}
                    </Button>
                  )}
                </div>
              </section>
            )}

          </>
        ) : selectedEdge ? (
          <>
            <ConnectorPanel
              edge={selectedEdge}
              byId={byId}
              labelOf={labelOf}
              nameOf={nameOf}
              edgeIssues={edgeIssues.get(selectedEdge.id) ?? []}
              onRequestPassagePrompt={onRequestPassagePrompt}
              onOpenPassageAnchor={onOpenPassageAnchor}
              readOnly={readOnly}
            />
            {(edgeIssues.get(selectedEdge.id)?.length ?? 0) > 0 && (
              <EvidenceSection issues={edgeIssues.get(selectedEdge.id) ?? []} byId={byId} labelOf={labelOf} />
            )}
          </>
        ) : (
          /* Empty Selection State */
          <div className="flex flex-col items-center text-center pt-8 pb-4">
            <div className="w-12 h-12 rounded-[2px] bg-sunken border border-rule flex items-center justify-center text-muted mb-3">
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
                <path d="M10 7h4a2 2 0 0 1 2 2v5" />
              </svg>
            </div>

            <h3 className="font-serif text-[18px] font-normal text-ink-strong m-0 mb-1.5">
              No Idea Selected
            </h3>
            <p className="font-serif text-[13px] leading-[20px] text-ink-3 m-0 mb-6 max-w-[280px]">
              {canvas.nodes.length === 0
                ? 'Double-click empty canvas, or use Add Idea, to start.'
                : 'Click any idea card on the canvas to read it here.'}
            </p>
            {(issues.size > 0 || canvas.nodes.some((n) => CHECKED_TYPES.has(n.type))) && (
              <div className="w-full">
                <EvidenceOverview issues={issues} byId={byId} labelOf={labelOf} />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Footer: drag position while moving the idea, otherwise the save state */}
      <div className="border-t border-rule bg-panel px-4 py-3 flex flex-col gap-3 shrink-0 select-none">
        {isSelectedDragging && dragInfo ? (
          <div className="flex items-center justify-between font-mono text-[9px] text-ink-3">
            <span>
              POSITION: <strong className="text-topic">X: {dragInfo.currentX} Y: {dragInfo.currentY}</strong>
            </span>
            <span>
              DELTA:{' '}
              <strong className="text-topic">
                {dragInfo.dx >= 0 ? `+${dragInfo.dx}` : dragInfo.dx} / {dragInfo.dy >= 0 ? `+${dragInfo.dy}` : dragInfo.dy}
              </strong>
            </span>
          </div>
        ) : (
          <SaveIndicator status={saveStatus} />
        )}
      </div>
    </aside>
  );
}
