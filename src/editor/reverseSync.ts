/**
 * Document-side deterministic reverse-sync & diff-previewed regeneration.
 *
 * Bridges the graph propagation engine (`data/propagation.ts`) with a
 * document's ProseMirror `JSONContent` and `DocumentStructure`:
 *   - Computes `stale-upstream`, `diverges-from-source`, and `missing-target`
 *     issues for anchored regions while leaving unanchored free prose untouched.
 *   - Builds a paragraph-level before/after diff preview for explicit section
 *     regeneration (never silent auto-rewrites).
 *   - Applies accepted section replacements in-place without disturbing
 *     surrounding prose or chapter headings.
 */

import type { JSONContent } from '@tiptap/core';

import { buildNodeSnapshots, evaluateRegionSync } from '../data';
import type { Canvas, RegionSyncIssue, UUID } from '../data';
import { now } from '../data/time';

import { draftFromSelection } from './draftFromSelection';
import { IDEA_CARD, IDEA_REF, SOURCE_REF } from './links';
import { collectHeadingSpanBlocks, computeRegionProseHash } from './structure';
import type { AnchoredRegion, DocumentStructure } from './structure';

export interface DocumentSyncReport {
  readonly issues: readonly RegionSyncIssue[];
  readonly issuesByRegion: Readonly<Record<string, readonly RegionSyncIssue[]>>;
  readonly issuesByHeading: Readonly<Record<string, readonly RegionSyncIssue[]>>;
  readonly staleCount: number;
  readonly divergedCount: number;
  readonly missingCount: number;
}

export interface DiffLine {
  readonly kind: 'unchanged' | 'removed' | 'added';
  readonly text: string;
}

export interface RegionDiffPreview {
  readonly region: AnchoredRegion;
  readonly headingTitle: string;
  readonly beforeParagraphs: readonly string[];
  readonly afterParagraphs: readonly string[];
  readonly diffLines: readonly DiffLine[];
  readonly replacementBlocks: readonly JSONContent[];
  readonly origin: 'researcher' | 'ai';
  readonly aiModel?: string;
}

