/**
 * Deterministic data-quality checks for uploaded datasets (§3c).
 *
 * Every flag is a finding for the researcher to dispose of; nothing here
 * deletes, imputes or alters a value. The checks are pure functions over the
 * parsed table, the project's canvas (instrument items, mapped variables,
 * sample and analysis-technique cards), and the column mapping.
 */

import { orient } from '../data/model';
import type { Canvas, Node } from '../data/types';
import type { DatasetTable } from './dataset-parse';

export type QualityFlagCode =
  | 'missing-value'
  | 'duplicate-row'
  | 'duplicate-id'
  | 'invalid-value'
  | 'out-of-range'
  | 'zero-variance'
  | 'outlier'
  | 'insufficient-sample-size';

export type QualityFlagSeverity = 'error' | 'warning' | 'info';

export type QualityFlagDisposition = 'pending' | 'ignore' | 'exclude' | 'transform';

export interface QualityFlagDraft {
  readonly code: QualityFlagCode;
  readonly severity: QualityFlagSeverity;
  readonly columnName: string | null;
  /** Zero-based data-row index (header excluded), or null for column/table flags. */
  readonly rowIndex: number | null;
  readonly value: string | null;
  readonly message: string;
  readonly fingerprint: string;
}

export interface QualityContext {
  readonly instrumentNodeId: string;
  readonly variableByColumn: ReadonlyMap<string, string | null>;
}

const MISSING_TOKENS = new Set(['', 'na', 'n/a', 'null', 'nan', 'none', 'missing', '.']);

const NUMERIC_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function isMissing(value: string | undefined): boolean {
  return value === undefined || MISSING_TOKENS.has(value.trim().toLowerCase());
}

function parseNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!NUMERIC_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Stable, deterministic hash for a flag's value component (FNV-1a). */
function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function flagFingerprint(flag: {
  code: string;
  columnName: string | null;
  rowIndex: number | null;
  value: string | null;
}): string {
  return `${flag.code}|${flag.columnName ?? ''}|${flag.rowIndex ?? ''}|${hashText(flag.value ?? '')}`;
}

function makeFlag(
  code: QualityFlagCode,
  severity: QualityFlagSeverity,
  columnName: string | null,
  rowIndex: number | null,
  value: string | null,
  message: string,
): QualityFlagDraft {
  const base = { code, columnName, rowIndex, value };
  return { ...base, severity, message, fingerprint: flagFingerprint(base) };
}

/** Infer a column's storage type from its non-missing values. */
export function inferColumnType(
  table: DatasetTable,
  column: string,
): 'numeric' | 'text' | 'empty' {
  let seen = 0;
  let numeric = 0;
  for (const row of table.rows) {
    const value = row[column];
    if (isMissing(value)) continue;
    seen += 1;
    if (parseNumber(value) !== null) numeric += 1;
  }
  if (seen === 0) return 'empty';
  return numeric === seen ? 'numeric' : 'text';
}

function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

function quartiles(values: readonly number[]): { q1: number; q3: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const lower = sorted.slice(0, mid);
  const upper = sorted.length % 2 === 0 ? sorted.slice(mid) : sorted.slice(mid + 1);
  return {
    q1: median(lower.length ? lower : sorted),
    q3: median(upper.length ? upper : sorted),
  };
}

interface ValidationSpec {
  readonly requireNumeric: boolean;
  readonly min: number | null;
  readonly max: number | null;
  readonly maxLength: number | null;
  readonly allowedOptions: ReadonlySet<string> | null;
  readonly allowNumericScale: boolean;
  readonly binary: boolean;
}

