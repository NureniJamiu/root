import type { JSONContent } from '@tiptap/core';
import { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection } from '@tiptap/pm/state';
import { afterEach, describe, expect, test } from 'vitest';

import {
  captionIndexFromEditor,
  captionTargetAtSelection,
  insertCrossReference,
  setCaptionAtSelection,
  setCaptionForTarget,
} from '../captionEditing';
import { CROSS_REF } from '../schema';
import { schemaExtensions } from '../schema';

const editors: Editor[] = [];
const containers: HTMLElement[] = [];

async function makeEditor(content: JSONContent): Promise<Editor> {
  const element = document.createElement('div');
  containers.push(element);
  document.body.appendChild(element);
  const editor = new Editor({ extensions: schemaExtensions(), content, element });
  editors.push(editor);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return editor;
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const element of containers.splice(0)) element.remove();
});

function findPos(editor: Editor, predicate: (node: ProseMirrorNode) => boolean): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && predicate(node)) found = pos;
  });
  return found;
}

function findNode(editor: Editor, type: string): JSONContent | null {
  let found: JSONContent | null = null;
  const visit = (node: JSONContent): void => {
    if (found) return;
    if (node.type === type) {
      found = node;
      return;
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(editor.getJSON());
  return found;
}

const tableDoc = (): JSONContent => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Table notes' }] },
    {
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: [
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metric' }] }] },
            { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Result' }] }] },
          ],
        },
        {
          type: 'tableRow',
          content: [
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Retention' }] }] },
            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '75%' }] }] },
          ],
        },
      ],
    },
  ],
});

describe('caption editing helpers', () => {
  test('selected images get stable ids from UniqueID and can be captioned and uncaptioned', async () => {
    const editor = await makeEditor({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Chart below' }] },
        { type: 'image', attrs: { src: '/chart.png', alt: 'Chart' } },
      ],
    });

    const imagePos = findPos(editor, (node) => node.type.name === 'image');
    expect(imagePos).toBeGreaterThan(-1);
    const image = editor.state.doc.nodeAt(imagePos)!;
    expect(image.attrs.id).toBeTruthy();

    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, imagePos)));
    const target = captionTargetAtSelection(editor);
    expect(target).toMatchObject({ nodeType: 'image', kind: 'figure', caption: '', pos: imagePos });
    expect(setCaptionAtSelection(editor, '  Annual   retention  ')).toBe(true);

    const updated = findNode(editor, 'image')!;
    expect(updated.attrs).toMatchObject({ caption: 'Annual retention', id: image.attrs.id });
    expect(captionIndexFromEditor(editor).figures).toHaveLength(1);
    expect(captionIndexFromEditor(editor).figures[0]).toMatchObject({
      id: image.attrs.id,
      label: 'Figure 1',
      caption: 'Annual retention',
    });

    // Clearing the caption returns the image to an ordinary, unnumbered image.
    const nextPos = findPos(editor, (node) => node.type.name === 'image');
    renderImageSelection(editor, nextPos);
    const nextTarget = captionTargetAtSelection(editor);
    expect(nextTarget).not.toBeNull();
    expect(setCaptionForTarget(editor, nextTarget!, '')).toBe(true);
    expect(findNode(editor, 'image')!.attrs!.caption).toBeNull();
    expect(captionIndexFromEditor(editor).figures).toHaveLength(0);
  });

  test('a cursor inside a table targets its table; captions and cross-references are inserted', async () => {
    const editor = await makeEditor(tableDoc());
    const tablePos = findPos(editor, (node) => node.type.name === 'table');
    expect(tablePos).toBeGreaterThan(-1);
    const tableNode = editor.state.doc.nodeAt(tablePos)!;
    expect(tableNode.attrs.id).toBeTruthy();

    const metricPos = findPos(editor, (node) => node.isText && node.text === 'Metric');
    editor.commands.setTextSelection(metricPos + 1);
    const target = captionTargetAtSelection(editor);
    expect(target).toMatchObject({ nodeType: 'table', kind: 'table', caption: '', pos: tablePos });
    expect(setCaptionAtSelection(editor, 'Retention by arm')).toBe(true);

    const table = findNode(editor, 'table')!;
    expect(table.attrs!.caption).toBe('Retention by arm');
    const entries = captionIndexFromEditor(editor);
    expect(entries.tables).toHaveLength(1);
    expect(entries.tables[0]).toMatchObject({ id: tableNode.attrs.id, label: 'Table 1', caption: 'Retention by arm' });

    const paragraphEnd = findPos(editor, (node) => node.isText && node.text === 'Table notes') + 'Table notes'.length;
    editor.commands.setTextSelection(paragraphEnd);
    expect(insertCrossReference(editor, entries.tables[0]!)).toBe(true);
    const ref = findNode(editor, CROSS_REF)!;
    expect(ref.attrs).toMatchObject({
      targetId: tableNode.attrs.id,
      targetType: 'table',
      label: 'Table 1',
    });
  });

  test('figure blocks are caption targets and keep their caption attribute type', async () => {
    const editor = await makeEditor({
      type: 'doc',
      content: [
        {
          type: 'figure',
          attrs: { caption: 'Old' },
          content: [{ type: 'image', attrs: { src: '/fig.png', alt: 'Fig' } }],
        },
      ],
    });
    const figurePos = findPos(editor, (node) => node.type.name === 'figure');
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, figurePos)));
    const target = captionTargetAtSelection(editor);
    expect(target).toMatchObject({ nodeType: 'figure', kind: 'figure', caption: 'Old' });
    expect(setCaptionAtSelection(editor, 'New figure caption')).toBe(true);
    expect(findNode(editor, 'figure')!.attrs!.caption).toBe('New figure caption');
    expect(captionIndexFromEditor(editor).figures[0]).toMatchObject({ label: 'Figure 1', caption: 'New figure caption' });
  });
});

function renderImageSelection(editor: Editor, pos: number): void {
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
}
