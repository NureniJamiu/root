import { describe, expect, it } from 'vitest';

import type { Canvas } from '../../data';
import {
  INTEGRITY_NON_GOAL,
  canvasLimitations,
  citationIntegrity,
  consistencySummary,
  provenanceReport,
} from '../model';

const AT = '2026-01-01T00:00:00.000Z';

function canvas(): Canvas {
  const base = {
    id: 'project-1',
    schemaVersion: 3,
    title: 'Study',
    updatedAt: AT,
  };
  return {
    ...base,
    nodes: [
      {
        id: 'aaaa1111-1111-4111-8111-111111111111',
        title: 'Machine-made finding',
        provenance: { origin: 'ai', ai: { feature: 'ai.expand', model: 'gemini', acceptedAt: AT }, edited: false },
      },
      {
        id: 'bbbb1111-1111-4111-8111-111111111111',
        title: 'Extracted quote',
        provenance: {
          origin: 'extracted',
          extractor: { by: 'ai', ai: { feature: 'ai.extract', model: 'gemini', acceptedAt: AT } },
          anchor: { libraryEntryId: 'entry-1', page: 1, start: 0, end: 10, quote: 'quote' },
          edited: true,
        },
      },
      {
        id: 'cccc1111-1111-4111-8111-111111111111',
        title: 'Old card',
        provenance: { origin: 'unrecorded', edited: false },
      },
    ],
    edges: [
      {
        id: 'dddd1111-1111-4111-8111-111111111111',
        source: 'aaaa1111-1111-4111-8111-111111111111',
        target: 'bbbb1111-1111-4111-8111-111111111111',
        relationType: 'notes-limitation',
        provenance: { origin: 'ai', ai: { feature: 'ai.interpret', model: 'gemini', acceptedAt: AT }, edited: false },
      },
    ],
  } as unknown as Canvas;
}

describe('provenanceReport', () => {
  it('counts cards and connectors by origin and lists AI contributions', () => {
    const report = provenanceReport(canvas());
    expect(report.cards).toBe(3);
    expect(report.connectors).toBe(1);
    expect(report.byOrigin.ai).toBe(2);
    expect(report.byOrigin.extracted).toBe(1);
    expect(report.byOrigin.unrecorded).toBe(1);
    expect(report.aiCount).toBe(3);
    expect(report.unrecorded).toBe(1);
    expect(report.ai.map((item) => item.kind).sort()).toEqual(['card', 'card', 'connector']);
    expect(report.ai.find((item) => item.feature === 'ai.expand')?.edited).toBe(false);
    expect(report.ai.find((item) => item.feature === 'ai.extract')?.extracted).toBe(true);
    expect(report.ai.find((item) => item.feature === 'ai.extract')?.edited).toBe(true);
  });
});

describe('citationIntegrity', () => {
  const entries = [
    {
      id: 'entry-1',
      metadata: { title: 'Sleep and memory', authors: ['Ada Lovelace'], year: 2024, doi: '10.1000/xyz123' },
      contentState: 'full-text',
      verificationStatus: 'verified',
    },
    {
      id: 'entry-2',
      metadata: { title: 'Sleep and memory', authors: ['Ada Lovelace'], year: 2024, doi: 'https://doi.org/10.1000/XYZ123' },
      contentState: 'metadata-only',
      verificationStatus: 'incomplete',
    },
    {
      id: 'entry-3',
      metadata: { title: 'Something else', year: '2020' },
      contentState: 'full-text',
      verificationStatus: 'incomplete',
    },
    {
      id: 'entry-4',
      metadata: {},
      contentState: 'full-text',
    },
  ];
  const inclusions = [
    { entryId: 'entry-1', status: 'accepted' },
    { entryId: 'entry-2', status: 'accepted' },
    { entryId: 'entry-3', status: 'accepted' },
    { entryId: 'entry-4', status: 'candidate' },
  ];

  it('only checks accepted sources and reports missing citation details', () => {
    const result = citationIntegrity(entries, inclusions);
    expect(result.accepted).toBe(3);
    expect(result.metadataOnly).toBe(1);
    expect(result.incomplete).toBe(2);
    expect(result.missingMetadata.map((issue) => issue.entryId)).toEqual(['entry-3']);
    expect(result.missingMetadata[0]!.missing).toEqual(['author']);
  });

  it('finds the same work by DOI, ignoring the resolver prefix and case', () => {
    const result = citationIntegrity(entries, inclusions);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]!.kind).toBe('doi');
    expect(result.duplicates[0]!.entryIds).toEqual(['entry-1', 'entry-2']);
  });

  it('falls back to title and year when there is no DOI', () => {
    const result = citationIntegrity(
      [
        { id: 'a', metadata: { title: 'A Study!', authors: ['A'], year: 2020 } },
        { id: 'b', metadata: { title: 'a study', authors: ['B'], year: '2020' } },
      ],
      [
        { entryId: 'a', status: 'accepted' },
        { entryId: 'b', status: 'accepted' },
      ],
    );
    expect(result.duplicates[0]!.kind).toBe('title-year');
    expect(result.duplicates[0]!.entryIds).toEqual(['a', 'b']);
  });
});

describe('consistency and limitations', () => {
  it('counts contradictions, conflicts and rule findings', () => {
    const summary = consistencySummary([
      { kind: 'contradiction', title: 'A contradicts B', description: 'Why', severity: 'needs-human-judgment' },
      { kind: 'conflict', title: 'A conflicts with B', description: 'Why', severity: 'needs-human-judgment' },
      { kind: 'rule', ruleId: 'finding-dangling', title: 'Dangling', description: 'Why', severity: 'error' },
      { kind: 'rule', ruleId: 'finding-dangling', title: 'Dangling again', description: 'Why', severity: 'error' },
    ]);
    expect(summary.contradictions).toBe(1);
    expect(summary.conflicts).toBe(1);
    expect(summary.rules.get('finding-dangling')).toBe(2);
    expect(summary.items.map((item) => item.title)).toEqual(['A contradicts B', 'A conflicts with B']);
  });

  it('reads limitation connectors as limitation notes', () => {
    const notes = canvasLimitations(canvas());
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Machine-made finding');
    expect(notes[0]!.description).toContain('Extracted quote');
  });

  it('keeps the non-goal line explicit and score-free', () => {
    expect(INTEGRITY_NON_GOAL).toContain('plagiarism');
    expect(INTEGRITY_NON_GOAL).toContain('AI-detection');
    expect(INTEGRITY_NON_GOAL).toContain('no score');
  });
});
