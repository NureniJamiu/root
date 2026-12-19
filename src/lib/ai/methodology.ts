/**
 * Milestone 2 AI features (`ai.methodology`, `product-decisions.md` §7, §7b):
 *   1. `proposeMethodology` — context-aware C-then-B intake → candidate
 *      methodology subgraph where every node carries a justification and
 *      ruled-out alternatives, pre-checked through the deterministic rule
 *      engine before reaching the researcher.
 *   2. `explainMethodologyIssue` — explains a deterministic compatibility or
 *      traceability warning and suggests valid alternatives (AI explains and
 *      recommends; deterministic rules detect).
 */

import { generateText, Output } from 'ai';
import type { LanguageModel } from 'ai';
import { z } from 'zod';

import { NODE_TITLE_MAX } from '../../data/limits';
import {
  APPROACH_DESIGN_COMPATIBILITY,
  DESIGN_INSTRUMENT_COMPATIBILITY,
  checkAnalysisVariablesCompatibility,
  isAnalysisParadigmCompatible,
  isApproachDesignCompatible,
  isDesignInstrumentCompatible,
} from '../../data/model/compatibility';
import type {
  AnalysisFamily,
  ApproachParadigm,
  DesignCategory,
  InstrumentKind,
  MeasurementLevel,
  VariableRole,
} from '../../data/model/compatibility';
import type { EnabledNodeTypeId } from '../../data/model/enabled';
import { fieldsForType } from '../../data/model/nodeTypes';
import { defaultRelation, isRelationAllowed, relationIdSchema } from '../../data/model/relations';
import type { RelationId } from '../../data/model/relations';
import type { GraphView, Issue, RuleId } from '../../data/model/rules';
import { runRules } from '../../data/rules';
import type {
  MethodologyAlternative,
  MethodologyCandidateEdge,
  MethodologyCandidateNode,
  MethodologyExplainRequest,
  MethodologyIntake,
  MethodologyRequest,
  PromptCanvas,
} from './contracts';
import { methodologyNodeTypeSchema } from './contracts';
import { relationsGuide, typesFor, typesGuide } from './vocabulary';

export interface MethodologyProposalOutput {
  readonly summary: string;
  readonly nodes: readonly MethodologyCandidateNode[];
  readonly edges: readonly MethodologyCandidateEdge[];
  readonly selfChecked: boolean;
  readonly repairedCount: number;
}

export interface MethodologyExplainOutput {
  readonly explanation: string;
  readonly alternatives: readonly MethodologyAlternative[];
}

export interface MethodologyCallResult<T> {
  readonly output: T;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
}

const METHODOLOGY_TYPES = typesFor('ai.methodology');

const M2_CHECKED_RULES: ReadonlySet<RuleId> = new Set<RuleId>([
  'relation-invalid',
  'methodology-approach-design-mismatch',
  'methodology-design-instrument-mismatch',
  'methodology-analysis-mismatch',
  'instrument-item-unlinked',
  'objective-without-instrument-item',
  'instrument-without-items',
  'experimental-missing-control',
]);

/**
 * Provider-safe structured output schema: every property is required and uses
 * `.nullable()` instead of `.optional()` or `z.record(...)` so strict JSON
 * Schema providers (OpenAI, Anthropic, Gemini) all accept it.
 */
export const methodologyModelNodeFieldsSchema = z.object({
  paradigm: z.string().nullable(),
  category: z.string().nullable(),
  unit: z.string().nullable(),
  strategy: z.string().nullable(),
  targetSize: z.string().nullable(),
  kind: z.string().nullable(),
  responseFormat: z.string().nullable(),
  scalePoints: z.string().nullable(),
  options: z.array(z.string()).nullable(),
  required: z.boolean().nullable(),
  mode: z.string().nullable(),
  family: z.string().nullable(),
  aspect: z.string().nullable(),
  method: z.string().nullable(),
  phase: z.string().nullable(),
});

