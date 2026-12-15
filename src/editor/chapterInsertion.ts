/**
 * Turning a generated chapter (AI or deterministic graph outline) into
 * ProseMirror blocks and inserting or diff-previewing it inside a structured
 * document (§9b, §9d, §9f).
 */

import type { JSONContent } from '@tiptap/core';

import { buildNodeSnapshots } from '../data';
import type { Canvas, UUID } from '../data';
import { now } from '../data/time';
import { CHAPTER_SLOT_META } from '../lib/ai/chapter-context';
import type { ChapterSlot } from '../lib/ai/chapter-context';
import type { DraftChapterOutput } from '../lib/ai/contracts';

import { linkCitations } from './aiDraft';
import type { DraftLibrarySource } from './aiDraft';
import { notesToBlocks } from './draftFromBranch';
import { draftFromSelection } from './draftFromSelection';
import { buildRegionDiffPreview } from './reverseSync';
import type { RegionDiffPreview } from './reverseSync';
import {
  collectHeadingSpanBlocks,
  computeRegionProseHash,
  sectionWordCounts,
} from './structure';
import type { AnchoredRegion, DocumentSection, DocumentStructure } from './structure';

export interface ChapterBuildPayload {
  readonly slot: ChapterSlot;
  readonly headingText: string;
  readonly bodyBlocks: readonly JSONContent[];
  readonly sourceNodeIds: readonly UUID[];
  readonly sourceLibraryEntryIds: readonly string[];
  readonly origin: 'researcher' | 'ai';
  readonly aiModel?: string;
}

/** Convert an AI `DraftChapterOutput` into linked ProseMirror blocks (`ideaRef` / `sourceRef`). */
export function buildAiChapterPayload(
  canvas: Canvas,
  libraryById: ReadonlyMap<string, DraftLibrarySource>,
  input: {
    readonly slot: ChapterSlot;
    readonly chapter: DraftChapterOutput;
    readonly includedNodeIds: readonly string[];
    readonly includedLibraryEntryIds: readonly string[];
    readonly aiModel?: string;
  },
): ChapterBuildPayload {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  const bodyBlocks: JSONContent[] = [];

  input.chapter.subsections.forEach((sub, sIdx) => {
    bodyBlocks.push({
      type: 'heading',
      attrs: { level: 2, id: `ch-${input.slot}-sub-${sIdx}` },
      content: [{ type: 'text', text: sub.title }],
    });
    const linked = linkCitations(notesToBlocks(sub.prose), byId, libraryById).map((b, bIdx) => ({
      ...b,
      attrs: { ...(b.attrs ?? {}), id: `ch-${input.slot}-sub-${sIdx}-p${bIdx}` },
    }));
    bodyBlocks.push(...linked);
  });

  const validNodeIds = input.includedNodeIds.filter((id) => byId.has(id));
  const validLibIds = input.includedLibraryEntryIds.filter((id) => libraryById.has(id));

  return {
    slot: input.slot,
    headingText: input.chapter.heading || CHAPTER_SLOT_META[input.slot].defaultHeading,
    bodyBlocks,
    sourceNodeIds: validNodeIds,
    sourceLibraryEntryIds: validLibIds,
    origin: 'ai',
    ...(input.aiModel ? { aiModel: input.aiModel } : {}),
  };
}

/** Build a deterministic offline chapter outline from the stage's canvas subgraph. */
export function buildDeterministicChapterPayload(
  canvas: Canvas,
  slot: ChapterSlot,
  acceptedLibraryEntryIds: readonly string[] = [],
): ChapterBuildPayload | null {
  const meta = CHAPTER_SLOT_META[slot];
  const primarySet = new Set(meta.primaryTypes);
  const matchingIds = canvas.nodes.filter((n) => primarySet.has(n.type)).map((n) => n.id);
  if (matchingIds.length === 0 && slot !== 'results-discussion') return null;

  if (matchingIds.length === 0 && slot === 'results-discussion') {
    return {
      slot,
      headingText: meta.defaultHeading,
      bodyBlocks: [
        {
          type: 'paragraph',
          attrs: { id: `ch-${slot}-pending` },
          content: [
            {
              type: 'text',
              text: 'Empirical findings are pending completion of data collection. Once findings and interpretations are added on the canvas, regenerate this chapter to compare them against your verified Evidence Library.',
              marks: [{ type: 'italic' }],
            },
          ],
        },
      ],
      sourceNodeIds: [],
      sourceLibraryEntryIds: [...acceptedLibraryEntryIds],
      origin: 'researcher',
    };
  }

  const drafted = draftFromSelection(canvas, matchingIds, { expandBranchIfSingle: false });
  if (!drafted) return null;

  return {
    slot,
    headingText: meta.defaultHeading,
    bodyBlocks: drafted.sectionBlocks,
    sourceNodeIds: matchingIds,
    sourceLibraryEntryIds: [...acceptedLibraryEntryIds],
    origin: 'researcher',
  };
}

