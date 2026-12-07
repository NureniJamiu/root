/**
 * Unit tests for canvas schema version edge cases (M1, Requirement 19).
 *
 * Four scenarios the version-3 schema and the server's downgrade guard have
 * to get exactly right:
 *   1. A canvas that claims a version above 3 is rejected as unsupported
 *      (19.10), rather than being migrated or guessed at.
 *   2. A save of a lower-version canvas over a stored version-3 canvas is
 *      refused with the 409 `stale-schema` response, and the stored canvas is
 *      left unchanged (19.7).
 *   3. Opening a stored version-2 canvas leaves it at version 2 in storage
 *      until the next successful save, which rewrites it at version 3 — the
 *      lazy rewrite-on-save (19.9).
 *   4. An Extracted_Provenance or connector Passage_Anchor that names a
 *      library entry or Paper_Text version that no longer exists still parses,
 *      with every anchor field kept unchanged (10.14).
 */

// @vitest-environment node
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';

import { addChild, addNode, emptyCanvas } from '../mutators';
import { CANVAS_SCHEMA_VERSION, canvasSchema } from '../schema';
import type { Canvas, Edge, Node, UUID } from '../types';
import { memoryBlobStore } from '../../lib/blob-store';
import { createProjectStore, ProjectError } from '../../lib/project-store';
import type { ProjectStore } from '../../lib/project-store';
import { ensureSchema } from '../../lib/schema';
import { sqliteSql } from '../../lib/sql';

const CANVAS_ID = '00000000-0000-4000-8000-000000000010';
const TIMESTAMP = '2024-01-01T00:00:00.000Z';
const NODE_IDS = {
  a: '00000000-0000-4000-8000-00000000000a',
  b: '00000000-0000-4000-8000-00000000000b',
} as const;
const DELETED_ENTRY = '11111111-1111-4111-8111-111111111111';

function makeNode(id: UUID, overrides: Partial<Node> = {}): Node {
  return {
    id,
    title: '',
    body: '',
    images: [],
    type: 'topic',
    fields: {},
    provenance: { origin: 'researcher', edited: false },
    position: { x: 0, y: 0 },
    collapsed: false,
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    ...overrides,
  };
}

function makeEdge(source: UUID, target: UUID, overrides: Partial<Edge> = {}): Edge {
  return {
    id: '30000000-0000-4000-8000-000000000001',
    source,
    target,
    sourceSide: 'right',
    targetSide: 'left',
    sourcePinned: false,
    targetPinned: false,
    relationType: 'related-to',
    provenance: { origin: 'researcher', edited: false },
    ...overrides,
  };
}

function makeCanvas(nodes: Node[], edges: Edge[] = []): Canvas {
  return { id: CANVAS_ID, schemaVersion: 3, title: '', nodes, edges, updatedAt: TIMESTAMP };
}

/**
 * The same (version 3) canvas as a version 2 store would have held it: the
 * full typed graph stamped `schemaVersion: 2`, carrying none of the v3-only
 * additions. Inlined rather than imported so this file does not depend on the
 * canvas arbitraries that tasks 1.10–1.13 edit in parallel.
 */
function toV2(c: Canvas): Record<string, unknown> {
  return { ...(c as Record<string, unknown>), schemaVersion: 2 };
}

/* -------------------------------------------------------------------------- */
/* 1. A version above 3 is rejected as unsupported (19.10)                    */
/* -------------------------------------------------------------------------- */

