/**
 * Resolve a research object into the fingerprint and compact snapshot kept
 * with a comment, and answer whether it still exists.
 *
 * A node's fingerprint uses the shared semantic hash, so dragging or
 * collapsing a card never makes feedback look stale. Documents hash their
 * content and title; library entries hash their citation metadata.
 */

import { nodeFingerprint, stableFingerprintHash } from '../data/propagation';
import { nodeTypeLabel } from '../data/model/nodeTypes';
import type { AccessTarget } from './access';
import type { CommentObjectSnapshot } from './comment-store';
import type { DocumentStore } from './document-store';
import type { LibraryStore } from './library-store';
import type { ProjectStore } from './project-store';

export interface ResolvedCommentTarget {
  readonly fingerprint: string;
  readonly snapshot: CommentObjectSnapshot;
}

function plainText(value: unknown, budget = 280): string {
  if (budget <= 0 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value.slice(0, budget);
  if (Array.isArray(value)) {
    let out = '';
    for (const item of value) {
      out += plainText(item, budget - out.length);
      if (out.length >= budget) break;
    }
    return out;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return plainText(record.text ?? record.content ?? '', budget);
  }
  return '';
}

export interface CommentTargetStores {
  readonly projects: Pick<ProjectStore, 'get'>;
  readonly documents: Pick<DocumentStore, 'get' | 'list'>;
  readonly library: Pick<LibraryStore, 'getByIds' | 'getInclusion'>;
}

/**
 * Return the object's comment snapshot, or `null` when it is not part of the
 * project (or a non-owner is pointing at an inclusion that is not accepted).
 */
export async function resolveCommentTarget(
  stores: CommentTargetStores,
  ownerId: string,
  projectId: string,
  target: AccessTarget,
  options: { readonly includeUnaccepted?: boolean } = {},
): Promise<ResolvedCommentTarget | null> {
  if (target.kind === 'node') {
    const project = await stores.projects.get(ownerId, projectId);
    const node = project?.canvas.nodes.find((item) => item.id === target.id);
    if (!node) return null;
    return {
      fingerprint: nodeFingerprint(node),
      snapshot: {
        kind: 'node',
        title: node.title.trim() || 'Untitled idea',
        ...(node.body.trim() ? { excerpt: node.body.trim().slice(0, 280) } : {}),
        typeLabel: nodeTypeLabel(node.type),
      },
    };
  }

  if (target.kind === 'document') {
    const document = await stores.documents.get(ownerId, projectId, target.id);
    if (!document) return null;
    const content = JSON.stringify(document.content);
    return {
      fingerprint: stableFingerprintHash(`${document.title}\n---\n${content}`),
      snapshot: {
        kind: 'document',
        title: document.title.trim() || 'Untitled document',
        ...(plainText(document.content) ? { excerpt: plainText(document.content) } : {}),
      },
    };
  }

  const inclusion = await stores.library.getInclusion(ownerId, projectId, target.id);
  if (!inclusion || (!options.includeUnaccepted && inclusion.status !== 'accepted')) return null;
  const [entry] = await stores.library.getByIds(ownerId, [target.id]);
  if (!entry) return null;
  const rawTitle = entry.metadata.title;
  const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : 'Untitled source';
  const rawAuthors = entry.metadata.authors;
  const authors = Array.isArray(rawAuthors)
    ? rawAuthors.filter((author): author is string => typeof author === 'string')
    : typeof rawAuthors === 'string'
      ? [rawAuthors]
      : [];
  const rawDoi = entry.metadata.doi;
  const rawYear = entry.metadata.year;
  return {
    fingerprint: stableFingerprintHash(
      `${title}\n---\n${typeof rawDoi === 'string' ? rawDoi : ''}\n${typeof rawYear === 'string' ? rawYear : ''}`,
    ),
    snapshot: {
      kind: 'library-entry',
      title,
      ...(authors.length ? { excerpt: authors.join(', ') } : {}),
    },
  };
}

/** The documents whose anchored sections cite `nodeId`, with their titles. */
export async function anchoredDocumentTitles(
  documents: Pick<DocumentStore, 'list' | 'projectRegions'>,
  ownerId: string,
  projectId: string,
): Promise<Array<{ nodeId: string; documentId: string; title: string }>> {
  const [regions, summaries] = await Promise.all([
    documents.projectRegions(ownerId, projectId),
    documents.list(ownerId, projectId),
  ]);
  const titles = new Map(summaries.map((document) => [document.id, document.title]));
  const seen = new Set<string>();
  const out: Array<{ nodeId: string; documentId: string; title: string }> = [];
  for (const region of regions) {
    const key = `${region.nodeId}:${region.documentId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      nodeId: region.nodeId,
      documentId: region.documentId,
      title: titles.get(region.documentId) ?? 'Untitled document',
    });
  }
  return out;
}
