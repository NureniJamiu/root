// @vitest-environment node
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import { addNode, connect, emptyCanvas } from '../../data';
import {
  buildInstrumentModel,
  instrumentExportFileName,
  instrumentToDocx,
  instrumentToInterviewGuide,
  instrumentToJson,
  instrumentToMarkdown,
  instrumentToObservationProtocol,
  instrumentToQuestionnaire,
} from '../export/instrumentExport';

describe('instrumentExport (§7c)', () => {
  function sampleInstrumentCanvas() {
    let c = { ...emptyCanvas(), title: 'Remote Work Study' };
    c = addNode(c, { position: { x: 0, y: 0 }, type: 'objective', title: 'Evaluate team cohesion' });
    const objId = c.nodes[c.nodes.length - 1]!.id;
    c = addNode(c, {
      position: { x: 0, y: 200 },
      type: 'variable',
      title: 'Perceived Trust',
      fields: { role: 'dependent', measurementLevel: 'ordinal' },
    });
    const varId = c.nodes[c.nodes.length - 1]!.id;
    c = addNode(c, {
      position: { x: 350, y: 0 },
      type: 'instrument',
      title: 'Team Trust Questionnaire',
      body: 'Administer anonymously at week 6.',
      fields: { kind: 'questionnaire' },
    });
    const instId = c.nodes[c.nodes.length - 1]!.id;
    c = addNode(c, {
      position: { x: 350, y: 220 },
      type: 'instrument-item',
      title: 'I can rely on teammates during asynchronous handoffs.',
      fields: {
        responseFormat: 'likert',
        scalePoints: '5',
        options: ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'],
        required: true,
        validationMin: 1,
        validationMax: 5,
        maxLength: 200,
      },
    });
    const itemId = c.nodes[c.nodes.length - 1]!.id;

    c = connect(c, { source: instId, target: itemId, sourceSide: 'bottom', targetSide: 'top' }, 'contains-item');
    c = connect(c, { source: itemId, target: objId, sourceSide: 'left', targetSide: 'right' }, 'addresses');
    c = connect(c, { source: itemId, target: varId, sourceSide: 'left', targetSide: 'right' }, 'measures');
    return { canvas: c, instId, itemId, objId, varId };
  }

  test('builds structured model and renders Markdown + JSON with full item traceability', () => {
    const { canvas, instId, itemId, objId, varId } = sampleInstrumentCanvas();
    const model = buildInstrumentModel(canvas, instId, '2026-12-09T12:00:00.000Z');
    expect(model).not.toBeNull();
    expect(model!.items).toHaveLength(1);
    expect(model!.items[0]).toMatchObject({
      number: 1,
      id: itemId,
      responseFormat: 'likert',
      scalePoints: '5',
      required: true,
      validationMin: 1,
      validationMax: 5,
      maxLength: 200,
      measuresVariables: [{ id: varId, title: 'Perceived Trust', measurementLevel: 'ordinal' }],
      addressesObjectives: [{ id: objId, title: 'Evaluate team cohesion' }],
    });

    const md = instrumentToMarkdown(model!);
    expect(md).toContain('# Team Trust Questionnaire');
    expect(md).toContain('I can rely on teammates during asynchronous handoffs.');
    expect(md).toContain('- [ ] Strongly disagree');
    expect(md).toContain('## Research Traceability Matrix');
    expect(md).toContain('Perceived Trust (ordinal)');
    expect(md).toContain('Evaluate team cohesion');

    const json = JSON.parse(instrumentToJson(model!)) as {
      items: Array<{ id: string; validationMin?: number; validationMax?: number; maxLength?: number }>;
    };
    expect(json.items[0]!.id).toBe(itemId);
    expect(json.items[0]).toMatchObject({ validationMin: 1, validationMax: 5, maxLength: 200 });
    expect(instrumentExportFileName('Team Trust: Q1/Q2?', 'markdown')).toBe('Team Trust Q1Q2.md');
    expect(instrumentExportFileName('Team Trust', 'questionnaire')).toBe('Team Trust.md');
    expect(instrumentExportFileName('Team Trust', 'interview-guide')).toBe('Team Trust.md');
    expect(instrumentExportFileName('Team Trust', 'observation-protocol')).toBe('Team Trust.md');
  });

  test('renders questionnaire, interview guide and observation protocol renderers over the typed model', () => {
    const { canvas, instId } = sampleInstrumentCanvas();
    const model = buildInstrumentModel(canvas, instId, '2026-12-09T12:00:00.000Z')!;

    const questionnaire = instrumentToQuestionnaire(model);
    expect(questionnaire).toContain('# Team Trust Questionnaire — Questionnaire');
    expect(questionnaire).toContain('### Q1. I can rely on teammates during asynchronous handoffs. *(Required)*');
    expect(questionnaire).toContain('- [ ] 1 — Strongly disagree');
    expect(questionnaire).toContain('_Validation: required; 1 to 5; max 200 characters._');

    const guide = instrumentToInterviewGuide(model);
    expect(guide).toContain('# Team Trust Questionnaire — Interview Guide');
    expect(guide).toContain('## Evaluate team cohesion');
    expect(guide).toContain('### Prompt 1. I can rely on teammates during asynchronous handoffs.');
    expect(guide).toContain('_Traceability: Perceived Trust (ordinal)_');

    const protocol = instrumentToObservationProtocol(model);
    expect(protocol).toContain('# Team Trust Questionnaire — Observation Protocol');
    expect(protocol).toContain('## Observation checklist');
    expect(protocol).toContain('_Traceability: Perceived Trust (ordinal); Evaluate team cohesion_');
    expect(protocol).toContain('## Traceability matrix');
  });

  test('renders a valid Word (.docx) archive containing items and traceability table', async () => {
    const { canvas, instId } = sampleInstrumentCanvas();
    const model = buildInstrumentModel(canvas, instId)!;
    const blob = await instrumentToDocx(model);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Team Trust Questionnaire');
    expect(xml).toContain('I can rely on teammates during asynchronous handoffs.');
    expect(xml).toContain('Perceived Trust (ordinal)');
    expect(xml).toContain('Evaluate team cohesion');
  });
});