interface VariableInfo {
  readonly variableNodeId: string;
  readonly measurementLevel: string | undefined;
  readonly rules: ValidationSpec[];
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Collect instrument-item validation rules for variables measured by the
 * dataset's collecting instrument, then attach them to columns via mapping.
 */
function collectVariableRules(
  canvas: Canvas,
  instrumentNodeId: string,
): Map<string, VariableInfo> {
  const byId = new Map<string, Node>(canvas.nodes.map((n) => [n.id, n]));
  const typeOf = (id: string) => byId.get(id)?.type;
  const instrument = byId.get(instrumentNodeId);
  if (!instrument || instrument.type !== 'instrument') return new Map();

  const itemIds = new Set<string>();
  for (const edge of canvas.edges) {
    const o = orient(edge, typeOf);
    if (!o) continue;
    if (edge.relationType === 'contains-item' && o.subject === instrumentNodeId && typeOf(o.object) === 'instrument-item') {
      itemIds.add(o.object);
    }
  }

  const rulesByVariable = new Map<string, ValidationSpec[]>();
  for (const edge of canvas.edges) {
    const o = orient(edge, typeOf);
    if (!o) continue;
    if (edge.relationType !== 'measures') continue;
    if (!itemIds.has(o.subject) || typeOf(o.object) !== 'variable') continue;
    const item = byId.get(o.subject);
    const variable = byId.get(o.object);
    if (!item || !variable) continue;
    const responseFormat = readString(item.fields.responseFormat);
    const scalePointsRaw = readString(item.fields.scalePoints);
    const scalePoints = scalePointsRaw && /^\d+$/.test(scalePointsRaw) ? Number(scalePointsRaw) : undefined;
    const options = Array.isArray(item.fields.options)
      ? item.fields.options.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
      : [];
    const validationMin = readNumber(item.fields.validationMin);
    const validationMax = readNumber(item.fields.validationMax);
    const maxLength = readNumber(item.fields.maxLength) ?? null;
    const scaleFormat = responseFormat === 'likert' || responseFormat === 'observation-rating';
    const binary = responseFormat === 'binary';
    const allowNumericScale = scaleFormat || responseFormat === 'numeric';
    const implicitMin = scaleFormat && scalePoints ? 1 : null;
    const implicitMax = scaleFormat && scalePoints ? scalePoints : null;
    const min = validationMin ?? implicitMin;
    const max = validationMax ?? implicitMax;
    const allowedList = options.map((o) => o.trim().toLowerCase());
    if (binary && allowedList.length === 0) allowedList.push('yes', 'no', 'true', 'false', '1', '0');
    const spec: ValidationSpec = {
      requireNumeric: responseFormat === 'numeric' || (allowNumericScale && allowedList.length === 0),
      min,
      max,
      maxLength,
      allowedOptions: allowedList.length > 0 ? new Set(allowedList) : null,
      allowNumericScale,
      binary,
    };
    const list = rulesByVariable.get(o.object) ?? [];
    list.push(spec);
    rulesByVariable.set(o.object, list);
  }

  const out = new Map<string, VariableInfo>();
  for (const [variableNodeId, rules] of rulesByVariable) {
    const variable = byId.get(variableNodeId);
    out.set(variableNodeId, {
      variableNodeId,
      measurementLevel: readString(variable?.fields.measurementLevel),
      rules,
    });
  }
  return out;
}

function mergeRules(rules: readonly ValidationSpec[]): {
  requireNumeric: boolean;
  min: number | null;
  max: number | null;
  maxLength: number | null;
  allowedOptions: Set<string> | null;
  allowNumericScale: boolean;
  binary: boolean;
} {
  let requireNumeric = false;
  let min: number | null = null;
  let max: number | null = null;
  let maxLength: number | null = null;
  let allowNumericScale = false;
  let binary = false;
  let allowed: Set<string> | null = null;
  for (const rule of rules) {
    requireNumeric ||= rule.requireNumeric;
    allowNumericScale ||= rule.allowNumericScale;
    binary ||= rule.binary;
    if (rule.min !== null) min = min === null ? rule.min : Math.max(min, rule.min);
    if (rule.max !== null) max = max === null ? rule.max : Math.min(max, rule.max);
    if (rule.maxLength !== null) maxLength = maxLength === null ? rule.maxLength : Math.min(maxLength, rule.maxLength);
    if (rule.allowedOptions) {
      if (!allowed) allowed = new Set<string>();
      for (const o of rule.allowedOptions) allowed.add(o);
    }
  }
  return { requireNumeric, min, max, maxLength, allowedOptions: allowed, allowNumericScale, binary };
}

function cellRuleIssue(
  value: string,
  spec: ReturnType<typeof mergeRules>,
  measurementLevel: string | undefined,
): { code: QualityFlagCode; message: string } | null {
  const trimmed = value.trim();
  const numeric = parseNumber(value);
  const levelRequiresNumber = measurementLevel === 'interval' || measurementLevel === 'ratio';
  const inRange = (n: number) => (spec.min === null || n >= spec.min) && (spec.max === null || n <= spec.max);

  if (spec.allowedOptions) {
    const labelMatch = spec.allowedOptions.has(trimmed.toLowerCase());
    if (!labelMatch) {
      if (spec.allowNumericScale && numeric !== null) {
        if (spec.min !== null || spec.max !== null) {
          if (!inRange(numeric)) {
            return {
              code: 'out-of-range',
              message: `Value "${trimmed}" is outside the allowed range ${spec.min ?? '−∞'}–${spec.max ?? '∞'}.`,
            };
          }
        }
        // numeric scale value accepted
      } else {
        return {
          code: 'invalid-value',
          message: `Value "${trimmed}" is not one of the allowed responses.`,
        };
      }
    }
  } else if (spec.requireNumeric || levelRequiresNumber) {
    if (numeric === null) {
      return { code: 'invalid-value', message: `Value "${trimmed}" is not a valid number.` };
    }
  }

  if (numeric !== null && (spec.min !== null || spec.max !== null)) {
    if (!inRange(numeric)) {
      return {
        code: 'out-of-range',
        message: `Value ${trimmed} is outside the allowed range ${spec.min ?? '−∞'}–${spec.max ?? '∞'}.`,
      };
    }
  }
  if (spec.maxLength !== null && value.length > spec.maxLength) {
    return {
      code: 'out-of-range',
      message: `Value has ${value.length} characters, above the maximum of ${spec.maxLength}.`,
    };
  }
  return null;
}

function isIdLikeColumn(column: string): boolean {
  return /^(id|.*[_-]id|participant(_id)?|respondent(_id)?|subject(_id)?|case(_id)?)$/i.test(column.trim());
}

const TECHNIQUE_MIN_ROWS: Record<string, number> = {
  'parametric-comparison': 30,
  'non-parametric-comparison': 15,
  'correlation-pearson': 10,
  'correlation-spearman': 10,
  regression: 20,
  anova: 30,
  'chi-square': 20,
};

/** Deterministic quality report for `table` under `context` and `canvas`. */
export function computeQualityFlags(
  table: DatasetTable,
  canvas: Canvas,
  context: QualityContext,
): QualityFlagDraft[] {
  const flags: QualityFlagDraft[] = [];
  const columns = table.columns;
  const rows = table.rows;
  const variableRules = collectVariableRules(canvas, context.instrumentNodeId);

  const nonMissingByColumn = new Map<string, string[]>();
  for (const column of columns) {
    const values: string[] = [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const raw = rows[rowIndex]![column] ?? '';
      if (isMissing(raw)) {
        flags.push(
          makeFlag(
            'missing-value',
            'warning',
            column,
            rowIndex,
            raw,
            `Missing value in "${column}" at row ${rowIndex + 1}.`,
          ),
        );
        continue;
      }
      values.push(raw.trim());
      const variableNodeId = context.variableByColumn.get(column) ?? null;
      const info = variableNodeId ? variableRules.get(variableNodeId) : undefined;
      if (info && info.rules.length > 0) {
        const merged = mergeRules(info.rules);
        const issue = cellRuleIssue(raw, merged, info.measurementLevel);
        if (issue) {
          flags.push(
            makeFlag(
              issue.code,
              'error',
              column,
              rowIndex,
              raw,
              `${issue.message} (column "${column}", row ${rowIndex + 1}).`,
            ),
          );
        }
      }
    }
    nonMissingByColumn.set(column, values);
  }

  // Mostly-numeric unmapped columns still flag stray non-numeric values.
  for (const column of columns) {
    if (context.variableByColumn.get(column)) continue;
    const values = nonMissingByColumn.get(column) ?? [];
    if (values.length < 2) continue;
    const numericCount = values.filter((v) => parseNumber(v) !== null).length;
    if (numericCount >= Math.ceil(values.length * 0.8) && numericCount < values.length) {
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        const raw = rows[rowIndex]![column] ?? '';
        if (isMissing(raw) || parseNumber(raw) !== null) continue;
        flags.push(
          makeFlag(
            'invalid-value',
            'error',
            column,
            rowIndex,
            raw,
            `Value "${raw.trim()}" is not numeric in the mostly-numeric column "${column}" (row ${rowIndex + 1}).`,
          ),
        );
      }
    }
  }

