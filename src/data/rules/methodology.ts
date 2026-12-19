/**
 * Deterministic methodology consistency and instrument traceability rules
 * (Milestone 2, `product-decisions.md` §7, §7a, §0.2).
 *
 * Every rule queries the typed graph and the compatibility map
 * (`../model/compatibility.ts`). No AI judgment is involved, so structural and
 * methodological incompatibilities are caught reliably and identically on the
 * client cards, in the Observations panel, and inside the server's
 * self-check guardrail for `ai.methodology`.
 */

import {
  ANALYSIS_COMPATIBILITY,
  checkAnalysisVariablesCompatibility,
  isAnalysisParadigmCompatible,
  isApproachDesignCompatible,
  isDesignInstrumentCompatible,
} from '../model/compatibility';
import type {
  AnalysisFamily,
  ApproachParadigm,
  DesignCategory,
  InstrumentKind,
  LinkedVariableSpec,
  MeasurementLevel,
  VariableRole,
} from '../model/compatibility';
import type { GraphView, Issue, Rule, RuleId } from '../model/rules';
import type { UUID } from '../types';
import { indexGraph } from './graph';
import type { GraphIndex } from './graph';

type GraphNode = GraphView['nodes'][number];

function issue(
  rule: { readonly id: RuleId; readonly version: number },
  nodeIds: UUID[],
  label: string,
  hint: string,
): Issue {
  return { ruleId: rule.id, ruleVersion: rule.version, nodeIds, edgeIds: [], label, hint };
}

function fieldString<T extends string>(node: GraphNode | undefined, key: string): T | undefined {
  const v = node?.fields?.[key];
  return typeof v === 'string' ? (v as T) : undefined;
}

