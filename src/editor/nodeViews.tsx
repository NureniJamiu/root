/**
 * How ideas look inside a document.
 *
 *   - `IdeaRefView`: an inline chip in the idea's type colour that always shows
 *     the idea's current title. Hover previews the card; click selects the
 *     idea on the canvas and brings it into view. A deleted idea keeps its
 *     last title, struck through.
 *   - `IdeaCardView`: the idea's card as a block, live from the canvas, with
 *     "Show on canvas" and "Convert to text" (which turns it into ordinary,
 *     editable paragraphs).
 */

import { NodeViewWrapper, useEditorState } from '@tiptap/react';
import type { ReactNodeViewProps } from '@tiptap/react';
import { useRef, useState } from 'react';

import { nodeTypeLabel, useCanvasStore } from '../data';
import type { Node } from '../data';
import { passageAnchorSchema } from '../data/anchor';
import type { PassageAnchor } from '../data/anchor';
import { formatLibraryChipLabel } from '../lib/citation';
import type { PublicationMetadataInput } from '../lib/citation';
import { useLibraryStore } from '../library';
import type { LibraryEntrySummary } from '../library/api';
import { MarkdownText, typeColor } from '../nodes';
import { ConfirmDialog } from '../ui/ConfirmDialog';

import { analyzeCaptions, resolveCrossReference } from './captions';
import { useDocumentEditorServices } from './context';
import { notesToBlocks } from './draftFromBranch';
import { IDEA_REF } from './schema';

export { formatLibraryChipLabel };

function useIdea(id: unknown): Node | undefined {
  return useCanvasStore((s) => (typeof id === 'string' ? s.canvas.nodes.find((n) => n.id === id) : undefined));
}

/* -------------------------------------------------------------------------- */
/* Inline mention                                                             */
/* -------------------------------------------------------------------------- */

function IdeaPreview({ idea }: { readonly idea: Node }): JSX.Element {
  const image = idea.images[0];
  return (
    <span className="idea-preview" role="tooltip" contentEditable={false}>
      <span className="idea-preview-type" style={{ color: typeColor(idea.type) }}>
        {nodeTypeLabel(idea.type)}
      </span>
      <span className="idea-preview-title">{idea.title || 'Untitled idea'}</span>
      {idea.body.trim() && <MarkdownText source={idea.body} className="idea-preview-body" />}
      {image && <img className="idea-preview-image" src={image.dataUrl} alt="" />}
      <span className="idea-preview-hint">Click to show on the canvas</span>
    </span>
  );
}

export function IdeaRefView({ node, selected }: ReactNodeViewProps): JSX.Element {
  const services = useDocumentEditorServices();
  const idea = useIdea(node.attrs.id);
  const [hover, setHover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const label = idea ? idea.title || 'Untitled idea' : (node.attrs.label as string) || 'Removed idea';

  const show = (): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHover(true), 250);
  };
  const hide = (): void => {
    if (timer.current) clearTimeout(timer.current);
    setHover(false);
  };

  return (
    <NodeViewWrapper
      as="span"
      className={`idea-ref ${idea ? `idea-ref--${idea.type}` : 'idea-ref--missing'} ${selected ? 'is-selected' : ''}`}
      data-idea-ref=""
      data-node-id={node.attrs.id}
      data-testid="idea-ref"
      title={idea ? undefined : 'This idea was removed from the canvas'}
      onMouseEnter={show}
      onMouseLeave={hide}
      onClick={() => {
        hide();
        if (idea) services.focusIdea(idea.id);
      }}
    >
      <span className="idea-ref-dot" aria-hidden="true" />
      {label}
      {hover && idea && <IdeaPreview idea={idea} />}
    </NodeViewWrapper>
  );
}

/* -------------------------------------------------------------------------- */
/* Evidence Library citation                                                  */
/* -------------------------------------------------------------------------- */

