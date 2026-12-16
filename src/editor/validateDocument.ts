/**
 * Deterministic document structure, formatting, and citation completeness
 * validator (§9g, §0.2, §10b-B).
 *
 * Pure and zero-AI: runs over a document's ProseMirror `JSONContent`,
 * `DocumentStructure`, and confirmed `FormattingProfile`. Unconfirmed
 * (`status === 'proposed'`) profiles are never enforced until the researcher
 * confirms them (§0.3).
 */

import type { JSONContent } from '@tiptap/core';

import type { Node } from '../data';
import { FootnoteRegistry, citationTarget } from './export/notes';
import type { LibraryCitationEntry } from './export/notes';
import type { FormattingProfile } from './formattingProfile';
import { countWords } from './links';
import { headingPlainText, sectionWordCounts } from './structure';
import type { DocumentStructure, SectionSlot } from './structure';

export type DocumentValidationKind =
  | 'missing-required-section'
  | 'empty-required-section'
  | 'section-order'
  | 'heading-hierarchy-skip'
  | 'abstract-word-limit'
  | 'total-word-limit'
  | 'incomplete-citation-metadata';

export interface DocumentValidationIssue {
  readonly id: string;
  readonly kind: DocumentValidationKind;
  readonly label: string;
  readonly hint: string;
  readonly slot?: SectionSlot;
  readonly headingBlockId?: string | null;
}

const SLOT_LABELS: Record<SectionSlot, string> = {
  'title-page': 'Title Page',
  abstract: 'Abstract',
  acknowledgements: 'Acknowledgements',
  introduction: 'Introduction',
  'literature-review': 'Literature Review',
  framework: 'Theoretical / Conceptual Framework',
  methodology: 'Methodology',
  'results-discussion': 'Results & Discussion',
  conclusion: 'Conclusion',
  references: 'References',
  appendix: 'Appendix',
  custom: 'Section',
};

const SLOT_KEYWORDS: Record<SectionSlot, RegExp> = {
  'title-page': /\btitle\b/i,
  abstract: /\babstract\b/i,
  acknowledgements: /\backnowledg/i,
  introduction: /\bintroduction\b|\bchapter\s+(?:1|one)\b/i,
  'literature-review': /\bliterature\b|\brelated\s+work\b|\bchapter\s+(?:2|two)\b/i,
  framework: /\bframework\b/i,
  methodology: /\bmethod/i,
  'results-discussion': /\bresult|\bdiscussion\b|\bfinding/i,
  conclusion: /\bconclusion|\bsummary\b|\brecommendation/i,
  references: /\breference|\bbibliograph|\bworks\s+cited/i,
  appendix: /\bappendi/i,
  custom: /.+/,
};

export interface ValidateDocumentInput {
  readonly content: JSONContent;
  readonly structure: DocumentStructure;
  readonly profile: FormattingProfile | null;
  readonly ideas?: ReadonlyMap<string, Node>;
  readonly library?: ReadonlyMap<string, LibraryCitationEntry>;
}

