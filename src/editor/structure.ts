/**
 * Structured document model (`schemaVersion = 2`) for the Research Document Studio.
 *
 * Keeps the document's body as one continuous ProseMirror `JSONContent`
 * document while persisting an explicit chapter/preliminary-page tree
 * (`sections`), a block-anchored canvas-object region map (`regions`), and an
 * optional institutional formatting profile reference (`formattingProfileId`).
 *
 * React-free so both the browser and the API server share identical validation,
 * prose hashing, ownership transitions, and lazy v1 -> v2 migration.
 */

import type { JSONContent } from '@tiptap/core';
import { z } from 'zod';

import { IDEA_CARD, IDEA_REF, SOURCE_REF } from './links';

export const DOCUMENT_SCHEMA_VERSION = 2;

export const SECTION_KINDS = ['preliminary', 'chapter', 'section', 'references', 'appendix'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];
export const sectionKindSchema = z.enum(SECTION_KINDS);

export const SECTION_SLOTS = [
  'title-page',
  'abstract',
  'acknowledgements',
  'introduction',
  'literature-review',
  'framework',
  'methodology',
  'results-discussion',
  'conclusion',
  'references',
  'appendix',
  'custom',
] as const;
export type SectionSlot = (typeof SECTION_SLOTS)[number];
export const sectionSlotSchema = z.enum(SECTION_SLOTS);

export const documentSectionSchema = z.object({
  id: z.string().min(1).max(80),
  kind: sectionKindSchema,
  slot: sectionSlotSchema,
  number: z.string().max(40).optional(),
  title: z.string().min(1).max(200),
  required: z.boolean(),
  /** Stable TipTap `UniqueID` of the heading block in `content`, or null if missing from content. */
  headingBlockId: z.string().min(1).max(120).nullable(),
});

export type DocumentSection = z.infer<typeof documentSectionSchema>;

export const nodeSnapshotSchema = z.object({
  fingerprint: z.string().min(1).max(128),
  updatedAt: z.string().max(64),
});

export type NodeSnapshot = z.infer<typeof nodeSnapshotSchema>;

export const regionOwnershipSchema = z.enum(['generated', 'researcher-owned']);
export type RegionOwnership = z.infer<typeof regionOwnershipSchema>;

export const regionOriginSchema = z.enum(['researcher', 'ai']);
export type RegionOrigin = z.infer<typeof regionOriginSchema>;

export const anchoredRegionSchema = z.object({
  id: z.string().min(1).max(80),
  sectionId: z.string().max(80).optional(),
  /** Stable TipTap `UniqueID` of the anchor heading (or lead block) for this region. */
  headingBlockId: z.string().min(1).max(120),
  /** Explicit block `UniqueID`s generated with this region. */
  blockIds: z.array(z.string().min(1).max(120)).max(500),
  /** Canvas node IDs this prose region derives from. */
  sourceNodeIds: z.array(z.string().uuid()).max(200),
  /** Accepted Evidence Library entry IDs cited or synthesized in this region. */
  sourceLibraryEntryIds: z.array(z.string().uuid()).max(200).default([]),
  /** Semantic fingerprints of `sourceNodeIds` recorded when the region was generated or reviewed. */
  nodeSnapshots: z.record(z.string(), nodeSnapshotSchema),
  /** Deterministic hash of the generated prose + citations; edits move ownership to `researcher-owned`. */
  proseBaselineHash: z.string().min(1).max(128),
  ownership: regionOwnershipSchema,
  origin: regionOriginSchema,
  aiModel: z.string().max(120).optional(),
  syncedAt: z.string().max(64),
});

export type AnchoredRegion = z.infer<typeof anchoredRegionSchema>;

export const documentStructureSchema = z.object({
  kind: z.enum(['freeform', 'academic']),
  templateId: z.string().max(80).optional(),
  sections: z.array(documentSectionSchema).max(120),
  regions: z.array(anchoredRegionSchema).max(300),
  formattingProfileId: z.string().uuid().nullable().default(null),
});

