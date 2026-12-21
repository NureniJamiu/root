/**
 * Browser client for `/api/projects/:pid/datasets*` (Data Workspace).
 * Type-only imports keep server modules out of the browser bundle.
 */

import type { AnalysisColumnRole, PowerTest, QuantitativeTechnique } from '../lib/analysis-methods';
import type { QueryPlanResponse, TranscribeResponse } from '../lib/ai/contracts';
import type {
  AnalysisResult,
  AnalysisResultSummary,
  AnalysisTool,
} from '../lib/analysis-store';
import type {
  CodeProposal,
  QualitativeCode,
  QualitativeTheme,
} from '../lib/qualitative-store';
import type {
  ConditionRole,
  ProtocolDetail,
  ProtocolDesign,
  ProtocolSummary,
} from '../lib/protocol-store';
import type {
  DataSetSummary,
  DatasetDetail,
  DatasetVersionDetail,
  DisposeFlagInput,
  DatasetFlag,
  DatasetColumn,
  DeriveOperation,
  DeriveVersionInput,
  TransformationEntry,
} from '../lib/dataset-store';

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/datasets`;
const analysesBase = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/analyses`;
const qualitativeBase = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/qualitative`;
const protocolsBase = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/protocols`;
const enc = (segment: string) => encodeURIComponent(segment);

export class DatasetRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'DatasetRequestError';
  }
}

async function requestJson<T>(
  url: string,
  init: { method?: string; body?: unknown },
  fallbackError: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: 'include',
      method: init.method ?? 'GET',
      ...(init.body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new DatasetRequestError('Could not reach the server.', 0, 'network');
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    throw new DatasetRequestError(
      typeof body.error === 'string' ? body.error : `${fallbackError} (${res.status})`,
      res.status,
      typeof body.code === 'string' ? body.code : undefined,
    );
  }
  return body as unknown as T;
}

export function listDatasets(projectId: string): Promise<DataSetSummary[]> {
  return requestJson<DataSetSummary[]>(base(projectId), {}, 'Failed to load datasets');
}

export function getDataset(projectId: string, datasetId: string): Promise<DatasetDetail> {
  return requestJson<DatasetDetail>(
    `${base(projectId)}/${enc(datasetId)}`,
    {},
    'Failed to load the dataset',
  );
}

export function uploadDataset(
  projectId: string,
  payload: {
    title: string;
    description: string;
    fileName: string;
    fileBase64: string;
    instrumentNodeId: string;
    objectiveNodeIds: string[];
  },
): Promise<DatasetDetail> {
  return requestJson<DatasetDetail>(
    base(projectId),
    { method: 'POST', body: payload },
    'Failed to upload the dataset',
  );
}

export function updateDatasetColumns(
  projectId: string,
  datasetId: string,
  columns: ReadonlyArray<{ name: string; variableNodeId: string | null }>,
): Promise<DatasetDetail> {
  return requestJson<DatasetDetail>(
    `${base(projectId)}/${enc(datasetId)}/columns`,
    { method: 'PUT', body: { columns } },
    'Failed to save the column mapping',
  );
}

export function getDatasetVersion(
  projectId: string,
  datasetId: string,
  version: number,
): Promise<DatasetVersionDetail> {
  return requestJson<DatasetVersionDetail>(
    `${base(projectId)}/${enc(datasetId)}/versions/${version}`,
    {},
    'Failed to load the dataset version',
  );
}

export function deriveDatasetVersion(
  projectId: string,
  datasetId: string,
  payload: DeriveVersionInput,
): Promise<DatasetVersionDetail> {
  return requestJson<DatasetVersionDetail>(
    `${base(projectId)}/${enc(datasetId)}/versions`,
    { method: 'POST', body: payload },
    'Failed to create the working copy',
  );
}

export function disposeDatasetFlag(
  projectId: string,
  datasetId: string,
  version: number,
  flagId: string,
  payload: DisposeFlagInput,
): Promise<{ disposition: 'ignore' | 'exclude' | 'transform'; flag: DatasetFlag; version: DatasetVersionDetail }> {
  return requestJson(
    `${base(projectId)}/${enc(datasetId)}/versions/${version}/flags/${enc(flagId)}/disposition`,
    { method: 'POST', body: payload },
    'Failed to record the flag disposition',
  );
}

export function datasetSourceUrl(projectId: string, datasetId: string): string {
  return `${base(projectId)}/${enc(datasetId)}/source`;
}

