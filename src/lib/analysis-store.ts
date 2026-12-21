/**
 * Quantitative analysis storage and execution (`data-workspace-decisions.md`
 * §4, §4b, §4c, §5a, §8).
 *
 * Native runs:
 *   - read one immutable dataset version and its canvas mapping;
 *   - pass the deterministic methodology compatibility gate
 *     (`analysis-methods.ts`) before anything executes;
 *   - generate an inspectable, self-contained Python script with the exact
 *     rows, parameters and dataset hash embedded;
 *   - run it through the injected runner and store structured results,
 *     assumption checks, the script and provenance.
 *
 * External imports store the same shape with `source: 'external'`, tool,
 * script/output and artifacts, linked to the same dataset version hash.
 */

import { z } from 'zod';

import type { Canvas } from '../data/types';
import type { MeasurementLevel } from '../data/model/compatibility';
import {
  ANALYSIS_TECHNIQUES,
  AnalysisRunnerError,
  evaluateAnalysisGate,
  isQuantitativeTechnique,
  unavailableAnalysisRunner,
} from './analysis-methods';
import type {
  AnalysisColumnRole,
  AnalysisGateResult,
  AnalysisResultPayload,
  AnalysisRunner,
  AssumptionCheck,
  QuantitativeTechnique,
} from './analysis-methods';
import { buildAnalysisScript, executeAnalysisScript, PHASE1_SCRIPT_VERSION } from './analysis-python';
import type { DatasetStore, DatasetVersionDetail } from './dataset-store';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export const ANALYSIS_TITLE_MAX = 200;
export const ANALYSIS_SCRIPT_MAX = 500_000;
export const ANALYSIS_ARTIFACT_CONTENT_MAX = 2_000_000;

export type AnalysisSource = 'native' | 'external';
export type AnalysisTool = 'python-phase1' | 'R' | 'SPSS' | 'Stata' | 'Python' | 'other';

export interface AnalysisArtifact {
  readonly id: string;
  readonly name: string;
  readonly kind: 'table' | 'plot' | 'text' | 'file';
  readonly mime: string | null;
  readonly content: string;
}

export interface AnalysisResult {
  readonly id: string;
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly title: string;
  readonly technique: string;
  readonly family: string;
  readonly source: AnalysisSource;
  readonly tool: AnalysisTool;
  readonly parameters: Record<string, unknown>;
  readonly result: AnalysisResultPayload;
  readonly assumptions: readonly AssumptionCheck[];
  readonly script: string | null;
  readonly scriptVersion: string | null;
  readonly artifacts: readonly AnalysisArtifact[];
  readonly createdAt: string;
  readonly createdBy: string;
}

export type AnalysisResultSummary = Omit<AnalysisResult, 'script'>;

export class AnalysisError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 422 | 503,
    readonly code:
      | 'invalid'
      | 'not-found'
      | 'gate-refused'
      | 'runner-unavailable'
      | 'runner-failed'
      | 'too-large',
    message: string,
    readonly reasons?: readonly string[],
    readonly datasetId?: string,
    readonly versionNumber?: number,
  ) {
    super(message);
    this.name = 'AnalysisError';
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const ROLES = ['variable', 'outcome', 'predictor', 'group', 'item', 'mediator', 'moderator'] as const;
const POWER_TEST_VALUES = ['two-sample-t', 'paired-t', 'correlation'] as const;

const conversationalSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  rationale: z.string().trim().max(2000).optional(),
  cautions: z.array(z.string().trim().max(500)).max(8).optional(),
});

const runInputSchema = z.object({
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  title: z.string().max(ANALYSIS_TITLE_MAX).optional(),
  technique: z.string().min(1).max(80),
  columns: z
    .array(
      z.object({
        column: z.string().min(1).max(300),
        role: z.enum(ROLES),
        factor: z.string().trim().max(40).optional(),
      }),
    )
    .max(50),
  analysisTechniqueNodeId: z.string().min(1).max(100).nullish(),
  alpha: z.number().min(0.001).max(0.2).optional(),
  factors: z.number().int().min(1).max(10).optional(),
  powerTest: z.enum(POWER_TEST_VALUES).optional(),
  effectSize: z.number().finite().min(0.01).max(5).optional(),
  targetPower: z.number().finite().min(0.5).max(0.999).optional(),
  conversational: conversationalSchema.optional(),
});

