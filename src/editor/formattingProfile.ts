/**
 * Institutional formatting profile model, presets, and PaperText rule-anchor
 * extraction (§9g, §0.3).
 *
 * Rules extracted from an uploaded institutional guidelines PDF always enter as
 * `status: 'proposed'` with verbatim page + passage quotes into the preserved
 * `PaperText`. Exporters and deterministic validators ignore a profile until
 * the researcher explicitly confirms it (`status: 'confirmed'`).
 */

import { z } from 'zod';

import type { CitationStyle } from '../lib/citation';
import type { PaperText } from '../lib/pdf-extract';
import { sectionSlotSchema } from './structure';
import type { SectionSlot } from './structure';

export const FORMATTING_FONTS = ['Times New Roman', 'Georgia', 'Arial', 'Calibri'] as const;
export type FormattingFontFamily = (typeof FORMATTING_FONTS)[number];

export const formattingMarginsSchema = z.object({
  top: z.number().min(10).max(80),
  right: z.number().min(10).max(80),
  bottom: z.number().min(10).max(80),
  left: z.number().min(10).max(80),
});

export type FormattingMargins = z.infer<typeof formattingMarginsSchema>;

export const formattingRulesSchema = z.object({
  pageSize: z.enum(['A4', 'Letter']),
  marginsMm: formattingMarginsSchema,
  fontFamily: z.enum(FORMATTING_FONTS),
  bodyFontSizePt: z.number().min(9).max(16),
  lineSpacing: z.number().min(1).max(3),
  citationStyle: z.enum([
    'apa',
    'harvard',
    'mla',
    'ieee',
    'chicago',
    'vancouver',
    'ama',
    'nature',
    'chicago-notes',
  ]),
  requiredSlots: z.array(sectionSlotSchema).max(20),
  abstractMaxWords: z.number().int().min(50).max(2000).nullable().default(null),
  totalMaxWords: z.number().int().min(500).max(200000).nullable().default(null),
});

export type FormattingRules = z.infer<typeof formattingRulesSchema>;

export const formattingRuleAnchorSchema = z.object({
  field: z.string().min(1).max(80),
  page: z.number().int().positive(),
  quote: z.string().min(1).max(500),
});

export type FormattingRuleAnchor = z.infer<typeof formattingRuleAnchorSchema>;

export const formattingProfileStatusSchema = z.enum(['proposed', 'confirmed']);
export type FormattingProfileStatus = z.infer<typeof formattingProfileStatusSchema>;

