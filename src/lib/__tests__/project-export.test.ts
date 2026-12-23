// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { canvasSchema } from '../../data';
import type { Canvas } from '../../data';
import { buildProjectExport, buildProjectZip, projectExportFileName } from '../project-export';
import type { ProjectExportInput } from '../project-export';

const AT = '2026-01-01T00:00:00.000Z';

const DOC_CONTENT = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'The study asks a question.' }] }],
} as const;

function canvas(): Canvas {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    schemaVersion: 3,
    title: 'Study',
    nodes: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'Objective',
        body: 'What the study will establish',
        images: [],
        type: 'objective',
        fields: {},
        provenance: { origin: 'researcher', edited: false },
        position: { x: 0, y: 0 },
        collapsed: false,
        createdAt: AT,
        updatedAt: AT,
      } as Canvas['nodes'][number],
    ],
    edges: [],
    updatedAt: AT,
  };
}

function input(overrides: Partial<ProjectExportInput> = {}): ProjectExportInput {
  return {
    project: {
      id: 'project-1',
      title: 'Study',
      nodeCount: 1,
      createdAt: AT,
      updatedAt: AT,
      canvas: canvas(),
    },
    documents: [
      {
        id: 'doc-1',
        projectId: 'project-1',
        title: 'Draft',
        content: DOC_CONTENT as never,
        structure: { kind: 'freeform', sections: [], regions: [] } as never,
        wordCount: 5,
        revision: 1,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    comments: [
      {
        id: 'comment-1',
        projectId: 'project-1',
        objectKind: 'node',
        objectId: '11111111-1111-4111-8111-111111111111',
        parentId: null,
        authorId: 'user-1',
        authorName: 'Owner',
        authorEmail: 'owner@example.com',
        body: 'Sharpen this.',
        objectFingerprint: 'fp',
        objectSnapshot: { kind: 'node', title: 'Objective' },
        status: 'open',
        resolvedBy: null,
        resolvedAt: null,
        deletedAt: null,
        deletedBy: null,
        deletedByName: '',
        anchorStart: null,
        anchorEnd: null,
        anchorQuote: null,
        suggestion: null,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    events: [
      {
        id: 'event-1',
        projectId: 'project-1',
        actorId: 'user-1',
        actorName: 'Owner',
        actorKind: 'researcher',
        action: 'node.edited',
        objectKind: 'node',
        objectId: '11111111-1111-4111-8111-111111111111',
        beforeHash: 'a',
        afterHash: 'b',
        summary: 'Edited Objective',
        metadata: { changed: ['title'] },
        at: AT,
      },
    ],
    snapshots: [
      { version: 1, summary: 'Before this save', actorId: 'user-1', actorName: 'Owner', byteSize: 100, createdAt: AT },
    ],
    inclusions: [
      {
        projectId: 'project-1',
        entryId: 'entry-accepted',
        status: 'accepted',
        origin: 'researcher',
        relevance: 'high',
        reason: null,
        createdAt: AT,
        updatedAt: AT,
      },
      {
        projectId: 'project-1',
        entryId: 'entry-candidate',
        status: 'candidate',
        origin: 'researcher',
        relevance: 'low',
        reason: null,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    entries: [
      {
        id: 'entry-accepted',
        contentState: 'full-text',
        verificationStatus: 'verified',
        origin: 'researcher',
        sourceQuality: 'high',
        metadata: { title: 'A paper', authors: ['Ada Lovelace'], year: '2024' },
        registryRecord: null,
        originalMime: 'application/pdf',
        originalSha256: null,
        pageNotes: null,
        createdAt: AT,
        updatedAt: AT,
      },
    ],
    formattingProfiles: [],
    generatedAt: AT,
    ...overrides,
  };
}

describe('project export', () => {
  it('exports the canvas, documents, comments and history with a schema version', () => {
    const exported = buildProjectExport(input());
    expect(exported.format).toBe('root-project');
    expect(exported.schemaVersion).toBe(3);
    expect(exported.project.id).toBe('project-1');
    expect(exported.documents[0]!.title).toBe('Draft');
    expect(exported.comments).toHaveLength(1);
    expect(exported.history.events).toHaveLength(1);
    expect(exported.history.snapshots).toHaveLength(1);
  });

  it('exports only accepted inclusions, with their citation metadata', () => {
    const exported = buildProjectExport(input());
    expect(exported.library.inclusions).toHaveLength(1);
    expect(exported.library.inclusions[0]!.entryId).toBe('entry-accepted');
    expect(exported.library.inclusions[0]!.metadata.title).toBe('A paper');
  });

  it('round-trips the exported canvas through the schema', () => {
    const exported = buildProjectExport(input());
    expect(canvasSchema.safeParse(exported.canvas).success).toBe(true);
  });

  it('names the file safely after the project and date', () => {
    expect(projectExportFileName('My Study: 2026!', 'zip', new Date('2026-03-04T00:00:00.000Z'))).toBe(
      'my-study-2026-2026-03-04.zip',
    );
    expect(projectExportFileName('   ', 'json', new Date('2026-03-04T00:00:00.000Z'))).toBe('project-2026-03-04.json');
  });

  it('builds a ZIP with the project, Markdown documents and the inclusion list', async () => {
    const source = input();
    const exported = buildProjectExport(source);
    const bytes = await buildProjectZip(exported, source);
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.keys(zip.files).sort();

    expect(names).toContain('project.json');
    expect(names).toContain('README.txt');
    expect(names).toContain('library/inclusions.json');
    expect(names.some((name) => name.startsWith('documents/'))).toBe(true);
    expect(names.some((name) => name.startsWith('library/originals/'))).toBe(false);

    const projectJson = JSON.parse(await zip.file('project.json')!.async('string')) as { project: { id: string } };
    expect(projectJson.project.id).toBe('project-1');
    const markdown = await zip.file('documents/Draft.md')!.async('string');
    expect(markdown).toContain('The study asks a question.');
  });

  it('includes images embedded on cards and originals only when asked', async () => {
    const source = input();
    const withImage = canvas();
    withImage.nodes[0]!.images = [
      { id: 'img-1', dataUrl: 'data:image/png;base64,AAAA', width: 1, height: 1 } as never,
    ];
    const exported = buildProjectExport({ ...source, project: { ...source.project, canvas: withImage } });
    const withoutOriginals = await buildProjectZip(exported, source);
    const { default: JSZip } = await import('jszip');
    const names = Object.keys((await JSZip.loadAsync(withoutOriginals)).files);
    expect(names).toContain('images/img-1.png');

    const withOriginals = await buildProjectZip(
      exported,
      source,
      { includeOriginals: true, readOriginal: async () => ({ bytes: Uint8Array.from([1, 2]), mime: 'application/pdf' }) },
    );
    const originals = Object.keys((await JSZip.loadAsync(withOriginals)).files);
    expect(originals).toContain('library/originals/entry-accepted.pdf');
  });
});
