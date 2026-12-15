import { describe, expect, test } from 'vitest';

import {
  buildReadinessReport,
  emptyCanvas,
  researcherProvenance,
} from '../../data';
import type { Canvas, PassageAnchor } from '../../data';
import { formatReadinessMarkdown, readinessExportFileName } from '../export/readinessExport';

const NOW = '2026-12-15T10:00:00.000Z';

const anchor1: PassageAnchor = {
  libraryEntryId: '11111111-1111-4111-8111-111111111111',
  version: 1,
  page: 5,
  start: 0,
  end: 36,
  quote: 'Cohort variance remained unmeasured.',
};

describe('readinessExport', () => {
  test('formats three-way severity, 8-stage table, provenance, and passage quotes with no numeric score', () => {
    const canvas: Canvas = {
      ...emptyCanvas(),
      title: 'Sleep Study',
      nodes: [
        {
          id: 'n1',
          type: 'objective',
          title: 'Assess recall',
          body: '',
          images: [],
          fields: {},
          provenance: researcherProvenance(),
          position: { x: 0, y: 0 },
          collapsed: false,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
      edges: [],
    };

    const report = buildReadinessReport({
      canvas,
      deterministicItems: [
        {
          key: 'rule:objective-without-rq:n1:',
          fingerprint: 'fp1',
          kind: 'rule',
          severity: 'error',
          stage: 'problem',
          ruleId: 'objective-without-rq',
          ruleVersion: 1,
          title: 'No research question: Assess recall',
          description: 'No research question addresses this objective yet.',
          nodeIds: ['n1'],
          edgeIds: [],
          entryIds: [],
        },
      ],
      aiItems: [
        {
          key: 'ai:review:0',
          fingerprint: 'fp2',
          severity: 'needs-human-judgment',
          stage: 'methodology',
          aiKind: 'judgment',
          title: 'Sample size adequacy',
          description: 'Confirm whether N=30 suffices for subgroup analysis.',
          suggestion: 'Discuss with your supervisor.',
          nodeIds: ['n1'],
          entryIds: [anchor1.libraryEntryId],
          docRefs: [],
          anchors: [{ label: 'p. 5', anchor: anchor1 }],
        },
      ],
      libraryStats: { acceptedSources: 1, metadataOnlySources: 0, incompleteCitations: 0 },
    });

    const md = formatReadinessMarkdown('Sleep Study', report, {
      generatedAt: NOW,
      modelLabel: 'Gemini Test',
    });

    expect(readinessExportFileName('Sleep Study')).toBe('Sleep Study - Readiness Assessment.md');
    expect(md).toContain('# Research Readiness Assessment — Sleep Study');
    expect(md).toContain('Actual errors (deterministic) | 1');
    expect(md).toContain('Needs human judgment | 1');
    expect(md).toContain('## Stage Coverage');
    expect(md).toContain('## Provenance & Integrity Ledger');
    expect(md).toContain('rule `objective-without-rq` v1');
    expect(md).toContain('Cohort variance remained unmeasured.');
    expect(md).not.toMatch(/\/100|score/i);
    expect(md).not.toContain('%');
  });
});
