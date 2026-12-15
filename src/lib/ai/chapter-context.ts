/**
 * Grounded chapter-subgraph assembler for Research Document Studio chapter
 * generation (§9b, §6e, §10b-E).
 *
 * Maps each academic chapter slot (`abstract`, `introduction`,
 * `literature-review`, `methodology`, `results-discussion`, `conclusion`) to
 * its verified semantic-graph nodes, typed relationships, accepted Evidence
 * Library passages, deterministic rule warnings, and explicit study
 * limitations.
 *
 * Pure: runs identically on the server (feeding `POST /api/ai/draft-chapter`)
 * and in the browser (powering the Chapter Generator preview drawer and
 * deterministic chapter outlines).
 */

import type { PassageAnchor } from '../../data/anchor';
import { nodeTypeLabel, relationLabel } from '../../data/model';
import type { RelationId } from '../../data/model/relations';
import type { Issue } from '../../data/model/rules';
import { runRules } from '../../data/rules';
import type { NodeType, UUID } from '../../data/types';
import { sourceMarker } from './citations';
import type { PromptCanvas } from './contracts';

export const CHAPTER_SLOTS = [
  'abstract',
  'introduction',
  'literature-review',
  'methodology',
  'results-discussion',
  'conclusion',
] as const;

export type ChapterSlot = (typeof CHAPTER_SLOTS)[number];

export const CHAPTER_SLOT_META: Readonly<
  Record<
    ChapterSlot,
    {
      readonly label: string;
      readonly defaultHeading: string;
      readonly description: string;
      readonly primaryTypes: readonly NodeType[];
    }
  >
> = {
  abstract: {
    label: 'Abstract',
    defaultHeading: 'Abstract',
    description: 'Concise synthesis of problem, objectives, methodology, findings, and conclusions.',
    primaryTypes: ['problem', 'objective', 'approach', 'design', 'finding', 'conclusion'],
  },
  introduction: {
    label: 'Chapter 1: Introduction',
    defaultHeading: 'Chapter 1: Introduction',
    description: 'Topic context, problem statement, general & specific objectives, research questions, hypotheses, and variables.',
    primaryTypes: ['topic', 'problem', 'objective', 'research-question', 'hypothesis', 'variable'],
  },
  'literature-review': {
    label: 'Chapter 2: Literature Review & Framework',
    defaultHeading: 'Chapter 2: Literature Review & Conceptual Framework',
    description: 'Thematic synthesis of accepted Evidence Library sources, contradictions, limitations, and conceptual variables.',
    primaryTypes: ['theme', 'source', 'finding', 'interpretation', 'variable', 'question'],
  },
  methodology: {
    label: 'Chapter 3: Research Methodology',
    defaultHeading: 'Chapter 3: Research Methodology',
    description: 'Approach, design, population, sampling, instruments & item traceability, procedures, analysis, validity, and ethics.',
    primaryTypes: [
      'approach',
      'design',
      'population',
      'sample',
      'instrument',
      'instrument-item',
      'procedure',
      'analysis-technique',
      'validity-check',
      'ethics',
      'treatment',
      'randomization',
      'protocol-step',
      'variable',
    ],
  },
  'results-discussion': {
    label: 'Chapter 4: Results & Discussion',
    defaultHeading: 'Chapter 4: Results, Interpretation & Discussion',
    description: 'Researcher findings, interpretations, and consistent-with / conflicts-with comparisons against verified literature.',
    primaryTypes: ['finding', 'interpretation', 'hypothesis', 'research-question', 'source', 'theme'],
  },
  conclusion: {
    label: 'Chapter 5: Conclusions & Limitations',
    defaultHeading: 'Chapter 5: Summary, Conclusions & Recommendations',
    description: 'Conclusions supported by findings, mandatory study limitations, and open questions for future research.',
    primaryTypes: ['conclusion', 'interpretation', 'finding', 'validity-check', 'question', 'objective'],
  },
};

export interface ChapterLibraryEntry {
  readonly id: string;
  readonly title: string;
  readonly authors?: readonly string[];
  readonly year?: number | string | null;
  readonly container?: string;
}

export interface ChapterLibraryPassage {
  readonly entryId: string;
  readonly entryTitle?: string;
  readonly dimensionId: string;
  readonly text: string;
  readonly anchor: PassageAnchor;
}

export interface AssembleChapterInput {
  readonly slot: ChapterSlot;
  readonly canvas: PromptCanvas;
  readonly libraryEntries?: readonly ChapterLibraryEntry[];
  readonly passages?: readonly ChapterLibraryPassage[];
  readonly ruleIssues?: readonly Issue[];
  readonly reviewStyle?: 'narrative' | 'systematic' | 'scoping' | 'integrative';
  readonly guidance?: string;
}

