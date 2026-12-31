import { describe, expect, it } from 'vitest';
import {
  CREDIT_ROLES,
  DEFAULT_DATA_AVAILABILITY,
  DEFAULT_NO_CONFLICTS,
  buildCreditStatement,
  buildFundingStatement,
  buildPublicationStatementsBlocks,
  exportStatementsMarkdown,
  exportToCslJson,
  injectStatementsIntoTitlePage,
  normaliseOrcid,
  type PublicationStatements,
  type StructuredAuthor,
} from '../publicationStatements';
import { buildTitlePageContent } from '../export/submission';

describe('Publication Statements & Metadata Builder', () => {
  const sampleAuthors: readonly StructuredAuthor[] = [
    {
      id: 'auth-1',
      name: 'Alice M. Smith',
      affiliation: 'Department of Neurobiology, University of Oxford',
      email: 'alice.smith@ox.ac.uk',
      orcid: 'https://orcid.org/0000-0002-1825-0097',
      corresponding: true,
      creditRoles: ['Conceptualization', 'Methodology', 'Writing – original draft'],
    },
    {
      id: 'auth-2',
      name: 'Bob J. Jones',
      affiliation: 'Institute of Biomedical Engineering, Imperial College London',
      email: 'b.jones@imperial.ac.uk',
      orcid: '0000-0003-4567-8901',
      corresponding: false,
      creditRoles: ['Formal analysis', 'Software', 'Validation', 'Writing – review & editing'],
    },
  ];

  const sampleStatements: PublicationStatements = {
    authors: sampleAuthors,
    fundingSources: [
      {
        funderName: 'Medical Research Council',
        grantNumber: 'MR/T012345/1',
        recipient: 'Alice M. Smith',
      },
      {
        funderName: 'Wellcome Trust',
        awardId: '210567/Z/18/Z',
      },
    ],
    conflictOfInterest: 'The authors declare no competing financial interests.',
    dataAvailability: 'Raw simulation data are archived at Zenodo (doi:10.5281/zenodo.1234567).',
    codeAvailability: 'Source code is available under MIT license at https://github.com/example/snn-study.',
    ethicsConsent: 'Approved by the Central University Research Ethics Committee (Ref: CUREC-2026-089).',
    acknowledgements: 'We thank Dr. Sarah Connor for valuable discussions on network topologies.',
  };

  describe('CRediT & Metadata Formatting', () => {
    it('defines all 14 standard CRediT roles', () => {
      expect(CREDIT_ROLES.length).toBe(14);
      expect(CREDIT_ROLES).toContain('Conceptualization');
      expect(CREDIT_ROLES).toContain('Writing – original draft');
      expect(CREDIT_ROLES).toContain('Supervision');
    });

    it('normalises ORCID identifiers from URLs or raw strings', () => {
      expect(normaliseOrcid('https://orcid.org/0000-0002-1825-0097')).toBe('0000-0002-1825-0097');
      expect(normaliseOrcid('0000-0002-1825-009X')).toBe('0000-0002-1825-009X');
      expect(normaliseOrcid('invalid-orcid-id')).toBeNull();
    });

    it('builds CRediT author contributions text', () => {
      const credit = buildCreditStatement(sampleAuthors);
      expect(credit).toContain('Alice M. Smith: Conceptualization, Methodology, Writing – original draft.');
      expect(credit).toContain('Bob J. Jones: Formal analysis, Software, Validation, Writing – review & editing.');
    });

    it('builds consolidated funding statement from grant items', () => {
      const statement = buildFundingStatement(sampleStatements.fundingSources!);
      expect(statement).toContain('Medical Research Council (grant number MR/T012345/1) (awarded to Alice M. Smith)');
      expect(statement).toContain('Wellcome Trust (grant number 210567/Z/18/Z)');
    });

    it('provides fallback funding statement when no grants are declared', () => {
      const statement = buildFundingStatement([]);
      expect(statement).toContain('This research received no specific grant');
    });
  });

  describe('TipTap Block Injection into Title Page', () => {
    it('generates blocks for all statements', () => {
      const blocks = buildPublicationStatementsBlocks(sampleStatements);
      expect(blocks.length).toBeGreaterThanOrEqual(10); // headings and paragraphs

      const textJoined = JSON.stringify(blocks);
      expect(textJoined).toContain('Author Contributions');
      expect(textJoined).toContain('Declaration of Competing Interests');
      expect(textJoined).toContain('Data Availability Statement');
      expect(textJoined).toContain('Code Availability Statement');
      expect(textJoined).toContain('Ethics Approval and Informed Consent');
      expect(textJoined).toContain('Acknowledgements');
    });

    it('appends statement blocks into a title page document', () => {
      const initialDoc = {
        type: 'doc',
        content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Study Title' }] }],
      };
      const enriched = injectStatementsIntoTitlePage(initialDoc, sampleStatements);

      expect(enriched.content!.length).toBeGreaterThan(initialDoc.content.length);
      expect(JSON.stringify(enriched)).toContain('Ethics Approval and Informed Consent');
    });

    it('buildTitlePageContent renders statements when provided', () => {
      const titlePage = buildTitlePageContent({
        title: 'Neural Plasticity Post-Stroke',
        venue: 'Brain',
        authors: [
          { name: 'Alice Smith', affiliation: 'Oxford', corresponding: true },
        ],
        keywords: ['SNN', 'stroke', 'rehabilitation'],
        wordCount: 4500,
        statements: sampleStatements,
      });

      const jsonStr = JSON.stringify(titlePage);
      expect(jsonStr).toContain('Declaration of Competing Interests');
      expect(jsonStr).toContain('Raw simulation data are archived at Zenodo');
    });
  });

  describe('Export to CSL-JSON & Markdown', () => {
    it('exports metadata in CSL-JSON compatible structure', () => {
      const csl = exportToCslJson({
        title: 'Neural Plasticity Post-Stroke',
        authors: sampleAuthors,
        abstract: 'An investigation into cortical rewiring.',
        keywords: ['neuroscience', 'plasticity'],
        venue: 'Brain',
        statements: sampleStatements,
      });

      expect(csl.type).toBe('article-journal');
      expect(csl.title).toBe('Neural Plasticity Post-Stroke');
      expect(csl.publisher).toBe('Brain');
      expect(csl.author.length).toBe(2);
      expect(csl.author[0].family).toBe('Smith');
      expect(csl.author[0].given).toBe('Alice M.');
      expect(csl.author[0].ORCID).toBe('https://orcid.org/0000-0002-1825-0097');
      expect(csl['custom-statements']?.dataAvailability).toContain('Zenodo');
      expect(csl['custom-statements']?.ethicsConsent).toContain('CUREC-2026-089');
    });

    it('exports human-readable Markdown publication statements', () => {
      const md = exportStatementsMarkdown({
        title: 'Neural Plasticity Post-Stroke',
        venue: 'Brain',
        statements: sampleStatements,
      });

      expect(md).toContain('# Publication Statements & Metadata: Neural Plasticity Post-Stroke');
      expect(md).toContain('**Target Venue**: Brain');
      expect(md).toContain('## Authors & Affiliations');
      expect(md).toContain('Alice M. Smith *(Corresponding author)*');
      expect(md).toContain('CRediT roles: Conceptualization, Methodology, Writing – original draft');
      expect(md).toContain('## Data Availability');
      expect(md).toContain('Zenodo');
      expect(md).toContain('## Ethics & Consent');
    });
  });
});
