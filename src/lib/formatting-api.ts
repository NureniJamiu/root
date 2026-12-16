import type {
  FormattingProfile,
  FormattingProfileStatus,
  FormattingRules,
} from '../editor/formattingProfile';

const base = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/formatting-profiles`;

export async function fetchFormattingProfiles(projectId: string): Promise<FormattingProfile[]> {
  try {
    const res = await fetch(base(projectId), { credentials: 'include' });
    if (!res.ok) return [];
    return (await res.json()) as FormattingProfile[];
  } catch {
    return [];
  }
}

export async function createFormattingProfileApi(
  projectId: string,
  payload: {
    name: string;
    status?: FormattingProfileStatus;
    rules: FormattingRules;
  },
): Promise<FormattingProfile | null> {
  try {
    const res = await fetch(base(projectId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    return (await res.json()) as FormattingProfile;
  } catch {
    return null;
  }
}

export async function uploadGuidelinesPdfApi(
  projectId: string,
  file: File,
): Promise<{ ok: true; profile: FormattingProfile } | { ok: false; message: string }> {
  try {
    const url = `${base(projectId)}/upload?name=${encodeURIComponent(file.name)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/pdf' },
      credentials: 'include',
      body: file,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, profile: body as unknown as FormattingProfile };
    return {
      ok: false,
      message: typeof body.error === 'string' ? body.error : `Guidelines upload failed (${res.status})`,
    };
  } catch {
    return { ok: false, message: 'Could not reach the server' };
  }
}

export async function updateFormattingProfileApi(
  projectId: string,
  id: string,
  payload: {
    name?: string;
    status?: FormattingProfileStatus;
    rules?: FormattingRules;
  },
): Promise<FormattingProfile | null> {
  try {
    const res = await fetch(`${base(projectId)}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    return (await res.json()) as FormattingProfile;
  } catch {
    return null;
  }
}

export async function deleteFormattingProfileApi(projectId: string, id: string): Promise<boolean> {
  try {
    const res = await fetch(`${base(projectId)}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}