export const methodologyModelOutputSchema = z.object({
  summary: z.string(),
  nodes: z.array(
    z.object({
      key: z.string(),
      type: methodologyNodeTypeSchema,
      title: z.string(),
      body: z.string(),
      fields: methodologyModelNodeFieldsSchema,
      justification: z.string(),
      ruledOut: z.array(
        z.object({
          option: z.string(),
          reason: z.string(),
        }),
      ),
    }),
  ),
  edges: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      relationType: relationIdSchema.nullable(),
    }),
  ),
});
export type MethodologyModelOutput = z.infer<typeof methodologyModelOutputSchema>;

export const methodologyExplainModelOutputSchema = z.object({
  explanation: z.string(),
  alternatives: z.array(
    z.object({
      label: z.string(),
      reason: z.string(),
      targetRef: z.string().nullable(),
      fields: methodologyModelNodeFieldsSchema.nullable(),
    }),
  ),
});
export type MethodologyExplainModelOutput = z.infer<typeof methodologyExplainModelOutputSchema>;

const GOAL_LABELS: Record<MethodologyIntake['goal'], string> = {
  'explore-experiences': 'Explore lived experiences, meanings or contextual phenomena',
  'measure-relationships': 'Measure variables, test relationships or compare groups',
  'evaluate-intervention': 'Evaluate a treatment, intervention or experimental manipulation',
  'mixed-inquiry': 'Combine quantitative measurement with qualitative depth (mixed methods)',
};

const DATA_LABELS: Record<MethodologyIntake['dataKind'], string> = {
  numbers: 'Quantitative / numerical responses or measurements',
  'words-observations': 'Qualitative / interviews, open text or observations',
  both: 'Both numerical and qualitative textual/observational data',
};

function addUsage(
  a: { inputTokens?: number | undefined; outputTokens?: number | undefined },
  b?: { inputTokens?: number | undefined; outputTokens?: number | undefined },
): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: (a.inputTokens ?? 0) + (b?.inputTokens ?? 0),
    outputTokens: (a.outputTokens ?? 0) + (b?.outputTokens ?? 0),
  };
}

function compactRecord(raw: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v !== null && v !== undefined && v !== '') out[k] = v;
  }
  return out;
}

