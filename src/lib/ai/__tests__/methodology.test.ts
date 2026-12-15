import { describe, expect, test } from 'vitest';

import type { PromptCanvas } from '../contracts';
import {
  enforceDeterministicConsistency,
  evaluateCandidateMethodology,
  sanitizeMethodologyOutput,
} from '../methodology';
import type { MethodologyModelOutput } from '../methodology';

const OBJ_ID = '00000000-0000-4000-8000-000000000001';
const VAR_ID = '00000000-0000-4000-8000-000000000002';

const BASE_CANVAS: PromptCanvas = {
  title: 'Campus Study',
  nodes: [
    { id: OBJ_ID, title: 'Assess student study habits', body: '', type: 'objective' },
    {
      id: VAR_ID,
      title: 'Enrollment status',
      body: '',
      type: 'variable',
      fields: { role: 'dependent', measurementLevel: 'nominal' },
    },
  ],
  edges: [],
};

const EMPTY_FIELDS = {
  paradigm: null,
  category: null,
  unit: null,
  strategy: null,
  targetSize: null,
  kind: null,
  responseFormat: null,
  scalePoints: null,
  options: null,
  required: null,
  mode: null,
  family: null,
  aspect: null,
  method: null,
  phase: null,
};

describe('ai.methodology sanitization & deterministic self-check guardrail (§7b)', () => {
  test('resolves I-refs to existing canvas UUIDs, trims fields per type, and fixes invalid edge relations', () => {
    const raw: MethodologyModelOutput = {
      summary: 'A quantitative survey study.',
      nodes: [
        {
          key: 'm1',
          type: 'approach',
          title: 'Quantitative inquiry',
          body: '',
          fields: { ...EMPTY_FIELDS, paradigm: 'quantitative', scalePoints: '5' },
          justification: 'Fits categorical comparisons across enrollment groups.',
          ruledOut: [{ option: 'Ethnography', reason: 'Does not measure campus-wide prevalence.' }],
        },
        {
          key: 'm2',
          type: 'design',
          title: 'Cross-sectional survey',
          body: '',
          fields: { ...EMPTY_FIELDS, category: 'survey' },
          justification: 'Captures a snapshot across cohorts.',
          ruledOut: [{ option: 'Experimental', reason: 'Enrollment status cannot be randomized.' }],
        },
      ],
      edges: [
        // `contradicts` is invalid between approach and design; sanitizer downgrades to `uses-design`!
        { from: 'm1', to: 'm2', relationType: 'contradicts' },
        { from: 'm2', to: 'I1', relationType: null },
      ],
    };

    const cleaned = sanitizeMethodologyOutput(raw, BASE_CANVAS);
    expect(cleaned.nodes[0]!.fields).toEqual({ paradigm: 'quantitative' });
    expect(cleaned.edges).toEqual([
      { from: 'm1', to: 'm2', relationType: 'uses-design' },
      { from: 'm2', to: OBJ_ID, relationType: 'related-to' },
    ]);
    expect(cleaned.adjustedEdges).toBe(1);
  });

  test('self-check detects broken LLM draft and enforceDeterministicConsistency repairs all methodology violations', () => {
    // Deliberately contradictory draft: qualitative approach + experimental design (no control/rand)
    // + questionnaire instrument (0 items) + Pearson correlation on a nominal variable!
    const brokenRaw: MethodologyModelOutput = {
      summary: 'Contradictory draft.',
      nodes: [
        {
          key: 'm1',
          type: 'approach',
          title: 'Qualitative approach',
          body: '',
          fields: { ...EMPTY_FIELDS, paradigm: 'qualitative' },
          justification: 'Explores student views.',
          ruledOut: [],
        },
        {
          key: 'm2',
          type: 'design',
          title: 'True experiment',
          body: '',
          fields: { ...EMPTY_FIELDS, category: 'experimental' },
          justification: 'Tests intervention.',
          ruledOut: [],
        },
        {
          key: 'm3',
          type: 'instrument',
          title: 'Survey form',
          body: '',
          fields: { ...EMPTY_FIELDS, kind: 'questionnaire' },
          justification: 'Collects answers.',
          ruledOut: [],
        },
        {
          key: 'm4',
          type: 'analysis-technique',
          title: 'Pearson r',
          body: '',
          fields: { ...EMPTY_FIELDS, family: 'correlation-pearson' },
          justification: 'Correlates variables.',
          ruledOut: [],
        },
      ],
      edges: [
        { from: 'm1', to: 'm2', relationType: 'uses-design' },
        { from: 'm2', to: 'm3', relationType: 'collects-with' },
        { from: 'm2', to: 'm4', relationType: 'analyzes-with' },
        { from: 'I2', to: 'm4', relationType: 'analyzes-with' },
      ],
    };

    const sanitized = sanitizeMethodologyOutput(brokenRaw, BASE_CANVAS);
    const initialEval = evaluateCandidateMethodology(BASE_CANVAS, sanitized.nodes, sanitized.edges);
    expect(initialEval.issues.length).toBeGreaterThanOrEqual(4);

    const enforced = enforceDeterministicConsistency(BASE_CANVAS, sanitized.nodes, sanitized.edges);
    expect(enforced.selfChecked).toBe(true);
    expect(enforced.repairs).toBeGreaterThan(0);

    const afterEval = evaluateCandidateMethodology(BASE_CANVAS, enforced.nodes, enforced.edges);
    expect(afterEval.issues).toEqual([]);
  });
});
