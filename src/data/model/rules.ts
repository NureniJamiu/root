/**
 * The rule-engine contract (M0 plan D8, M1 plan D7). Types only; the engine
 * itself lands in `src/data/rules/`.
 *
 * Rules are pure, deterministic functions over a minimal graph view that both
 * the stored `Canvas` and the AI `PromptCanvas` can satisfy, so the client
 * badges and the server review report the same issues.
 */

import type { PassageAnchor } from '../anchor';
import type { Source, UUID } from '../types';
import type { NodeTypeId } from './nodeTypes';
import type { Provenance } from './provenance';
import type { RelationId } from './relations';
import type { StageId } from './stages';

/** Three-way readiness assessment severity (product-decisions §10g). */
export const ASSESSMENT_SEVERITIES = ['error', 'weakness', 'needs-human-judgment'] as const;
export type AssessmentSeverity = (typeof ASSESSMENT_SEVERITIES)[number];
export type DeterministicSeverity = Extract<AssessmentSeverity, 'error' | 'needs-human-judgment'>;
export type RuleCategory = 'framing' | 'evidence' | 'methodology' | 'interpretation';

export interface RuleMeta {
  readonly stage: StageId;
  readonly severity: DeterministicSeverity;
  readonly category: RuleCategory;
}

/** Project-level inclusion status for a Library_Entry. */
export type LibraryInclusionStatus = 'candidate' | 'accepted' | 'rejected';

/**
 * External library facts passed into the pure rule engine (M1 plan D7,
 * Requirement 14.1): the project's inclusions keyed by Library_Entry id, and
 * the researcher's existing Library_Entry ids mapped to the Paper_Text version
 * numbers each holds.
 */
export interface LibraryGraphView {
  readonly inclusions: ReadonlyMap<string, LibraryInclusionStatus>;
  readonly entries: ReadonlyMap<string, ReadonlySet<number>>;
}

export interface GraphView {
  readonly nodes: readonly {
    readonly id: UUID;
    readonly type: NodeTypeId;
    readonly title: string;
    readonly fields?: Readonly<Record<string, unknown>> | undefined;
    readonly source?: Source | undefined;
    readonly provenance?: Provenance | undefined;
  }[];
  /** `id` is absent on prompt canvases, which send edges without ids. */
  readonly edges: readonly {
    readonly id?: UUID | undefined;
    readonly source: UUID;
    readonly target: UUID;
    readonly relationType: RelationId;
    readonly anchor?: PassageAnchor | undefined;
  }[];
  /** Present when evaluated against a project's library state (M1 plan D7). */
  readonly library?: LibraryGraphView | undefined;
}

/** The M0 and M1 rules. Results carry the id and version of the rule that found them. */
export const RULE_IDS = [
  // Ported from today's evidence checks.
  'conclusion-unbacked',
  'conclusion-open-question',
  'finding-dangling',
  // New in M0.
  'rq-without-objective',
  'objective-without-rq',
  'hypothesis-without-variable',
  'objective-off-problem',
  'relation-invalid',
  // New in M1 (evidence library).
  'source-missing-metadata',
  'source-duplicate',
  'evidence-edge-unanchored',
  'source-unresolved',
  'anchor-unresolved',
  'interpretation-underived',
  'theme-without-evidence',
  'finding-unsourced',
  'objective-without-evidence',
  // New in M2 (methodology consistency & instrument traceability).
  'methodology-approach-design-mismatch',
  'methodology-design-instrument-mismatch',
  'methodology-analysis-mismatch',
  'instrument-item-unlinked',
  'objective-without-instrument-item',
  'instrument-without-items',
  'experimental-missing-control',
  // New in M3 (interpretation loop).
  'finding-uncompared',
  'hypothesis-untested',
  'conclusion-ignores-conflict',
] as const;

export type RuleId = (typeof RULE_IDS)[number];

/**
 * Rules whose issues appear only in the Observations panel and never as card
 * or connector badges (M1 plan D7, Requirement 14.9).
 */
export const OBSERVATION_ONLY_RULES: ReadonlySet<RuleId> = new Set<RuleId>([
  'finding-unsourced',
  'objective-without-evidence',
  'finding-uncompared',
  'hypothesis-untested',
  'conclusion-ignores-conflict',
]);

/** Static stage, severity, and category metadata for every deterministic rule. */
export const RULE_META: Readonly<Record<RuleId, RuleMeta>> = {
  'conclusion-unbacked': { stage: 'interpretation', severity: 'error', category: 'evidence' },
  'conclusion-open-question': { stage: 'interpretation', severity: 'error', category: 'evidence' },
  'finding-dangling': { stage: 'literature', severity: 'error', category: 'evidence' },
  'rq-without-objective': { stage: 'problem', severity: 'error', category: 'framing' },
  'objective-without-rq': { stage: 'problem', severity: 'error', category: 'framing' },
  'hypothesis-without-variable': { stage: 'problem', severity: 'error', category: 'framing' },
  'objective-off-problem': { stage: 'problem', severity: 'error', category: 'framing' },
  'relation-invalid': { stage: 'problem', severity: 'error', category: 'framing' },
  'source-missing-metadata': { stage: 'literature', severity: 'needs-human-judgment', category: 'evidence' },
  'source-duplicate': { stage: 'literature', severity: 'needs-human-judgment', category: 'evidence' },
  'evidence-edge-unanchored': { stage: 'literature', severity: 'error', category: 'evidence' },
  'source-unresolved': { stage: 'literature', severity: 'error', category: 'evidence' },
  'anchor-unresolved': { stage: 'literature', severity: 'error', category: 'evidence' },
  'interpretation-underived': { stage: 'interpretation', severity: 'error', category: 'evidence' },
  'theme-without-evidence': { stage: 'literature', severity: 'error', category: 'evidence' },
  'finding-unsourced': { stage: 'literature', severity: 'error', category: 'evidence' },
  'objective-without-evidence': { stage: 'literature', severity: 'error', category: 'evidence' },
  'methodology-approach-design-mismatch': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'methodology-design-instrument-mismatch': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'methodology-analysis-mismatch': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'instrument-item-unlinked': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'objective-without-instrument-item': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'instrument-without-items': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'experimental-missing-control': { stage: 'methodology', severity: 'error', category: 'methodology' },
  'finding-uncompared': { stage: 'interpretation', severity: 'error', category: 'interpretation' },
  'hypothesis-untested': { stage: 'interpretation', severity: 'error', category: 'interpretation' },
  'conclusion-ignores-conflict': { stage: 'interpretation', severity: 'needs-human-judgment', category: 'interpretation' },
};

/** A rule's finding: deterministic, so it is a derived result with its own provenance. */
export interface Issue {
  readonly ruleId: RuleId;
  readonly ruleVersion: number;
  /** The card the issue is about first, then any cards it points at. */
  readonly nodeIds: readonly UUID[];
  readonly edgeIds: readonly UUID[];
  readonly label: string;
  readonly hint: string;
}

export interface Rule {
  readonly id: RuleId;
  /** Bumped whenever what the rule fires on changes. */
  readonly version: number;
  run(graph: GraphView): Issue[];
}