function isUntouchedTemplateSpan(spanBlocks: readonly JSONContent[]): boolean {
  const body = spanBlocks.slice(1);
  if (body.length === 0) return true;
  // Academic template hints are a single italic paragraph (`*-hint`).
  if (body.length === 1 && body[0]?.type === 'paragraph') {
    const id = typeof body[0].attrs?.id === 'string' ? body[0].attrs.id : '';
    if (id.endsWith('-hint')) return true;
    const content = body[0].content ?? [];
    if (content.length === 0) return true;
    const allItalic = content.every((c) => c.marks?.some((m) => m.type === 'italic'));
    if (allItalic) return true;
  }
  return false;
}

export type ChapterPlacementOutcome =
  | {
      readonly kind: 'applied';
      readonly content: JSONContent;
      readonly structure: DocumentStructure;
      readonly headingBlockId: string;
    }
  | {
      readonly kind: 'needs-diff';
      readonly preview: RegionDiffPreview;
      readonly pendingStructure: DocumentStructure;
    };

/**
 * Place a generated chapter into `(content, structure)`:
 *   - If the target chapter section does not exist or still holds only its
 *     placeholder template hint, writes the blocks directly and stamps an
 *     `AnchoredRegion`.
 *   - If the section already contains researcher-written or previously
 *     generated prose, returns `kind: 'needs-diff'` with a `RegionDiffPreview`
 *     so the researcher explicitly reviews the diff before any prose is replaced.
 */
