/**
 * The research document editor (TipTap).
 *
 * Loaded on demand (`React.lazy`) so the canvas never pays for it. One editor
 * instance per open document: the parent keys this component by document id.
 *
 *   - Toolbar: block type, inline marks, lists, quote, table, image, cite.
 *   - Selection bubble: bold, italic, highlight, link and "Make idea", which
 *     sends the selected text to the canvas as a new idea (connected to the
 *     idea the surrounding section cites) and cites it in place.
 *   - Dropping an idea from the canvas embeds its card (Alt: cites it inline).
 *   - Outline of the document's headings for jumping around long drafts.
 *   - With AI set up, "✦ AI" in the bubble rewrites the selection (improve,
 *     shorten, expand, continue) into a panel to accept or discard, or turns
 *     it into suggested ideas on the canvas ("Make ideas").
 */

import type { Editor, JSONContent } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { useOptionalAuth } from '../auth';
import { useCanvasStore } from '../data';
import { useLibraryStore } from '../library';
import { IDEA_DRAG_MIME } from '../nodes';
import { ConfirmDialog } from '../ui/ConfirmDialog';

import { AiRewritePanel, REWRITE_LABELS, readSelection } from './aiRewrite';
import type { RewriteJob } from './aiRewrite';
import { DocumentCommentsPanel } from './DocumentCommentsPanel';
import type { CommentSelectionAnchor } from './DocumentCommentsPanel';
import { captionTargetAtSelection, insertCrossReference, setCaptionForTarget } from './captionEditing';
import type { CaptionTarget } from './captionEditing';
import { analyzeCaptions, formatCaption } from './captions';
import type { CaptionEntry } from './captions';
import { placeCursorAfterBlock, revealBlockInDocument, setActiveEditor } from './bridge';
import { useDocumentEditorServices } from './context';
import { IMAGE_MIME_TYPES, editorExtensions, uploadAndInsert } from './editorExtensions';
import {
  acknowledgeRegionSync,
  applyRegionDiffPreview,
  buildRegionDiffPreview,
  computeDocumentSync,
} from './reverseSync';
import type { DocumentSyncReport, RegionDiffPreview } from './reverseSync';
import { IDEA_CARD, IDEA_REF, SOURCE_REF, isAllowedHref } from './schema';
import { SectionDiffModal, SectionSyncPanel } from './SectionSyncPanel';
import { TrackedChangesPanel } from './TrackedChangesPanel';
import {
  acceptAllTrackedChanges,
  acceptTrackedChange,
  collectTrackedChanges,
  markTrackedDelete,
  rejectAllTrackedChanges,
  rejectTrackedChange,
  suggestTrackedReplacement,
} from './trackedChanges';
import type { TrackedAuthor, TrackedChange } from './trackedChanges';
import { buildSectionBlocks, emptyDocumentStructure, sectionWordCounts } from './structure';
import type { AnchoredRegion, DocumentSection, DocumentStructure } from './structure';
import { REWRITE_ACTIONS } from '../lib/ai/contracts';
import type { RewriteAction } from '../lib/ai/contracts';

import './editor.css';

export interface DocumentEditorProps {
  readonly documentId: string;
  readonly projectId?: string;
  readonly initialContent: JSONContent;
  readonly structure?: DocumentStructure;
  /** Called with the full document after every change. */
  readonly onChange: (content: JSONContent) => void;
  readonly onChangeStructure?: (structure: DocumentStructure) => void;
  readonly onReplaceDocument?: (content: JSONContent, structure: DocumentStructure) => void;
  readonly showOutline: boolean;
  /** Viewing a shared project: show the text, but no toolbar, drops or edits. */
  readonly readOnly?: boolean;
  /** Reviewers and collaborators with comment permission can add range comments. */
  readonly canComment?: boolean;
  readonly isOwner?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** The idea the text around `pos` is about: a citation earlier in the same block, else in the nearest heading above. */
export function contextIdeaAt(editor: Editor, pos: number): string | null {
  const { doc } = editor.state;
  const $pos = doc.resolve(pos);
  let found: string | null = null;
  $pos.parent.forEach((child, offset) => {
    if (child.type.name === IDEA_REF && $pos.start() + offset < pos) found = child.attrs.id as string;
  });
  if (found) return found;
  let headingIdea: string | null = null;
  doc.nodesBetween(0, pos, (node) => {
    if (node.type.name === 'heading') {
      let id: string | null = null;
      node.forEach((child) => {
        if (!id && child.type.name === IDEA_REF) id = child.attrs.id as string;
      });
      headingIdea = id;
      return false;
    }
    return true;
  });
  return headingIdea;
}

interface OutlineItem {
  readonly level: number;
  readonly text: string;
  readonly pos: number;
  readonly blockId: string | null;
}

/** A citation's current idea title, or the title it was cited with. */
function ideaTitle(attrs: Record<string, unknown>): string {
  const idea = useCanvasStore.getState().canvas.nodes.find((n) => n.id === attrs.id);
  return (idea ? idea.title : (attrs.label as string)) || 'Untitled idea';
}

function readOutline(editor: Editor): OutlineItem[] {
  const items: OutlineItem[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const text = node
        .textBetween(0, node.content.size, ' ', (leaf) =>
          leaf.type.name === IDEA_REF
            ? ideaTitle(leaf.attrs)
            : leaf.type.name === SOURCE_REF
              ? String(leaf.attrs.label ?? 'Source')
              : '',
        )
        .trim();
      const blockId = typeof node.attrs.id === 'string' ? node.attrs.id : null;
      items.push({ level: node.attrs.level as number, text: text || 'Untitled section', pos, blockId });
      return false;
    }
    return node.type.name === 'doc';
  });
  return items;
}

