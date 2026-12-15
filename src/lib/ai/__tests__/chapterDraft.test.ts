// @vitest-environment node
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';

import { addNode, connect, emptyCanvas, setEdgeRelation, updateNode } from '../../../data/mutators';
import {
  buildDeterministicChapterPayload,
  placeChapterInDocument,
} from '../../../editor/chapterInsertion';
import { DOCUMENT_TEMPLATES } from '../../../editor/templates';
import { assembleChapterContext } from '../chapter-context';
import { draftProjectChapter } from '../features';
import { toPromptCanvas } from '../project-content';

function buildResearchProject() {
  let c = emptyCanvas();
  const add = (
    type: 'problem' | 'objective' | 'research-question' | 'approach' | 'design' | 'validity-check',
    title: string,
    body: string,
    fields: Record<string, unknown> = {},
  ) => {
    c = addNode(c, { position: { x: 0, y: 0 }, type });
    const id = c.nodes[c.nodes.length - 1]!.id;
    c = updateNode(c, id, { title, body, fields });
    return id;
  };

  const prob = add('problem', 'High dropout in online courses', 'Completion rates average under 20%.');
  const obj = add('objective', 'Evaluate structured cohort check-ins', 'Test weekly peer check-ins.', { scope: 'general' });
  const rq = add('research-question', 'Do weekly check-ins improve completion?', 'Measured at week 8.');
  c = connect(c, { source: obj, target: prob, sourceSide: 'right', targetSide: 'left' });
  c = setEdgeRelation(c, c.edges[c.edges.length - 1]!.id, 'addresses');
  c = connect(c, { source: rq, target: obj, sourceSide: 'right', targetSide: 'left' });
  c = setEdgeRelation(c, c.edges[c.edges.length - 1]!.id, 'addresses');

  const app = add('approach', 'Quantitative inquiry', 'Post-positivist paradigm.', { paradigm: 'quantitative' });
  const des = add('design', 'Quasi-experimental cohort comparison', 'Two cohorts over 8 weeks.', { category: 'quasi-experimental' });
  const val = add('validity-check', 'Selection bias between cohorts', 'Self-selection into morning vs evening cohorts.');
  c = connect(c, { source: app, target: des, sourceSide: 'right', targetSide: 'left' });
  c = setEdgeRelation(c, c.edges[c.edges.length - 1]!.id, 'uses-design');
  c = connect(c, { source: val, target: des, sourceSide: 'right', targetSide: 'left' });
  c = setEdgeRelation(c, c.edges[c.edges.length - 1]!.id, 'safeguards');

  return { canvas: c, prob, obj, rq, app, des, val };
}

describe('assembleChapterContext & draftProjectChapter', () => {
  it('assembles Chapter 1 and Chapter 3 subgraphs with limitations and enforces systematic-review & empirical guards', () => {
    const { canvas, prob, obj, rq } = buildResearchProject();
    const promptCanvas = toPromptCanvas(canvas);

    const intro = assembleChapterContext({ slot: 'introduction', canvas: promptCanvas });
    expect(intro.emptyReason).toBeNull();
    expect(intro.includedNodeIds).toEqual(expect.arrayContaining([prob, obj, rq]));
    expect(intro.promptText).toContain('scope=general');

    const litSystematic = assembleChapterContext({
      slot: 'literature-review',
      canvas: promptCanvas,
      libraryEntries: [{ id: '11111111-1111-4111-8111-111111111111', title: 'Peer learning effects', year: 2024 }],
      reviewStyle: 'systematic',
    });
    expect(litSystematic.systematicScreeningMissing).toBe(true);
    expect(litSystematic.promptText).toContain('MANDATORY SYSTEMATIC REVIEW GUARD');

    const ch4 = assembleChapterContext({ slot: 'results-discussion', canvas: promptCanvas });
    expect(ch4.empiricalFindingsPending).toBe(true);
    expect(ch4.promptText).toContain('MANDATORY EMPIRICAL DATA GUARD');

    const ch5 = assembleChapterContext({ slot: 'conclusion', canvas: promptCanvas });
    expect(ch5.limitations.some((l) => l.includes('Selection bias between cohorts'))).toBe(true);
  });

  it('calls the model with structured output and validates subsections', async () => {
    const { canvas, obj } = buildResearchProject();
    const ctx = assembleChapterContext({ slot: 'introduction', canvas: toPromptCanvas(canvas) });
    const mockModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              heading: 'Chapter 1: Introduction',
              subsections: [
                {
                  title: 'Problem and Objectives',
                  prose: `Online courses face dropout, addressed by [[${obj}]].`,
                },
              ],
            }),
          },
        ],
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 30, text: 30, reasoning: 0 },
        },
        warnings: [],
      }),
    });

    const res = await draftProjectChapter(mockModel, ctx);
    expect(res.output.heading).toBe('Chapter 1: Introduction');
    expect(res.output.subsections).toHaveLength(1);
    expect(res.output.subsections[0]!.prose).toContain(`[[${obj}]]`);
  });

  it('places a generated chapter directly into an untouched dissertation slot, then requires diff confirmation once edited', () => {
    const { canvas } = buildResearchProject();
    const diss = DOCUMENT_TEMPLATES.find((t) => t.id === 'dissertation')!.build();
    const payload = buildDeterministicChapterPayload(canvas, 'introduction')!;
    expect(payload).not.toBeNull();

    // First insertion into untouched dissertation Chapter 1 hint -> applied directly!
    const first = placeChapterInDocument(canvas, diss.content, diss.structure, payload);
    expect(first.kind).toBe('applied');
    if (first.kind !== 'applied') throw new Error('expected applied');
    expect(first.structure.regions).toHaveLength(1);
    expect(JSON.stringify(first.content)).toContain('Evaluate structured cohort check-ins');

    // Second generation into now-populated Chapter 1 -> requires explicit diff confirmation!
    const second = placeChapterInDocument(canvas, first.content, first.structure, payload);
    expect(second.kind).toBe('needs-diff');
  });
});
