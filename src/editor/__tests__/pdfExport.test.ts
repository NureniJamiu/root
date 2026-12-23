// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, test } from 'vitest';

import type { Node } from '../../data';
import { documentToPdf } from '../export/pdf';
import { IDEA_CARD, IDEA_REF } from '../links';

const TS = '2024-01-01T00:00:00.000Z';
const F1 = '00000000-0000-4000-8000-000000000001';
const S1 = '00000000-0000-4000-8000-000000000002';

const ideas = new Map<string, Node>([
  [
    F1,
    {
      id: F1,
      type: 'finding',
      title: 'Annual wins 3 to 1',
      body: 'Survey of 400 buyers. https://example.com/report',
      images: [],
      position: { x: 0, y: 0 },
      collapsed: false,
      createdAt: TS,
      updatedAt: TS,
      fields: {},
      provenance: { origin: 'researcher' as const, edited: false },
    },
  ],
  [
    S1,
    {
      id: S1,
      type: 'finding',
      title: 'Sleep consolidates memory',
      body: 'Confirmed across trials.',
      images: [],
      position: { x: 0, y: 0 },
      collapsed: false,
      createdAt: TS,
      updatedAt: TS,
      fields: {},
      source: {
        kind: 'article',
        title: 'Sleep and memory consolidation',
        authors: ['Matthew Walker', 'Stickgold, Robert'],
        published: '2004',
        container: 'Neuron',
        doi: '10.1016/j.neuron.2004.08.031',
      },
      provenance: { origin: 'researcher' as const, edited: false },
    },
  ],
]);

async function readPdfText(blob: Blob): Promise<{ pageCount: number; width: number; height: number; text: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parsed = await PDFDocument.load(bytes);
  const firstPage = parsed.getPage(0);
  const { width, height } = firstPage.getSize();

  const loading = getDocument({ data: bytes, useSystemFonts: true });
  const pdf = await loading.promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await loading.destroy();
  return { pageCount: pdf.numPages, width, height, text: pages.join('\n') };
}

describe('documentToPdf', () => {
  test('renders headings, blocks, citations, notes, tables and Unicode safely', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Key Findings' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Buyers prefer ' },
            { type: IDEA_REF, attrs: { id: F1, label: '' } },
            { type: 'text', text: ' and ' },
            { type: IDEA_REF, attrs: { id: S1, label: '' } },
            { type: 'text', text: ' → verified ✦.' },
          ],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Task complete' }] }] },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metric' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Outcome' }] }] },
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
        { type: IDEA_CARD, attrs: { nodeId: F1, label: '' } },
      ],
    };

    const blob = await documentToPdf({
      title: 'Research Summary',
      content,
      ideas,
      citations: 'harvard',
      layout: { pageSize: 'Letter', fontFamily: 'serif', bodyFontSizePt: 12, lineSpacing: 1.5 },
    });

    expect(blob.type).toBe('application/pdf');
    const out = await readPdfText(blob);
    expect(Math.round(out.width)).toBe(612);
    expect(Math.round(out.height)).toBe(792);
    expect(out.pageCount).toBeGreaterThanOrEqual(2);
    expect(out.text).toContain('Research Summary');
    expect(out.text).toContain('Key Findings');
    expect(out.text).toContain('Annual wins 3 to 1');
    expect(out.text).toContain('Reference List');
    expect(out.text).toContain('Walker, M. and Stickgold, R. (2004)');
    expect(out.text).toContain('Notes');
    expect(out.text).toContain('Retention');
  });
});

describe('tracked changes in PDF export', () => {
  test('exports only accepted changes', async () => {
    const attrs = {
      changeId: 'c1',
      kind: 'replace',
      authorId: 'u1',
      authorName: 'Ada',
      timestamp: TS,
    };
    const content: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'The ' },
            { type: 'text', text: 'discarded', marks: [{ type: 'trackedDelete', attrs }] },
            { type: 'text', text: 'accepted', marks: [{ type: 'trackedInsert', attrs }] },
            { type: 'text', text: ' wording.' },
          ],
        },
      ],
    };
    const out = await readPdfText(await documentToPdf({ title: 'Tracked', content, ideas }));
    expect(out.text).toContain('accepted');
    expect(out.text).toContain('wording.');
    expect(out.text).not.toContain('discarded');
  });
});
