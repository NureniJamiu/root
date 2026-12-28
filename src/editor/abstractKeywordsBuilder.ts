/**
 * Abstract, Keywords, and Research Highlights Builder for Document Studio (§9g).
 *
 * Implements structured manuscript metadata management:
 * - Structured/unstructured abstract with configurable word limits and section-based derivation.
 * - Indexed research keywords with case-insensitive normalization and deduplication.
 * - Authoritative journal research highlights (e.g. Elsevier 3-5 bullet points, max 85 chars each).
 * - Live validation for word/character/item limits with clear error/warning messages.
 * - Title page and submission package sync formatters producing standard TipTap JSONContent.
 *
 * Dependency-free and React-free so both client and server can validate and format.
 */

import type { JSONContent } from '@tiptap/core';

import { countWords } from './links';
import type { DocumentSection } from './structure';

export interface SubmissionAuthor {
  readonly name: string;
  readonly affiliation: string;
  readonly email?: string | null;
  readonly corresponding?: boolean;
}

export interface ManuscriptHighlight {
  readonly id: string;
  readonly text: string;
  readonly order: number;
}

export interface StructuredAbstractSection {
  readonly label: 'Background' | 'Objectives' | 'Methods' | 'Results' | 'Conclusions' | string;
  readonly text: string;
}

export interface MetadataBuilderLimits {
  readonly titleMaxWords?: number; // default 25
  readonly abstractMaxWords?: number; // default 250
  readonly minKeywords?: number; // default 3
  readonly maxKeywords?: number; // default 8
  readonly minHighlights?: number; // default 3
  readonly maxHighlights?: number; // default 5
  readonly highlightMaxChars?: number; // default 85 (standard publisher limit)
  readonly highlightMaxWords?: number; // default 20
}

export interface ManuscriptMetadataBuilderState {
  readonly title: string;
  readonly abstractType: 'unstructured' | 'structured';
  readonly abstractText: string;
  readonly structuredAbstract?: readonly StructuredAbstractSection[];
  readonly keywords: readonly string[];
  readonly highlights: readonly ManuscriptHighlight[];
  readonly limits?: MetadataBuilderLimits;
}

