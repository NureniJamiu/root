/**
 * Data workspace storage: immutable uploaded datasets, versioned working
 * copies, column-to-variable mappings, and researcher dispositions for the
 * deterministic data-quality report.
 *
 * The raw upload is written once to a project blob and never changed. Every
 * derived working copy is a new numbered version with its own blob, a SHA-256
 * hash of its table, and an explicit transformation log. Quality flags are
 * recomputed deterministically from the version table, current column mapping,
 * canvas instrument rules and sample/analysis cards; only researcher
 * dispositions are persisted, keyed by deterministic flag ids.
 */

import { z } from 'zod';

import type { Canvas } from '../data/types';
import { blobKeys } from './blob-store';
import type { BlobStore } from './blob-store';
import { computeQualityFlags, inferColumnType } from './data-quality';
import type {
  QualityFlagCode,
  QualityFlagDisposition,
  QualityFlagSeverity,
} from './data-quality';
import {
  DATASET_FILE_NAME_MAX,
  DATASET_MAX_BYTES,
  DATASET_TITLE_MAX,
  DatasetParseError,
  TIMED_TRANSCRIPT_COLUMNS,
  deserializeTable,
  detectDatasetFormat,
  parseDatasetFile,
  serializeTable,
  timedTranscriptTable,
} from './dataset-parse';
import type {
  DatasetFileFormat,
  DatasetKind,
  DatasetTable,
  TimedTranscriptSegment,
} from './dataset-parse';
import { stmt } from './sql';
export type { DatasetKind } from './dataset-parse';
import type { Sql, SqlStatement, SqlValue } from './sql';

export const DATASET_DESCRIPTION_MAX = 2000;
export const DATASET_VERSION_LABEL_MAX = 200;

export class DatasetError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413,
    readonly code: 'invalid' | 'not-found' | 'conflict' | 'too-large',
    message: string,
  ) {
    super(message);
    this.name = 'DatasetError';
  }
}

export interface DataSetSummary {
  id: string;
  projectId: string;
  title: string;
  description: string;
  kind: DatasetKind;
  sourceFormat: DatasetFileFormat;
  sourceFileName: string;
  sourceMime: string;
  sourceByteSize: number;
  sourceSha256: string;
  sourceBlobKey: string;
  instrumentNodeId: string;
  objectiveNodeIds: string[];
  latestVersion: number | null;
  rowCount: number | null;
  columnCount: number | null;
  mappedColumnCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetColumn {
  name: string;
  ordinal: number;
  variableNodeId: string | null;
  inferredType: 'numeric' | 'text' | 'empty';
}

export interface TransformationEntry {
  readonly type: string;
  readonly at: string;
  readonly by: string;
  readonly [key: string]: unknown;
}

export interface DatasetVersionSummary {
  id: string;
  datasetId: string;
  projectId: string;
  versionNumber: number;
  parentVersionNumber: number | null;
  label: string;
  dataSha256: string;
  rowCount: number;
  columnCount: number;
  transformationLog: TransformationEntry[];
  createdAt: string;
  createdBy: string;
}

export interface DatasetFlag {
  id: string;
  code: QualityFlagCode;
  severity: QualityFlagSeverity;
  columnName: string | null;
  rowIndex: number | null;
  value: string | null;
  message: string;
  fingerprint: string;
  disposition: QualityFlagDisposition;
  note: string | null;
  resolvedVersionNumber: number | null;
  disposedAt: string | null;
  disposedBy: string | null;
}

export interface DatasetVersionDetail extends DatasetVersionSummary {
  table: DatasetTable;
  columns: DatasetColumn[];
  flags: DatasetFlag[];
}

export interface DatasetDetail extends DataSetSummary {
  columns: DatasetColumn[];
  versions: DatasetVersionSummary[];
}

export type DeriveOperation =
  | { type: 'exclude-rows'; rowIndexes: number[] }
  | { type: 'transform-cell'; rowIndex: number; column: string; value: string };

export interface CreateDatasetInput {
  title: string;
  description?: string;
  fileName: string;
  bytes: Uint8Array;
  instrumentNodeId: string;
  objectiveNodeIds: string[];
}

export interface DeriveVersionInput {
  baseVersion?: number;
  label?: string;
  operations: DeriveOperation[];
}

export interface CreateTranscriptVersionInput {
  /** Diarized segments with millisecond timestamps (validated on insert). */
  segments?: readonly TimedTranscriptSegment[];
  /** Or a pre-built timed transcript table (e.g. a parsed .srt/.vtt sidecar). */
  table?: DatasetTable;
  label?: string;
  /** Type plus feature-specific metadata stored in the version log. */
  log: { type: string; [key: string]: unknown };
}

export interface DisposeFlagInput {
  action: 'ignore' | 'exclude' | 'transform';
  value?: string;
  note?: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const deriveInputSchema = z.object({
  baseVersion: z.number().int().positive().optional(),
  label: z.string().max(DATASET_VERSION_LABEL_MAX).optional(),
  operations: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          type: z.literal('exclude-rows'),
          rowIndexes: z.array(z.number().int().min(0)).min(1).max(10000),
        }),
        z.object({
          type: z.literal('transform-cell'),
          rowIndex: z.number().int().min(0),
          column: z.string().min(1),
          value: z.string().max(10000),
        }),
      ]),
    )
    .min(1)
    .max(500),
});

