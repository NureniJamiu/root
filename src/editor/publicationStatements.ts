/**
 * Publication statements and structured submission metadata builder.
 *
 * Implements standard journal and cross-publisher metadata requirements:
 * - CRediT (Contributor Roles Taxonomy - NISO Z39.104-2022).
 * - NIH / Wellcome / Horizon Europe funding disclosure and grant numbering.
 * - ICMJE / COPE conflict of interest and competing financial interests disclosures.
 * - FAIR data sharing and data availability statements.
 * - Institutional Review Board (IRB) ethics and informed consent compliance.
 * - CSL-JSON compatible metadata export for Zotero, Crossref, and publication archives.
 *
 * Free of external dependencies and AI judgment.
 */

import type { JSONContent } from '@tiptap/core';

/* -------------------------------------------------------------------------- */
/* CRediT Roles & Types                                                       */
/* -------------------------------------------------------------------------- */

export const CREDIT_ROLES = [
  'Conceptualization',
  'Data curation',
  'Formal analysis',
  'Funding acquisition',
  'Investigation',
  'Methodology',
  'Project administration',
  'Resources',
  'Software',
  'Supervision',
  'Validation',
  'Visualization',
  'Writing – original draft',
  'Writing – review & editing',
] as const;

export type CreditRole = (typeof CREDIT_ROLES)[number];

export interface FundingSource {
  readonly funderName: string;
  readonly grantNumber?: string;
  readonly awardId?: string;
  readonly recipient?: string;
}

export interface StructuredAuthor {
  readonly id?: string;
  readonly name: string;
  readonly affiliation: string;
  readonly email?: string | null;
  readonly orcid?: string | null;
  readonly corresponding?: boolean;
  readonly creditRoles?: readonly CreditRole[];
}

export interface PublicationStatements {
  readonly authors: readonly StructuredAuthor[];
  readonly fundingSources?: readonly FundingSource[];
  readonly fundingStatement?: string;
  readonly conflictOfInterest?: string;
  readonly dataAvailability?: string;
  readonly codeAvailability?: string;
  readonly ethicsConsent?: string;
  readonly acknowledgements?: string;
}

export interface CslJsonAuthor {
  readonly family?: string;
  readonly given?: string;
  readonly literal?: string;
  readonly ORCID?: string;
  readonly affiliation?: Array<{ readonly name: string }>;
}

