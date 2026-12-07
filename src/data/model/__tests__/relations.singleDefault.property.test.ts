/**
 * The validity map keeps at most one default relation per unordered pair of
 * node types, so a connector drawn between two types has one unambiguous
 * starting relation (requirement 9.13). The symmetric `related-to` fallback is
 * not a per-pair default and is skipped. A matching case: source → theme
 * carries several relations after the M1 rows, yet none is marked default, so
 * the pair falls back to `related-to` whichever way it is drawn (9.10).
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import {
  FALLBACK_RELATION,
  NODE_TYPE_IDS,
  RELATIONS,
  RELATION_IDS,
  defaultRelation,
} from '../index';
import type { NodeTypeId, RelationDefinition, RelationEndpoint, RelationId } from '../index';

function matches(end: RelationEndpoint, type: NodeTypeId): boolean {
  return end === 'any' || end === type;
}

/** The relations that mark a default fitting this unordered pair, fallback aside. */
function defaultsFor(a: NodeTypeId, b: NodeTypeId): RelationId[] {
  return RELATION_IDS.filter((id) => {
    if (id === FALLBACK_RELATION) return false;
    return (RELATIONS[id] as RelationDefinition).pairs.some(
      (p) =>
        p.default === true &&
        ((matches(p.subject, a) && matches(p.object, b)) ||
          (matches(p.subject, b) && matches(p.object, a))),
    );
  });
}

const nodeType = fc.constantFrom<NodeTypeId>(...NODE_TYPE_IDS);

describe('Validity_Map single-default invariant', () => {
  // Feature: evidence-library, Property 12: Validity_Map single-default invariant
  test('at most one default per unordered pair, and source–theme falls back to related-to', () => {
    fc.assert(
      fc.property(nodeType, nodeType, (a, b) => {
        expect(defaultsFor(a, b).length).toBeLessThanOrEqual(1);
      }),
      { numRuns: 100 },
    );

    // 9.10: source → theme carries supports/contradicts/notes-limitation but no
    // default, so defaultRelation gives the fallback in both orientations.
    expect(defaultRelation('source', 'theme')).toBe('related-to');
    expect(defaultRelation('theme', 'source')).toBe('related-to');
  });
});