const statisticSchema = z.object({
  id: z.string().max(160).optional(),
  label: z.string().trim().min(1).max(300),
  value: z.union([z.number().finite(), z.string().max(2000), z.null()]),
  method: z.string().max(300).optional(),
});

const tableSchema = z.object({
  id: z.string().max(160).optional(),
  title: z.string().trim().min(1).max(300),
  columns: z.array(z.string().max(300)).max(100),
  rows: z
    .array(z.array(z.union([z.number().finite(), z.string().max(2000), z.null()])).max(100))
    .max(2000),
});

const resultPayloadSchema = z.object({
  summary: z.string().trim().min(1).max(4000),
  statistics: z.array(statisticSchema).max(200).default([]),
  tables: z.array(tableSchema).max(30).default([]),
  warnings: z.array(z.string().max(1000)).max(50).default([]),
});

const assumptionSchema = z.object({
  id: z.string().max(160).optional(),
  label: z.string().trim().min(1).max(300),
  passed: z.boolean().nullable(),
  detail: z.string().max(2000).default(''),
  statistic: z.number().finite().nullable().optional(),
  pValue: z.number().finite().nullable().optional(),
});

const artifactSchema = z.object({
  id: z.string().max(160).optional(),
  name: z.string().trim().min(1).max(200),
  kind: z.enum(['table', 'plot', 'text', 'file']),
  mime: z.string().max(160).optional(),
  content: z.string().max(ANALYSIS_ARTIFACT_CONTENT_MAX),
});

const importInputSchema = z.object({
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  title: z.string().max(ANALYSIS_TITLE_MAX).optional(),
  technique: z.string().trim().min(1).max(100).default('external-analysis'),
  family: z.string().trim().min(1).max(100).optional(),
  tool: z.enum(['R', 'SPSS', 'Stata', 'Python', 'other']),
  parameters: z.record(z.string(), z.unknown()).optional(),
  result: resultPayloadSchema,
  assumptions: z.array(assumptionSchema).max(50).default([]),
  script: z.string().max(ANALYSIS_SCRIPT_MAX).optional(),
  artifacts: z.array(artifactSchema).max(20).default([]),
});

interface AnalysisRow {
  id: string;
  projectId: string;
  userId: string;
  datasetId: string;
  datasetVersionNumber: number;
  dataSha256: string;
  title: string;
  technique: string;
  family: string;
  source: AnalysisSource;
  tool: AnalysisTool;
  parameters: string;
  result: string;
  assumptions: string;
  script: string | null;
  scriptVersion: string | null;
  artifacts: string;
  createdAt: string;
  createdBy: string;
}

function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new AnalysisError(400, 'invalid', message);
  }
  return result.data;
}

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function toSummary(row: AnalysisRow): AnalysisResultSummary {
  return {
    id: row.id,
    projectId: row.projectId,
    datasetId: row.datasetId,
    datasetVersionNumber: row.datasetVersionNumber,
    dataSha256: row.dataSha256,
    title: row.title,
    technique: row.technique,
    family: row.family,
    source: row.source,
    tool: row.tool,
    parameters: parseJson<Record<string, unknown>>(row.parameters, {}),
    result: parseJson<AnalysisResultPayload>(row.result, {
      summary: '',
      statistics: [],
      tables: [],
      warnings: [],
    }),
    assumptions: parseJson<AssumptionCheck[]>(row.assumptions, []),
    scriptVersion: row.scriptVersion,
    artifacts: parseJson<AnalysisArtifact[]>(row.artifacts, []),
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}

function toResult(row: AnalysisRow): AnalysisResult {
  return { ...toSummary(row), script: row.script };
}

function isNumericText(value: string | undefined): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim();
  if (trimmed === '') return false;
  return Number.isFinite(Number(trimmed));
}

