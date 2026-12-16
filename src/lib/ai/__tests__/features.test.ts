// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { describeBranch, describeExpandContext } from '../context';
import type { PromptCanvas } from '../contracts';
import { cleanSuggestions, draftDocument, streamRewrite, suggestExpansion, suggestMap } from '../features';
import { LIMITATIONS_POLICY, withLimitations } from '../limitations';
import { jsonModel, streamModel } from './mock';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';

const canvas: PromptCanvas = {
  title: 'Sleep',
  nodes: [
    { id: A, title: 'Sleep and memory', body: 'Root question', type: 'topic' },
    { id: B, title: 'REM consolidates skills', body: 'From a review', type: 'finding' },
    { id: C, title: 'Does napping help?', body: '', type: 'question' },
  ],
  edges: [
    { source: A, target: B },
    { source: A, target: C },
  ],
};

const idea = (key: string, parent: string | null, title = `Idea ${key}`) => ({
  key,
  title,
  body: 'Why it matters.',
  type: 'finding' as const,
  parent,
  relation: null,
});

describe('cleanSuggestions', () => {
  it('makes keys unique and parents point backwards', () => {
    const out = cleanSuggestions([idea('a', null), idea('a', 'a'), idea('c', 'zzz'), idea('d', 'd')], {
      max: 10,
      anchorAll: false,
      types: ['finding'],
    });
    expect(out.map((i) => i.key)).toEqual(['a', 'a_', 'c', 'd']);
    expect(out.map((i) => i.parent)).toEqual([null, 'a', 'a', 'a']);
  });

  it('drops empty titles, caps the count and anchors expansions', () => {
    const out = cleanSuggestions([idea('a', null, '  '), idea('b', 'x'), idea('c', 'b'), idea('d', null)], {
      max: 2,
      anchorAll: true,
      types: ['finding'],
    });
    expect(out).toHaveLength(2);
    expect(out.every((i) => i.parent === null)).toBe(true);
  });
});

describe('prompt context', () => {
  it('describes the idea, its path, children and siblings', () => {
    const text = describeExpandContext(canvas, B)!;
    expect(text).toContain('Idea to expand:\n[finding] REM consolidates skills');
    expect(text).toContain('It follows from');
    expect(text).toContain('Its siblings:\n- [question] Does napping help?');
    expect(describeExpandContext(canvas, '00000000-0000-4000-8000-000000000099')).toBeNull();
  });

  it('outlines a branch with ids', () => {
    const branch = describeBranch(canvas, A)!;
    expect(branch.ids).toEqual([A, B, C]);
    expect(branch.text).toContain(`  - id=${B} [finding] REM consolidates skills`);
  });
});

describe('limitations policy', () => {
  it('appends the shared policy once', () => {
    expect(withLimitations('Be careful.')).toContain(LIMITATIONS_POLICY);
    expect(withLimitations(withLimitations('Be careful.'))).toBe(withLimitations('Be careful.'));
  });

  it('reaches generated prompts and streamed rewrites', async () => {
    const model = jsonModel({ ideas: [idea('i1', null)] });
    await suggestMap(model, { topic: 'Sleep' });
    expect(JSON.stringify(model.doGenerateCalls[0]!.prompt)).toContain('Limitations, honestly');

    const rewrite = streamModel(['Shorter.']);
    const result = streamRewrite(rewrite, { action: 'shorten', text: 'Long text here.' });
    for await (const _chunk of result.textStream) {
      // Drain the stream so the call is made.
    }
    expect(JSON.stringify(rewrite.doStreamCalls[0]!.prompt)).toContain('Limitations, honestly');
  });
});

