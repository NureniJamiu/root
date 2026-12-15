/**
 * M1 deterministic evidence rules (M1 plan D7, Requirement 14).
 *
 * Pure functions over `GraphView` (canvas nodes, edges, and optional `library`
 * facts). Every rule reads connectors through `orient()`, ignores invalid
 * relations (`relation-invalid`), and emits at most one issue per subject.
 *
 * Rules that need `graph.library` (`source-unresolved`, `anchor-unresolved`)
 * return no issues when `graph.library` is absent (M0 canvases, prompt
 * canvases). Presentation layers filter `OBSERVATION_ONLY_RULES`
 * (`finding-unsourced`, `objective-without-evidence`) off card/connector
 * badges and into the Observations panel.
 */

import type { PassageAnchor } from '../anchor';
import type { NodeTypeId } from '../model/nodeTypes';
import { orient } from '../model/relations';
import type { RelationId } from '../model/relations';
import type { GraphView, Issue, LibraryGraphView, Rule, RuleId } from '../model/rules';
import { cleanSource } from '../source';
import type { UUID } from '../types';
import { indexGraph, relationOf } from './graph';

/** Relations that carry evidence from sources, findings or interpretations. */
const EVIDENCE_RELATIONS: readonly RelationId[] = ['supports', 'contradicts', 'notes-limitation'];
const EVIDENCE_RELATION_SET: ReadonlySet<RelationId> = new Set(EVIDENCE_RELATIONS);
/** Relations linking a finding/interpretation to a source card for literature comparison (M3). */
const INTERPRETATION_SOURCE_RELATION_SET: ReadonlySet<RelationId> = new Set<RelationId>([
  'consistent-with',
  'conflicts-with',
]);

/** Card types whose Evidence_Relation to a theme counts as evidence for that theme. */
const THEME_EVIDENCE_SUBJECTS: ReadonlySet<NodeTypeId> = new Set(['source', 'finding', 'interpretation']);

/** Framing card types checked for literature evidence by `objective-without-evidence`. */
const EVIDENCE_TARGET_TYPES: ReadonlySet<NodeTypeId> = new Set(['objective', 'research-question']);

function issue(
  rule: { readonly id: RuleId; readonly version: number },
  nodeIds: readonly UUID[],
  edgeIds: readonly UUID[],
  label: string,
  hint: string,
): Issue {
  return { ruleId: rule.id, ruleVersion: rule.version, nodeIds, edgeIds, label, hint };
}

function isAnchorResolved(library: LibraryGraphView, anchor: PassageAnchor): boolean {
  const versions = library.entries.get(anchor.libraryEntryId);
  return versions !== undefined && versions.has(anchor.version);
}

const EVIDENCE_EDGE_UNANCHORED = { id: 'evidence-edge-unanchored', version: 1 } as const;

export const evidenceEdgeUnanchored: Rule = {
  ...EVIDENCE_EDGE_UNANCHORED,
  run(g: GraphView): Issue[] {
    const { typeOf } = indexGraph(g);
    const out: Issue[] = [];
    for (const e of g.edges) {
      if (e.anchor !== undefined) continue;
      const relationType = relationOf(e);
      if (EVIDENCE_RELATION_SET.has(relationType)) {
        const o = orient({ source: e.source, target: e.target, relationType }, typeOf);
        if (o === null || typeOf(o.subject) !== 'source') continue;
        out.push(
          issue(
            EVIDENCE_EDGE_UNANCHORED,
            [o.subject, o.object],
            e.id !== undefined ? [e.id] : [],
            'No passage anchor',
            'This evidence connector from a source has no passage anchor. Select a passage or evidence item to back it.',
          ),
        );
      } else if (INTERPRETATION_SOURCE_RELATION_SET.has(relationType)) {
        const o = orient({ source: e.source, target: e.target, relationType }, typeOf);
        if (o === null || typeOf(o.object) !== 'source') continue;
        out.push(
          issue(
            EVIDENCE_EDGE_UNANCHORED,
            [o.subject, o.object],
            e.id !== undefined ? [e.id] : [],
            'No passage anchor',
            'This literature comparison connector to a source has no passage anchor. Select a passage or evidence item to back it.',
          ),
        );
      }
    }
    return out;
  },
};

const SOURCE_UNRESOLVED = { id: 'source-unresolved', version: 1 } as const;

export const sourceUnresolved: Rule = {
  ...SOURCE_UNRESOLVED,
  run(g: GraphView): Issue[] {
    const library = g.library;
    if (library === undefined) return [];
    const out: Issue[] = [];
    for (const n of g.nodes) {
      if (n.type !== 'source') continue;
      const raw = n.fields?.libraryEntryId;
      const entryId = typeof raw === 'string' ? raw.trim() : '';
      if (entryId.length > 0 && library.entries.has(entryId) && library.inclusions.get(entryId) === 'accepted') {
        continue;
      }
      const hint =
        entryId.length === 0
          ? 'This source card is not linked to a library entry.'
          : !library.entries.has(entryId)
            ? 'The library entry for this source card no longer exists.'
            : 'This source is not accepted in the current project.';
      out.push(issue(SOURCE_UNRESOLVED, [n.id], [], 'Source unresolved', hint));
    }
    return out;
  },
};

