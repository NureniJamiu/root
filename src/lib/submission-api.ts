/** Versioned submission packages for one document. */

import type { JSONContent } from '@tiptap/core';

export interface SubmissionSummary {
  readonly id: string;
  readonly projectId: string;
  readonly documentId: string;
  readonly version: number;
  readonly documentRevision: number;
  readonly contentHash: string;
  readonly venue: string;
  readonly formattingProfileId: string | null;
  readonly anonymised: boolean;
  readonly keywords: readonly string[];
  readonly createdAt: string;
}

export interface SubmissionDetail extends SubmissionSummary {
  readonly snapshot: JSONContent;
}

const base = (projectId: string, documentId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(documentId)}/submissions`;

export async function fetchSubmissions(
  projectId: string,
  documentId: string,
): Promise<SubmissionSummary[]> {
  try {
    const res = await fetch(base(projectId, documentId), { credentials: 'include' });
    if (!res.ok) return [];
    return (await res.json()) as SubmissionSummary[];
  } catch {
    return [];
  }
}

export async function createSubmissionApi(
  projectId: string,
  documentId: string,
  payload: {
    venue: string;
    formattingProfileId: string | null;
    anonymised: boolean;
    keywords: readonly string[];
    expectedContentHash?: string;
  },
): Promise<{ ok: true; submission: SubmissionSummary } | { ok: false; message: string; status: number }> {
  try {
    const res = await fetch(base(projectId, documentId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, submission: body as unknown as SubmissionSummary };
    return {
      ok: false,
      status: res.status,
      message: typeof body.error === 'string' ? body.error : `Could not record the submission (${res.status})`,
    };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the server' };
  }
}

export async function fetchSubmission(
  projectId: string,
  documentId: string,
  id: string,
): Promise<SubmissionDetail | null> {
  try {
    const res = await fetch(`${base(projectId, documentId)}/${encodeURIComponent(id)}`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    return (await res.json()) as SubmissionDetail;
  } catch {
    return null;
  }
}