/* -------------------------------------------------------------------------- */
/* Small controls                                                             */
/* -------------------------------------------------------------------------- */

function ToolButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
  testId,
}: {
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly testId?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      className={`doc-tool ${active ? 'is-active' : ''}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

function CaptionForm({
  editor,
  target,
  onDone,
}: {
  readonly editor: Editor;
  readonly target: CaptionTarget;
  readonly onDone: () => void;
}): JSX.Element {
  const [value, setValue] = useState(target.caption);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const save = (next: string): void => {
    if (setCaptionForTarget(editor, target, next)) editor.commands.focus();
    onDone();
  };

  return (
    <form
      className="doc-link-form doc-caption-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(value);
      }}
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onDone();
            editor.commands.focus();
          }
        }}
        placeholder={target.kind === 'figure' ? 'Figure caption' : 'Table caption'}
        aria-label={target.kind === 'figure' ? 'Figure caption' : 'Table caption'}
        data-testid="doc-caption-input"
      />
      <button type="submit" data-testid="doc-caption-save">
        {target.caption ? 'Update' : 'Add'}
      </button>
      {target.caption && (
        <button type="button" onClick={() => save('')} data-testid="doc-caption-remove">
          Remove
        </button>
      )}
    </form>
  );
}

function CrossRefForm({
  entries,
  onPick,
}: {
  readonly entries: readonly CaptionEntry[];
  readonly onPick: (entry: CaptionEntry) => void;
}): JSX.Element {
  if (entries.length === 0) {
    return (
      <div className="doc-crossref-empty" data-testid="doc-crossref-empty">
        Add a caption to a figure or table first.
      </div>
    );
  }
  return (
    <div className="doc-crossref-menu" role="menu" aria-label="Insert cross-reference" data-testid="doc-crossref-menu">
      {entries.map((entry) => (
        <button
          key={`${entry.kind}:${entry.id}`}
          type="button"
          role="menuitem"
          onClick={() => onPick(entry)}
          data-testid={`doc-crossref-option-${entry.kind}-${entry.number}`}
        >
          {formatCaption(entry)}
        </button>
      ))}
    </div>
  );
}

function sameCaptionEntries(
  a: readonly CaptionEntry[] | null,
  b: readonly CaptionEntry[] | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every(
    (entry, i) =>
      entry.kind === b[i]!.kind &&
      entry.id === b[i]!.id &&
      entry.label === b[i]!.label &&
      entry.caption === b[i]!.caption,
  );
}

function LinkForm({ editor, onDone }: { readonly editor: Editor; readonly onDone: () => void }): JSX.Element {
  const current = (editor.getAttributes('link').href as string | undefined) ?? '';
  const [value, setValue] = useState(current);
  const [error, setError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const apply = (): void => {
    const raw = value.trim();
    if (raw === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      onDone();
      return;
    }
    const href = /^[a-z]+:/i.test(raw) ? raw : raw.includes('@') && !raw.includes('/') ? `mailto:${raw}` : `https://${raw}`;
    if (!isAllowedHref(href)) {
      setError(true);
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    onDone();
  };

  return (
    <form
      className="doc-link-form"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onDone();
            editor.commands.focus();
          }
        }}
        placeholder="Paste a link"
        aria-label="Link address"
        aria-invalid={error}
        data-testid="doc-link-input"
      />
      <button type="submit">{current ? 'Update' : 'Add'}</button>
      {current && (
        <button
          type="button"
          onClick={() => {
            editor.chain().focus().extendMarkRange('link').unsetLink().run();
            onDone();
          }}
        >
          Remove
        </button>
      )}
    </form>
  );
}

/* -------------------------------------------------------------------------- */
/* Toolbar                                                                    */
/* -------------------------------------------------------------------------- */

