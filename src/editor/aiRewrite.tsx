/**
 * Rewriting selected document text with AI: improve, shorten, expand or
 * continue. The answer streams into a panel under the page; nothing changes
 * in the document until the person picks Replace or Insert below.
 *
 * Citations in the selection travel to the model as `[[<idea id>]]` markers
 * and come back as mentions, so a rewrite keeps its links to the canvas.
 */

import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { useEffect, useRef, useState } from 'react';

import { showError, showInfo, showLoading, showSuccess } from '../app/Toasts';
import { useCanvasStore } from '../data';
import type { RewriteAction } from '../lib/ai/contracts';
import type { PublicationMetadataInput } from '../lib/citation';
import { useLibraryStore } from '../library';

import { linkCitations } from './aiDraft';
import type { DraftLibrarySource } from './aiDraft';
import { useDocumentEditorServices } from './context';
import { IDEA_REF, SOURCE_REF } from './links';

export const REWRITE_LABELS: Record<RewriteAction, string> = {
  improve: 'Improve',
  shorten: 'Shorten',
  expand: 'Expand',
  continue: 'Continue',
};

/** How much surrounding text goes with a request, for tone and continuity. */
const CONTEXT_CHARS = 1_500;

const leafText = (leaf: PMNode): string => {
  if (leaf.type.name === IDEA_REF) return `[[${String(leaf.attrs.id)}]]`;
  if (leaf.type.name === SOURCE_REF) return `[[entry:${String(leaf.attrs.entryId)}]]`;
  return '';
};

export interface RewriteJob {
  readonly action: RewriteAction;
  readonly from: number;
  readonly to: number;
  /** The selection as sent, to check it is unchanged before replacing it. */
  readonly original: string;
}

/** Read the selection and its surroundings as the model sees them. */
export function readSelection(editor: Editor): { job: Omit<RewriteJob, 'action'>; before: string; after: string } | null {
  const { from, to } = editor.state.selection;
  const doc = editor.state.doc;
  const original = doc.textBetween(from, to, '\n\n', leafText).trim();
  if (!original) return null;
  return {
    job: { from, to, original },
    before: doc.textBetween(Math.max(0, from - CONTEXT_CHARS), from, '\n\n', leafText),
    after: doc.textBetween(to, Math.min(doc.content.size, to + CONTEXT_CHARS), '\n\n', leafText),
  };
}

/** Model text as document content: inline when it is one paragraph, paragraphs otherwise. */
export function rewriteToContent(text: string): { inline: boolean; content: JSONContent[] } {
  const byId = new Map(useCanvasStore.getState().canvas.nodes.map((n) => [n.id, n]));
  const libState = useLibraryStore.getState();
  const acceptedIds = new Set<string>();
  if (libState.activeProjectId) {
    for (const inc of libState.inclusionsByProject[libState.activeProjectId] ?? []) {
      if (inc.status === 'accepted') acceptedIds.add(inc.entryId);
    }
  }
  const libraryById = new Map<string, DraftLibrarySource>(
    libState.entries
      .filter((e) => !libState.activeProjectId || acceptedIds.has(e.id))
      .map((e) => [e.id, { id: e.id, metadata: e.metadata as PublicationMetadataInput }]),
  );
  const paragraphs = text
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);
  const blocks = linkCitations(
    paragraphs.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })),
    byId,
    libraryById,
  );
  if (blocks.length === 1) return { inline: true, content: blocks[0]!.content ?? [] };
  return { inline: false, content: blocks };
}

export interface AiRewritePanelProps {
  readonly editor: Editor;
  readonly job: RewriteJob;
  readonly before: string;
  readonly after: string;
  readonly onClose: () => void;
}

