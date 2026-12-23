/**
 * Tracked changes as pure document transforms.
 *
 * A suggestion is stored as ProseMirror marks on the existing text rather than
 * as a separate side table:
 *
 *   - `trackedInsert` marks new text (accepted: keep the text),
 *   - `trackedDelete` marks removed text (accepted: drop the text).
 *
 * A replacement gives the old and new text the same `changeId` and
 * `kind: 'replace'`, so accepting or rejecting it changes both in one step.
 * Because the marks live in the TipTap JSON, saving and reloading a document
 * keeps every pending suggestion and its author + timestamp.
 */

import type { Editor, JSONContent } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';

import { TRACKED_DELETE, TRACKED_INSERT } from './schema';

export type TrackedChangeKind = 'insert' | 'delete' | 'replace';
export type TrackedDecision = 'accept' | 'reject';

export interface TrackedAuthor {
  readonly id: string;
  readonly name: string;
}

export interface TrackedChange {
  readonly id: string;
  readonly kind: TrackedChangeKind;
  readonly authorId: string;
  readonly authorName: string;
  readonly timestamp: string;
  /** Text added by an insertion or replacement. */
  readonly insertedText: string;
  /** Text removed by a deletion or replacement. */
  readonly deletedText: string;
}

export interface TrackedMarkAttrs {
  readonly changeId: string;
  readonly kind: TrackedChangeKind;
  readonly authorId: string;
  readonly authorName: string;
  readonly timestamp: string;
}

export function newTrackedChangeAttrs(
  author: TrackedAuthor,
  kind: TrackedChangeKind,
  options: { readonly now?: () => string; readonly id?: () => string } = {},
): TrackedMarkAttrs {
  const makeId = options.id ?? (() => crypto.randomUUID());
  const now = options.now ?? (() => new Date().toISOString());
  return {
    changeId: makeId(),
    kind,
    authorId: author.id,
    authorName: author.name,
    timestamp: now(),
  };
}

function changeKind(value: unknown, fallback: TrackedChangeKind): TrackedChangeKind {
  return value === 'insert' || value === 'delete' || value === 'replace' ? value : fallback;
}

function markKind(type: string, attrs: Record<string, unknown> | undefined): TrackedChangeKind | null {
  if (type === TRACKED_INSERT) return changeKind(attrs?.kind, 'insert');
  if (type === TRACKED_DELETE) return changeKind(attrs?.kind, 'delete');
  return null;
}

