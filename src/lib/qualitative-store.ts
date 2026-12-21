/**
 * Qualitative analysis storage (`data-workspace-decisions.md` §6a, §8):
 *
 *   - Span-anchored codes over immutable transcript dataset versions. Every
 *     code stores rowIndex + character offsets into the version's `text`
 *     column and the exact quote; the server verifies the slice matches
 *     before anything is saved.
 *   - AI-proposed codes enter as `candidate` rows and remain inert until a
 *     researcher accepts them; researcher codes are accepted on creation.
 *   - Themes group accepted codes, link to Objective/ResearchQuestion canvas
 *     nodes, support sub-themes, and keep contrasting perspectives and
 *     negative cases explicit rather than flattening nuance.
 */

import { z } from 'zod';

import type { Canvas } from '../data/types';
import type { DatasetStore, DatasetVersionDetail } from './dataset-store';
import { stmt } from './sql';
import type { Sql, SqlStatement } from './sql';

export const CODE_LABEL_MAX = 200;
export const CODE_NOTES_MAX = 4000;
export const CODE_QUOTE_MAX = 5000;
export const THEME_TITLE_MAX = 200;
export const THEME_DESCRIPTION_MAX = 8000;
export const THEME_CONTRAST_MAX = 4000;

export type CodeStatus = 'candidate' | 'accepted' | 'rejected' | 'merged';
export type ThemeStatus = 'candidate' | 'accepted' | 'rejected';
export type QualitativeOrigin = 'researcher' | 'ai';

export interface QualitativeCode {
  readonly id: string;
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly rowIndex: number;
  readonly lineLabel: string | null;
  readonly speaker: string | null;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly quote: string;
  readonly label: string;
  readonly notes: string;
  readonly status: CodeStatus;
  readonly origin: QualitativeOrigin;
  readonly aiModel: string | null;
  readonly mergedIntoId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
}

export interface QualitativeTheme {
  readonly id: string;
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly title: string;
  readonly description: string;
  readonly status: ThemeStatus;
  readonly codeIds: readonly string[];
  readonly objectiveNodeIds: readonly string[];
  readonly researchQuestionNodeIds: readonly string[];
  readonly parentThemeId: string | null;
  readonly contrastingPerspective: string;
  readonly negativeCaseCodeIds: readonly string[];
  readonly origin: QualitativeOrigin;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly createdBy: string;
}

export interface TranscriptRow {
  readonly rowIndex: number;
  readonly line: string | null;
  readonly speaker: string | null;
  readonly text: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
}

export interface TranscriptContext {
  readonly datasetId: string;
  readonly title: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly rows: readonly TranscriptRow[];
}

export interface CodeProposal {
  readonly rowIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote: string;
  readonly label: string;
  readonly notes?: string;
}

export class QualitativeError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    readonly code:
      | 'invalid'
      | 'not-found'
      | 'conflict'
      | 'not-transcript'
      | 'span-mismatch'
      | 'not-accepted',
    message: string,
    readonly reasons?: readonly string[],
  ) {
    super(message);
    this.name = 'QualitativeError';
  }
}