export interface FormattingProfile {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly status: FormattingProfileStatus;
  readonly sourceName: string | null;
  readonly rules: FormattingRules;
  readonly anchors: readonly FormattingRuleAnchor[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FormattingPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly rules: FormattingRules;
}

export const FORMATTING_PRESETS: readonly FormattingPreset[] = [
  {
    id: 'standard-dissertation',
    name: 'University Dissertation (A4, Harvard)',
    description: 'A4, 38mm binding margin / 25mm edges, Times New Roman 12pt, 1.5 spacing, 300-word abstract limit.',
    rules: {
      pageSize: 'A4',
      marginsMm: { top: 25, right: 25, bottom: 25, left: 38 },
      fontFamily: 'Times New Roman',
      bodyFontSizePt: 12,
      lineSpacing: 1.5,
      citationStyle: 'harvard',
      requiredSlots: ['abstract', 'introduction', 'literature-review', 'methodology', 'results-discussion', 'conclusion'],
      abstractMaxWords: 300,
      totalMaxWords: 15000,
    },
  },
  {
    id: 'apa-manuscript',
    name: 'APA 7th Manuscript (Letter)',
    description: 'US Letter, 25.4mm (1 in) margins, Times New Roman 12pt, double spacing, 250-word abstract limit.',
    rules: {
      pageSize: 'Letter',
      marginsMm: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
      fontFamily: 'Times New Roman',
      bodyFontSizePt: 12,
      lineSpacing: 2.0,
      citationStyle: 'apa',
      requiredSlots: ['abstract', 'introduction', 'methodology', 'results-discussion', 'conclusion'],
      abstractMaxWords: 250,
      totalMaxWords: null,
    },
  },
  {
    id: 'ieee-paper',
    name: 'IEEE Technical Paper',
    description: 'US Letter, 19mm margins, Times New Roman 10pt, 1.15 spacing, numbered IEEE references.',
    rules: {
      pageSize: 'Letter',
      marginsMm: { top: 19, right: 19, bottom: 19, left: 19 },
      fontFamily: 'Times New Roman',
      bodyFontSizePt: 10,
      lineSpacing: 1.15,
      citationStyle: 'ieee',
      requiredSlots: ['abstract', 'introduction', 'methodology', 'results-discussion', 'conclusion'],
      abstractMaxWords: 250,
      totalMaxWords: 8000,
    },
  },
];

/** Map a confirmed `FormattingRules` onto PDF exporter layout options. */
export function rulesToPdfLayout(rules: FormattingRules): {
  readonly pageSize: 'A4' | 'Letter';
  readonly marginsMm: FormattingMargins;
  readonly fontFamily: 'serif' | 'sans';
  readonly bodyFontSizePt: number;
  readonly lineSpacing: number;
} {
  const isSans = rules.fontFamily === 'Arial' || rules.fontFamily === 'Calibri';
  return {
    pageSize: rules.pageSize,
    marginsMm: rules.marginsMm,
    fontFamily: isSans ? 'sans' : 'serif',
    bodyFontSizePt: rules.bodyFontSizePt,
    lineSpacing: rules.lineSpacing,
  };
}

/**
 * Extract candidate `FormattingRules` and verbatim `FormattingRuleAnchor`s from
 * a guidelines `PaperText` produced by the shared `pdf-extract.ts` pipeline.
 *
 * Every detected rule records the exact 1-based page number and block quote
 * from `paper.blocks`, and the returned rules are saved as `status: 'proposed'`
 * for explicit human verification (§0.3, §9g).
 */
export function extractCandidateGuidelinesFromPaperText(paper: PaperText): {
  readonly rules: FormattingRules;
  readonly anchors: FormattingRuleAnchor[];
} {
  const base = FORMATTING_PRESETS[0]!.rules;
  let pageSize: FormattingRules['pageSize'] = base.pageSize;
  let marginsMm: FormattingMargins = { ...base.marginsMm };
  let fontFamily: FormattingFontFamily = base.fontFamily;
  let bodyFontSizePt = base.bodyFontSizePt;
  let lineSpacing = base.lineSpacing;
  let citationStyle: CitationStyle = base.citationStyle;
  let abstractMaxWords: number | null = base.abstractMaxWords;
  let totalMaxWords: number | null = null;
  const detectedSlots = new Set<SectionSlot>();
  const anchors: FormattingRuleAnchor[] = [];

  const recordAnchor = (field: string, page: number, rawQuote: string): void => {
    if (anchors.some((a) => a.field === field)) return;
    anchors.push({
      field,
      page,
      quote: rawQuote.replace(/\s+/g, ' ').trim().slice(0, 300),
    });
  };

  for (const block of paper.blocks) {
    const slice = paper.fullText.slice(block.start, block.end);
    const lower = slice.toLowerCase();

    if (/\bus\s+letter\b|\bletter\s+size\b/i.test(slice)) {
      pageSize = 'Letter';
      recordAnchor('pageSize', block.page, slice);
    } else if (/\ba4\b/i.test(slice)) {
      pageSize = 'A4';
      recordAnchor('pageSize', block.page, slice);
    }

    if (/\barial\b/i.test(slice)) {
      fontFamily = 'Arial';
      recordAnchor('fontFamily', block.page, slice);
    } else if (/\bcalibri\b/i.test(slice)) {
      fontFamily = 'Calibri';
      recordAnchor('fontFamily', block.page, slice);
    } else if (/\bgeorgia\b/i.test(slice)) {
      fontFamily = 'Georgia';
      recordAnchor('fontFamily', block.page, slice);
    } else if (/\btimes\s+new\s+roman\b/i.test(slice)) {
      fontFamily = 'Times New Roman';
      recordAnchor('fontFamily', block.page, slice);
    }

    const ptMatch = slice.match(/\b(10|11|12|13|14)\s*(?:pt|point|-point)\b/i);
    if (ptMatch) {
      bodyFontSizePt = Number(ptMatch[1]);
      recordAnchor('bodyFontSizePt', block.page, slice);
    }

    if (/\bdouble[- ]spac(?:ed|ing)\b|\b2\.0\s*line\s*spacing\b/i.test(slice)) {
      lineSpacing = 2.0;
      recordAnchor('lineSpacing', block.page, slice);
    } else if (/\b1\.5\s*(?:line\s*)?spac(?:ed|ing)\b|\bone[- ]and[- ]a[- ]half\b/i.test(slice)) {
      lineSpacing = 1.5;
      recordAnchor('lineSpacing', block.page, slice);
    } else if (/\bsingle[- ]spac(?:ed|ing)\b|\b1\.0\s*line\s*spacing\b/i.test(slice)) {
      lineSpacing = 1.0;
      recordAnchor('lineSpacing', block.page, slice);
    }

    const leftMmMatch = slice.match(/left\s+(?:binding\s+)?margin[^0-9]{0,20}(\d{2})\s*mm/i);
    const uniformMmMatch = slice.match(/margins?\s+(?:of\s+)?(\d{2})\s*mm/i);
    if (leftMmMatch || uniformMmMatch) {
      const uniform = uniformMmMatch ? Math.min(80, Math.max(10, Number(uniformMmMatch[1]))) : 25;
      const left = leftMmMatch ? Math.min(80, Math.max(10, Number(leftMmMatch[1]))) : uniform;
      marginsMm = { top: uniform, right: uniform, bottom: uniform, left };
      recordAnchor('marginsMm', block.page, slice);
    }

    if (/\bieee\b/i.test(slice)) {
      citationStyle = 'ieee';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bvancouver\b/i.test(slice)) {
      citationStyle = 'vancouver';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bama\b|\bamerican medical association\b/i.test(slice)) {
      citationStyle = 'ama';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bnature\b/i.test(slice)) {
      citationStyle = 'nature';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bharvard\b/i.test(slice)) {
      citationStyle = 'harvard';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bapa\b/i.test(slice)) {
      citationStyle = 'apa';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bmla\b/i.test(slice)) {
      citationStyle = 'mla';
      recordAnchor('citationStyle', block.page, slice);
    } else if (/\bchicago\b/i.test(slice)) {
      citationStyle = /\bnotes\b|\bfootnote\b/i.test(slice) ? 'chicago-notes' : 'chicago';
      recordAnchor('citationStyle', block.page, slice);
    }

    const abstractWordsMatch = slice.match(/abstract[^.]{0,50}?(\d{2,4})\s*words/i);
    if (abstractWordsMatch) {
      const n = Number(abstractWordsMatch[1]);
      if (n >= 50 && n <= 2000) {
        abstractMaxWords = n;
        recordAnchor('abstractMaxWords', block.page, slice);
      }
    }

    const totalWordsMatch = slice.match(/(?:maximum|limit|not\s+exceed|up\s+to)[^.]{0,30}?(\d{4,6})\s*words/i);
    if (totalWordsMatch) {
      const n = Number(totalWordsMatch[1]);
      if (n >= 1000 && n <= 200000) {
        totalMaxWords = n;
        recordAnchor('totalMaxWords', block.page, slice);
      }
    }

    if (lower.includes('abstract')) detectedSlots.add('abstract');
    if (lower.includes('introduction')) detectedSlots.add('introduction');
    if (lower.includes('literature review')) detectedSlots.add('literature-review');
    if (lower.includes('methodology')) detectedSlots.add('methodology');
    if (lower.includes('results') || lower.includes('discussion')) detectedSlots.add('results-discussion');
    if (lower.includes('conclusion')) detectedSlots.add('conclusion');
  }

  const requiredSlots =
    detectedSlots.size >= 2
      ? (['abstract', 'introduction', 'literature-review', 'methodology', 'results-discussion', 'conclusion'] as const).filter(
          (s) => detectedSlots.has(s),
        )
      : [...base.requiredSlots];

  return {
    rules: {
      pageSize,
      marginsMm,
      fontFamily,
      bodyFontSizePt,
      lineSpacing,
      citationStyle,
      requiredSlots,
      abstractMaxWords,
      totalMaxWords,
    },
    anchors,
  };
}
