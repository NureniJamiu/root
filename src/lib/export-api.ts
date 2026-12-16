/** Download a complete project export (JSON or ZIP). */

export type ExportFormat = 'json' | 'zip';

export interface ExportOptions {
  readonly format?: ExportFormat;
  readonly includeOriginals?: boolean;
}

function filenameFrom(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="([^"]+)"/.exec(header) ?? /filename=([^;]+)/.exec(header);
  return match?.[1]?.trim() || fallback;
}

/**
 * Fetch the archive and hand it to the browser. Resolves to an error message,
 * or `null` when the download started.
 */
export async function downloadProjectExport(
  projectId: string,
  options: ExportOptions = {},
): Promise<string | null> {
  const format = options.format ?? 'zip';
  const params = new URLSearchParams({ format });
  if (options.includeOriginals) params.set('includeOriginals', '1');
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/export?${params.toString()}`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return body.error ?? 'Could not export the project.';
    }
    const blob = await res.blob();
    const name = filenameFrom(
      res.headers.get('Content-Disposition'),
      `project-${new Date().toISOString().slice(0, 10)}.${format}`,
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the browser a moment to start the download before the URL expires.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return null;
  } catch {
    return 'Could not reach the server';
  }
}
