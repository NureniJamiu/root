import { describe, expect, it } from 'vitest';

import { addChild, addNode, emptyCanvas, updateNode } from '../../data';
import { aiDraftToDocument, aiSelectionDraftToDocument, linkCitations } from '../aiDraft';
import { IDEA_REF } from '../links';

function branch() {
  let canvas = addNode(emptyCanvas(), { position: { x: 0, y: 0 } });
  const root = canvas.nodes[0]!.id;
  canvas = updateNode(canvas, root, { title: 'Sleep and memory' });
  canvas = addChild(canvas, root, { position: { x: 400, y: 0 } });
  const child = canvas.nodes[1]!.id;
  canvas = updateNode(canvas, child, { title: 'REM helps skills' });
  canvas = addChild(canvas, child, { position: { x: 800, y: 0 } });
  const grandchild = canvas.nodes[2]!.id;
  canvas = updateNode(canvas, grandchild, { title: 'Naps' });
  return { canvas, root, child, grandchild };
}

describe('AI drafts', () => {
  it('turns [[id]] citations into mentions and drops unknown ones', () => {
    const { canvas, child } = branch();
    const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
    const out = linkCitations(
      [{ type: 'paragraph', content: [{ type: 'text', text: `Skills improve [[${child}]] after sleep [[nope]].` }] }],
      byId,
    );
    expect(out[0]!.content).toEqual([
      { type: 'text', text: 'Skills improve ' },
      { type: IDEA_REF, attrs: { id: child, label: 'REM helps skills' } },
      { type: 'text', text: ' after sleep ' },
      { type: 'text', text: '.' },
    ]);
  });

  it('builds headings by depth with mentions', () => {
    const { canvas, root, child, grandchild } = branch();
    const doc = aiDraftToDocument(canvas, root, {
      title: 'A draft',
      intro: 'Intro text.',
      sections: [
        { ideaId: child, text: `About REM [[${child}]].` },
        { ideaId: grandchild, text: 'About naps.' },
      ],
    })!;
    expect(doc.title).toBe('A draft');
    const headings = doc.content.content!.filter((b) => b.type === 'heading');
    expect(headings.map((h) => [h.attrs!.level, h.content![0]!.attrs!.id])).toEqual([
      [2, child],
      [3, grandchild],
    ]);
    expect(JSON.stringify(doc.content)).toContain('Drafted with AI from');
    expect(doc.structure.regions).toHaveLength(2);
    expect(doc.structure.regions[0]?.origin).toBe('ai');
    expect(aiDraftToDocument(canvas, '00000000-0000-4000-8000-000000000000', { title: '', intro: '', sections: [] })).toBeNull();
  });

  it('drafts across an arbitrary multi-selection and stamps anchored AI regions', () => {
    const { canvas, root, grandchild } = branch();
    const doc = aiSelectionDraftToDocument(canvas, [root, grandchild], {
      title: 'Multi-select AI draft',
      intro: 'Overview.',
      sections: [
        { ideaId: root, text: `Root prose [[${root}]].` },
        { ideaId: grandchild, text: `Grandchild prose [[${grandchild}]].` },
      ],
    })!;
    expect(doc.title).toBe('Multi-select AI draft');
    expect(doc.structure.regions).toHaveLength(2);
    expect(doc.structure.regions.map((r) => r.sourceNodeIds[0])).toEqual([root, grandchild]);
  });
});
