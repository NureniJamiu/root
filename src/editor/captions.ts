/**
 * Figure and table captions, automatic numbering, and cross-references.
 *
 * The document stores captions and stable target ids on its blocks:
 *
 *   - a `figure` block (an image with a caption) or an `image` carrying a
 *     non-empty `caption` attribute is a numbered Figure;
 *   - a `table` carrying a non-empty `caption` attribute is a numbered Table;
 *   - a `crossRef` inline node stores the target block's `targetId`, its
 *     `targetType` (`figure` or `table`), and the label it last displayed.
 *
 * Numbers are never persisted as authoritative state. Every function here
 * walks the current document in reading order, so moving blocks automatically
 * renumbers figures, tables, lists of figures/tables and every reference.
 * Pure and React-free so the browser editor, exporters and tests share it.
 */

import type { JSONContent } from '@tiptap/core';

import { CROSS_REF, FIGURE } from './links';

export type CaptionKind = 'figure' | 'table';

export interface CaptionEntry {
  readonly kind: CaptionKind;
  /** 1-based number within its own kind (`Figure 1`, `Table 2`). */
  readonly number: number;
  readonly id: string;
  readonly caption: string;
  /** e.g. `Figure 2` or `Table 1`. */
  readonly label: string;
}

export interface CaptionIndex {
  readonly figures: readonly CaptionEntry[];
  readonly tables: readonly CaptionEntry[];
  readonly all: readonly CaptionEntry[];
  /** Stable block id (or deterministic fallback) → entry. */
  readonly byId: ReadonlyMap<string, CaptionEntry>;
}

export interface CrossRefTargetAttrs {
  readonly targetId: string | null;
  readonly kind: CaptionKind | null;
  readonly label: string;
}

export interface CrossRefResolution {
  readonly resolved: boolean;
  readonly targetId: string | null;
  readonly kind: CaptionKind;
  readonly number: number | null;
  readonly label: string;
  readonly caption: string;
}

const KIND_LABEL: Record<CaptionKind, string> = { figure: 'Figure', table: 'Table' };

function attrsOf(node: JSONContent): Record<string, unknown> {
  return (node.attrs ?? {}) as Record<string, unknown>;
}