export type DocumentStructure = z.infer<typeof documentStructureSchema>;

/** Default v2 structure for freeform and legacy v1 documents. */
export function emptyDocumentStructure(): DocumentStructure {
  return {
    kind: 'freeform',
    sections: [],
    regions: [],
    formattingProfileId: null,
  };
}

/** Hydrate a stored `structure` JSON string or object; migrates legacy v1 (`null`/`undefined`) to freeform v2. */
export function migrateDocumentStructure(raw: unknown): DocumentStructure {
  if (raw === null || raw === undefined || raw === '') return emptyDocumentStructure();
  let parsedInput: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsedInput = JSON.parse(raw);
    } catch {
      return emptyDocumentStructure();
    }
  }
  const parsed = documentStructureSchema.safeParse(parsedInput);
  return parsed.success ? parsed.data : emptyDocumentStructure();
}

/* -------------------------------------------------------------------------- */
/* Deterministic block hashing & section spans                                */
/* -------------------------------------------------------------------------- */

/** Fast deterministic 64-bit FNV-1a hex hash (dual 32-bit lanes, pure JS). */
export function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function serializeBlockContent(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === IDEA_REF) return `@idea:${String(node.attrs?.id ?? '')}`;
  if (node.type === SOURCE_REF) {
    return `@src:${String(node.attrs?.entryId ?? '')}:${String(node.attrs?.page ?? '')}`;
  }
  if (node.type === IDEA_CARD) return `@card:${String(node.attrs?.nodeId ?? '')}`;
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? []).map(serializeBlockContent).join(' ');
}

function blockWords(node: JSONContent): number {
  let words = 0;
  const visit = (n: JSONContent): void => {
    if (n.type === 'text' && n.text) words += n.text.split(/\s+/).filter(Boolean).length;
    if (n.type === IDEA_REF || n.type === SOURCE_REF) words += 1;
    for (const c of n.content ?? []) visit(c);
  };
  visit(node);
  return words;
}

/**
 * Collect the top-level ProseMirror blocks belonging to a heading block ID:
 * starts at the heading with `attrs.id === headingBlockId` and continues until
 * the next heading of equal or higher hierarchy (`level <= anchorLevel`).
 */
export function collectHeadingSpanBlocks(content: JSONContent, headingBlockId: string): JSONContent[] {
  const top = content.content ?? [];
  const startIdx = top.findIndex((b) => b.attrs?.id === headingBlockId);
  if (startIdx === -1) return [];
  const startNode = top[startIdx]!;
  if (startNode.type !== 'heading') return [startNode];
  const anchorLevel = Number(startNode.attrs?.level) || 2;
  const span: JSONContent[] = [startNode];
  for (let i = startIdx + 1; i < top.length; i++) {
    const b = top[i]!;
    if (b.type === 'heading' && (Number(b.attrs?.level) || 2) <= anchorLevel) break;
    span.push(b);
  }
  return span;
}

/** Collect the blocks covered by an `AnchoredRegion`. */
export function collectRegionBlocks(
  content: JSONContent,
  region: Pick<AnchoredRegion, 'headingBlockId' | 'blockIds'>,
): JSONContent[] {
  const byHeading = collectHeadingSpanBlocks(content, region.headingBlockId);
  if (byHeading.length > 0) return byHeading;
  if (region.blockIds.length === 0) return [];
  const wanted = new Set(region.blockIds);
  const found: JSONContent[] = [];
  const visit = (n: JSONContent): void => {
    if (typeof n.attrs?.id === 'string' && wanted.has(n.attrs.id)) {
      found.push(n);
      return;
    }
    for (const c of n.content ?? []) visit(c);
  };
  visit(content);
  return found;
}