/** Inline, range-capable media stream for audio/video datasets. */
export function datasetMediaUrl(projectId: string, datasetId: string): string {
  return `${base(projectId)}/${enc(datasetId)}/media`;
}

/** Import an .srt/.vtt sidecar as a new timed transcript version of a media dataset. */
export function importTranscriptSidecar(
  projectId: string,
  datasetId: string,
  payload: { fileName: string; fileBase64: string },
): Promise<DatasetVersionDetail> {
  return requestJson<DatasetVersionDetail>(
    `${base(projectId)}/${enc(datasetId)}/transcript`,
    { method: 'POST', body: payload },
    'Failed to import the transcript sidecar',
  );
}

/** Transcribe and diarize an audio/video dataset with AI (`ai.transcribe`). */
export function transcribeDataset(
  projectId: string,
  datasetId: string,
  payload: { guidance?: string } = {},
): Promise<TranscribeResponse> {
  return requestJson<TranscribeResponse>(
    '/api/ai/transcribe',
    { method: 'POST', body: { projectId, datasetId, ...payload } },
    'Failed to transcribe the media file',
  );
}

/** Read a File as base64 for the JSON upload route. */
export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export type {
  DataSetSummary,
  DatasetDetail,
  DatasetVersionDetail,
  DatasetFlag,
  DatasetColumn,
  DeriveOperation,
  DeriveVersionInput,
  DisposeFlagInput,
  TransformationEntry,
};


/* -------------------------------------------------------------------------- */
/* Quantitative analysis API                                                    */
/* -------------------------------------------------------------------------- */

export function listAnalyses(
  projectId: string,
  filter: { datasetId?: string; versionNumber?: number } = {},
): Promise<AnalysisResultSummary[]> {
  const query = new URLSearchParams();
  if (filter.datasetId) query.set('datasetId', filter.datasetId);
  if (filter.versionNumber !== undefined) query.set('versionNumber', String(filter.versionNumber));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson<AnalysisResultSummary[]>(
    `${analysesBase(projectId)}${suffix}`,
    {},
    'Failed to load analysis results',
  );
}

export function getAnalysis(projectId: string, analysisId: string): Promise<AnalysisResult> {
  return requestJson<AnalysisResult>(
    `${analysesBase(projectId)}/${enc(analysisId)}`,
    {},
    'Failed to load the analysis result',
  );
}

export interface ConversationalAnalysisMeta {
  readonly query: string;
  readonly rationale?: string;
  readonly cautions?: readonly string[];
}

export interface RunAnalysisPayload {
  readonly datasetId: string;
  readonly versionNumber?: number;
  readonly title?: string;
  readonly technique: QuantitativeTechnique;
  readonly columns: ReadonlyArray<{ column: string; role: AnalysisColumnRole; factor?: string }>;
  readonly analysisTechniqueNodeId?: string | null;
  readonly alpha?: number;
  readonly factors?: number;
  readonly powerTest?: PowerTest;
  readonly effectSize?: number;
  readonly targetPower?: number;
  readonly conversational?: ConversationalAnalysisMeta;
}

export function runAnalysis(projectId: string, payload: RunAnalysisPayload): Promise<AnalysisResult> {
  return requestJson<AnalysisResult>(
    `${analysesBase(projectId)}/run`,
    { method: 'POST', body: payload },
    'Failed to run the analysis',
  );
}

export interface ImportAnalysisPayload {
  readonly datasetId: string;
  readonly versionNumber?: number;
  readonly title?: string;
  readonly technique?: string;
  readonly family?: string;
  readonly tool: AnalysisTool;
  readonly parameters?: Record<string, unknown>;
  readonly result: {
    readonly summary: string;
    readonly statistics?: ReadonlyArray<{ id?: string; label: string; value: number | string | null; method?: string }>;
    readonly tables?: ReadonlyArray<{
      id?: string;
      title: string;
      columns: readonly string[];
      rows: ReadonlyArray<ReadonlyArray<number | string | null>>;
    }>;
    readonly warnings?: readonly string[];
  };
  readonly assumptions?: ReadonlyArray<{
    id?: string;
    label: string;
    passed: boolean | null;
    detail?: string;
    statistic?: number | null;
    pValue?: number | null;
  }>;
  readonly script?: string;
  readonly artifacts?: ReadonlyArray<{
    id?: string;
    name: string;
    kind: 'table' | 'plot' | 'text' | 'file';
    mime?: string;
    content: string;
  }>;
}