export function AiRewritePanel({ editor, job, before, after, onClose }: AiRewritePanelProps): JSX.Element {
  const services = useDocumentEditorServices();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<'writing' | 'done' | 'error'>('writing');
  const controllerRef = useRef<AbortController | null>(null);
  const decidedRef = useRef(false);
  const settledRef = useRef(false);

  /** Tell the app once whether the suggestion was kept. */
  const decide = (kept: boolean): void => {
    if (decidedRef.current || !text.trim()) return;
    decidedRef.current = true;
    services.rewriteDecided?.(kept);
  };
  const discard = (): void => {
    decide(false);
    onClose();
  };

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    settledRef.current = false;
    const key = `ai-rewrite-${job.action}`;
    if (!services.rewrite) {
      settledRef.current = true;
      setStatus('error');
      showError('AI is not set up.', { key });
      return undefined;
    }
    showLoading('Rewriting the selection…', { key });
    services
      .rewrite({ action: job.action, text: job.original, before, after }, setText, controller.signal)
      .then((full) => {
        if (controller.signal.aborted) return;
        settledRef.current = true;
        setText(full);
        setStatus('done');
        showSuccess('Rewrite ready.', { key });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        settledRef.current = true;
        setStatus('error');
        showError(err instanceof Error ? err.message : 'The AI request failed.', { key });
      });
    return () => {
      controller.abort();
      if (!settledRef.current) {
        showInfo('Rewrite stopped.', { key });
      }
    };
    // One request per job: the context and services of the moment it started.
  }, [job]);

  const stillThere = (): boolean => {
    const size = editor.state.doc.content.size;
    if (job.to > size) return false;
    return editor.state.doc.textBetween(job.from, job.to, '\n\n', leafText).trim() === job.original;
  };

  const insertBelow = (): void => {
    const { content, inline } = rewriteToContent(text);
    const blocks = inline ? [{ type: 'paragraph', content }] : content;
    const doc = editor.state.doc;
    const at = doc.resolve(Math.min(job.to, doc.content.size));
    const pos = at.depth === 0 ? at.pos : at.after(1);
    editor.chain().focus().insertContentAt(pos, blocks).run();
    decide(true);
    onClose();
  };

  const replace = (): void => {
    if (!stillThere()) {
      insertBelow();
      return;
    }
    const { content } = rewriteToContent(text);
    editor.chain().focus().insertContentAt({ from: job.from, to: job.to }, content).run();
    decide(true);
    onClose();
  };

  const primaryIsInsert = job.action === 'continue';

  return (
    <div className="doc-ai-panel" role="region" aria-label="AI suggestion" data-testid="doc-ai-panel">
      <div className="doc-ai-panel-head">
        <span>
          ✦ {REWRITE_LABELS[job.action]}
          {status === 'writing' && <span className="doc-ai-panel-status"> · writing…</span>}
        </span>
        <button type="button" className="doc-ai-panel-close" onClick={discard} aria-label="Discard suggestion">
          ✕
        </button>
      </div>
      <div className="doc-ai-panel-text" data-testid="doc-ai-text">
        {status === 'error' ? 'No suggestion.' : text || '…'}
      </div>
      <div className="doc-ai-panel-actions">
        {status === 'writing' ? (
          <button type="button" onClick={() => {
              controllerRef.current?.abort();
              settledRef.current = true;
              showInfo('Rewrite stopped.', { key: `ai-rewrite-${job.action}` });
              setStatus('done');
            }} data-testid="doc-ai-stop">
            Stop
          </button>
        ) : status === 'done' && text.trim() ? (
          <>
            <button
              type="button"
              className="is-primary"
              onClick={primaryIsInsert ? insertBelow : replace}
              data-testid="doc-ai-apply"
            >
              {primaryIsInsert ? 'Insert below' : 'Replace'}
            </button>
            {!primaryIsInsert && (
              <button type="button" onClick={insertBelow} data-testid="doc-ai-insert">
                Insert below
              </button>
            )}
            <button type="button" onClick={discard} data-testid="doc-ai-discard">
              Discard
            </button>
          </>
        ) : (
          <button type="button" onClick={onClose}>
            Close
          </button>
        )}
        <span className="doc-ai-panel-note">Check it before you keep it.</span>
      </div>
    </div>
  );
}
