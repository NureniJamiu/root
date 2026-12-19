/**
 * The next-steps panel (M0 plan D10): what to do next in the stage in focus,
 * built only from the graph, so it never guesses. Rule issues come first
 * (each points at a card), then the cards a stage usually starts with that
 * the project does not have yet. AI-written recommendations are a later
 * addition to the same panel. Pure.
 */
import { stageStates } from '../data';
import type { Canvas, LibraryGraphView, NodeType, RuleId, StageId, UUID } from '../data';

export type NextStepAction =
  | { readonly kind: 'add'; readonly type: NodeType; readonly label: string }
  | { readonly kind: 'show'; readonly nodeId: UUID; readonly label: string }
  | { readonly kind: 'write'; readonly label: string }
  | { readonly kind: 'methodology-intake'; readonly label: string }
  | { readonly kind: 'interpret'; readonly label: string };

export interface NextStep {
  /** Stable within a list, for keys and test ids. */
  readonly id: string;
  readonly text: string;
  readonly action?: NextStepAction;
}

/** Most steps shown at once. */
export const NEXT_STEPS_MAX = 5;

/** How each rule's issues read as a step: one card, then several. */
const ISSUE_TEXT: Record<RuleId, readonly [string, (n: number) => string]> = {
  'conclusion-unbacked': ['A conclusion has no evidence behind it.', (n) => `${n} conclusions have no evidence behind them.`],
  'conclusion-open-question': ['A conclusion rests on an open question.', (n) => `${n} conclusions rest on open questions.`],
  'finding-dangling': ['A finding is not used in your argument.', (n) => `${n} findings are not used in your argument.`],
  'rq-without-objective': [
    'A research question is not linked to an objective.',
    (n) => `${n} research questions are not linked to an objective.`,
  ],
  'objective-without-rq': [
    'No research question addresses an objective.',
    (n) => `No research question addresses ${n} of your objectives.`,
  ],
  'objective-off-problem': [
    'An objective does not address the problem statement.',
    (n) => `${n} objectives do not address the problem statement.`,
  ],
  'hypothesis-without-variable': ['A hypothesis names no variables.', (n) => `${n} hypotheses name no variables.`],
  'relation-invalid': ["A card has a connector that doesn't fit.", (n) => `${n} cards have connectors that don't fit.`],
  'source-missing-metadata': [
    'An accepted source is missing citation details.',
    (n) => `${n} accepted sources are missing citation details.`,
  ],
  'source-duplicate': [
    'Two accepted sources look like the same work.',
    (n) => `${n} accepted sources look like duplicates.`,
  ],
  'evidence-edge-unanchored': [
    'An evidence connector has no passage anchor.',
    (n) => `${n} evidence connectors have no passage anchor.`,
  ],
  'source-unresolved': [
    'A source card is not linked to an included library entry.',
    (n) => `${n} source cards are not linked to an included library entry.`,
  ],
  'anchor-unresolved': [
    'A passage anchor points to a missing library entry or version.',
    (n) => `${n} passage anchors point to a missing library entry or version.`,
  ],
  'interpretation-underived': [
    'An interpretation is not derived from any finding.',
    (n) => `${n} interpretations are not derived from any finding.`,
  ],
  'theme-without-evidence': ['A theme has no supporting evidence.', (n) => `${n} themes have no supporting evidence.`],
  'finding-unsourced': ['A finding has no recorded source.', (n) => `${n} findings have no recorded source.`],
  'objective-without-evidence': [
    'An objective or research question has no evidence addressing it.',
    (n) => `${n} objectives or research questions have no evidence addressing them.`,
  ],
  'methodology-approach-design-mismatch': [
    'A research design does not match the selected approach.',
    (n) => `${n} research designs do not match the selected approach.`,
  ],
  'methodology-design-instrument-mismatch': [
    'An instrument does not fit the selected research design.',
    (n) => `${n} instruments do not fit the selected research design.`,
  ],
  'methodology-analysis-mismatch': [
    'An analysis technique conflicts with the approach or variable measurement level.',
    (n) => `${n} analysis techniques conflict with the approach or variable measurement levels.`,
  ],
  'instrument-item-unlinked': [
    'An instrument item does not link to both a variable and an objective or question.',
    (n) => `${n} instrument items are missing a variable measures link or an objective addresses link.`,
  ],
  'objective-without-instrument-item': [
    'An objective has no instrument item addressing it.',
    (n) => `${n} objectives have no instrument item addressing them.`,
  ],
  'instrument-without-items': [
    'An instrument contains no items yet.',
    (n) => `${n} instruments contain no items yet.`,
  ],
  'experimental-missing-control': [
    'An experimental design is missing a control condition or randomization scheme.',
    (n) => `${n} experimental designs are missing a control condition or randomization scheme.`,
  ],
  'finding-uncompared': [
    'A finding has not been compared against accepted literature yet.',
    (n) => `${n} findings have not been compared against accepted literature yet.`,
  ],
  'hypothesis-untested': [
    'A hypothesis has no supporting or contradicting findings linked yet.',
    (n) => `${n} hypotheses have no supporting or contradicting findings linked yet.`,
  ],
  'conclusion-ignores-conflict': [
    'A conclusion rests on a finding that conflicts with literature without an interpretation.',
    (n) => `${n} conclusions rest on findings that conflict with literature without an interpretation.`,
  ],
};

