/**
 * Deterministic canvas -> document drafting for arbitrary typed multi-select
 * subgraphs (or a single idea and its branch).
 *
 * Preserves per-type structured `fields` (e.g. Objective `scope`, Hypothesis
 * `form`/`direction`, Variable `role`/`measurementLevel`, Design `category`,
 * Sample `strategy`/`targetSize`), emits inline `ideaRef` / `sourceRef` links,
 * and stamps `AnchoredRegion` records (`origin: 'researcher'`,
 * `ownership: 'generated'`) so reverse-sync tracks upstream changes immediately.
 */

import type { JSONContent } from '@tiptap/core';

import { buildNodeSnapshots, nodeTypeLabel, outgoingIndex, relationLabel } from '../data';
import type { Canvas, Node, UUID } from '../data';
import { now } from '../data/time';

import { notesToBlocks } from './draftFromBranch';
import { IDEA_REF, SOURCE_REF } from './links';
import { computeRegionProseHash, emptyDocumentStructure } from './structure';
import type { AnchoredRegion, DocumentStructure } from './structure';

const FAMILY_ORDER: Record<string, number> = {
  topic: 0,
  problem: 1,
  objective: 2,
  'research-question': 3,
  hypothesis: 4,
  variable: 5,
  theme: 6,
  source: 7,
  approach: 8,
  design: 9,
  population: 10,
  sample: 11,
  instrument: 12,
  'instrument-item': 13,
  procedure: 14,
  'analysis-technique': 15,
  'validity-check': 16,
  ethics: 17,
  finding: 18,
  interpretation: 19,
  conclusion: 20,
  question: 21,
};

function sortTypedNodes(nodes: readonly Node[]): Node[] {
  return [...nodes].sort((a, b) => {
    const rankA = FAMILY_ORDER[a.type] ?? 50;
    const rankB = FAMILY_ORDER[b.type] ?? 50;
    if (rankA !== rankB) return rankA - rankB;
    return a.position.y - b.position.y || a.position.x - b.position.x;
  });
}

function mentionNode(node: Node): JSONContent {
  if (node.type === 'source' && typeof node.fields?.libraryEntryId === 'string') {
    return {
      type: SOURCE_REF,
      attrs: {
        entryId: node.fields.libraryEntryId,
        label: node.title || 'Source',
        version: null,
        page: null,
        start: null,
        end: null,
        quote: null,
      },
    };
  }
  return { type: IDEA_REF, attrs: { id: node.id, label: node.title || 'Untitled idea' } };
}

function formatNodeFieldsSummary(node: Node): string | null {
  const entries = Object.entries(node.fields ?? {}).filter(
    ([k, v]) => k !== 'libraryEntryId' && v !== undefined && v !== null && String(v).trim() !== '',
  );
  if (entries.length === 0) return null;
  return entries
    .map(([k, v]) => {
      const label = k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
      return `${label}: ${String(v)}`;
    })
    .join(' · ');
}

function expandSingleBranch(canvas: Canvas, rootId: UUID): Node[] {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const root = byId.get(rootId);
  if (!root) return [];
  const out = outgoingIndex(canvas);
  const visited = new Set<UUID>([rootId]);
  const ordered: Node[] = [root];
  const queue: UUID[] = [rootId];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head]!;
    const kids = (out.get(id) ?? [])
      .map((e) => byId.get(e.target))
      .filter((n): n is Node => Boolean(n && !visited.has(n.id)))
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
    for (const child of kids) {
      visited.add(child.id);
      ordered.push(child);
      queue.push(child.id);
    }
  }
  return ordered;
}

export interface SelectionDraft {
  readonly title: string;
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
  readonly ideaCount: number;
  /** Section blocks suitable for inserting directly into an already-open document. */
  readonly sectionBlocks: JSONContent[];
  readonly regions: AnchoredRegion[];
}