describe('canvasSchema — a version above 3 is unsupported', () => {
  it('rejects a version 4 canvas instead of migrating or guessing', () => {
    const result = canvasSchema.safeParse({ ...makeCanvas([makeNode(NODE_IDS.a)]), schemaVersion: 4 });
    expect(result.success).toBe(false);
    if (result.success) return;
    // The failure is about the version literal, not some downstream field.
    expect(result.error.issues.some((i) => i.path.includes('schemaVersion'))).toBe(true);
  });

  it('rejects far-future versions too', () => {
    expect(canvasSchema.safeParse({ ...makeCanvas([]), schemaVersion: 99 }).success).toBe(false);
  });

  it('still accepts the current version', () => {
    expect(canvasSchema.safeParse(makeCanvas([makeNode(NODE_IDS.a)])).success).toBe(true);
    expect(CANVAS_SCHEMA_VERSION).toBe(3);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. An anchor naming a deleted entry still parses (10.14)                   */
/* -------------------------------------------------------------------------- */

describe('canvasSchema — an anchor to a deleted entry still parses', () => {
  const danglingAnchor = {
    libraryEntryId: DELETED_ENTRY,
    version: 2,
    page: 7,
    start: 120,
    end: 164,
    quote: 'a passage whose library entry has since been deleted',
  };

  it('keeps a connector Passage_Anchor that names a deleted entry, unchanged', () => {
    const nodes = [makeNode(NODE_IDS.a, { type: 'source' }), makeNode(NODE_IDS.b, { type: 'theme' })];
    const edge = makeEdge(NODE_IDS.a, NODE_IDS.b, { relationType: 'supports', anchor: danglingAnchor });
    const result = canvasSchema.safeParse(makeCanvas(nodes, [edge]));
    expect(result.success).toBe(true);
    if (!result.success) return;
    // Structure alone is validated: resolving the anchor is a rule, not a parse.
    expect(result.data.edges[0]!.anchor).toStrictEqual(danglingAnchor);
  });

  it('keeps an Extracted_Provenance anchor that names a deleted Paper_Text version', () => {
    const extracted = makeNode(NODE_IDS.a, {
      type: 'finding',
      provenance: {
        origin: 'extracted',
        anchor: danglingAnchor,
        extractor: { by: 'researcher' },
        edited: false,
      },
    });
    const result = canvasSchema.safeParse(makeCanvas([extracted]));
    expect(result.success).toBe(true);
    if (!result.success) return;
    const prov = result.data.nodes[0]!.provenance;
    expect(prov.origin).toBe('extracted');
    if (prov.origin !== 'extracted') return;
    expect(prov.anchor).toStrictEqual(danglingAnchor);
  });
});

/* -------------------------------------------------------------------------- */
/* 2 & 3. Downgrade guard and lazy rewrite-on-save (19.7, 19.9)               */
/* -------------------------------------------------------------------------- */

describe('project store — schema version on save', () => {
  const USER = 'user-1';

  let db: Database.Database;
  let store: ProjectStore;

  beforeEach(() => {
    db = new Database(':memory:');
    ensureSchema(db);
    store = createProjectStore(sqliteSql(db), memoryBlobStore());
  });

  /** A small typed (version 3) canvas: a parent with one child connector. */
  function typedCanvas(): Canvas {
    let canvas = addNode({ ...emptyCanvas(), title: 'Typed' }, { position: { x: 0, y: 0 } });
    canvas = addChild(canvas, canvas.nodes[0]!.id, { position: { x: 400, y: 0 } });
    return canvas;
  }

  function storedVersion(id: string): number {
    const raw = db.prepare('SELECT canvas FROM project WHERE id = ?').get(id) as { canvas: string };
    return (JSON.parse(raw.canvas) as { schemaVersion: number }).schemaVersion;
  }

  it('refuses a v2 save over a stored v3 canvas with 409 stale-schema, leaving it unchanged', async () => {
    const canvas = typedCanvas();
    const project = await store.create(USER, { canvas });

    const stale = { ...toV2(canvas), title: 'Saved by an old tab' };
    await expect(
      store.update(USER, project.id, { canvas: stale as unknown as Canvas }),
    ).rejects.toMatchObject({ status: 409, code: 'stale-schema' });

    const kept = (await store.get(USER, project.id))!.canvas;
    expect(kept.title).toBe('Typed');
    expect(kept.schemaVersion).toBe(3);
    expect(storedVersion(project.id)).toBe(3);
  });

  it('wraps the stale-schema refusal in a ProjectError', async () => {
    const canvas = typedCanvas();
    const project = await store.create(USER, { canvas });
    await expect(
      store.update(USER, project.id, { canvas: toV2(canvas) as unknown as Canvas }),
    ).rejects.toBeInstanceOf(ProjectError);
  });

  it('leaves an opened v2 canvas at version 2 in storage until the next save', async () => {
    const canvas = typedCanvas();
    const project = await store.create(USER, { canvas });
    // Simulate a project last written by the v2 app.
    db.prepare('UPDATE project SET canvas = ? WHERE id = ?').run(
      JSON.stringify(toV2(canvas)),
      project.id,
    );
    expect(storedVersion(project.id)).toBe(2);

    // Opening (reading) migrates in memory but must not rewrite the row.
    const loaded = (await store.get(USER, project.id))!.canvas;
    expect(loaded.schemaVersion).toBe(3);
    expect(storedVersion(project.id)).toBe(2);
  });

  it('rewrites a stored v2 canvas at version 3 on the next successful save', async () => {
    const canvas = typedCanvas();
    const project = await store.create(USER, { canvas });
    db.prepare('UPDATE project SET canvas = ? WHERE id = ?').run(
      JSON.stringify(toV2(canvas)),
      project.id,
    );
    expect(storedVersion(project.id)).toBe(2);

    // A same-or-newer save is accepted and lands at the current version.
    const saved = await store.update(USER, project.id, { canvas: { ...canvas, title: 'Renamed' } });
    expect(saved).not.toBeNull();
    expect(storedVersion(project.id)).toBe(3);
    expect((await store.get(USER, project.id))!.canvas.title).toBe('Renamed');
  });

  it('accepts a v2 save over a stored v2 canvas and stores it at version 3', async () => {
    const canvas = typedCanvas();
    const project = await store.create(USER, { canvas });
    db.prepare('UPDATE project SET canvas = ? WHERE id = ?').run(
      JSON.stringify(toV2(canvas)),
      project.id,
    );

    // A v2 tab saving over a still-v2 row is not a downgrade; it is accepted.
    const saved = await store.update(USER, project.id, { canvas: toV2(canvas) as unknown as Canvas });
    expect(saved).not.toBeNull();
    expect(storedVersion(project.id)).toBe(3);
  });
});
