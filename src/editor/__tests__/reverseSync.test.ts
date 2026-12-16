import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import { addNode, emptyCanvas, updateNode } from '../../data/mutators';
import { draftFromSelection } from '../draftFromSelection';
import {
  acknowledgeRegionSync,
  applyRegionDiffPreview,
  buildRegionDiffPreview,
  computeDocumentSync,
} from '../reverseSync';
import { reconcileStructureWithContent } from '../structure';

function twoObjectives() {
  let c = emptyCanvas();
  c = addNode(c, { position: { x: 0, y: 0 }, type: 'objective' });
  const objA = c.nodes[c.nodes.length - 1]!.id;
  c = updateNode(c, objA, { title: 'Measure retention', body: 'Baseline retention over 12 weeks.' });

  c = addNode(c, { position: { x: 320, y: 0 }, type: 'objective' });
  const objB = c.nodes[c.nodes.length - 1]!.id;
  c = updateNode(c, objB, { title: 'Evaluate onboarding', body: 'Compare guided vs unguided intake.' });
  return { canvas: c, objA, objB };
}

describe('deterministic reverse-sync and diff-previewed regeneration', () => {
  it('flags stale sections on canvas edit while leaving unanchored free prose untouched, and clears on acknowledge', () => {
    const { canvas, objA, objB } = twoObjectives();
    const draft = draftFromSelection(canvas, [objA, objB], { expandBranchIfSingle: false })!;

    // Append unanchored free prose at the bottom of the document.
    const freeHeading: JSONContent = {
      type: 'heading',
      attrs: { level: 2, id: 'free-prose-heading' },
      content: [{ type: 'text', text: 'Author Reflections' }],
    };
    const freePara: JSONContent = {
      type: 'paragraph',
      attrs: { id: 'free-prose-p1' },
      content: [{ type: 'text', text: 'Hand-written context that belongs to no canvas node.' }],
    };
    const content: JSONContent = {
      type: 'doc',
      content: [...(draft.content.content ?? []), freeHeading, freePara],
    };

    expect(computeDocumentSync(canvas, content, draft.structure).issues).toEqual([]);

    // Edit objA on the canvas -> only objA's region becomes stale-upstream.
    const editedCanvas = updateNode(canvas, objA, {
      title: 'Measure 90-day retention',
      body: 'Updated retention window to 90 days.',
    });
    const report = computeDocumentSync(editedCanvas, content, draft.structure);
    expect(report.staleCount).toBe(1);
    expect(report.issues[0]?.kind).toBe('stale-upstream');
    expect(report.issues[0]?.regionId).toBe(draft.regions[0]!.id);

    // Acknowledge without modifying prose -> stale issue clears.
    const acked = acknowledgeRegionSync(editedCanvas, content, draft.structure, draft.regions[0]!.id);
    expect(computeDocumentSync(editedCanvas, content, acked).issues).toEqual([]);
  });

  it('previews paragraph diffs and replaces only the target section span while keeping free prose verbatim', () => {
    const { canvas, objA, objB } = twoObjectives();
    const draft = draftFromSelection(canvas, [objA, objB], { expandBranchIfSingle: false })!;
    const freeHeading: JSONContent = {
      type: 'heading',
      attrs: { level: 2, id: 'free-prose-heading' },
      content: [{ type: 'text', text: 'Author Reflections' }],
    };
    const freePara: JSONContent = {
      type: 'paragraph',
      attrs: { id: 'free-prose-p1' },
      content: [{ type: 'text', text: 'Untouched hand-written paragraph.' }],
    };
    const content: JSONContent = {
      type: 'doc',
      content: [...(draft.content.content ?? []), freeHeading, freePara],
    };

    const editedCanvas = updateNode(canvas, objA, {
      title: 'Measure 90-day retention',
      body: 'Cohort survival curve across 90 days.',
    });

    const preview = buildRegionDiffPreview(editedCanvas, content, draft.regions[0]!)!;
    expect(preview).not.toBeNull();
    expect(preview.diffLines.some((l) => l.kind === 'removed' && l.text.includes('12 weeks'))).toBe(true);
    expect(preview.diffLines.some((l) => l.kind === 'added' && l.text.includes('90 days'))).toBe(true);

    const applied = applyRegionDiffPreview(editedCanvas, content, draft.structure, preview);
    const serialized = JSON.stringify(applied.content);
    expect(serialized).toContain('Cohort survival curve across 90 days.');
    expect(serialized).not.toContain('12 weeks');
    // Second anchored section and unanchored free prose remain completely intact!
    expect(serialized).toContain('Compare guided vs unguided intake.');
    expect(serialized).toContain('Untouched hand-written paragraph.');
    expect(computeDocumentSync(editedCanvas, applied.content, applied.structure).issues).toEqual([]);
  });

  it('raises diverges-from-source when the researcher edits anchored prose in the document', () => {
    const { canvas, objA } = twoObjectives();
    const draft = draftFromSelection(canvas, [objA], { expandBranchIfSingle: false })!;

    // Researcher edits the paragraph under objA's anchored heading.
    const editedDoc: JSONContent = {
      type: 'doc',
      content: (draft.content.content ?? []).map((b) =>
        b.type === 'paragraph' && JSON.stringify(b).includes('12 weeks')
          ? { ...b, content: [{ type: 'text', text: 'Researcher rewrote this paragraph with nuanced caveats.' }] }
          : b,
      ),
    };
    const reconciled = reconcileStructureWithContent(editedDoc, draft.structure);
    expect(reconciled.regions[0]?.ownership).toBe('researcher-owned');

    const sync = computeDocumentSync(canvas, editedDoc, reconciled);
    expect(sync.divergedCount).toBe(1);
    expect(sync.issues[0]?.kind).toBe('diverges-from-source');
  });
});
