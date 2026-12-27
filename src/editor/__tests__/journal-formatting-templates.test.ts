import { describe, expect, it } from 'vitest';
import {
  checkManuscriptLimits,
  getFormattingPreset,
  listFormattingPresets,
  registerFormattingPreset,
  resetFormattingPresets,
  rulesToPdfLayout,
  FORMATTING_PRESETS,
} from '../formattingProfile';
import type { FormattingPreset } from '../formattingProfile';

describe('journal formatting templates and limit checks (§9g)', () => {
  describe('built-in curated presets', () => {
    it('provides comprehensive presets for top journal and thesis formats', () => {
      const presets = listFormattingPresets();
      const ids = presets.map((p) => p.id);

      expect(ids).toContain('standard-dissertation');
      expect(ids).toContain('apa-manuscript');
      expect(ids).toContain('ieee-paper');
      expect(ids).toContain('nature-article');
      expect(ids).toContain('plos-one');
      expect(ids).toContain('elsevier-standard');
      expect(ids).toContain('chicago-thesis');
      expect(ids).toContain('ama-journal');
      expect(ids).toContain('vancouver-biomed');
    });

    it('defines correct rules and limits for Nature articles', () => {
      const nature = getFormattingPreset('nature-article')!;
      expect(nature).toBeDefined();
      expect(nature.rules.citationStyle).toBe('nature');
      expect(nature.rules.abstractMaxWords).toBe(150);
      expect(nature.rules.totalMaxWords).toBe(5000);
      expect(nature.rules.maxReferences).toBe(50);
      expect(nature.rules.maxFiguresAndTables).toBe(6);
    });

    it('defines correct rules and limits for IEEE technical papers', () => {
      const ieee = getFormattingPreset('ieee-paper')!;
      expect(ieee).toBeDefined();
      expect(ieee.rules.citationStyle).toBe('ieee');
      expect(ieee.rules.maxPages).toBe(8);
      expect(ieee.rules.maxReferences).toBe(50);
    });

    it('defines correct rules and limits for Chicago notes theses', () => {
      const chicago = getFormattingPreset('chicago-thesis')!;
      expect(chicago).toBeDefined();
      expect(chicago.rules.citationStyle).toBe('chicago-notes');
      expect(chicago.rules.abstractMaxWords).toBe(350);
      expect(chicago.rules.lineSpacing).toBe(2.0);
    });
  });

  describe('custom preset registry', () => {
    it('allows registering and looking up new custom journal presets', () => {
      resetFormattingPresets();

      const customPreset: FormattingPreset = {
        id: 'frontiers-neuroscience',
        name: 'Frontiers in Neuroscience',
        description: 'Frontiers style with 350-word abstract limit and Harvard citations.',
        rules: {
          pageSize: 'A4',
          marginsMm: { top: 20, right: 20, bottom: 20, left: 20 },
          fontFamily: 'Arial',
          bodyFontSizePt: 10,
          lineSpacing: 1.5,
          citationStyle: 'harvard',
          requiredSlots: ['abstract', 'introduction', 'methodology', 'results-discussion', 'conclusion'],
          abstractMaxWords: 350,
          totalMaxWords: 12000,
          bodyMaxWords: 10000,
          maxPages: null,
          maxReferences: 90,
          maxFiguresAndTables: 15,
        },
      };

      registerFormattingPreset(customPreset);
      expect(getFormattingPreset('frontiers-neuroscience')).toEqual(customPreset);
      expect(listFormattingPresets().some((p) => p.id === 'frontiers-neuroscience')).toBe(true);

      resetFormattingPresets();
      expect(getFormattingPreset('frontiers-neuroscience')).toBeUndefined();
    });
  });

  describe('checkManuscriptLimits', () => {
    const natureRules = getFormattingPreset('nature-article')!.rules;

    it('passes cleanly when manuscript conforms to all profile limits', () => {
      const result = checkManuscriptLimits({
        abstractWordCount: 140, // limit 150
        bodyWordCount: 1860,    // limit 3500
        totalWordCount: 2000,   // limit 5000
        referenceCount: 35,     // limit 50
        figureCount: 2,
        tableCount: 1,          // display items = 3 (limit 6)
        rules: natureRules,
        presentSlots: ['abstract', 'introduction', 'methodology', 'results-discussion', 'conclusion'],
      });

      expect(result.passed).toBe(true);
      expect(result.violations).toHaveLength(0);
      expect(result.metrics.abstractWordCount).toBe(140);
      expect(result.metrics.figureCount).toBe(2);
      expect(result.metrics.tableCount).toBe(1);
    });

    it('flags error violations when word limits are exceeded', () => {
      const result = checkManuscriptLimits({
        abstractWordCount: 220, // limit 150 -> violation!
        bodyWordCount: 3600,    // limit 3500 -> violation!
        totalWordCount: 5200,   // limit 5000 -> violation!
        referenceCount: 40,
        figureCount: 2,
        tableCount: 1,
        rules: natureRules,
      });

      expect(result.passed).toBe(false);
      const errorRules = result.violations.filter((v) => v.severity === 'error').map((v) => v.rule);
      expect(errorRules).toContain('abstract-words');
      expect(errorRules).toContain('body-words');
      expect(errorRules).toContain('total-words');
    });

    it('flags warning violations when display items and reference count exceed limits', () => {
      const result = checkManuscriptLimits({
        abstractWordCount: 120,
        bodyWordCount: 2500,
        totalWordCount: 2620,
        referenceCount: 65,     // limit 50 -> warning
        figureCount: 5,
        tableCount: 3,          // 8 display items > limit 6 -> warning
        rules: natureRules,
      });

      // Warnings do not cause result.passed to be false (only errors do)
      expect(result.passed).toBe(true);
      const warnings = result.violations.filter((v) => v.severity === 'warning');
      const warningRules = warnings.map((w) => w.rule);
      expect(warningRules).toContain('references');
      expect(warningRules).toContain('figures-and-tables');
    });

    it('detects missing required section slots', () => {
      const result = checkManuscriptLimits({
        abstractWordCount: 100,
        totalWordCount: 2000,
        rules: natureRules,
        presentSlots: ['abstract', 'introduction'], // missing methodology, results-discussion, conclusion
      });

      expect(result.passed).toBe(false);
      const slotViolations = result.violations.filter((v) => v.rule === 'missing-required-slot');
      expect(slotViolations.length).toBeGreaterThanOrEqual(3);
      expect(slotViolations.some((v) => v.limit === 'methodology')).toBe(true);
    });
  });

  describe('rulesToPdfLayout integration', () => {
    it('correctly maps serif vs sans font families for all new presets', () => {
      const nature = getFormattingPreset('nature-article')!;
      const layoutNature = rulesToPdfLayout(nature.rules);
      expect(layoutNature.fontFamily).toBe('sans'); // Arial

      const elsevier = getFormattingPreset('elsevier-standard')!;
      const layoutElsevier = rulesToPdfLayout(elsevier.rules);
      expect(layoutElsevier.fontFamily).toBe('serif'); // Times New Roman
    });
  });
});