export function draftFromSelection(
  canvas: Canvas,
  selectedIds: readonly UUID[],
  options: { readonly expandBranchIfSingle?: boolean } = {},
): SelectionDraft | null {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const uniqueIds = [...new Set(selectedIds)].filter((id) => byId.has(id));
  if (uniqueIds.length === 0) return null;

  const isSingleBranch = uniqueIds.length === 1 && options.expandBranchIfSingle !== false;
  const targetNodes = isSingleBranch
    ? expandSingleBranch(canvas, uniqueIds[0]!)
    : sortTypedNodes(uniqueIds.map((id) => byId.get(id)!));

  if (targetNodes.length === 0) return null;

  const includedSet = new Set<UUID>(targetNodes.map((n) => n.id));
  // Snapshot all included nodes PLUS any immediate 1-hop typed neighbors so upstream edits trigger stale flags!
  const snapshotScope = new Set<UUID>(includedSet);
  for (const e of canvas.edges) {
    if (includedSet.has(e.source)) snapshotScope.add(e.target);
    if (includedSet.has(e.target)) snapshotScope.add(e.source);
  }

  const timestamp = now();
  const contentBlocks: JSONContent[] = [];
  const sectionBlocks: JSONContent[] = [];
  const regions: AnchoredRegion[] = [];

  const lead = targetNodes[0]!;
  const docTitle =
    uniqueIds.length === 1
      ? lead.title.trim() || 'Untitled draft'
      : `${lead.title.trim() || nodeTypeLabel(lead.type)} (+${uniqueIds.length - 1} more)`;

  contentBlocks.push({
    type: 'paragraph',
    attrs: { id: `draft-intro-${lead.id.slice(0, 8)}` },
    content:
      uniqueIds.length === 1
        ? [{ type: 'text', text: 'Draft from ' }, mentionNode(lead)]
        : [
            {
              type: 'text',
              text: `Drafted from ${targetNodes.length} selected research objects: `,
            },
            ...targetNodes.slice(0, 5).flatMap((n, idx) =>
              idx === 0 ? [mentionNode(n)] : [{ type: 'text', text: ', ' }, mentionNode(n)],
            ),
          ],
  });

  const nodesToRender = isSingleBranch && targetNodes.length > 1 ? targetNodes : targetNodes;

  nodesToRender.forEach((node, index) => {
    // For single-branch mode with children, root's notes sit under the intro, children become H2 sections
    // (preserving existing branch-draft visual layout while anchoring each section!).
    if (isSingleBranch && index === 0 && targetNodes.length > 1) {
      const rootNotes = notesToBlocks(node.body);
      contentBlocks.push(...rootNotes);
      return;
    }

    const headingId = `reg-h-${node.id.slice(0, 8)}-${index}`;
    const blockIds: string[] = [headingId];
    const headingBlock: JSONContent = {
      type: 'heading',
      attrs: { level: 2, id: headingId },
      content: [
        { type: 'text', text: `${nodeTypeLabel(node.type)}: ` },
        mentionNode(node),
      ],
    };

    const nodeSectionBlocks: JSONContent[] = [headingBlock];

    const fieldsLine = formatNodeFieldsSummary(node);
    if (fieldsLine) {
      const metaId = `${headingId}-meta`;
      blockIds.push(metaId);
      nodeSectionBlocks.push({
        type: 'paragraph',
        attrs: { id: metaId },
        content: [{ type: 'text', text: fieldsLine, marks: [{ type: 'italic' }] }],
      });
    }

    const bodyBlocks = notesToBlocks(node.body).map((b, bIdx) => {
      const bid = `${headingId}-b${bIdx}`;
      blockIds.push(bid);
      return { ...b, attrs: { ...(b.attrs ?? {}), id: bid } };
    });
    nodeSectionBlocks.push(...bodyBlocks);

    // Connected typed edges within the drafted set (so relationships appear explicitly).
    const relatedEdges = canvas.edges.filter(
      (e) =>
        e.relationType !== 'related-to' &&
        ((e.source === node.id && includedSet.has(e.target)) ||
          (e.target === node.id && includedSet.has(e.source))),
    );
    if (relatedEdges.length > 0) {
      const relItems: JSONContent[] = [];
      for (const edge of relatedEdges.slice(0, 8)) {
        const otherId = edge.source === node.id ? edge.target : edge.source;
        const other = byId.get(otherId);
        if (!other) continue;
        const label =
          edge.source === node.id
            ? relationLabel(edge.relationType, node.type, other.type)
            : relationLabel(edge.relationType, other.type, node.type);
        const textPrefix = edge.source === node.id ? `${label} ` : `${label} (from `;
        const textSuffix = edge.source === node.id ? '' : ')';
        relItems.push({
          type: 'listItem',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: textPrefix },
                mentionNode(other),
                ...(textSuffix ? [{ type: 'text', text: textSuffix }] : []),
              ],
            },
          ],
        });
      }
      if (relItems.length > 0) {
        const relBlockId = `${headingId}-rels`;
        blockIds.push(relBlockId);
        nodeSectionBlocks.push({
          type: 'bulletList',
          attrs: { id: relBlockId },
          content: relItems,
        });
      }
    }

    contentBlocks.push(...nodeSectionBlocks);
    sectionBlocks.push(...nodeSectionBlocks);

    // Record upstream neighbors connected directly to `node` so editing an objective flags its drafted RQ section!
    const regionScopeIds = new Set<UUID>([node.id]);
    for (const e of canvas.edges) {
      if (e.source === node.id && snapshotScope.has(e.target)) regionScopeIds.add(e.target);
      if (e.target === node.id && snapshotScope.has(e.source)) regionScopeIds.add(e.source);
    }
    const libIds: string[] = [];
    if (node.type === 'source' && typeof node.fields?.libraryEntryId === 'string') {
      libIds.push(node.fields.libraryEntryId);
    } else if (node.provenance.origin === 'extracted') {
      libIds.push(node.provenance.anchor.libraryEntryId);
    }

    const tempDoc: JSONContent = { type: 'doc', content: contentBlocks };
    const proseBaselineHash = computeRegionProseHash(tempDoc, { headingBlockId: headingId, blockIds });

    regions.push({
      id: `region-${node.id.slice(0, 8)}-${index}`,
      headingBlockId: headingId,
      blockIds,
      sourceNodeIds: [node.id],
      sourceLibraryEntryIds: libIds,
      nodeSnapshots: buildNodeSnapshots(canvas, [...regionScopeIds]),
      proseBaselineHash,
      ownership: 'generated',
      origin: 'researcher',
      syncedAt: timestamp,
    });
  });

  contentBlocks.push({ type: 'paragraph' });
  const finalContent: JSONContent = { type: 'doc', content: contentBlocks };
  const structure: DocumentStructure = {
    ...emptyDocumentStructure(),
    regions: regions.map((r) => ({
      ...r,
      proseBaselineHash: computeRegionProseHash(finalContent, r),
    })),
  };

  return {
    title: docTitle,
    content: finalContent,
    structure,
    ideaCount: targetNodes.length,
    sectionBlocks,
    regions: structure.regions,
  };
}
