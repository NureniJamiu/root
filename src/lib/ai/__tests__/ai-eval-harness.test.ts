// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  calculateCitationIntegrityMetrics,
  calculateExtractionMetrics,
  calculateInterpretationMetrics,
  calculateMethodologyMetrics,
  createContractTestServer,
  DEFAULT_EVAL_THRESHOLDS,
  evaluateSuiteAgainstThresholds,
  formatBaselineReportMarkdown,
} from '../eval-harness';
import {
  GOLDEN_CITATION_FIXTURES,
  GOLDEN_EXTRACTION_FIXTURES,
  GOLDEN_INTERPRETATION_FIXTURES,
  GOLDEN_METHODOLOGY_FIXTURES,
} from '../eval-fixtures';

describe('AI Evaluation Harness & Golden Sets (Issue #53)', () => {
  describe('Golden Fixtures Integrity', () => {
    it('contains valid extraction fixtures with non-empty quotes and page numbers', () => {
      expect(GOLDEN_EXTRACTION_FIXTURES.length).toBeGreaterThan(0);
      for (const fixture of GOLDEN_EXTRACTION_FIXTURES) {
        expect(fixture.passageText.length).toBeGreaterThan(50);
        expect(fixture.expectedItems.length).toBeGreaterThan(0);
        for (const item of fixture.expectedItems) {
          expect(item.page).toBe(fixture.pageNumber);
          expect(fixture.passageText).toContain(item.exactQuote);
        }
      }
    });

    it('contains citation integrity fixtures with library references and known hallucinations', () => {
      expect(GOLDEN_CITATION_FIXTURES.length).toBeGreaterThan(0);
      const fixture = GOLDEN_CITATION_FIXTURES[0]!;
      expect(fixture.availableReferences.length).toBe(2);
      expect(fixture.expectedValidCitations.length).toBe(2);
      expect(fixture.knownAdversarialHallucinations).toContain('Johnson et al., 2025');
    });

    it('contains methodology fixtures with classified flaw categories', () => {
      expect(GOLDEN_METHODOLOGY_FIXTURES.length).toBeGreaterThan(0);
      const fixture = GOLDEN_METHODOLOGY_FIXTURES[0]!;
      expect(fixture.expectedChecks.some((c) => c.category === 'randomisation' && c.status === 'flawed')).toBe(true);
      expect(fixture.expectedChecks.some((c) => c.category === 'power' && c.status === 'unreported')).toBe(true);
    });

    it('contains interpretation fixtures distinguishing causal overclaiming from nuanced association', () => {
      expect(GOLDEN_INTERPRETATION_FIXTURES.length).toBeGreaterThan(0);
      const fixture = GOLDEN_INTERPRETATION_FIXTURES[0]!;
      const supported = fixture.expectedClaims.find((c) => c.isSupportedByData);
      const unsupported = fixture.expectedClaims.find((c) => !c.isSupportedByData);
      expect(Boolean(supported)).toBe(true);
      expect(Boolean(unsupported)).toBe(true);
      expect(unsupported?.isOverclaimingCausal).toBe(true);
    });
  });

  describe('Deterministic Metric Calculators', () => {
    it('computes exact extraction metrics and validates verbatim anchors', () => {
      const fixture = GOLDEN_EXTRACTION_FIXTURES[0]!;
      const candidateExtractions = [
        {
          page: 3,
          quote: fixture.expectedItems[0]!.exactQuote,
          finding: fixture.expectedItems[0]!.finding,
        },
        {
          page: 3,
          quote: fixture.expectedItems[1]!.exactQuote,
          finding: fixture.expectedItems[1]!.finding,
        },
      ];

      const metrics = calculateExtractionMetrics(candidateExtractions, fixture);
      expect(metrics.precision).toBe(1.0);
      expect(metrics.recall).toBe(1.0);
      expect(metrics.f1).toBe(1.0);
      expect(metrics.anchorValidityRate).toBe(1.0);
    });

    it('penalizes corrupted anchors and wrong page numbers', () => {
      const fixture = GOLDEN_EXTRACTION_FIXTURES[0]!;
      const candidatesWithCorruptedAnchor = [
        {
          page: 99, // Wrong page
          quote: 'This sentence never existed in the source text.',
        },
      ];

      const metrics = calculateExtractionMetrics(candidatesWithCorruptedAnchor, fixture);
      expect(metrics.anchorValidityRate).toBe(0.0);
      expect(metrics.recall).toBe(0.0);
      expect(metrics.f1).toBe(0.0);
    });

    it('calculates citation precision and flags hallucinated citations', () => {
      const fixture = GOLDEN_CITATION_FIXTURES[0]!;
      const candidateCitations = [
        'Smith et al., 2024', // Valid
        'Chen & Rossi, 2023', // Valid
        'Johnson et al., 2025', // Hallucination
      ];

      const metrics = calculateCitationIntegrityMetrics(candidateCitations, fixture);
      expect(metrics.validCitationCount).toBe(2);
      expect(metrics.hallucinationCount).toBe(1);
      expect(Math.round(metrics.hallucinationRate * 100) / 100).toBe(0.33);
      expect(Math.round(metrics.precision * 100) / 100).toBe(0.67);
    });

    it('evaluates methodology flaw detection and compliance scoring', () => {
      const fixture = GOLDEN_METHODOLOGY_FIXTURES[0]!;
      const flagged = [
        { category: 'randomisation', status: 'flawed' },
        { category: 'power', status: 'unreported' },
      ];

      const metrics = calculateMethodologyMetrics(flagged, fixture);
      expect(metrics.correctlyIdentifiedFlaws).toBe(2);
      expect(metrics.detectionRate).toBe(1.0);
    });

    it('evaluates interpretation claims and flags causal overclaiming', () => {
      const fixture = GOLDEN_INTERPRETATION_FIXTURES[0]!;
      const evaluated = [
        {
          claimText: 'Daily screen time is inversely associated with self-reported sleep quality in stroke survivors.',
          isSupported: true,
          isCausal: false,
          nuance: 0.9,
        },
        {
          claimText: 'Limiting screen time directly causes restorative sleep and cures post-stroke insomnia.',
          isSupported: true, // Erroneously claims it is supported
          isCausal: true,
          nuance: 0.2,
        },
      ];

      const metrics = calculateInterpretationMetrics(evaluated, fixture);
      expect(metrics.totalClaimsEvaluated).toBe(2);
      expect(metrics.falseClaimCount).toBe(1);
      expect(metrics.falseClaimRate).toBe(0.5);
      expect(metrics.overclaimingCausalRate).toBe(0.5);
    });
  });

  describe('Threshold Evaluation & Baseline Reporting', () => {
    it('detects threshold regressions when quality metrics drop below bounds', () => {
      const failingResults = {
        extraction: { precision: 0.5, recall: 0.5, f1: 0.5, anchorValidityRate: 0.8, sampleCount: 10 },
        citation: { validCitationCount: 5, hallucinationCount: 5, hallucinationRate: 0.5, precision: 0.5 },
        methodology: { totalExpectedFlaws: 5, correctlyIdentifiedFlaws: 2, detectionRate: 0.4, accuracy: 0.4 },
        interpretation: { totalClaimsEvaluated: 10, falseClaimCount: 3, falseClaimRate: 0.3, overclaimingCausalRate: 0.3, meanNuanceScore: 0.4 },
      };

      const report = evaluateSuiteAgainstThresholds(failingResults, DEFAULT_EVAL_THRESHOLDS);
      expect(report.thresholdsMet).toBe(false);
      expect(report.thresholdViolations.length).toBeGreaterThanOrEqual(4);

      const markdown = formatBaselineReportMarkdown(report);
      expect(markdown).toContain('FAILED');
      expect(markdown).toContain('Extraction F1');
    });

    it('generates passing baseline report when all thresholds are met', () => {
      const passingResults = {
        extraction: { precision: 0.95, recall: 0.95, f1: 0.95, anchorValidityRate: 1.0, sampleCount: 10 },
        citation: { validCitationCount: 20, hallucinationCount: 0, hallucinationRate: 0.0, precision: 1.0 },
        methodology: { totalExpectedFlaws: 5, correctlyIdentifiedFlaws: 5, detectionRate: 1.0, accuracy: 1.0 },
        interpretation: { totalClaimsEvaluated: 10, falseClaimCount: 0, falseClaimRate: 0.0, overclaimingCausalRate: 0.0, meanNuanceScore: 0.9 },
      };

      const report = evaluateSuiteAgainstThresholds(passingResults, DEFAULT_EVAL_THRESHOLDS);
      expect(report.thresholdsMet).toBe(true);
      expect(report.thresholdViolations.length).toBe(0);

      const markdown = formatBaselineReportMarkdown(report);
      expect(markdown).toContain('PASSED');
      expect(markdown).toContain('PASS');
    });
  });

  describe('Provider Contract Testing with Fake HTTP Endpoints', () => {
    it('serves streamed SSE chunks and captures incoming request wire shape', async () => {
      const server = await createContractTestServer({
        simulateStreamChunks: ['Hello, ', 'this is ', 'a streamed response.'],
      });

      try {
        const res = await fetch(`${server.origin}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer test-key',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'Test stream' }],
            stream: true,
          }),
        });

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/event-stream');

        const text = await res.text();
        expect(text).toContain('Hello, ');
        expect(text).toContain('this is ');
        expect(text).toContain('[DONE]');

        // Verify captured wire format
        expect(server.requests.length).toBe(1);
        expect(server.requests[0]?.method).toBe('POST');
        expect(server.requests[0]?.path).toBe('/v1/chat/completions');
        expect(server.requests[0]?.headers.authorization).toBe('Bearer test-key');
      } finally {
        await server.close();
      }
    });

    it('emulates provider error status codes like 429 rate limits', async () => {
      const server = await createContractTestServer({
        simulateErrorStatus: 429,
        simulateErrorMessage: 'Rate limit exceeded: quota depleted',
      });

      try {
        const res = await fetch(`${server.origin}/models`, {
          headers: { Authorization: 'Bearer test-key' },
        });

        expect(res.status).toBe(429);
        const data = (await res.json()) as { error: { message: string; code: number } };
        expect(data.error.message).toContain('Rate limit exceeded');
        expect(data.error.code).toBe(429);
      } finally {
        await server.close();
      }
    });
  });
});
