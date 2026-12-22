/**
 * Assemble a versioned submission package for the open document.
 *
 * The form collects the venue, author block, keywords and an editable cover
 * letter. On generate it flushes pending saves, records the next package
 * version on the server (tied to the document revision and content hash) and
 * builds the ZIP locally so the manuscript never leaves the browser as plain
 * text before the researcher chooses to send it.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/core';

import { useCanvasStore } from '../data';
import type { Node } from '../data';
import { defaultCoverLetter, buildSubmissionPackage } from '../editor/export/submission';
import { loadExportImage } from '../editor/export/loadImage';
import type { SubmissionAuthor } from '../editor/export/submission';
import type { FormattingRules } from '../editor/formattingProfile';
import type { DocumentStructure } from '../editor/structure';
import { stableHash } from '../editor/structure';
import { useLibraryStore } from '../library';
import type { PublicationMetadataInput } from '../lib/citation';
import type { LibraryCitationEntry } from '../editor/export/notes';
import { createSubmissionApi, fetchSubmissions } from '../lib/submission-api';
import type { SubmissionSummary } from '../lib/submission-api';
import { Button } from '../ui/Button';
import { showError, showLoading, showSuccess } from './Toasts';

export interface SubmissionDialogProps {
  readonly projectId: string;
  readonly documentId: string;
  readonly title: string;
  readonly rules: FormattingRules | null;
  readonly formattingProfileId: string | null;
  /** Save pending edits and return the document as it will be recorded. */
  readonly prepare: () => Promise<{
    readonly title: string;
    readonly content: JSONContent;
    readonly structure: DocumentStructure;
  } | null>;
  readonly onClose: () => void;
}

/** One author per line: Name | Affiliation | Email | corresponding */
export function parseAuthorLines(raw: string): SubmissionAuthor[] {
  const authors: SubmissionAuthor[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|').map((part) => part.trim());
    const name = parts[0] ?? '';
    if (!name) continue;
    const affiliation = parts[1] ?? '';
    const email = parts[2] ?? '';
    const marker = (parts[3] ?? '').toLowerCase();
    const corresponding = /^(y|yes|true|corresponding|corresponding author|\*)$/.test(marker);
    authors.push({
      name,
      affiliation,
      ...(email ? { email } : {}),
      ...(corresponding ? { corresponding: true } : {}),
    });
  }
  return authors;
}

function parseKeywords(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 30);
}