export interface AssembledChapterContext {
  readonly slot: ChapterSlot;
  readonly includedNodeIds: readonly UUID[];
  readonly includedLibraryEntryIds: readonly string[];
  readonly limitations: readonly string[];
  readonly activeWarnings: readonly string[];
  /** Non-null when the project has zero structured inputs for this chapter yet. */
  readonly emptyReason: string | null;
  /** True when a systematic review / PRISMA structure was requested without screening records (§6e). */
  readonly systematicScreeningMissing: boolean;
  /** True for Chapter 4 when no empirical findings exist yet (forbids fabricating results). */
  readonly empiricalFindingsPending: boolean;
  /** Formatted grounded prompt sent to the model. */
  readonly promptText: string;
}

function cleanOneLine(s: string, max = 900): string {
  const trimmed = s.replace(/\s+/g, ' ').trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function formatFields(fields: Record<string, unknown> | undefined): string {
  if (!fields) return '';
  const pairs = Object.entries(fields)
    .filter(([k, v]) => k !== 'libraryEntryId' && v !== undefined && v !== null && String(v).trim() !== '')
    .map(([k, v]) => `${k}=${String(v)}`);
  return pairs.length > 0 ? ` (${pairs.join(', ')})` : '';
}

export function assembleChapterContext(input: AssembleChapterInput): AssembledChapterContext {
  const { slot, canvas } = input;
  const meta = CHAPTER_SLOT_META[slot];
  const primarySet = new Set<NodeType>(meta.primaryTypes);
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));

  const primaryNodes = canvas.nodes.filter((n) => primarySet.has(n.type));
  const primaryIds = new Set<UUID>(primaryNodes.map((n) => n.id));

  // Include 1-hop typed neighbors (e.g. Objectives addressed by InstrumentItems in Methodology).
  const neighborIds = new Set<UUID>();
  for (const e of canvas.edges) {
    if (primaryIds.has(e.source) && !primaryIds.has(e.target) && byId.has(e.target)) {
      neighborIds.add(e.target);
    }
    if (primaryIds.has(e.target) && !primaryIds.has(e.source) && byId.has(e.source)) {
      neighborIds.add(e.source);
    }
  }

  const orderedNodes = [
    ...primaryNodes,
    ...[...neighborIds].map((id) => byId.get(id)!).slice(0, 20),
  ];
  const includedNodeIds = orderedNodes.map((n) => n.id);
  const includedSet = new Set<UUID>(includedNodeIds);

  const libraryEntries = input.libraryEntries ?? [];
  const passages = input.passages ?? [];
  const includeLibrary =
    slot === 'literature-review' || slot === 'results-discussion' || slot === 'abstract' || slot === 'conclusion';
  const relevantEntries = includeLibrary ? libraryEntries.slice(0, 30) : [];
  const relevantPassages = includeLibrary ? passages.slice(0, 24) : [];
  const includedLibraryEntryIds = [
    ...new Set([
      ...relevantEntries.map((e) => e.id),
      ...relevantPassages.map((p) => p.entryId),
    ]),
  ];

  // Deterministic rule check over the canvas subgraph.
  const issues =
    input.ruleIssues ??
    runRules({
      nodes: canvas.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        ...(n.fields ? { fields: n.fields } : {}),
      })),
      edges: canvas.edges.map((e) => ({
        id: `${e.source}->${e.target}`,
        source: e.source,
        target: e.target,
        relationType: (e.relationType ?? 'related-to') as RelationId,
      })),
    });

  const activeWarnings = issues
    .filter((iss) => iss.nodeIds.some((id) => includedSet.has(id)))
    .slice(0, 10)
    .map((iss) => `${iss.label}: ${iss.hint}`);

  // Collect explicit limitations (§10b-E: never suppress limitations).
  const limitations: string[] = [];
  for (const e of canvas.edges) {
    if (e.relationType === 'notes-limitation') {
      const src = byId.get(e.source);
      const tgt = byId.get(e.target);
      if (src && tgt) {
        limitations.push(`${src.title || 'Source'} notes a limitation of ${tgt.title || 'finding'}.`);
      }
    }
  }
  for (const n of canvas.nodes) {
    if (n.type === 'validity-check') {
      limitations.push(`Validity/trustworthiness consideration: ${n.title}${n.body ? ` — ${cleanOneLine(n.body, 220)}` : ''}`);
    }
  }
  for (const p of passages) {
    if (p.dimensionId === 'limitations') {
      limitations.push(`Literature limitation (${p.entryTitle ?? p.entryId}): ${cleanOneLine(p.text, 240)}`);
    }
  }

  // §6e systematic review / PRISMA structural guard.
  const guidanceAsksPrisma = /systematic\s+review|prisma/i.test(input.guidance ?? '');
  const wantsSystematic = input.reviewStyle === 'systematic' || guidanceAsksPrisma;
  const hasScreeningRecords = canvas.nodes.some((n) =>
    /screen|inclusion\s+criteria|exclusion\s+criteria|prisma/i.test(`${n.title} ${n.body}`),
  );
  const systematicScreeningMissing = slot === 'literature-review' && wantsSystematic && !hasScreeningRecords;

  // Chapter 4 empirical-findings guard (§6c-C).
  const hasFindings = canvas.nodes.some((n) => n.type === 'finding' || n.type === 'interpretation');
  const empiricalFindingsPending = slot === 'results-discussion' && !hasFindings;

  const emptyReason =
    primaryNodes.length === 0 && relevantEntries.length === 0
      ? `No ${meta.label} objects exist in this project yet. Add ${meta.primaryTypes.slice(0, 3).map(nodeTypeLabel).join(', ')} cards on the canvas first.`
      : null;

  // Build grounded prompt outline.
  const lines: string[] = [
    `Project: ${canvas.title.trim() || 'Untitled research project'}`,
    `Target Chapter: ${meta.label}`,
    '',
    '=== VERIFIED CANVAS OBJECTS ===',
  ];

  if (orderedNodes.length === 0) {
    lines.push('(None recorded yet)');
  } else {
    for (const n of orderedNodes) {
      lines.push(`- id=${n.id} [${n.type}${formatFields(n.fields)}] ${n.title.trim() || 'Untitled'}`);
      if (n.body.trim()) lines.push(`  Notes: ${cleanOneLine(n.body, 1_200)}`);
    }
  }

  const subgraphEdges = canvas.edges.filter(
    (e) => includedSet.has(e.source) && includedSet.has(e.target),
  );
  if (subgraphEdges.length > 0) {
    lines.push('', '=== TYPED RELATIONSHIPS ===');
    for (const e of subgraphEdges.slice(0, 80)) {
      const s = byId.get(e.source);
      const t = byId.get(e.target);
      if (!s || !t) continue;
      const rel = (e.relationType ?? 'related-to') as RelationId;
      lines.push(
        `- id=${s.id} (${s.title || s.type}) --[${relationLabel(rel, s.type, t.type)}]--> id=${t.id} (${t.title || t.type})`,
      );
    }
  }

  if (relevantEntries.length > 0) {
    lines.push('', '=== ACCEPTED EVIDENCE LIBRARY SOURCES ===');
    for (const entry of relevantEntries) {
      const who = entry.authors?.slice(0, 3).join(', ') || 'Unknown author';
      const yr = entry.year ? ` (${entry.year})` : '';
      lines.push(`- marker=[[entry:${entry.id}]] ${who}${yr}: ${entry.title}${entry.container ? ` — ${entry.container}` : ''}`);
    }
  }

  if (relevantPassages.length > 0) {
    lines.push('', '=== VERIFIED ANCHORED EVIDENCE PASSAGES ===');
    for (const p of relevantPassages) {
      const marker = sourceMarker({ kind: 'anchor', anchor: p.anchor });
      lines.push(
        `- marker=${marker} [${p.dimensionId}] (${p.entryTitle ?? p.entryId}, p. ${p.anchor.page}): "${cleanOneLine(p.text, 500)}"`,
      );
    }
  }

  if (limitations.length > 0) {
    lines.push('', '=== STUDY & LITERATURE LIMITATIONS (DO NOT SUPPRESS) ===');
    for (const lim of limitations.slice(0, 12)) {
      lines.push(`- ${lim}`);
    }
  }

  if (activeWarnings.length > 0) {
    lines.push('', '=== ACTIVE DETERMINISTIC STRUCTURAL GAPS ===');
    for (const w of activeWarnings) {
      lines.push(`- ${w}`);
    }
  }

  if (systematicScreeningMissing) {
    lines.push(
      '',
      '=== MANDATORY SYSTEMATIC REVIEW GUARD ===',
      'No documented screening decisions or inclusion/exclusion counts exist in the project graph. Do NOT generate a PRISMA flow count or pretend systematic screening occurred; explicitly note that documented screening records are still required.',
    );
  }

  if (empiricalFindingsPending) {
    lines.push(
      '',
      '=== MANDATORY EMPIRICAL DATA GUARD ===',
      'No empirical findings are recorded yet. Do NOT invent sample numbers, statistical test results, p-values, or themes; draft an honest structural placeholder explaining how results will address the research questions once data collection completes.',
    );
  }

  if (input.guidance?.trim()) {
    lines.push('', '=== RESEARCHER GUIDANCE ===', input.guidance.trim());
  }

  return {
    slot,
    includedNodeIds,
    includedLibraryEntryIds,
    limitations,
    activeWarnings,
    emptyReason,
    systematicScreeningMissing,
    empiricalFindingsPending,
    promptText: lines.join('\n'),
  };
}
