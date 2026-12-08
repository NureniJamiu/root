// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { resolveAnchor } from '../../../data/anchor';
import { buildPaperText } from '../../pdf-extract';
import type { ExtractOutput } from '../contracts';
import { repairAnchor, repairExtractAnchors } from '../anchor-repair';

const ENTRY_ID = '11111111-1111-4111-8111-111111111111';

function samplePaperText() {
  const built = buildPaperText([
    {
      blocks: [
        { kind: 'heading', text: 'Introduction' },
        {
          kind: 'paragraph',
          text: 'Artificial intelligence improves schedule forecasting accuracy across large construction projects.',
        },
        {
          kind: 'paragraph',
          text: 'Repeated claim appears here first.',
        },
      ],
    },
    {
      blocks: [
        {
          kind: 'paragraph',
          text: 'Line one wraps cleanly\nonto line two in the extracted text.',
        },
        {
          kind: 'paragraph',
          text: 'Repeated claim appears here first.',
        },
      ],
    },
  ]);
  return { ...built, version: 1 };
}

describe('repairAnchor / repairExtractAnchors', () => {
  it('snaps drifted character offsets for an exact verbatim quote', () => {
    const paperText = samplePaperText();
    const quote = 'Artificial intelligence improves schedule forecasting accuracy';
    const trueStart = paperText.fullText.indexOf(quote);
    expect(trueStart).toBeGreaterThan(0);

    const drifted = {
      version: 1,
      page: 1,
      start: trueStart + 7,
      end: trueStart + 7 + quote.length,
      quote,
    };
    const repaired = repairAnchor(paperText, drifted);
    expect(repaired.start).toBe(trueStart);
    expect(repaired.end).toBe(trueStart + quote.length);
    expect(repaired.page).toBe(1);
    expect(repaired.quote).toBe(quote);
    expect(resolveAnchor(paperText, { ...repaired, libraryEntryId: ENTRY_ID }).resolved).toBe(true);
  });

  it('repairs whitespace-only differences (newline collapsed to space) using the exact paper slice', () => {
    const paperText = samplePaperText();
    const modelQuote = 'Line one wraps cleanly onto line two in the extracted text.';
    const repaired = repairAnchor(paperText, {
      version: 1,
      page: 2,
      start: 10,
      end: 10 + modelQuote.length,
      quote: modelQuote,
    });
    expect(repaired.quote).toBe('Line one wraps cleanly\nonto line two in the extracted text.');
    expect(repaired.page).toBe(2);
    expect(resolveAnchor(paperText, { ...repaired, libraryEntryId: ENTRY_ID }).resolved).toBe(true);
  });

  it('prefers the occurrence on the model-cited page when a quote repeats across pages', () => {
    const paperText = samplePaperText();
    const quote = 'Repeated claim appears here first.';
    const page2Start = paperText.fullText.lastIndexOf(quote);
    const repaired = repairAnchor(paperText, {
      version: 1,
      page: 2,
      start: 5,
      end: 5 + quote.length,
      quote,
    });
    expect(repaired.page).toBe(2);
    expect(repaired.start).toBe(page2Start);
    expect(repaired.end).toBe(page2Start + quote.length);
  });

  it('leaves fabricated quotes untouched so downstream validation still discards them', () => {
    const paperText = samplePaperText();
    const fabricated = {
      version: 1,
      page: 1,
      start: 0,
      end: 30,
      quote: 'This sentence does not exist anywhere in the paper.',
    };
    const repaired = repairAnchor(paperText, fabricated);
    expect(repaired).toBe(fabricated);
    expect(resolveAnchor(paperText, { ...repaired, libraryEntryId: ENTRY_ID }).resolved).toBe(false);
  });

  it('leaves wrong-version anchors untouched so downstream validation discards them as wrong-version', () => {
    const paperText = samplePaperText();
    const quote = 'Artificial intelligence improves schedule forecasting accuracy';
    const wrongVersion = {
      version: 2,
      page: 1,
      start: 0,
      end: quote.length,
      quote,
    };
    const repaired = repairAnchor(paperText, wrongVersion);
    expect(repaired).toBe(wrongVersion);
  });

  it('repairs all drifted items across an ExtractOutput and reports repairedCount', () => {
    const paperText = samplePaperText();
    const quote = 'schedule forecasting accuracy across large construction projects';
    const raw: ExtractOutput = {
      dimensions: [
        {
          dimensionId: 'findings',
          items: [
            {
              text: 'AI improves schedule forecasting accuracy.',
              itemKind: 'stated',
              confidence: 'supported',
              anchor: {
                version: 1,
                page: 1,
                start: 0,
                end: quote.length,
                quote,
              },
            },
          ],
        },
        {
          dimensionId: 'variables',
          state: 'not-applicable',
          reason: 'Qualitative review without empirical variables.',
        },
      ],
    };

    const { output, repairedCount } = repairExtractAnchors(raw, paperText);
    expect(repairedCount).toBe(1);
    const item = output.dimensions[0]?.items?.[0];
    expect(item).toBeDefined();
    expect(resolveAnchor(paperText, { ...item!.anchor, libraryEntryId: ENTRY_ID }).resolved).toBe(true);
  });
});
