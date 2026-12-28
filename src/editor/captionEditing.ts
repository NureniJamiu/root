/**
 * Editing helpers for figure/table captions and cross-references.
 *
 * React-free and shared by the toolbar controls and tests. The document only
 * stores captions and stable target ids; the visible `Figure N` / `Table N`
 * labels are always derived from the current document order (`captions.ts`).
 */

import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection } from '@tiptap/pm/state';

import { analyzeCaptions } from './captions';
import type { CaptionEntry, CaptionIndex, CaptionKind } from './captions';
import { CROSS_REF, FIGURE } from './links';

export type CaptionBlockType = typeof FIGURE | 'image' | 'table';

export interface CaptionTarget {
  readonly nodeType: CaptionBlockType;
  /** `figure` for a figure or captioned image, `table` for a table. */
  readonly kind: CaptionKind;
  /** ProseMirror position immediately before the block node. */
  readonly pos: number;
  readonly caption: string;
}

function captionTargetFromNode(node: ProseMirrorNode, pos: number): CaptionTarget | null {
  const type = node.type.name;
  if (type === FIGURE) {
    return { nodeType: FIGURE, kind: 'figure', pos, caption: String(node.attrs.caption ?? '').trim() };
  }
  if (type === 'table') {
    return { nodeType: 'table', kind: 'table', pos, caption: String(node.attrs.caption ?? '').trim() };
  }
  if (type === 'image') {
    return { nodeType: 'image', kind: 'figure', pos, caption: String(node.attrs.caption ?? '').trim() };
  }
  return null;
}

/**
 * The figure/table block at the current selection, if any. A text cursor
 * inside a table targets that table; a selected image or figure block targets
 * that block.
 */
export function captionTargetAtSelection(editor: Editor): CaptionTarget | null {
  const { selection } = editor.state;
  const { $from } = selection;

  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name !== FIGURE && node.type.name !== 'table' && node.type.name !== 'image') continue;
    const pos = depth === 0 ? 0 : $from.before(depth);
    const target = captionTargetFromNode(node, pos);
    if (target) return target;
  }

  if (selection instanceof NodeSelection) {
    const target = captionTargetFromNode(selection.node, selection.from);
    if (target) return target;
  }
  return null;
}

/** Set (or clear) the caption on the given figure/table block. */
export function setCaptionForTarget(editor: Editor, target: CaptionTarget, caption: string): boolean {
  const node = editor.state.doc.nodeAt(target.pos);
  if (!node || node.type.name !== target.nodeType) return false;
  const trimmed = caption.replace(/\s+/g, ' ').trim();
  // A figure block stays a numbered figure even with an empty caption; an
  // image or table only becomes a numbered float once it has a caption.
  const nextCaption = target.nodeType === FIGURE ? trimmed : trimmed || null;
  const tr = editor.state.tr.setNodeMarkup(target.pos, undefined, { ...node.attrs, caption: nextCaption });
  editor.view.dispatch(tr);
  return true;
}

/** Set the caption of the block at the current selection. */
export function setCaptionAtSelection(editor: Editor, caption: string): boolean {
  const target = captionTargetAtSelection(editor);
  return target ? setCaptionForTarget(editor, target, caption) : false;
}

/** The live caption index for the open document. */
export function captionIndexFromEditor(editor: Editor): CaptionIndex {
  return analyzeCaptions(editor.getJSON());
}

/** Insert an inline cross-reference to `entry` at the current cursor. */
export function insertCrossReference(editor: Editor, entry: CaptionEntry): boolean {
  return editor
    .chain()
    .focus()
    .insertContent({ type: CROSS_REF, attrs: { targetId: entry.id, targetType: entry.kind, label: entry.label } })
    .run();
}