function blockToPlainLine(block: JSONContent): string {
  const parts: string[] = [];
  const visit = (n: JSONContent): void => {
    if (n.type === 'text' && n.text) parts.push(n.text);
    else if (n.type === IDEA_REF || n.type === SOURCE_REF) {
      parts.push(`@${String(n.attrs?.label ?? 'citation')}`);
    } else if (n.type === IDEA_CARD) {
      parts.push(`[Card: ${String(n.attrs?.label ?? 'idea')}]`);
    } else if (n.type === 'hardBreak') {
      parts.push(' ');
    }
    for (const c of n.content ?? []) visit(c);
  };
  visit(block);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

export function blocksToParagraphLines(blocks: readonly JSONContent[]): string[] {
  return blocks.map(blockToPlainLine).filter((line) => line.length > 0);
}

/** Simple LCS paragraph diff for human-readable before/after preview. */
export function diffParagraphs(before: readonly string[], after: readonly string[]): DiffLine[] {
  const m = before.length;
  const n = after.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = before[i] === after[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      out.push({ kind: 'unchanged', text: before[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: 'removed', text: before[i]! });
      i++;
    } else {
      out.push({ kind: 'added', text: after[j]! });
      j++;
    }
  }
  while (i < m) out.push({ kind: 'removed', text: before[i++]! });
  while (j < n) out.push({ kind: 'added', text: after[j++]! });
  return out;
}

/** Compute deterministic sync status across all anchored regions in a document. */
export function computeDocumentSync(
  canvas: Canvas,
  content: JSONContent,
  structure: DocumentStructure,
  acceptedLibraryEntryIds?: ReadonlySet<string>,
): DocumentSyncReport {
  if (structure.regions.length === 0) {
    return {
      issues: [],
      issuesByRegion: {},
      issuesByHeading: {},
      staleCount: 0,
      divergedCount: 0,
      missingCount: 0,
    };
  }

  const currentProseHashes: Record<string, string> = {};
  for (const reg of structure.regions) {
    currentProseHashes[reg.id] = computeRegionProseHash(content, reg);
  }

  const issues = evaluateRegionSync(canvas, structure.regions, {
    currentProseHashes,
    ...(acceptedLibraryEntryIds ? { acceptedLibraryEntryIds } : {}),
  });

  const issuesByRegion: Record<string, RegionSyncIssue[]> = {};
  const issuesByHeading: Record<string, RegionSyncIssue[]> = {};
  let staleCount = 0;
  let divergedCount = 0;
  let missingCount = 0;

  for (const issue of issues) {
    (issuesByRegion[issue.regionId] ??= []).push(issue);
    (issuesByHeading[issue.headingBlockId] ??= []).push(issue);
    if (issue.kind === 'stale-upstream') staleCount++;
    else if (issue.kind === 'diverges-from-source') divergedCount++;
    else if (issue.kind === 'missing-target') missingCount++;
  }

  return {
    issues,
    issuesByRegion,
    issuesByHeading,
    staleCount,
    divergedCount,
    missingCount,
  };
}

function snapshotScopeForRegion(canvas: Canvas, sourceNodeIds: readonly UUID[]): UUID[] {
  const scope = new Set<UUID>(sourceNodeIds);
  for (const e of canvas.edges) {
    if (scope.has(e.source)) scope.add(e.target);
    if (scope.has(e.target)) scope.add(e.source);
  }
  return [...scope];
}

/**
 * Mark an anchored region reviewed as-is: updates its recorded `nodeSnapshots`
 * to match the current canvas and refreshes `proseBaselineHash` to match the
 * current prose, leaving the researcher's words completely untouched.
 */
export function acknowledgeRegionSync(
  canvas: Canvas,
  content: JSONContent,
  structure: DocumentStructure,
  regionId: string,
): DocumentStructure {
  const timestamp = now();
  return {
    ...structure,
    regions: structure.regions.map((reg) => {
      if (reg.id !== regionId) return reg;
      const scopeIds = snapshotScopeForRegion(canvas, reg.sourceNodeIds);
      return {
        ...reg,
        nodeSnapshots: buildNodeSnapshots(canvas, scopeIds),
        proseBaselineHash: computeRegionProseHash(content, reg),
        syncedAt: timestamp,
      };
    }),
  };
}

/**
 * Build a before/after diff preview for regenerating one anchored region from
 * the current canvas state (using custom `proposedBlocks` when supplied by AI,
 * or deterministic `draftFromSelection` blocks otherwise).
 */
export function buildRegionDiffPreview(
  canvas: Canvas,
  content: JSONContent,
  region: AnchoredRegion,
  customProposal?: {
    readonly blocks: readonly JSONContent[];
    readonly origin: 'researcher' | 'ai';
    readonly aiModel?: string;
  },
): RegionDiffPreview | null {
  const currentSpan = collectHeadingSpanBlocks(content, region.headingBlockId);
  if (currentSpan.length === 0) return null;
  const currentHeading = currentSpan[0]!;
  const headingTitle = blockToPlainLine(currentHeading) || 'Anchored section';
  const headingLevel = Number(currentHeading.attrs?.level) || 2;

  let replacementBlocks: JSONContent[];
  let origin: 'researcher' | 'ai' = 'researcher';
  let aiModel: string | undefined;

  if (customProposal && customProposal.blocks.length > 0) {
    origin = customProposal.origin;
    aiModel = customProposal.aiModel;
    const [first, ...rest] = customProposal.blocks;
    if (first?.type === 'heading') {
      replacementBlocks = [
        { ...first, attrs: { ...(first.attrs ?? {}), level: headingLevel, id: region.headingBlockId } },
        ...rest,
      ];
    } else {
      replacementBlocks = [
        { ...currentHeading, attrs: { ...(currentHeading.attrs ?? {}), id: region.headingBlockId } },
        ...customProposal.blocks,
      ];
    }
  } else {
    const drafted = draftFromSelection(canvas, region.sourceNodeIds, { expandBranchIfSingle: false });
    if (!drafted || drafted.sectionBlocks.length === 0) return null;
    const [first, ...rest] = drafted.sectionBlocks;
    if (first?.type === 'heading') {
      replacementBlocks = [
        {
          ...first,
          attrs: { ...(first.attrs ?? {}), level: headingLevel, id: region.headingBlockId },
          // Preserve academic chapter heading text when the region belongs to a formal chapter slot.
          content: region.sectionId ? currentHeading.content ?? first.content ?? [] : first.content ?? [],
        },
        ...rest,
      ];
    } else {
      replacementBlocks = [currentHeading, ...drafted.sectionBlocks];
    }
  }

  const beforeParagraphs = blocksToParagraphLines(currentSpan);
  const afterParagraphs = blocksToParagraphLines(replacementBlocks);
  const diffLines = diffParagraphs(beforeParagraphs, afterParagraphs);

  return {
    region,
    headingTitle,
    beforeParagraphs,
    afterParagraphs,
    diffLines,
    replacementBlocks,
    origin,
    ...(aiModel ? { aiModel } : {}),
  };
}

/**
 * Apply an accepted `RegionDiffPreview` to `content` and `structure`, replacing
 * only the anchored region's span and leaving all surrounding free prose intact.
 */
export function applyRegionDiffPreview(
  canvas: Canvas,
  content: JSONContent,
  structure: DocumentStructure,
  preview: RegionDiffPreview,
): { readonly content: JSONContent; readonly structure: DocumentStructure } {
  const top = [...(content.content ?? [])];
  const startIdx = top.findIndex((b) => b.attrs?.id === preview.region.headingBlockId);
  const currentSpan = collectHeadingSpanBlocks(content, preview.region.headingBlockId);
  if (startIdx === -1 || currentSpan.length === 0) {
    return { content, structure };
  }

  const stampedReplacement = preview.replacementBlocks.map((b, idx) => {
    if (idx === 0) return { ...b, attrs: { ...(b.attrs ?? {}), id: preview.region.headingBlockId } };
    const existingId = typeof b.attrs?.id === 'string' ? b.attrs.id : `${preview.region.headingBlockId}-r${idx}`;
    return { ...b, attrs: { ...(b.attrs ?? {}), id: existingId } };
  });

  top.splice(startIdx, currentSpan.length, ...stampedReplacement);
  const nextContent: JSONContent = { type: 'doc', content: top };
  const nextBlockIds = stampedReplacement
    .map((b) => (typeof b.attrs?.id === 'string' ? b.attrs.id : null))
    .filter((id): id is string => Boolean(id));
  const scopeIds = snapshotScopeForRegion(canvas, preview.region.sourceNodeIds);
  const timestamp = now();

  const updatedRegion: AnchoredRegion = {
    ...preview.region,
    blockIds: nextBlockIds,
    nodeSnapshots: buildNodeSnapshots(canvas, scopeIds),
    proseBaselineHash: computeRegionProseHash(nextContent, {
      headingBlockId: preview.region.headingBlockId,
      blockIds: nextBlockIds,
    }),
    ownership: 'generated',
    origin: preview.origin,
    ...(preview.aiModel ? { aiModel: preview.aiModel } : {}),
    syncedAt: timestamp,
  };

  const nextStructure: DocumentStructure = {
    ...structure,
    regions: structure.regions.map((r) => (r.id === preview.region.id ? updatedRegion : r)),
  };

  return { content: nextContent, structure: nextStructure };
}