export function validateDocumentFormatting({
  content,
  structure,
  profile,
  ideas = new Map(),
  library = new Map(),
}: ValidateDocumentInput): DocumentValidationIssue[] {
  const issues: DocumentValidationIssue[] = [];
  const topBlocks = content.content ?? [];

  // 1. Heading-hierarchy jumps (applies whenever a confirmed profile is active or in academic documents).
  if ((profile && profile.status === 'confirmed') || structure.kind === 'academic') {
    let prevLevel: number | null = null;
    topBlocks.forEach((b, idx) => {
      if (b.type !== 'heading') return;
      const level = Number(b.attrs?.level) || 1;
      if (prevLevel !== null && level > prevLevel + 1) {
        const title = headingPlainText(b) || 'Untitled heading';
        issues.push({
          id: `heading-skip-${idx}`,
          kind: 'heading-hierarchy-skip',
          label: `Skipped heading level (H${prevLevel} → H${level}) at “${title}”`,
          hint: `Use H${prevLevel + 1} instead of jumping straight from H${prevLevel} to H${level}.`,
          headingBlockId: typeof b.attrs?.id === 'string' ? b.attrs.id : null,
        });
      }
      prevLevel = level;
    });
  }

  // 2. Citation metadata completeness check (§10b-B).
  if (ideas.size > 0 || library.size > 0) {
    const registry = new FootnoteRegistry(ideas, library);
    const checkedKeys = new Set<string>();
    const visit = (node: JSONContent): void => {
      const target = citationTarget(node);
      if (target) {
        const key = target.kind === 'library' ? `lib:${target.entryId}` : `idea:${target.id}`;
        if (!checkedKeys.has(key)) {
          checkedKeys.add(key);
          const source =
            target.kind === 'library'
              ? registry.sourceOfLibrary(target.entryId)
              : registry.sourceOfIdea(ideas.get(target.id));
          if (source) {
            const missing: string[] = [];
            if (!source.title?.trim()) missing.push('title');
            if (!source.authors || source.authors.length === 0) missing.push('author');
            if (!source.published?.trim()) missing.push('year');
            if (missing.length > 0) {
              const display =
                target.kind === 'library'
                  ? registry.libraryTitleOf(target.entryId, target.label)
                  : registry.titleOf(target.id, target.label);
              issues.push({
                id: `cite-incomplete-${key}`,
                kind: 'incomplete-citation-metadata',
                label: `Incomplete reference metadata on “${display}”`,
                hint: `Missing ${missing.join(', ')} for formal bibliography formatting.`,
              });
            }
          }
        }
      }
      for (const c of node.content ?? []) visit(c);
    };
    visit(content);
  }

  // Profile-specific institutional checks run ONLY when `profile.status === 'confirmed'` (§0.3).
  if (!profile || profile.status !== 'confirmed') {
    return issues;
  }

  const { rules } = profile;
  const headingsInDoc = topBlocks
    .map((b, idx) => ({
      block: b,
      idx,
      id: typeof b.attrs?.id === 'string' ? b.attrs.id : null,
      text: b.type === 'heading' ? headingPlainText(b) : '',
    }))
    .filter((x) => x.block.type === 'heading');

  const countsBySecId = sectionWordCounts(content, structure.sections);
  const foundPositions: Array<{ slot: SectionSlot; docIndex: number }> = [];

  for (const requiredSlot of rules.requiredSlots) {
    const label = SLOT_LABELS[requiredSlot];
    const structSec = structure.sections.find((s) => s.slot === requiredSlot);
    const byIdMatch =
      structSec?.headingBlockId
        ? headingsInDoc.find((h) => h.id === structSec.headingBlockId)
        : undefined;
    const byKeywordMatch = !byIdMatch
      ? headingsInDoc.find((h) => SLOT_KEYWORDS[requiredSlot].test(h.text))
      : undefined;
    const matchedHeading = byIdMatch ?? byKeywordMatch;

    if (!matchedHeading) {
      issues.push({
        id: `missing-slot-${requiredSlot}`,
        kind: 'missing-required-section',
        slot: requiredSlot,
        label: `Missing required section: ${label}`,
        hint: `Institutional profile “${profile.name}” requires a ${label} heading.`,
      });
      continue;
    }

    foundPositions.push({ slot: requiredSlot, docIndex: matchedHeading.idx });

    // Compute body word count under this heading.
    let bodyWords = 0;
    if (structSec && byIdMatch) {
      bodyWords = countsBySecId[structSec.id] ?? 0;
    } else {
      const anchorLevel = Number(matchedHeading.block.attrs?.level) || 1;
      for (let i = matchedHeading.idx + 1; i < topBlocks.length; i++) {
        const b = topBlocks[i]!;
        if (b.type === 'heading' && (Number(b.attrs?.level) || 1) <= anchorLevel) break;
        bodyWords += countWords({ type: 'doc', content: [b] });
      }
    }

    if (bodyWords === 0) {
      issues.push({
        id: `empty-slot-${requiredSlot}`,
        kind: 'empty-required-section',
        slot: requiredSlot,
        headingBlockId: matchedHeading.id,
        label: `Empty required section: ${label}`,
        hint: `Add body prose under “${matchedHeading.text || label}”.`,
      });
    }

    if (requiredSlot === 'abstract' && rules.abstractMaxWords !== null && bodyWords > rules.abstractMaxWords) {
      issues.push({
        id: 'abstract-word-limit',
        kind: 'abstract-word-limit',
        slot: 'abstract',
        headingBlockId: matchedHeading.id,
        label: `Abstract exceeds word limit (${bodyWords} / ${rules.abstractMaxWords} words)`,
        hint: `Shorten the Abstract by ${bodyWords - rules.abstractMaxWords} words to satisfy “${profile.name}”.`,
      });
    }
  }

  // Check section ordering across present required sections.
  for (let i = 1; i < foundPositions.length; i++) {
    if (foundPositions[i]!.docIndex < foundPositions[i - 1]!.docIndex) {
      issues.push({
        id: `section-order-${foundPositions[i]!.slot}`,
        kind: 'section-order',
        slot: foundPositions[i]!.slot,
        label: `${SLOT_LABELS[foundPositions[i]!.slot]} appears before ${SLOT_LABELS[foundPositions[i - 1]!.slot]}`,
        hint: `Reorder sections to match the institutional sequence.`,
      });
      break;
    }
  }

  // Total word count bound.
  const totalWords = countWords(content);
  if (rules.totalMaxWords !== null && totalWords > rules.totalMaxWords) {
    issues.push({
      id: 'total-word-limit',
      kind: 'total-word-limit',
      label: `Document exceeds maximum length (${totalWords} / ${rules.totalMaxWords} words)`,
      hint: `Trim ${totalWords - rules.totalMaxWords} words to meet the institutional limit.`,
    });
  }

  return issues;
}