/** Deterministic normalized prose + citation hash for an `AnchoredRegion`. */
export function computeRegionProseHash(
  content: JSONContent,
  region: Pick<AnchoredRegion, 'headingBlockId' | 'blockIds'>,
): string {
  const blocks = collectRegionBlocks(content, region);
  const normalized = blocks
    .map((b) => `${b.type}:${serializeBlockContent(b).replace(/\s+/g, ' ').trim()}`)
    .join('\n');
  return stableHash(normalized);
}

/** Plain heading text extracted from a heading `JSONContent` node. */
export function headingPlainText(node: JSONContent): string {
  const parts: string[] = [];
  const visit = (n: JSONContent): void => {
    if (n.type === 'text' && n.text) parts.push(n.text);
    else if (n.type === IDEA_REF || n.type === SOURCE_REF) parts.push(String(n.attrs?.label ?? ''));
    for (const c of n.content ?? []) visit(c);
  };
  visit(node);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Reconcile a document's `DocumentStructure` against edited ProseMirror `content`:
 *   1. Keeps `section.headingBlockId` pointed at its heading (marking `null` if
 *      the researcher deleted that heading from the editor).
 *   2. Automatically transitions any `'generated'` region whose current block
 *      prose differs from `proseBaselineHash` to `'researcher-owned'` (§9f).
 */
export function reconcileStructureWithContent(
  content: JSONContent,
  structure: DocumentStructure,
): DocumentStructure {
  if (structure.sections.length === 0 && structure.regions.length === 0) return structure;

  const headingsById = new Map<string, JSONContent>();
  for (const b of content.content ?? []) {
    if (b.type === 'heading' && typeof b.attrs?.id === 'string') {
      headingsById.set(b.attrs.id, b);
    }
  }

  let changed = false;
  const sections = structure.sections.map((sec) => {
    if (!sec.headingBlockId) return sec;
    const h = headingsById.get(sec.headingBlockId);
    if (!h) {
      changed = true;
      return { ...sec, headingBlockId: null };
    }
    return sec;
  });

  const regions = structure.regions.map((reg) => {
    const blocks = collectRegionBlocks(content, reg);
    if (blocks.length === 0) return reg;
    const currentHash = computeRegionProseHash(content, reg);
    if (reg.ownership === 'generated' && currentHash !== reg.proseBaselineHash) {
      changed = true;
      return { ...reg, ownership: 'researcher-owned' as const };
    }
    return reg;
  });

  return changed ? { ...structure, sections, regions } : structure;
}

/** Compute exact word counts per `DocumentSection` (excluding the heading line itself). */
export function sectionWordCounts(
  content: JSONContent,
  sections: readonly DocumentSection[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const sec of sections) {
    if (!sec.headingBlockId) {
      out[sec.id] = 0;
      continue;
    }
    const span = collectHeadingSpanBlocks(content, sec.headingBlockId);
    // Exclude the heading line (`span[0]`) so an untouched heading has 0 body words.
    const bodyBlocks = span.slice(1);
    out[sec.id] = bodyBlocks.reduce((sum, b) => sum + blockWords(b), 0);
  }
  return out;
}

/** Build a heading + placeholder block pair for inserting a missing `DocumentSection` into `content`. */
export function buildSectionBlocks(section: DocumentSection, hintText?: string): {
  readonly headingBlockId: string;
  readonly blocks: JSONContent[];
} {
  const headingBlockId = section.headingBlockId ?? `sec-${section.id}`;
  const headingTitle = section.number ? `${section.number}: ${section.title}` : section.title;
  const level = section.kind === 'section' ? 2 : 1;
  const blocks: JSONContent[] = [
    {
      type: 'heading',
      attrs: { level, id: headingBlockId },
      content: [{ type: 'text', text: headingTitle }],
    },
    {
      type: 'paragraph',
      attrs: { id: `${headingBlockId}-p1` },
      content: hintText ? [{ type: 'text', text: hintText, marks: [{ type: 'italic' }] }] : [],
    },
  ];
  return { headingBlockId, blocks };
}