/** Map existing canvas nodes to short prompt refs (`I1`, `I2`, ...) and back. */
function buildCanvasRefs(canvas: PromptCanvas): {
  readonly promptText: string;
  readonly refToId: ReadonlyMap<string, string>;
  readonly idToType: ReadonlyMap<string, EnabledNodeTypeId>;
} {
  const refToId = new Map<string, string>();
  const idToType = new Map<string, EnabledNodeTypeId>();
  const lines: string[] = [];

  canvas.nodes.forEach((n, i) => {
    const ref = `I${i + 1}`;
    refToId.set(ref, n.id);
    refToId.set(n.id, n.id);
    idToType.set(n.id, n.type);
    const fieldPairs = n.fields
      ? Object.entries(n.fields)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : String(v)}`)
          .join(', ')
      : '';
    const title = n.title.trim() || 'Untitled';
    lines.push(
      `- ${ref} [${n.type}${fieldPairs ? ` (${fieldPairs})` : ''}]: ${title}${
        n.body.trim() ? ` — ${n.body.replace(/\s+/g, ' ').trim().slice(0, 240)}` : ''
      }`,
    );
  });

  return {
    promptText: lines.length > 0 ? lines.join('\n') : '(No cards on the canvas yet.)',
    refToId,
    idToType,
  };
}

function syntheticUuid(index: number): string {
  return `90000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`;
}

/** Merge the existing `PromptCanvas` with candidate nodes/edges into a `GraphView` for `runRules`. */
export function evaluateCandidateMethodology(
  canvas: PromptCanvas,
  nodes: readonly MethodologyCandidateNode[],
  edges: readonly MethodologyCandidateEdge[],
): { readonly issues: Issue[]; readonly candidateSyntheticIds: ReadonlySet<string> } {
  const keyToUuid = new Map<string, string>();
  const candidateIds = new Set<string>();
  nodes.forEach((n, idx) => {
    const uid = syntheticUuid(idx);
    keyToUuid.set(n.key, uid);
    candidateIds.add(uid);
  });

  const existingIds = new Set(canvas.nodes.map((n) => n.id));
  const resolveEnd = (ref: string): string | null => {
    if (keyToUuid.has(ref)) return keyToUuid.get(ref)!;
    if (existingIds.has(ref)) return ref;
    return null;
  };

  const graphNodes: GraphView['nodes'] = [
    ...canvas.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      ...(n.fields ? { fields: n.fields } : {}),
    })),
    ...nodes.map((n) => ({
      id: keyToUuid.get(n.key)!,
      type: n.type,
      title: n.title,
      fields: n.fields,
    })),
  ];

  const graphEdges: GraphView['edges'] = [
    ...canvas.edges.map((e, i) => ({
      id: `existing-e-${i}`,
      source: e.source,
      target: e.target,
      relationType: e.relationType ?? 'related-to',
    })),
    ...edges
      .map((e, i) => {
        const source = resolveEnd(e.from);
        const target = resolveEnd(e.to);
        if (!source || !target || source === target) return null;
        return {
          id: `cand-e-${i}`,
          source,
          target,
          relationType: e.relationType,
        };
      })
      .filter((e): e is NonNullable<typeof e> => e !== null),
  ];

  const allIssues = runRules({ nodes: graphNodes, edges: graphEdges });
  // Keep methodology & relation issues that involve at least one candidate node or objective instrument coverage.
  const relevant = allIssues.filter(
    (iss) =>
      M2_CHECKED_RULES.has(iss.ruleId) &&
      (iss.ruleId === 'objective-without-instrument-item' ||
        iss.nodeIds.some((id) => candidateIds.has(id))),
  );

  return { issues: relevant, candidateSyntheticIds: candidateIds };
}

/**
 * Sanitize raw LLM output into valid `MethodologyCandidateNode`s and
 * `MethodologyCandidateEdge`s, resolving prompt refs (`I1`) to real node UUIDs
 * and fixing any invalid connector relations to `defaultRelation`.
 */
export function sanitizeMethodologyOutput(
  raw: MethodologyModelOutput,
  canvas: PromptCanvas,
): {
  readonly summary: string;
  readonly nodes: MethodologyCandidateNode[];
  readonly edges: MethodologyCandidateEdge[];
  readonly adjustedEdges: number;
} {
  const { refToId, idToType } = buildCanvasRefs(canvas);
  const seenKeys = new Set<string>();
  const keyToType = new Map<string, EnabledNodeTypeId>();
  const nodes: MethodologyCandidateNode[] = [];

  for (const item of raw.nodes.slice(0, 14)) {
    const title = item.title.replace(/\s+/g, ' ').trim().slice(0, NODE_TITLE_MAX);
    if (!title) continue;
    let key = item.key.trim().slice(0, 40) || `m${nodes.length + 1}`;
    while (seenKeys.has(key) || refToId.has(key)) key = `${key}_`;
    seenKeys.add(key);

    const cleanedFields = fieldsForType(item.type, compactRecord(item.fields));
    const justification =
      item.justification.replace(/\s+/g, ' ').trim().slice(0, 1000) ||
      `Selected ${item.type} to align with the project's research goals.`;
    const ruledOut = item.ruledOut
      .map((r) => ({
        option: r.option.replace(/\s+/g, ' ').trim().slice(0, 300),
        reason: r.reason.replace(/\s+/g, ' ').trim().slice(0, 600),
      }))
      .filter((r) => r.option.length > 0 && r.reason.length > 0)
      .slice(0, 6);
    if (ruledOut.length === 0) {
      ruledOut.push({
        option: 'Unstructured ad-hoc approach',
        reason: 'Lacks traceable alignment with the stated research objectives.',
      });
    }

    keyToType.set(key, item.type);
    nodes.push({
      key,
      type: item.type,
      title,
      body: item.body.trim().slice(0, 1_500),
      fields: cleanedFields,
      rationale: { justification, ruledOut },
    });
  }

  const resolveEndpoint = (ref: string): { id: string; type: EnabledNodeTypeId } | null => {
    const trimmed = ref.trim();
    const candType = keyToType.get(trimmed);
    if (candType) return { id: trimmed, type: candType };
    const existingId = refToId.get(trimmed);
    if (existingId) {
      const existingType = idToType.get(existingId);
      if (existingType) return { id: existingId, type: existingType };
    }
    return null;
  };

  const edges: MethodologyCandidateEdge[] = [];
  const edgePairs = new Set<string>();
  let adjustedEdges = 0;

  for (const e of raw.edges) {
    const from = resolveEndpoint(e.from);
    const to = resolveEndpoint(e.to);
    if (!from || !to || from.id === to.id) continue;
    const pairKey = [from.id, to.id].sort().join('|');
    if (edgePairs.has(pairKey)) continue;

    let relationType: RelationId = e.relationType ?? defaultRelation(from.type, to.type);
    if (!isRelationAllowed(relationType, from.type, to.type)) {
      relationType = defaultRelation(from.type, to.type);
      adjustedEdges += 1;
    }
    edgePairs.add(pairKey);
    edges.push({ from: from.id, to: to.id, relationType });
  }

  return {
    summary: raw.summary.replace(/\s+/g, ' ').trim().slice(0, 800) || 'Proposed methodology aligned with your research framing.',
    nodes,
    edges,
    adjustedEdges,
  };
}