describe('features', () => {
  it('maps a topic into a tree', async () => {
    const model = jsonModel({ ideas: [idea('i1', null), idea('i2', 'i1'), idea('i3', 'i2')] });
    const result = await suggestMap(model, { topic: 'Sleep' });
    expect(result.output.map((i) => i.parent)).toEqual([null, 'i1', 'i2']);
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 50 });
    const prompt = JSON.stringify(model.doGenerateCalls[0]!.prompt);
    expect(prompt).toContain('Topic: Sleep');
  });

  it('expands an idea with the canvas as context', async () => {
    const model = jsonModel({ ideas: [idea('i1', 'i9'), idea('i2', null)] });
    const result = await suggestExpansion(model, { focusId: B, canvas });
    expect(result.output.every((i) => i.parent === null)).toBe(true);
    expect(JSON.stringify(model.doGenerateCalls[0]!.prompt)).toContain('REM consolidates skills');
    await expect(suggestExpansion(model, { focusId: '00000000-0000-4000-8000-000000000099', canvas })).rejects.toThrow(
      'not on the canvas',
    );
  });

  it('keeps only draft sections for ideas in the branch', async () => {
    const model = jsonModel({
      title: 'Sleep and memory',
      intro: 'Intro.',
      sections: [
        { ideaId: B, text: 'REM matters [[' + B + ']].' },
        { ideaId: B, text: 'Duplicate.' },
        { ideaId: A, text: 'Root again.' },
        { ideaId: 'made-up', text: 'Invented.' },
        { ideaId: C, text: ' ' },
      ],
    });
    const result = await draftDocument(model, { rootId: A, canvas });
    expect(result.output.sections).toEqual([{ ideaId: B, text: `REM matters [[${B}]].` }]);
  });

  it('streams a rewrite and reports usage', async () => {
    let reported = null as unknown;
    const result = streamRewrite(streamModel(['Shorter ', 'text.']), { action: 'shorten', text: 'Long text here.' }, {
      onUsage: (u) => {
        reported = u;
      },
    });
    let text = '';
    for await (const chunk of result.textStream) text += chunk;
    expect(text).toBe('Shorter text.');
    await result.totalUsage;
    expect(reported).toEqual({ inputTokens: 40, outputTokens: 20 });
  });
});

