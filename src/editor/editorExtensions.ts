/**
 * The browser-side document editor: the shared schema (`schema.ts`) plus the
 * behaviour that only matters while writing.
 *
 *   - `@` opens a list of ideas on the canvas. Enter cites the idea inline,
 *     Shift+Enter embeds its card.
 *   - `/` opens a list of blocks (headings, lists, table, image, idea...).
 *   - Placeholder text, smart quotes and dashes, a word count, and image
 *     paste/drop uploaded to the project.
 *
 * None of this changes the shape of a saved document, so the server can keep
 * validating against `documentSchema()`.
 */

import { Extension } from '@tiptap/core';
import type { AnyExtension, Editor, Range } from '@tiptap/core';
import FileHandler from '@tiptap/extension-file-handler';
import Typography from '@tiptap/extension-typography';
import { CharacterCount, Placeholder } from '@tiptap/extensions';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { ReactNodeViewRenderer } from '@tiptap/react';
import Suggestion from '@tiptap/suggestion';
import { createElement } from 'react';

import { nodeTypeLabel, useCanvasStore } from '../data';
import type { PublicationMetadataInput } from '../lib/citation';
import { useLibraryStore } from '../library';
import { typeColor } from '../nodes';

import { placeCursorAfterBlock } from './bridge';
import type { DocumentEditorServices } from './context';
import { analyzeCaptions, formatCaption } from './captions';
import { CrossRefView, IdeaCardView, IdeaRefView, SourceRefView, formatLibraryChipLabel } from './nodeViews';
import { popupRenderer } from './suggestionMenu';
import type { MenuItem } from './suggestionMenu';
import { IDEA_CARD, IDEA_REF, SOURCE_REF, CrossRef, IdeaCard, IdeaRef, SourceRef, schemaExtensions } from './schema';
import { newTrackedChangeAttrs } from './trackedChanges';
import type { TrackedAuthor } from './trackedChanges';

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/* -------------------------------------------------------------------------- */
/* @ ideas                                                                    */
/* -------------------------------------------------------------------------- */

interface CitationItem extends MenuItem {
  readonly targetKind: 'idea' | 'library';
  readonly id: string;
  readonly title: string;
}

/** Accepted Evidence Library sources and canvas ideas matching `query`, best matches first. */
export function matchIdeas(query: string, limit = 10): CitationItem[] {
  const q = query.trim().toLowerCase();
  const libState = useLibraryStore.getState();
  const acceptedEntryIds = new Set<string>();
  if (libState.activeProjectId) {
    for (const inc of libState.inclusionsByProject[libState.activeProjectId] ?? []) {
      if (inc.status === 'accepted') acceptedEntryIds.add(inc.entryId);
    }
  }

  const libraryMatches = libState.entries
    .filter((e) => acceptedEntryIds.has(e.id))
    .map((e) => {
      const meta = e.metadata as PublicationMetadataInput;
      const fullTitle = typeof meta.title === 'string' ? meta.title.trim() : '';
      const shortLabel = formatLibraryChipLabel(meta, fullTitle || 'Untitled source');
      const searchTarget = `${shortLabel} ${fullTitle}`.toLowerCase();
      const rank = q === '' ? 1 : searchTarget.startsWith(q) ? 0 : searchTarget.includes(q) ? 1 : -1;
      return { e, shortLabel, fullTitle, rank };
    })
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.shortLabel.localeCompare(b.shortLabel))
    .slice(0, Math.max(4, Math.floor(limit / 2)))
    .map(({ e, shortLabel, fullTitle }): CitationItem => ({
      key: `lib:${e.id}`,
      targetKind: 'library',
      id: e.id,
      title: shortLabel,
      label: fullTitle ? `${shortLabel} — ${fullTitle.slice(0, 48)}${fullTitle.length > 48 ? '…' : ''}` : shortLabel,
      hint: 'Library source',
      color: 'rgb(var(--evidence))',
    }));

  const nodes = useCanvasStore.getState().canvas.nodes;
  const ideaMatches = nodes
    .map((n) => {
      const title = n.title.trim();
      const lower = title.toLowerCase();
      const rank = q === '' ? 1 : lower.startsWith(q) ? 0 : lower.includes(q) ? 1 : -1;
      return { n, title, rank };
    })
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title))
    .slice(0, limit - libraryMatches.length)
    .map(({ n, title }): CitationItem => ({
      key: n.id,
      targetKind: 'idea',
      id: n.id,
      title: title || 'Untitled idea',
      label: title || 'Untitled idea',
      hint: nodeTypeLabel(n.type),
      color: typeColor(n.type),
    }));

  return [...libraryMatches, ...ideaMatches];
}