function save(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function canvasIdeas(): Map<string, Node> {
  return new Map(useCanvasStore.getState().canvas.nodes.map((node) => [node.id, node]));
}

function projectLibraryEntries(projectId: string): Map<string, LibraryCitationEntry> {
  const state = useLibraryStore.getState();
  const accepted = new Set<string>();
  for (const inclusion of state.inclusionsByProject[projectId] ?? []) {
    if (inclusion.status === 'accepted') accepted.add(inclusion.entryId);
  }
  return new Map(
    state.entries
      .filter((entry) => accepted.has(entry.id))
      .map((entry) => [
        entry.id,
        { id: entry.id, metadata: entry.metadata as PublicationMetadataInput },
      ]),
  );
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SubmissionDialog({
  projectId,
  documentId,
  title,
  rules,
  formattingProfileId,
  prepare,
  onClose,
}: SubmissionDialogProps): JSX.Element {
  const [venue, setVenue] = useState('Target journal or venue');
  const [authorLines, setAuthorLines] = useState('');
  const [keywordText, setKeywordText] = useState('');
  const [coverLetter, setCoverLetter] = useState('');
  const [coverEdited, setCoverEdited] = useState(false);
  const [stripSelfCitations, setStripSelfCitations] = useState(false);
  const [history, setHistory] = useState<SubmissionSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const authorRef = useRef<HTMLTextAreaElement>(null);

  const authors = useMemo(() => parseAuthorLines(authorLines), [authorLines]);
  const keywords = useMemo(() => parseKeywords(keywordText), [keywordText]);
  const nextVersion = (history[0]?.version ?? 0) + 1;

  useEffect(() => {
    let cancelled = false;
    void fetchSubmissions(projectId, documentId).then((list) => {
      if (!cancelled) setHistory(list);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, documentId]);

  useEffect(() => {
    if (coverEdited) return;
    setCoverLetter(defaultCoverLetter({ title, venue, authors, keywords }));
  }, [authors, coverEdited, keywords, title, venue]);

  const generate = async (): Promise<void> => {
    if (busy) return;
    if (!venue.trim()) {
      showError('Add the target venue first.', { key: 'submission' });
      return;
    }
    setBusy(true);
    showLoading('Building the submission package…', { key: 'submission' });
    try {
      const current = await prepare();
      if (!current) {
        showError('No document is open.', { key: 'submission' });
        return;
      }
      const recorded = await createSubmissionApi(projectId, documentId, {
        venue: venue.trim(),
        formattingProfileId,
        anonymised: true,
        keywords,
        expectedContentHash: stableHash(JSON.stringify(current.content)),
      });
      if (!recorded.ok) {
        showError(recorded.message, {
          key: 'submission',
          retry: () => {
            void generate();
          },
        });
        return;
      }
      setHistory((list) => [recorded.submission, ...list]);
      const pkg = await buildSubmissionPackage({
        projectId,
        documentId,
        title: current.title,
        content: current.content,
        structure: current.structure,
        ideas: canvasIdeas(),
        library: projectLibraryEntries(projectId),
        rules,
        venue: venue.trim(),
        authors,
        keywords,
        coverLetter,
        stripSelfCitations,
        version: recorded.submission.version,
        documentRevision: recorded.submission.documentRevision,
        contentHash: recorded.submission.contentHash,
        generatedAt: recorded.submission.createdAt,
        loadImage: loadExportImage,
      });
      save(pkg.blob, pkg.fileName);
      showSuccess(`Submission package v${recorded.submission.version} downloaded.`, { key: 'submission' });
      onClose();
    } catch {
      showError('Could not build the submission package. Try again.', {
        key: 'submission',
        retry: () => {
          void generate();
        },
      });
    } finally {
      setBusy(false);
    }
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
        aria-labelledby="submission-title"
        className="root-modal-panel w-[680px] max-w-full max-h-[90vh] overflow-y-auto bg-panel text-ink border border-rule-2 rounded-[6px]"
        data-testid="submission-dialog"
      >
        <div className="px-6 pt-5 pb-3 flex items-start justify-between gap-4">
          <div>
            <span className="font-sans text-[11px] font-medium uppercase tracking-[0.08em] text-muted">
              Submission package · v{nextVersion}
            </span>
            <h2 id="submission-title" className="m-0 font-sans text-[22px] font-normal text-ink-strong">
              Prepare “{title || 'Untitled document'}”
            </h2>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close" data-testid="submission-close">
            Close
          </Button>
        </div>

        <div className="px-6 pb-6 flex flex-col gap-4">
          <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-3">
            Generates an editable cover letter, a title page and an anonymised manuscript in Word and PDF,
            zipped with a manifest naming the exact document version.
          </p>

          <label className="flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Venue</span>
            <input
              value={venue}
              onChange={(event) => setVenue(event.target.value)}
              maxLength={200}
              className="h-8 px-2 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong"
              data-testid="submission-venue"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Authors</span>
            <textarea
              ref={authorRef}
              value={authorLines}
              onChange={(event) => setAuthorLines(event.target.value)}
              rows={3}
              placeholder={'Jane Smith | Department of Psychology, Example University | jane@example.edu | corresponding\nJohn Doe | Example Institute'}
              className="p-2 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong"
              data-testid="submission-authors"
            />
            <span className="font-sans text-[11px] text-muted">
              One author per line: Name | Affiliation | Email | corresponding
            </span>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-sans text-[11px] uppercase tracking-[0.06em] text-muted">Keywords</span>
            <input
              value={keywordText}
              onChange={(event) => setKeywordText(event.target.value)}
              placeholder="memory consolidation, sleep, learning"
              className="h-8 px-2 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong"
              data-testid="submission-keywords"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="flex items-center justify-between font-sans text-[11px] uppercase tracking-[0.06em] text-muted">
              Cover letter
              {coverEdited && (
                <button
                  type="button"
                  onClick={() => setCoverEdited(false)}
                  className="font-sans text-[11px] normal-case tracking-normal text-accent cursor-pointer"
                  data-testid="submission-reset-letter"
                >
                  Reset to default
                </button>
              )}
            </span>
            <textarea
              value={coverLetter}
              onChange={(event) => {
                setCoverLetter(event.target.value);
                setCoverEdited(true);
              }}
              rows={9}
              className="p-2 rounded-[6px] border border-rule bg-paper font-sans text-[13px] leading-[19px] text-ink-strong"
              data-testid="submission-cover-letter"
            />
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={stripSelfCitations}
              onChange={(event) => setStripSelfCitations(event.target.checked)}
              className="mt-1"
              data-testid="submission-strip-self"
            />
            <span>
              <span className="block font-sans text-[13px] text-ink-strong">
                Strip self-identifying citations
              </span>
              <span className="block font-sans text-[12px] text-muted">
                Removes citations to sources whose authors match the manuscript authors from the blind copy.
              </span>
            </span>
          </label>

          {history.length > 0 && (
            <div className="border-t border-rule pt-3" data-testid="submission-history">
              <span className="block font-sans text-[11px] uppercase tracking-[0.06em] text-muted mb-1">
                Previous packages
              </span>
              <ul className="m-0 p-0 list-none flex flex-col gap-1">
                {history.slice(0, 5).map((item) => (
                  <li key={item.id} className="font-sans text-[12px] text-ink-3">
                    v{item.version} · {item.venue} · revision {item.documentRevision} · {formatDate(item.createdAt)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={onClose} className="font-sans text-[11px]">
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void generate()}
              disabled={busy}
              className="font-sans text-[11px]"
              data-testid="submission-generate"
            >
              {busy ? 'Building…' : 'Generate package'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