export function placeChapterInDocument(
  canvas: Canvas,
  content: JSONContent,
  structure: DocumentStructure,
  payload: ChapterBuildPayload,
): ChapterPlacementOutcome {
  const timestamp = now();
  const top = [...(content.content ?? [])];

  let targetSection: DocumentSection | undefined = structure.sections.find((s) => s.slot === payload.slot);
  let nextSections = [...structure.sections];

  if (!targetSection) {
    const newSecId = `sec-${payload.slot}`;
    const headingBlockId = `h-${payload.slot}`;
    targetSection = {
      id: newSecId,
      kind: payload.slot === 'abstract' ? 'preliminary' : 'chapter',
      slot: payload.slot,
      title: CHAPTER_SLOT_META[payload.slot].label,
      required: true,
      headingBlockId,
    };
    nextSections = [...nextSections, targetSection];
  }

  const headingBlockId = targetSection.headingBlockId ?? `h-${targetSection.id}`;
  if (targetSection.headingBlockId !== headingBlockId) {
    targetSection = { ...targetSection, headingBlockId };
    nextSections = nextSections.map((s) => (s.id === targetSection!.id ? targetSection! : s));
  }

  const headingTitle = targetSection.number
    ? `${targetSection.number}: ${targetSection.title}`
    : payload.headingText;

  const headingNode: JSONContent = {
    type: 'heading',
    attrs: { level: 1, id: headingBlockId },
    content: [{ type: 'text', text: headingTitle }],
  };

  const stampedBody = payload.bodyBlocks.map((b, idx) => ({
    ...b,
    attrs: {
      ...(b.attrs ?? {}),
      id: typeof b.attrs?.id === 'string' ? b.attrs.id : `${headingBlockId}-b${idx}`,
    },
  }));
  const fullSectionBlocks = [headingNode, ...stampedBody];
  const allBlockIds = [
    headingBlockId,
    ...stampedBody.map((b) => String(b.attrs?.id ?? '')).filter(Boolean),
  ];

  // Scope snapshots include 1-hop neighbors so upstream edits flag this chapter stale.
  const scopeIds = new Set<UUID>(payload.sourceNodeIds);
  for (const e of canvas.edges) {
    if (scopeIds.has(e.source)) scopeIds.add(e.target);
    if (scopeIds.has(e.target)) scopeIds.add(e.source);
  }

  const existingSpan = collectHeadingSpanBlocks(content, headingBlockId);
  const existingRegion = structure.regions.find(
    (r) => r.headingBlockId === headingBlockId || (targetSection && r.sectionId === targetSection.id),
  );
  const wordCount = targetSection ? (sectionWordCounts(content, [targetSection])[targetSection.id] ?? 0) : 0;

  // Require explicit diff confirmation whenever existing non-template prose is present!
  if (existingSpan.length > 0 && !isUntouchedTemplateSpan(existingSpan) && wordCount > 0) {
    const regionForDiff: AnchoredRegion = existingRegion ?? {
      id: `region-${targetSection.id}`,
      sectionId: targetSection.id,
      headingBlockId,
      blockIds: allBlockIds,
      sourceNodeIds: [...payload.sourceNodeIds],
      sourceLibraryEntryIds: [...payload.sourceLibraryEntryIds],
      nodeSnapshots: buildNodeSnapshots(canvas, [...scopeIds]),
      proseBaselineHash: computeRegionProseHash(content, { headingBlockId, blockIds: allBlockIds }),
      ownership: 'researcher-owned',
      origin: payload.origin,
      syncedAt: timestamp,
    };

    const pendingStructure: DocumentStructure = {
      ...structure,
      kind: 'academic',
      sections: nextSections,
      regions: existingRegion
        ? structure.regions.map((r) =>
            r.id === existingRegion.id
              ? {
                  ...r,
                  sourceNodeIds: [...payload.sourceNodeIds],
                  sourceLibraryEntryIds: [...payload.sourceLibraryEntryIds],
                }
              : r,
          )
        : [...structure.regions, regionForDiff],
    };

    const preview = buildRegionDiffPreview(canvas, content, regionForDiff, {
      blocks: fullSectionBlocks,
      origin: payload.origin,
      ...(payload.aiModel ? { aiModel: payload.aiModel } : {}),
    });

    if (preview) {
      return { kind: 'needs-diff', preview, pendingStructure };
    }
  }

  // Direct insertion (either replacing untouched hint span or appending new chapter).
  if (existingSpan.length > 0) {
    const startIdx = top.findIndex((b) => b.attrs?.id === headingBlockId);
    if (startIdx !== -1) {
      top.splice(startIdx, existingSpan.length, ...fullSectionBlocks);
    } else {
      top.push(...fullSectionBlocks);
    }
  } else {
    top.push(...fullSectionBlocks);
  }

  const nextContent: JSONContent = { type: 'doc', content: top };
  const newRegion: AnchoredRegion = {
    id: existingRegion?.id ?? `region-${targetSection.id}`,
    sectionId: targetSection.id,
    headingBlockId,
    blockIds: allBlockIds,
    sourceNodeIds: [...payload.sourceNodeIds],
    sourceLibraryEntryIds: [...payload.sourceLibraryEntryIds],
    nodeSnapshots: buildNodeSnapshots(canvas, [...scopeIds]),
    proseBaselineHash: computeRegionProseHash(nextContent, { headingBlockId, blockIds: allBlockIds }),
    ownership: 'generated',
    origin: payload.origin,
    ...(payload.aiModel ? { aiModel: payload.aiModel } : {}),
    syncedAt: timestamp,
  };

  const nextRegions = existingRegion
    ? structure.regions.map((r) => (r.id === existingRegion.id ? newRegion : r))
    : [...structure.regions, newRegion];

  const nextStructure: DocumentStructure = {
    ...structure,
    kind: 'academic',
    sections: nextSections,
    regions: nextRegions,
  };

  return {
    kind: 'applied',
    content: nextContent,
    structure: nextStructure,
    headingBlockId,
  };
}