/** Every pending tracked change, in document order, merged by `changeId`. */
export function collectTrackedChanges(content: JSONContent): TrackedChange[] {
  const map = new Map<string, {
    id: string;
    kind: TrackedChangeKind;
    authorId: string;
    authorName: string;
    timestamp: string;
    insertedText: string;
    deletedText: string;
  }>();

  const visit = (node: JSONContent): void => {
    if (node.type === 'text' && node.text) {
      const seen = new Set<string>();
      for (const mark of node.marks ?? []) {
        const kind = markKind(mark.type, mark.attrs);
        const id = typeof mark.attrs?.changeId === 'string' ? mark.attrs.changeId : '';
        if (!kind || !id || seen.has(`${id}:${mark.type}`)) continue;
        seen.add(`${id}:${mark.type}`);
        const existing = map.get(id) ?? {
          id,
          kind,
          authorId: typeof mark.attrs?.authorId === 'string' ? mark.attrs.authorId : '',
          authorName: typeof mark.attrs?.authorName === 'string' ? mark.attrs.authorName : '',
          timestamp: typeof mark.attrs?.timestamp === 'string' ? mark.attrs.timestamp : '',
          insertedText: '',
          deletedText: '',
        };
        if (kind === 'replace') existing.kind = 'replace';
        if (mark.type === TRACKED_INSERT) existing.insertedText += node.text;
        else existing.deletedText += node.text;
        map.set(id, existing);
      }
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(content);
  return [...map.values()];
}

function resolveNode(
  node: JSONContent,
  decisionFor: (changeId: string, markType: string) => TrackedDecision | null,
): JSONContent | null {
  if (node.type === 'text') {
    const marks = node.marks ?? [];
    const keptMarks: NonNullable<JSONContent['marks']> = [];
    for (const mark of marks) {
      if (mark.type !== TRACKED_INSERT && mark.type !== TRACKED_DELETE) {
        keptMarks.push(mark);
        continue;
      }
      const id = typeof mark.attrs?.changeId === 'string' ? mark.attrs.changeId : '';
      const decision = id ? decisionFor(id, mark.type) : null;
      if (decision === null) {
        keptMarks.push(mark);
        continue;
      }
      if (decision === 'accept') {
        if (mark.type === TRACKED_DELETE) return null;
        continue; // accepted insertion: keep text, drop the mark
      }
      if (mark.type === TRACKED_INSERT) return null; // rejected insertion: drop text
      // rejected deletion: keep original text, drop the mark
    }
    if (keptMarks.length > 0) return { ...node, marks: keptMarks };
    const { marks: _drop, ...plain } = node;
    return plain;
  }

  if (!node.content) return node;
  const children = node.content.flatMap((child) => {
    const next = resolveNode(child, decisionFor);
    return next ? [next] : [];
  });
  const hadContent = node.content.length > 0;
  if (hadContent && children.length === 0 && (node.type === 'paragraph' || node.type === 'heading')) {
    return null;
  }
  return { ...node, content: children };
}

function applyDecision(
  content: JSONContent,
  decisionFor: (changeId: string) => TrackedDecision | null,
): JSONContent {
  const resolved = resolveNode(content, (id) => decisionFor(id));
  if (resolved) return resolved;
  return { type: 'doc', content: [] };
}

/** Accept or reject one pending change, leaving every other suggestion intact. */
export function decideTrackedChange(
  content: JSONContent,
  changeId: string,
  decision: TrackedDecision,
): JSONContent {
  return applyDecision(content, (id) => (id === changeId ? decision : null));
}

export function acceptTrackedChange(content: JSONContent, changeId: string): JSONContent {
  return decideTrackedChange(content, changeId, 'accept');
}

export function rejectTrackedChange(content: JSONContent, changeId: string): JSONContent {
  return decideTrackedChange(content, changeId, 'reject');
}

export function acceptAllTrackedChanges(content: JSONContent): JSONContent {
  return applyDecision(content, () => 'accept');
}

export function rejectAllTrackedChanges(content: JSONContent): JSONContent {
  return applyDecision(content, () => 'reject');
}

/**
 * The document with all pending suggestions resolved: `accepted` is what gets
 * exported, `original` restores the pre-suggestion text.
 */
export function resolveTrackedChanges(
  content: JSONContent,
  mode: 'accepted' | 'original',
): JSONContent {
  return mode === 'accepted' ? acceptAllTrackedChanges(content) : rejectAllTrackedChanges(content);
}

/** Plain text of a document, including pending suggestions as written. */
export function trackedText(content: JSONContent): string {
  const parts: string[] = [];
  const visit = (node: JSONContent): void => {
    if (node.type === 'text' && node.text) parts.push(node.text);
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem' || node.type === 'blockquote') {
      parts.push('\n');
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(content);
  return parts.join('');
}

/* -------------------------------------------------------------------------- */
/* Editor commands                                                            */
/* -------------------------------------------------------------------------- */

/** Mark a text range as a tracked deletion (or turn a selection into a replacement). */
export function markTrackedDelete(
  editor: Editor,
  author: TrackedAuthor,
  range?: { readonly from: number; readonly to: number },
): TrackedMarkAttrs | null {
  const { state } = editor;
  const from = range?.from ?? state.selection.from;
  const to = range?.to ?? state.selection.to;
  if (from >= to) return null;
  const attrs = newTrackedChangeAttrs(author, 'delete');
  const mark = editor.schema.marks.trackedDelete?.create(attrs);
  if (!mark) return null;
  const tr = state.tr.addMark(from, to, mark);
  tr.setSelection(TextSelection.create(tr.doc, from));
  editor.view.dispatch(tr.scrollIntoView());
  return attrs;
}

/** Replace a range with a tracked replacement (old text stays marked as deleted). */
export function suggestTrackedReplacement(
  editor: Editor,
  author: TrackedAuthor,
  from: number,
  to: number,
  replacement: string,
): TrackedMarkAttrs | null {
  const text = replacement.trim();
  if (from >= to || !text) return null;
  const { state } = editor;
  const attrs = newTrackedChangeAttrs(author, 'replace');
  const deleteMark = editor.schema.marks.trackedDelete?.create(attrs);
  const insertMark = editor.schema.marks.trackedInsert?.create(attrs);
  if (!deleteMark || !insertMark) return null;
  const marks = insertMark.addToSet(state.doc.resolve(from).marks());
  let tr = state.tr.addMark(from, to, deleteMark);
  tr = tr.insert(to, state.schema.text(text, marks));
  tr = tr.setSelection(TextSelection.create(tr.doc, to + text.length));
  editor.view.dispatch(tr.scrollIntoView());
  return attrs;
}

/** Replace the whole editor content with resolved tracked changes. */
export function applyTrackedContent(editor: Editor, content: JSONContent): void {
  editor.commands.setContent(content, { emitUpdate: false });
  editor.commands.focus();
}
