/**
 * Export the whole project: a machine-readable JSON archive, or a ZIP with
 * Markdown documents and images. Library originals are a separate opt-in.
 */

import { useState } from 'react';

import { Button } from '../ui/Button';
import { showError, showLoading, showSuccess } from './Toasts';
import { downloadProjectExport } from '../lib/export-api';
import type { ExportFormat } from '../lib/export-api';

export interface ExportDialogProps {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly onClose: () => void;
}

export function ExportDialog({ projectId, projectTitle, onClose }: ExportDialogProps): JSX.Element {
  const [format, setFormat] = useState<ExportFormat>('zip');
  const [includeOriginals, setIncludeOriginals] = useState(false);
  const [busy, setBusy] = useState(false);

  const download = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    showLoading('Preparing your export…', { key: 'project-export' });
    const message = await downloadProjectExport(projectId, {
      format,
      includeOriginals: format === 'zip' && includeOriginals,
    });
    setBusy(false);
    if (message) {
      showError(message, {
        key: 'project-export',
        retry: () => {
          void download();
        },
      });
      return;
    }
    showSuccess('Export downloaded.', { key: 'project-export' });
    onClose();
  };

  return (
    <div
      className="root-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        className="root-modal-panel w-[520px] max-w-full bg-panel text-ink border border-rule-2 rounded-[6px]"
        data-testid="export-dialog"
      >
        <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-4">
          <div>
            <span className="font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-muted">Project</span>
            <h2 id="export-title" className="m-0 font-sans text-[22px] font-normal text-ink-strong">
              Export
            </h2>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close" data-testid="export-close">
            Close
          </Button>
        </div>

        <div className="px-6 pb-6 flex flex-col gap-4">
          <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-3">
            Everything in “{projectTitle}”: the canvas, documents, comments, history and the sources it cites.
          </p>

          <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
            <legend className="mb-1 font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Format</legend>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="export-format"
                value="zip"
                checked={format === 'zip'}
                onChange={() => setFormat('zip')}
                className="mt-1"
                data-testid="export-format-zip"
              />
              <span>
                <span className="block font-sans text-[13px] text-ink-strong">ZIP archive</span>
                <span className="block font-sans text-[12px] text-muted">
                  project.json plus documents as Markdown and canvas images.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="export-format"
                value="json"
                checked={format === 'json'}
                onChange={() => setFormat('json')}
                className="mt-1"
                data-testid="export-format-json"
              />
              <span>
                <span className="block font-sans text-[13px] text-ink-strong">JSON</span>
                <span className="block font-sans text-[12px] text-muted">One machine-readable file.</span>
              </span>
            </label>
          </fieldset>

          {format === 'zip' && (
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeOriginals}
                onChange={(event) => setIncludeOriginals(event.target.checked)}
                className="mt-1"
                data-testid="export-include-originals"
              />
              <span>
                <span className="block font-sans text-[13px] text-ink-strong">Include original source files</span>
                <span className="block font-sans text-[12px] text-muted">
                  PDFs from your library, as uploaded. Usually the largest part of the archive.
                </span>
              </span>
            </label>
          )}

          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={onClose} className="font-sans text-[11px]">
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void download()}
              disabled={busy}
              className="font-sans text-[11px]"
              data-testid="export-download"
            >
              {busy ? 'Preparing…' : 'Download'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
