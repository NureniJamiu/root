import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import {
  cleanKeywords,
  deriveAbstractFromSections,
  exportMetadataAsJson,
  formatTitlePageWithMetadata,
  validateManuscriptMetadata,
} from '../abstractKeywordsBuilder';
import type {
  ManuscriptMetadataBuilderState,
  StructuredAbstractSection,
} from '../abstractKeywordsBuilder';
import type { DocumentSection } from '../structure';

describe('abstractKeywordsBuilder (§9g)', () => {
  describe('cleanKeywords', () => {
    it('normalizes, trims, and deduplicates keywords case-insensitively', () => {
      const raw = ['  Neuroplasticity  ', 'STROKE RECOVERY', 'neuroplasticity', 'Spike-Timing Dependent Plasticity; ', ''];
      const cleaned = cleanKeywords(raw);
      expect(cleaned).toEqual([
        'Neuroplasticity',
        'STROKE RECOVERY',
        'Spike-Timing Dependent Plasticity',
      ]);
    });
  });

  describe('validateManuscriptMetadata', () => {
    const validState: ManuscriptMetadataBuilderState = {
      title: 'Post-Stroke Synaptic Plasticity and Functional Recovery in Spiking Neural Networks',
      abstractType: 'unstructured',
      abstractText: 'Ischemic stroke causes acute motor and cognitive deficits that undergo spontaneous recovery mediated by synaptic remodeling. Here we investigate spike-timing-dependent plasticity in a recurrent spiking neural network model of perilesional cortex, demonstrating accelerated memory retention under targeted rehabilitation regimens.',
      keywords: ['Stroke', 'Neuroplasticity', 'Spiking Neural Networks', 'STDP', 'Motor Recovery'],
      highlights: [
        { id: 'h1', text: 'Spiking neural network simulates post-stroke cortical lesion and plasticity.', order: 1 },
        { id: 'h2', text: 'STDP mechanisms drive spontaneous perilesional circuit reorganization.', order: 2 },
        { id: 'h3', text: 'Targeted stimulation schedules significantly accelerate memory recovery.', order: 3 },
      ],
      limits: {
        titleMaxWords: 20,
        abstractMaxWords: 150,
        minKeywords: 3,
        maxKeywords: 8,
        minHighlights: 3,
        maxHighlights: 5,
        highlightMaxChars: 85,
      },
    };

    it('passes cleanly for valid metadata within all limits', () => {
      const res = validateManuscriptMetadata(validState);
      expect(res.valid).toBe(true);
      expect(res.violations).toHaveLength(0);
      expect(res.stats.keywordCount).toBe(5);
      expect(res.stats.highlightCount).toBe(3);
      expect(res.stats.highlightCharLengths).toEqual([
        validState.highlights[0]!.text.length,
        validState.highlights[1]!.text.length,
        validState.highlights[2]!.text.length,
      ]);
    });

    it('flags error violations for empty abstract and oversized highlights', () => {
      const invalidState: ManuscriptMetadataBuilderState = {
        ...validState,
        abstractText: '',
        highlights: [
          {
            id: 'h1',
            text: 'This highlight is deliberately composed to be exceedingly and unnecessarily verbose in order to exceed the strict 85 character limit enforced by top journals.',
            order: 1,
          },
        ],
      };

      const res = validateManuscriptMetadata(invalidState);
      expect(res.valid).toBe(false);
      const errors = res.violations.filter((v) => v.severity === 'error');
      expect(errors.some((e) => e.field === 'abstract')).toBe(true);
      expect(errors.some((e) => e.field === 'highlights')).toBe(true);
    });

    it('supports structured abstracts and evaluates cumulative words', () => {
      const structured: StructuredAbstractSection[] = [
        { label: 'Background', text: 'Ischemic lesions disrupt sensorimotor functional connectivity.' },
        { label: 'Methods', text: 'We simulated a 1000-neuron conductance-based LIF network with STDP.' },
        { label: 'Results', text: 'Perilesional rewiring restored 87% of pre-stroke memory capacity.' },
        { label: 'Conclusions', text: 'Plasticity-guided neurostimulation provides optimal intervention timing.' },
      ];

      const state: ManuscriptMetadataBuilderState = {
        ...validState,
        abstractType: 'structured',
        structuredAbstract: structured,
      };

      const res = validateManuscriptMetadata(state);
      expect(res.valid).toBe(true);
      expect(res.stats.abstractWords).toBeGreaterThan(20);
    });
  });

  describe('deriveAbstractFromSections', () => {
    it('extracts candidate summary sentences from document sections without AI', () => {
      const sections: DocumentSection[] = [
        { id: 's1', kind: 'section', slot: 'introduction', title: '1. Introduction and Clinical Background', required: true, headingBlockId: 'h1' },
        { id: 's2', kind: 'section', slot: 'methodology', title: '2. Computational Methodology and Simulation Protocol', required: true, headingBlockId: 'h2' },
        { id: 's3', kind: 'section', slot: 'results-discussion', title: '3. Results and Empirical Findings', required: true, headingBlockId: 'h3' },
        { id: 's4', kind: 'section', slot: 'conclusion', title: '4. Discussion and Concluding Remarks', required: true, headingBlockId: 'h4' },
      ];

      const content = {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Cortical stroke is a principal source of chronic motor impairment globally. Existing therapies show variable efficacy.' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'We constructed a conductance-based leaky integrate-and-fire spiking network. Synaptic weights evolve via Hebbian STDP.' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Perilesional neurons exhibited marked axonal sprouting and synaptic potentiation. Functional recovery plateaued at week 8.' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'These computational findings demonstrate the clinical necessity of early targeted rehabilitation. Future work will explore in vivo validation.' }],
          },
        ],
      };

      const derived = deriveAbstractFromSections({ content, sections, style: 'structured' });
      expect(derived.structured).toHaveLength(4);
      expect(derived.abstractText).toContain('BACKGROUND:');
      expect(derived.abstractText).toContain('METHODS:');
      expect(derived.abstractText).toContain('RESULTS:');
      expect(derived.abstractText).toContain('CONCLUSIONS:');
      expect(derived.sourceSections.length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('formatTitlePageWithMetadata and exportMetadataAsJson', () => {
    it('renders structured title page with highlights, abstract, and keywords into JSONContent', () => {
      const doc = formatTitlePageWithMetadata({
        title: 'Cortical Plasticity in SNNs',
        authors: [
          { name: 'Dr. Jane Smith', affiliation: 'Department of Neurobiology, University of Oxford', corresponding: true, email: 'jane.smith@ox.ac.uk' },
        ],
        abstractText: 'A concise summary of findings.',
        keywords: ['Stroke', 'Plasticity'],
        highlights: [{ id: '1', text: 'Core finding 1.', order: 1 }],
        wordCount: 4500,
        venue: 'Journal of Computational Neuroscience',
      });

      expect(doc.type).toBe('doc');
      const texts: string[] = [];
      const extract = (n: JSONContent) => {
        if (n.text) texts.push(n.text);
        for (const c of n.content ?? []) extract(c);
      };
      extract(doc);

      const combined = texts.join(' ');
      expect(combined).toContain('Cortical Plasticity in SNNs');
      expect(combined).toContain('Dr. Jane Smith*');
      expect(combined).toContain('University of Oxford');
      expect(combined).toContain('jane.smith@ox.ac.uk');
      expect(combined).toContain('Research Highlights');
      expect(combined).toContain('Core finding 1.');
      expect(combined).toContain('Abstract');
      expect(combined).toContain('A concise summary of findings.');
      expect(combined).toContain('Keywords:');
      expect(combined).toContain('Stroke; Plasticity');
    });

    it('exports metadata cleanly as valid JSON', () => {
      const state: ManuscriptMetadataBuilderState = {
        title: 'Study Title',
        abstractType: 'unstructured',
        abstractText: 'Abstract body.',
        keywords: ['K1', 'K2'],
        highlights: [{ id: '1', text: 'Highlight 1', order: 1 }],
      };

      const jsonStr = exportMetadataAsJson(state);
      const parsed = JSON.parse(jsonStr);
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.title).toBe('Study Title');
      expect(parsed.abstract.text).toBe('Abstract body.');
      expect(parsed.keywords).toEqual(['K1', 'K2']);
      expect(parsed.highlights).toHaveLength(1);
    });

    it('renders highlights and abstract in title page formatting', () => {
      const titlePage = formatTitlePageWithMetadata({
        title: 'Title Page Test',
        venue: 'Nature Neuroscience',
        authors: [{ name: 'Alice Author', affiliation: 'Lab A' }],
        keywords: ['Brain', 'Recovery'],
        wordCount: 3000,
        abstractText: 'This is the title page abstract.',
        highlights: [
          { id: '1', text: 'Highlight bullet one.', order: 1 },
          { id: '2', text: 'Highlight bullet two.', order: 2 },
        ],
      });

      expect(titlePage.type).toBe('doc');
      const json = JSON.stringify(titlePage);
      expect(json).toContain('Title Page Test');
      expect(json).toContain('Research Highlights');
      expect(json).toContain('Highlight bullet one.');
      expect(json).toContain('This is the title page abstract.');
    });
  });
});