function insertCitation(editor: Editor, range: Range, item: CitationItem, embed: boolean): void {
  const chain = editor.chain().focus().deleteRange(range);
  if (item.targetKind === 'library') {
    chain
      .insertContent([
        { type: SOURCE_REF, attrs: { entryId: item.id, label: item.title } },
        { type: 'text', text: ' ' },
      ])
      .run();
    return;
  }
  if (embed) {
    chain.insertContent({ type: IDEA_CARD, attrs: { nodeId: item.id, label: item.title } }).run();
    placeCursorAfterBlock(editor);
    return;
  }
  chain
    .insertContent([
      { type: IDEA_REF, attrs: { id: item.id, label: item.title } },
      { type: 'text', text: ' ' },
    ])
    .run();
}

const EditorIdeaRef = IdeaRef.extend({
  addNodeView() {
    return ReactNodeViewRenderer(IdeaRefView, { as: 'span' });
  },
}).configure({
  suggestion: {
    char: '@',
    allowSpaces: true,
    items: ({ query }: { query: string }) => matchIdeas(query),
    command: ({ editor, range, props }: { editor: Editor; range: Range; props: CitationItem & { embed?: boolean } }) =>
      insertCitation(editor, range, props, props.embed === true),
    render: popupRenderer<CitationItem>({
      heading: 'Cite a library source or canvas idea',
      empty: 'No matching library source or canvas idea',
      footer: 'Enter cites inline · Shift+Enter embeds canvas card',
      allowEmbed: true,
    }),
  } as never,
});

const EditorIdeaCard = IdeaCard.extend({
  addNodeView() {
    return ReactNodeViewRenderer(IdeaCardView);
  },
});

const EditorSourceRef = SourceRef.extend({
  addNodeView() {
    return ReactNodeViewRenderer(SourceRefView, { as: 'span' });
  },
});

const EditorCrossRef = CrossRef.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CrossRefView, { as: 'span' });
  },
});

/* -------------------------------------------------------------------------- */
/* Captions and cross-references                                              */
/* -------------------------------------------------------------------------- */

/** Show the derived `Table N: caption` label above captioned tables in the editor. */
const CaptionDecorations = Extension.create({
  name: 'captionDecorations',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('captionDecorations'),
        props: {
          decorations(state) {
            const targets: Array<{ readonly pos: number; readonly id: string; readonly caption: string }> = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name === 'table') {
                const caption = typeof node.attrs.caption === 'string' ? node.attrs.caption.trim() : '';
                if (caption) {
                  targets.push({
                    pos,
                    id: typeof node.attrs.id === 'string' ? node.attrs.id : '',
                    caption,
                  });
                }
                return false;
              }
              return true;
            });
            if (targets.length === 0) return DecorationSet.empty;
            const captions = analyzeCaptions(state.doc.toJSON());
            return DecorationSet.create(
              state.doc,
              targets.map(({ pos, id, caption }) => {
                const entry = id ? captions.byId.get(id) : undefined;
                const dom = document.createElement('div');
                dom.className = 'doc-table-caption';
                dom.setAttribute('data-testid', 'table-caption');
                if (id) dom.setAttribute('data-table-id', id);
                dom.textContent = entry ? formatCaption(entry) : caption;
                return Decoration.widget(pos, dom, { side: -1, key: `${id}:${caption}:${entry?.label ?? ''}` });
              }),
            );
          },
        },
      }),
    ];
  },
});

