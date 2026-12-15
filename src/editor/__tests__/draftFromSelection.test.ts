import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { evaluateRegionSync } from '../../data/propagation';
import { addNode, connect, emptyCanvas, setEdgeRelation, updateNode } from '../../data/mutators';
import type { Canvas } from '../../data/types';
import { draftFromSelection } from '../draftFromSelection';
import { extractLinks } from '../links';
import { documentSchema } from '../schema';
import { computeRegionProseHash } from '../structure';

function framing(): { canvas: Canvas; objective: string; rq: string; hypothesis: string } {
  let c = emptyCanvas();
  const add = (type: 'objective' | 'research-question' | 'hypothesis', title: string, x: number, fields = {}) => {
    c = addNode(c, { position: { x, y: 0 }, type });
    const id = c.nodes[c.nodes.length - 1]!.id;
    c = updateNode(c, id, { title, body: `About ${title}.`, fields });
    return id;
  };
  // Added out of document order on purpose: the draft must sort by type, not insertion.
  const hypothesis = add('hypothesis', 'Price drives churn', 600, { form: 'alternative', direction: 'directional' });
  const rq = add('research-question', 'What drives churn?', 300);
  const objective = add('objective', 'Reduce churn', 0, { scope: 'general' });
  c = connect(c, { source: rq, target: objective, sourceSide: 'right', targetSide: 'left' });
  c = setEdgeRelation(c, c.edges[0]!.id, 'addresses');
  return { canvas: c, objective, rq, hypothesis };
}

const headingTexts = (doc: JSONContent): string[] =>
  (doc.content ?? [])
    .filter((n) => n.type === 'heading')
    .map((n) => (n.content ?? []).map((c) => c.attrs?.label ?? c.text).join(''));

describe('draftFromSelection', () => {
  it('returns null when nothing selected exists on the canvas', () => {
    expect(draftFromSelection(emptyCanvas(), [])).toBeNull();
    expect(draftFromSelection(emptyCanvas(), ['00000000-0000-4000-8000-000000000000'])).toBeNull();
  });

  it('writes one section per selected card, ordered by type, and fits the document schema', () => {
    const { canvas, objective, rq, hypothesis } = framing();
    const draft = draftFromSelection(canvas, [hypothesis, rq, objective], { expandBranchIfSingle: false })!;
    expect(headingTexts(draft.content)).toEqual([
      'Objective: Reduce churn',
      'Research question: What drives churn?',
      'Hypothesis: Price drives churn',
    ]);
    expect(() => documentSchema().nodeFromJSON(draft.content).check()).not.toThrow();
    expect(new Set(extractLinks(draft.content).mentions)).toEqual(new Set([objective, rq, hypothesis]));
  });

  it('carries per-type fields into the prose and typed relations between selected cards', () => {
    const { canvas, objective, rq, hypothesis } = framing();
    const text = JSON.stringify(
      draftFromSelection(canvas, [objective, rq, hypothesis], { expandBranchIfSingle: false })!.content,
    );
    expect(text).toContain('Scope: general');
    expect(text).toContain('Form: alternative');
    expect(text).toContain('addresses');
  });

  it('anchors a generated region to every section with a matching baseline hash', () => {
    const { canvas, objective, rq } = framing();
    const draft = draftFromSelection(canvas, [objective, rq], { expandBranchIfSingle: false })!;
    expect(draft.structure.kind).toBe('freeform');
    expect(draft.regions).toHaveLength(2);
    for (const r of draft.regions) {
      expect(r.ownership).toBe('generated');
      expect(r.origin).toBe('researcher');
      expect(r.proseBaselineHash).toBe(computeRegionProseHash(draft.content, r));
    }
  });

  it('makes a later edit on the canvas flag only the sections that depend on it', () => {
    const { canvas, objective, rq, hypothesis } = framing();
    const draft = draftFromSelection(canvas, [objective, rq, hypothesis], { expandBranchIfSingle: false })!;
    const edited = updateNode(canvas, objective, { title: 'Reduce churn by 10%' });
    const issues = evaluateRegionSync(edited, draft.regions);
    const flagged = new Set(issues.map((i) => i.regionId));
    const byNode = (id: string) => draft.regions.find((r) => r.sourceNodeIds[0] === id)!.id;
    // The objective itself and the research question that addresses it are stale; the hypothesis is not.
    expect(flagged).toEqual(new Set([byNode(objective), byNode(rq)]));
  });
});
