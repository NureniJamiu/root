import { describe, expect, it } from 'vitest';
import {
  ALL_CHECKLIST_TEMPLATES,
  CONSORT_CHECKLIST,
  COREQ_CHECKLIST,
  PRISMA_CHECKLIST,
  STROBE_CHECKLIST,
  evaluateChecklistCompletion,
  exportChecklistAsMarkdown,
  resolveChecklistForDesign,
  type ChecklistItemState,
} from '../reporting-checklists';

describe('ALL_CHECKLIST_TEMPLATES', () => {
  it('defines valid templates with non-empty items and references', () => {
    expect(ALL_CHECKLIST_TEMPLATES.length).toBeGreaterThanOrEqual(5);

    for (const t of ALL_CHECKLIST_TEMPLATES) {
      expect(t.id).toBeDefined();
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.reference.length).toBeGreaterThan(0);
      expect(t.items.length).toBeGreaterThan(0);

      // Verify item properties
      for (const item of t.items) {
        expect(item.standard).toBe(t.id);
        expect(item.itemNumber.length).toBeGreaterThan(0);
        expect(item.topic.length).toBeGreaterThan(0);
        expect(item.section.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('resolveChecklistForDesign', () => {
  it('selects CONSORT for experimental design', () => {
    const res = resolveChecklistForDesign('experimental', 'quantitative');
    expect(res.id).toBe('consort');
    expect(res.name).toContain('CONSORT');
  });

  it('selects STROBE for observational / correlational / survey designs', () => {
    expect(resolveChecklistForDesign('correlational').id).toBe('strobe');
    expect(resolveChecklistForDesign('survey').id).toBe('strobe');
    expect(resolveChecklistForDesign('descriptive').id).toBe('strobe');
    expect(resolveChecklistForDesign('quasi-experimental').id).toBe('strobe');
  });

  it('selects PRISMA for reviews and meta-analyses', () => {
    expect(resolveChecklistForDesign('systematic-review').id).toBe('prisma');
    expect(resolveChecklistForDesign('meta-analysis').id).toBe('prisma');
  });

  it('selects COREQ for qualitative designs', () => {
    expect(resolveChecklistForDesign('grounded-theory').id).toBe('coreq');
    expect(resolveChecklistForDesign('phenomenological').id).toBe('coreq');
    expect(resolveChecklistForDesign('ethnographic').id).toBe('coreq');
  });

  it('falls back to qualitative or quantitative baselines when design is unspecified', () => {
    expect(resolveChecklistForDesign(undefined, 'qualitative').id).toBe('qualitative-baseline');
    expect(resolveChecklistForDesign(undefined, 'quantitative').id).toBe('quantitative-baseline');
  });
});

describe('evaluateChecklistCompletion', () => {
  it('computes 100% completion when all applicable items are addressed', () => {
    const states: Record<string, ChecklistItemState> = {};
    for (const item of CONSORT_CHECKLIST.items) {
      states[item.id] = { status: 'addressed' };
    }

    const evalResult = evaluateChecklistCompletion(CONSORT_CHECKLIST, states);
    expect(evalResult.completionPercentage).toBe(100);
    expect(evalResult.isComplete).toBe(true);
    expect(evalResult.gaps).toHaveLength(0);
    expect(evalResult.addressedCount).toBe(CONSORT_CHECKLIST.items.length);
  });

  it('properly discounts not-applicable items from percentage denominator', () => {
    const states: Record<string, ChecklistItemState> = {
      'consort-1a': { status: 'addressed' },
      'consort-1b': { status: 'not-applicable' },
    };

    const evalResult = evaluateChecklistCompletion(CONSORT_CHECKLIST, states);
    expect(evalResult.addressedCount).toBe(1);
    expect(evalResult.notApplicableCount).toBe(1);
    expect(evalResult.isComplete).toBe(false);
    expect(evalResult.gaps.length).toBe(CONSORT_CHECKLIST.items.length - 2);
  });
});

describe('exportChecklistAsMarkdown', () => {
  it('exports structured markdown table and lists gaps', () => {
    const states: Record<string, ChecklistItemState> = {
      'consort-1a': { status: 'addressed', manuscriptSection: 'Title Page' },
      'consort-1b': { status: 'addressed', manuscriptSection: 'Page 2' },
    };

    const md = exportChecklistAsMarkdown(CONSORT_CHECKLIST, states, 'Efficacy Trial Project');
    expect(md).toContain('# Reporting Standard Checklist: CONSORT 2010 Statement');
    expect(md).toContain('**Project:** Efficacy Trial Project');
    expect(md).toContain('| Item # | Section | Topic | Status | Manuscript Location / Notes |');
    expect(md).toContain('✓ Addressed');
    expect(md).toContain('Title Page');
    expect(md).toContain('## Outstanding Checklist Gaps');
  });
});