/**
 * Hard deterministic backstop (§7b Guardrail 1): ensures that even if the
 * model's repair pass still left a deterministic compatibility or traceability
 * violation on a candidate node, it is deterministically repaired before
 * reaching the researcher.
 */
export function enforceDeterministicConsistency(
  canvas: PromptCanvas,
  initialNodes: readonly MethodologyCandidateNode[],
  initialEdges: readonly MethodologyCandidateEdge[],
): {
  readonly nodes: MethodologyCandidateNode[];
  readonly edges: MethodologyCandidateEdge[];
  readonly repairs: number;
  readonly selfChecked: boolean;
} {
  const nodes = initialNodes.map((n) => ({ ...n, fields: { ...n.fields } }));
  const edges = [...initialEdges];
  let repairs = 0;

  const hasEdgeBetween = (a: string, b: string) =>
    edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));

  // Determine active paradigm (from candidate approach or existing canvas approach).
  const candApproach = nodes.find((n) => n.type === 'approach');
  const existingApproach = canvas.nodes.find((n) => n.type === 'approach');
  const paradigm = ((candApproach?.fields.paradigm ?? existingApproach?.fields?.paradigm) as ApproachParadigm | undefined);

  // 1. Ensure every candidate design is compatible with the paradigm, and experimental designs have control + randomization.
  for (const d of nodes) {
    if (d.type !== 'design') continue;
    let cat = d.fields.category as DesignCategory | undefined;
    if (paradigm && cat && !isApproachDesignCompatible(paradigm, cat)) {
      cat = APPROACH_DESIGN_COMPATIBILITY[paradigm][0]!;
      d.fields.category = cat;
      repairs += 1;
    }
    if (cat === 'experimental') {
      const hasControl =
        nodes.some((n) => n.type === 'treatment' && ['control', 'placebo', 'waitlist'].includes(String(n.fields.kind))) ||
        canvas.nodes.some((n) => n.type === 'variable' && n.fields?.role === 'control');
      const hasRand = nodes.some((n) => n.type === 'randomization' && n.fields.method !== 'none');
      if (!hasControl || !hasRand) {
        d.fields.category = 'quasi-experimental';
        cat = 'quasi-experimental';
        repairs += 1;
      }
    }
  }

  const candDesign = nodes.find((n) => n.type === 'design');
  const existingDesign = canvas.nodes.find((n) => n.type === 'design');
  const designCategory = (candDesign?.fields.category ?? existingDesign?.fields?.category) as DesignCategory | undefined;

  // 2. Ensure every candidate instrument fits the design category and has at least one item covering each objective.
  const objectives = canvas.nodes.filter((n) => n.type === 'objective');
  const variables = canvas.nodes.filter((n) => n.type === 'variable');
  const rqs = canvas.nodes.filter((n) => n.type === 'research-question');

  const instruments = nodes.filter((n) => n.type === 'instrument');
  for (const inst of instruments) {
    const kind = inst.fields.kind as InstrumentKind | undefined;
    if (designCategory && kind && !isDesignInstrumentCompatible(designCategory, kind)) {
      inst.fields.kind = DESIGN_INSTRUMENT_COMPATIBILITY[designCategory][0]!;
      repairs += 1;
    }
  }

  // Ensure every candidate instrument-item links to an instrument, measures a
  // variable and addresses an objective or research question.
  const primaryInst = instruments[0];
  let items = nodes.filter((n) => n.type === 'instrument-item');
  if (primaryInst && items.length === 0) {
    // Synthesize starter items so `instrument-without-items` and `objective-without-instrument-item` never fire.
    const targets = objectives.length > 0 ? objectives : rqs.length > 0 ? rqs : variables;
    const count = Math.max(1, targets.length);
    for (let i = 0; i < count; i += 1) {
      const target = targets[i];
      const key = `m_item_${i + 1}`;
      const isQual = paradigm === 'qualitative';
      const itemNode: MethodologyCandidateNode = {
        key,
        type: 'instrument-item',
        title: target ? `Item investigating: ${target.title.slice(0, 140)}` : `Core instrument item ${i + 1}`,
        body: 'Draft item prompt — refine wording to match your participants.',
        fields: { responseFormat: isQual ? 'open-ended' : 'likert' },
        rationale: {
          justification: 'Ensures the instrument directly operationalises the stated research objective.',
          ruledOut: [{ option: 'Omitting direct item coverage', reason: 'Would leave an unmeasured objective gap.' }],
        },
      };
      nodes.push(itemNode);
      edges.push({ from: primaryInst.key, to: key, relationType: 'contains-item' });
      if (target) {
        edges.push({
          from: key,
          to: target.id,
          relationType: target.type === 'variable' ? 'measures' : 'addresses',
        });
      }
      const variableTarget = variables[i % Math.max(1, variables.length)];
      if (variableTarget) {
        edges.push({ from: key, to: variableTarget.id, relationType: 'measures' });
      }
      const objectiveTarget = objectives[i % Math.max(1, objectives.length)] ?? rqs[0];
      if (objectiveTarget) {
        edges.push({ from: key, to: objectiveTarget.id, relationType: 'addresses' });
      }
      repairs += 1;
    }
    items = nodes.filter((n) => n.type === 'instrument-item');
  }

  for (const item of items) {
    if (primaryInst && !hasEdgeBetween(primaryInst.key, item.key)) {
      edges.push({ from: primaryInst.key, to: item.key, relationType: 'contains-item' });
      repairs += 1;
    }
    const measuresVariable = edges.some((e) =>
      e.from === item.key && e.relationType === 'measures' && canvas.nodes.some((n) => n.id === e.to && n.type === 'variable'),
    );
    if (!measuresVariable && variables[0]) {
      edges.push({ from: item.key, to: variables[0].id, relationType: 'measures' });
      repairs += 1;
    }
    const addressesFraming = edges.some((e) => {
      if (e.from !== item.key || e.relationType !== 'addresses') return false;
      return canvas.nodes.some((n) => n.id === e.to && (n.type === 'objective' || n.type === 'research-question'));
    });
    if (!addressesFraming) {
      const fallbackTarget = objectives[0] ?? rqs[0];
      if (fallbackTarget) {
        edges.push({ from: item.key, to: fallbackTarget.id, relationType: 'addresses' });
        repairs += 1;
      }
    }
  }

  // Ensure every existing objective is covered when an instrument exists.
  if ((instruments.length > 0 || items.length > 0) && objectives.length > 0 && items.length > 0) {
    for (const obj of objectives) {
      const covered = edges.some(
        (e) =>
          ((e.from === obj.id || e.to === obj.id) && e.relationType === 'addresses') ||
          canvas.edges.some(
            (ce) =>
              (ce.source === obj.id || ce.target === obj.id) &&
              edges.some((me) => me.to === ce.source || me.to === ce.target || me.from === ce.source || me.from === ce.target),
          ),
      );
      if (!covered) {
        edges.push({ from: items[0]!.key, to: obj.id, relationType: 'addresses' });
        repairs += 1;
      }
    }
  }

  // 3. Ensure every candidate analysis-technique is compatible with paradigm & variable measurement levels.
  const varSpecs = variables.map((v) => ({
    role: v.fields?.role as VariableRole | undefined,
    measurementLevel: v.fields?.measurementLevel as MeasurementLevel | undefined,
  }));

  for (const an of nodes) {
    if (an.type !== 'analysis-technique') continue;
    let fam = an.fields.family as AnalysisFamily | undefined;
    if (!fam) continue;
    if (paradigm && !isAnalysisParadigmCompatible(fam, paradigm)) {
      fam = paradigm === 'qualitative' ? 'thematic-coding' : 'descriptive';
      an.fields.family = fam;
      repairs += 1;
    }
    if (!checkAnalysisVariablesCompatibility(fam, varSpecs).ok) {
      const hasOrdinalOnly = varSpecs.some((v) => v.measurementLevel === 'ordinal') &&
        !varSpecs.some((v) => v.measurementLevel === 'nominal');
      fam = hasOrdinalOnly ? 'correlation-spearman' : 'chi-square';
      an.fields.family = fam;
      repairs += 1;
    }
  }

  const finalCheck = evaluateCandidateMethodology(canvas, nodes, edges);
  return {
    nodes,
    edges,
    repairs,
    selfChecked: finalCheck.issues.length === 0,
  };
}

