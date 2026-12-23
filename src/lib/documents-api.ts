import type { JSONContent } from '@tiptap/core';

import { DOCUMENT_SCHEMA_VERSION, emptyDocumentStructure } from '../editor/structure';
import type { DocumentStructure } from '../editor/structure';
import type { VersionDiff } from './version-diff';

/** A document as listed in the sidebar. */
export interface DocumentSummary {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly wordCount: number;
  readonly revision: number;
  readonly schemaVersion?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DocumentDetail extends DocumentSummary {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
}

export interface DocumentVersionSummary {
  readonly id: string;
  readonly documentId: string;
  readonly projectId: string;
  readonly version: number;
  readonly title: string;
  readonly wordCount: number;
  readonly authorId: string;
  readonly authorName: string;
  readonly summary: string;
  readonly restoredFromVersion: number | null;
  readonly createdAt: string;
}

export interface DocumentVersionDetail extends DocumentVersionSummary {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
}

export interface ProjectDocumentRegion {
  readonly documentId: string;
  readonly regionId: string;
  readonly nodeId: string;
  readonly headingBlockId: string | null;
  readonly nodeFingerprint: string;
  readonly ownership: 'generated' | 'researcher-owned';
}

/** idea id → ids of the documents that mention or embed it. */
export type Backlinks = Readonly<Record<string, readonly string[]>>;

export type DocumentSaveResult =
  | { readonly ok: true; readonly summary: DocumentSummary }
  | {
      readonly ok: false;
      /** HTTP status, or 0 when the request never completed. */
      readonly status: number;
      readonly code?: string;
      readonly message: string;
      /** The stored version, when the save lost a race with another tab. */
      readonly current?: DocumentDetail;
    };

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}`;

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (err) {
    console.warn(`GET ${url} failed:`, err);
    return null;
  }
}

export function fetchDocuments(projectId: string): Promise<DocumentSummary[] | null> {
  return getJson<DocumentSummary[]>(`${base(projectId)}/documents`);
}

export function fetchDocument(projectId: string, id: string): Promise<DocumentDetail | null> {
  return getJson<DocumentDetail>(`${base(projectId)}/documents/${encodeURIComponent(id)}`);
}

export function fetchBacklinks(projectId: string): Promise<Backlinks | null> {
  return getJson<Backlinks>(`${base(projectId)}/backlinks`);
}

export function fetchProjectDocumentRegions(projectId: string): Promise<ProjectDocumentRegion[] | null> {
  return getJson<ProjectDocumentRegion[]>(`${base(projectId)}/document-regions`);
}

export async function createDocumentApi(
  projectId: string,
  payload: { id?: string; title?: string; content?: JSONContent; structure?: DocumentStructure },
): Promise<DocumentDetail | null> {
  try {
    const res = await fetch(`${base(projectId)}/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const detail = (await res.json()) as DocumentDetail;
    return { ...detail, structure: detail.structure ?? emptyDocumentStructure() };
  } catch (err) {
    console.warn('createDocument failed:', err);
    return null;
  }
}

/** Save a document. Never throws; the result says why a save was refused. */
export async function updateDocumentApi(
  projectId: string,
  id: string,
  payload: {
    title?: string;
    content?: JSONContent;
    structure?: DocumentStructure;
    schemaVersion?: number;
    baseRevision: number;
  },
  options: { keepalive?: boolean } = {},
): Promise<DocumentSaveResult> {
  try {
    const res = await fetch(`${base(projectId)}/documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ schemaVersion: DOCUMENT_SCHEMA_VERSION, ...payload }),
      ...(options.keepalive ? { keepalive: true } : {}),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, summary: body as unknown as DocumentSummary };
    return {
      ok: false,
      status: res.status,
      ...(typeof body.code === 'string' ? { code: body.code } : {}),
      message: typeof body.error === 'string' ? body.error : `Save failed (${res.status})`,
      ...(body.current ? { current: body.current as DocumentDetail } : {}),
    };
  } catch (err) {
    console.warn(`updateDocument(${id}) failed:`, err);
    return { ok: false, status: 0, message: 'Could not reach the server' };
  }
}

export function fetchDocumentVersions(
  projectId: string,
  documentId: string,
): Promise<DocumentVersionSummary[] | null> {
  return getJson<DocumentVersionSummary[]>(
    `${base(projectId)}/documents/${encodeURIComponent(documentId)}/versions`,
  );
}

export function fetchDocumentVersion(
  projectId: string,
  documentId: string,
  version: number,
): Promise<DocumentVersionDetail | null> {
  return getJson<DocumentVersionDetail>(
    `${base(projectId)}/documents/${encodeURIComponent(documentId)}/versions/${version}`,
  );
}

export function fetchDocumentVersionDiff(
  projectId: string,
  documentId: string,
  from: number,
  to: number,
): Promise<VersionDiff | null> {
  return getJson<VersionDiff>(
    `${base(projectId)}/documents/${encodeURIComponent(documentId)}/versions/diff?from=${from}&to=${to}`,
  );
}

export type RestoreVersionResult =
  | { readonly ok: true; readonly detail: DocumentDetail }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code?: string;
      readonly message: string;
      readonly current?: DocumentDetail;
    };

export async function restoreDocumentVersionApi(
  projectId: string,
  documentId: string,
  version: number,
  baseRevision?: number,
): Promise<RestoreVersionResult> {
  try {
    const res = await fetch(
      `${base(projectId)}/documents/${encodeURIComponent(documentId)}/versions/${version}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(baseRevision !== undefined ? { baseRevision } : {}),
      },
    );
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) {
      const detail = body as unknown as DocumentDetail;
      return { ok: true, detail: { ...detail, structure: detail.structure ?? emptyDocumentStructure() } };
    }
    return {
      ok: false,
      status: res.status,
      ...(typeof body.code === 'string' ? { code: body.code } : {}),
      message: typeof body.error === 'string' ? body.error : `Restore failed (${res.status})`,
      ...(body.current ? { current: body.current as DocumentDetail } : {}),
    };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the server' };
  }
}

export async function deleteDocumentApi(projectId: string, id: string): Promise<boolean> {
  try {
    const res = await fetch(`${base(projectId)}/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    return res.ok || res.status === 404;
  } catch (err) {
    console.warn(`deleteDocument(${id}) failed:`, err);
    return false;
  }
}

/** Upload an image for a document; resolves to its URL, or an error message. */
export async function uploadAsset(
  projectId: string,
  file: Blob,
): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  try {
    const res = await fetch(`${base(projectId)}/assets`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      credentials: 'include',
      body: file,
    });
    const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (res.ok && body.url) return { ok: true, url: body.url };
    return { ok: false, message: body.error ?? `Upload failed (${res.status})` };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}
