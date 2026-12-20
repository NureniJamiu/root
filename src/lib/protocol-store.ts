/**
 * Experimental protocol logs (`data-workspace-decisions.md` §2c, M8):
 *
 *   - Protocol headers linked to a dataset version, collecting Instrument,
 *     contributing Objectives and canvas Design / Randomization cards.
 *   - Defined experimental/control conditions mapped to Treatment cards.
 *   - Trial rows for between-subjects and repeated-measures (within-subjects)
 *     designs with pseudonymous subject codes.
 *   - Deterministic audit checks: condition counts and planned allocation,
 *     duplicate trials, incomplete subject × condition cells, crossover in
 *     between-subjects designs, unknown conditions, and a randomization audit
 *     over the assignment order (balance, runs, predictability).
 */

import { z } from 'zod';

import type { Canvas } from '../data/types';
import { DatasetError } from './dataset-store';
import type { DatasetStore } from './dataset-store';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export const PROTOCOL_TITLE_MAX = 200;
export const PROTOCOL_DESCRIPTION_MAX = 2000;
export const PROTOCOL_CONDITIONS_MAX = 20;
export const PROTOCOL_CONDITION_NAME_MAX = 80;
export const PROTOCOL_TRIALS_MAX = 5000;
export const PROTOCOL_SUBJECT_MAX = 60;
export const PROTOCOL_NOTES_MAX = 2000;

export const PROTOCOL_DESIGNS = ['between', 'within'] as const;
export type ProtocolDesign = (typeof PROTOCOL_DESIGNS)[number];

export const PROTOCOL_DESIGN_LABELS: Readonly<Record<ProtocolDesign, string>> = {
  between: 'Between-subjects',
  within: 'Within-subjects (repeated measures)',
};

export const CONDITION_ROLES = ['experimental', 'control', 'other'] as const;
export type ConditionRole = (typeof CONDITION_ROLES)[number];

export const CONDITION_ROLE_LABELS: Readonly<Record<ConditionRole, string>> = {
  experimental: 'Experimental',
  control: 'Control',
  other: 'Other',
};

export interface ProtocolCondition {
  readonly id: string;
  readonly protocolId: string;
  readonly name: string;
  readonly role: ConditionRole;
  readonly treatmentNodeId: string | null;
  readonly plannedN: number | null;
  readonly sortOrder: number;
}