function SourcePreview({
  entry,
  page,
  quote,
}: {
  readonly entry: LibraryEntrySummary;
  readonly page: number | null;
  readonly quote: string | null;
}): JSX.Element {
  const meta = entry.metadata as PublicationMetadataInput;
  const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : 'Untitled source';
  const authors = Array.isArray(meta.authors)
    ? meta.authors.filter((a): a is string => typeof a === 'string' && a.trim() !== '').slice(0, 3).join(', ')
    : '';
  const container = typeof meta.container === 'string' ? meta.container.trim() : '';
  const year =
    typeof meta.year === 'number'
      ? String(meta.year)
      : typeof meta.date === 'string'
        ? meta.date.slice(0, 4)
        : '';
  const subtitle = [authors, year, container].filter(Boolean).join(' · ');

  return (
    <span className="idea-preview" role="tooltip" contentEditable={false}>
      <span className="idea-preview-type" style={{ color: 'rgb(var(--evidence))' }}>
        EVIDENCE LIBRARY{page !== null ? ` · P. ${page}` : ''}
      </span>
      <span className="idea-preview-title">{title}</span>
      {subtitle && <span className="font-sans text-[11px] text-muted">{subtitle}</span>}
      {quote && (
        <span className="idea-preview-body italic text-ink-read">
          “{quote.length > 180 ? `${quote.slice(0, 180).trimEnd()}…` : quote}”
        </span>
      )}
      <span className="idea-preview-hint">
        {quote ? 'Click to inspect passage in reader' : 'Click to inspect in Evidence Library'}
      </span>
    </span>
  );
}

export function SourceRefView({ node, selected }: ReactNodeViewProps): JSX.Element {
  const services = useDocumentEditorServices();
  const entryId = typeof node.attrs.entryId === 'string' ? node.attrs.entryId : '';
  const entry = useLibraryStore((s) => s.entries.find((e) => e.id === entryId));
  const accepted = useLibraryStore((s) => {
    if (!entryId) return false;
    if (!s.activeProjectId) return Boolean(entry);
    const inc = s.inclusionsByProject[s.activeProjectId]?.find((i) => i.entryId === entryId);
    return inc ? inc.status === 'accepted' : Boolean(entry);
  });
  const [hover, setHover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const page = typeof node.attrs.page === 'number' ? node.attrs.page : null;
  const quote = typeof node.attrs.quote === 'string' && node.attrs.quote.trim() ? node.attrs.quote : null;

  const anchor: PassageAnchor | null = (() => {
    if (!entryId || node.attrs.version === null || page === null || node.attrs.start === null || node.attrs.end === null || !quote) {
      return null;
    }
    const parsed = passageAnchorSchema.safeParse({
      libraryEntryId: entryId,
      version: node.attrs.version,
      page,
      start: node.attrs.start,
      end: node.attrs.end,
      quote,
    });
    return parsed.success ? parsed.data : null;
  })();

  const savedLabel = typeof node.attrs.label === 'string' ? node.attrs.label : '';
  const baseLabel = entry && accepted ? formatLibraryChipLabel(entry.metadata as PublicationMetadataInput, savedLabel) : savedLabel || 'Removed source';
  const displayLabel = page !== null && entry && accepted ? `${baseLabel}, p. ${page}` : baseLabel;

  const show = (): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setHover(true), 250);
  };
  const hide = (): void => {
    if (timer.current) clearTimeout(timer.current);
    setHover(false);
  };

  const valid = Boolean(entry && accepted);

  return (
    <NodeViewWrapper
      as="span"
      className={`idea-ref ${valid ? 'idea-ref--evidence' : 'idea-ref--missing'} ${selected ? 'is-selected' : ''}`}
      data-source-ref=""
      data-entry-id={entryId}
      data-testid="source-ref"
      title={valid ? undefined : 'This library source is not included in the project'}
      onMouseEnter={show}
      onMouseLeave={hide}
      onClick={() => {
        hide();
        if (!valid) return;
        if (anchor && services.focusPassageAnchor) {
          services.focusPassageAnchor(anchor);
        } else if (entryId && services.focusLibraryEntry) {
          services.focusLibraryEntry(entryId);
        }
      }}
    >
      <span className="idea-ref-dot" aria-hidden="true" />
      {displayLabel}
      {hover && entry && valid && <SourcePreview entry={entry} page={page} quote={quote} />}
    </NodeViewWrapper>
  );
}

/* -------------------------------------------------------------------------- */
/* Cross-reference                                                            */
/* -------------------------------------------------------------------------- */

interface CrossRefDisplay {
  readonly label: string;
  readonly resolved: boolean;
  readonly caption: string;
}

function sameCrossRefDisplay(a: CrossRefDisplay | null, b: CrossRefDisplay | null): boolean {
  return a?.label === b?.label && a?.resolved === b?.resolved && a?.caption === b?.caption;
}

