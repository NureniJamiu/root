/**
 * Property test — Property 11: Validity_Map orientation invariant (task 1.7).
 *
 * `Feature: evidence-library, Property 11: Validity_Map orientation invariant`
 *
 * For all relations and all pairs of distinct node types A and B, the
 * Validity_Map lists the relation for at most one of A → B and B → A, across
 * both the M0 rows and the rows added for M1. Reading the semantic direction
 * of an edge from its endpoint types (`orient`) is only well defined when a
 * relation never lists a distinct pair in both orientations.
 *
 * The property also pins the M0 part of the map: every M0 relation, pair,
 * label and default is unchanged against a frozen snapshot taken before the
 * M1 additions, so M1 only adds rows and relations and never rewrites the
 * ones M0 projects already rely on.
 *
 * Validates: Requirements 9.9.
 */

import fc from 'fast-check';
import { describe, expect, test } from 'vitest';

import { NODE_TYPE_IDS, RELATION_IDS, RELATIONS } from '../model';
import type { NodeTypeId, RelationDefinition, RelationEndpoint, RelationId } from '../model';

/** The concrete node types an endpoint stands for (`any` expands to all). */
const ends = (e: RelationEndpoint): readonly NodeTypeId[] => (e === 'any' ? NODE_TYPE_IDS : [e]);

/** The set of distinct ordered pairs `A>B` the relation lists, `any` expanded. */
function orientedPairs(relation: RelationId): Set<string> {
  const listed = new Set<string>();
  for (const p of (RELATIONS[relation] as RelationDefinition).pairs) {
    // A symmetric pair reads the same both ways, so it is not an orientation.
    if (p.symmetric) continue;
    for (const s of ends(p.subject)) {
      for (const o of ends(p.object)) {
        if (s !== o) listed.add(`${s}>${o}`);
      }
    }
  }
  return listed;
}

/**
 * The M0 Validity_Map exactly as it stood before the M1 additions (commit
 * `c6f6325`). Task 1.6 must leave every M0 relation, pair, label and default
 * untouched; this frozen copy is the oracle for that.
 */
const M0_RELATIONS = {
  'related-to': {
    id: 'related-to',
    label: { forward: 'related to', reverse: 'related to' },
    pairs: [{ subject: 'any', object: 'any', symmetric: true }],
  },
  addresses: {
    id: 'addresses',
    label: { forward: 'addresses', reverse: 'addressed by' },
    pairs: [
      { subject: 'objective', object: 'problem', default: true },
      { subject: 'research-question', object: 'objective', default: true },
      { subject: 'hypothesis', object: 'research-question', default: true },
    ],
  },
  refines: {
    id: 'refines',
    label: { forward: 'refines', reverse: 'refined by' },
    pairs: [
      { subject: 'objective', object: 'objective', default: true },
      { subject: 'research-question', object: 'research-question', default: true },
    ],
  },
  involves: {
    id: 'involves',
    label: { forward: 'involves', reverse: 'involved in' },
    pairs: [
      { subject: 'research-question', object: 'variable', default: true },
      { subject: 'hypothesis', object: 'variable', default: true },
      { subject: 'objective', object: 'variable', default: true },
    ],
  },
  answers: {
    id: 'answers',
    label: { forward: 'answers', reverse: 'answered by' },
    pairs: [
      { subject: 'finding', object: 'question', default: true },
      { subject: 'finding', object: 'research-question', default: true },
    ],
  },
  supports: {
    id: 'supports',
    label: { forward: 'supports', reverse: 'supported by' },
    pairs: [
      { subject: 'finding', object: 'conclusion', default: true },
      { subject: 'finding', object: 'hypothesis', default: true },
    ],
  },
  contradicts: {
    id: 'contradicts',
    label: { forward: 'contradicts', reverse: 'contradicted by' },
    pairs: [
      { subject: 'finding', object: 'conclusion' },
      { subject: 'finding', object: 'hypothesis' },
      { subject: 'finding', object: 'finding', symmetric: true },
    ],
  },
} as const satisfies Record<string, RelationDefinition>;

type M0RelationId = keyof typeof M0_RELATIONS;

describe('Feature: evidence-library, Property 11: Validity_Map orientation invariant', () => {
  const arbRelation = fc.constantFrom(...RELATION_IDS);
  const arbType = fc.constantFrom(...NODE_TYPE_IDS);

  test('no relation lists a distinct pair A→B and B→A in both orientations', () => {
    fc.assert(
      fc.property(arbRelation, arbType, arbType, (relation, a, b) => {
        fc.pre(a !== b);
        const listed = orientedPairs(relation);
        const forward = listed.has(`${a}>${b}`);
        const reverse = listed.has(`${b}>${a}`);
        // At most one orientation: never both.
        expect(forward && reverse).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  test('a frozen copy of the M0 rows, labels and defaults is unchanged', () => {
    const m0Ids = Object.keys(M0_RELATIONS) as M0RelationId[];
    // Every M0 relation still exists with the same id, label and pairs.
    for (const id of m0Ids) {
      expect(RELATIONS[id]).toBeDefined();
      expect((RELATIONS[id] as RelationDefinition).id).toBe(M0_RELATIONS[id].id);
      expect((RELATIONS[id] as RelationDefinition).label).toEqual(M0_RELATIONS[id].label);
    }
    // related-to, refines, involves and answers are M0-only: byte-for-byte equal.
    for (const id of ['related-to', 'refines', 'involves', 'answers'] as M0RelationId[]) {
      expect(RELATIONS[id]).toEqual(M0_RELATIONS[id]);
    }
    // addresses, supports and contradicts gained M1 pairs; the M0 pairs and
    // their defaults must still be present unchanged.
    for (const id of ['addresses', 'supports', 'contradicts'] as M0RelationId[]) {
      const current = (RELATIONS[id] as RelationDefinition).pairs;
      for (const m0Pair of M0_RELATIONS[id].pairs) {
        expect(current).toContainEqual(m0Pair);
      }
    }
    // The M0 map kept the registry's first-added type ids, so none went away.
    const relationSet = new Set<RelationId>(RELATION_IDS);
    for (const id of m0Ids) expect(relationSet.has(id)).toBe(true);
  });
});