function buildMethodologySystemPrompt(): string {
  return `You are a rigorous academic research methodology advisor helping a researcher design a defensible, traceable methodology subgraph.

Return a coherent set of 5 to 10 methodology nodes and their connecting edges:
1. Always include:
   - one "approach" node (fields.paradigm: "quantitative" | "qualitative" | "mixed")
   - one "design" node (fields.category compatible with the approach)
   - one "sample" node (fields.strategy and fields.targetSize)
   - one "instrument" node (fields.kind compatible with the design) AND 1–3 "instrument-item" nodes connected to the instrument via "contains-item" and linked to existing objectives/questions ("addresses") or variables ("measures")
   - one "analysis-technique" node (fields.family compatible with BOTH the approach paradigm AND the measurementLevel of existing variables!)
   - optionally "validity-check", "ethics", "procedure", or experimental nodes ("treatment" with experimental + control conditions, "randomization") when evaluating an intervention.
2. Compatibility constraints (CRITICAL — your proposal will be checked by a deterministic rule engine):
   - Qualitative approaches permit: case-study, phenomenological, grounded-theory, ethnographic, descriptive. NEVER pair qualitative approach with Pearson correlation, ANOVA, regression, or questionnaires.
   - Quantitative approaches permit: experimental, quasi-experimental, correlational, descriptive, survey, case-study.
   - True "experimental" designs MUST include a control "treatment" (fields.kind="control") AND a "randomization" node (fields.method != "none"); otherwise use "quasi-experimental".
   - Parametric analyses (correlation-pearson, parametric-comparison, anova, regression) require interval/ratio outcome variables; use chi-square for nominal variables and correlation-spearman / non-parametric-comparison for ordinal variables.
   - Every "instrument-item" MUST connect to an existing objective/research-question ("addresses") or variable ("measures") when any exist on the canvas, and every existing objective MUST be covered by at least one instrument-item.
3. Reasoning requirement:
   - Every node MUST carry a clear, supervisor-defensible "justification" (1–2 sentences) and 1–2 "ruledOut" alternatives explaining which alternative was considered and why it was ruled out for this study.
   - Set unused fields to null.

${typesGuide(METHODOLOGY_TYPES)}
${relationsGuide([...METHODOLOGY_TYPES, 'objective', 'research-question', 'hypothesis', 'variable'])}`;
}

