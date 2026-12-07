/**
 * Property test — Property 29: v2→v3 migration preserves everything but the
 * version (task 1.10).
 *
 * // Feature: evidence-library, Property 29: v2→v3 migration preserves everything but the version
 *
 * Version 3 of the canvas schema only adds optional capabilities on top of
 * version 2 (the Evidence node types, the M1 relations, the
 * `source.libraryEntryId` field, Extracted_Provenance and the connector
 * Passage_Anchor). A stored v2 canvas therefore migrates to v3 by a version
 * bump alone: every node, edge, node type, field, relation, Provenance value
 * and the workspace state stay byte-for-byte the same, no `libraryEntryId`,
 * Extracted_Provenance or anchor is introduced, and only `schemaVersion`
 * changes, from 2 to 3.
 *
 * The generator (`arbV2Canvas`) draws a rich typed-graph canvas — exercising
 * sources, image captions and text, hidden connectors, every pre-M1
 * provenance origin and the workspace — and stamps it version 2, which is the
 * exact shape a v2 store would hold.
 *
 * Validates: Requirements 19.3.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { migrateV2ToV3, migrateCanvas } from '../schema';
import { arbV2Canvas } from './arbitraries';

type Loose = Record<string, unknown>;

/** Deep walk asserting no node, edge or provenance carries a v3-only key. */
function assertNoV3Additions(canvas: Loose): void {
  const nodes = canvas.nodes as Loose[];
  const edges = canvas.edges as Loose[];

  for (const node of nodes) {
    // No `libraryEntryId` is invented on any node's fields.
    const fields = (node.fields ?? {}) as Loose;
    expect(Object.prototype.hasOwnProperty.call(fields, 'libraryEntryId')).toBe(false);
    // No Extracted_Provenance is introduced on a node.
    expect((node.provenance as Loose).origin).not.toBe('extracted');
    // No library entry link is attached to a node's source.
    if (node.source !== undefined) {
      expect(Object.prototype.hasOwnProperty.call(node.source as Loose, 'libraryEntryId')).toBe(false);
    }
  }

  for (const edge of edges) {
    // No connector Passage_Anchor is added.
    expect(Object.prototype.hasOwnProperty.call(edge, 'anchor')).toBe(false);
    // No Extracted_Provenance is introduced on a connector.
    expect((edge.provenance as Loose).origin).not.toBe('extracted');
  }
}

describe('Property 29: v2→v3 migration preserves everything but the version', () => {
  test('migrateV2ToV3 changes only schemaVersion (2 → 3)', () => {
    fc.assert(
      fc.property(arbV2Canvas, (v2) => {
        const v3 = migrateV2ToV3(v2) as Loose;

        // The one and only change is the version.
        expect(v3.schemaVersion).toBe(3);
        expect({ ...v3, schemaVersion: 2 }).toStrictEqual(v2);

        // Everything else is byte-for-byte what it was.
        expect(v3.id).toStrictEqual(v2.id);
        expect(v3.title).toStrictEqual(v2.title);
        expect(v3.updatedAt).toStrictEqual(v2.updatedAt);
        expect(v3.nodes).toStrictEqual(v2.nodes);
        expect(v3.edges).toStrictEqual(v2.edges);
        expect(v3.workspace).toStrictEqual(v2.workspace);

        // No v3-only state was conjured out of a v2 canvas.
        assertNoV3Additions(v3);
      }),
      { numRuns: 100 },
    );
  });

  test('the full migrateCanvas chain is a version bump for a v2 canvas', () => {
    fc.assert(
      fc.property(arbV2Canvas, (v2) => {
        const migrated = migrateCanvas(v2) as Loose;
        expect(migrated).toStrictEqual({ ...v2, schemaVersion: 3 });
      }),
      { numRuns: 100 },
    );
  });
});
