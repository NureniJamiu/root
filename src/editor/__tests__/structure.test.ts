// @vitest-environment node
import { describe, expect, test } from 'vitest';

import { documentSchema } from '../schema';
import {
  computeRegionProseHash,
  migrateDocumentStructure,
  reconcileStructureWithContent,
  sectionWordCounts,
} from '../structure';
import { DOCUMENT_TEMPLATES } from '../templates';

describe('DocumentStructure and academic templates', () => {
  test('every template fits the shared ProseMirror schema and academic templates bind section headings', () => {
    for (const tmpl of DOCUMENT_TEMPLATES) {
      const built = tmpl.build();
      const pm = documentSchema().nodeFromJSON(built.content);
      expect(() => pm.check(), `${tmpl.id} failed schema check`).not.toThrow();
      if (tmpl.academic) {
        expect(built.structure.kind).toBe('academic');
        expect(built.structure.sections.length).toBeGreaterThanOrEqual(5);
        for (const sec of built.structure.sections) {
          expect(sec.headingBlockId).toBeTruthy();
        }
      } else {
        expect(built.structure.kind).toBe('freeform');
      }
    }
  });

  test('migrateDocumentStructure upgrades null or malformed v1 state cleanly to freeform v2', () => {
    expect(migrateDocumentStructure(null)).toEqual({
      kind: 'freeform',
      sections: [],
      regions: [],
      formattingProfileId: null,
    });
    expect(migrateDocumentStructure('{not-json')).toEqual({
      kind: 'freeform',
      sections: [],
      regions: [],
      formattingProfileId: null,
    });
  });

  test('sectionWordCounts counts body words per section and reconcile marks deleted headings null', () => {
    const diss = DOCUMENT_TEMPLATES.find((t) => t.id === 'dissertation')!.build();
    const counts = sectionWordCounts(diss.content, diss.structure.sections);
    expect(counts.abstract).toBeGreaterThan(10);
    expect(counts.ch1).toBeGreaterThan(5);

    // Delete the abstract heading from content; reconcile sets its headingBlockId to null.
    const withoutAbstract = {
      ...diss.content,
      content: (diss.content.content ?? []).filter((b) => b.attrs?.id !== diss.structure.sections[0]!.headingBlockId),
    };
    const reconciled = reconcileStructureWithContent(withoutAbstract, diss.structure);
    expect(reconciled.sections[0]!.headingBlockId).toBeNull();
    expect(reconciled.sections[1]!.headingBlockId).not.toBeNull();
  });

  test('adding a new paragraph under an anchored heading transitions ownership from generated to researcher-owned', () => {
    const content = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2, id: 'h-intro' }, content: [{ type: 'text', text: 'Introduction' }] },
        { type: 'paragraph', attrs: { id: 'p-1' }, content: [{ type: 'text', text: 'Generated opening sentence.' }] },
      ],
    };
    const baseline = computeRegionProseHash(content, { headingBlockId: 'h-intro', blockIds: ['h-intro', 'p-1'] });
    const structure = migrateDocumentStructure({
      kind: 'academic',
      sections: [],
      regions: [
        {
          id: 'r1',
          headingBlockId: 'h-intro',
          blockIds: ['h-intro', 'p-1'],
          sourceNodeIds: ['11111111-1111-4111-8111-111111111111'],
          sourceLibraryEntryIds: [],
          nodeSnapshots: {},
          proseBaselineHash: baseline,
          ownership: 'generated',
          origin: 'ai',
          syncedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      formattingProfileId: null,
    });

    expect(reconcileStructureWithContent(content, structure).regions[0]?.ownership).toBe('generated');

    const withAddedParagraph = {
      type: 'doc',
      content: [
        ...content.content,
        { type: 'paragraph', attrs: { id: 'p-2' }, content: [{ type: 'text', text: 'Researcher added nuance.' }] },
      ],
    };
    expect(reconcileStructureWithContent(withAddedParagraph, structure).regions[0]?.ownership).toBe('researcher-owned');
  });
});
