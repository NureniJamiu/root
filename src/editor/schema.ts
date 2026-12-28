/**
 * The document schema, shared by the browser editor and the API server.
 *
 * Everything here is React-free so `server.ts` can import it: the server
 * builds the same ProseMirror schema with `getSchema()` and refuses any saved
 * document that does not fit it (see `lib/document-store.ts`).
 *
 * The browser adds editing-only behaviour on top (placeholder, suggestion
 * menus, React node views) in `editorExtensions.ts`; none of that changes the
 * shape of a saved document.
 */

import { getSchema, Mark, Node, mergeAttributes } from '@tiptap/core';
import type { AnyExtension } from '@tiptap/core';
import type { DOMOutputSpec } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableKit } from '@tiptap/extension-table';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Mention from '@tiptap/extension-mention';
import UniqueID from '@tiptap/extension-unique-id';

import { CROSS_REF, FIGURE, IDEA_CARD, IDEA_REF, SOURCE_REF } from './links';

export { CROSS_REF, FIGURE, IDEA_CARD, IDEA_REF, SOURCE_REF, emptyDocument } from './links';

/** Block types that carry a stable `id` (jump-to-mention, deep links). */
export const BLOCK_ID_TYPES = [
  'heading',
  'paragraph',
  'blockquote',
  'listItem',
  'taskItem',
  IDEA_CARD,
  FIGURE,
  'image',
  'table',
];

/** Only these link protocols are kept; anything else (e.g. `javascript:`) is dropped. */
export const LINK_PROTOCOLS = ['http', 'https', 'mailto'];

export function isAllowedHref(href: string): boolean {
  try {
    const url = new URL(href, 'https://root.invalid');
    return ['http:', 'https:', 'mailto:'].includes(url.protocol);
  } catch {
    return false;
  }
}

/**
 * An inline mention of an idea. `id` is the idea's node id; `label` is the
 * idea's title when the mention was made, shown if the idea is later deleted.
 */
export const IdeaRef = Mention.extend({
  name: IDEA_REF,
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-idea-ref': '', 'data-node-id': node.attrs.id }),
      `@${node.attrs.label ?? ''}`,
    ];
  },
  parseHTML() {
    return [{ tag: 'span[data-idea-ref]' }];
  },
});

/** A block that shows an idea's card, live from the canvas. */
export const IdeaCard = Node.create({
  name: IDEA_CARD,
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      nodeId: { default: null, parseHTML: (el) => el.getAttribute('data-node-id') },
      label: { default: '', parseHTML: (el) => el.getAttribute('data-label') ?? '' },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-idea-card]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-idea-card': '',
        'data-node-id': node.attrs.nodeId,
        'data-label': node.attrs.label,
      }),
      node.attrs.label || 'Idea',
    ];
  },
});

/**
 * An inline citation of an accepted Evidence Library publication, optionally
 * pinned to a verbatim `PassageAnchor` (`version`, `page`, `start`, `end`, `quote`).
 */
export const SourceRef = Node.create({
  name: SOURCE_REF,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    const parseNum = (attr: string) => (el: HTMLElement): number | null => {
      const raw = el.getAttribute(attr);
      if (raw === null || raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    return {
      entryId: { default: null, parseHTML: (el) => el.getAttribute('data-entry-id') },
      label: { default: '', parseHTML: (el) => el.getAttribute('data-label') ?? '' },
      version: { default: null, parseHTML: parseNum('data-version') },
      page: { default: null, parseHTML: parseNum('data-page') },
      start: { default: null, parseHTML: parseNum('data-start') },
      end: { default: null, parseHTML: parseNum('data-end') },
      quote: { default: null, parseHTML: (el) => el.getAttribute('data-quote') },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-source-ref]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-source-ref': '',
        'data-entry-id': node.attrs.entryId,
        'data-label': node.attrs.label,
        ...(node.attrs.version !== null ? { 'data-version': String(node.attrs.version) } : {}),
        ...(node.attrs.page !== null ? { 'data-page': String(node.attrs.page) } : {}),
        ...(node.attrs.start !== null ? { 'data-start': String(node.attrs.start) } : {}),
        ...(node.attrs.end !== null ? { 'data-end': String(node.attrs.end) } : {}),
        ...(node.attrs.quote !== null ? { 'data-quote': String(node.attrs.quote) } : {}),
      }),
      `@${node.attrs.label ?? 'Source'}`,
    ];
  },
});

