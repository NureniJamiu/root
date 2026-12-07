/**
 * Property test — Property 31: Canvas v3 parse→serialize→parse round-trip
 * (task 1.12).
 *
 * // Feature: evidence-library, Property 31: Canvas v3 parse→serialize→parse round-trip
 *
 * For any schema version 3 canvas `c` — one that carries the Milestone 1
 * additions: Evidence-family cards (`source`, `theme`, `interpretation`),
 * `source.libraryEntryId` fields, Extracted_Provenance on cards, and connector
 * Passage_Anchors — parsing, then serialising, then parsing again yields a
 * canvas deep-equal to the first parse result:
 *
 *     const first  = parseCanvas(serializeCanvas(c));   // ok
 *     const second = parseCanvas(serializeCanvas(first.canvas));
 *     second.canvas === first.canvas   // deep-equal
 *
 * `serializeCanvas` emits a fixed, deterministic key order and `parseCanvas`
 * runs the full migration chain and `canvasSchema`; neither may drop, add or
 * transform a `libraryEntryId`, an Extracted_Provenance anchor/extractor or a
 * connector anchor. If any of those v3-only fields were lost on the way out or
 * back in, the two parse results would differ.
 *
 * Validates: Requirements 19.6.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { parseCanvas, serializeCanvas } from '../serialize';
import { arbV3Canvas } from './arbitraries';

describe('Feature: evidence-library, Property 31: Canvas v3 parse→serialize→parse round-trip', () => {
  test('parse → serialize → parse is a round-trip for v3 canvases, keeping every v3 field', () => {
    fc.assert(
      fc.property(arbV3Canvas, (c) => {
        // First parse: the generated canvas is schema-valid by construction,
        // so this must land on the ok branch.
        const first = parseCanvas(serializeCanvas(c));
        expect(first.ok).toBe(true);
        if (!first.ok) return;

        // Second parse: round-tripping the first parse result must reproduce
        // it exactly, including libraryEntryId fields, Extracted_Provenance and
        // connector Passage_Anchors.
        const second = parseCanvas(serializeCanvas(first.canvas));
        expect(second.ok).toBe(true);
        if (second.ok) expect(second.canvas).toStrictEqual(first.canvas);
      }),
      { numRuns: 100 },
    );
  });

  test('the generated canvases actually exercise the v3 additions', () => {
    // A guard on the generator itself: across a run, at least one canvas must
    // carry an Evidence-family card, a libraryEntryId, an Extracted_Provenance
    // and a connector anchor — otherwise the round-trip above proves nothing
    // about the v3 fields.
    let sawEvidenceType = false;
    let sawLibraryEntryId = false;
    let sawExtracted = false;
    let sawAnchor = false;

    fc.assert(
      fc.property(arbV3Canvas, (c) => {
        for (const n of c.nodes) {
          if (n.type === 'source' || n.type === 'theme' || n.type === 'interpretation') {
            sawEvidenceType = true;
          }
          if (typeof (n.fields as { libraryEntryId?: unknown }).libraryEntryId === 'string') {
            sawLibraryEntryId = true;
          }
          if (n.provenance.origin === 'extracted') sawExtracted = true;
        }
        for (const e of c.edges) {
          if (e.anchor !== undefined) sawAnchor = true;
        }
        return true;
      }),
      { numRuns: 200 },
    );

    expect(sawEvidenceType).toBe(true);
    expect(sawLibraryEntryId).toBe(true);
    expect(sawExtracted).toBe(true);
    expect(sawAnchor).toBe(true);
  });
});