export interface MetadataValidationViolation {
  readonly field: 'title' | 'abstract' | 'keywords' | 'highlights';
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface MetadataValidationResult {
  readonly valid: boolean;
  readonly violations: readonly MetadataValidationViolation[];
  readonly stats: {
    readonly titleWords: number;
    readonly abstractWords: number;
    readonly keywordCount: number;
    readonly highlightCount: number;
    readonly highlightCharLengths: readonly number[];
  };
}

/**
 * Clean, trim, normalize, and deduplicate author keywords.
 */
export function cleanKeywords(keywords: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keywords) {
    const trimmed = raw.trim().replace(/^[,;.]+|[,;.]+$/g, '');
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Live validation of manuscript title, abstract, keywords, and highlights.
 */
export function validateManuscriptMetadata(
  state: ManuscriptMetadataBuilderState,
): MetadataValidationResult {
  const violations: MetadataValidationViolation[] = [];
  const limits = state.limits ?? {};

  const titleMaxWords = limits.titleMaxWords ?? 25;
  const abstractMaxWords = limits.abstractMaxWords ?? 250;
  const minKeywords = limits.minKeywords ?? 3;
  const maxKeywords = limits.maxKeywords ?? 8;
  const minHighlights = limits.minHighlights ?? 3;
  const maxHighlights = limits.maxHighlights ?? 5;
  const highlightMaxChars = limits.highlightMaxChars ?? 85;

  // Title validation
  const titleWords = state.title.trim().split(/\s+/).filter(Boolean).length;
  if (!state.title.trim()) {
    violations.push({
      field: 'title',
      severity: 'error',
      message: 'Manuscript title is required.',
    });
  } else if (titleWords > titleMaxWords) {
    violations.push({
      field: 'title',
      severity: 'warning',
      message: `Title exceeds recommended limit (${titleWords} > ${titleMaxWords} words).`,
    });
  }

  // Abstract validation
  let abstractWords = 0;
  if (state.abstractType === 'structured' && state.structuredAbstract && state.structuredAbstract.length > 0) {
    const combined = state.structuredAbstract.map((s) => s.text).join(' ');
    abstractWords = combined.trim().split(/\s+/).filter(Boolean).length;
  } else {
    abstractWords = state.abstractText.trim().split(/\s+/).filter(Boolean).length;
  }

  if (abstractWords === 0) {
    violations.push({
      field: 'abstract',
      severity: 'error',
      message: 'Manuscript abstract cannot be empty.',
    });
  } else if (abstractWords > abstractMaxWords) {
    violations.push({
      field: 'abstract',
      severity: 'error',
      message: `Abstract exceeds limit (${abstractWords} > ${abstractMaxWords} words).`,
    });
  }

  // Keywords validation
  const cleanedKeywords = cleanKeywords(state.keywords);
  if (cleanedKeywords.length < minKeywords) {
    violations.push({
      field: 'keywords',
      severity: 'warning',
      message: `Provide at least ${minKeywords} keywords (currently ${cleanedKeywords.length}).`,
    });
  } else if (cleanedKeywords.length > maxKeywords) {
    violations.push({
      field: 'keywords',
      severity: 'warning',
      message: `Keywords exceed maximum recommended limit of ${maxKeywords} (currently ${cleanedKeywords.length}).`,
    });
  }

  // Highlights validation
  const highlightLengths: number[] = [];
  const activeHighlights = state.highlights.filter((h) => h.text.trim().length > 0);
  if (activeHighlights.length > 0) {
    if (activeHighlights.length < minHighlights) {
      violations.push({
        field: 'highlights',
        severity: 'warning',
        message: `Journals typically require at least ${minHighlights} research highlights (currently ${activeHighlights.length}).`,
      });
    } else if (activeHighlights.length > maxHighlights) {
      violations.push({
        field: 'highlights',
        severity: 'warning',
        message: `Maximum recommended research highlights is ${maxHighlights} (currently ${activeHighlights.length}).`,
      });
    }

    for (let i = 0; i < activeHighlights.length; i++) {
      const h = activeHighlights[i]!;
      const len = h.text.trim().length;
      highlightLengths.push(len);
      if (len > highlightMaxChars) {
        violations.push({
          field: 'highlights',
          severity: 'error',
          message: `Highlight ${i + 1} exceeds maximum length of ${highlightMaxChars} characters (${len} chars).`,
        });
      }
    }
  }

  return {
    valid: violations.filter((v) => v.severity === 'error').length === 0,
    violations,
    stats: {
      titleWords,
      abstractWords,
      keywordCount: cleanedKeywords.length,
      highlightCount: activeHighlights.length,
      highlightCharLengths: highlightLengths,
    },
  };
}

/** Extract all plain text from a TipTap node recursively. */
function extractPlainText(node: JSONContent): string {
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  let text = '';
  for (const child of node.content ?? []) {
    text += extractPlainText(child);
  }
  return text;
}

/**
 * Deterministically extract candidate summary sentences from document sections
 * to draft an abstract for explicit user review.
 */
export function deriveAbstractFromSections(params: {
  readonly content: JSONContent;
  readonly sections?: readonly DocumentSection[];
  readonly style?: 'structured' | 'unstructured';
}): {
  readonly abstractText: string;
  readonly structured: readonly StructuredAbstractSection[];
  readonly sourceSections: readonly string[];
} {
  const sections = params.sections ?? [];
  const style = params.style ?? 'unstructured';

  const sectionSummaries = new Map<string, string>();
  const sourceSections: string[] = [];

  // Categorize sections by slot or title keywords
  for (const sec of sections) {
    const titleLower = sec.title.toLowerCase();
    const slot = sec.slot;

    let category: 'Background' | 'Methods' | 'Results' | 'Conclusions' | null = null;
    if (slot === 'introduction' || titleLower.includes('introduction') || titleLower.includes('background')) {
      category = 'Background';
    } else if (slot === 'methodology' || titleLower.includes('method') || titleLower.includes('procedure')) {
      category = 'Methods';
    } else if (slot === 'results-discussion' || titleLower.includes('result') || titleLower.includes('finding')) {
      category = 'Results';
    } else if (slot === 'conclusion' || titleLower.includes('conclusion') || titleLower.includes('discussion')) {
      category = 'Conclusions';
    }

    if (category && !sectionSummaries.has(category)) {
      sectionSummaries.set(category, sec.title);
      sourceSections.push(sec.title);
    }
  }

  // Collect text paragraphs from the document content
  const paragraphs: string[] = [];
  const walk = (n: JSONContent): void => {
    if (n.type === 'paragraph') {
      const pText = extractPlainText(n).trim();
      if (pText.length > 40) paragraphs.push(pText);
    }
    for (const child of n.content ?? []) walk(child);
  };
  walk(params.content);

  const structuredSections: StructuredAbstractSection[] = [];
  const categories: Array<'Background' | 'Methods' | 'Results' | 'Conclusions'> = [
    'Background',
    'Methods',
    'Results',
    'Conclusions',
  ];

  for (let idx = 0; idx < categories.length; idx++) {
    const cat = categories[idx]!;
    // Take candidate lead sentence from matching position if available
    const para = paragraphs[idx] ?? '';
    const firstSentence = para.split(/[.?!]\s+/)[0]?.trim() || '';
    const candidateText = firstSentence.length > 20
      ? `${firstSentence}.`
      : `Summary of ${cat.toLowerCase()} to be reviewed and confirmed by the authors.`;

    structuredSections.push({
      label: cat,
      text: candidateText,
    });
  }

  const unstructuredText = structuredSections.map((s) => s.text).join(' ');

  return {
    abstractText: style === 'structured'
      ? structuredSections.map((s) => `${s.label.toUpperCase()}: ${s.text}`).join('\n\n')
      : unstructuredText,
    structured: structuredSections,
    sourceSections,
  };
}

/**
 * Format a comprehensive, publication-ready title page as TipTap JSONContent.
 */
export function formatTitlePageWithMetadata(params: {
  readonly title: string;
  readonly authors: readonly SubmissionAuthor[];
  readonly abstractText: string;
  readonly keywords: readonly string[];
  readonly highlights?: readonly ManuscriptHighlight[];
  readonly venue?: string;
  readonly wordCount?: number;
}): JSONContent {
  const content: JSONContent[] = [];

  // Title
  content.push({
    type: 'heading',
    attrs: { level: 1 },
    content: [{ type: 'text', text: params.title.trim() || 'Untitled Manuscript' }],
  });

  // Authors & Affiliations
  if (params.authors.length > 0) {
    const authorRuns: JSONContent[] = [];
    for (let i = 0; i < params.authors.length; i++) {
      const a = params.authors[i]!;
      const suffix = a.corresponding ? '*' : '';
      authorRuns.push({
        type: 'text',
        text: `${a.name}${suffix}${i < params.authors.length - 1 ? ', ' : ''}`,
        marks: [{ type: 'bold' }],
      });
    }

    content.push({ type: 'paragraph', content: authorRuns });

    // Affiliations
    const affiliations = Array.from(new Set(params.authors.map((a) => a.affiliation).filter(Boolean)));
    for (const aff of affiliations) {
      content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: aff, marks: [{ type: 'italic' }] }],
      });
    }

    // Corresponding Author
    const corr = params.authors.find((a) => a.corresponding);
    if (corr && corr.email) {
      content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: `*Corresponding author: ${corr.name} (${corr.email})` }],
      });
    }
  }

  // Metadata metrics
  const metaRuns: string[] = [];
  if (params.venue) metaRuns.push(`Target Venue: ${params.venue}`);
  if (params.wordCount) metaRuns.push(`Word Count: ${params.wordCount.toLocaleString()}`);
  if (metaRuns.length > 0) {
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: metaRuns.join(' · '), marks: [{ type: 'italic' }] }],
    });
  }

  // Highlights
  const activeHighlights = (params.highlights ?? []).filter((h) => h.text.trim().length > 0);
  if (activeHighlights.length > 0) {
    content.push({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Research Highlights' }],
    });
    for (const h of activeHighlights) {
      content.push({
        type: 'paragraph',
        content: [{ type: 'text', text: `• ${h.text.trim()}` }],
      });
    }
  }

  // Abstract
  if (params.abstractText.trim()) {
    content.push({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: 'Abstract' }],
    });
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: params.abstractText.trim() }],
    });
  }

  // Keywords
  const cleanedKeywords = cleanKeywords(params.keywords);
  if (cleanedKeywords.length > 0) {
    content.push({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Keywords: ', marks: [{ type: 'bold' }] },
        { type: 'text', text: cleanedKeywords.join('; ') },
      ],
    });
  }

  return {
    type: 'doc',
    content,
  };
}

/**
 * Export manuscript metadata as structured JSON for versioned submission packages.
 */
export function exportMetadataAsJson(
  state: ManuscriptMetadataBuilderState,
  extra?: Record<string, unknown>,
): string {
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    title: state.title.trim(),
    abstract: {
      type: state.abstractType,
      text: state.abstractText.trim(),
      ...(state.structuredAbstract ? { structured: state.structuredAbstract } : {}),
    },
    keywords: cleanKeywords(state.keywords),
    highlights: state.highlights.filter((h) => h.text.trim().length > 0),
    ...extra,
  };
  return JSON.stringify(payload, null, 2);
}
