/**
 * The facts behind the integrity drawer.
 *
 * These are pure readers over what the app already knows: provenance on the
 * canvas, the project's accepted sources and their metadata, and the
 * deterministic and AI reviews. They produce counts and lists, never a score.
 */

import { normaliseDoi, normaliseTitle } from '../lib/doi';
import type { Canvas, Edge, Node } from '../data';
import type { Provenance, ProvenanceOrigin } from '../data/model/provenance';

/** The one line the drawer must always show: what Root does not check. */
export const INTEGRITY_NON_GOAL =
  'Root does not offer plagiarism or AI-detection checks. This drawer shows what can be traced to a source; it is not a verdict, and it carries no score out of 100.';

export interface IntegrityMetadata {
  readonly [key: string]: unknown;
}

/** The part of a library entry the integrity checks read. */
export interface IntegrityEntry {
  readonly id: string;
  readonly metadata: IntegrityMetadata;
  readonly verificationStatus?: string;
  readonly contentState?: string;
}

/** The part of a project inclusion the integrity checks read. */
export interface IntegrityInclusion {
  readonly entryId: string;
  readonly status: string;
}

/* -------------------------------------------------------------------------- */
/* A. Provenance and AI contributions                                         */
/* -------------------------------------------------------------------------- */

export interface AiContribution {
  readonly kind: 'card' | 'connector';
  readonly id: string;
  readonly title: string;
  readonly feature: string;
  readonly model: string;
  readonly acceptedAt: string;
  readonly edited: boolean;
  /** True when the AI extracted it from a passage rather than proposing it. */
  readonly extracted: boolean;
}

export interface ProvenanceReport {
  readonly cards: number;
  readonly connectors: number;
  readonly byOrigin: Readonly<Record<ProvenanceOrigin, number>>;
  readonly ai: readonly AiContribution[];
  readonly aiCount: number;
  readonly unrecorded: number;
}

function aiOriginOf(provenance: Provenance): {
  feature: string;
  model: string;
  acceptedAt: string;
  extracted: boolean;
} | null {
  if (provenance.origin === 'ai') {
    return {
      feature: provenance.ai.feature,
      model: provenance.ai.model,
      acceptedAt: provenance.ai.acceptedAt,
      extracted: false,
    };
  }
  if (provenance.origin === 'extracted' && provenance.extractor.by === 'ai') {
    const ai = provenance.extractor.ai;
    return { feature: ai.feature, model: ai.model, acceptedAt: ai.acceptedAt, extracted: true };
  }
  return null;
}

function cardTitle(node: Node): string {
  return node.title.trim() || 'Untitled card';
}

function connectorTitle(edge: Edge, titleById: ReadonlyMap<string, string>): string {
  const from = titleById.get(edge.source) ?? 'a card';
  const to = titleById.get(edge.target) ?? 'a card';
  return `${from} → ${to}`;
}

/** Count where every card and connector came from, and list the AI ones. */
export function provenanceReport(canvas: Canvas): ProvenanceReport {
  const byOrigin: Record<ProvenanceOrigin, number> = {
    researcher: 0,
    ai: 0,
    import: 0,
    unrecorded: 0,
    extracted: 0,
  };
  const ai: AiContribution[] = [];
  const titleById = new Map(canvas.nodes.map((node) => [node.id, cardTitle(node)]));

  for (const node of canvas.nodes) {
    byOrigin[node.provenance.origin] += 1;
    const origin = aiOriginOf(node.provenance);
    if (origin) {
      ai.push({
        kind: 'card',
        id: node.id,
        title: cardTitle(node),
        ...origin,
        edited: node.provenance.edited,
      });
    }
  }

  for (const edge of canvas.edges) {
    byOrigin[edge.provenance.origin] += 1;
    const origin = aiOriginOf(edge.provenance);
    if (origin) {
      ai.push({
        kind: 'connector',
        id: edge.id,
        title: connectorTitle(edge, titleById),
        ...origin,
        edited: edge.provenance.edited,
      });
    }
  }

  const unrecorded = byOrigin.unrecorded;
  return {
    cards: canvas.nodes.length,
    connectors: canvas.edges.length,
    byOrigin,
    ai: ai.sort((a, b) => a.acceptedAt.localeCompare(b.acceptedAt)),
    aiCount: ai.length,
    unrecorded,
  };
}

/* -------------------------------------------------------------------------- */
/* B. Citation verification                                                   */
/* -------------------------------------------------------------------------- */

export interface MissingMetadataIssue {
  readonly entryId: string;
  readonly title: string;
  readonly missing: readonly string[];
}

export interface DuplicateGroup {
  readonly key: string;
  readonly entryIds: readonly string[];
  readonly titles: readonly string[];
  readonly kind: 'doi' | 'title-year';
}

export interface CitationIntegrity {
  readonly accepted: number;
  readonly acceptedWithContent: number;
  readonly metadataOnly: number;
  readonly incomplete: number;
  readonly missingMetadata: readonly MissingMetadataIssue[];
  readonly duplicates: readonly DuplicateGroup[];
}

function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function authorList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((author): author is string => typeof author === 'string' && author.trim() !== '');
}