const disposeInputSchema = z.object({
  action: z.enum(['ignore', 'exclude', 'transform']),
  value: z.string().max(10000).optional(),
  note: z.string().max(2000).optional(),
});

const columnsInputSchema = z.object({
  columns: z
    .array(
      z.object({
        name: z.string().min(1).max(300),
        variableNodeId: z.string().min(1).max(100).nullable(),
      }),
    )
    .min(1)
    .max(200),
});

function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new DatasetError(400, 'invalid', message);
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

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const encoder = new TextEncoder();

interface DataSetRow {
  id: string;
  projectId: string;
  userId: string;
  title: string;
  description: string;
  kind: DatasetKind;
  sourceFormat: DatasetFileFormat;
  sourceFileName: string;
  sourceMime: string;
  sourceByteSize: number;
  sourceSha256: string;
  sourceBlobKey: string;
  instrumentNodeId: string;
  objectiveNodeIds: string;
  createdAt: string;
  updatedAt: string;
  latestVersion: number | null;
  rowCount: number | null;
  columnCount: number | null;
  mappedColumnCount: number | null;
}

interface VersionRow {
  id: string;
  datasetId: string;
  projectId: string;
  versionNumber: number;
  parentVersionNumber: number | null;
  label: string;
  dataBlobKey: string;
  dataSha256: string;
  rowCount: number;
  columnCount: number;
  transformationLog: string;
  createdAt: string;
  createdBy: string;
}

interface ColumnRow {
  name: string;
  ordinal: number;
  variableNodeId: string | null;
}

interface FlagRow {
  id: string;
  datasetId: string;
  versionNumber: number;
  code: QualityFlagCode;
  severity: QualityFlagSeverity;
  columnName: string | null;
  rowIndex: number | null;
  value: string | null;
  message: string;
  fingerprint: string;
  disposition: QualityFlagDisposition;
  note: string | null;
  resolvedVersionNumber: number | null;
  disposedAt: string | null;
  disposedBy: string | null;
}

const DATASET_SELECT = `
  SELECT d.*,
    v.versionNumber AS latestVersion,
    v.rowCount AS rowCount,
    v.columnCount AS columnCount,
    (SELECT COUNT(*) FROM dataset_column c WHERE c.datasetId = d.id AND c.variableNodeId IS NOT NULL) AS mappedColumnCount
  FROM data_set d
  LEFT JOIN dataset_version v
    ON v.datasetId = d.id
   AND v.versionNumber = (SELECT MAX(versionNumber) FROM dataset_version WHERE datasetId = d.id)
`;

