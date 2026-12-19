import { describe, expect, test } from 'vitest';

import {
  ANALYSIS_COMPATIBILITY,
  APPROACH_DESIGN_COMPATIBILITY,
  DESIGN_INSTRUMENT_COMPATIBILITY,
  aiProvenance,
  checkAnalysisVariablesCompatibility,
  defaultRelation,
  fieldDescriptors,
  fieldsSchemaFor,
  isAnalysisParadigmCompatible,
  isApproachDesignCompatible,
  isDesignInstrumentCompatible,
  provenanceSchema,
  sameFields,
} from '../index';

describe('M2 methodology compatibility map (#8b)', () => {
  test('approach ↔ design compatibility distinguishes quantitative, qualitative and mixed', () => {
    expect(isApproachDesignCompatible('quantitative', 'experimental')).toBe(true);
    expect(isApproachDesignCompatible('quantitative', 'survey')).toBe(true);
    expect(isApproachDesignCompatible('quantitative', 'phenomenological')).toBe(false);
    expect(isApproachDesignCompatible('qualitative', 'phenomenological')).toBe(true);
    expect(isApproachDesignCompatible('qualitative', 'experimental')).toBe(false);
    expect(isApproachDesignCompatible('mixed', 'experimental')).toBe(true);
    expect(isApproachDesignCompatible('mixed', 'phenomenological')).toBe(true);
    expect(isApproachDesignCompatible('mixed', 'mixed-sequential')).toBe(true);
    // Unset fields never trigger false positives.
    expect(isApproachDesignCompatible(undefined, 'experimental')).toBe(true);
    expect(isApproachDesignCompatible('qualitative', undefined)).toBe(true);
  });

  test('design ↔ instrument compatibility flags mismatched instruments', () => {
    expect(isDesignInstrumentCompatible('phenomenological', 'interview-guide')).toBe(true);
    expect(isDesignInstrumentCompatible('phenomenological', 'questionnaire')).toBe(false);
    expect(isDesignInstrumentCompatible('experimental', 'apparatus-protocol')).toBe(true);
    expect(isDesignInstrumentCompatible('experimental', 'interview-guide')).toBe(false);
    expect(isDesignInstrumentCompatible('case-study', 'interview-guide')).toBe(true);
    expect(isDesignInstrumentCompatible('case-study', 'questionnaire')).toBe(true);
  });

  test('analysis ↔ paradigm compatibility catches qualitative + Pearson correlation', () => {
    expect(isAnalysisParadigmCompatible('correlation-pearson', 'qualitative')).toBe(false);
    expect(isAnalysisParadigmCompatible('correlation-pearson', 'quantitative')).toBe(true);
    expect(isAnalysisParadigmCompatible('thematic-coding', 'quantitative')).toBe(false);
    expect(isAnalysisParadigmCompatible('thematic-coding', 'qualitative')).toBe(true);
    expect(isAnalysisParadigmCompatible('thematic-coding', 'mixed')).toBe(true);
  });

  test('analysis ↔ variable measurement scale handles all-variables, outcome-variable and categorical', () => {
    // Pearson requires all non-control variables to be interval or ratio.
    expect(
      checkAnalysisVariablesCompatibility('correlation-pearson', [
        { role: 'independent', measurementLevel: 'nominal' },
        { role: 'dependent', measurementLevel: 'ratio' },
      ]).ok,
    ).toBe(false);
    expect(
      checkAnalysisVariablesCompatibility('correlation-pearson', [
        { role: 'independent', measurementLevel: 'interval' },
        { role: 'dependent', measurementLevel: 'ratio' },
      ]).ok,
    ).toBe(true);

    // ANOVA allows a nominal independent grouping variable when the dependent variable is interval/ratio!
    expect(
      checkAnalysisVariablesCompatibility('anova', [
        { role: 'independent', measurementLevel: 'nominal' },
        { role: 'dependent', measurementLevel: 'ratio' },
      ]).ok,
    ).toBe(true);
    // ANOVA rejects a nominal dependent variable.
    expect(
      checkAnalysisVariablesCompatibility('anova', [
        { role: 'independent', measurementLevel: 'nominal' },
        { role: 'dependent', measurementLevel: 'nominal' },
      ]).ok,
    ).toBe(false);

    // Chi-square requires at least one nominal/ordinal variable.
    expect(
      checkAnalysisVariablesCompatibility('chi-square', [
        { role: 'independent', measurementLevel: 'ratio' },
        { role: 'dependent', measurementLevel: 'interval' },
      ]).ok,
    ).toBe(false);
    expect(
      checkAnalysisVariablesCompatibility('chi-square', [
        { role: 'independent', measurementLevel: 'nominal' },
        { role: 'dependent', measurementLevel: 'nominal' },
      ]).ok,
    ).toBe(true);
  });

  test('every enum option in approach, design, instrument and analysis-technique is covered in the tables', () => {
    const approaches = fieldsSchemaFor('approach').shape.paradigm.unwrap().options;
    const designs = fieldsSchemaFor('design').shape.category.unwrap().options;
    const instruments = fieldsSchemaFor('instrument').shape.kind.unwrap().options;
    const analyses = fieldsSchemaFor('analysis-technique').shape.family.unwrap().options;

    for (const a of approaches) expect(APPROACH_DESIGN_COMPATIBILITY[a].length).toBeGreaterThan(0);
    for (const d of designs) expect(DESIGN_INSTRUMENT_COMPATIBILITY[d].length).toBeGreaterThan(0);
    for (const f of analyses) expect(ANALYSIS_COMPATIBILITY[f].paradigms.length).toBeGreaterThan(0);
    for (const k of instruments) expect(DESIGN_INSTRUMENT_COMPATIBILITY.other).toContain(k);
  });
});

