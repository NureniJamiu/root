/**
 * Browser client for `/api/projects/:pid/datasets*` (Data Workspace).
 * Type-only imports keep server modules out of the browser bundle.
 */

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
