// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import type { Node } from '../../data';
import { sourceMarker } from '../../lib/ai/citations';
import { linkCitations } from '../aiDraft';
import { documentToBibtex } from '../export/bibtex';
import { documentToDocx } from '../export/docx';
import { documentToMarkdown } from '../export/markdown';
import type { LibraryCitationEntry } from '../export/notes';
import { documentToPdf } from '../export/pdf';
import { IDEA_REF, SOURCE_REF, countWords, extractLinks } from '../links';
import { documentSchema } from '../schema';

const TS = '2026-01-01T00:00:00.000Z';
const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
const FAKE_ENTRY_ID = '99999999-9999-4999-8999-999999999999';
const SOURCE_CARD_ID = '22222222-2222-4222-8222-222222222222';

const library = new Map<string, LibraryCitationEntry>([
  [
    ENTRY_ID,
    {
      id: ENTRY_ID,
      metadata: {
        title: 'Sleep and memory consolidation',
        authors: ['Matthew Walker', 'Stickgold, Robert'],
        year: 2004,
        container: 'Neuron',
        volume: '44',
        issue: '1',
        pages: '121-133',
        doi: '10.1016/j.neuron.2004.08.031',
      },
    },
  ],
]);

const ideas = new Map<string, Node>([
  [
    SOURCE_CARD_ID,
    {
      id: SOURCE_CARD_ID,
      type: 'source',
      title: 'Walker & Stickgold (2004)',
      body: 'Landmark review.',
      images: [],
      position: { x: 0, y: 0 },
      collapsed: false,
      createdAt: TS,
      updatedAt: TS,
      fields: { libraryEntryId: ENTRY_ID },
      provenance: { origin: 'researcher', edited: false },
    },
  ],
]);

describe('Evidence Library sourceRef schema and resolution', () => {
  test('ProseMirror schema accepts sourceRef and extractLinks tracks libraryMentions', () => {
    const doc: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Prior work ' },
            {
              type: SOURCE_REF,
              attrs: {
                entryId: ENTRY_ID,
                label: 'Walker & Stickgold (2004)',
                version: 1,
                page: 4,
                start: 10,
                end: 42,
                quote: 'REM sleep stabilizes procedural memory',
              },
            },
            { type: 'text', text: ' confirms this.' },
          ],
        },
      ],
    };

    const pmNode = documentSchema().nodeFromJSON(doc);
    expect(() => pmNode.check()).not.toThrow();
    expect(extractLinks(doc)).toEqual({
      mentions: [],
      embeds: [],
      libraryMentions: [ENTRY_ID],
    });
    expect(countWords(doc)).toBe(5);
  });

  test('linkCitations resolves verified entry and passage-anchor markers and drops fabricated ones', () => {
    const anchorMarker = sourceMarker({
      kind: 'anchor',
      anchor: {
        libraryEntryId: ENTRY_ID,
        version: 1,
        page: 7,
        start: 100,
        end: 138,
        quote: 'Slow-wave sleep consolidates declarative recall.',
      },
    });
    const fakeAnchorMarker = sourceMarker({
      kind: 'anchor',
      anchor: {
        libraryEntryId: FAKE_ENTRY_ID,
        version: 1,
        page: 1,
        start: 0,
        end: 10,
        quote: 'Fabricated',
      },
    });

    const input: JSONContent[] = [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `Verified [[entry:${ENTRY_ID}]] and passage ${anchorMarker}, but fabricated [[entry:${FAKE_ENTRY_ID}]] and ${fakeAnchorMarker} vanish.`,
          },
        ],
      },
    ];

    const linked = linkCitations(input, ideas, library);
    const nodes = linked[0]!.content ?? [];
    const sourceRefs = nodes.filter((n) => n.type === SOURCE_REF);
    expect(sourceRefs).toHaveLength(2);
    expect(sourceRefs[0]!.attrs).toMatchObject({
      entryId: ENTRY_ID,
      label: 'Walker & Stickgold (2004)',
      page: null,
    });
    expect(sourceRefs[1]!.attrs).toMatchObject({
      entryId: ENTRY_ID,
      version: 1,
      page: 7,
      start: 100,
      end: 138,
      quote: 'Slow-wave sleep consolidates declarative recall.',
    });
  });

  test('Markdown, DOCX, PDF and BibTeX exporters resolve sourceRef and Source cards to full Library metadata', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Direct library citation ' },
            {
              type: SOURCE_REF,
              attrs: {
                entryId: ENTRY_ID,
                label: 'Walker & Stickgold (2004)',
                version: 1,
                page: 12,
                start: 10,
                end: 30,
                quote: 'Consolidation requires sleep.',
              },
            },
            { type: 'text', text: ' and canvas source card ' },
            { type: IDEA_REF, attrs: { id: SOURCE_CARD_ID, label: 'Walker & Stickgold (2004)' } },
            { type: 'text', text: '.' },
          ],
        },
      ],
    };

    const md = documentToMarkdown({ title: 'Review', content, ideas, library, citations: 'apa' });
    expect(md).toContain('Walker & Stickgold (2004), p. 12[^1]');
    expect(md).toContain('*Neuron*, *44*(1), 121-133.');
    // Deduplicated in the reference list even though cited via both sourceRef and Source card!
    expect(md.match(/Walker, M\., & Stickgold, R\. \(2004\)/g)).toHaveLength(3); // 1 in References + 2 footnotes

    const bib = documentToBibtex(content, ideas, library);
    expect(bib.count).toBe(1);
    expect(bib.text).toContain('volume = {44}');
    expect(bib.text).toContain('number = {1}');
    expect(bib.text).toContain('pages = {121-133}');

    const docxBlob = await documentToDocx({ title: 'Review', content, ideas, library, citations: 'harvard' });
    const zip = await JSZip.loadAsync(await docxBlob.arrayBuffer());
    const docXml = await zip.file('word/document.xml')!.async('string');
    expect(docXml).toContain('Reference List');
    expect(docXml).toContain('44(1), pp. 121-133');

    const pdfBlob = await documentToPdf({ title: 'Review', content, ideas, library, citations: 'ieee' });
    expect(pdfBlob.size).toBeGreaterThan(800);
  });
});