interface CodeRow {
  id: string;
  projectId: string;
  userId: string;
  datasetId: string;
  datasetVersionNumber: number;
  dataSha256: string;
  rowIndex: number;
  lineLabel: string | null;
  speaker: string | null;
  startOffset: number;
  endOffset: number;
  startMs: number | null;
  endMs: number | null;
  quote: string;
  label: string;
  notes: string;
  status: CodeStatus;
  origin: QualitativeOrigin;
  aiModel: string | null;
  mergedIntoId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

interface ThemeRow {
  id: string;
  projectId: string;
  userId: string;
  datasetId: string;
  datasetVersionNumber: number;
  title: string;
  description: string;
  status: ThemeStatus;
  codeIds: string;
  objectiveNodeIds: string;
  researchQuestionNodeIds: string;
  parentThemeId: string | null;
  contrastingPerspective: string;
  negativeCaseCodeIds: string;
  origin: QualitativeOrigin;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const createCodeSchema = z.object({
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  rowIndex: z.number().int().nonnegative(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().positive(),
  quote: z.string().min(1).max(CODE_QUOTE_MAX),
  label: z.string().trim().min(1).max(CODE_LABEL_MAX),
  notes: z.string().max(CODE_NOTES_MAX).optional(),
});

const updateCodeSchema = z
  .object({
    label: z.string().trim().min(1).max(CODE_LABEL_MAX).optional(),
    notes: z.string().max(CODE_NOTES_MAX).optional(),
  })
  .refine((v) => v.label !== undefined || v.notes !== undefined, {
    message: 'Provide a label or notes to update.',
  });

const createThemeSchema = z.object({
  datasetId: z.string().min(1).max(100),
  versionNumber: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(THEME_TITLE_MAX),
  description: z.string().max(THEME_DESCRIPTION_MAX).optional(),
  codeIds: z.array(z.string().min(1).max(100)).min(1).max(200),
  objectiveNodeIds: z.array(z.string().min(1).max(100)).max(50).optional(),
  researchQuestionNodeIds: z.array(z.string().min(1).max(100)).max(50).optional(),
  parentThemeId: z.string().min(1).max(100).nullable().optional(),
  contrastingPerspective: z.string().max(THEME_CONTRAST_MAX).optional(),
  negativeCaseCodeIds: z.array(z.string().min(1).max(100)).max(100).optional(),
});

const updateThemeSchema = z
  .object({
    title: z.string().trim().min(1).max(THEME_TITLE_MAX).optional(),
    description: z.string().max(THEME_DESCRIPTION_MAX).optional(),
    codeIds: z.array(z.string().min(1).max(100)).min(1).max(200).optional(),
    objectiveNodeIds: z.array(z.string().min(1).max(100)).max(50).optional(),
    researchQuestionNodeIds: z.array(z.string().min(1).max(100)).max(50).optional(),
    parentThemeId: z.string().min(1).max(100).nullable().optional(),
    contrastingPerspective: z.string().max(THEME_CONTRAST_MAX).optional(),
    negativeCaseCodeIds: z.array(z.string().min(1).max(100)).max(100).optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: 'Provide at least one field to update.',
  });

function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const message = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new QualitativeError(400, 'invalid', message);
  }
  return result.data;
}

function parseJsonArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function toCode(row: CodeRow): QualitativeCode {
  return {
    id: row.id,
    projectId: row.projectId,
    datasetId: row.datasetId,
    datasetVersionNumber: row.datasetVersionNumber,
    dataSha256: row.dataSha256,
    rowIndex: row.rowIndex,
    lineLabel: row.lineLabel,
    speaker: row.speaker,
    startOffset: row.startOffset,
    endOffset: row.endOffset,
    startMs: row.startMs ?? null,
    endMs: row.endMs ?? null,
    quote: row.quote,
    label: row.label,
    notes: row.notes,
    status: row.status,
    origin: row.origin,
    aiModel: row.aiModel,
    mergedIntoId: row.mergedIntoId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}

function toTheme(row: ThemeRow): QualitativeTheme {
  return {
    id: row.id,
    projectId: row.projectId,
    datasetId: row.datasetId,
    datasetVersionNumber: row.datasetVersionNumber,
    title: row.title,
    description: row.description,
    status: row.status,
    codeIds: parseJsonArray(row.codeIds),
    objectiveNodeIds: parseJsonArray(row.objectiveNodeIds),
    researchQuestionNodeIds: parseJsonArray(row.researchQuestionNodeIds),
    parentThemeId: row.parentThemeId,
    contrastingPerspective: row.contrastingPerspective ?? '',
    negativeCaseCodeIds: parseJsonArray(row.negativeCaseCodeIds),
    origin: row.origin,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}

function parseTimestampMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** Verify a proposed quote against a transcript row's exact character span. */
export function validateCodeSpan(
  rows: readonly TranscriptRow[],
  proposal: Pick<CodeProposal, 'rowIndex' | 'startOffset' | 'endOffset' | 'quote'>,
): string | null {
  const row = rows[proposal.rowIndex];
  if (!row) return `Row ${proposal.rowIndex + 1} is not in this transcript version.`;
  if (
    !Number.isInteger(proposal.startOffset) ||
    !Number.isInteger(proposal.endOffset) ||
    proposal.startOffset < 0 ||
    proposal.endOffset <= proposal.startOffset ||
    proposal.endOffset > row.text.length
  ) {
    return `The span ${proposal.startOffset}–${proposal.endOffset} is outside the text of row ${proposal.rowIndex + 1}.`;
  }
  if (row.text.slice(proposal.startOffset, proposal.endOffset) !== proposal.quote) {
    return 'The quoted excerpt does not match the transcript text at that exact span.';
  }
  return null;
}

function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export interface QualitativeStoreOptions {
  readonly now?: () => string;
}

export function createQualitativeStore(
  sql: Sql,
  datasets: DatasetStore,
  options: QualitativeStoreOptions = {},
) {
  const now = options.now ?? (() => new Date().toISOString());

  async function loadCanvas(ownerId: string, projectId: string): Promise<Canvas> {
    const row = await sql.first<{ canvas: string }>(
      'SELECT canvas FROM project WHERE id = ? AND userId = ?',
      projectId,
      ownerId,
    );
    if (!row) throw new QualitativeError(404, 'not-found', 'Project not found');
    try {
      return JSON.parse(row.canvas) as Canvas;
    } catch {
      return { id: projectId, schemaVersion: 3, title: '', nodes: [], edges: [], updatedAt: '' };
    }
  }

  async function resolveTranscript(
    ownerId: string,
    projectId: string,
    datasetId: string,
    requestedVersion: number | undefined,
  ): Promise<{
    dataset: Awaited<ReturnType<DatasetStore['get']>>;
    version: DatasetVersionDetail;
    rows: TranscriptRow[];
  }> {
    if (!ID_RE.test(datasetId)) throw new QualitativeError(404, 'not-found', 'Dataset not found');
    let dataset: Awaited<ReturnType<DatasetStore['get']>>;
    try {
      dataset = await datasets.get(ownerId, projectId, datasetId);
    } catch {
      throw new QualitativeError(404, 'not-found', 'Dataset not found');
    }
    if (dataset.kind !== 'transcript' && dataset.kind !== 'media') {
      throw new QualitativeError(
        422,
        'not-transcript',
        'Qualitative coding uses a transcript dataset (plain text, Markdown, Word, SRT/VTT) or a media dataset with a derived transcript. Upload or transcribe one to code it.',
      );
    }
    const number =
      requestedVersion ??
      dataset.latestVersion ??
      dataset.versions[dataset.versions.length - 1]?.versionNumber;
    if (!number) {
      throw new QualitativeError(
        422,
        'not-transcript',
        dataset.kind === 'media'
          ? 'Transcribe this audio or video before coding it.'
          : 'Upload a transcript before coding it.',
      );
    }
    let version: DatasetVersionDetail;
    try {
      version = await datasets.getVersion(ownerId, projectId, datasetId, number);
    } catch {
      throw new QualitativeError(404, 'not-found', 'Dataset version not found');
    }
    if (!version.table.columns.includes('text')) {
      throw new QualitativeError(422, 'not-transcript', 'This transcript version has no text column.');
    }
    const rows = version.table.rows.map((row, rowIndex) => ({
      rowIndex,
      line: (row.line ?? '').trim() || null,
      speaker: (row.speaker ?? '').trim() || null,
      text: row.text ?? '',
      startMs: parseTimestampMs(row.startMs),
      endMs: parseTimestampMs(row.endMs),
    }));
    return { dataset, version, rows };
  }

  async function loadTranscript(
    ownerId: string,
    projectId: string,
    datasetId: string,
    requestedVersion?: number,
  ): Promise<TranscriptContext> {
    const { dataset, version, rows } = await resolveTranscript(
      ownerId,
      projectId,
      datasetId,
      requestedVersion,
    );
    return {
      datasetId: dataset.id,
      title: dataset.title,
      datasetVersionNumber: version.versionNumber,
      dataSha256: version.dataSha256,
      rows,
    };
  }

  async function getCodeRow(ownerId: string, projectId: string, id: string): Promise<CodeRow> {
    if (!ID_RE.test(id)) throw new QualitativeError(404, 'not-found', 'Code not found');
    const row = await sql.first<CodeRow>(
      'SELECT * FROM qualitative_code WHERE id = ? AND projectId = ? AND userId = ?',
      id,
      projectId,
      ownerId,
    );
    if (!row) throw new QualitativeError(404, 'not-found', 'Code not found');
    return row;
  }

  async function getThemeRow(ownerId: string, projectId: string, id: string): Promise<ThemeRow> {
    if (!ID_RE.test(id)) throw new QualitativeError(404, 'not-found', 'Theme not found');
    const row = await sql.first<ThemeRow>(
      'SELECT * FROM qualitative_theme WHERE id = ? AND projectId = ? AND userId = ?',
      id,
      projectId,
      ownerId,
    );
    if (!row) throw new QualitativeError(404, 'not-found', 'Theme not found');
    return row;
  }

  async function list(
    ownerId: string,
    projectId: string,
    filter: { datasetId?: string; versionNumber?: number } = {},
  ): Promise<{ codes: QualitativeCode[]; themes: QualitativeTheme[] }> {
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
    const codeRows = await sql.all<CodeRow>(
      `SELECT * FROM qualitative_code WHERE ${clauses.join(' AND ')} ORDER BY rowIndex ASC, startOffset ASC, createdAt ASC`,
      ...args,
    );
    const themeRows = await sql.all<ThemeRow>(
      `SELECT * FROM qualitative_theme WHERE ${clauses.join(' AND ')} ORDER BY createdAt ASC, id ASC`,
      ...args,
    );
    return { codes: codeRows.map(toCode), themes: themeRows.map(toTheme) };
  }

  async function createCode(
    ownerId: string,
    projectId: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<QualitativeCode> {
    const input = parseInput(createCodeSchema, rawInput);
    const { version, rows } = await resolveTranscript(
      ownerId,
      projectId,
      input.datasetId,
      input.versionNumber,
    );
    const problem = validateCodeSpan(rows, input);
    if (problem) throw new QualitativeError(422, 'span-mismatch', problem);
    const row = rows[input.rowIndex]!;
    const id = crypto.randomUUID();
    const at = now();
    await sql.run(
      `INSERT INTO qualitative_code
        (id, projectId, userId, datasetId, datasetVersionNumber, dataSha256, rowIndex, lineLabel,
         speaker, startOffset, endOffset, startMs, endMs, quote, label, notes, status, origin,
         aiModel, mergedIntoId, createdAt, updatedAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      ownerId,
      input.datasetId,
      version.versionNumber,
      version.dataSha256,
      input.rowIndex,
      row.line,
      row.speaker,
      input.startOffset,
      input.endOffset,
      row.startMs,
      row.endMs,
      input.quote,
      input.label,
      input.notes ?? '',
      'accepted',
      'researcher',
      null,
      null,
      at,
      at,
      actorId,
    );
    return toCode(await getCodeRow(ownerId, projectId, id));
  }

  async function createAiCandidates(
    ownerId: string,
    projectId: string,
    actorId: string,
    input: {
      readonly datasetId: string;
      readonly versionNumber?: number;
      readonly aiModel: string;
      readonly proposals: readonly CodeProposal[];
    },
  ): Promise<{ readonly codes: QualitativeCode[]; readonly discardedCount: number }> {
    const { version, rows } = await resolveTranscript(
      ownerId,
      projectId,
      input.datasetId,
      input.versionNumber,
    );
    const at = now();
    const createdIds: string[] = [];
    let discardedCount = 0;
    for (const raw of input.proposals) {
      const label = (raw.label ?? '').trim().slice(0, CODE_LABEL_MAX);
      const notes = (raw.notes ?? '').trim().slice(0, CODE_NOTES_MAX);
      const quote = typeof raw.quote === 'string' ? raw.quote : '';
      if (!label || !quote || quote.length > CODE_QUOTE_MAX) {
        discardedCount += 1;
        continue;
      }
      const problem = validateCodeSpan(rows, {
        rowIndex: raw.rowIndex,
        startOffset: raw.startOffset,
        endOffset: raw.endOffset,
        quote,
      });
      if (problem) {
        discardedCount += 1;
        continue;
      }
      const row = rows[raw.rowIndex]!;
      const id = crypto.randomUUID();
      await sql.run(
        `INSERT INTO qualitative_code
          (id, projectId, userId, datasetId, datasetVersionNumber, dataSha256, rowIndex, lineLabel,
           speaker, startOffset, endOffset, startMs, endMs, quote, label, notes, status, origin,
           aiModel, mergedIntoId, createdAt, updatedAt, createdBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        projectId,
        ownerId,
        input.datasetId,
        version.versionNumber,
        version.dataSha256,
        raw.rowIndex,
        row.line,
        row.speaker,
        raw.startOffset,
        raw.endOffset,
        row.startMs,
        row.endMs,
        quote,
        label,
        notes,
        'candidate',
        'ai',
        input.aiModel.slice(0, 200),
        null,
        at,
        at,
        actorId,
      );
      createdIds.push(id);
    }
    const codes: QualitativeCode[] = [];
    for (const id of createdIds) codes.push(toCode(await getCodeRow(ownerId, projectId, id)));
    return { codes, discardedCount };
  }

  async function updateCode(
    ownerId: string,
    projectId: string,
    codeId: string,
    rawInput: unknown,
  ): Promise<QualitativeCode> {
    const patch = parseInput(updateCodeSchema, rawInput);
    const existing = await getCodeRow(ownerId, projectId, codeId);
    if (existing.status === 'merged') {
      throw new QualitativeError(409, 'conflict', 'A merged code cannot be edited.');
    }
    const at = now();
    await sql.run(
      'UPDATE qualitative_code SET label = ?, notes = ?, updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      patch.label ?? existing.label,
      patch.notes ?? existing.notes,
      at,
      codeId,
      projectId,
      ownerId,
    );
    return toCode(await getCodeRow(ownerId, projectId, codeId));
  }

  async function setCodeStatus(
    ownerId: string,
    projectId: string,
    codeId: string,
    status: 'accepted' | 'rejected',
  ): Promise<QualitativeCode> {
    const existing = await getCodeRow(ownerId, projectId, codeId);
    if (existing.status === 'merged') {
      throw new QualitativeError(409, 'conflict', 'A merged code cannot change status.');
    }
    await sql.run(
      'UPDATE qualitative_code SET status = ?, updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      status,
      now(),
      codeId,
      projectId,
      ownerId,
    );
    return toCode(await getCodeRow(ownerId, projectId, codeId));
  }

  async function mergeCode(
    ownerId: string,
    projectId: string,
    codeId: string,
    rawInput: unknown,
  ): Promise<QualitativeCode> {
    const input = parseInput(
      z.object({ targetCodeId: z.string().min(1).max(100) }),
      rawInput,
    );
    if (input.targetCodeId === codeId) {
      throw new QualitativeError(400, 'invalid', 'Choose a different code to merge into.');
    }
    const source = await getCodeRow(ownerId, projectId, codeId);
    if (source.status === 'merged') {
      throw new QualitativeError(409, 'conflict', 'This code has already been merged.');
    }
    const target = await getCodeRow(ownerId, projectId, input.targetCodeId);
    if (target.status === 'merged') {
      throw new QualitativeError(409, 'conflict', 'Cannot merge into a code that was itself merged.');
    }
    if (target.status !== 'accepted') {
      throw new QualitativeError(409, 'conflict', 'Accept the target code before merging another code into it.');
    }
    const at = now();
    await sql.run(
      'UPDATE qualitative_code SET status = ?, mergedIntoId = ?, updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      'merged',
      target.id,
      at,
      codeId,
      projectId,
      ownerId,
    );
    // Keep themes pointing at a live code: replace the merged id with its target.
    const themes = await sql.all<ThemeRow>(
      'SELECT * FROM qualitative_theme WHERE projectId = ? AND userId = ?',
      projectId,
      ownerId,
    );
    for (const theme of themes) {
      const codeIds = parseJsonArray(theme.codeIds);
      const negative = parseJsonArray(theme.negativeCaseCodeIds);
      const nextCodes = uniqueIds(codeIds.map((id) => (id === codeId ? target.id : id)));
      const nextNegative = uniqueIds(negative.map((id) => (id === codeId ? target.id : id)));
      if (
        JSON.stringify(nextCodes) !== JSON.stringify(codeIds) ||
        JSON.stringify(nextNegative) !== JSON.stringify(negative)
      ) {
        await sql.run(
          'UPDATE qualitative_theme SET codeIds = ?, negativeCaseCodeIds = ?, updatedAt = ? WHERE id = ?',
          JSON.stringify(nextCodes),
          JSON.stringify(nextNegative),
          at,
          theme.id,
        );
      }
    }
    return toCode(await getCodeRow(ownerId, projectId, codeId));
  }

  async function validateNodeLinks(
    canvas: Canvas,
    ids: readonly string[],
    expectedType: 'objective' | 'research-question',
    label: string,
  ): Promise<void> {
    const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
    for (const id of ids) {
      const node = byId.get(id);
      if (!node || node.type !== expectedType) {
        throw new QualitativeError(
          422,
          'invalid',
          `${label} link "${id}" is not a ${expectedType === 'objective' ? 'Objective' : 'Research question'} card on this canvas.`,
        );
      }
    }
  }

  async function validateThemeCodes(
    ownerId: string,
    projectId: string,
    datasetId: string,
    versionNumber: number,
    ids: readonly string[],
    label: string,
  ): Promise<void> {
    for (const id of ids) {
      let code: QualitativeCode;
      try {
        code = toCode(await getCodeRow(ownerId, projectId, id));
      } catch {
        throw new QualitativeError(422, 'invalid', `${label} references a code that does not exist.`);
      }
      if (code.datasetId !== datasetId || code.datasetVersionNumber !== versionNumber) {
        throw new QualitativeError(
          422,
          'invalid',
          `${label} references a code from a different dataset version.`,
        );
      }
      if (code.status !== 'accepted') {
        throw new QualitativeError(
          422,
          'not-accepted',
          `${label} references a ${code.status} code “${code.label}”. Accept code candidates before grouping them into themes.`,
        );
      }
    }
  }

  async function createTheme(
    ownerId: string,
    projectId: string,
    actorId: string,
    rawInput: unknown,
  ): Promise<QualitativeTheme> {
    const input = parseInput(createThemeSchema, rawInput);
    const canvas = await loadCanvas(ownerId, projectId);
    const { version } = await resolveTranscript(ownerId, projectId, input.datasetId, input.versionNumber);
    const codeIds = uniqueIds(input.codeIds);
    const negativeCaseCodeIds = uniqueIds(input.negativeCaseCodeIds ?? []);
    const objectiveNodeIds = uniqueIds(input.objectiveNodeIds ?? []);
    const researchQuestionNodeIds = uniqueIds(input.researchQuestionNodeIds ?? []);

    await validateThemeCodes(ownerId, projectId, input.datasetId, version.versionNumber, codeIds, 'Theme');
    if (negativeCaseCodeIds.length > 0) {
      await validateThemeCodes(
        ownerId,
        projectId,
        input.datasetId,
        version.versionNumber,
        negativeCaseCodeIds,
        'Negative case',
      );
    }
    await validateNodeLinks(canvas, objectiveNodeIds, 'objective', 'Objective');
    await validateNodeLinks(canvas, researchQuestionNodeIds, 'research-question', 'Research question');
    if (input.parentThemeId) {
      const parent = toTheme(await getThemeRow(ownerId, projectId, input.parentThemeId));
      if (parent.datasetId !== input.datasetId || parent.datasetVersionNumber !== version.versionNumber) {
        throw new QualitativeError(422, 'invalid', 'A sub-theme must belong to the same dataset version as its parent.');
      }
    }

    const id = crypto.randomUUID();
    const at = now();
    await sql.run(
      `INSERT INTO qualitative_theme
        (id, projectId, userId, datasetId, datasetVersionNumber, title, description, status,
         codeIds, objectiveNodeIds, researchQuestionNodeIds, parentThemeId, contrastingPerspective,
         negativeCaseCodeIds, origin, createdAt, updatedAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      projectId,
      ownerId,
      input.datasetId,
      version.versionNumber,
      input.title,
      input.description ?? '',
      'accepted',
      JSON.stringify(codeIds),
      JSON.stringify(objectiveNodeIds),
      JSON.stringify(researchQuestionNodeIds),
      input.parentThemeId ?? null,
      input.contrastingPerspective ?? '',
      JSON.stringify(negativeCaseCodeIds),
      'researcher',
      at,
      at,
      actorId,
    );
    return toTheme(await getThemeRow(ownerId, projectId, id));
  }

  async function updateTheme(
    ownerId: string,
    projectId: string,
    themeId: string,
    rawInput: unknown,
  ): Promise<QualitativeTheme> {
    const patch = parseInput(updateThemeSchema, rawInput);
    const existingRow = await getThemeRow(ownerId, projectId, themeId);
    const existing = toTheme(existingRow);
    if (existing.status === 'rejected') {
      throw new QualitativeError(409, 'conflict', 'A rejected theme cannot be edited.');
    }
    const canvas = await loadCanvas(ownerId, projectId);

    let codeIds = existing.codeIds;
    let negativeCaseCodeIds = existing.negativeCaseCodeIds;
    let objectiveNodeIds = existing.objectiveNodeIds;
    let researchQuestionNodeIds = existing.researchQuestionNodeIds;
    let parentThemeId = existing.parentThemeId;

    if (patch.codeIds !== undefined) {
      codeIds = uniqueIds(patch.codeIds);
      await validateThemeCodes(
        ownerId,
        projectId,
        existing.datasetId,
        existing.datasetVersionNumber,
        codeIds,
        'Theme',
      );
    }
    if (patch.negativeCaseCodeIds !== undefined) {
      negativeCaseCodeIds = uniqueIds(patch.negativeCaseCodeIds);
      if (negativeCaseCodeIds.length > 0) {
        await validateThemeCodes(
          ownerId,
          projectId,
          existing.datasetId,
          existing.datasetVersionNumber,
          negativeCaseCodeIds,
          'Negative case',
        );
      }
    }
    if (patch.objectiveNodeIds !== undefined) {
      objectiveNodeIds = uniqueIds(patch.objectiveNodeIds);
      await validateNodeLinks(canvas, objectiveNodeIds, 'objective', 'Objective');
    }
    if (patch.researchQuestionNodeIds !== undefined) {
      researchQuestionNodeIds = uniqueIds(patch.researchQuestionNodeIds);
      await validateNodeLinks(canvas, researchQuestionNodeIds, 'research-question', 'Research question');
    }
    if (patch.parentThemeId !== undefined) {
      if (patch.parentThemeId === null) {
        parentThemeId = null;
      } else {
        if (patch.parentThemeId === themeId) {
          throw new QualitativeError(422, 'invalid', 'A theme cannot be its own parent.');
        }
        const parent = toTheme(await getThemeRow(ownerId, projectId, patch.parentThemeId));
        if (
          parent.datasetId !== existing.datasetId ||
          parent.datasetVersionNumber !== existing.datasetVersionNumber
        ) {
          throw new QualitativeError(422, 'invalid', 'A sub-theme must belong to the same dataset version as its parent.');
        }
        // Walk up to catch parent cycles.
        let cursor: QualitativeTheme | null = parent;
        const seen = new Set<string>([themeId]);
        while (cursor) {
          if (seen.has(cursor.id)) {
            throw new QualitativeError(422, 'invalid', 'That parent would create a cycle of themes.');
          }
          seen.add(cursor.id);
          cursor = cursor.parentThemeId
            ? toTheme(await getThemeRow(ownerId, projectId, cursor.parentThemeId))
            : null;
        }
        parentThemeId = parent.id;
      }
    }

    await sql.run(
      `UPDATE qualitative_theme
          SET title = ?, description = ?, codeIds = ?, objectiveNodeIds = ?,
              researchQuestionNodeIds = ?, parentThemeId = ?, contrastingPerspective = ?,
              negativeCaseCodeIds = ?, updatedAt = ?
        WHERE id = ? AND projectId = ? AND userId = ?`,
      patch.title ?? existing.title,
      patch.description ?? existing.description,
      JSON.stringify(codeIds),
      JSON.stringify(objectiveNodeIds),
      JSON.stringify(researchQuestionNodeIds),
      parentThemeId,
      patch.contrastingPerspective ?? existing.contrastingPerspective,
      JSON.stringify(negativeCaseCodeIds),
      now(),
      themeId,
      projectId,
      ownerId,
    );
    return toTheme(await getThemeRow(ownerId, projectId, themeId));
  }

  async function setThemeStatus(
    ownerId: string,
    projectId: string,
    themeId: string,
    status: 'accepted' | 'rejected',
  ): Promise<QualitativeTheme> {
    const theme = toTheme(await getThemeRow(ownerId, projectId, themeId));
    if (status === 'accepted' && theme.status !== 'accepted') {
      if (theme.codeIds.length === 0) {
        throw new QualitativeError(422, 'not-accepted', 'A theme needs at least one accepted code.');
      }
      await validateThemeCodes(
        ownerId,
        projectId,
        theme.datasetId,
        theme.datasetVersionNumber,
        theme.codeIds,
        'Theme',
      );
    }
    await sql.run(
      'UPDATE qualitative_theme SET status = ?, updatedAt = ? WHERE id = ? AND projectId = ? AND userId = ?',
      status,
      now(),
      themeId,
      projectId,
      ownerId,
    );
    return toTheme(await getThemeRow(ownerId, projectId, themeId));
  }

  function removeProjectStatements(projectId: string): SqlStatement[] {
    return [
      stmt('DELETE FROM qualitative_code WHERE projectId = ?', projectId),
      stmt('DELETE FROM qualitative_theme WHERE projectId = ?', projectId),
    ];
  }

  return {
    list,
    loadTranscript,
    createCode,
    createAiCandidates,
    updateCode,
    setCodeStatus,
    mergeCode,
    createTheme,
    updateTheme,
    setThemeStatus,
    removeProjectStatements,
  };
}

export type QualitativeStore = ReturnType<typeof createQualitativeStore>;
