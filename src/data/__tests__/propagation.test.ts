import { describe, expect, it } from 'vitest';

import { affectedDownstream, buildNodeSnapshots, evaluateRegionSync, nodeFingerprint } from '../propagation';
import type { PropagationRegionInput } from '../propagation';
import { addNode, connect, emptyCanvas, moveNode, setEdgeRelation, updateNode } from '../mutators';
import type { Canvas } from '../types';

/** problem <- objective <- research question <- (instrument item addressing the RQ) */
function graph(): { canvas: Canvas; problem: string; objective: string; rq: string; item: string } {
  let c = emptyCanvas();
  const add = (type: 'problem' | 'objective' | 'research-question' | 'instrument-item', title: string, x: number) => {
    c = addNode(c, { position: { x, y: 0 }, type });
    const id = c.nodes[c.nodes.length - 1]!.id;
    c = updateNode(c, id, { title, body: `${title} notes` });
    return id;
  };
  const problem = add('problem', 'Low retention', 0);
  const objective = add('objective', 'Raise retention', 300);
  const rq = add('research-question', 'What drives churn?', 600);
  const item = add('instrument-item', 'Why did you leave?', 900);
  const link = (source: string, target: string) => {
    c = connect(c, { source, target, sourceSide: 'right', targetSide: 'left' });
    c = setEdgeRelation(c, c.edges[c.edges.length - 1]!.id, 'addresses');
  };
  link(objective, problem);
  link(rq, objective);
  link(item, rq);
  return { canvas: c, problem, objective, rq, item };
}

function region(canvas: Canvas, nodeId: string, extra: string[] = []): PropagationRegionInput {
  return {
    id: 'r1',
    headingBlockId: 'h1',
    sourceNodeIds: [nodeId],
    nodeSnapshots: buildNodeSnapshots(canvas, [nodeId, ...extra]),
    proseBaselineHash: 'baseline',
    ownership: 'generated',
  };
}

describe('nodeFingerprint', () => {
  it('ignores position and collapsed state so dragging never flags a section', () => {
    const { canvas, objective } = graph();
    const before = nodeFingerprint(canvas.nodes.find((n) => n.id === objective)!);
    const moved = moveNode(canvas, objective, { x: 999, y: 999 });
    expect(nodeFingerprint(moved.nodes.find((n) => n.id === objective)!)).toBe(before);
  });

  it('changes when the title, notes or per-type fields change', () => {
    const { canvas, objective } = graph();
    const before = nodeFingerprint(canvas.nodes.find((n) => n.id === objective)!);
    const retitled = updateNode(canvas, objective, { title: 'Raise retention by 10%' });
    expect(nodeFingerprint(retitled.nodes.find((n) => n.id === objective)!)).not.toBe(before);
    const scoped = updateNode(canvas, objective, { fields: { scope: 'specific' } });
    expect(nodeFingerprint(scoped.nodes.find((n) => n.id === objective)!)).not.toBe(before);
  });
});

describe('affectedDownstream', () => {
  it('walks from an objective to the questions and instrument items that depend on it', () => {
    const { canvas, objective, rq, item } = graph();
    const out = affectedDownstream(canvas, [objective]);
    expect(out.map((o) => o.nodeId)).toEqual([rq, item]);
    expect(out.map((o) => o.distance)).toEqual([1, 2]);
  });

  it('does not run upstream: changing an instrument item leaves the objective alone', () => {
    const { canvas, item } = graph();
    expect(affectedDownstream(canvas, [item])).toEqual([]);
  });
});

describe('evaluateRegionSync', () => {
  it('is quiet when nothing changed', () => {
    const { canvas, rq } = graph();
    expect(evaluateRegionSync(canvas, [region(canvas, rq)])).toEqual([]);
  });

  it('flags a section stale when an anchored card is edited', () => {
    const { canvas, rq } = graph();
    const reg = region(canvas, rq);
    const edited = updateNode(canvas, rq, { title: 'What drives early churn?' });
    const issues = evaluateRegionSync(edited, [reg]);
    expect(issues.map((i) => i.kind)).toEqual(['stale-upstream']);
    expect(issues[0]!.changedNodeIds).toEqual([rq]);
  });

  it('flags a research-question section when the objective it addresses is edited', () => {
    const { canvas, rq, objective } = graph();
    const reg = region(canvas, rq, [objective]);
    const edited = updateNode(canvas, objective, { title: 'Raise retention in year one' });
    const issues = evaluateRegionSync(edited, [reg]);
    expect(issues.map((i) => i.kind)).toEqual(['stale-upstream']);
    expect(issues[0]!.changedNodeIds).toEqual([objective]);
  });

  it('flags a section whose anchored card was deleted', () => {
    const { canvas, rq } = graph();
    const reg = region(canvas, rq);
    const without: Canvas = { ...canvas, nodes: canvas.nodes.filter((n) => n.id !== rq) };
    expect(evaluateRegionSync(without, [reg]).map((i) => i.kind)).toEqual(['missing-target']);
  });

  it('flags researcher-owned prose that differs from its baseline, and never generated prose', () => {
    const { canvas, rq } = graph();
    const owned: PropagationRegionInput = { ...region(canvas, rq), ownership: 'researcher-owned' };
    const kinds = (r: PropagationRegionInput) =>
      evaluateRegionSync(canvas, [r], { currentProseHashes: { r1: 'edited' } }).map((i) => i.kind);
    expect(kinds(owned)).toEqual(['diverges-from-source']);
    expect(kinds({ ...owned, ownership: 'generated' })).toEqual([]);
  });

  it('flags a section citing a library source that is no longer accepted in the project', () => {
    const { canvas, rq } = graph();
    const reg: PropagationRegionInput = { ...region(canvas, rq), sourceLibraryEntryIds: ['entry-1'] };
    const issues = evaluateRegionSync(canvas, [reg], { acceptedLibraryEntryIds: new Set() });
    expect(issues.map((i) => i.kind)).toEqual(['missing-target']);
    expect(issues[0]!.missingIds).toEqual(['entry-1']);
  });
});