function Toolbar({
  editor,
  onPickImage,
  trackChangesEnabled,
  onToggleTrackChanges,
  commentsOpen,
  onToggleComments,
}: {
  readonly editor: Editor;
  readonly onPickImage: () => void;
  readonly trackChangesEnabled: boolean;
  readonly onToggleTrackChanges: () => void;
  readonly commentsOpen: boolean;
  readonly onToggleComments: () => void;
}): JSX.Element {
  const [linkOpen, setLinkOpen] = useState(false);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [crossRefOpen, setCrossRefOpen] = useState(false);
  const [confirmingDeleteTable, setConfirmingDeleteTable] = useState(false);
  const captionEntries = useEditorState({
    editor,
    selector: ({ editor: e }) => analyzeCaptions(e.getJSON()).all,
    equalityFn: sameCaptionEntries,
  });
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: e.isActive('heading', { level: 1 })
        ? 'h1'
        : e.isActive('heading', { level: 2 })
          ? 'h2'
          : e.isActive('heading', { level: 3 })
            ? 'h3'
            : 'p',
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      highlight: e.isActive('highlight'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      task: e.isActive('taskList'),
      quote: e.isActive('blockquote'),
      inTable: e.isActive('table'),
      captionTarget: captionTargetAtSelection(e),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });

  const c = (): ReturnType<Editor['chain']> => editor.chain().focus();

  return (
    <div className="doc-toolbar" role="toolbar" aria-label="Formatting" data-testid="doc-toolbar">
      <ToolButton label="Undo" disabled={!state.canUndo} onClick={() => c().undo().run()}>
        ↶
      </ToolButton>
      <ToolButton label="Redo" disabled={!state.canRedo} onClick={() => c().redo().run()}>
        ↷
      </ToolButton>
      <span className="doc-tool-sep" />
      <select
        className="doc-block-select"
        aria-label="Text style"
        value={state.block}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'p') c().setParagraph().run();
          else c().setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run();
        }}
        data-testid="doc-block-select"
      >
        <option value="p">Text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <span className="doc-tool-sep" />
      <ToolButton label="Bold (Ctrl+B)" active={state.bold} onClick={() => c().toggleBold().run()} testId="doc-tool-bold">
        <b>B</b>
      </ToolButton>
      <ToolButton label="Italic (Ctrl+I)" active={state.italic} onClick={() => c().toggleItalic().run()}>
        <i>I</i>
      </ToolButton>
      <ToolButton label="Underline (Ctrl+U)" active={state.underline} onClick={() => c().toggleUnderline().run()}>
        <u>U</u>
      </ToolButton>
      <ToolButton label="Strikethrough" active={state.strike} onClick={() => c().toggleStrike().run()}>
        <s>S</s>
      </ToolButton>
      <ToolButton label="Highlight" active={state.highlight} onClick={() => c().toggleHighlight().run()}>
        <span className="doc-tool-highlight">H</span>
      </ToolButton>
      <ToolButton label="Inline code" active={state.code} onClick={() => c().toggleCode().run()}>
        {'</>'}
      </ToolButton>
      <span className="doc-tool-anchor">
        <ToolButton label="Link" active={state.link || linkOpen} onClick={() => setLinkOpen((o) => !o)}>
          ↗
        </ToolButton>
        {linkOpen && (
          <span className="doc-popover">
            <LinkForm editor={editor} onDone={() => setLinkOpen(false)} />
          </span>
        )}
      </span>
      <span className="doc-tool-sep" />
      <ToolButton label="Bulleted list" active={state.bullet} onClick={() => c().toggleBulletList().run()}>
        •
      </ToolButton>
      <ToolButton label="Numbered list" active={state.ordered} onClick={() => c().toggleOrderedList().run()}>
        1.
      </ToolButton>
      <ToolButton label="Checklist" active={state.task} onClick={() => c().toggleTaskList().run()}>
        ☐
      </ToolButton>
      <ToolButton label="Quote" active={state.quote} onClick={() => c().toggleBlockquote().run()}>
        “
      </ToolButton>
      <ToolButton
        label={state.inTable ? 'Add a row below' : 'Table'}
        onClick={() =>
          state.inTable ? c().addRowAfter().run() : c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
        }
      >
        ▦
      </ToolButton>
      {state.inTable && (
        <>
          <ToolButton label="Add a column" onClick={() => c().addColumnAfter().run()}>
            ⊞
          </ToolButton>
          <ToolButton label="Delete table" onClick={() => setConfirmingDeleteTable(true)}>
            ⊠
          </ToolButton>
        </>
      )}
      <ToolButton label="Image" onClick={onPickImage}>
        ▣
      </ToolButton>
      <span className="doc-tool-anchor">
        <ToolButton
          label={state.captionTarget ? `Caption for this ${state.captionTarget.kind}` : 'Caption (select a figure or table)'}
          active={captionOpen}
          disabled={!state.captionTarget}
          onClick={() => {
            setCaptionOpen((o) => !o);
            setCrossRefOpen(false);
          }}
          testId="doc-tool-caption"
        >
          Caption
        </ToolButton>
        {captionOpen && state.captionTarget && (
          <span className="doc-popover">
            <CaptionForm editor={editor} target={state.captionTarget} onDone={() => setCaptionOpen(false)} />
          </span>
        )}
      </span>
      <span className="doc-tool-anchor">
        <ToolButton
          label="Insert cross-reference"
          active={crossRefOpen}
          onClick={() => {
            setCrossRefOpen((o) => !o);
            setCaptionOpen(false);
          }}
          testId="doc-tool-crossref"
        >
          Ref
        </ToolButton>
        {crossRefOpen && (
          <span className="doc-popover">
            <CrossRefForm
              entries={captionEntries}
              onPick={(entry) => {
                insertCrossReference(editor, entry);
                setCrossRefOpen(false);
              }}
            />
          </span>
        )}
      </span>
      <span className="doc-tool-sep" />
      <ToolButton
        label="Cite an idea from the canvas (@)"
        onClick={() => c().insertContent(' @').run()}
        testId="doc-tool-cite"
      >
        @ Cite
      </ToolButton>
      <span className="doc-tool-sep" />
      <ToolButton
        label={trackChangesEnabled ? 'Track changes on' : 'Track changes off'}
        active={trackChangesEnabled}
        onClick={onToggleTrackChanges}
        testId="doc-tool-track"
      >
        Track {trackChangesEnabled ? 'on' : 'off'}
      </ToolButton>
      <ToolButton
        label="Comments on this document"
        active={commentsOpen}
        onClick={onToggleComments}
        testId="doc-tool-comments"
      >
        Comments
      </ToolButton>

      {confirmingDeleteTable && (
        <ConfirmDialog
          testId="confirm-delete-table"
          confirmTestId="btn-confirm-delete-table"
          title="Delete this table?"
          description="The table and its contents will be removed from the document."
          confirmLabel="Delete table"
          onCancel={() => setConfirmingDeleteTable(false)}
          onConfirm={() => {
            setConfirmingDeleteTable(false);
            c().deleteTable().run();
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Selection bubble                                                           */
/* -------------------------------------------------------------------------- */

interface RewriteRequestState {
  readonly job: RewriteJob;
  readonly before: string;
  readonly after: string;
}

function SelectionBubble({
  editor,
  onRewrite,
  author,
  onCommentSelection,
}: {
  readonly editor: Editor;
  readonly onRewrite: (request: RewriteRequestState) => void;
  readonly author: TrackedAuthor;
  readonly onCommentSelection: (anchor: CommentSelectionAnchor) => void;
}): JSX.Element {
  const services = useDocumentEditorServices();
  const [linkOpen, setLinkOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceText, setReplaceText] = useState('');

  const suggestDelete = (): void => {
    const { from, to } = editor.state.selection;
    markTrackedDelete(editor, author, { from, to });
  };

  const applyReplace = (): void => {
    const { from, to } = editor.state.selection;
    const attrs = suggestTrackedReplacement(editor, author, from, to, replaceText);
    if (attrs) {
      setReplaceOpen(false);
      setReplaceText('');
    }
  };

  const commentSelection = (): void => {
    const { from, to } = editor.state.selection;
    const quote = editor.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);
    if (!quote) return;
    setReplaceOpen(false);
    onCommentSelection({ from, to, quote });
  };

  const startRewrite = (action: RewriteAction): void => {
    const read = readSelection(editor);
    setAiOpen(false);
    if (!read) return;
    onRewrite({ job: { ...read.job, action }, before: read.before, after: read.after });
  };
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      highlight: e.isActive('highlight'),
      link: e.isActive('link'),
    }),
  });

  const makeIdeasWithAi = (): void => {
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, '\n\n', ' ').trim();
    setAiOpen(false);
    if (text) services.captureIdeas?.(text.slice(0, 8_000));
  };

  const makeIdea = (): void => {
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    const parent = contextIdeaAt(editor, from);
    const idea = services.createIdea(text, parent);
    if (!idea) return;
    editor
      .chain()
      .focus()
      .insertContentAt(to, [
        { type: 'text', text: ' ' },
        { type: IDEA_REF, attrs: { id: idea.id, label: idea.title } },
      ])
      .run();
  };

  return (
    <BubbleMenu
      editor={editor}
      options={{ placement: 'top', offset: 8 }}
      shouldShow={({ editor: e, state: s, from, to }) => {
        if (!e.isEditable || from === to) return false;
        if (s.selection instanceof NodeSelection) return false;
        if (e.isActive('codeBlock') || e.isActive(IDEA_CARD)) return false;
        return true;
      }}
      className="doc-bubble"
      data-testid="doc-bubble"
    >
      {linkOpen ? (
        <LinkForm editor={editor} onDone={() => setLinkOpen(false)} />
      ) : replaceOpen ? (
        <form
          className="doc-link-form"
          onSubmit={(e) => {
            e.preventDefault();
            applyReplace();
          }}
        >
          <input
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            placeholder="Replacement text"
            aria-label="Replacement text"
            data-testid="doc-replace-input"
            autoFocus
          />
          <button type="submit" disabled={!replaceText.trim()} data-testid="doc-suggest-replace-apply">
            Suggest
          </button>
          <ToolButton label="Cancel" onClick={() => setReplaceOpen(false)}>
            ✕
          </ToolButton>
        </form>
      ) : aiOpen ? (
        <>
          {services.captureIdeas && (
            <button
              type="button"
              className="doc-bubble-ai"
              onMouseDown={(e) => e.preventDefault()}
              onClick={makeIdeasWithAi}
              title="Suggest several connected ideas from the selected text"
              data-testid="doc-ai-capture"
            >
              Make ideas
            </button>
          )}
          {services.rewrite && REWRITE_ACTIONS.map((action) => (
            <button
              key={action}
              type="button"
              className="doc-bubble-ai"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => startRewrite(action)}
              data-testid={`doc-ai-${action}`}
            >
              {REWRITE_LABELS[action]}
            </button>
          ))}
          <ToolButton label="Back" onClick={() => setAiOpen(false)}>
            ←
          </ToolButton>
        </>
      ) : (
        <>
          <ToolButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
            <b>B</b>
          </ToolButton>
          <ToolButton label="Italic" active={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
            <i>I</i>
          </ToolButton>
          <ToolButton
            label="Highlight"
            active={state.highlight}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
          >
            <span className="doc-tool-highlight">H</span>
          </ToolButton>
          <ToolButton label="Link" active={state.link} onClick={() => setLinkOpen(true)}>
            ↗
          </ToolButton>
          <span className="doc-tool-sep" />
          <button
            type="button"
            className="doc-bubble-idea"
            onMouseDown={(e) => e.preventDefault()}
            onClick={makeIdea}
            title="Add the selected text to the canvas as a new idea and cite it here"
            data-testid="doc-make-idea"
          >
            + Make idea
          </button>
          <span className="doc-tool-sep" />
          <button
            type="button"
            className="doc-bubble-idea"
            onMouseDown={(e) => e.preventDefault()}
            onClick={suggestDelete}
            title="Suggest deleting the selected text as a tracked change"
            data-testid="doc-suggest-delete"
          >
            Suggest delete
          </button>
          <button
            type="button"
            className="doc-bubble-idea"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setReplaceOpen(true)}
            title="Suggest replacing the selected text as a tracked change"
            data-testid="doc-suggest-replace"
          >
            Replace
          </button>
          <button
            type="button"
            className="doc-bubble-idea"
            onMouseDown={(e) => e.preventDefault()}
            onClick={commentSelection}
            title="Comment on the selected text, with an optional suggestion"
            data-testid="doc-comment-selection"
          >
            Comment
          </button>
          {(services.rewrite || services.captureIdeas) && (
            <button
              type="button"
              className="doc-bubble-ai"
              aria-pressed={false}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setAiOpen(true)}
              title="AI: make ideas from the selection, or rewrite, shorten, expand or continue it"
              data-testid="doc-ai-menu"
            >
              ✦ AI
            </button>
          )}
        </>
      )}
    </BubbleMenu>
  );
}

