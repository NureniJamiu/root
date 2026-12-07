// @vitest-environment node
/**
 * Property test — Property 32: Loader equals schema parse (task 1.13).
 *
 * // Feature: evidence-library, Property 32: Loader equals schema parse
 *
 * For any stored canvas, the server's stored-canvas loader result is
 * deep-equal to the `canvasSchema` parse result for the same input.
 *
 * The loader is `hydrate` inside `createProjectStore` (`src/lib/project-store.ts`),
 * exercised here through `store.get`. It runs the `migrateCanvas` chain on the
 * stored JSON. The schema parse is `canvasSchema.parse` of the identical raw
 * JSON, which runs the same chain inside its `z.preprocess` before validating.
 * Requirement 19.4 states the two must agree for any stored canvas, so a stored
 * canvas of version legacy, 1, 2 or 3 must load back exactly as the schema
 * parses it.
 *
 * Canvases are generated without inline image data: the store keeps image
 * bytes in a side table and hydrates them back on read, while `canvasSchema`
 * leaves the stored `IMAGE_REF_DATA_URL` placeholder untouched. That image
 * hydration is orthogonal to the migration chain this property is about, so
 * image-free canvases let the two code paths be compared directly.
 *
 * Validates: Requirements 19.4.
 */

import Database from 'better-sqlite3';
import fc from 'fast-check';
import { beforeEach, describe, expect, test } from 'vitest';

import { canvasSchema } from '../../data/schema';
import type { Canvas } from '../../data/types';
import { arbRichCanvas, toV1 } from '../../data/__tests__/arbitraries';
import { createProjectStore, type ProjectStore } from '../project-store';
import { ensureSchema } from '../schema';
import { sqliteSql } from '../sql';

const USER = 'user-1';

/** A rich canvas with every inline image dropped (see the file header). */
const arbImagelessCanvas: fc.Arbitrary<Canvas> = arbRichCanvas.map((c) => ({
  ...c,
  nodes: c.nodes.map((node) => ({ ...node, images: [] })),
}));

/**
 * A stored canvas as JSON, tagged with the version it is stored at. Each
 * variant is a shape the `migrateCanvas` chain must bring up to version 3:
 *
 *   - `legacy`: nodes carry `parentId`, there is no `edges` array and no
 *     `schemaVersion`, as projects were stored before connectors were first
 *     class.
 *   - `1`: the pre-v2 shape (`toV1`): no `schemaVersion`, no node `fields` or
 *     `provenance`, no edge `relationType` or `provenance`, an `edges` array.
 *   - `2`: a current-shape canvas stamped `schemaVersion: 2` (v2 and v3 differ
 *     only by the version number).
 *   - `3`: the current shape, stored unchanged.
 */
type StoredCanvas = { version: 'legacy' | 1 | 2 | 3; input: Record<string, unknown> };

/**
 * Turn a canvas into the legacy `parentId` shape. Each node keeps at most one
 * parent — the source of its first incoming connector — which is exactly what
 * the legacy tree format could represent; nodes with no incoming connector are
 * roots (`parentId: null`). Only the fields a legacy card carried survive.
 */
function toLegacy(c: Canvas): Record<string, unknown> {
  const parentOf = new Map<string, string>();
  for (const e of c.edges) {
    if (!parentOf.has(e.target)) parentOf.set(e.target, e.source);
  }
  return {
    id: c.id,
    title: c.title,
    updatedAt: c.updatedAt,
    nodes: c.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      images: [],
      position: n.position,
      collapsed: n.collapsed,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      parentId: parentOf.get(n.id) ?? null,
    })),
  };
}

const arbStored: fc.Arbitrary<StoredCanvas> = fc.oneof(
  arbImagelessCanvas.map((c): StoredCanvas => ({ version: 'legacy', input: toLegacy(c) })),
  arbImagelessCanvas.map((c): StoredCanvas => ({ version: 1, input: toV1(c) })),
  arbImagelessCanvas.map((c): StoredCanvas => ({
    version: 2,
    input: { ...JSON.parse(JSON.stringify(c)), schemaVersion: 2 },
  })),
  arbImagelessCanvas.map((c): StoredCanvas => ({ version: 3, input: JSON.parse(JSON.stringify(c)) })),
);

describe('Feature: evidence-library, Property 32: Loader equals schema parse', () => {
  let db: Database.Database;
  let store: ProjectStore;

  beforeEach(() => {
    db = new Database(':memory:');
    ensureSchema(db);
    store = createProjectStore(sqliteSql(db));
  });

  test('the loader result deep-equals the schema parse for a stored canvas of any version', async () => {
    await fc.assert(
      fc.asyncProperty(arbStored, async ({ input }) => {
        // Seed a row we can overwrite with the raw stored JSON, mirroring how a
        // canvas saved by an older build sits in the table.
        const project = await store.create(USER, { title: 'seed' });
        const raw = JSON.stringify({ ...input, id: project.id });
        db.prepare('UPDATE project SET canvas = ? WHERE id = ?').run(raw, project.id);

        const loaded = (await store.get(USER, project.id))!.canvas;
        const parsed = canvasSchema.parse(JSON.parse(raw));

        expect(loaded).toStrictEqual(parsed);
      }),
      { numRuns: 100 },
    );
  });
});
