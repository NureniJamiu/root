import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_TEMPLATES,
  detectPotentialPii,
  fillTemplateWithProjectMetadata,
  type ProjectMetadataForTemplate,
} from '../templates';

describe('Ethics, Consent, and Preregistration templates (Issue #41)', () => {
  const templateIds = [
    'informed-consent',
    'ethics-application',
    'conflict-of-interest',
    'preregistration',
  ] as const;

  it('provides all required templates in DOCUMENT_TEMPLATES', () => {
    for (const id of templateIds) {
      const tmpl = DOCUMENT_TEMPLATES.find((t) => t.id === id);
      expect(tmpl).toBeDefined();
      expect(tmpl?.name).toBeTruthy();
      expect(tmpl?.description).toBeTruthy();
    }
  });

  it('builds valid document content and structure for each template', () => {
    for (const id of templateIds) {
      const tmpl = DOCUMENT_TEMPLATES.find((t) => t.id === id)!;
      const built = tmpl.build();
      expect(built.content.type).toBe('doc');
      expect(Array.isArray(built.content.content)).toBe(true);
      expect(built.content.content!.length).toBeGreaterThan(3);
      expect(built.structure.kind).toBe('freeform');
    }
  });

  it('substitutes project metadata correctly into template content', () => {
    const consentTmpl = DOCUMENT_TEMPLATES.find((t) => t.id === 'informed-consent')!;
    const content = consentTmpl.content();

    const metadata: ProjectMetadataForTemplate = {
      title: 'Neural Dynamics of Plasticity',
      researchers: ['Dr. Jane Doe', 'Dr. John Smith'],
      institution: 'Neuroscience Research Institute',
      objectives: ['Assess recovery metrics', 'Measure cortical remapping'],
      methods: 'Longitudinal EEG and motor assessment protocol',
      date: '2026-12-25',
    };

    const filled = fillTemplateWithProjectMetadata(content, metadata);
    const jsonStr = JSON.stringify(filled);

    expect(jsonStr).toContain('Neural Dynamics of Plasticity');
    expect(jsonStr).toContain('Dr. Jane Doe, Dr. John Smith');
    expect(jsonStr).toContain('Neuroscience Research Institute');
    expect(jsonStr).toContain('Assess recovery metrics; Measure cortical remapping');
    expect(jsonStr).toContain('Longitudinal EEG and motor assessment protocol');
    expect(jsonStr).toContain('2026-12-25');
  });

  it('verifies that default templates do not contain PII or participant identifiers', () => {
    for (const id of templateIds) {
      const tmpl = DOCUMENT_TEMPLATES.find((t) => t.id === id)!;
      const content = tmpl.content();
      const warnings = detectPotentialPii(content);
      expect(warnings).toHaveLength(0);
    }
  });

  it('detects and warns on potential participant PII (email, phone, SSN, credit card, DOB)', () => {
    const dirtyDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Participant contact: participant@example.com or call 555-123-4567.' },
            { type: 'text', text: 'National ID: 123-45-6789. Card: 4111-2222-3333-4444. DOB: 1985-06-15.' },
          ],
        },
      ],
    };

    const warnings = detectPotentialPii(dirtyDoc);
    expect(warnings.length).toBeGreaterThanOrEqual(4);

    const types = warnings.map((w) => w.type);
    expect(types).toContain('email');
    expect(types).toContain('phone');
    expect(types).toContain('ssn_or_id');
    expect(types).toContain('credit_card');
    expect(types).toContain('dob');
  });
});