  // Duplicate complete rows.
  const rowGroups = new Map<string, number[]>();
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const key = JSON.stringify(columns.map((c) => (rows[rowIndex]![c] ?? '').trim()));
    const group = rowGroups.get(key) ?? [];
    group.push(rowIndex);
    rowGroups.set(key, group);
  }
  for (const group of rowGroups.values()) {
    if (group.length < 2) continue;
    const firstRow = group[0]! + 1;
    for (const rowIndex of group) {
      flags.push(
        makeFlag(
          'duplicate-row',
          'warning',
          null,
          rowIndex,
          rows[rowIndex]![columns[0] ?? ''] ?? '',
          `Row ${rowIndex + 1} duplicates row ${firstRow} (identical values across all columns).`,
        ),
      );
    }
  }

  // Duplicate values in ID-like columns.
  for (const column of columns) {
    if (!isIdLikeColumn(column)) continue;
    const groups = new Map<string, number[]>();
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const raw = rows[rowIndex]![column] ?? '';
      if (isMissing(raw)) continue;
      const key = raw.trim();
      const group = groups.get(key) ?? [];
      group.push(rowIndex);
      groups.set(key, group);
    }
    for (const [value, group] of groups) {
      if (group.length < 2) continue;
      for (const rowIndex of group) {
        flags.push(
          makeFlag(
            'duplicate-id',
            'error',
            column,
            rowIndex,
            value,
            `Duplicate ${column} value "${value}" at row ${rowIndex + 1}.`,
          ),
        );
      }
    }
  }

  // Zero-variance columns.
  for (const column of columns) {
    const values = nonMissingByColumn.get(column) ?? [];
    if (values.length < 2) continue;
    const distinct = new Set(values);
    if (distinct.size === 1) {
      flags.push(
        makeFlag(
          'zero-variance',
          'warning',
          column,
          null,
          values[0]!,
          `Column "${column}" has the same value ("${values[0]!}") in every non-missing row.`,
        ),
      );
    }
  }

  // Potential outliers (1.5 × IQR fence) in numeric columns.
  for (const column of columns) {
    const numericValues: Array<{ rowIndex: number; value: number; raw: string }> = [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const raw = rows[rowIndex]![column] ?? '';
      const parsed = parseNumber(raw);
      if (parsed !== null) numericValues.push({ rowIndex, value: parsed, raw: raw.trim() });
    }
    if (numericValues.length < 4) continue;
    const { q1, q3 } = quartiles(numericValues.map((v) => v.value));
    const iqr = q3 - q1;
    const lower = q1 - 1.5 * iqr;
    const upper = q3 + 1.5 * iqr;
    for (const cell of numericValues) {
      if (cell.value < lower || cell.value > upper) {
        flags.push(
          makeFlag(
            'outlier',
            'warning',
            column,
            cell.rowIndex,
            cell.raw,
            `Potential outlier ${cell.raw} in "${column}" at row ${cell.rowIndex + 1} (IQR fence ${lower}–${upper}).`,
          ),
        );
      }
    }
  }

  // Insufficient sample size relative to sample target / analysis-technique cards.
  if (rows.length > 0) {
    const sampleTargets: number[] = [];
    for (const node of canvas.nodes) {
      if (node.type !== 'sample') continue;
      const target = readString(node.fields.targetSize);
      if (target) {
        const match = /(\d[\d,]*)/.exec(target);
        const parsed = match ? Number(match[1]!.replace(/,/g, '')) : NaN;
        if (Number.isFinite(parsed) && parsed > 0) sampleTargets.push(parsed);
      }
      const powerTarget = typeof node.fields.powerTarget === 'number'
        ? node.fields.powerTarget
        : typeof node.fields.calculatedSampleSize === 'number'
          ? node.fields.calculatedSampleSize
          : null;
      if (powerTarget && Number.isFinite(powerTarget) && powerTarget > 0) {
        sampleTargets.push(Math.ceil(powerTarget));
      }
    }
    const maxTarget = sampleTargets.length > 0 ? Math.max(...sampleTargets) : null;
    if (maxTarget !== null && rows.length < maxTarget) {
      flags.push(
        makeFlag(
          'insufficient-sample-size',
          'warning',
          null,
          null,
          `sample:${maxTarget}`,
          `Dataset has ${rows.length} rows, below the sample target of ${maxTarget}.`,
        ),
      );
    }
    const families = new Set<string>();
    for (const node of canvas.nodes) {
      if (node.type !== 'analysis-technique') continue;
      const family = readString(node.fields.family);
      if (family) families.add(family);
    }
    for (const family of [...families].sort()) {
      const minimum = TECHNIQUE_MIN_ROWS[family];
      if (minimum !== undefined && rows.length < minimum) {
        flags.push(
          makeFlag(
            'insufficient-sample-size',
            'warning',
            null,
            null,
            `technique:${family}`,
            `Dataset has ${rows.length} rows; the ${family} analysis technique needs at least ${minimum} observations.`,
          ),
        );
      }
    }
  }

  // Deterministic ordering: row-level flags by row/column, then table-level flags.
  flags.sort((a, b) => {
    const ar = a.rowIndex ?? Number.MAX_SAFE_INTEGER;
    const br = b.rowIndex ?? Number.MAX_SAFE_INTEGER;
    if (ar !== br) return ar - br;
    const ac = (a.columnName ?? '').localeCompare(b.columnName ?? '');
    if (ac !== 0) return ac;
    const cc = a.code.localeCompare(b.code);
    if (cc !== 0) return cc;
    return (a.value ?? '').localeCompare(b.value ?? '');
  });
  return flags;
}