export interface CslJsonMetadata {
  readonly type: string;
  readonly title: string;
  readonly author: readonly CslJsonAuthor[];
  readonly publisher?: string;
  readonly abstract?: string;
  readonly keyword?: string;
  readonly 'custom-statements'?: {
    readonly funding?: string;
    readonly conflictOfInterest?: string;
    readonly dataAvailability?: string;
    readonly codeAvailability?: string;
    readonly ethicsConsent?: string;
    readonly acknowledgements?: string;
    readonly authorContributions?: string;
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers & Generators                                                       */
/* -------------------------------------------------------------------------- */

export const DEFAULT_NO_CONFLICTS = 'The authors declare that they have no known competing financial interests or personal relationships that could have appeared to influence the work reported in this paper.';

export const DEFAULT_DATA_AVAILABILITY = 'The data supporting the findings of this study are available from the corresponding author upon reasonable request.';

/**
 * Normalizes an ORCID to standard format `0000-0000-0000-0000` or returns null if invalid.
 */
export function normaliseOrcid(raw: string): string | null {
  const trimmed = raw.trim();
  const cleaned = trimmed.replace(/^https?:\/\/orcid\.org\//i, '').replace(/\s+/g, '');
  const orcidRegex = /^\d{4}-\d{4}-\d{4}-(?:\d{3}[\dX])$/i;
  return orcidRegex.test(cleaned) ? cleaned.toUpperCase() : null;
}

/**
 * Builds a formatted CRediT author contributions statement.
 * E.g., "Alice Smith: Conceptualization, Methodology. Bob Jones: Software, Validation."
 */
export function buildCreditStatement(authors: readonly StructuredAuthor[]): string {
  const parts: string[] = [];
  for (const a of authors) {
    if (a.creditRoles && a.creditRoles.length > 0) {
      parts.push(`${a.name}: ${a.creditRoles.join(', ')}`);
    }
  }
  return parts.length > 0 ? parts.join('. ') + '.' : '';
}

/**
 * Builds a consolidated funding disclosure statement from structured grant items.
 */
export function buildFundingStatement(sources: readonly FundingSource[]): string {
  if (sources.length === 0) {
    return 'This research received no specific grant from any funding agency in the public, commercial, or not-for-profit sectors.';
  }

  const items = sources.map((s) => {
    const grant = s.grantNumber || s.awardId;
    const recipient = s.recipient ? ` (awarded to ${s.recipient})` : '';
    return grant ? `${s.funderName} (grant number ${grant})${recipient}` : `${s.funderName}${recipient}`;
  });

  return `This work was supported by ${items.join('; ')}.`;
}

function paragraph(text: string): JSONContent {
  return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
}

function heading(text: string, level = 2): JSONContent {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] };
}

/**
 * Generates TipTap blocks for all defined publication statements.
 */
export function buildPublicationStatementsBlocks(statements: PublicationStatements): JSONContent[] {
  const blocks: JSONContent[] = [];

  // Author Contributions (CRediT)
  const creditText = buildCreditStatement(statements.authors);
  if (creditText) {
    blocks.push(heading('Author Contributions', 2));
    blocks.push(paragraph(creditText));
  }

  // Funding
  const fundingText =
    statements.fundingStatement ||
    (statements.fundingSources && statements.fundingSources.length > 0
      ? buildFundingStatement(statements.fundingSources)
      : undefined);
  if (fundingText) {
    blocks.push(heading('Funding', 2));
    blocks.push(paragraph(fundingText));
  }

  // Conflicts of Interest
  const coiText = statements.conflictOfInterest || DEFAULT_NO_CONFLICTS;
  blocks.push(heading('Declaration of Competing Interests', 2));
  blocks.push(paragraph(coiText));

  // Data Availability
  const dataText = statements.dataAvailability || DEFAULT_DATA_AVAILABILITY;
  blocks.push(heading('Data Availability Statement', 2));
  blocks.push(paragraph(dataText));

  // Code Availability
  if (statements.codeAvailability && statements.codeAvailability.trim()) {
    blocks.push(heading('Code Availability Statement', 2));
    blocks.push(paragraph(statements.codeAvailability.trim()));
  }

  // Ethics / Consent
  if (statements.ethicsConsent && statements.ethicsConsent.trim()) {
    blocks.push(heading('Ethics Approval and Informed Consent', 2));
    blocks.push(paragraph(statements.ethicsConsent.trim()));
  }

  // Acknowledgements
  if (statements.acknowledgements && statements.acknowledgements.trim()) {
    blocks.push(heading('Acknowledgements', 2));
    blocks.push(paragraph(statements.acknowledgements.trim()));
  }

  return blocks;
}

/**
 * Appends publication statements blocks into a TipTap title-page or back-matter document.
 */
export function injectStatementsIntoTitlePage(
  titlePageDoc: JSONContent,
  statements: PublicationStatements,
): JSONContent {
  const currentContent = titlePageDoc.content ? [...titlePageDoc.content] : [];
  const statementBlocks = buildPublicationStatementsBlocks(statements);
  return {
    ...titlePageDoc,
    content: [...currentContent, ...statementBlocks],
  };
}

/**
 * Exports complete manuscript metadata and publication statements into CSL-JSON format.
 */
export function exportToCslJson(input: {
  readonly title: string;
  readonly authors: readonly StructuredAuthor[];
  readonly abstract?: string;
  readonly keywords?: readonly string[];
  readonly venue?: string;
  readonly statements?: PublicationStatements;
}): CslJsonMetadata {
  const cslAuthors: CslJsonAuthor[] = input.authors.map((a) => {
    const parts = a.name.trim().split(/\s+/);
    const family = parts.length > 1 ? parts[parts.length - 1] : a.name.trim();
    const given = parts.length > 1 ? parts.slice(0, -1).join(' ') : undefined;
    const orcid = a.orcid ? normaliseOrcid(a.orcid) : null;

    return {
      family,
      given,
      literal: a.name.trim(),
      ...(orcid ? { ORCID: `https://orcid.org/${orcid}` } : {}),
      affiliation: [{ name: a.affiliation }],
    };
  });

  const customStatements = input.statements
    ? {
        funding: input.statements.fundingStatement || (input.statements.fundingSources ? buildFundingStatement(input.statements.fundingSources) : undefined),
        conflictOfInterest: input.statements.conflictOfInterest || DEFAULT_NO_CONFLICTS,
        dataAvailability: input.statements.dataAvailability || DEFAULT_DATA_AVAILABILITY,
        codeAvailability: input.statements.codeAvailability,
        ethicsConsent: input.statements.ethicsConsent,
        acknowledgements: input.statements.acknowledgements,
        authorContributions: buildCreditStatement(input.statements.authors),
      }
    : undefined;

  return {
    type: 'article-journal',
    title: input.title,
    author: cslAuthors,
    publisher: input.venue,
    abstract: input.abstract,
    keyword: input.keywords && input.keywords.length > 0 ? input.keywords.join(', ') : undefined,
    'custom-statements': customStatements,
  };
}

/**
 * Exports publication statements and metadata into human-readable Markdown format.
 */
export function exportStatementsMarkdown(input: {
  readonly title: string;
  readonly venue?: string;
  readonly statements: PublicationStatements;
}): string {
  const blocks: string[] = [];

  blocks.push(`# Publication Statements & Metadata: ${input.title}`);
  if (input.venue) blocks.push(`**Target Venue**: ${input.venue}`);
  blocks.push(`\n---\n`);

  // Authors & Affiliations
  blocks.push(`## Authors & Affiliations`);
  input.statements.authors.forEach((a, i) => {
    const corresponding = a.corresponding ? ' *(Corresponding author)*' : '';
    const email = a.email ? ` <${a.email}>` : '';
    const orcid = a.orcid ? ` (ORCID: ${normaliseOrcid(a.orcid) || a.orcid})` : '';
    blocks.push(`${i + 1}. **${a.name}**${corresponding} — ${a.affiliation}${email}${orcid}`);
    if (a.creditRoles && a.creditRoles.length > 0) {
      blocks.push(`   *CRediT roles*: ${a.creditRoles.join(', ')}`);
    }
  });

  blocks.push(`\n## Author Contributions`);
  const credit = buildCreditStatement(input.statements.authors);
  blocks.push(credit || 'Not specified.');

  blocks.push(`\n## Funding`);
  const funding =
    input.statements.fundingStatement ||
    (input.statements.fundingSources ? buildFundingStatement(input.statements.fundingSources) : 'No external funding declared.');
  blocks.push(funding);

  blocks.push(`\n## Conflict of Interest`);
  blocks.push(input.statements.conflictOfInterest || DEFAULT_NO_CONFLICTS);

  blocks.push(`\n## Data Availability`);
  blocks.push(input.statements.dataAvailability || DEFAULT_DATA_AVAILABILITY);

  if (input.statements.codeAvailability) {
    blocks.push(`\n## Code Availability`);
    blocks.push(input.statements.codeAvailability);
  }

  if (input.statements.ethicsConsent) {
    blocks.push(`\n## Ethics & Consent`);
    blocks.push(input.statements.ethicsConsent);
  }

  if (input.statements.acknowledgements) {
    blocks.push(`\n## Acknowledgements`);
    blocks.push(input.statements.acknowledgements);
  }

  return blocks.join('\n');
}