export interface ProtocolTrial {
  readonly id: string;
  readonly protocolId: string;
  readonly subjectCode: string;
  readonly trialIndex: number;
  readonly conditionName: string;
  readonly outcome: number | null;
  readonly outcomeLabel: string;
  readonly recordedAt: string | null;
  readonly notes: string;
  readonly sequence: number;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface ProtocolCheck {
  readonly code: string;
  readonly passed: boolean;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface ProtocolConditionStat {
  readonly name: string;
  readonly role: ConditionRole;
  readonly treatmentNodeId: string | null;
  readonly plannedN: number | null;
  readonly count: number;
}

export interface ProtocolRandomizationAudit {
  readonly linkedNodeId: string | null;
  readonly method: string | null;
  readonly assignmentOrder: readonly string[];
  readonly runs: number;
  readonly expectedRuns: number | null;
  readonly maxRun: number;
  readonly balanced: boolean;
  readonly repeatingPattern: boolean;
  readonly predictable: boolean;
}

export interface ProtocolAudit {
  readonly ok: boolean;
  readonly checks: readonly ProtocolCheck[];
  readonly conditionStats: readonly ProtocolConditionStat[];
  readonly incompleteSubjects: ReadonlyArray<{
    readonly subjectCode: string;
    readonly missingConditions: readonly string[];
  }>;
  readonly duplicateTrials: ReadonlyArray<{
    readonly subjectCode: string;
    readonly conditionName: string;
    readonly trialIndex: number;
  }>;
  readonly unknownConditions: readonly string[];
  readonly subjectCount: number;
  readonly trialCount: number;
  readonly randomization: ProtocolRandomizationAudit;
}

export interface ProtocolAuditInput {
  readonly design: ProtocolDesign;
  readonly conditions: ReadonlyArray<
    Pick<ProtocolCondition, 'name' | 'role' | 'treatmentNodeId' | 'plannedN'>
  >;
  readonly trials: ReadonlyArray<
    Pick<ProtocolTrial, 'subjectCode' | 'trialIndex' | 'conditionName' | 'sequence'>
  >;
  readonly randomizationNodeId?: string | null;
  readonly randomization?: { readonly id: string; readonly method: string | null } | null;
}

export interface ProtocolDetail {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly description: string;
  readonly design: ProtocolDesign;
  readonly datasetId: string | null;
  readonly instrumentNodeId: string | null;
  readonly objectiveNodeIds: readonly string[];
  readonly designNodeId: string | null;
  readonly randomizationNodeId: string | null;
  readonly conditions: readonly ProtocolCondition[];
  readonly trials: readonly ProtocolTrial[];
  readonly audit: ProtocolAudit;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
}

export interface ProtocolSummary {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly description: string;
  readonly design: ProtocolDesign;
  readonly datasetId: string | null;
  readonly instrumentNodeId: string | null;
  readonly objectiveNodeIds: readonly string[];
  readonly designNodeId: string | null;
  readonly randomizationNodeId: string | null;
  readonly conditionCount: number;
  readonly trialCount: number;
  readonly subjectCount: number;
  readonly ok: boolean;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export class ProtocolError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 422,
    readonly code: 'invalid' | 'not-found' | 'conflict',
    message: string,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

interface ProtocolRow {
  id: string;
  projectId: string;
  userId: string;
  title: string;
  description: string;
  design: ProtocolDesign;
  datasetId: string | null;
  instrumentNodeId: string | null;
  objectiveNodeIds: string;
  designNodeId: string | null;
  randomizationNodeId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

interface ConditionRow {
  id: string;
  protocolId: string;
  projectId: string;
  name: string;
  role: ConditionRole;
  treatmentNodeId: string | null;
  plannedN: number | null;
  sortOrder: number;
}

interface TrialRow {
  id: string;
  protocolId: string;
  projectId: string;
  subjectCode: string;
  trialIndex: number;
  conditionName: string;
  outcome: number | null;
  outcomeLabel: string;
  recordedAt: string | null;
  notes: string;
  sequence: number;
  createdAt: string;
  createdBy: string;
}

function parseRowList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

const optionalNodeId = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((value) => (value ? value : null));

const protocolFieldsSchema = z.object({
  title: z.string().trim().min(1).max(PROTOCOL_TITLE_MAX),
  description: z.string().trim().max(PROTOCOL_DESCRIPTION_MAX).optional(),
  design: z.enum(PROTOCOL_DESIGNS),
  datasetId: optionalNodeId,
  instrumentNodeId: optionalNodeId,
  objectiveNodeIds: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  designNodeId: optionalNodeId,
  randomizationNodeId: optionalNodeId,
});

const createInputSchema = protocolFieldsSchema;

const updateInputSchema = protocolFieldsSchema.partial();

const conditionInputSchema = z.object({
  name: z.string().trim().min(1).max(PROTOCOL_CONDITION_NAME_MAX),
  role: z.enum(CONDITION_ROLES).default('other'),
  treatmentNodeId: optionalNodeId,
  plannedN: z.number().int().min(1).max(100000).nullish().transform((v) => v ?? null),
});

const setConditionsInputSchema = z.object({
  conditions: z.array(conditionInputSchema).max(PROTOCOL_CONDITIONS_MAX).default([]),
});

const addTrialInputSchema = z.object({
  subjectCode: z.string().trim().min(1).max(PROTOCOL_SUBJECT_MAX),
  trialIndex: z.number().int().min(1).max(1000).default(1),
  conditionName: z.string().trim().min(1).max(PROTOCOL_CONDITION_NAME_MAX),
  outcome: z.number().finite().nullish().transform((v) => v ?? null),
  outcomeLabel: z.string().trim().max(120).optional(),
  recordedAt: z.string().trim().max(60).nullish().transform((v) => (v ? v : null)),
  notes: z.string().trim().max(PROTOCOL_NOTES_MAX).optional(),
});

function parseInput<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.length ? `${first.path.join('.')}: ` : '';
    throw new ProtocolError(400, 'invalid', `${where}${first?.message ?? 'Invalid protocol input.'}`);
  }
  return parsed.data;
}

/**
 * Deterministic protocol log audit. Pure and shared by the store, API and UI.
 */
export function evaluateProtocolAudit(input: ProtocolAuditInput): ProtocolAudit {
  const conditions = input.conditions;
  const trials = [...input.trials].sort((a, b) => a.sequence - b.sequence);
  const conditionNames = conditions.map((c) => c.name);
  const conditionSet = new Set(conditionNames);
  const checks: ProtocolCheck[] = [];
  const add = (code: string, passed: boolean, severity: 'error' | 'warning', message: string): void => {
    checks.push({ code, passed, severity, message });
  };

  if (conditions.length === 0) {
    add('conditions-defined', false, 'error', 'Define at least one experimental condition.');
  } else {
    add(
      'conditions-defined',
      true,
      'error',
      `${conditions.length} condition${conditions.length === 1 ? '' : 's'} defined.`,
    );
  }

  const counts = new Map<string, number>();
  for (const name of conditionNames) counts.set(name, 0);
  for (const trial of trials) {
    counts.set(trial.conditionName, (counts.get(trial.conditionName) ?? 0) + 1);
  }
  const conditionStats: ProtocolConditionStat[] = conditions.map((c) => ({
    name: c.name,
    role: c.role,
    treatmentNodeId: c.treatmentNodeId,
    plannedN: c.plannedN,
    count: counts.get(c.name) ?? 0,
  }));

  const subjectCount = new Set(trials.map((t) => t.subjectCode)).size;
  if (trials.length === 0) {
    add('trials-logged', false, 'error', 'Log at least one protocol trial.');
  } else {
    add(
      'trials-logged',
      true,
      'error',
      `${trials.length} trial row${trials.length === 1 ? '' : 's'} logged across ${subjectCount} subject${subjectCount === 1 ? '' : 's'}.`,
    );
  }

  const unknownConditions = [...new Set(
    trials.map((t) => t.conditionName).filter((name) => !conditionSet.has(name)),
  )].sort();
  add(
    'unknown-condition',
    unknownConditions.length === 0,
    'error',
    unknownConditions.length === 0
      ? 'Every trial references a defined condition.'
      : `Trials reference undefined condition(s): ${unknownConditions.join(', ')}.`,
  );

  const duplicates = new Map<string, number>();
  for (const trial of trials) {
    const key = `${trial.subjectCode}\u0000${trial.conditionName}\u0000${trial.trialIndex}`;
    duplicates.set(key, (duplicates.get(key) ?? 0) + 1);
  }
  const duplicateTrials = [...duplicates.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => {
      const [subjectCode, conditionName, trialIndex] = key.split('\u0000');
      return {
        subjectCode: subjectCode ?? '',
        conditionName: conditionName ?? '',
        trialIndex: Number(trialIndex ?? 0),
      };
    });
  add(
    'duplicate-trials',
    duplicateTrials.length === 0,
    'error',
    duplicateTrials.length === 0
      ? 'No duplicate subject × condition × trial rows.'
      : `${duplicateTrials.length} subject × condition × trial combination${duplicateTrials.length === 1 ? '' : 's'} appear more than once.`,
  );

  const plannedMismatches = conditionStats.filter(
    (stat) => stat.plannedN !== null && stat.count !== stat.plannedN,
  );
  if (conditions.length === 0) {
    add('condition-balance', false, 'warning', 'Define conditions to check allocation balance.');
  } else if (plannedMismatches.length > 0) {
    add(
      'condition-balance',
      false,
      'warning',
      `Counts differ from planned allocation: ${plannedMismatches
        .map((stat) => `${stat.name} ${stat.count}/${stat.plannedN}`)
        .join(', ')}.`,
    );
  } else if (trials.length === 0) {
    add('condition-balance', false, 'warning', 'No trial rows yet to check condition balance.');
  } else {
    const values = conditionStats.map((stat) => stat.count);
    const min = Math.min(...values);
    const max = Math.max(...values);
    if (max - min > 1) {
      add(
        'condition-balance',
        false,
        'warning',
        `Condition counts are imbalanced (min ${min}, max ${max}).`,
      );
    } else {
      add('condition-balance', true, 'warning', 'Condition counts are balanced across conditions.');
    }
  }

  type TrialLite = ProtocolAuditInput['trials'][number];
  const bySubject = new Map<string, TrialLite[]>();
  for (const trial of trials) {
    const list = bySubject.get(trial.subjectCode) ?? [];
    list.push(trial);
    bySubject.set(trial.subjectCode, list);
  }
  const incompleteSubjects: Array<{ subjectCode: string; missingConditions: string[] }> = [];

  if (input.design === 'within' && conditions.length > 0) {
    for (const [subjectCode, rows] of [...bySubject.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      const present = new Set(rows.map((row) => row.conditionName));
      const missing = conditionNames.filter((name) => !present.has(name));
      if (missing.length > 0) incompleteSubjects.push({ subjectCode, missingConditions: missing });
    }
    if (trials.length === 0) {
      add(
        'within-subjects-completeness',
        false,
        'warning',
        'No subject trials yet to check repeated-measures completeness.',
      );
    } else if (incompleteSubjects.length === 0) {
      add(
        'within-subjects-completeness',
        true,
        'warning',
        'Every subject has rows for every condition.',
      );
    } else {
      add(
        'within-subjects-completeness',
        false,
        'warning',
        `${incompleteSubjects.length} subject${incompleteSubjects.length === 1 ? '' : 's'} missing one or more conditions.`,
      );
    }

    const gaps: string[] = [];
    for (const [subjectCode, rows] of bySubject) {
      const max = Math.max(...rows.map((row) => row.trialIndex));
      const present = new Set(rows.map((row) => row.trialIndex));
      for (let index = 1; index <= max; index += 1) {
        if (!present.has(index)) gaps.push(`${subjectCode} (trial ${index})`);
      }
    }
    add(
      'trial-sequence-gaps',
      gaps.length === 0,
      'warning',
      gaps.length === 0
        ? 'Repeated-measures trial indices are contiguous.'
        : `Missing trial index(es): ${gaps.slice(0, 8).join(', ')}${gaps.length > 8 ? '…' : ''}.`,
    );
  } else if (input.design === 'between' && conditions.length > 0) {
    const crossovers: string[] = [];
    for (const [subjectCode, rows] of bySubject) {
      if (new Set(rows.map((row) => row.conditionName)).size > 1) crossovers.push(subjectCode);
    }
    add(
      'between-subjects-crossover',
      crossovers.length === 0,
      'error',
      crossovers.length === 0
        ? 'Each subject is assigned to a single condition.'
        : `Subject(s) recorded under more than one condition: ${crossovers.slice(0, 8).join(', ')}.`,
    );
  }

  // Randomization audit follows the order in which subjects first enter the log.
  const assignmentOrder: string[] = [];
  const seenSubjects = new Set<string>();
  for (const trial of trials) {
    if (seenSubjects.has(trial.subjectCode)) continue;
    seenSubjects.add(trial.subjectCode);
    assignmentOrder.push(trial.conditionName);
  }
  let runs = 0;
  let maxRun = 0;
  let currentRun = 0;
  let previous: string | null = null;
  for (const label of assignmentOrder) {
    if (label === previous) currentRun += 1;
    else {
      currentRun = 1;
      runs += 1;
      previous = label;
    }
    if (currentRun > maxRun) maxRun = currentRun;
  }
  const orderCounts = new Map<string, number>();
  for (const label of assignmentOrder) orderCounts.set(label, (orderCounts.get(label) ?? 0) + 1);
  const n = assignmentOrder.length;
  const sumSquares = [...orderCounts.values()].reduce((sum, count) => sum + count * count, 0);
  const expectedRuns = n > 0 ? 1 + n - sumSquares / n : null;
  let repeatingPattern = false;
  if (assignmentOrder.length >= 4) {
    for (let period = 1; period < assignmentOrder.length; period += 1) {
      if (assignmentOrder.length % period !== 0) continue;
      let repeats = true;
      for (let i = period; i < assignmentOrder.length; i += 1) {
        if (assignmentOrder[i] !== assignmentOrder[i % period]) {
          repeats = false;
          break;
        }
      }
      if (repeats) {
        repeatingPattern = true;
        break;
      }
    }
  }
  const orderValues = [...orderCounts.values()];
  const balanced =
    orderValues.length > 0 ? Math.max(...orderValues) - Math.min(...orderValues) <= 1 : false;
  const predictable =
    n >= 4 && (repeatingPattern || maxRun > Math.max(2, Math.ceil(n / 2)));

  const method = input.randomization?.method ?? null;
  if (input.randomizationNodeId && !input.randomization) {
    add(
      'randomization-link',
      false,
      'warning',
      'The linked Randomization card is no longer on the canvas.',
    );
  } else if (conditions.length > 1) {
    if (!input.randomization) {
      add(
        'randomization-link',
        false,
        'warning',
        'Link a Randomization card on the canvas to track the allocation scheme.',
      );
    } else if (!method || method === 'none') {
      add(
        'randomization-link',
        false,
        'warning',
        'Choose a randomization method (simple, block, stratified or cluster) on the linked card.',
      );
    } else {
      add('randomization-link', true, 'warning', `Randomization scheme linked: ${method}.`);
    }
  } else {
    add('randomization-link', true, 'warning', 'A single condition needs no randomization scheme.');
  }

  if (input.design === 'between') {
    if (trials.length > 0) {
      add(
        'randomization-balance',
        balanced,
        'warning',
        balanced
          ? 'Assignment order is balanced across conditions.'
          : `Assignment order is imbalanced (${[...orderCounts.entries()]
              .map(([name, count]) => `${name} ${count}`)
              .join(', ')}).`,
      );
      add(
        'randomization-predictability',
        !predictable,
        'warning',
        predictable
          ? `Assignment order looks predictable (${runs} run${runs === 1 ? '' : 's'}, longest run ${maxRun}).`
          : `Assignment order passed the predictability audit (${runs} run${runs === 1 ? '' : 's'}, longest run ${maxRun}).`,
      );
    } else {
      add(
        'randomization-balance',
        false,
        'warning',
        'No assignments yet to audit randomization balance.',
      );
      add(
        'randomization-predictability',
        false,
        'warning',
        'No assignments yet to audit randomization predictability.',
      );
    }
  }

  const randomization: ProtocolRandomizationAudit = {
    linkedNodeId: input.randomization?.id ?? input.randomizationNodeId ?? null,
    method,
    assignmentOrder,
    runs,
    expectedRuns,
    maxRun,
    balanced,
    repeatingPattern,
    predictable,
  };

  return {
    ok: checks.every((check) => check.passed),
    checks,
    conditionStats,
    incompleteSubjects,
    duplicateTrials,
    unknownConditions,
    subjectCount,
    trialCount: trials.length,
    randomization,
  };
}

function toCondition(row: ConditionRow): ProtocolCondition {
  return {
    id: row.id,
    protocolId: row.protocolId,
    name: row.name,
    role: row.role,
    treatmentNodeId: row.treatmentNodeId,
    plannedN: row.plannedN,
    sortOrder: row.sortOrder,
  };
}

function toTrial(row: TrialRow): ProtocolTrial {
  return {
    id: row.id,
    protocolId: row.protocolId,
    subjectCode: row.subjectCode,
    trialIndex: row.trialIndex,
    conditionName: row.conditionName,
    outcome: row.outcome,
    outcomeLabel: row.outcomeLabel,
    recordedAt: row.recordedAt,
    notes: row.notes,
    sequence: row.sequence,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV of the protocol's trial log, with stable column order and row sequence. */
export function protocolTrialsCsv(detail: ProtocolDetail): string {
  const header = [
    'sequence',
    'subjectCode',
    'trialIndex',
    'conditionName',
    'outcome',
    'outcomeLabel',
    'recordedAt',
    'notes',
  ];
  const rows = [...detail.trials]
    .sort((a, b) => a.sequence - b.sequence)
    .map((trial) =>
      [
        trial.sequence,
        trial.subjectCode,
        trial.trialIndex,
        trial.conditionName,
        trial.outcome,
        trial.outcomeLabel,
        trial.recordedAt,
        trial.notes,
      ].map(csvCell),
    );
  return `${[header.join(','), ...rows.map((row) => row.join(','))].join('\n')}\n`;
}

export interface CreateProtocolStoreOptions {
  readonly datasets?: DatasetStore;
  readonly now?: () => string;
}

export function createProtocolStore(sql: Sql, options: CreateProtocolStoreOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());

  async function loadCanvas(ownerId: string, projectId: string): Promise<Canvas> {
    const row = await sql.first<{ canvas: string }>(
      'SELECT canvas FROM project WHERE id = ? AND userId = ?',
      projectId,
      ownerId,
    );
    if (!row) throw new ProtocolError(404, 'not-found', 'Project not found.');
    try {
      return JSON.parse(row.canvas) as Canvas;
    } catch {
      return {
        id: projectId,
        schemaVersion: 3,
        title: '',
        updatedAt: '',
        nodes: [],
        edges: [],
      } as unknown as Canvas;
    }
  }

  function findNode(canvas: Canvas, id: string | null, expectedType: string, label: string): void {
    if (!id) return;
    const node = canvas.nodes.find((n) => n.id === id);
    if (!node || node.type !== expectedType) {
      throw new ProtocolError(422, 'invalid', `${label} must reference an existing ${expectedType} card.`);
    }
  }

  async function validateLinks(
    ownerId: string,
    projectId: string,
    canvas: Canvas,
    links: {
      datasetId?: string | null | undefined;
      instrumentNodeId?: string | null | undefined;
      objectiveNodeIds?: readonly string[] | undefined;
      designNodeId?: string | null | undefined;
      randomizationNodeId?: string | null | undefined;
    },
  ): Promise<void> {
    if (links.instrumentNodeId) {
      findNode(canvas, links.instrumentNodeId, 'instrument', 'Collecting instrument');
    }
    for (const objectiveId of links.objectiveNodeIds ?? []) {
      findNode(canvas, objectiveId, 'objective', 'Contributing objective');
    }
    if (links.designNodeId) findNode(canvas, links.designNodeId, 'design', 'Design');
    if (links.randomizationNodeId) {
      findNode(canvas, links.randomizationNodeId, 'randomization', 'Randomization scheme');
    }
    if (links.datasetId) {
      if (!options.datasets) {
        throw new ProtocolError(422, 'invalid', 'Dataset links are unavailable on this server.');
      }
      try {
        await options.datasets.get(ownerId, projectId, links.datasetId);
      } catch (error) {
        if (error instanceof DatasetError && error.status === 404) {
          throw new ProtocolError(422, 'invalid', 'Linked dataset was not found in this project.');
        }
        throw error;
      }
    }
  }

  async function loadRow(ownerId: string, projectId: string, id: string): Promise<ProtocolRow> {
    const row = await sql.first<ProtocolRow>(
      'SELECT * FROM experimental_protocol WHERE id = ? AND projectId = ? AND userId = ?',
      id,
      projectId,
      ownerId,
    );
    if (!row) throw new ProtocolError(404, 'not-found', 'Protocol not found.');
    return row;
  }

  async function conditionsOf(protocolId: string, projectId: string): Promise<ProtocolCondition[]> {
    const rows = await sql.all<ConditionRow>(
      'SELECT * FROM protocol_condition WHERE protocolId = ? AND projectId = ? ORDER BY sortOrder ASC, name ASC',
      protocolId,
      projectId,
    );
    return rows.map(toCondition);
  }

  async function trialsOf(protocolId: string, projectId: string): Promise<ProtocolTrial[]> {
    const rows = await sql.all<TrialRow>(
      'SELECT * FROM protocol_trial WHERE protocolId = ? AND projectId = ? ORDER BY sequence ASC',
      protocolId,
      projectId,
    );
    return rows.map(toTrial);
  }

  function auditFor(
    row: ProtocolRow,
    canvas: Canvas,
    conditions: readonly ProtocolCondition[],
    trials: readonly ProtocolTrial[],
  ): ProtocolAudit {
    const randomizationNode = row.randomizationNodeId
      ? canvas.nodes.find((n) => n.id === row.randomizationNodeId)
      : undefined;
    const methodValue = randomizationNode?.fields?.method;
    return evaluateProtocolAudit({
      design: row.design,
      conditions,
      trials,
      randomizationNodeId: row.randomizationNodeId,
      randomization:
        randomizationNode && randomizationNode.type === 'randomization'
          ? {
              id: randomizationNode.id,
              method: typeof methodValue === 'string' ? methodValue : null,
            }
          : null,
    });
  }

  async function detailFromRow(
    row: ProtocolRow,
    canvas: Canvas,
    conditions?: readonly ProtocolCondition[],
    trials?: readonly ProtocolTrial[],
  ): Promise<ProtocolDetail> {
    const conditionsList = conditions ?? (await conditionsOf(row.id, row.projectId));
    const trialsList = trials ?? (await trialsOf(row.id, row.projectId));
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      description: row.description,
      design: row.design,
      datasetId: row.datasetId,
      instrumentNodeId: row.instrumentNodeId,
      objectiveNodeIds: parseRowList(row.objectiveNodeIds),
      designNodeId: row.designNodeId,
      randomizationNodeId: row.randomizationNodeId,
      conditions: conditionsList,
      trials: trialsList,
      audit: auditFor(row, canvas, conditionsList, trialsList),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createdBy: row.createdBy,
    };
  }

  async function get(ownerId: string, projectId: string, id: string): Promise<ProtocolDetail> {
    const row = await loadRow(ownerId, projectId, id);
    const canvas = await loadCanvas(ownerId, projectId);
    return detailFromRow(row, canvas);
  }

  async function list(ownerId: string, projectId: string): Promise<ProtocolSummary[]> {
    const canvas = await loadCanvas(ownerId, projectId);
    const rows = await sql.all<ProtocolRow>(
      'SELECT * FROM experimental_protocol WHERE projectId = ? AND userId = ? ORDER BY updatedAt DESC, createdAt DESC',
      projectId,
      ownerId,
    );
    const out: ProtocolSummary[] = [];
    for (const row of rows) {
      const detail = await detailFromRow(row, canvas);
      out.push({
        id: detail.id,
        projectId: detail.projectId,
        title: detail.title,
        description: detail.description,
        design: detail.design,
        datasetId: detail.datasetId,
        instrumentNodeId: detail.instrumentNodeId,
        objectiveNodeIds: detail.objectiveNodeIds,
        designNodeId: detail.designNodeId,
        randomizationNodeId: detail.randomizationNodeId,
        conditionCount: detail.conditions.length,
        trialCount: detail.trials.length,
        subjectCount: detail.audit.subjectCount,
        ok: detail.audit.ok,
        errorCount: detail.audit.checks.filter((c) => !c.passed && c.severity === 'error').length,
        warningCount: detail.audit.checks.filter((c) => !c.passed && c.severity === 'warning').length,
        createdAt: detail.createdAt,
        updatedAt: detail.updatedAt,
      });
    }
    return out;
  }

  async function create(
    ownerId: string,
    projectId: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<ProtocolDetail> {
    const input = parseInput(createInputSchema, rawInput);
    const canvas = await loadCanvas(ownerId, projectId);
    await validateLinks(ownerId, projectId, canvas, input);
    const id = crypto.randomUUID();
    const at = now();
    await sql.run(
      `INSERT INTO experimental_protocol
        (id, projectId, userId, title, description, design, datasetId, instrumentNodeId,
         objectiveNodeIds, designNodeId, randomizationNodeId, createdAt, updatedAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      ownerId,
      input.title,
      input.description ?? '',
      input.design,
      input.datasetId ?? null,
      input.instrumentNodeId ?? null,
      JSON.stringify([...new Set(input.objectiveNodeIds)]),
      input.designNodeId ?? null,
      input.randomizationNodeId ?? null,
      at,
      at,
      actorId,
    );
    return get(ownerId, projectId, id);
  }

  async function update(
    ownerId: string,
    projectId: string,
    id: string,
    rawInput: unknown,
  ): Promise<ProtocolDetail> {
    const input = parseInput(updateInputSchema, rawInput);
    const row = await loadRow(ownerId, projectId, id);
    const canvas = await loadCanvas(ownerId, projectId);
    const next = {
      title: input.title ?? row.title,
      description: input.description ?? row.description,
      design: input.design ?? row.design,
      datasetId: input.datasetId !== undefined ? input.datasetId : row.datasetId,
      instrumentNodeId:
        input.instrumentNodeId !== undefined ? input.instrumentNodeId : row.instrumentNodeId,
      objectiveNodeIds:
        input.objectiveNodeIds !== undefined
          ? [...new Set(input.objectiveNodeIds)]
          : parseRowList(row.objectiveNodeIds),
      designNodeId: input.designNodeId !== undefined ? input.designNodeId : row.designNodeId,
      randomizationNodeId:
        input.randomizationNodeId !== undefined
          ? input.randomizationNodeId
          : row.randomizationNodeId,
    };
    await validateLinks(ownerId, projectId, canvas, next);
    await sql.run(
      `UPDATE experimental_protocol
          SET title = ?, description = ?, design = ?, datasetId = ?, instrumentNodeId = ?,
              objectiveNodeIds = ?, designNodeId = ?, randomizationNodeId = ?, updatedAt = ?
        WHERE id = ? AND projectId = ? AND userId = ?`,
      next.title,
      next.description,
      next.design,
      next.datasetId,
      next.instrumentNodeId,
      JSON.stringify(next.objectiveNodeIds),
      next.designNodeId,
      next.randomizationNodeId,
      now(),
      id,
      projectId,
      ownerId,
    );
    return get(ownerId, projectId, id);
  }

  async function setConditions(
    ownerId: string,
    projectId: string,
    id: string,
    rawInput: unknown,
  ): Promise<ProtocolDetail> {
    const input = parseInput(setConditionsInputSchema, rawInput);
    await loadRow(ownerId, projectId, id);
    const canvas = await loadCanvas(ownerId, projectId);

    const seen = new Set<string>();
    const conditions = input.conditions.map((condition) => {
      const key = condition.name.toLowerCase();
      if (seen.has(key)) {
        throw new ProtocolError(422, 'invalid', `Condition “${condition.name}” is defined twice.`);
      }
      seen.add(key);
      if (condition.treatmentNodeId) {
        findNode(canvas, condition.treatmentNodeId, 'treatment', `Condition “${condition.name}”`);
      }
      return condition;
    });

    const existingTrials = await trialsOf(id, projectId);
    const nextNames = new Set(conditions.map((c) => c.name));
    const referenced = [...new Set(existingTrials.map((t) => t.conditionName))].filter(
      (name) => !nextNames.has(name),
    );
    if (referenced.length > 0) {
      throw new ProtocolError(
        409,
        'conflict',
        `Cannot remove condition${referenced.length === 1 ? '' : 's'} “${referenced.join('”, “')}” while trial rows reference ${referenced.length === 1 ? 'it' : 'them'}.`,
      );
    }

    const statements: SqlStatement[] = [
      stmt('DELETE FROM protocol_condition WHERE protocolId = ? AND projectId = ?', id, projectId),
    ];
    conditions.forEach((condition, index) => {
      statements.push(
        stmt(
          `INSERT INTO protocol_condition
            (id, protocolId, projectId, name, role, treatmentNodeId, plannedN, sortOrder)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          id,
          projectId,
          condition.name,
          condition.role,
          condition.treatmentNodeId ?? null,
          condition.plannedN ?? null,
          index,
        ),
      );
    });
    statements.push(
      stmt(
        'UPDATE experimental_protocol SET updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
        now(),
        id,
        projectId,
        ownerId,
      ),
    );
    await sql.batch(statements);
    return get(ownerId, projectId, id);
  }

  async function addTrial(
    ownerId: string,
    projectId: string,
    id: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<ProtocolDetail> {
    const input = parseInput(addTrialInputSchema, rawInput);
    await loadRow(ownerId, projectId, id);
    const conditions = await conditionsOf(id, projectId);
    if (!conditions.some((condition) => condition.name === input.conditionName)) {
      throw new ProtocolError(422, 'invalid', `Choose a defined condition; “${input.conditionName}” is not defined in this protocol.`);
    }
    const countRow = await sql.first<{ count: number }>(
      'SELECT COUNT(*) AS count FROM protocol_trial WHERE protocolId = ? AND projectId = ?',
      id,
      projectId,
    );
    if ((countRow?.count ?? 0) >= PROTOCOL_TRIALS_MAX) {
      throw new ProtocolError(413, 'invalid', `A protocol log can hold at most ${PROTOCOL_TRIALS_MAX} trial rows.`);
    }
    const seqRow = await sql.first<{ nextSeq: number | null }>(
      'SELECT MAX(sequence) + 1 AS nextSeq FROM protocol_trial WHERE protocolId = ? AND projectId = ?',
      id,
      projectId,
    );
    const sequence = seqRow?.nextSeq ?? 1;
    const at = now();
    await sql.run(
      `INSERT INTO protocol_trial
        (id, protocolId, projectId, subjectCode, trialIndex, conditionName, outcome,
         outcomeLabel, recordedAt, notes, sequence, createdAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      crypto.randomUUID(),
      id,
      projectId,
      input.subjectCode,
      input.trialIndex,
      input.conditionName,
      input.outcome,
      input.outcomeLabel ?? '',
      input.recordedAt,
      input.notes ?? '',
      sequence,
      at,
      actorId,
    );
    await sql.run(
      'UPDATE experimental_protocol SET updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      at,
      id,
      projectId,
      ownerId,
    );
    return get(ownerId, projectId, id);
  }

  async function removeTrial(
    ownerId: string,
    projectId: string,
    id: string,
    trialId: string,
  ): Promise<ProtocolDetail> {
    await loadRow(ownerId, projectId, id);
    const deleted = await sql.run(
      'DELETE FROM protocol_trial WHERE id = ? AND protocolId = ? AND projectId = ?',
      trialId,
      id,
      projectId,
    );
    if (deleted.changes === 0) throw new ProtocolError(404, 'not-found', 'Trial row not found.');
    await sql.run(
      'UPDATE experimental_protocol SET updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      now(),
      id,
      projectId,
      ownerId,
    );
    return get(ownerId, projectId, id);
  }

  async function remove(ownerId: string, projectId: string, id: string): Promise<void> {
    await loadRow(ownerId, projectId, id);
    await sql.batch([
      stmt('DELETE FROM protocol_trial WHERE protocolId = ? AND projectId = ?', id, projectId),
      stmt('DELETE FROM protocol_condition WHERE protocolId = ? AND projectId = ?', id, projectId),
      stmt(
        'DELETE FROM experimental_protocol WHERE id = ? AND projectId = ? AND userId = ?',
        id,
        projectId,
        ownerId,
      ),
    ]);
  }

  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [
      stmt('DELETE FROM protocol_trial WHERE projectId = ?', projectId),
      stmt('DELETE FROM protocol_condition WHERE projectId = ?', projectId),
      stmt('DELETE FROM experimental_protocol WHERE projectId = ?', projectId),
    ];
  }

  return {
    list,
    get,
    create,
    update,
    setConditions,
    addTrial,
    removeTrial,
    remove,
    removeProjectStatements,
  };
}

export type ProtocolStore = ReturnType<typeof createProtocolStore>;