export async function proposeMethodology(
  model: LanguageModel,
  req: MethodologyRequest,
  signal?: AbortSignal,
): Promise<MethodologyCallResult<MethodologyProposalOutput>> {
  const { promptText } = buildCanvasRefs(req.canvas);
  const intakeBlock = [
    `Primary research goal: ${GOAL_LABELS[req.intake.goal]} (${req.intake.goal})`,
    `Data kind: ${DATA_LABELS[req.intake.dataKind]} (${req.intake.dataKind})`,
    ...(req.intake.constraints?.trim() ? [`Practical constraints: ${req.intake.constraints.trim()}`] : []),
  ].join('\n');

  const basePrompt = `Project title: ${req.canvas.title || 'Untitled project'}

Methodology diagnostic answers:
${intakeBlock}

Existing research framing on the canvas (connect your proposed nodes to these using their I-refs such as "I1"):
${promptText}`;

  const first = await generateText({
    model,
    output: Output.object({ schema: methodologyModelOutputSchema }),
    system: buildMethodologySystemPrompt(),
    prompt: basePrompt,
    maxRetries: 1,
    ...(signal ? { abortSignal: signal } : {}),
  });

  let sanitized = sanitizeMethodologyOutput(first.output, req.canvas);
  const firstEval = evaluateCandidateMethodology(req.canvas, sanitized.nodes, sanitized.edges);
  let secondUsage: { inputTokens?: number | undefined; outputTokens?: number | undefined } | undefined;
  let llmRepaired = 0;

  if (firstEval.issues.length > 0) {
    const issueBullets = firstEval.issues.map((i) => `- [${i.ruleId}] ${i.label}: ${i.hint}`).join('\n');
    const second = await generateText({
      model,
      output: Output.object({ schema: methodologyModelOutputSchema }),
      system: buildMethodologySystemPrompt(),
      prompt: `${basePrompt}\n\nYour previous draft triggered these deterministic consistency errors:\n${issueBullets}\n\nReturn a corrected methodology proposal that resolves every error above.`,
      maxRetries: 1,
      ...(signal ? { abortSignal: signal } : {}),
    });
    secondUsage = second.usage;
    sanitized = sanitizeMethodologyOutput(second.output, req.canvas);
    llmRepaired = 1;
  }

  const enforced = enforceDeterministicConsistency(req.canvas, sanitized.nodes, sanitized.edges);

  return {
    output: {
      summary: sanitized.summary,
      nodes: enforced.nodes,
      edges: enforced.edges,
      selfChecked: enforced.selfChecked,
      repairedCount: sanitized.adjustedEdges + llmRepaired + enforced.repairs,
    },
    usage: addUsage(first.usage, secondUsage),
  };
}