function mapDatasetRow(row: DataSetRow): DataSetSummary {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    description: row.description,
    kind: row.kind,
    sourceFormat: row.sourceFormat,
    sourceFileName: row.sourceFileName,
    sourceMime: row.sourceMime,
    sourceByteSize: row.sourceByteSize,
    sourceSha256: row.sourceSha256,
    sourceBlobKey: row.sourceBlobKey,
    instrumentNodeId: row.instrumentNodeId,
    objectiveNodeIds: parseJson<string[]>(row.objectiveNodeIds, []),
    latestVersion: row.latestVersion ?? null,
    rowCount: row.rowCount ?? null,
    columnCount: row.columnCount ?? null,
    mappedColumnCount: row.mappedColumnCount ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapVersionRow(row: VersionRow): DatasetVersionSummary {
  return {
    id: row.id,
    datasetId: row.datasetId,
    projectId: row.projectId,
    versionNumber: row.versionNumber,
    parentVersionNumber: row.parentVersionNumber ?? null,
    label: row.label,
    dataSha256: row.dataSha256,
    rowCount: row.rowCount,
    columnCount: row.columnCount,
    transformationLog: parseJson<TransformationEntry[]>(row.transformationLog, []),
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}

function sortFlags(flags: DatasetFlag[]): DatasetFlag[] {
  return flags.sort((a, b) => {
    const ar = a.rowIndex ?? Number.MAX_SAFE_INTEGER;
    const br = b.rowIndex ?? Number.MAX_SAFE_INTEGER;
    if (ar !== br) return ar - br;
    const ac = (a.columnName ?? '').localeCompare(b.columnName ?? '');
    if (ac !== 0) return ac;
    const cc = a.code.localeCompare(b.code);
    if (cc !== 0) return cc;
    return (a.value ?? '').localeCompare(b.value ?? '');
  });
}

function applyOperations(
  table: DatasetTable,
  operations: readonly DeriveOperation[],
  emit: (entry: Partial<TransformationEntry> & { type: string }) => void,
): DatasetTable {
  let columns = [...table.columns];
  let rows = table.rows.map((row) => ({ ...row }));

  for (const operation of operations) {
    if (operation.type === 'exclude-rows') {
      const unique = [...new Set(operation.rowIndexes)].sort((a, b) => a - b);
      for (const index of unique) {
        if (index < 0 || index >= rows.length) {
          throw new DatasetError(
            400,
            'invalid',
            `Row ${index + 1} does not exist in this version (it has ${rows.length} rows).`,
          );
        }
      }
      const removed = new Set(unique);
      rows = rows.filter((_, index) => !removed.has(index));
      emit({ type: 'exclude-rows', rowIndexes: unique });
    } else {
      if (operation.rowIndex < 0 || operation.rowIndex >= rows.length) {
        throw new DatasetError(
          400,
          'invalid',
          `Row ${operation.rowIndex + 1} does not exist in this version (it has ${rows.length} rows).`,
        );
      }
      if (!columns.includes(operation.column)) {
        throw new DatasetError(400, 'invalid', `Column "${operation.column}" does not exist in this dataset.`);
      }
      const previousValue = rows[operation.rowIndex]![operation.column] ?? '';
      const nextRow: Record<string, string> = { ...rows[operation.rowIndex]! };
      nextRow[operation.column] = operation.value;
      rows[operation.rowIndex] = nextRow;
      emit({
        type: 'transform-cell',
        rowIndex: operation.rowIndex,
        column: operation.column,
        previousValue,
        value: operation.value,
      });
    }
  }
  columns = [...columns];
  return { columns, rows };
}

export interface DatasetStoreOptions {
  readonly now?: () => string;
}

export function createDatasetStore(sql: Sql, blobs: BlobStore, options: DatasetStoreOptions = {}) {
  const now = options.now ?? (() => new Date().toISOString());

  async function loadCanvas(ownerId: string, projectId: string): Promise<Canvas> {
    const row = await sql.first<{ canvas: string }>(
      'SELECT canvas FROM project WHERE id = ? AND userId = ?',
      projectId,
      ownerId,
    );
    if (!row) throw new DatasetError(404, 'not-found', 'Project not found');
    return parseJson<Canvas>(row.canvas, {
      id: projectId,
      schemaVersion: 3,
      title: '',
      nodes: [],
      edges: [],
      updatedAt: '',
    });
  }

  async function getRow(ownerId: string, projectId: string, datasetId: string): Promise<DataSetRow> {
    if (!ID_RE.test(datasetId)) throw new DatasetError(404, 'not-found', 'Dataset not found');
    const row = await sql.first<DataSetRow>(
      `${DATASET_SELECT} WHERE d.id = ? AND d.projectId = ? AND d.userId = ?`,
      datasetId,
      projectId,
      ownerId,
    );
    if (!row) throw new DatasetError(404, 'not-found', 'Dataset not found');
    return row;
  }

  async function getColumns(datasetId: string, table?: DatasetTable): Promise<DatasetColumn[]> {
    const rows = await sql.all<ColumnRow>(
      'SELECT name, ordinal, variableNodeId FROM dataset_column WHERE datasetId = ? ORDER BY ordinal ASC',
      datasetId,
    );
    return Promise.all(
      rows.map(async (row) => ({
        name: row.name,
        ordinal: row.ordinal,
        variableNodeId: row.variableNodeId ?? null,
        inferredType: table ? inferColumnType(table, row.name) : 'empty',
      })),
    );
  }

  async function getVersionRows(datasetId: string): Promise<VersionRow[]> {
    return sql.all<VersionRow>(
      'SELECT * FROM dataset_version WHERE datasetId = ? ORDER BY versionNumber ASC',
      datasetId,
    );
  }

  async function getVersionRow(datasetId: string, versionNumber: number): Promise<VersionRow> {
    const row = await sql.first<VersionRow>(
      'SELECT * FROM dataset_version WHERE datasetId = ? AND versionNumber = ?',
      datasetId,
      versionNumber,
    );
    if (!row) throw new DatasetError(404, 'not-found', 'Dataset version not found');
    return row;
  }

  async function readVersionTable(row: VersionRow): Promise<DatasetTable> {
    const blob = await blobs.get(row.dataBlobKey);
    if (!blob) throw new DatasetError(404, 'not-found', 'The stored dataset version is missing.');
    try {
      return deserializeTable(new TextDecoder().decode(blob.bytes));
    } catch (error) {
      if (error instanceof DatasetParseError) {
        throw new DatasetError(400, 'invalid', error.message);
      }
      throw error;
    }
  }

  async function computeFlags(
    row: DataSetRow,
    version: VersionRow,
    table: DatasetTable,
    canvas: Canvas,
  ): Promise<DatasetFlag[]> {
    const columns = await getColumns(row.id);
    const variableByColumn = new Map<string, string | null>(
      columns.map((c) => [c.name, c.variableNodeId]),
    );
    const drafts = computeQualityFlags(table, canvas, {
      instrumentNodeId: row.instrumentNodeId,
      variableByColumn,
    });
    const stored = await sql.all<FlagRow>(
      'SELECT * FROM dataset_flag WHERE datasetId = ? AND versionNumber = ?',
      row.id,
      version.versionNumber,
    );
    const storedByFingerprint = new Map(stored.map((flag) => [flag.fingerprint, flag]));
    const encoder = new TextEncoder();
    const flags = await Promise.all(
      drafts.map(async (draft) => {
        const hash = await sha256Hex(
          encoder.encode(`${row.id}|${version.versionNumber}|${draft.fingerprint}`),
        );
        const id = `flg_${hash.slice(0, 24)}`;
        const saved = storedByFingerprint.get(draft.fingerprint);
        return {
          id,
          ...draft,
          disposition: saved?.disposition ?? 'pending',
          note: saved?.note ?? null,
          resolvedVersionNumber: saved?.resolvedVersionNumber ?? null,
          disposedAt: saved?.disposedAt ?? null,
          disposedBy: saved?.disposedBy ?? null,
        } satisfies DatasetFlag;
      }),
    );
    return sortFlags(flags);
  }

  async function versionDetail(row: DataSetRow, version: VersionRow, canvas: Canvas): Promise<DatasetVersionDetail> {
    const table = await readVersionTable(version);
    const columns = await getColumns(row.id, table);
    const flags = await computeFlags(row, version, table, canvas);
    return { ...mapVersionRow(version), table, columns, flags };
  }

  async function list(ownerId: string, projectId: string): Promise<DataSetSummary[]> {
    await loadCanvas(ownerId, projectId);
    const rows = await sql.all<DataSetRow>(
      `${DATASET_SELECT} WHERE d.projectId = ? AND d.userId = ? ORDER BY d.updatedAt DESC, d.createdAt DESC`,
      projectId,
      ownerId,
    );
    return rows.map(mapDatasetRow);
  }

  async function get(ownerId: string, projectId: string, datasetId: string): Promise<DatasetDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    const versions = await getVersionRows(datasetId);
    const latest = versions[versions.length - 1];
    const columns = await getColumns(datasetId, latest ? await readVersionTable(latest) : undefined);
    return { ...mapDatasetRow(row), columns, versions: versions.map(mapVersionRow) };
  }

  async function create(
    ownerId: string,
    projectId: string,
    actorId: string,
    input: CreateDatasetInput,
  ): Promise<DatasetDetail> {
    const canvas = await loadCanvas(ownerId, projectId);
    const title = input.title.trim();
    if (!title) throw new DatasetError(400, 'invalid', 'Give the dataset a title.');
    if (title.length > DATASET_TITLE_MAX) {
      throw new DatasetError(400, 'invalid', `Titles can be at most ${DATASET_TITLE_MAX} characters.`);
    }
    const description = (input.description ?? '').trim();
    if (description.length > DATASET_DESCRIPTION_MAX) {
      throw new DatasetError(
        400,
        'invalid',
        `Descriptions can be at most ${DATASET_DESCRIPTION_MAX} characters.`,
      );
    }
    const fileName = input.fileName.trim();
    if (!fileName) throw new DatasetError(400, 'invalid', 'Choose a file to upload.');
    if (fileName.length > DATASET_FILE_NAME_MAX) {
      throw new DatasetError(400, 'invalid', `File names can be at most ${DATASET_FILE_NAME_MAX} characters.`);
    }
    const format = detectDatasetFormat(fileName);
    if (!format) {
      throw new DatasetError(
        400,
        'invalid',
        'Upload a .csv, .xlsx, .txt, .md, .docx, .srt, .vtt, audio or video file.',
      );
    }
    if (input.bytes.byteLength === 0) throw new DatasetError(400, 'invalid', 'The file is empty.');
    if (input.bytes.byteLength > DATASET_MAX_BYTES) {
      throw new DatasetError(413, 'too-large', 'Datasets can be at most 10 MB.');
    }

    const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
    const instrument = byId.get(input.instrumentNodeId);
    if (!instrument || instrument.type !== 'instrument') {
      throw new DatasetError(400, 'invalid', 'Link the dataset to the collecting instrument on the canvas.');
    }
    const objectiveIds = [...new Set(input.objectiveNodeIds.map((id) => id.trim()).filter(Boolean))];
    if (objectiveIds.length === 0) {
      throw new DatasetError(400, 'invalid', 'Link the dataset to at least one objective it contributes to.');
    }
    for (const objectiveId of objectiveIds) {
      const objective = byId.get(objectiveId);
      if (!objective || objective.type !== 'objective') {
        throw new DatasetError(400, 'invalid', 'Datasets can only contribute to objective cards on the canvas.');
      }
    }

    let parsed;
    try {
      parsed = await parseDatasetFile(format, input.bytes, fileName);
    } catch (error) {
      if (error instanceof DatasetParseError) throw new DatasetError(400, 'invalid', error.message);
      throw error;
    }

    const id = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const at = now();
    const sourceBlobKey = blobKeys.datasetSource(projectId, id);
    const sourceSha256 = await sha256Hex(input.bytes);
    const table = parsed.table;
    const dataBlobKey = table ? blobKeys.datasetVersion(projectId, id, 1) : null;
    const tableBytes = table ? encoder.encode(serializeTable(table)) : null;
    const dataSha256 = tableBytes ? await sha256Hex(tableBytes) : null;

    await blobs.put(sourceBlobKey, input.bytes, parsed.mime);
    if (dataBlobKey && tableBytes) await blobs.put(dataBlobKey, tableBytes, 'application/json');

    const statements: SqlStatement[] = [
      stmt(
        `INSERT INTO data_set
          (id, projectId, userId, title, description, kind, sourceFormat, sourceFileName,
           sourceMime, sourceByteSize, sourceSha256, sourceBlobKey, instrumentNodeId,
           objectiveNodeIds, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        projectId,
        ownerId,
        title,
        description,
        parsed.kind,
        parsed.format,
        fileName,
        parsed.mime,
        input.bytes.byteLength,
        sourceSha256,
        sourceBlobKey,
        input.instrumentNodeId,
        JSON.stringify(objectiveIds),
        at,
        at,
      ),
    ];
    if (table && dataBlobKey && dataSha256) {
      statements.push(
        ...table.columns.map((name, ordinal) =>
          stmt(
            'INSERT INTO dataset_column (datasetId, name, ordinal, variableNodeId) VALUES (?, ?, ?, NULL)',
            id,
            name,
            ordinal,
          ),
        ),
        stmt(
          `INSERT INTO dataset_version
            (id, datasetId, projectId, versionNumber, parentVersionNumber, label, dataBlobKey,
             dataSha256, rowCount, columnCount, transformationLog, createdAt, createdBy)
           VALUES (?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, '[]', ?, ?)`,
          versionId,
          id,
          projectId,
          'Original',
          dataBlobKey,
          dataSha256,
          table.rows.length,
          table.columns.length,
          at,
          actorId,
        ),
      );
    }
    try {
      await sql.batch(statements);
    } catch (error) {
      await blobs
        .delete(dataBlobKey ? [sourceBlobKey, dataBlobKey] : [sourceBlobKey])
        .catch(() => undefined);
      throw error;
    }
    return get(ownerId, projectId, id);
  }

  async function readSource(
    ownerId: string,
    projectId: string,
    datasetId: string,
  ): Promise<{ bytes: Uint8Array; mime: string; fileName: string }> {
    const row = await getRow(ownerId, projectId, datasetId);
    const blob = await blobs.get(row.sourceBlobKey);
    if (!blob) throw new DatasetError(404, 'not-found', 'The original upload is missing.');
    return { bytes: blob.bytes, mime: blob.mime, fileName: row.sourceFileName };
  }

  async function getVersion(
    ownerId: string,
    projectId: string,
    datasetId: string,
    versionNumber: number,
  ): Promise<DatasetVersionDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    const canvas = await loadCanvas(ownerId, projectId);
    const version = await getVersionRow(datasetId, versionNumber);
    return versionDetail(row, version, canvas);
  }

  async function updateColumns(
    ownerId: string,
    projectId: string,
    datasetId: string,
    input: unknown,
  ): Promise<DatasetDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    const canvas = await loadCanvas(ownerId, projectId);
    const parsed = parseInput(columnsInputSchema, input);
    const existing = await sql.all<ColumnRow>(
      'SELECT name, ordinal, variableNodeId FROM dataset_column WHERE datasetId = ? ORDER BY ordinal ASC',
      datasetId,
    );
    const byName = new Map(existing.map((column) => [column.name, column]));
    const seen = new Set<string>();
    const byId = new Map(canvas.nodes.map((node) => [node.id, node]));
    const updates: Array<{ name: string; variableNodeId: string | null }> = [];
    for (const column of parsed.columns) {
      if (seen.has(column.name)) {
        throw new DatasetError(400, 'invalid', `Column "${column.name}" appears twice in the mapping.`);
      }
      seen.add(column.name);
      if (!byName.has(column.name)) {
        throw new DatasetError(400, 'invalid', `Column "${column.name}" is not in this dataset.`);
      }
      if (column.variableNodeId !== null) {
        const node = byId.get(column.variableNodeId);
        if (!node || node.type !== 'variable') {
          throw new DatasetError(400, 'invalid', 'Mapped columns must point to Variable cards on this canvas.');
        }
      }
      updates.push({ name: column.name, variableNodeId: column.variableNodeId });
    }
    if (updates.length !== existing.length) {
      throw new DatasetError(400, 'invalid', 'Map every dataset column to a variable or leave it unmapped.');
    }
    const at = now();
    await sql.batch([
      ...updates.map((update) =>
        stmt(
          'UPDATE dataset_column SET variableNodeId = ? WHERE datasetId = ? AND name = ?',
          update.variableNodeId,
          datasetId,
          update.name,
        ),
      ),
      stmt('UPDATE data_set SET updatedAt = ? WHERE id = ? AND userId = ?', at, row.id, ownerId),
    ]);
    return get(ownerId, projectId, datasetId);
  }

  async function createDerivedVersion(
    row: DataSetRow,
    base: VersionRow,
    baseTable: DatasetTable,
    operations: readonly DeriveOperation[],
    options: {
      label?: string;
      actorId: string;
      extraLog: (baseVersionNumber: number, nextVersionNumber: number) => TransformationEntry[];
      sourceFlag?: { flagId: string; fingerprint: string; flag: DatasetFlag; note: string | null };
      disposition?: 'exclude' | 'transform';
    },
  ): Promise<{ version: DatasetVersionDetail; flag: DatasetFlag | null }> {
    const canvas = await loadCanvas(row.userId, row.projectId);
    const at = now();
    const opEntries: TransformationEntry[] = [];
    const table = applyOperations(baseTable, operations, (entry) => {
      opEntries.push({ ...(entry as Record<string, unknown>), at, by: options.actorId } as TransformationEntry);
    });
    const versions = await getVersionRows(row.id);
    const nextNumber = Math.max(...versions.map((v) => v.versionNumber), 0) + 1;
    const transformationLog: TransformationEntry[] = [
      ...parseJson<TransformationEntry[]>(base.transformationLog, []),
      ...opEntries,
      ...options.extraLog(base.versionNumber, nextNumber),
    ];
    const versionId = crypto.randomUUID();
    const dataBlobKey = blobKeys.datasetVersion(row.projectId, row.id, nextNumber);
    const serialized = serializeTable(table);
    const tableBytes = encoder.encode(serialized);
    const dataSha256 = await sha256Hex(tableBytes);
    await blobs.put(dataBlobKey, tableBytes, 'application/json');

    const label =
      (options.label ?? '').trim().slice(0, DATASET_VERSION_LABEL_MAX) ||
      `Working copy from v${base.versionNumber}`;
    const statements: SqlStatement[] = [
      stmt(
        `INSERT INTO dataset_version
          (id, datasetId, projectId, versionNumber, parentVersionNumber, label, dataBlobKey,
           dataSha256, rowCount, columnCount, transformationLog, createdAt, createdBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        versionId,
        row.id,
        row.projectId,
        nextNumber,
        base.versionNumber,
        label,
        dataBlobKey,
        dataSha256,
        table.rows.length,
        table.columns.length,
        JSON.stringify(transformationLog),
        at,
        options.actorId,
      ),
      stmt(
        'UPDATE data_set SET updatedAt = ? WHERE id = ? AND userId = ?',
        at,
        row.id,
        row.userId,
      ),
    ];
    if (options.sourceFlag && options.disposition) {
      const flag = options.sourceFlag.flag;
      statements.push(
        stmt(
          `INSERT INTO dataset_flag
            (id, datasetId, versionNumber, code, severity, columnName, rowIndex, value,
             message, fingerprint, disposition, note, resolvedVersionNumber, disposedAt, disposedBy)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             disposition = excluded.disposition,
             note = excluded.note,
             resolvedVersionNumber = excluded.resolvedVersionNumber,
             disposedAt = excluded.disposedAt,
             disposedBy = excluded.disposedBy`,
          options.sourceFlag.flagId,
          row.id,
          base.versionNumber,
          flag.code,
          flag.severity,
          flag.columnName,
          flag.rowIndex,
          flag.value,
          flag.message,
          options.sourceFlag.fingerprint,
          options.disposition,
          options.sourceFlag.note,
          nextNumber,
          at,
          options.actorId,
        ),
      );
      // Keep the source version's log in step with the derived copy's log so
      // the disposition audit trail is visible from either version.
      const sourceLog: TransformationEntry[] = [
        ...parseJson<TransformationEntry[]>(base.transformationLog, []),
        ...options.extraLog(base.versionNumber, nextNumber),
      ];
      statements.push(
        stmt(
          'UPDATE dataset_version SET transformationLog = ? WHERE id = ?',
          JSON.stringify(sourceLog),
          base.id,
        ),
      );
    }
    try {
      await sql.batch(statements);
    } catch (error) {
      await blobs.delete([dataBlobKey]).catch(() => undefined);
      throw error;
    }
    const newVersionRow = await getVersionRow(row.id, nextNumber);
    const detail = await versionDetail(row, newVersionRow, canvas);
    let updatedFlag: DatasetFlag | null = null;
    if (options.sourceFlag && options.disposition) {
      updatedFlag = detail.flags.find((f) => f.id === options.sourceFlag!.flagId) ?? null;
      const sourceFlags = await computeFlags(row, base, baseTable, canvas);
      updatedFlag = sourceFlags.find((f) => f.id === options.sourceFlag!.flagId) ?? updatedFlag;
    }
    return { version: detail, flag: updatedFlag };
  }

  async function deriveVersion(
    ownerId: string,
    projectId: string,
    datasetId: string,
    actorId: string,
    input: unknown,
  ): Promise<DatasetVersionDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    await loadCanvas(ownerId, projectId);
    const parsed = parseInput(deriveInputSchema, input);
    const versions = await getVersionRows(datasetId);
    const latest = Math.max(...versions.map((v) => v.versionNumber));
    const baseVersionNumber = parsed.baseVersion ?? latest;
    const base = versions.find((v) => v.versionNumber === baseVersionNumber);
    if (!base) throw new DatasetError(404, 'not-found', 'Dataset version not found');
    const baseTable = await readVersionTable(base);
    const result = await createDerivedVersion(row, base, baseTable, parsed.operations, {
      ...(parsed.label ? { label: parsed.label } : {}),
      actorId,
      extraLog: () => [],
    });
    return result.version;
  }

  async function disposeFlag(
    ownerId: string,
    projectId: string,
    datasetId: string,
    versionNumber: number,
    flagId: string,
    actorId: string,
    input: unknown,
  ): Promise<{ disposition: 'ignore' | 'exclude' | 'transform'; flag: DatasetFlag; version: DatasetVersionDetail }> {
    const row = await getRow(ownerId, projectId, datasetId);
    const canvas = await loadCanvas(ownerId, projectId);
    const parsed = parseInput(disposeInputSchema, input);
    const version = await getVersionRow(datasetId, versionNumber);
    const table = await readVersionTable(version);
    const flags = await computeFlags(row, version, table, canvas);
    const flag = flags.find((f) => f.id === flagId);
    if (!flag) {
      throw new DatasetError(
        404,
        'not-found',
        'That quality flag no longer applies to this version. Refresh the report.',
      );
    }
    if (flag.disposition === 'exclude' || flag.disposition === 'transform') {
      throw new DatasetError(409, 'conflict', 'This flag has already been resolved in a working copy.');
    }
    const note = parsed.note?.trim() ? parsed.note.trim() : null;
    const at = now();

    if (parsed.action === 'ignore') {
      const log = [
        ...parseJson<TransformationEntry[]>(version.transformationLog, []),
        {
          type: 'flag-ignored',
          at,
          by: actorId,
          flagId,
          code: flag.code,
          columnName: flag.columnName,
          rowIndex: flag.rowIndex,
          note,
        } satisfies TransformationEntry,
      ];
      await sql.batch([
        stmt(
          `INSERT INTO dataset_flag
            (id, datasetId, versionNumber, code, severity, columnName, rowIndex, value,
             message, fingerprint, disposition, note, resolvedVersionNumber, disposedAt, disposedBy)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ignore', ?, NULL, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             disposition = 'ignore',
             note = excluded.note,
             resolvedVersionNumber = NULL,
             disposedAt = excluded.disposedAt,
             disposedBy = excluded.disposedBy`,
          flag.id,
          row.id,
          versionNumber,
          flag.code,
          flag.severity,
          flag.columnName,
          flag.rowIndex,
          flag.value,
          flag.message,
          flag.fingerprint,
          note,
          at,
          actorId,
        ),
        stmt(
          'UPDATE dataset_version SET transformationLog = ? WHERE id = ?',
          JSON.stringify(log),
          version.id,
        ),
        stmt('UPDATE data_set SET updatedAt = ? WHERE id = ? AND userId = ?', at, row.id, ownerId),
      ]);
      const updated = await getVersion(ownerId, projectId, datasetId, versionNumber);
      const updatedFlag = updated.flags.find((f) => f.id === flagId);
      if (!updatedFlag) throw new DatasetError(404, 'not-found', 'Quality flag not found.');
      return { disposition: 'ignore', flag: updatedFlag, version: updated };
    }

    if (flag.rowIndex === null) {
      throw new DatasetError(
        400,
        'invalid',
        'Table-level flags cannot be excluded or transformed in a working copy. Ignore the flag instead.',
      );
    }
    if (parsed.action === 'transform') {
      if (flag.columnName === null) {
        throw new DatasetError(400, 'invalid', 'This flag has no single cell to transform. Exclude the row instead.');
      }
      if (parsed.value === undefined) {
        throw new DatasetError(400, 'invalid', 'Provide the replacement value for this cell.');
      }
    }

    const operations: DeriveOperation[] =
      parsed.action === 'exclude'
        ? [{ type: 'exclude-rows', rowIndexes: [flag.rowIndex] }]
        : [
            {
              type: 'transform-cell',
              rowIndex: flag.rowIndex,
              column: flag.columnName!,
              value: parsed.value!,
            },
          ];

    const result = await createDerivedVersion(row, version, table, operations, {
      actorId,
      label:
        parsed.action === 'exclude'
          ? `Excluded row ${flag.rowIndex + 1} (${flag.code})`
          : `Transformed row ${flag.rowIndex + 1}, ${flag.columnName} (${flag.code})`,
      extraLog: (baseVersionNumber, nextVersionNumber) => [
        {
          type: parsed.action === 'exclude' ? 'flag-excluded' : 'flag-transformed',
          at,
          by: actorId,
          flagId,
          code: flag.code,
          columnName: flag.columnName,
          rowIndex: flag.rowIndex,
          previousValue: flag.value,
          ...(parsed.action === 'transform' ? { value: parsed.value } : {}),
          note,
          sourceVersionNumber: baseVersionNumber,
          resolvedVersionNumber: nextVersionNumber,
        } satisfies TransformationEntry,
      ],
      sourceFlag: { flagId, fingerprint: flag.fingerprint, flag, note },
      disposition: parsed.action,
    });
    const sourceDetail = await getVersion(ownerId, projectId, datasetId, versionNumber);
    const updatedFlag = sourceDetail.flags.find((f) => f.id === flagId) ?? result.flag ?? flag;
    return { disposition: parsed.action, flag: updatedFlag, version: result.version };
  }

  /**
   * Derive a timed transcript version for a media dataset, either from
   * diarized segments (`segments`) or a parsed sidecar table (`table`). The
   * media source stays immutable; each transcript is a new numbered version
   * with the standard columns line, speaker, text, startMs, endMs and a
   * timestamp validation trail in its transformation log.
   */
  async function createTranscriptVersion(
    ownerId: string,
    projectId: string,
    datasetId: string,
    actorId: string,
    input: CreateTranscriptVersionInput,
  ): Promise<DatasetVersionDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    if (row.kind !== 'media') {
      throw new DatasetError(
        400,
        'invalid',
        'Transcript versions can only be derived from an audio or video dataset.',
      );
    }
    let table: DatasetTable;
    try {
      if (input.table) {
        const sourceTable = input.table;
        const missing = TIMED_TRANSCRIPT_COLUMNS.filter((c) => !sourceTable.columns.includes(c));
        if (missing.length > 0) {
          throw new DatasetParseError(
            `A timed transcript table needs the columns ${TIMED_TRANSCRIPT_COLUMNS.join(', ')}.`,
          );
        }
        table = sourceTable;
      } else if (input.segments) {
        table = timedTranscriptTable(input.segments);
      } else {
        throw new DatasetParseError('Provide transcript segments or a parsed transcript table.');
      }
    } catch (error) {
      if (error instanceof DatasetParseError) throw new DatasetError(400, 'invalid', error.message);
      throw error;
    }
    if (!input.log?.type) {
      throw new DatasetError(400, 'invalid', 'A transcript version needs a log entry type.');
    }
    const canvas = await loadCanvas(ownerId, projectId);
    const versions = await getVersionRows(row.id);
    const latest = versions[versions.length - 1];
    const nextNumber = Math.max(...versions.map((v) => v.versionNumber), 0) + 1;
    const versionId = crypto.randomUUID();
    const at = now();
    const dataBlobKey = blobKeys.datasetVersion(row.projectId, row.id, nextNumber);
    const tableBytes = encoder.encode(serializeTable(table));
    const dataSha256 = await sha256Hex(tableBytes);
    await blobs.put(dataBlobKey, tableBytes, 'application/json');

    const label =
      (input.label ?? '').trim().slice(0, DATASET_VERSION_LABEL_MAX) ||
      (input.log.type === 'transcript-imported' ? 'Imported transcript' : 'AI transcript');
    const transformationLog: TransformationEntry[] = [
      { ...(input.log as Record<string, unknown>), at, by: actorId } as TransformationEntry,
    ];
    const existingColumns = await sql.all<ColumnRow>(
      'SELECT name, ordinal, variableNodeId FROM dataset_column WHERE datasetId = ? ORDER BY ordinal ASC',
      row.id,
    );
    const existingNames = new Set(existingColumns.map((c) => c.name));
    const nextOrdinal = Math.max(-1, ...existingColumns.map((c) => c.ordinal)) + 1;
    const newColumns = table.columns
      .map((name, ordinal) => ({ name, ordinal }))
      .filter(({ name }) => !existingNames.has(name));
    const statements: SqlStatement[] = [
      ...newColumns.map(({ name, ordinal }) =>
        stmt(
          'INSERT INTO dataset_column (datasetId, name, ordinal, variableNodeId) VALUES (?, ?, ?, NULL)',
          row.id,
          name,
          nextOrdinal + ordinal,
        ),
      ),
      stmt(
        `INSERT INTO dataset_version
          (id, datasetId, projectId, versionNumber, parentVersionNumber, label, dataBlobKey,
           dataSha256, rowCount, columnCount, transformationLog, createdAt, createdBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        versionId,
        row.id,
        row.projectId,
        nextNumber,
        latest?.versionNumber ?? null,
        label,
        dataBlobKey,
        dataSha256,
        table.rows.length,
        existingColumns.length + newColumns.length,
        JSON.stringify(transformationLog),
        at,
        actorId,
      ),
      stmt('UPDATE data_set SET updatedAt = ? WHERE id = ? AND userId = ?', at, row.id, ownerId),
    ];
    try {
      await sql.batch(statements);
    } catch (error) {
      await blobs.delete([dataBlobKey]).catch(() => undefined);
      throw error;
    }
    const version = await getVersionRow(row.id, nextNumber);
    return versionDetail(row, version, canvas);
  }

  async function importTranscriptSidecar(
    ownerId: string,
    projectId: string,
    datasetId: string,
    actorId: string,
    input: { fileName: string; bytes: Uint8Array },
  ): Promise<DatasetVersionDetail> {
    const row = await getRow(ownerId, projectId, datasetId);
    if (row.kind !== 'media') {
      throw new DatasetError(
        400,
        'invalid',
        'Sidecar transcripts can only be imported for an audio or video dataset.',
      );
    }
    const fileName = input.fileName.trim();
    if (!fileName) throw new DatasetError(400, 'invalid', 'Choose an .srt or .vtt transcript file.');
    if (fileName.length > DATASET_FILE_NAME_MAX) {
      throw new DatasetError(400, 'invalid', `File names can be at most ${DATASET_FILE_NAME_MAX} characters.`);
    }
    const format = detectDatasetFormat(fileName);
    if (format !== 'srt' && format !== 'vtt') {
      throw new DatasetError(400, 'invalid', 'Import a .srt or .vtt transcript sidecar.');
    }
    if (input.bytes.byteLength === 0) throw new DatasetError(400, 'invalid', 'The transcript file is empty.');
    if (input.bytes.byteLength > DATASET_MAX_BYTES) {
      throw new DatasetError(413, 'too-large', 'Transcript files can be at most 10 MB.');
    }
    let table: DatasetTable;
    try {
      const parsed = await parseDatasetFile(format, input.bytes, fileName);
      if (!parsed.table) throw new DatasetParseError('The sidecar did not contain transcript segments.');
      table = parsed.table;
    } catch (error) {
      if (error instanceof DatasetParseError) throw new DatasetError(400, 'invalid', error.message);
      throw error;
    }
    const sha256 = await sha256Hex(input.bytes);
    return createTranscriptVersion(ownerId, projectId, datasetId, actorId, {
      table,
      label: `Imported ${fileName}`,
      log: {
        type: 'transcript-imported',
        fileName,
        format,
        byteSize: input.bytes.byteLength,
        sourceSha256: sha256,
        rows: table.rows.length,
      },
    });
  }

  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [
      stmt('DELETE FROM dataset_flag WHERE datasetId IN (SELECT id FROM data_set WHERE projectId = ?)', projectId),
      stmt('DELETE FROM dataset_column WHERE datasetId IN (SELECT id FROM data_set WHERE projectId = ?)', projectId),
      stmt('DELETE FROM dataset_version WHERE projectId = ?', projectId),
      stmt('DELETE FROM data_set WHERE projectId = ?', projectId),
    ];
  }

  return {
    list,
    get,
    create,
    readSource,
    getVersion,
    updateColumns,
    deriveVersion,
    disposeFlag,
    createTranscriptVersion,
    importTranscriptSidecar,
    removeProjectStatements,
  };
}

export type DatasetStore = ReturnType<typeof createDatasetStore>;

// Keep SqlValue imported for consumers that build custom removal batches.
export type { SqlValue };