/** Inline reference to a figure/table, labelled from live document order. */
export function CrossRefView({ node, selected, editor }: ReactNodeViewProps): JSX.Element {
  const display = useEditorState({
    editor,
    selector: ({ editor: e }): CrossRefDisplay => {
      const resolution = resolveCrossReference(node.attrs, analyzeCaptions(e.getJSON()));
      return { label: resolution.label, resolved: resolution.resolved, caption: resolution.caption };
    },
    equalityFn: sameCrossRefDisplay,
  });
  const label = display?.label || String(node.attrs.label ?? '') || 'Reference';
  const resolved = display?.resolved ?? false;
  const title = resolved
    ? display?.caption
      ? `${display.label}: ${display.caption}`
      : display?.label
    : 'Cross-reference target is missing';

  return (
    <NodeViewWrapper
      as="span"
      className={`cross-ref ${resolved ? '' : 'cross-ref--missing'} ${selected ? 'is-selected' : ''}`}
      data-cross-ref=""
      data-target-id={String(node.attrs.targetId ?? node.attrs.target ?? '')}
      data-target-type={String(node.attrs.targetType ?? node.attrs.kind ?? '')}
      data-testid="cross-ref"
      title={title}
      contentEditable={false}
    >
      {label}
    </NodeViewWrapper>
  );
}

/* -------------------------------------------------------------------------- */
/* Embedded card                                                              */
/* -------------------------------------------------------------------------- */

export function IdeaCardView({ node, selected, editor, getPos, deleteNode }: ReactNodeViewProps): JSX.Element {
  const services = useDocumentEditorServices();
  const idea = useIdea(node.attrs.nodeId);
  const label = (node.attrs.label as string) || 'Removed idea';
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const convertToText = (): void => {
    if (!idea) return;
    const pos = getPos();
    if (typeof pos !== 'number') return;
    const heading = {
      type: 'paragraph',
      content: [{ type: IDEA_REF, attrs: { id: idea.id, label: idea.title || 'Untitled idea' } }],
    };
    editor
      .chain()
      .focus()
      .insertContentAt({ from: pos, to: pos + node.nodeSize }, [heading, ...notesToBlocks(idea.body)])
      .run();
  };

  return (
    <NodeViewWrapper
      className={`idea-card ${selected ? 'is-selected' : ''} ${idea ? '' : 'idea-card--missing'}`}
      data-idea-card=""
      data-node-id={node.attrs.nodeId}
      data-testid="idea-card"
      contentEditable={false}
    >
      <div className="idea-card-bar" style={idea ? { background: typeColor(idea.type) } : undefined} />
      <div className="idea-card-body" data-drag-handle="">
        {idea ? (
          <>
            <div className="idea-card-head">
              <span className="idea-card-type" style={{ color: typeColor(idea.type) }}>
                {nodeTypeLabel(idea.type)}
              </span>
              <span className="idea-card-actions">
                <button type="button" onClick={() => services.focusIdea(idea.id)} data-testid="idea-card-show">
                  Show on canvas
                </button>
                <button type="button" onClick={convertToText} data-testid="idea-card-convert">
                  Convert to text
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingRemove(true)}
                  aria-label="Remove card from document"
                >
                  Remove
                </button>
              </span>
            </div>
            <div className="idea-card-title">{idea.title || 'Untitled idea'}</div>
            {idea.body.trim() && <MarkdownText source={idea.body} className="idea-card-notes" />}
            {idea.images.length > 0 && (
              <div className="idea-card-images">
                {idea.images.slice(0, 3).map((img) => (
                  <img key={img.id} src={img.dataUrl} alt="" />
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="idea-card-head">
            <span className="idea-card-title">{label}</span>
            <span className="idea-card-actions">
              <span className="idea-card-missing-note">Removed from the canvas</span>
              <button type="button" onClick={() => setConfirmingRemove(true)}>
                Remove
              </button>
            </span>
          </div>
        )}
      </div>

      {confirmingRemove && (
        <ConfirmDialog
          testId="confirm-remove-document-card"
          confirmTestId="btn-confirm-remove-document-card"
          title="Remove this card from the document?"
          description="The idea stays on the canvas. Only the card in this document is removed."
          confirmLabel="Remove card"
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() => {
            setConfirmingRemove(false);
            deleteNode();
          }}
        />
      )}
    </NodeViewWrapper>
  );
}