/** Image node with an optional caption (legacy/direct figure form). */
export const CaptionImage = Image.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      caption: {
        default: null,
        parseHTML: (el) =>
          el.getAttribute('data-caption') ?? el.closest('figure')?.querySelector('figcaption')?.textContent ?? null,
        renderHTML: (attrs) => (attrs.caption ? { 'data-caption': String(attrs.caption) } : {}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'figure[data-image-figure]',
        getAttrs: (el) => {
          const img = el.querySelector('img');
          if (!img) return false;
          return {
            src: img.getAttribute('src'),
            alt: img.getAttribute('alt'),
            title: img.getAttribute('title'),
            caption: el.querySelector('figcaption')?.textContent ?? null,
          };
        },
      },
      ...(this.parent?.() ?? []),
    ];
  },
  renderHTML({ node, HTMLAttributes }) {
    const caption = typeof node.attrs.caption === 'string' ? node.attrs.caption.trim() : '';
    const img = ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)] as const;
    if (!caption) return img;
    return [
      'figure',
      { 'data-image-figure': '', class: 'doc-image-figure' },
      ['div', { class: 'doc-image-frame' }, img],
      ['figcaption', { class: 'doc-caption', 'data-caption': caption }, caption],
    ];
  },
});

/**
 * A figure block: wraps one image and carries its caption. Numbering and the
 * `Figure N` label are derived from document order (see `captions.ts`).
 */
export const Figure = Node.create({
  name: FIGURE,
  group: 'block',
  content: 'image?',
  draggable: true,
  selectable: true,
  isolating: true,
  addAttributes() {
    return {
      caption: {
        default: '',
        parseHTML: (el) =>
          el.getAttribute('data-caption') ?? el.querySelector('figcaption')?.textContent ?? '',
        renderHTML: (attrs) => ({ 'data-caption': String(attrs.caption ?? '') }),
      },
      // Older/direct documents may store the image fields on the figure block
      // itself; a nested image child takes precedence when present.
      src: {
        default: null,
        parseHTML: (el) => el.querySelector('img')?.getAttribute('src') ?? el.getAttribute('data-src'),
        renderHTML: (attrs) => (attrs.src ? { 'data-src': String(attrs.src) } : {}),
      },
      alt: { default: '', parseHTML: (el) => el.querySelector('img')?.getAttribute('alt') ?? '', renderHTML: () => ({}) },
      title: {
        default: null,
        parseHTML: (el) => el.querySelector('img')?.getAttribute('title') ?? null,
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'figure[data-figure]' }, { tag: 'figure:not([data-image-figure])' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const caption = String(node.attrs.caption ?? '');
    const imageSpec = (): DOMOutputSpec => {
      const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
      if (!src) return ['span', { class: 'figure-content' }, 0];
      return [
        'img',
        {
          src,
          alt: String(node.attrs.alt ?? ''),
          ...(typeof node.attrs.title === 'string' && node.attrs.title ? { title: node.attrs.title } : {}),
        },
      ];
    };
    return [
      'figure',
      mergeAttributes(HTMLAttributes, { 'data-figure': '' }),
      node.childCount > 0
        ? ['div', { class: 'figure-content' }, 0]
        : ['div', { class: 'figure-content' }, imageSpec()],
      ['figcaption', { 'data-caption': caption }, caption],
    ];
  },
});

/** Table node carrying an optional caption (rendered above the table). */
export const CaptionTable = Table.extend({
  addAttributes() {
    return {
      ...(this.parent?.() ?? {}),
      caption: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-caption') ?? el.closest('figure')?.querySelector('figcaption')?.textContent ?? null,
        renderHTML: (attrs) => (attrs.caption ? { 'data-caption': String(attrs.caption) } : {}),
      },
    };
  },
});

/** Inline cross-reference to a figure or table (e.g. "see Table 2"). */
export const CrossRef = Node.create({
  name: CROSS_REF,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      targetId: { default: null, parseHTML: (el) => el.getAttribute('data-target-id') ?? el.getAttribute('data-target') },
      targetType: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-target-type') ?? el.getAttribute('data-kind'),
      },
      label: { default: '', parseHTML: (el) => el.getAttribute('data-label') ?? '' },
      // Accepted input aliases; resolved output uses targetId/targetType.
      target: { default: null, parseHTML: (el) => el.getAttribute('data-target') },
      kind: { default: null, parseHTML: (el) => el.getAttribute('data-kind') },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-cross-ref]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const kind = (node.attrs.targetType ?? node.attrs.kind) === 'table' ? 'Table' : 'Figure';
    const label = typeof node.attrs.label === 'string' && node.attrs.label ? node.attrs.label : kind;
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-cross-ref': '',
        'data-target-id': node.attrs.targetId ?? node.attrs.target ?? '',
        'data-target-type': node.attrs.targetType ?? node.attrs.kind ?? '',
        'data-label': node.attrs.label ?? '',
      }),
      label,
    ];
  },
});