function plainCaption(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (!value || typeof value !== 'object') return '';
  const parts: string[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const obj = node as JSONContent;
    if (obj.type === 'text' && typeof obj.text === 'string') parts.push(obj.text);
    else if (obj.type === 'hardBreak') parts.push(' ');
    else if (obj.type === 'ideaRef' || obj.type === 'sourceRef') parts.push(String(obj.attrs?.label ?? ''));
    for (const child of obj.content ?? []) visit(child);
  };
  visit(value);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Caption text stored on a figure/image/table block (plain text). */
export function captionOf(node: JSONContent): string {
  const attrs = attrsOf(node);
  return plainCaption(attrs.caption);
}

/** The image node inside a `figure` block, or the image itself. */
export function figureImageOf(node: JSONContent): JSONContent | null {
  if (node.type === 'image') return node;
  if (node.type !== FIGURE) return null;
  const find = (candidate: JSONContent): JSONContent | null => {
    if (candidate.type === 'image') return candidate;
    for (const child of candidate.content ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const nested = find(node);
  if (nested) return nested;
  // Some documents store the image fields directly on the figure block.
  const src = attrsOf(node).src;
  if (typeof src === 'string' && src.trim()) {
    return {
      type: 'image',
      attrs: {
        ...attrsOf(node),
        src,
        alt: attrsOf(node).alt ?? '',
      },
    };
  }
  return null;
}

/** Whether `node` is a figure block: explicit `figure` or captioned `image`. */
export function isFigureBlock(node: JSONContent): boolean {
  if (node.type === FIGURE) return true;
  return node.type === 'image' && captionOf(node).length > 0;
}

/** Whether `node` is a captioned table. */
export function isTableBlock(node: JSONContent): boolean {
  return node.type === 'table' && captionOf(node).length > 0;
}

export function captionKindOf(node: JSONContent): CaptionKind | null {
  if (isFigureBlock(node)) return 'figure';
  if (isTableBlock(node)) return 'table';
  return null;
}

function stableIdOf(node: JSONContent, kind: CaptionKind, number: number): string {
  const attrs = attrsOf(node);
  for (const key of ['id', 'blockId', 'name']) {
    const raw = attrs[key];
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  if (node.type === FIGURE) {
    const imageId = figureImageOf(node)?.attrs?.id;
    if (typeof imageId === 'string' && imageId.trim()) return imageId.trim();
  }
  return `${kind}-${number}`;
}

/** Walk the document in reading order and number every figure and table. */
export function analyzeCaptions(content: JSONContent): CaptionIndex {
  const figures: CaptionEntry[] = [];
  const tables: CaptionEntry[] = [];
  const all: CaptionEntry[] = [];
  const byId = new Map<string, CaptionEntry>();

  const visit = (node: JSONContent): void => {
    const kind = captionKindOf(node);
    if (kind) {
      const number = (kind === 'figure' ? figures.length : tables.length) + 1;
      const entry: CaptionEntry = {
        kind,
        number,
        id: stableIdOf(node, kind, number),
        caption: captionOf(node),
        label: `${KIND_LABEL[kind]} ${number}`,
      };
      if (kind === 'figure') figures.push(entry);
      else tables.push(entry);
      all.push(entry);
      if (!byId.has(entry.id)) byId.set(entry.id, entry);
      // A figure block wraps its image; do not count the same image again.
      if (kind === 'figure') return;
    }
    for (const child of node.content ?? []) visit(child);
  };
  visit(content);

  return { figures, tables, all, byId };
}

/** Find the caption entry belonging to a specific image/table/figure node. */
export function captionEntryForNode(index: CaptionIndex, node: JSONContent): CaptionEntry | null {
  const kind = captionKindOf(node);
  if (!kind) return null;
  const attrs = attrsOf(node);
  const id = typeof attrs.id === 'string' && attrs.id.trim() ? attrs.id.trim() : null;
  if (id) {
    const byId = index.byId.get(id);
    if (byId && byId.kind === kind) return byId;
  }
  const caption = captionOf(node);
  return index.all.find((e) => e.kind === kind && e.caption === caption) ?? null;
}

export function formatCaption(entry: CaptionEntry): string {
  return entry.caption ? `${entry.label}: ${entry.caption}` : entry.label;
}

export function listOfFigures(content: JSONContent): readonly CaptionEntry[] {
  return analyzeCaptions(content).figures;
}

export function listOfTables(content: JSONContent): readonly CaptionEntry[] {
  return analyzeCaptions(content).tables;
}

/* -------------------------------------------------------------------------- */
/* Cross-references                                                           */
/* -------------------------------------------------------------------------- */

function rawAttrs(nodeOrAttrs: JSONContent | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!nodeOrAttrs || typeof nodeOrAttrs !== 'object') return {};
  if ('attrs' in nodeOrAttrs && nodeOrAttrs.attrs && typeof nodeOrAttrs.attrs === 'object') {
    return nodeOrAttrs.attrs as Record<string, unknown>;
  }
  return nodeOrAttrs as Record<string, unknown>;
}

function normalizeKind(raw: unknown): CaptionKind | null {
  if (raw === 'figure' || raw === 'fig') return 'figure';
  if (raw === 'table' || raw === 'tab') return 'table';
  return null;
}

/** Read the target fields from a `crossRef` node (accepting common aliases). */
export function crossRefTarget(nodeOrAttrs: JSONContent | Record<string, unknown> | null | undefined): CrossRefTargetAttrs {
  const attrs = rawAttrs(nodeOrAttrs);
  const targetRaw = attrs.targetId ?? attrs.target ?? attrs.blockId ?? attrs.refId;
  const targetId = typeof targetRaw === 'string' && targetRaw.trim() ? targetRaw.trim() : null;
  const kindRaw = attrs.targetType ?? attrs.kind ?? attrs.targetKind ?? attrs.refType;
  const kind = normalizeKind(kindRaw);
  const labelRaw = attrs.label ?? attrs.text ?? '';
  const label = typeof labelRaw === 'string' ? labelRaw.trim() : '';
  return { targetId, kind, label };
}

/** Resolve one `crossRef` against the current document numbering. */
export function resolveCrossReference(
  nodeOrAttrs: JSONContent | Record<string, unknown> | null | undefined,
  index: CaptionIndex,
): CrossRefResolution {
  const target = crossRefTarget(nodeOrAttrs);
  const entry = target.targetId ? index.byId.get(target.targetId) : undefined;
  if (entry) {
    return {
      resolved: true,
      targetId: target.targetId,
      kind: entry.kind,
      number: entry.number,
      label: entry.label,
      caption: entry.caption,
    };
  }
  const kind = target.kind ?? 'figure';
  return {
    resolved: false,
    targetId: target.targetId,
    kind,
    number: null,
    label: target.label || `${KIND_LABEL[kind]} ?`,
    caption: '',
  };
}

/** The text a cross-reference displays, e.g. `Table 2` or `Figure 1`. */
export function crossRefText(
  nodeOrAttrs: JSONContent | Record<string, unknown> | null | undefined,
  index: CaptionIndex,
): string {
  return resolveCrossReference(nodeOrAttrs, index).label;
}

/** The LaTeX label key for a figure/table target. */
export function latexCaptionLabel(kind: CaptionKind, id: string): string {
  const prefix = kind === 'figure' ? 'fig' : 'tab';
  const safe = id.replace(/[^A-Za-z0-9:._-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
  return `${prefix}:${safe}`;
}

/**
 * Clone the document with resolved `number`/`label` fields on captions and
 * resolved labels on cross-references. The stored source document is untouched;
 * this is what renderers/tests can inspect after reordering.
 */
export function resolveDocumentReferences(content: JSONContent): {
  readonly content: JSONContent;
  readonly captions: CaptionIndex;
} {
  const captions = analyzeCaptions(content);

  const clone = (node: JSONContent): JSONContent => {
    let attrs = node.attrs;
    if (node.type === CROSS_REF) {
      const resolution = resolveCrossReference(node, captions);
      attrs = {
        ...(attrs ?? {}),
        targetId: resolution.targetId,
        targetType: resolution.kind,
        resolvedLabel: resolution.label,
        resolvedNumber: resolution.number,
        resolved: resolution.resolved,
        label: resolution.label,
      };
    } else if (captionKindOf(node)) {
      const entry = captionEntryForNode(captions, node);
      if (entry) {
        attrs = {
          ...(attrs ?? {}),
          id: typeof node.attrs?.id === 'string' && node.attrs.id ? node.attrs.id : entry.id,
          number: entry.number,
          label: entry.label,
        };
      }
    }
    const next: JSONContent = { ...node };
    if (attrs) next.attrs = attrs;
    if (node.content) next.content = node.content.map(clone);
    return next;
  };

  return { content: clone(content), captions };
}

/** Convenience wrapper returning just the renumbered/resolved clone. */
export function renumberCaptions(content: JSONContent): JSONContent {
  return resolveDocumentReferences(content).content;
}

/** Convenience wrapper returning both generated lists. */
export function captionLists(content: JSONContent): {
  readonly figures: readonly CaptionEntry[];
  readonly tables: readonly CaptionEntry[];
} {
  const { figures, tables } = analyzeCaptions(content);
  return { figures, tables };
}