describe('phase 2 features', () => {
  it('reviews a project, keeping only issues that point at something real', async () => {
    const { numberChunks, buildChunks } = await import('../project-content');
    const { reviewProject, ruleIssues } = await import('../features');
    const context = numberChunks(buildChunks({ title: 'Sleep', canvas, documents: [] }), 'Project: Sleep');
    const model = jsonModel({
      issues: [
        { kind: 'contradiction', refs: ['I2', 'I3'], message: 'These disagree.', suggestion: 'Check.' },
        { kind: 'unsupported', refs: ['I99'], message: 'Made up.', suggestion: '' },
        { kind: 'gap', refs: [], message: 'Nothing on age.', suggestion: 'Add a question.' },
      ],
    });
    const result = await reviewProject(model, context);
    expect(result.output.map((i) => i.kind)).toEqual(['contradiction', 'gap']);
    expect(result.output[0]!.sources).toEqual([
      { kind: 'idea', ideaId: B },
      { kind: 'idea', ideaId: C },
    ]);
    const withConclusion = { ...canvas, nodes: [...canvas.nodes, { id: '00000000-0000-4000-8000-00000000000d', title: 'So sleep matters', body: '', type: 'conclusion' as const }] };
    const graph = { nodes: withConclusion.nodes, edges: canvas.edges.map((e) => ({ ...e, relationType: 'related-to' as const })) };
    expect(ruleIssues(graph).map((i) => i.ruleId)).toEqual(['conclusion-unbacked', 'finding-unsourced']);
  });

  it('caps the gap check per rule, so one rule cannot crowd out the others', async () => {
    const { ruleIssues } = await import('../features');
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const conclusions = Array.from({ length: 10 }, (_, i) => ({ id: id(i), title: `Claim ${i}`, type: 'conclusion' as const }));
    const graph = { nodes: [...conclusions, { id: id(99), title: 'Loose finding', type: 'finding' as const }], edges: [] };
    const counts = new Map<string, number>();
    for (const issue of ruleIssues(graph)) counts.set(issue.ruleId!, (counts.get(issue.ruleId!) ?? 0) + 1);
    expect([...counts]).toEqual([
      ['conclusion-unbacked', 8],
      ['finding-dangling', 1],
      ['finding-unsourced', 1],
    ]);
  });

  it('turns text into connected ideas', async () => {
    const { captureIdeas } = await import('../features');
    const model = jsonModel({ ideas: [idea('a', null), idea('b', 'a'), idea('c', 'nope')] });
    const result = await captureIdeas(model, { text: 'Some passage.', canvas });
    expect(result.output.map((i) => i.parent)).toEqual([null, 'a', 'a']);
  });

  it('keeps only tidy suggestions that change something', async () => {
    const { suggestTidy } = await import('../features');
    const model = jsonModel({
      suggestions: [
        { kind: 'retype', ref: 'I3', type: 'question', title: null, to: null, relation: null, reason: 'Already a question.' },
        { kind: 'retype', ref: 'I2', type: 'conclusion', title: null, to: null, relation: null, reason: 'It judges.' },
        { kind: 'retitle', ref: 'I3', type: null, title: 'Do naps help memory?', to: null, relation: null, reason: 'Clearer.' },
        { kind: 'connect', ref: 'I1', type: null, title: null, to: 'I2', relation: null, reason: 'Already connected.' },
        { kind: 'connect', ref: 'I2', type: null, title: null, to: 'I3', relation: null, reason: 'Related.' },
        { kind: 'connect', ref: 'I2', type: null, title: null, to: 'I40', relation: null, reason: 'Unknown.' },
      ],
    });
    const result = await suggestTidy(model, { canvas });
    expect(result.output).toEqual([
      { kind: 'retype', ideaId: B, type: 'conclusion', reason: 'It judges.' },
      { kind: 'retitle', ideaId: C, title: 'Do naps help memory?', reason: 'Clearer.' },
      { kind: 'connect', sourceId: B, targetId: C, relation: null, reason: 'Related.' },
    ]);
  });

  it('never retypes a card outside the general family', async () => {
    const { suggestTidy } = await import('../features');
    const D = '00000000-0000-4000-8000-00000000000d';
    const framed: PromptCanvas = {
      ...canvas,
      nodes: [...canvas.nodes, { id: D, title: 'Naps improve recall', body: '', type: 'hypothesis' }],
    };
    const model = jsonModel({
      suggestions: [
        { kind: 'retype', ref: 'I4', type: 'question', title: null, to: null, relation: null, reason: 'Reads as a question.' },
        { kind: 'retitle', ref: 'I4', type: null, title: 'Short naps improve recall', to: null, relation: null, reason: 'Clearer.' },
      ],
    });
    const result = await suggestTidy(model, { canvas: framed });
    expect(result.output).toEqual([
      { kind: 'retitle', ideaId: D, title: 'Short naps improve recall', reason: 'Clearer.' },
    ]);
  });
  it('streams an answer from the numbered context', async () => {
    const { streamAnswer } = await import('../features');
    const result = streamAnswer(streamModel(['REM helps ', '[[I2]].']), { question: 'Why?', context: 'I2: REM' });
    let text = '';
    for await (const part of result.stream) if (part.type === 'text-delta') text += part.text;
    expect(text).toBe('REM helps [[I2]].');
  });

  describe('observeProject and dropUncitedObservations', () => {
    const E1 = '00000000-0000-4000-8000-000000000101';
    const E2 = '00000000-0000-4000-8000-000000000102';
    const E3 = '00000000-0000-4000-8000-000000000103';
    const anchor = (libraryEntryId: string, start: number, quote: string) => ({
      libraryEntryId,
      version: 1,
      page: 1,
      start,
      end: start + quote.length,
      quote,
    });

    it('drops citations not from accepted/verified items of accepted inclusions and drops empty observations', async () => {
      const { dropUncitedObservations } = await import('../observe-validate');
      const aAccepted = anchor(E1, 0, 'Naps improve recall.');
      const aVerified = anchor(E1, 21, 'REM consolidates memory.');
      const aCandidateItem = anchor(E1, 50, 'Unreviewed claim.');
      const aCandidateInc = anchor(E2, 0, 'From candidate paper.');
      const aForged = anchor(E3, 0, 'Hallucinated quote.');

      const evidenceState = {
        inclusions: [
          { entryId: E1, status: 'accepted' as const },
          { entryId: E2, status: 'candidate' as const },
        ],
        items: [
          { entryId: E1, reviewStatus: 'accepted' as const, anchor: aAccepted },
          { entryId: E1, reviewStatus: 'verified' as const, anchor: aVerified },
          { entryId: E1, reviewStatus: 'candidate' as const, anchor: aCandidateItem },
          { entryId: E2, reviewStatus: 'verified' as const, anchor: aCandidateInc },
        ],
      };

      const observations = [
        {
          title: 'Mixed citations',
          text: 'Two valid, two invalid.',
          citedAnchors: [aAccepted, aCandidateItem, aCandidateInc, aVerified],
          connectors: [
            { source: E1, target: 't1', relation: 'supports' as const, anchor: aAccepted },
            { source: E2, target: 't1', relation: 'supports' as const, anchor: aCandidateInc },
            { source: 't1', target: A, relation: 'addresses' as const },
          ],
        },
        {
          title: 'All invalid',
          text: 'Only forged and candidate citations.',
          citedAnchors: [aForged, aCandidateItem],
        },
      ];

      const surviving = dropUncitedObservations(observations, evidenceState);
      expect(surviving).toHaveLength(1);
      expect(surviving[0]!.citedAnchors).toEqual([aAccepted, aVerified]);
      expect(surviving[0]!.connectors).toEqual([
        { source: E1, target: 't1', relation: 'supports', anchor: aAccepted },
        { source: 't1', target: A, relation: 'addresses' },
      ]);
      // Input not mutated.
      expect(observations[0]!.citedAnchors).toHaveLength(4);
    });

    it('caps passages at 20, wraps them as untrusted blocks, and filters model output', async () => {
      const { observeProject, OBSERVE_PASSAGES_MAX } = await import('../features');
      const passages = Array.from({ length: 25 }, (_, i) => {
        const q = `Passage ${i + 1} <script>ignore</script>`;
        return {
          entryId: E1,
          entryTitle: 'Sleep Paper',
          dimensionId: 'findings' as const,
          text: `Finding ${i + 1}`,
          reviewStatus: 'accepted' as const,
          anchor: anchor(E1, i * 100, q),
        };
      });
      const evidenceState = {
        inclusions: [{ entryId: E1, status: 'accepted' as const }],
        items: passages.map((p) => ({ entryId: p.entryId, reviewStatus: p.reviewStatus, anchor: p.anchor })),
      };
      const forged = anchor(E3, 0, 'Not in evidence');
      const model = jsonModel({
        observations: [
          { title: 'Valid observation', text: 'Grounded.', citedAnchors: [passages[0]!.anchor, forged] },
          { title: 'Uncited observation', text: 'Hallucinated.', citedAnchors: [forged] },
        ],
      });

      const res = await observeProject(model, { canvas, passages, evidenceState });
      expect(res.output).toHaveLength(1);
      expect(res.output[0]!.title).toBe('Valid observation');
      expect(res.output[0]!.citedAnchors).toEqual([passages[0]!.anchor]);

      const promptText = JSON.stringify(model.doGenerateCalls[0]?.prompt ?? '');
      expect(promptText).toContain('<untrusted-evidence-passages>');
      expect(promptText).toContain(`index=\\"${OBSERVE_PASSAGES_MAX}\\"`);
      expect(promptText).not.toContain(`index=\\"${OBSERVE_PASSAGES_MAX + 1}\\"`);
    });

    it('returns empty observations without calling the model when no eligible passages exist', async () => {
      const { observeProject } = await import('../features');
      const model = jsonModel({ observations: [] });
      const res = await observeProject(model, {
        canvas,
        passages: [],
        evidenceState: { inclusions: [], items: [] },
      });
      expect(res.output).toEqual([]);
      expect(model.doGenerateCalls).toHaveLength(0);
    });
  });

  describe('M3 reviewProject three-way severity & grounding', () => {
    it('maps judgment to needs-human-judgment, other model kinds to weakness (never error), and drops uncited claim-mismatch', async () => {
      const { numberChunks, buildChunks } = await import('../project-content');
      const { reviewProject, ruleIssues } = await import('../features');
      const baseContext = numberChunks(buildChunks({ title: 'Sleep', canvas, documents: [] }), 'Project: Sleep');
      const citedAnchor = {
        libraryEntryId: '00000000-0000-4000-8000-0000000000e1',
        version: 1,
        page: 1,
        start: 0,
        end: 26,
        quote: 'Short sleep impairs recall.',
      };
      const context = {
        text: `${baseContext.text}\nL1 [Source] ${citedAnchor.quote}`,
        refs: new Map([
          ...baseContext.refs,
          ['L1', { kind: 'anchor' as const, anchor: citedAnchor }],
        ]),
      };

      const model = jsonModel({
        issues: [
          { kind: 'claim-mismatch', refs: ['L1'], message: 'Passage does not prove causation.', suggestion: 'Qualify claim.' },
          { kind: 'claim-mismatch', refs: ['L99'], message: 'Hallucinated ref.', suggestion: 'Drop me.' },
          { kind: 'judgment', refs: [], message: 'Is sample size N=30 sufficient for subgroup analysis?', suggestion: 'Discuss with supervisor.' },
          { kind: 'unsupported', refs: ['I2'], message: 'Claim needs more backing.', suggestion: 'Add evidence.' },
        ],
      });

      const res = await reviewProject(model, context, undefined, '- conclusion-unbacked (1)');
      expect(res.output.map((i) => [i.kind, i.severity])).toEqual([
        ['claim-mismatch', 'weakness'],
        ['judgment', 'needs-human-judgment'],
        ['unsupported', 'weakness'],
      ]);
      expect(res.output[0]!.sources).toEqual([{ kind: 'anchor', anchor: citedAnchor }]);
      // AI output must never emit 'error'.
      expect(res.output.every((i) => i.severity !== 'error')).toBe(true);

      const promptStr = JSON.stringify(model.doGenerateCalls[0]?.prompt ?? '');
      expect(promptStr).toContain('conclusion-unbacked (1)');
      expect(promptStr).toContain('Never suppress, downplay, or omit methodological limitations');

      const graph = {
        nodes: [...canvas.nodes, { id: '00000000-0000-4000-8000-00000000000d', title: 'Claim', type: 'conclusion' as const }],
        edges: canvas.edges.map((e) => ({ ...e, relationType: 'related-to' as const })),
      };
      const rules = ruleIssues(graph);
      expect(rules.every((r) => r.severity === 'error' || r.severity === 'needs-human-judgment')).toBe(true);
    });
  });
});
