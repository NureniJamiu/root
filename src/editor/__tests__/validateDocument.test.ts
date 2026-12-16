// @vitest-environment node
import type { JSONContent } from '@tiptap/core';
import { describe, expect, it } from 'vitest';

import type { Node } from '../../data';
import { FORMATTING_PRESETS } from '../formattingProfile';
import type { FormattingProfile } from '../formattingProfile';
import { IDEA_REF, SOURCE_REF } from '../links';
import { emptyDocumentStructure } from '../structure';
import { DOCUMENT_TEMPLATES } from '../templates';
import { validateDocumentFormatting } from '../validateDocument';

const TS = '2026-01-01T00:00:00.000Z';

function makeProfile(status: 'proposed' | 'confirmed'): FormattingProfile {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    projectId: '00000000-0000-4000-8000-000000000002',
    name: 'University Guidelines',
    status,
    sourceName: 'guidelines.pdf',
    rules: {
      ...FORMATTING_PRESETS[0]!.rules,
      requiredSlots: ['abstract', 'introduction', 'methodology'],
      abstractMaxWords: 20,
    },
    anchors: [{ field: 'abstractMaxWords', page: 2, quote: 'Abstract must not exceed 20 words.' }],
    createdAt: TS,
    updatedAt: TS,
  };
}

describe('validateDocumentFormatting', () => {
  it('never enforces an unconfirmed proposed formatting profile (§0.3)', () => {
    const emptyContent: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };
    const issues = validateDocumentFormatting({
      content: emptyContent,
      structure: emptyDocumentStructure(),
      profile: makeProfile('proposed'),
    });
    expect(issues).toEqual([]);
  });

  it('flags missing required sections, abstract word-limit overflow, heading skips, and incomplete citations when confirmed', () => {
    const ENTRY_ID = '11111111-1111-4111-8111-111111111111';
    const content: JSONContent = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1, id: 'h-abs' }, content: [{ type: 'text', text: 'Abstract' }] },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two ',
            },
            { type: SOURCE_REF, attrs: { entryId: ENTRY_ID, label: 'Incomplete Entry' } },
          ],
        },
        // Jumps H1 -> H3 (skipping H2)
        { type: 'heading', attrs: { level: 3, id: 'h-sub' }, content: [{ type: 'text', text: 'Subsection jump' }] },
        { type: 'heading', attrs: { level: 1, id: 'h-intro' }, content: [{ type: 'text', text: 'Chapter 1: Introduction' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Introduction body prose.' }] },
        // Note: Methodology is missing!
      ],
    };

    const issues = validateDocumentFormatting({
      content,
      structure: emptyDocumentStructure(),
      profile: makeProfile('confirmed'),
      library: new Map([[ENTRY_ID, { id: ENTRY_ID, metadata: { title: 'Only Title No Author Or Year' } }]]),
    });

    const kinds = issues.map((i) => i.kind);
    expect(kinds).toContain('heading-hierarchy-skip');
    expect(kinds).toContain('abstract-word-limit');
    expect(kinds).toContain('missing-required-section');
    expect(kinds).toContain('incomplete-citation-metadata');
  });

  it('passes cleanly when all required sections, word limits, heading levels, and citation fields are satisfied', () => {
    const IDEA_ID = '22222222-2222-4222-8222-222222222222';
    const diss = DOCUMENT_TEMPLATES.find((t) => t.id === 'dissertation')!.build();
    // Shorten the abstract hint under 20 words so it satisfies makeProfile('confirmed').
    const content: JSONContent = {
      type: 'doc',
      content: (diss.content.content ?? []).map((b) =>
        b.attrs?.id === 'sec-dissertation-abstract-hint'
          ? {
              type: 'paragraph',
              attrs: { id: 'sec-dissertation-abstract-hint' },
              content: [
                { type: 'text', text: 'Concise twelve-word abstract citing ' },
                { type: IDEA_REF, attrs: { id: IDEA_ID, label: 'Walker' } },
              ],
            }
          : b,
      ),
    };
    const ideas = new Map<string, Node>([
      [
        IDEA_ID,
        {
          id: IDEA_ID,
          type: 'finding',
          title: 'Walker',
          body: '',
          images: [],
          position: { x: 0, y: 0 },
          collapsed: false,
          createdAt: TS,
          updatedAt: TS,
          fields: {},
          source: {
            kind: 'article',
            title: 'Sleep and memory',
            authors: ['Matthew Walker'],
            published: '2004',
            container: 'Neuron',
          },
          provenance: { origin: 'researcher', edited: false },
        },
      ],
    ]);

    const issues = validateDocumentFormatting({
      content,
      structure: diss.structure,
      profile: makeProfile('confirmed'),
      ideas,
    });
    expect(issues).toEqual([]);
  });
});