/* -------------------------------------------------------------------------- */
/* / blocks                                                                   */
/* -------------------------------------------------------------------------- */

interface SlashItem extends MenuItem {
  readonly keywords: string;
  readonly run: (editor: Editor, range: Range) => void;
}

const glyph = (text: string): ReturnType<typeof createElement> => createElement('span', null, text);

function slashItems(pickImage: () => void): SlashItem[] {
  const block = (
    key: string,
    label: string,
    g: string,
    keywords: string,
    run: (editor: Editor, range: Range) => void,
    hint?: string,
  ): SlashItem => ({ key, label, glyph: glyph(g), keywords, run, ...(hint ? { hint } : {}) });
  return [
    block('text', 'Text', '¶', 'paragraph plain', (e, r) => e.chain().focus().deleteRange(r).setParagraph().run()),
    block('h1', 'Heading 1', 'H1', 'title big', (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 1 }).run(), '#'),
    block('h2', 'Heading 2', 'H2', 'section', (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run(), '##'),
    block('h3', 'Heading 3', 'H3', 'subsection', (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run(), '###'),
    block('bullets', 'Bulleted list', '•', 'unordered ul', (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run(), '-'),
    block('numbers', 'Numbered list', '1.', 'ordered ol', (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run(), '1.'),
    block('tasks', 'Checklist', '☐', 'todo task checkbox', (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run(), '[ ]'),
    block('quote', 'Quote', '“', 'blockquote citation', (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run(), '>'),
    block('code', 'Code block', '{}', 'pre snippet', (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run(), '```'),
    block('table', 'Table', '▦', 'grid rows columns', (e, r) =>
      e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    ),
    block('divider', 'Divider', '—', 'rule horizontal line hr', (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run(), '---'),
    block('image', 'Image', '▣', 'picture photo upload', (e, r) => {
      e.chain().focus().deleteRange(r).run();
      pickImage();
    }),
    block('cite', 'Cite an idea', '@', 'mention reference link canvas', (e, r) =>
      e.chain().focus().deleteRange(r).insertContent('@').run(),
    ),
  ];
}

const SlashCommand = Extension.create<{ pickImage: () => void }>({
  name: 'slashCommand',
  addOptions() {
    return { pickImage: () => undefined };
  },
  addProseMirrorPlugins() {
    const items = slashItems(() => this.options.pickImage());
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: new PluginKey('slashCommand'),
        char: '/',
        startOfLine: false,
        allow: ({ state, range }) => {
          // Not inside code, and only at the start of a word.
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.spec.code) return false;
          const before = state.doc.textBetween(Math.max(0, range.from - 1), range.from);
          return before === '' || /\s/.test(before);
        },
        items: ({ query }) => {
          const q = query.toLowerCase();
          return items.filter((i) => `${i.label} ${i.keywords}`.toLowerCase().includes(q)).slice(0, 12);
        },
        command: ({ editor, range, props }) => props.run(editor, range),
        render: popupRenderer<SlashItem>({ heading: 'Insert', empty: 'Nothing matches' }),
      }),
    ];
  },
});

/* -------------------------------------------------------------------------- */
/* Track changes while typing                                                 */
/* -------------------------------------------------------------------------- */

export const TrackChanges = Extension.create<{
  readonly isEnabled: () => boolean;
  readonly getAuthor: () => TrackedAuthor;
}>({
  name: 'trackChanges',
  addOptions() {
    return {
      isEnabled: () => false,
      getAuthor: () => ({ id: 'unknown', name: 'Unknown' }),
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('trackChangesInput'),
        props: {
          handleTextInput: (view, from, to, text) => {
            if (!this.options.isEnabled()) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.spec.code) return false;
            const attrs = newTrackedChangeAttrs(this.options.getAuthor(), from === to ? 'insert' : 'replace');
            const insertMark = state.schema.marks.trackedInsert?.create(attrs);
            if (!insertMark) return false;
            const baseMarks = state.storedMarks ?? $from.marks();
            const marks = insertMark.addToSet(baseMarks);
            if (from === to) {
              const tr = state.tr.replaceWith(from, to, state.schema.text(text, marks));
              view.dispatch(tr.scrollIntoView());
              return true;
            }
            const deleteMark = state.schema.marks.trackedDelete?.create({ ...attrs, kind: 'replace' });
            if (!deleteMark) return false;
            let tr = state.tr.addMark(from, to, deleteMark);
            tr = tr.insert(to, state.schema.text(text, marks));
            tr = tr.setSelection(TextSelection.create(tr.doc, to + text.length));
            view.dispatch(tr.scrollIntoView());
            return true;
          },
          handleKeyDown: (view, event) => {
            if (!this.options.isEnabled()) return false;
            if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
            if (event.metaKey || event.ctrlKey || event.altKey) return false;
            const { state } = view;
            const { from, to, empty } = state.selection;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.spec.code) return false;
            if (!$from.parent.inlineContent) return false;
            let start = from;
            let end = to;
            if (empty) {
              if (event.key === 'Backspace') {
                if (from <= $from.start()) return false;
                start = from - 1;
                end = from;
              } else {
                if (to >= $from.end()) return false;
                start = to;
                end = to + 1;
              }
            }
            if (start >= end) return false;
            const attrs = newTrackedChangeAttrs(this.options.getAuthor(), 'delete');
            const deleteMark = state.schema.marks.trackedDelete?.create(attrs);
            if (!deleteMark) return false;
            const tr = state.tr.addMark(start, end, deleteMark);
            tr.setSelection(TextSelection.create(tr.doc, start));
            view.dispatch(tr.scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});

/* -------------------------------------------------------------------------- */
/* Assembly                                                                   */
/* -------------------------------------------------------------------------- */

export interface EditorExtensionOptions {
  readonly services: () => DocumentEditorServices;
  /** Open the file picker for an image. */
  readonly pickImage: () => void;
  /** Whether typing/deleting records tracked changes, and who is authoring them. */
  readonly trackChanges?: {
    readonly isEnabled: () => boolean;
    readonly getAuthor: () => TrackedAuthor;
  };
}

export async function uploadAndInsert(
  editor: Editor,
  services: DocumentEditorServices,
  files: File[],
  pos?: number,
): Promise<void> {
  for (const file of files) {
    const src = await services.uploadImage(file);
    if (!src || editor.isDestroyed) continue;
    const image = { type: 'image', attrs: { src, alt: file.name.replace(/\.[^.]+$/, '') } };
    if (typeof pos === 'number') editor.chain().focus().insertContentAt(pos, image).run();
    else editor.chain().focus().insertContent(image).run();
  }
}

export function editorExtensions({ services, pickImage, trackChanges }: EditorExtensionOptions): AnyExtension[] {
  return [
    ...schemaExtensions({
      ideaRef: EditorIdeaRef,
      ideaCard: EditorIdeaCard,
      sourceRef: EditorSourceRef,
      crossRef: EditorCrossRef,
    }),
    CaptionDecorations,
    TrackChanges.configure(
      trackChanges ?? {
        isEnabled: () => false,
        getAuthor: () => ({ id: 'unknown', name: 'Unknown' }),
      },
    ),
    Placeholder.configure({
      placeholder: ({ node, pos }) => {
        if (node.type.name === 'heading') return `Heading ${node.attrs.level as number}`;
        return pos === 0 ? 'Start writing. Type / for blocks, @ to cite an idea.' : 'Type / for blocks, @ to cite an idea';
      },
      showOnlyCurrent: true,
      includeChildren: false,
    }),
    Typography,
    CharacterCount,
    SlashCommand.configure({ pickImage }),
    FileHandler.configure({
      allowedMimeTypes: IMAGE_MIME_TYPES,
      onDrop: (editor, files, pos) => void uploadAndInsert(editor, services(), files, pos),
      onPaste: (editor, files) => void uploadAndInsert(editor, services(), files),
    }),
  ];
}