export function groupedTestCounts(
  technique: QuantitativeTechnique,
  version: DatasetVersionDetail,
  columns: ReadonlyArray<{ column: string; role: AnalysisColumnRole }>,
): Record<string, number> | undefined {
  if (technique === 'paired-t' || technique === 'wilcoxon' || technique === 'descriptives' || technique === 'cronbach-alpha') {
    return undefined;
  }
  if (
    technique === 'pearson' ||
    technique === 'spearman' ||
    technique === 'chi-square' ||
    technique === 'linear-regression' ||
    technique === 'logistic-regression' ||
    technique === 'ordinal-regression' ||
    technique === 'moderation' ||
    technique === 'mediation' ||
    technique === 'efa' ||
    technique === 'cfa' ||
    technique === 'sem' ||
    technique === 'power'
  ) {
    return undefined;
  }
  const groupColumn = columns.find((c) => c.role === 'group')?.column;
  const outcomeColumn = columns.find((c) => c.role === 'outcome')?.column;
  if (!groupColumn) return undefined;
  const counts: Record<string, number> = {};
  for (const row of version.table.rows) {
    const group = (row[groupColumn] ?? '').trim();
    if (group === '') continue;
    if (outcomeColumn && !isNumericText(row[outcomeColumn])) continue;
    counts[group] = (counts[group] ?? 0) + 1;
  }
  return counts;
}

export function columnValueSummary(
  version: DatasetVersionDetail,
  columns: ReadonlyArray<{ column: string; role: AnalysisColumnRole }>,
): Record<string, { distinct: number }> | undefined {
  if (columns.length === 0) return undefined;
  const out: Record<string, { distinct: number }> = {};
  for (const { column } of columns) {
    const distinct = new Set<string>();
    for (const row of version.table.rows) {
      const value = (row[column] ?? '').trim();
      if (value !== '') distinct.add(value);
    }
    out[column] = { distinct: distinct.size };
  }
  return out;
}

function normalizeResult(raw: z.output<typeof resultPayloadSchema>): AnalysisResultPayload {
  return {
    summary: raw.summary,
    statistics: raw.statistics.map((s, idx) => ({
      id: s.id ?? `stat_${idx + 1}`,
      label: s.label,
      value: s.value,
      ...(s.method ? { method: s.method } : {}),
    })),
    tables: raw.tables.map((t, idx) => ({
      id: t.id ?? `table_${idx + 1}`,
      title: t.title,
      columns: t.columns,
      rows: t.rows,
    })),
    warnings: raw.warnings,
  };
}

function normalizeAssumptions(raw: z.output<typeof assumptionSchema>[]): AssumptionCheck[] {
  return raw.map((a, idx) => ({
    id: a.id ?? `assumption_${idx + 1}`,
    label: a.label,
    passed: a.passed,
    detail: a.detail,
    ...(a.statistic !== undefined ? { statistic: a.statistic } : {}),
    ...(a.pValue !== undefined ? { pValue: a.pValue } : {}),
  }));
}

function normalizeArtifacts(raw: z.output<typeof artifactSchema>[]): AnalysisArtifact[] {
  return raw.map((a, idx) => ({
    id: a.id ?? `artifact_${idx + 1}`,
    name: a.name,
    kind: a.kind,
    mime: a.mime ?? null,
    content: a.content,
  }));
}

export interface AnalysisStoreOptions {
  readonly now?: () => string;
  readonly runner?: AnalysisRunner;
}