/** Whether `start` or a same-type node reachable via `step` satisfies `ok`. */
function along(
  idx: GraphIndex,
  start: UUID,
  step: (id: UUID) => readonly UUID[],
  ok: (id: UUID) => boolean,
): boolean {
  const type = idx.typeOf(start);
  const seen = new Set<UUID>([start]);
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop() as UUID;
    if (ok(current)) return true;
    for (const next of step(current)) {
      if (seen.has(next) || idx.typeOf(next) !== type) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return false;
}

/**
 * Find the `approach` node(s) governing a `design` node:
 *   1. `approach` cards linked via `uses-design` or any direct connector;
 *   2. if none are explicitly linked and the graph has exactly one `approach`
 *      card, that project-wide `approach`.
 */
function approachesForDesign(
  idx: GraphIndex,
  designId: UUID,
  allApproaches: readonly GraphNode[],
): GraphNode[] {
  const byId = new Map<UUID, GraphNode>(allApproaches.map((a) => [a.id, a]));
  const linked = new Set<UUID>([
    ...idx.subjectsOf(designId, 'uses-design'),
    ...idx.near(designId).filter((id) => idx.typeOf(id) === 'approach'),
  ]);
  if (linked.size > 0) {
    return [...linked].map((id) => byId.get(id)).filter((n): n is GraphNode => n !== undefined);
  }
  return allApproaches.length === 1 ? [allApproaches[0]!] : [];
}

/**
 * Find the `approach` node(s) governing an `analysis-technique` node:
 *   1. direct `approach` neighbours;
 *   2. `approach` nodes governing any `design` linked via `analyzes-with` (or direct connector);
 *   3. if still none and the graph has exactly one `approach`, that card.
 */
function approachesForAnalysis(
  idx: GraphIndex,
  analysisId: UUID,
  allApproaches: readonly GraphNode[],
): GraphNode[] {
  const byId = new Map<UUID, GraphNode>(allApproaches.map((a) => [a.id, a]));
  const direct = idx.near(analysisId).filter((id) => idx.typeOf(id) === 'approach');
  if (direct.length > 0) {
    return [...new Set(direct)].map((id) => byId.get(id)).filter((n): n is GraphNode => n !== undefined);
  }
  const designIds = new Set<UUID>([
    ...idx.subjectsOf(analysisId, 'analyzes-with').filter((id) => idx.typeOf(id) === 'design'),
    ...idx.near(analysisId).filter((id) => idx.typeOf(id) === 'design'),
  ]);
  if (designIds.size > 0) {
    const viaDesigns = new Map<UUID, GraphNode>();
    for (const dId of designIds) {
      for (const a of approachesForDesign(idx, dId, allApproaches)) {
        viaDesigns.set(a.id, a);
      }
    }
    if (viaDesigns.size > 0) return [...viaDesigns.values()];
  }
  return allApproaches.length === 1 ? [allApproaches[0]!] : [];
}

/**
 * Variables evaluated by an `analysis-technique`:
 *   - directly linked (`variable --analyzes-with--> analysis-technique` or `near`);
 *   - involved in a `hypothesis`, `research-question`, or `objective` linked to the analysis;
 *   - measured by an `instrument` (or its `instrument-item`s) linked to the analysis.
 */
function variablesForAnalysis(
  idx: GraphIndex,
  analysisId: UUID,
  nodeById: ReadonlyMap<UUID, GraphNode>,
): GraphNode[] {
  const varIds = new Set<UUID>();
  const addIfVar = (id: UUID) => {
    if (idx.typeOf(id) === 'variable') varIds.add(id);
  };

  for (const id of idx.subjectsOf(analysisId, 'analyzes-with')) addIfVar(id);
  for (const id of idx.near(analysisId)) addIfVar(id);

  // Via hypothesis / research-question / objective
  const framingLinked = new Set<UUID>([
    ...idx.subjectsOf(analysisId, 'analyzes-with').filter((id) => idx.typeOf(id) === 'hypothesis'),
    ...idx.objectsOf(analysisId, 'addresses'),
    ...idx.near(analysisId).filter((id) => {
      const t = idx.typeOf(id);
      return t === 'hypothesis' || t === 'research-question' || t === 'objective';
    }),
  ]);
  for (const fId of framingLinked) {
    for (const vId of idx.objectsOf(fId, 'involves')) addIfVar(vId);
  }

  // Via instrument
  const instIds = new Set<UUID>([
    ...idx.subjectsOf(analysisId, 'analyzes-with').filter((id) => idx.typeOf(id) === 'instrument'),
    ...idx.near(analysisId).filter((id) => idx.typeOf(id) === 'instrument'),
  ]);
  for (const instId of instIds) {
    for (const vId of idx.objectsOf(instId, 'measures')) addIfVar(vId);
    for (const itemId of idx.objectsOf(instId, 'contains-item')) {
      for (const vId of idx.objectsOf(itemId, 'measures')) addIfVar(vId);
    }
  }

  return [...varIds].map((id) => nodeById.get(id)).filter((n): n is GraphNode => n !== undefined);
}

/* -------------------------------------------------------------------------- */
/* 1. methodology-approach-design-mismatch                                    */
/* -------------------------------------------------------------------------- */

const APPROACH_DESIGN_MISMATCH = { id: 'methodology-approach-design-mismatch', version: 1 } as const;

export const methodologyApproachDesignMismatch: Rule = {
  ...APPROACH_DESIGN_MISMATCH,
  run(g: GraphView): Issue[] {
    const allApproaches = g.nodes.filter((n) => n.type === 'approach');
    if (allApproaches.length === 0) return [];
    const idx = indexGraph(g);
    const issues: Issue[] = [];

    for (const d of g.nodes) {
      if (d.type !== 'design') continue;
      const category = fieldString<DesignCategory>(d, 'category');
      if (!category) continue;
      for (const a of approachesForDesign(idx, d.id, allApproaches)) {
        const paradigm = fieldString<ApproachParadigm>(a, 'paradigm');
        if (!isApproachDesignCompatible(paradigm, category)) {
          issues.push(
            issue(
              APPROACH_DESIGN_MISMATCH,
              [d.id, a.id],
              'Incompatible with approach',
              `A '${category}' design does not fit a '${paradigm}' approach. Switch to a compatible design or a mixed approach.`,
            ),
          );
          break;
        }
      }
    }
    return issues;
  },
};

/* -------------------------------------------------------------------------- */
/* 2. methodology-design-instrument-mismatch                                  */
/* -------------------------------------------------------------------------- */

const DESIGN_INSTRUMENT_MISMATCH = { id: 'methodology-design-instrument-mismatch', version: 1 } as const;

export const methodologyDesignInstrumentMismatch: Rule = {
  ...DESIGN_INSTRUMENT_MISMATCH,
  run(g: GraphView): Issue[] {
    const allDesigns = g.nodes.filter((n) => n.type === 'design');
    if (allDesigns.length === 0) return [];
    const designById = new Map<UUID, GraphNode>(allDesigns.map((d) => [d.id, d]));
    const idx = indexGraph(g);
    const issues: Issue[] = [];

    for (const inst of g.nodes) {
      if (inst.type !== 'instrument') continue;
      const kind = fieldString<InstrumentKind>(inst, 'kind');
      if (!kind) continue;

      const designIds = new Set<UUID>([
        ...idx.subjectsOf(inst.id, 'collects-with').filter((id) => idx.typeOf(id) === 'design'),
        ...idx.near(inst.id).filter((id) => idx.typeOf(id) === 'design'),
      ]);
      // Also check via procedure: design --collects-with--> procedure --collects-with--> instrument
      for (const procId of idx.subjectsOf(inst.id, 'collects-with')) {
        if (idx.typeOf(procId) === 'procedure') {
          for (const dId of idx.subjectsOf(procId, 'collects-with')) {
            if (idx.typeOf(dId) === 'design') designIds.add(dId);
          }
        }
      }

      const designs =
        designIds.size > 0
          ? [...designIds].map((id) => designById.get(id)).filter((n): n is GraphNode => n !== undefined)
          : allDesigns.length === 1
            ? [allDesigns[0]!]
            : [];

      for (const d of designs) {
        const category = fieldString<DesignCategory>(d, 'category');
        if (!isDesignInstrumentCompatible(category, kind)) {
          issues.push(
            issue(
              DESIGN_INSTRUMENT_MISMATCH,
              [inst.id, d.id],
              'Incompatible with design',
              `A '${kind}' instrument does not align with a '${category}' design without a mixed-methods framing.`,
            ),
          );
          break;
        }
      }
    }
    return issues;
  },
};

/* -------------------------------------------------------------------------- */
/* 3. methodology-analysis-mismatch                                           */
/* -------------------------------------------------------------------------- */

const ANALYSIS_MISMATCH = { id: 'methodology-analysis-mismatch', version: 1 } as const;

export const methodologyAnalysisMismatch: Rule = {
  ...ANALYSIS_MISMATCH,
  run(g: GraphView): Issue[] {
    const analyses = g.nodes.filter((n) => n.type === 'analysis-technique');
    if (analyses.length === 0) return [];
    const allApproaches = g.nodes.filter((n) => n.type === 'approach');
    const nodeById = new Map<UUID, GraphNode>(g.nodes.map((n) => [n.id, n]));
    const idx = indexGraph(g);
    const issues: Issue[] = [];

    for (const an of analyses) {
      const family = fieldString<AnalysisFamily>(an, 'family');
      if (!family) continue;

      let flaggedParadigm = false;
      for (const a of approachesForAnalysis(idx, an.id, allApproaches)) {
        const paradigm = fieldString<ApproachParadigm>(a, 'paradigm');
        if (!isAnalysisParadigmCompatible(family, paradigm)) {
          issues.push(
            issue(
              ANALYSIS_MISMATCH,
              [an.id, a.id],
              'Incompatible with approach',
              `Analysis '${family}' does not fit a '${paradigm}' approach. ${ANALYSIS_COMPATIBILITY[family].requirementHint}`,
            ),
          );
          flaggedParadigm = true;
          break;
        }
      }
      if (flaggedParadigm) continue;

      const vars = variablesForAnalysis(idx, an.id, nodeById);
      const specs: LinkedVariableSpec[] = vars.map((v) => ({
        role: fieldString<VariableRole>(v, 'role'),
        measurementLevel: fieldString<MeasurementLevel>(v, 'measurementLevel'),
      }));
      const check = checkAnalysisVariablesCompatibility(family, specs);
      if (!check.ok) {
        issues.push(
          issue(
            ANALYSIS_MISMATCH,
            [an.id, ...vars.map((v) => v.id)],
            'Incompatible measurement scale',
            check.reason,
          ),
        );
      }
    }
    return issues;
  },
};

/* -------------------------------------------------------------------------- */
/* 4. instrument-item-unlinked                                                */
/* -------------------------------------------------------------------------- */

const INSTRUMENT_ITEM_UNLINKED = { id: 'instrument-item-unlinked', version: 2 } as const;

export const instrumentItemUnlinked: Rule = {
  ...INSTRUMENT_ITEM_UNLINKED,
  run(g: GraphView): Issue[] {
    const items = g.nodes.filter((n) => n.type === 'instrument-item');
    if (items.length === 0) return [];
    const idx = indexGraph(g);
    const issues: Issue[] = [];
    for (const item of items) {
      const missingMeasures = !idx
        .objectsOf(item.id, 'measures')
        .some((id) => idx.typeOf(id) === 'variable');
      const missingAddress = !idx.objectsOf(item.id, 'addresses').some((id) => {
        const type = idx.typeOf(id);
        return type === 'objective' || type === 'research-question';
      });
      if (!missingMeasures && !missingAddress) continue;
      const hint =
        missingMeasures && missingAddress
          ? 'Instrument items require both a measures link to a Variable and an addresses link to an Objective or research question.'
          : missingMeasures
            ? 'Add a measures link from this item to the Variable it operationalises.'
            : 'Add an addresses link from this item to the Objective or research question it answers.';
      issues.push(issue(INSTRUMENT_ITEM_UNLINKED, [item.id], 'Unlinked item', hint));
    }
    return issues;
  },
};

/* -------------------------------------------------------------------------- */
/* 5. objective-without-instrument-item                                       */
/* -------------------------------------------------------------------------- */

const OBJECTIVE_WITHOUT_INSTRUMENT_ITEM = { id: 'objective-without-instrument-item', version: 1 } as const;

export const objectiveWithoutInstrumentItem: Rule = {
  ...OBJECTIVE_WITHOUT_INSTRUMENT_ITEM,
  run(g: GraphView): Issue[] {
    if (!g.nodes.some((n) => n.type === 'instrument' || n.type === 'instrument-item')) return [];
    const objectives = g.nodes.filter((n) => n.type === 'objective');
    if (objectives.length === 0) return [];
    const idx = indexGraph(g);

    // Precompute variables measured by any instrument-item or instrument.
    const measuredVariables = new Set<UUID>();
    for (const n of g.nodes) {
      if (n.type === 'instrument-item' || n.type === 'instrument') {
        for (const vId of idx.objectsOf(n.id, 'measures')) {
          if (idx.typeOf(vId) === 'variable') measuredVariables.add(vId);
        }
      }
    }

    const isItemOrInstrument = (id: UUID): boolean => {
      const t = idx.typeOf(id);
      return t === 'instrument-item' || t === 'instrument';
    };

    const rqCoveredByItem = (rqId: UUID): boolean => {
      if (idx.subjectsOf(rqId, 'addresses').some(isItemOrInstrument)) return true;
      if (idx.objectsOf(rqId, 'involves').some((vId) => measuredVariables.has(vId))) return true;
      for (const hId of idx.subjectsOf(rqId, 'addresses')) {
        if (idx.typeOf(hId) === 'hypothesis' && idx.objectsOf(hId, 'involves').some((vId) => measuredVariables.has(vId))) {
          return true;
        }
      }
      return false;
    };

    const narrowerRq = (id: UUID) => idx.subjectsOf(id, 'refines');

    const objectiveDirectlyCovered = (objId: UUID): boolean => {
      if (idx.subjectsOf(objId, 'addresses').some(isItemOrInstrument)) return true;
      if (idx.objectsOf(objId, 'involves').some((vId) => measuredVariables.has(vId))) return true;
      for (const sId of idx.subjectsOf(objId, 'addresses')) {
        if (idx.typeOf(sId) === 'research-question' && along(idx, sId, narrowerRq, rqCoveredByItem)) {
          return true;
        }
      }
      return false;
    };

    const narrowerObj = (id: UUID) => idx.subjectsOf(id, 'refines');

    return objectives
      .filter((obj) => !along(idx, obj.id, narrowerObj, objectiveDirectlyCovered))
      .map((obj) =>
        issue(
          OBJECTIVE_WITHOUT_INSTRUMENT_ITEM,
          [obj.id],
          'No instrument coverage',
          'Your project includes an instrument, but no instrument item addresses this objective (or measures its variables).',
        ),
      );
  },
};

/* -------------------------------------------------------------------------- */
/* 6. instrument-without-items                                                */
/* -------------------------------------------------------------------------- */

const INSTRUMENT_WITHOUT_ITEMS = { id: 'instrument-without-items', version: 1 } as const;

export const instrumentWithoutItems: Rule = {
  ...INSTRUMENT_WITHOUT_ITEMS,
  run(g: GraphView): Issue[] {
    const instruments = g.nodes.filter((n) => n.type === 'instrument');
    if (instruments.length === 0) return [];
    const idx = indexGraph(g);
    return instruments
      .filter((inst) => !idx.objectsOf(inst.id, 'contains-item').some((id) => idx.typeOf(id) === 'instrument-item'))
      .map((inst) =>
        issue(
          INSTRUMENT_WITHOUT_ITEMS,
          [inst.id],
          'No items',
          'This instrument contains no items yet. Add instrument items and connect them with contains.',
        ),
      );
  },
};

/* -------------------------------------------------------------------------- */
/* 7. experimental-missing-control                                            */
/* -------------------------------------------------------------------------- */

const EXPERIMENTAL_MISSING_CONTROL = { id: 'experimental-missing-control', version: 1 } as const;

const CONTROL_TREATMENT_KINDS = new Set(['control', 'placebo', 'waitlist']);

export const experimentalMissingControl: Rule = {
  ...EXPERIMENTAL_MISSING_CONTROL,
  run(g: GraphView): Issue[] {
    const expDesigns = g.nodes.filter(
      (n) => n.type === 'design' && fieldString<DesignCategory>(n, 'category') === 'experimental',
    );
    if (expDesigns.length === 0) return [];
    const nodeById = new Map<UUID, GraphNode>(g.nodes.map((n) => [n.id, n]));
    const idx = indexGraph(g);

    const anyControlVariableOnGraph = g.nodes.some(
      (n) => n.type === 'variable' && fieldString<VariableRole>(n, 'role') === 'control',
    );

    const issues: Issue[] = [];
    for (const d of expDesigns) {
      const treatmentIds = new Set<UUID>([
        ...idx.objectsOf(d.id, 'applies-treatment'),
        ...idx.near(d.id).filter((id) => idx.typeOf(id) === 'treatment'),
      ]);
      const hasControlTreatment = [...treatmentIds].some((id) => {
        const kind = fieldString<string>(nodeById.get(id), 'kind');
        return kind !== undefined && CONTROL_TREATMENT_KINDS.has(kind);
      });
      const hasControl = hasControlTreatment || anyControlVariableOnGraph;

      const randIds = new Set<UUID>([
        ...idx.subjectsOf(d.id, 'assigns').filter((id) => idx.typeOf(id) === 'randomization'),
        ...idx.near(d.id).filter((id) => idx.typeOf(id) === 'randomization'),
      ]);
      // Also allow randomization linked to the design's sample or treatment.
      for (const sId of idx.objectsOf(d.id, 'uses-sample')) {
        for (const rId of idx.subjectsOf(sId, 'assigns')) {
          if (idx.typeOf(rId) === 'randomization') randIds.add(rId);
        }
      }
      for (const tId of treatmentIds) {
        for (const rId of idx.subjectsOf(tId, 'assigns')) {
          if (idx.typeOf(rId) === 'randomization') randIds.add(rId);
        }
      }
      const hasRandomization = [...randIds].some((id) => {
        const method = fieldString<string>(nodeById.get(id), 'method');
        return method !== 'none';
      });

      if (!hasControl || !hasRandomization) {
        const missing: string[] = [];
        if (!hasControl) missing.push('a control condition (or control variable)');
        if (!hasRandomization) missing.push('a randomization scheme');
        issues.push(
          issue(
            EXPERIMENTAL_MISSING_CONTROL,
            [d.id],
            'Incomplete experimental structure',
            `True experimental designs require ${missing.join(' and ')}. Add them, or switch to a quasi-experimental design if random assignment is not possible.`,
          ),
        );
      }
    }
    return issues;
  },
};
