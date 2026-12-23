/**
 * Readable line-level diff between two saved document versions.
 *
 * The diff treats each block (paragraph, heading, list item) as a line and
 * uses a classic longest-common-subsequence table, so unchanged paragraphs
 * stay aligned and edits show as removed/added pairs.
 */

import type { JSONContent } from '@tiptap/core';

export interface VersionDiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

export interface VersionDiff {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly lines: readonly VersionDiffLine[];
  readonly added: number;
  readonly removed: number;
}

/** Plain text lines for a ProseMirror document, one line per block. */
export function documentLines(content: JSONContent): string[] {
  const lines: string[] = [];
  const inlineText = (node: JSONContent): string => {
    const parts: string[] = [];
    const visit = (n: JSONContent): void => {
      if (n.type === 'text' && n.text) parts.push(n.text);
      else if (n.type === 'ideaRef' || n.type === 'sourceRef') parts.push(`@${String(n.attrs?.label ?? '')}`);
      else if (n.type === 'image') parts.push(`[Image: ${String(n.attrs?.alt ?? '')}]`);
      for (const child of n.content ?? []) visit(child);
    };
    visit(node);
    return parts.join('').trim();
  };

  const visitBlock = (node: JSONContent): void => {
    if (node.type === 'paragraph' || node.type === 'heading') {
      const text = inlineText(node);
      if (text) lines.push(text);
      return;
    }
    if (node.type === 'codeBlock') {
      const text = (node.content ?? []).map((child) => child.text ?? '').join('');
      for (const line of text.split('\n')) lines.push(line);
      return;
    }
    if (node.type === 'listItem' || node.type === 'taskItem') {
      const text = inlineText(node);
      if (text) lines.push(text);
      return;
    }
    for (const child of node.content ?? []) visitBlock(child);
  };
  visitBlock(content);
  return lines;
}

export function diffDocumentVersions(
  fromVersion: number,
  toVersion: number,
  before: JSONContent,
  after: JSONContent,
): VersionDiff {
  const a = documentLines(before);
  const b = documentLines(after);
  const n = a.length;
  const m = b.length;
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const lines: VersionDiffLine[] = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      lines.push({ kind: 'removed', text: a[i]! });
      removed++;
      i++;
    } else {
      lines.push({ kind: 'added', text: b[j]! });
      added++;
      j++;
    }
  }
  while (i < n) {
    lines.push({ kind: 'removed', text: a[i++]! });
    removed++;
  }
  while (j < m) {
    lines.push({ kind: 'added', text: b[j++]! });
    added++;
  }
  return { fromVersion, toVersion, lines, added, removed };
}