/** Mark names used for tracked insertions and deletions. */
export const TRACKED_INSERT = 'trackedInsert';
export const TRACKED_DELETE = 'trackedDelete';

function trackedMarkExtension(name: typeof TRACKED_INSERT | typeof TRACKED_DELETE, tag: 'ins' | 'del') {
  const className = name === TRACKED_INSERT ? 'tracked-insert' : 'tracked-delete';
  return Mark.create({
    name,
    inclusive: false,
    addAttributes() {
      return {
        changeId: { default: null },
        kind: { default: name === TRACKED_INSERT ? 'insert' : 'delete' },
        authorId: { default: null },
        authorName: { default: '' },
        timestamp: { default: null },
      };
    },
    parseHTML() {
      return [
        {
          tag: `${tag}[data-tracked-change]`,
          getAttrs: (element) => ({
            changeId: element.getAttribute('data-change-id'),
            kind: element.getAttribute('data-change-kind') ?? (name === TRACKED_INSERT ? 'insert' : 'delete'),
            authorId: element.getAttribute('data-author-id'),
            authorName: element.getAttribute('data-author-name') ?? '',
            timestamp: element.getAttribute('data-timestamp'),
          }),
        },
      ];
    },
    renderHTML({ HTMLAttributes }) {
      return [
        tag,
        mergeAttributes(HTMLAttributes, {
          'data-tracked-change': name === TRACKED_INSERT ? 'insert' : 'delete',
          'data-change-id': HTMLAttributes.changeId,
          'data-change-kind': HTMLAttributes.kind,
          'data-author-id': HTMLAttributes.authorId,
          'data-author-name': HTMLAttributes.authorName,
          'data-timestamp': HTMLAttributes.timestamp,
          class: className,
        }),
        0,
      ];
    },
  });
}

/** A tracked insertion authored by a collaborator or the researcher. */
export const TrackedInsert = trackedMarkExtension(TRACKED_INSERT, 'ins');

/** A tracked deletion (kept in the document until resolved). */
export const TrackedDelete = trackedMarkExtension(TRACKED_DELETE, 'del');

/**
 * The extensions that define what a document may contain. The browser passes
 * its own `ideaRef` / `ideaCard` / `sourceRef` (the same nodes plus menus and node views).
 */
export function schemaExtensions(
  overrides: {
    ideaRef?: AnyExtension;
    ideaCard?: AnyExtension;
    sourceRef?: AnyExtension;
    figure?: AnyExtension;
    crossRef?: AnyExtension;
  } = {},
): AnyExtension[] {
  return [
    StarterKit.configure({
      link: {
        openOnClick: false,
        autolink: true,
        protocols: LINK_PROTOCOLS,
        isAllowedUri: (url) => isAllowedHref(url),
      },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: false }),
    CaptionTable.configure({ resizable: false }),
    Highlight,
    CaptionImage.configure({ inline: false, allowBase64: false }),
    overrides.figure ?? Figure,
    overrides.ideaRef ?? IdeaRef,
    overrides.ideaCard ?? IdeaCard,
    overrides.sourceRef ?? SourceRef,
    overrides.crossRef ?? CrossRef,
    TrackedInsert,
    TrackedDelete,
    UniqueID.configure({ types: BLOCK_ID_TYPES }),
  ];
}

let cachedSchema: ReturnType<typeof getSchema> | null = null;

/** The ProseMirror schema of a Root document. */
export function documentSchema(): ReturnType<typeof getSchema> {
  cachedSchema ??= getSchema(schemaExtensions());
  return cachedSchema;
}


export { countWords, extractLinks } from './links';
export type { DocumentLinks } from './links';