const ANCHOR_UNRESOLVED = { id: 'anchor-unresolved', version: 1 } as const;

export const anchorUnresolved: Rule = {
  ...ANCHOR_UNRESOLVED,
  run(g: GraphView): Issue[] {
    const library = g.library;
    if (library === undefined) return [];
    const { typeOf } = indexGraph(g);
    const out: Issue[] = [];
    for (const n of g.nodes) {
      if (n.provenance?.origin !== 'extracted') continue;
      if (isAnchorResolved(library, n.provenance.anchor)) continue;
      out.push(
        issue(
          ANCHOR_UNRESOLVED,
          [n.id],
          [],
          'Passage unavailable',
          'The passage anchor on this card points to a library entry or text version that no longer exists.',
        ),
      );
    }
    for (const e of g.edges) {
      if (e.anchor === undefined) continue;
      if (typeOf(e.source) === undefined || typeOf(e.target) === undefined) continue;
      if (isAnchorResolved(library, e.anchor)) continue;
      const o = orient({ source: e.source, target: e.target, relationType: relationOf(e) }, typeOf);
      const nodeIds: readonly UUID[] = o !== null ? [o.subject, o.object] : [e.source, e.target];
      out.push(
        issue(
          ANCHOR_UNRESOLVED,
          nodeIds,
          e.id !== undefined ? [e.id] : [],
          'Passage unavailable',
          'The passage anchor on this connector points to a library entry or text version that no longer exists.',
        ),
      );
    }
    return out;
  },
};

const INTERPRETATION_UNDERIVED = { id: 'interpretation-underived', version: 1 } as const;

export const interpretationUnderived: Rule = {
  ...INTERPRETATION_UNDERIVED,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    return g.nodes
      .filter((n) => n.type === 'interpretation')
      .filter((n) => !idx.objectsOf(n.id, 'derived-from').some((o) => idx.typeOf(o) === 'finding'))
      .map((n) =>
        issue(
          INTERPRETATION_UNDERIVED,
          [n.id],
          [],
          'No backing finding',
          'This interpretation is not derived from any finding. Connect it to the finding it interprets.',
        ),
      );
  },
};

const THEME_WITHOUT_EVIDENCE = { id: 'theme-without-evidence', version: 1 } as const;

export const themeWithoutEvidence: Rule = {
  ...THEME_WITHOUT_EVIDENCE,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    const hasEvidence = (themeId: UUID): boolean =>
      EVIDENCE_RELATIONS.some((rel) =>
        idx.subjectsOf(themeId, rel).some((s) => {
          const t = idx.typeOf(s);
          return t !== undefined && THEME_EVIDENCE_SUBJECTS.has(t);
        }),
      );
    return g.nodes
      .filter((n) => n.type === 'theme' && !hasEvidence(n.id))
      .map((n) =>
        issue(
          THEME_WITHOUT_EVIDENCE,
          [n.id],
          [],
          'No evidence',
          'No source, finding or interpretation is linked to this theme with an evidence relation.',
        ),
      );
  },
};

const FINDING_UNSOURCED = { id: 'finding-unsourced', version: 1 } as const;

export const findingUnsourced: Rule = {
  ...FINDING_UNSOURCED,
  run(g: GraphView): Issue[] {
    const { typeOf } = indexGraph(g);
    const connectedToSource = new Set<UUID>();
    for (const e of g.edges) {
      const o = orient({ source: e.source, target: e.target, relationType: relationOf(e) }, typeOf);
      if (o === null) continue;
      const st = typeOf(o.subject);
      const ot = typeOf(o.object);
      if (st === 'finding' && ot === 'source') connectedToSource.add(o.subject);
      else if (ot === 'finding' && st === 'source') connectedToSource.add(o.object);
    }
    return g.nodes
      .filter((n) => n.type === 'finding')
      .filter((n) => {
        if (n.provenance?.origin === 'extracted') return false;
        if (n.source !== undefined && cleanSource(n.source) !== null) return false;
        if (connectedToSource.has(n.id)) return false;
        return true;
      })
      .map((n) =>
        issue(
          FINDING_UNSOURCED,
          [n.id],
          [],
          'No source',
          'This finding has no recorded source. Add a citation or connect it to a source card.',
        ),
      );
  },
};

const OBJECTIVE_WITHOUT_EVIDENCE = { id: 'objective-without-evidence', version: 1 } as const;

export const objectiveWithoutEvidence: Rule = {
  ...OBJECTIVE_WITHOUT_EVIDENCE,
  run(g: GraphView): Issue[] {
    const idx = indexGraph(g);
    const hasEvidence = (id: UUID): boolean =>
      idx.subjectsOf(id, 'addresses').some((s) => {
        const t = idx.typeOf(s);
        return t === 'theme' || t === 'source';
      });
    return g.nodes
      .filter((n) => EVIDENCE_TARGET_TYPES.has(n.type) && n.provenance?.origin === 'researcher' && !hasEvidence(n.id))
      .map((n) =>
        issue(
          OBJECTIVE_WITHOUT_EVIDENCE,
          [n.id],
          [],
          'No evidence',
          n.type === 'objective'
            ? 'No theme or source addresses this objective yet.'
            : 'No theme or source addresses this research question yet.',
        ),
      );
  },
};
