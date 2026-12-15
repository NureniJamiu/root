/**
 * The sources a document cites, as a BibTeX file, in order of first mention.
 * Ideas without a recorded source are left out. Pure.
 */

import type { JSONContent } from '@tiptap/core';

import type { Node } from '../../data';
import { bibKey, bibtexEntry } from '../../lib/citation';
import type { ReferenceSource } from '../../lib/citation';

import { FootnoteRegistry, citationTarget } from './notes';
import type { CitationTarget, LibraryCitationEntry } from './notes';

/** Citation targets `doc` mentions or embeds, in reading order. */
function citedTargets(doc: JSONContent): CitationTarget[] {
  const targets: CitationTarget[] = [];
  const visit = (node: JSONContent): void => {
    const target = citationTarget(node);
    if (target) targets.push(target);
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return targets;
}

/** BibTeX entries for every cited idea or Evidence Library entry that has a source; the count is 0 when none do. */
export function documentToBibtex(
  content: JSONContent,
  ideas: ReadonlyMap<string, Node>,
  library: ReadonlyMap<string, LibraryCitationEntry> = new Map(),
): { text: string; count: number } {
  const registry = new FootnoteRegistry(ideas, library);
  const taken = new Set<string>();
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const target of citedTargets(content)) {
    const source: ReferenceSource | undefined =
      target.kind === 'library'
        ? registry.sourceOfLibrary(target.entryId)
        : registry.sourceOfIdea(ideas.get(target.id));
    if (!source) continue;
    const same = JSON.stringify(source);
    if (seen.has(same)) continue;
    seen.add(same);
    entries.push(bibtexEntry(source, bibKey(source, taken)));
  }
  return { text: entries.length > 0 ? `${entries.join('\n\n')}\n` : '', count: entries.length };
}