export function importAnalysis(projectId: string, payload: ImportAnalysisPayload): Promise<AnalysisResult> {
  return requestJson<AnalysisResult>(
    `${analysesBase(projectId)}/import`,
    { method: 'POST', body: payload },
    'Failed to import the external analysis result',
  );
}

export function analysisScriptUrl(projectId: string, analysisId: string): string {
  return `${analysesBase(projectId)}/${enc(analysisId)}/script`;
}

/** Ask the server to translate a dataset question into a validated plan (no execution yet). */
export function planConversationalQuery(
  projectId: string,
  payload: {
    readonly datasetId: string;
    readonly versionNumber?: number;
    readonly query: string;
  },
): Promise<QueryPlanResponse> {
  return requestJson<QueryPlanResponse>(
    '/api/ai/query-plan',
    { method: 'POST', body: { projectId, ...payload } },
    'Failed to plan the analysis',
  );
}

/* -------------------------------------------------------------------------- */
/* Qualitative coding API                                                       */
/* -------------------------------------------------------------------------- */

export interface ProtocolLinksPayload {
  readonly title?: string;
  readonly description?: string;
  readonly design?: ProtocolDesign;
  readonly datasetId?: string | null;
  readonly instrumentNodeId?: string | null;
  readonly objectiveNodeIds?: readonly string[];
  readonly designNodeId?: string | null;
  readonly randomizationNodeId?: string | null;
}

export interface CreateProtocolPayload extends ProtocolLinksPayload {
  readonly title: string;
  readonly design: ProtocolDesign;
}

export interface ProtocolConditionPayload {
  readonly name: string;
  readonly role: ConditionRole;
  readonly treatmentNodeId?: string | null;
  readonly plannedN?: number | null;
}

export interface ProtocolTrialPayload {
  readonly subjectCode: string;
  readonly trialIndex: number;
  readonly conditionName: string;
  readonly outcome?: number | null;
  readonly outcomeLabel?: string;
  readonly recordedAt?: string | null;
  readonly notes?: string;
}

export function listProtocols(projectId: string): Promise<ProtocolSummary[]> {
  return requestJson<ProtocolSummary[]>(
    protocolsBase(projectId),
    {},
    'Failed to load protocol logs',
  );
}

export function getProtocol(projectId: string, protocolId: string): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    `${protocolsBase(projectId)}/${enc(protocolId)}`,
    {},
    'Failed to load the protocol log',
  );
}

export function createProtocol(
  projectId: string,
  payload: CreateProtocolPayload,
): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    protocolsBase(projectId),
    { method: 'POST', body: payload },
    'Failed to create the protocol log',
  );
}

export function updateProtocol(
  projectId: string,
  protocolId: string,
  payload: ProtocolLinksPayload,
): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    `${protocolsBase(projectId)}/${enc(protocolId)}`,
    { method: 'PATCH', body: payload },
    'Failed to update the protocol log',
  );
}

export function deleteProtocol(projectId: string, protocolId: string): Promise<void> {
  return requestJson<void>(
    `${protocolsBase(projectId)}/${enc(protocolId)}`,
    { method: 'DELETE' },
    'Failed to delete the protocol log',
  );
}

export function setProtocolConditions(
  projectId: string,
  protocolId: string,
  conditions: readonly ProtocolConditionPayload[],
): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    `${protocolsBase(projectId)}/${enc(protocolId)}/conditions`,
    { method: 'PUT', body: { conditions } },
    'Failed to save the protocol conditions',
  );
}

export function addProtocolTrial(
  projectId: string,
  protocolId: string,
  payload: ProtocolTrialPayload,
): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    `${protocolsBase(projectId)}/${enc(protocolId)}/trials`,
    { method: 'POST', body: payload },
    'Failed to log the protocol trial',
  );
}

export function removeProtocolTrial(
  projectId: string,
  protocolId: string,
  trialId: string,
): Promise<ProtocolDetail> {
  return requestJson<ProtocolDetail>(
    `${protocolsBase(projectId)}/${enc(protocolId)}/trials/${enc(trialId)}`,
    { method: 'DELETE' },
    'Failed to remove the protocol trial',
  );
}

export function protocolTrialsCsvUrl(projectId: string, protocolId: string): string {
  return `${protocolsBase(projectId)}/${enc(protocolId)}/trials.csv`;
}

export function listQualitative(
  projectId: string,
  filter: { datasetId?: string; versionNumber?: number } = {},
): Promise<{ codes: QualitativeCode[]; themes: QualitativeTheme[] }> {
  const query = new URLSearchParams();
  if (filter.datasetId) query.set('datasetId', filter.datasetId);
  if (filter.versionNumber !== undefined) query.set('versionNumber', String(filter.versionNumber));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson(
    `${qualitativeBase(projectId)}${suffix}`,
    {},
    'Failed to load qualitative coding',
  );
}