/* -------------------------------------------------------------------------- */
/* Outline                                                                    */
/* -------------------------------------------------------------------------- */

function Outline({
  editor,
  structure,
  syncReport,
  onInsertMissingSection,
}: {
  readonly editor: Editor;
  readonly structure: DocumentStructure;
  readonly syncReport: DocumentSyncReport;
  readonly onInsertMissingSection?: (section: DocumentSection) => void;
}): JSX.Element {
  const items = useEditorState({ editor, selector: ({ editor: e }) => readOutline(e), equalityFn: sameOutline });
  const docJson = useEditorState({ editor, selector: ({ editor: e }) => e.getJSON() });

  const sectionWords = useMemo(
    () => (structure.kind === 'academic' ? sectionWordCounts(docJson, structure.sections) : {}),
    [docJson, structure.kind, structure.sections],
  );

  const jumpToPos = (pos: number): void => {
    editor.chain().focus().setTextSelection(pos + 1).run();
    const dom = editor.view.nodeDOM(pos);
    if (dom instanceof HTMLElement) dom.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  return (
    <nav className="doc-outline" aria-label="Outline" data-testid="doc-outline">
      {structure.kind === 'academic' && structure.sections.length > 0 && (
        <div className="mb-4 pb-3 border-b border-rule" data-testid="doc-academic-structure">
          <div className="doc-outline-heading">Chapters &amp; Structure</div>
          <ul className="flex flex-col gap-1">
            {structure.sections.map((sec) => {
              const match = sec.headingBlockId ? items.find((i) => i.blockId === sec.headingBlockId) : undefined;
              const words = sectionWords[sec.id] ?? 0;
              const label = sec.number ? `${sec.number}: ${sec.title}` : sec.title;
              return (
                <li key={sec.id} className="flex flex-col gap-0.5" data-testid={`doc-section-row-${sec.id}`}>
                  {match ? (
                    <button
                      type="button"
                      onClick={() => jumpToPos(match.pos)}
                      className="text-left flex items-baseline justify-between gap-1.5 py-1 px-1.5 rounded-[6px] hover:bg-sunken transition-colors"
                      data-testid={`doc-section-jump-${sec.id}`}
                    >
                      <span className="truncate font-sans text-[13px] text-ink-strong">{label}</span>
                      <span className="flex items-center gap-1 shrink-0">
                        {sec.headingBlockId &&
                          (syncReport.issuesByHeading[sec.headingBlockId] ?? []).some(
                            (i) => i.kind === 'stale-upstream',
                          ) && (
                            <span
                              className="font-sans text-[11.5px] uppercase px-1 rounded-[6px] bg-warning-soft text-warning"
                              data-testid={`doc-section-stale-${sec.id}`}
                            >
                              Stale
                            </span>
                          )}
                        <span className="font-sans text-[11px] text-muted">
                          {words} {words === 1 ? 'word' : 'words'}
                        </span>
                      </span>
                    </button>
                  ) : (
                    <div className="flex items-center justify-between gap-1.5 py-1 px-1.5 rounded-[6px] bg-sunken">
                      <span className="truncate font-sans text-[12.5px] text-muted line-through" title={label}>
                        {label}
                      </span>
                      {onInsertMissingSection && (
                        <button
                          type="button"
                          onClick={() => onInsertMissingSection(sec)}
                          className="font-sans text-[11px] uppercase tracking-[0.05em] text-accent hover:underline shrink-0 cursor-pointer"
                          data-testid={`btn-restore-section-${sec.id}`}
                        >
                          + Insert
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="doc-outline-heading">Outline</div>
      {items.length === 0 ? (
        <p className="doc-outline-empty">Headings you add show up here.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={`${item.pos}`} style={{ paddingLeft: `${(item.level - 1) * 12}px` }}>
              <button type="button" onClick={() => jumpToPos(item.pos)}>
                {item.text}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}

function sameOutline(a: OutlineItem[] | null, b: OutlineItem[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every(
    (x, i) => x.level === b[i]!.level && x.text === b[i]!.text && x.pos === b[i]!.pos && x.blockId === b[i]!.blockId,
  );
}

/* -------------------------------------------------------------------------- */
/* Editor                                                                     */
/* -------------------------------------------------------------------------- */

export default function DocumentEditor({
  documentId,
  projectId,
  initialContent,
  structure = emptyDocumentStructure(),
  onChange,
  onChangeStructure,
  onReplaceDocument,
  showOutline,
  readOnly = false,
  canComment = !readOnly,
  isOwner = false,
}: DocumentEditorProps): JSX.Element {
  const services = useDocumentEditorServices();
  const auth = useOptionalAuth();
  const servicesRef = useRef(services);
  servicesRef.current = services;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [rewrite, setRewrite] = useState<RewriteRequestState | null>(null);
  const [diffPreview, setDiffPreview] = useState<RegionDiffPreview | null>(null);
  const [trackChangesEnabled, setTrackChangesEnabled] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentAnchor, setCommentAnchor] = useState<CommentSelectionAnchor | null>(null);
  const pickImage = useCallback(() => fileInputRef.current?.click(), []);
  const author = useMemo<TrackedAuthor>(
    () => ({
      id: auth?.user?.id ?? 'local',
      name: auth?.user?.name || auth?.user?.email || 'You',
    }),
    [auth?.user?.id, auth?.user?.name, auth?.user?.email],
  );
  const authorRef = useRef(author);
  authorRef.current = author;
  const trackingRef = useRef(trackChangesEnabled);
  trackingRef.current = trackChangesEnabled;

  const canvas = useCanvasStore((s) => s.canvas);
  const libActiveProjectId = useLibraryStore((s) => s.activeProjectId);
  const libInclusions = useLibraryStore((s) =>
    s.activeProjectId ? s.inclusionsByProject[s.activeProjectId] : undefined,
  );
  const acceptedLibraryEntryIds = useMemo(() => {
    if (!libActiveProjectId) return undefined;
    const ids = new Set<string>();
    for (const inc of libInclusions ?? []) {
      if (inc.status === 'accepted') ids.add(inc.entryId);
    }
    return ids;
  }, [libActiveProjectId, libInclusions]);

  const extensions = useMemo(
    () =>
      editorExtensions({
        services: () => servicesRef.current,
        pickImage,
        trackChanges: {
          isEnabled: () => trackingRef.current,
          getAuthor: () => authorRef.current,
        },
      }),
    [pickImage],
  );

  const editor = useEditor(
    {
      extensions,
      content: initialContent,
      editable: !readOnly,
      editorProps: {
        attributes: {
          class: 'doc-prose',
          'data-testid': 'doc-editor',
          'aria-label': 'Document',
          spellcheck: 'true',
        },
        handleDOMEvents: {
          dragover: (_view, event) => {
            if (readOnly) return false;
            if (event.dataTransfer?.types.includes(IDEA_DRAG_MIME)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
            }
            return false;
          },
        },
        handleDrop: (view, event) => {
          if (readOnly) return false;
          const id = event.dataTransfer?.getData(IDEA_DRAG_MIME);
          if (!id) return false;
          const idea = useCanvasStore.getState().canvas.nodes.find((n) => n.id === id);
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!idea || !at) return false;
          event.preventDefault();
          const label = idea.title || 'Untitled idea';
          const content = event.altKey
            ? [
                { type: IDEA_REF, attrs: { id: idea.id, label } },
                { type: 'text', text: ' ' },
              ]
            : { type: IDEA_CARD, attrs: { nodeId: idea.id, label } };
          const target = view.state.doc.resolve(at.pos);
          // Cards are blocks: drop them between blocks, not inside a line.
          const pos = event.altKey || target.depth === 0 ? at.pos : target.after(1);
          editor?.chain().focus().insertContentAt(pos, content).run();
          if (editor && !event.altKey) placeCursorAfterBlock(editor);
          return true;
        },
      },
      onUpdate: ({ editor: e }) => onChangeRef.current(e.getJSON()),
    },
    [documentId, readOnly],
  );

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor) return undefined;
    setActiveEditor(editor, documentId);
    return () => setActiveEditor(null);
  }, [editor, documentId]);

  const handleInsertMissingSection = useCallback(
    (section: DocumentSection) => {
      if (!editor) return;
      const currentJson = editor.getJSON();
      const { headingBlockId, blocks } = buildSectionBlocks(section);
      const existingBlocks: JSONContent[] = [...(currentJson.content ?? [])];
      // Insert in canonical section order before the next present section heading.
      const secIdx = structure.sections.findIndex((s) => s.id === section.id);
      let insertBeforeBlockId: string | null = null;
      for (let i = secIdx + 1; i < structure.sections.length; i++) {
        const candidateId = structure.sections[i]?.headingBlockId;
        if (candidateId && existingBlocks.some((b) => b.attrs?.id === candidateId)) {
          insertBeforeBlockId = candidateId;
          break;
        }
      }
      const targetPos = insertBeforeBlockId
        ? existingBlocks.findIndex((b) => b.attrs?.id === insertBeforeBlockId)
        : existingBlocks.length;
      existingBlocks.splice(targetPos === -1 ? existingBlocks.length : targetPos, 0, ...blocks);
      const nextContent: JSONContent = { type: 'doc', content: existingBlocks };
      const nextStructure: DocumentStructure = {
        ...structure,
        sections: structure.sections.map((s) => (s.id === section.id ? { ...s, headingBlockId } : s)),
      };
      if (onReplaceDocument) {
        onReplaceDocument(nextContent, nextStructure);
      } else {
        editor.commands.setContent(nextContent);
        onChangeRef.current(nextContent);
      }
    },
    [editor, onReplaceDocument, structure],
  );

  const liveDocJson = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? e.getJSON() : initialContent),
  }) ?? initialContent;

  const trackedChanges: TrackedChange[] = useMemo(() => collectTrackedChanges(liveDocJson), [liveDocJson]);

  const applyResolved = useCallback(
    (next: JSONContent) => {
      if (!editor) return;
      editor.commands.setContent(next);
      onChangeRef.current(next);
    },
    [editor],
  );

  const handleAcceptChange = useCallback(
    (id: string) => applyResolved(acceptTrackedChange(editor?.getJSON() ?? liveDocJson, id)),
    [applyResolved, editor, liveDocJson],
  );
  const handleRejectChange = useCallback(
    (id: string) => applyResolved(rejectTrackedChange(editor?.getJSON() ?? liveDocJson, id)),
    [applyResolved, editor, liveDocJson],
  );
  const handleAcceptAll = useCallback(
    () => applyResolved(acceptAllTrackedChanges(editor?.getJSON() ?? liveDocJson)),
    [applyResolved, editor, liveDocJson],
  );
  const handleRejectAll = useCallback(
    () => applyResolved(rejectAllTrackedChanges(editor?.getJSON() ?? liveDocJson)),
    [applyResolved, editor, liveDocJson],
  );

  const handleCommentSelection = useCallback((anchor: CommentSelectionAnchor) => {
    setCommentAnchor(anchor);
    setCommentsOpen(true);
  }, []);

  const handleFocusAnchor = useCallback(
    (anchor: { readonly from: number; readonly to: number }) => {
      if (!editor) return;
      const max = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(anchor.from, max));
      const to = Math.max(from, Math.min(anchor.to, max));
      editor.chain().focus().setTextSelection({ from, to }).run();
    },
    [editor],
  );

  const syncReport = useMemo(
    () => computeDocumentSync(canvas, liveDocJson, structure, acceptedLibraryEntryIds),
    [acceptedLibraryEntryIds, canvas, liveDocJson, structure],
  );

  const sectionLabelsByHeadingId = useMemo(() => {
    const out: Record<string, string> = {};
    for (const sec of structure.sections) {
      if (sec.headingBlockId) {
        out[sec.headingBlockId] = sec.number ? `${sec.number}: ${sec.title}` : sec.title;
      }
    }
    if (editor) {
      for (const item of readOutline(editor)) {
        if (item.blockId && !out[item.blockId]) out[item.blockId] = item.text;
      }
    }
    return out;
  }, [editor, liveDocJson, structure.sections]);

  const handleJumpToHeading = useCallback((headingBlockId: string) => {
    revealBlockInDocument(headingBlockId);
  }, []);

  const handleAcknowledgeRegion = useCallback(
    (regionId: string) => {
      if (!editor) return;
      const nextStructure = acknowledgeRegionSync(canvas, editor.getJSON(), structure, regionId);
      onChangeStructure?.(nextStructure);
    },
    [canvas, editor, onChangeStructure, structure],
  );

  const handlePreviewRegenerate = useCallback(
    (region: AnchoredRegion) => {
      if (!editor) return;
      const preview = buildRegionDiffPreview(canvas, editor.getJSON(), region);
      if (preview) setDiffPreview(preview);
    },
    [canvas, editor],
  );

  const handleAcceptDiff = useCallback(() => {
    if (!editor || !diffPreview) return;
    const applied = applyRegionDiffPreview(canvas, editor.getJSON(), structure, diffPreview);
    setDiffPreview(null);
    if (onReplaceDocument) {
      onReplaceDocument(applied.content, applied.structure);
    } else {
      editor.commands.setContent(applied.content);
      onChangeRef.current(applied.content);
      onChangeStructure?.(applied.structure);
    }
  }, [canvas, diffPreview, editor, onChangeStructure, onReplaceDocument, structure]);

  if (!editor) return <div className="doc-loading">Opening…</div>;

  return (
    <div className={`doc-editor ${showOutline ? 'has-outline' : ''}`}>
      {!readOnly ? (
        <Toolbar
          editor={editor}
          onPickImage={pickImage}
          trackChangesEnabled={trackChangesEnabled}
          onToggleTrackChanges={() => setTrackChangesEnabled((v) => !v)}
          commentsOpen={commentsOpen}
          onToggleComments={() => setCommentsOpen((v) => !v)}
        />
      ) : (
        projectId &&
        canComment && (
          <div className="doc-toolbar" role="toolbar" aria-label="Review" data-testid="doc-toolbar-readonly">
            <ToolButton
              label="Comments on this document"
              active={commentsOpen}
              onClick={() => setCommentsOpen((v) => !v)}
              testId="doc-tool-comments"
            >
              Comments
            </ToolButton>
          </div>
        )
      )}
      {!readOnly && trackedChanges.length > 0 && (
        <TrackedChangesPanel
          changes={trackedChanges}
          onAccept={handleAcceptChange}
          onReject={handleRejectChange}
          onAcceptAll={handleAcceptAll}
          onRejectAll={handleRejectAll}
        />
      )}
      {!readOnly && (
        <SectionSyncPanel
          report={syncReport}
          regions={structure.regions}
          sectionLabelsByHeadingId={sectionLabelsByHeadingId}
          onJumpToHeading={handleJumpToHeading}
          onAcknowledgeRegion={handleAcknowledgeRegion}
          onPreviewRegenerate={handlePreviewRegenerate}
          onFocusCanvasNode={services.focusIdea}
        />
      )}
      <div className="doc-editor-body">
        {showOutline && (
          <Outline
            editor={editor}
            structure={structure}
            syncReport={syncReport}
            onInsertMissingSection={handleInsertMissingSection}
          />
        )}
        <div className="doc-page">
          <EditorContent editor={editor} />
        </div>
        {commentsOpen && projectId && (
          <DocumentCommentsPanel
            projectId={projectId}
            documentId={documentId}
            canComment={canComment}
            isOwner={isOwner}
            selectionAnchor={commentAnchor}
            onClearSelectionAnchor={() => setCommentAnchor(null)}
            onFocusAnchor={handleFocusAnchor}
            onClose={() => setCommentsOpen(false)}
          />
        )}
      </div>
      {diffPreview && (
        <SectionDiffModal
          preview={diffPreview}
          onAccept={handleAcceptDiff}
          onCancel={() => setDiffPreview(null)}
        />
      )}
      {!readOnly && rewrite && (
        <AiRewritePanel
          key={`${rewrite.job.from}:${rewrite.job.to}:${rewrite.job.action}:${rewrite.job.original.length}`}
          editor={editor}
          job={rewrite.job}
          before={rewrite.before}
          after={rewrite.after}
          onClose={() => setRewrite(null)}
        />
      )}
      {!readOnly && (
        <SelectionBubble
          editor={editor}
          onRewrite={setRewrite}
          author={author}
          onCommentSelection={handleCommentSelection}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept={IMAGE_MIME_TYPES.join(',')}
        hidden
        data-testid="doc-image-input"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length > 0) void uploadAndInsert(editor, servicesRef.current, files);
        }}
      />
    </div>
  );
}