export async function explainMethodologyIssue(
  model: LanguageModel,
  req: MethodologyExplainRequest,
  signal?: AbortSignal,
): Promise<MethodologyCallResult<MethodologyExplainOutput>> {
  const { promptText, refToId, idToType } = buildCanvasRefs(req.canvas);
  const targetIdx = req.canvas.nodes.findIndex((n) => n.id === req.nodeId);
  const targetRef = targetIdx >= 0 ? `I${targetIdx + 1}` : req.nodeId;

  const result = await generateText({
    model,
    output: Output.object({ schema: methodologyExplainModelOutputSchema }),
    system: `You are an academic methodology tutor. A deterministic consistency check flagged an issue on the researcher's canvas.
Explain clearly in 2–3 sentences WHY this methodological combination or missing link is a problem (so the student can defend their fix to a supervisor), and offer 2 to 3 concrete alternatives with trade-offs.
When an alternative changes fields on an existing card, set targetRef to that card's ref (e.g. "${targetRef}") and fill only the changed fields (set all other field keys to null). When an alternative requires broader restructuring, set targetRef and fields to null.`,
    prompt: `Flagged card: ${targetRef}
Rule triggered: ${req.ruleId}
Deterministic message: ${req.hint}

Current canvas:
${promptText}`,
    maxRetries: 1,
    ...(signal ? { abortSignal: signal } : {}),
  });

  const alternatives: MethodologyAlternative[] = result.output.alternatives.slice(0, 4).map((alt) => {
    const resolvedId = alt.targetRef ? refToId.get(alt.targetRef.trim()) : undefined;
    const resolvedType = resolvedId ? idToType.get(resolvedId) : undefined;
    const cleanedFields =
      resolvedId && resolvedType && alt.fields
        ? fieldsForType(resolvedType, compactRecord(alt.fields))
        : undefined;
    return {
      label: alt.label.trim().slice(0, 140) || 'Alternative option',
      reason: alt.reason.trim().slice(0, 600),
      ...(resolvedId && cleanedFields && Object.keys(cleanedFields).length > 0
        ? { patch: { nodeId: resolvedId, fields: cleanedFields } }
        : {}),
    };
  });

  return {
    output: {
      explanation: result.output.explanation.trim().slice(0, 1_500),
      alternatives,
    },
    usage: addUsage(result.usage),
  };
}