export function createAnalysisStore(
  sql: Sql,
  datasets: DatasetStore,
  options: AnalysisStoreOptions = {},
) {
  const now = options.now ?? (() => new Date().toISOString());
  const runner = options.runner ?? unavailableAnalysisRunner();

  async function loadCanvas(ownerId: string, projectId: string): Promise<Canvas> {
    const row = await sql.first<{ canvas: string }>(
      'SELECT canvas FROM project WHERE id = ? AND userId = ?',
      projectId,
      ownerId,
    );
    if (!row) throw new AnalysisError(404, 'not-found', 'Project not found');
    return parseJson<Canvas>(row.canvas, {
      id: projectId,
      schemaVersion: 3,
      title: '',
      nodes: [],
      edges: [],
      updatedAt: '',
    });
  }

  async function getRow(ownerId: string, projectId: string, id: string): Promise<AnalysisRow> {
    if (!ID_RE.test(id)) throw new AnalysisError(404, 'not-found', 'Analysis result not found');
    const row = await sql.first<AnalysisRow>(
      'SELECT * FROM analysis_result WHERE id = ? AND projectId = ? AND userId = ?',
      id,
      projectId,
      ownerId,
    );
    if (!row) throw new AnalysisError(404, 'not-found', 'Analysis result not found');
    return row;
  }

  async function list(
    ownerId: string,
    projectId: string,
    filter: { datasetId?: string; versionNumber?: number } = {},
  ): Promise<AnalysisResultSummary[]> {
    await loadCanvas(ownerId, projectId);
    const clauses = ['projectId = ?', 'userId = ?'];
    const args: Array<string | number> = [projectId, ownerId];
    if (filter.datasetId) {
      clauses.push('datasetId = ?');
      args.push(filter.datasetId);
    }
    if (filter.versionNumber !== undefined) {
      clauses.push('datasetVersionNumber = ?');
      args.push(filter.versionNumber);
    }
    const rows = await sql.all<AnalysisRow>(
      `SELECT * FROM analysis_result WHERE ${clauses.join(' AND ')} ORDER BY createdAt DESC, id DESC`,
      ...args,
    );
    return rows.map(toSummary);
  }

  async function get(ownerId: string, projectId: string, id: string): Promise<AnalysisResult> {
    return toResult(await getRow(ownerId, projectId, id));
  }

  async function resolveDatasetVersion(
    ownerId: string,
    projectId: string,
    datasetId: string,
    requestedVersion: number | undefined,
  ): Promise<{ dataset: Awaited<ReturnType<DatasetStore['get']>>; version: DatasetVersionDetail }> {
    if (!ID_RE.test(datasetId)) throw new AnalysisError(404, 'not-found', 'Dataset not found');
    let dataset: Awaited<ReturnType<DatasetStore['get']>>;
    try {
      dataset = await datasets.get(ownerId, projectId, datasetId);
    } catch {
      throw new AnalysisError(404, 'not-found', 'Dataset not found');
    }
    const number = requestedVersion ?? dataset.latestVersion ?? dataset.versions[dataset.versions.length - 1]?.versionNumber;
    if (!number) throw new AnalysisError(400, 'invalid', 'Upload a dataset version before analysing it.');
    let version: DatasetVersionDetail;
    try {
      version = await datasets.getVersion(ownerId, projectId, datasetId, number);
    } catch {
      throw new AnalysisError(404, 'not-found', 'Dataset version not found');
    }
    return { dataset, version };
  }

  async function insertResult(
    ownerId: string,
    projectId: string,
    actorId: string,
    input: {
      datasetId: string;
      version: DatasetVersionDetail;
      title: string;
      technique: string;
      family: string;
      source: AnalysisSource;
      tool: AnalysisTool;
      parameters: Record<string, unknown>;
      result: AnalysisResultPayload;
      assumptions: readonly AssumptionCheck[];
      script: string | null;
      scriptVersion: string | null;
      artifacts: readonly AnalysisArtifact[];
    },
  ): Promise<AnalysisResult> {
    const id = crypto.randomUUID();
    const at = now();
    await sql.run(
      `INSERT INTO analysis_result
        (id, projectId, userId, datasetId, datasetVersionNumber, dataSha256, title, technique,
         family, source, tool, parameters, result, assumptions, script, scriptVersion, artifacts,
         createdAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      ownerId,
      input.datasetId,
      input.version.versionNumber,
      input.version.dataSha256,
      input.title,
      input.technique,
      input.family,
      input.source,
      input.tool,
      JSON.stringify(input.parameters),
      JSON.stringify(input.result),
      JSON.stringify(input.assumptions),
      input.script,
      input.scriptVersion,
      JSON.stringify(input.artifacts),
      at,
      actorId,
    );
    return get(ownerId, projectId, id);
  }

  async function runNative(
    ownerId: string,
    projectId: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<AnalysisResult> {
    const input = parseInput(runInputSchema, rawInput);
    if (!isQuantitativeTechnique(input.technique)) {
      throw new AnalysisError(400, 'invalid', `Unknown analysis technique "${input.technique}".`);
    }
    const technique: QuantitativeTechnique = input.technique;
    const canvas = await loadCanvas(ownerId, projectId);
    const { dataset, version } = await resolveDatasetVersion(
      ownerId,
      projectId,
      input.datasetId,
      input.versionNumber,
    );
    const columnsInput = input.columns.map((c) => ({
      column: c.column,
      role: c.role as AnalysisColumnRole,
      ...(c.factor ? { factor: c.factor } : {}),
    }));
    const groupCounts = groupedTestCounts(technique, version, columnsInput);
    const columnSummary = columnValueSummary(version, columnsInput);
    const runOptions = {
      alpha: input.alpha ?? 0.05,
      ...(input.factors !== undefined ? { factors: input.factors } : {}),
      ...(input.powerTest !== undefined ? { powerTest: input.powerTest } : {}),
      ...(input.effectSize !== undefined ? { effectSize: input.effectSize } : {}),
      ...(input.targetPower !== undefined ? { targetPower: input.targetPower } : {}),
    };
    const gate: AnalysisGateResult = evaluateAnalysisGate({
      canvas,
      datasetKind: dataset.kind,
      datasetColumns: version.columns.map((c) => ({
        name: c.name,
        variableNodeId: c.variableNodeId,
        ordinal: c.ordinal,
        inferredType: c.inferredType,
      })),
      technique,
      columns: columnsInput,
      analysisTechniqueNodeId: input.analysisTechniqueNodeId ?? null,
      rowCount: version.table.rows.length,
      ...(groupCounts ? { groupCounts } : {}),
      ...(columnSummary ? { columnSummary } : {}),
      options: runOptions,
    });
    if (!gate.ok) {
      throw new AnalysisError(
        422,
        'gate-refused',
        gate.reasons.join(' '),
        gate.reasons,
        dataset.id,
        version.versionNumber,
      );
    }

    const alpha = input.alpha ?? 0.05;
    const title =
      (input.title ?? '').trim().slice(0, ANALYSIS_TITLE_MAX) ||
      `${ANALYSIS_TECHNIQUES[technique].label} — ${dataset.title} (v${version.versionNumber})`;
    const executionColumns = gate.columns.map((c) => ({
      name: c.column,
      role: c.role,
      measurementLevel: c.measurementLevel as MeasurementLevel,
      ...(c.factor ? { factor: c.factor } : {}),
    }));
    const names = executionColumns.map((c) => c.name);
    const rows = version.table.rows.map((row) => {
      const out: Record<string, string> = {};
      for (const name of names) out[name] = row[name] ?? '';
      return out;
    });
    const script = buildAnalysisScript(
      {
        projectId,
        datasetId: dataset.id,
        datasetVersionNumber: version.versionNumber,
        dataSha256: version.dataSha256,
        title,
      },
      {
        technique,
        columns: executionColumns,
        rows,
        options: runOptions,
      },
    );
    if (script.length > ANALYSIS_SCRIPT_MAX) {
      throw new AnalysisError(
        413,
        'too-large',
        'The selected columns and rows are too large to embed in an inspectable script. Exclude rows in a working copy or import the external result.',
      );
    }
    if (!runner.available) {
      throw new AnalysisError(
        503,
        'runner-unavailable',
        'Native Python compute is not available on this server. Import an external result or run the Node API server.',
      );
    }

    let parsed;
    try {
      parsed = await executeAnalysisScript(runner, script, technique);
    } catch (error) {
      if (error instanceof AnalysisError) throw error;
      if (error instanceof AnalysisRunnerError) {
        if (error.code === 'unavailable') {
          throw new AnalysisError(503, 'runner-unavailable', error.message);
        }
        throw new AnalysisError(422, 'runner-failed', error.message);
      }
      throw new AnalysisError(
        422,
        'runner-failed',
        error instanceof Error ? error.message : 'The Python analysis failed.',
      );
    }

    const parameters: Record<string, unknown> = {
      alpha,
      rowCount: version.table.rows.length,
      columns: gate.columns.map((c) => ({
        column: c.column,
        role: c.role,
        variableNodeId: c.variableNodeId,
        variableTitle: c.variableTitle,
        measurementLevel: c.measurementLevel,
        ...(c.factor ? { factor: c.factor } : {}),
      })),
      ...(runOptions.factors !== undefined ? { factors: runOptions.factors } : {}),
      ...(runOptions.powerTest !== undefined ? { powerTest: runOptions.powerTest } : {}),
      ...(runOptions.effectSize !== undefined ? { effectSize: runOptions.effectSize } : {}),
      ...(runOptions.targetPower !== undefined ? { targetPower: runOptions.targetPower } : {}),
      approachNodeIds: [...gate.approachNodeIds],
      paradigms: [...gate.paradigms],
      ...(input.analysisTechniqueNodeId ? { analysisTechniqueNodeId: input.analysisTechniqueNodeId } : {}),
      ...(groupCounts ? { groupCounts } : {}),
      ...(input.conversational
        ? {
            conversational: {
              query: input.conversational.query,
              ...(input.conversational.rationale ? { rationale: input.conversational.rationale } : {}),
              ...(input.conversational.cautions ? { cautions: input.conversational.cautions } : {}),
            },
          }
        : {}),
      embeddedRows: rows.length,
    };
    return insertResult(ownerId, projectId, actorId, {
      datasetId: dataset.id,
      version,
      title,
      technique,
      family: gate.spec.family,
      source: 'native',
      tool: 'python-phase1',
      parameters,
      result: parsed.result,
      assumptions: parsed.assumptions,
      script,
      scriptVersion: PHASE1_SCRIPT_VERSION,
      artifacts: [],
    });
  }

  async function importExternal(
    ownerId: string,
    projectId: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<AnalysisResult> {
    const input = parseInput(importInputSchema, rawInput);
    await loadCanvas(ownerId, projectId);
    const { dataset, version } = await resolveDatasetVersion(
      ownerId,
      projectId,
      input.datasetId,
      input.versionNumber,
    );
    const family =
      input.family ??
      (isQuantitativeTechnique(input.technique) ? ANALYSIS_TECHNIQUES[input.technique].family : 'external');
    const title =
      (input.title ?? '').trim().slice(0, ANALYSIS_TITLE_MAX) ||
      `${input.technique} (${input.tool}) — ${dataset.title} (v${version.versionNumber})`;
    let parameters: Record<string, unknown> = {
      imported: true,
      ...(input.parameters ?? {}),
    };
    if (JSON.stringify(parameters).length > 200_000) {
      throw new AnalysisError(400, 'invalid', 'Imported parameters are too large.');
    }
    parameters = {
      ...parameters,
      tool: input.tool,
      datasetVersionNumber: version.versionNumber,
    };
    const artifacts = normalizeArtifacts(input.artifacts);
    return insertResult(ownerId, projectId, actorId, {
      datasetId: dataset.id,
      version,
      title,
      technique: input.technique,
      family,
      source: 'external',
      tool: input.tool,
      parameters,
      result: normalizeResult(input.result),
      assumptions: normalizeAssumptions(input.assumptions),
      script: input.script ? input.script : null,
      scriptVersion: null,
      artifacts,
    });
  }

  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [stmt('DELETE FROM analysis_result WHERE projectId = ?', projectId)];
  }

  return {
    list,
    get,
    runNative,
    importExternal,
    removeProjectStatements,
  };
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>;
