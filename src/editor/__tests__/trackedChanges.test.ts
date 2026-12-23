import { Editor } from '@tiptap/core';
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { TrackChanges } from '../editorExtensions';
import { TRACKED_DELETE, TRACKED_INSERT, schemaExtensions } from '../schema';
import {
  acceptAllTrackedChanges,
  acceptTrackedChange,
  collectTrackedChanges,
  markTrackedDelete,
  rejectAllTrackedChanges,
  rejectTrackedChange,
  resolveTrackedChanges,
  suggestTrackedReplacement,
} from '../trackedChanges';
import type { TrackedAuthor, TrackedMarkAttrs } from '../trackedChanges';

const AUTHOR: TrackedAuthor = { id: 'user-1', name: 'Ada' };
const TS = '2026-01-02T10:00:00.000Z';

type Mark = NonNullable<JSONContent['marks']>[number];

function mark(type: string, attrs: TrackedMarkAttrs): Mark[] {
  return [{ type, attrs: { ...attrs } }];
}

function documentWithChanges(): JSONContent {
  const insert: TrackedMarkAttrs = {
    changeId: 'ins-1',
    kind: 'insert',
    authorId: 'user-2',
    authorName: 'Editor',
    timestamp: TS,
  };
  const remove: TrackedMarkAttrs = {
    changeId: 'del-1',
    kind: 'delete',
    authorId: 'user-2',
    authorName: 'Editor',
    timestamp: TS,
  };
  return {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'We ' },
          { type: 'text', text: 'strongly ', marks: mark(TRACKED_DELETE, remove) },
          { type: 'text', text: 'think ' },
          { type: 'text', text: 'perhaps ', marks: mark(TRACKED_INSERT, insert) },
          { type: 'text', text: 'this works.' },
        ],
      },
    ],
  };
}

function paragraphText(content: JSONContent): string {
  const collect = (node: JSONContent): string => {
    if (node.type === 'text') return node.text ?? '';
    return (node.content ?? []).map(collect).join('');
  };
  return (content.content ?? []).map(collect).join('\n');
}

describe('tracked changes', () => {
  it('collects pending changes with author, timestamp and inserted/deleted text', () => {
    const changes = collectTrackedChanges(documentWithChanges());
    expect(changes).toEqual([
      {
        id: 'del-1',
        kind: 'delete',
        authorId: 'user-2',
        authorName: 'Editor',
        timestamp: TS,
        insertedText: '',
        deletedText: 'strongly ',
      },
      {
        id: 'ins-1',
        kind: 'insert',
        authorId: 'user-2',
        authorName: 'Editor',
        timestamp: TS,
        insertedText: 'perhaps ',
        deletedText: '',
      },
    ]);
  });

  it('accepts or rejects a single change without touching the others', () => {
    const accepted = acceptTrackedChange(documentWithChanges(), 'del-1');
    expect(paragraphText(accepted)).toBe('We think perhaps this works.');
    expect(collectTrackedChanges(accepted).map((change) => change.id)).toEqual(['ins-1']);

    const rejected = rejectTrackedChange(documentWithChanges(), 'ins-1');
    expect(paragraphText(rejected)).toBe('We strongly think this works.');
    expect(collectTrackedChanges(rejected).map((change) => change.id)).toEqual(['del-1']);
  });

  it('accepts and rejects all changes and builds the exported accepted view', () => {
    expect(paragraphText(acceptAllTrackedChanges(documentWithChanges()))).toBe('We think perhaps this works.');
    expect(paragraphText(rejectAllTrackedChanges(documentWithChanges()))).toBe('We strongly think this works.');
    expect(collectTrackedChanges(acceptAllTrackedChanges(documentWithChanges()))).toEqual([]);
    expect(paragraphText(resolveTrackedChanges(documentWithChanges(), 'accepted'))).toBe('We think perhaps this works.');
    expect(paragraphText(resolveTrackedChanges(documentWithChanges(), 'original'))).toBe('We strongly think this works.');
  });

  it('tracks replacements as one accept/reject decision', () => {
    const replace: TrackedMarkAttrs = {
      changeId: 'rep-1',
      kind: 'replace',
      authorId: AUTHOR.id,
      authorName: AUTHOR.name,
      timestamp: TS,
    };
    const content: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'The ' },
            { type: 'text', text: 'old', marks: mark(TRACKED_DELETE, replace) },
            { type: 'text', text: 'new', marks: mark(TRACKED_INSERT, replace) },
            { type: 'text', text: ' wording.' },
          ],
        },
      ],
    };
    expect(collectTrackedChanges(content)).toMatchObject([
      { id: 'rep-1', kind: 'replace', insertedText: 'new', deletedText: 'old' },
    ]);
    expect(paragraphText(acceptTrackedChange(content, 'rep-1'))).toBe('The new wording.');
    expect(paragraphText(rejectTrackedChange(content, 'rep-1'))).toBe('The old wording.');
  });

  it('records real editor selections and typing as tracked changes', () => {
    const editor = new Editor({
      extensions: [
        ...schemaExtensions(),
        TrackChanges.configure({
          isEnabled: () => true,
          getAuthor: () => AUTHOR,
        }),
      ],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] }],
      },
    });

    // Delete "Hello": keep the text marked in the document until reviewed.
    editor.commands.setTextSelection({ from: 1, to: 6 });
    markTrackedDelete(editor, AUTHOR, { from: 1, to: 6 });
    let changes = collectTrackedChanges(editor.getJSON());
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'delete',
      authorId: AUTHOR.id,
      authorName: AUTHOR.name,
      deletedText: 'Hello',
    });
    expect(changes[0]!.timestamp).toBeTruthy();
    expect(editor.getText()).toContain('Hello');

    // Replace "world" with "there".
    suggestTrackedReplacement(editor, AUTHOR, editor.state.doc.content.size - 6, editor.state.doc.content.size - 1, 'there');
    changes = collectTrackedChanges(editor.getJSON());
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({ kind: 'replace', insertedText: 'there', deletedText: 'world' });

    // Accepting the deletion and replacement leaves the accepted wording.
    const accepted = acceptAllTrackedChanges(editor.getJSON());
    expect(paragraphText(accepted)).toBe(' there');
    expect(collectTrackedChanges(accepted)).toEqual([]);
    editor.destroy();
  });

  it('tracks keyboard input through the editor plugin', () => {
    const editor = new Editor({
      extensions: [
        ...schemaExtensions(),
        TrackChanges.configure({
          isEnabled: () => true,
          getAuthor: () => AUTHOR,
        }),
      ],
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
      },
    });
    editor.commands.setTextSelection(6);
    const handled = editor.view.someProp('handleTextInput', (handler) =>
      handler(editor.view, 6, 6, '!', undefined as never),
    );
    expect(handled).toBe(true);
    expect(collectTrackedChanges(editor.getJSON())).toMatchObject([
      { kind: 'insert', insertedText: '!', authorName: 'Ada' },
    ]);
    editor.destroy();
  });
});