describe('M2 methodology relations, fields and rationale provenance', () => {
  test('methodology connectors default cleanly in either orientation', () => {
    expect(defaultRelation('approach', 'design')).toBe('uses-design');
    expect(defaultRelation('design', 'approach')).toBe('uses-design');
    expect(defaultRelation('instrument', 'instrument-item')).toBe('contains-item');
    expect(defaultRelation('instrument-item', 'variable')).toBe('measures');
    expect(defaultRelation('instrument-item', 'objective')).toBe('addresses');
    expect(defaultRelation('design', 'analysis-technique')).toBe('analyzes-with');
    expect(defaultRelation('variable', 'analysis-technique')).toBe('analyzes-with');
  });

  test('fieldDescriptors surfaces non-enum fields and skips internal UUID pointers', () => {
    expect(fieldDescriptors('source')).toEqual([]);
    expect(fieldDescriptors('sample').map((d) => `${d.key}:${d.kind}`)).toEqual([
      'strategy:enum',
      'targetSize:string',
    ]);
    expect(fieldDescriptors('instrument-item').map((d) => `${d.key}:${d.kind}`)).toEqual([
      'responseFormat:enum',
      'scalePoints:enum',
      'options:string-list',
      'required:boolean',
      'validationMin:number',
      'validationMax:number',
      'maxLength:number',
    ]);
    expect(sameFields({ options: ['Yes', 'No'] }, { options: ['Yes', 'No'] })).toBe(true);
    expect(sameFields({ options: ['Yes', 'No'] }, { options: ['Yes'] })).toBe(false);
  });

  test('aiProvenance preserves and clones justification + ruledOut rationale', () => {
    const input = {
      feature: 'ai.methodology' as const,
      model: 'Claude Sonnet',
      acceptedAt: '2026-12-09T12:00:00.000Z',
      rationale: {
        justification: 'Survey design fits cross-sectional relational questions.',
        ruledOut: [{ option: 'Experimental', reason: 'Variables cannot be ethically manipulated.' }],
      },
    };
    const built = aiProvenance(input);
    expect(provenanceSchema.safeParse(built).success).toBe(true);
    if (built.origin === 'ai') {
      expect(built.ai.rationale).toEqual(input.rationale);
      expect(built.ai.rationale?.ruledOut[0]).not.toBe(input.rationale.ruledOut[0]);
    }
  });
});