/** The cards a stage usually starts with, and how to ask for each. */
const STARTERS: Partial<Record<StageId, ReadonlyArray<{ type: NodeType; text: string; label: string }>>> = {
  topic: [{ type: 'topic', text: 'Name what you want to research.', label: 'Add topic' }],
  problem: [
    { type: 'problem', text: 'Write the problem your research responds to.', label: 'Add problem statement' },
    { type: 'objective', text: 'State what the research sets out to achieve.', label: 'Add objective' },
    { type: 'research-question', text: 'Ask the questions the study will answer.', label: 'Add research question' },
  ],
  literature: [{ type: 'finding', text: 'Record what your reading shows, one finding per card.', label: 'Add finding' }],
  methodology: [
    { type: 'approach', text: 'Choose your inquiry approach (quantitative, qualitative or mixed).', label: 'Add approach' },
    { type: 'design', text: 'Specify the research design that structures your study.', label: 'Add research design' },
    { type: 'instrument', text: 'Define the instrument used to collect your data.', label: 'Add instrument' },
  ],
  data: [{ type: 'finding', text: 'Record what your data shows as findings.', label: 'Add finding' }],
  interpretation: [{ type: 'conclusion', text: 'Draw a conclusion from your findings.', label: 'Add conclusion' }],
};

/** Stages with no workspace of their own yet, and what to do meanwhile. */
const LATER: Partial<Record<StageId, NextStep>> = {
  framework: { id: 'later-framework', text: 'A theoretical framework workspace comes in a later release.' },
  data: { id: 'later-data', text: 'A data collection and analysis workspace comes in a later release.' },
  documentation: {
    id: 'later-documentation',
    text: 'Draft your document from the canvas in Write view.',
    action: { kind: 'write', label: 'Open Write view' },
  },
};

/**
 * The steps for `focus`, or for the whole project when `focus` is null
 * (issues only: starters belong to a stage).
 */
export function nextSteps(c: Canvas, focus: StageId | null, library?: LibraryGraphView): NextStep[] {
  const states = stageStates(c, library);
  const issues = focus === null ? states.flatMap((s) => s.issues) : (states.find((s) => s.stage === focus)?.issues ?? []);
  const steps: NextStep[] = [];

  // One step per rule, pointing at the first card it flagged. Issues a card
  // shares between stages are counted once.
  const byRule = new Map<RuleId, UUID[]>();
  for (const issue of issues) {
    const subject = issue.nodeIds[0];
    if (subject === undefined) continue;
    const list = byRule.get(issue.ruleId) ?? byRule.set(issue.ruleId, []).get(issue.ruleId)!;
    if (!list.includes(subject)) list.push(subject);
  }
  for (const [ruleId, nodeIds] of byRule) {
    const [one, many] = ISSUE_TEXT[ruleId];
    steps.push({
      id: `issue-${ruleId}`,
      text: nodeIds.length === 1 ? one : many(nodeIds.length),
      action: { kind: 'show', nodeId: nodeIds[0]!, label: 'Show' },
    });
  }

  if (focus !== null) {
    const present = new Set(c.nodes.map((n) => n.type));
    if (focus === 'methodology' && !present.has('approach') && !present.has('design')) {
      steps.push({
        id: 'run-methodology-intake',
        text: 'Answer three quick questions to propose a consistency-checked methodology.',
        action: { kind: 'methodology-intake', label: 'Propose methodology' },
      });
    }
    if (
      focus === 'interpretation' &&
      c.nodes.some((n) => n.type === 'finding' && n.provenance.origin !== 'extracted')
    ) {
      steps.push({
        id: 'run-interpretation-compare',
        text: 'Compare your findings against accepted literature.',
        action: { kind: 'interpret', label: 'Compare with literature' },
      });
    }
    for (const s of STARTERS[focus] ?? []) {
      if (present.has(s.type)) continue;
      steps.push({ id: `add-${s.type}`, text: s.text, action: { kind: 'add', type: s.type, label: s.label } });
    }
    const later = LATER[focus];
    if (later) steps.push(later);
  }

  return steps.slice(0, NEXT_STEPS_MAX);
}