function yearText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const text = asText(value);
  const match = text?.match(/^\d{4}/);
  return match?.[0];
}

/** Author, year and title-or-DOI: the fields a reader needs to find the work. */
function missingFields(metadata: IntegrityMetadata): string[] {
  const missing: string[] = [];
  if (authorList(metadata.authors).length === 0) missing.push('author');
  if (!yearText(metadata.year)) missing.push('year');
  if (!asText(metadata.title) && !asText(metadata.doi)) missing.push('title or DOI');
  return missing;
}

function entryTitle(metadata: IntegrityMetadata): string {
  return asText(metadata.title) ?? asText(metadata.doi) ?? 'Untitled source';
}

/**
 * Check the project's accepted sources for the two deterministic problems:
 * metadata a citation needs, and two entries that are the same work.
 */
export function citationIntegrity(
  entries: readonly IntegrityEntry[],
  inclusions: readonly IntegrityInclusion[],
): CitationIntegrity {
  const acceptedIds = new Set(inclusions.filter((i) => i.status === 'accepted').map((i) => i.entryId));
  const accepted = entries.filter((entry) => acceptedIds.has(entry.id));

  const missingMetadata: MissingMetadataIssue[] = [];
  const groups = new Map<string, { kind: 'doi' | 'title-year'; entryIds: string[]; titles: string[] }>();
  let metadataOnly = 0;
  let incomplete = 0;

  for (const entry of accepted) {
    if (entry.contentState === 'metadata-only') metadataOnly += 1;
    if (entry.verificationStatus === 'incomplete') incomplete += 1;

    const missing = missingFields(entry.metadata);
    if (missing.length > 0) {
      missingMetadata.push({ entryId: entry.id, title: entryTitle(entry.metadata), missing });
    }

    const doi = asText(entry.metadata.doi);
    const normalisedDoi = doi ? normaliseDoi(doi) : '';
    const title = asText(entry.metadata.title);
    const year = yearText(entry.metadata.year);
    const key = normalisedDoi
      ? `doi:${normalisedDoi}`
      : title && year
        ? `title:${normaliseTitle(title)}|${year}`
        : null;
    if (!key) continue;
    const group = groups.get(key) ?? {
      kind: normalisedDoi ? ('doi' as const) : ('title-year' as const),
      entryIds: [],
      titles: [],
    };
    group.entryIds.push(entry.id);
    group.titles.push(entryTitle(entry.metadata));
    groups.set(key, group);
  }

  return {
    accepted: accepted.length,
    acceptedWithContent: accepted.filter((entry) => entry.contentState !== 'metadata-only').length,
    metadataOnly,
    incomplete,
    missingMetadata,
    duplicates: [...groups.entries()]
      .filter(([, group]) => group.entryIds.length > 1)
      .map(([key, group]) => ({ key, ...group })),
  };
}

/* -------------------------------------------------------------------------- */
/* C. Claims, D. consistency, E. limitations                                  */
/* -------------------------------------------------------------------------- */

export type ClaimSeverity = 'error' | 'weakness' | 'needs-human-judgment';

export interface ClaimItem {
  readonly title: string;
  readonly description: string;
  readonly severity: ClaimSeverity;
}

export interface ClaimSummary {
  readonly contradictions: number;
  readonly conflicts: number;
  readonly rules: ReadonlyMap<string, number>;
  readonly items: readonly ClaimItem[];
}

/** Deterministic findings, grouped so the drawer can show counts per rule. */
export function consistencySummary(
  items: readonly {
    readonly kind: string;
    readonly ruleId?: string | undefined;
    readonly title: string;
    readonly description: string;
    readonly severity: ClaimSeverity;
  }[],
): ClaimSummary {
  let contradictions = 0;
  let conflicts = 0;
  const rules = new Map<string, number>();
  const claims: ClaimItem[] = [];

  for (const item of items) {
    if (item.kind === 'contradiction') contradictions += 1;
    else if (item.kind === 'conflict') conflicts += 1;
    if (item.ruleId) rules.set(item.ruleId, (rules.get(item.ruleId) ?? 0) + 1);
    if (item.kind !== 'rule') {
      claims.push({ title: item.title, description: item.description, severity: item.severity });
    }
  }

  return { contradictions, conflicts, rules, items: claims };
}

/** The AI review's items are potential weaknesses, never errors. */
export function claimSummary(
  items: readonly { readonly title: string; readonly description: string }[],
): readonly ClaimItem[] {
  return items.map((item) => ({ ...item, severity: 'weakness' as const }));
}

export interface LimitationNote {
  readonly title: string;
  readonly description: string;
}

/** Limitations recorded on the canvas as `notes-limitation` connectors. */
export function canvasLimitations(canvas: Canvas): readonly LimitationNote[] {
  const titleById = new Map(canvas.nodes.map((node) => [node.id, cardTitle(node)]));
  return canvas.edges
    .filter((edge) => edge.relationType === 'notes-limitation')
    .map((edge) => ({
      title: titleById.get(edge.source) ?? 'A source',
      description:
        edge.source === edge.target
          ? 'Notes a limitation of itself.'
          : `Notes a limitation of ${titleById.get(edge.target) ?? 'another card'}.`,
    }));
}