export interface CreateCodePayload {
  readonly datasetId: string;
  readonly versionNumber?: number;
  readonly rowIndex: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote: string;
  readonly label: string;
  readonly notes?: string;
}

export function createQualitativeCode(
  projectId: string,
  payload: CreateCodePayload,
): Promise<QualitativeCode> {
  return requestJson<QualitativeCode>(
    `${qualitativeBase(projectId)}/codes`,
    { method: 'POST', body: payload },
    'Failed to save the code',
  );
}

export function updateQualitativeCode(
  projectId: string,
  codeId: string,
  patch: { label?: string; notes?: string },
): Promise<QualitativeCode> {
  return requestJson<QualitativeCode>(
    `${qualitativeBase(projectId)}/codes/${enc(codeId)}`,
    { method: 'PATCH', body: patch },
    'Failed to update the code',
  );
}

export function setQualitativeCodeStatus(
  projectId: string,
  codeId: string,
  action: 'accept' | 'reject',
): Promise<QualitativeCode> {
  return requestJson<QualitativeCode>(
    `${qualitativeBase(projectId)}/codes/${enc(codeId)}/${action}`,
    { method: 'POST', body: {} },
    `Failed to ${action} the code`,
  );
}

export function mergeQualitativeCode(
  projectId: string,
  codeId: string,
  targetCodeId: string,
): Promise<QualitativeCode> {
  return requestJson<QualitativeCode>(
    `${qualitativeBase(projectId)}/codes/${enc(codeId)}/merge`,
    { method: 'POST', body: { targetCodeId } },
    'Failed to merge the code',
  );
}

export interface CreateThemePayload {
  readonly datasetId: string;
  readonly versionNumber?: number;
  readonly title: string;
  readonly description?: string;
  readonly codeIds: readonly string[];
  readonly objectiveNodeIds?: readonly string[];
  readonly researchQuestionNodeIds?: readonly string[];
  readonly parentThemeId?: string | null;
  readonly contrastingPerspective?: string;
  readonly negativeCaseCodeIds?: readonly string[];
}

export function createQualitativeTheme(
  projectId: string,
  payload: CreateThemePayload,
): Promise<QualitativeTheme> {
  return requestJson<QualitativeTheme>(
    `${qualitativeBase(projectId)}/themes`,
    { method: 'POST', body: payload },
    'Failed to create the theme',
  );
}

export function updateQualitativeTheme(
  projectId: string,
  themeId: string,
  patch: Partial<Omit<CreateThemePayload, 'datasetId' | 'versionNumber'>>,
): Promise<QualitativeTheme> {
  return requestJson<QualitativeTheme>(
    `${qualitativeBase(projectId)}/themes/${enc(themeId)}`,
    { method: 'PATCH', body: patch },
    'Failed to update the theme',
  );
}

export function setQualitativeThemeStatus(
  projectId: string,
  themeId: string,
  action: 'accept' | 'reject',
): Promise<QualitativeTheme> {
  return requestJson<QualitativeTheme>(
    `${qualitativeBase(projectId)}/themes/${enc(themeId)}/${action}`,
    { method: 'POST', body: {} },
    `Failed to ${action} the theme`,
  );
}

export interface CodeProposalsResponse {
  readonly projectId: string;
  readonly datasetId: string;
  readonly datasetVersionNumber: number;
  readonly dataSha256: string;
  readonly summary: string;
  readonly codes: readonly QualitativeCode[];
  readonly discardedCount: number;
  readonly codedRows: number;
  readonly totalRows: number;
}

export function requestCodeProposals(
  projectId: string,
  payload: {
    readonly datasetId: string;
    readonly versionNumber?: number;
    readonly rowIndexes?: readonly number[];
    readonly guidance?: string;
  },
): Promise<CodeProposalsResponse> {
  return requestJson<CodeProposalsResponse>(
    '/api/ai/code',
    { method: 'POST', body: { projectId, ...payload } },
    'Failed to propose candidate codes',
  );
}

export type {
  AnalysisResult,
  AnalysisResultSummary,
  QualitativeCode,
  QualitativeTheme,
  CodeProposal,
  QueryPlanResponse,
  ProtocolDetail,
  ProtocolSummary,
  ProtocolDesign,
  ConditionRole,
};
