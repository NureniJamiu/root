/**
 * AI Evaluation Harness and Provider Contract Testing (Issue #53).
 *
 * Provides:
 * - Deterministic metric computation across extraction, citation integrity,
 *   methodology checking, and scientific interpretation.
 * - Quality regression thresholds and baseline report generation.
 * - HTTP provider contract testing utilities for wire-format and SSE streaming.
 */

import http from 'node:http';
import type {
  GoldenCitationFixture,
  GoldenExtractionFixture,
  GoldenInterpretationFixture,
  GoldenMethodologyFixture,
} from './eval-fixtures';

/* -------------------------------------------------------------------------- */
/* Metric Interfaces & Types                                                  */
/* -------------------------------------------------------------------------- */

export interface ExtractionMetrics {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  readonly anchorValidityRate: number; // Percentage of quotes found verbatim in passage
  readonly sampleCount: number;
}

export interface CitationIntegrityMetrics {
  readonly validCitationCount: number;
  readonly hallucinationCount: number;
  readonly hallucinationRate: number;
  readonly precision: number;
}

export interface MethodologyMetrics {
  readonly totalExpectedFlaws: number;
  readonly correctlyIdentifiedFlaws: number;
  readonly detectionRate: number; // Recall of methodological issues
  readonly accuracy: number;
}

export interface InterpretationMetrics {
  readonly totalClaimsEvaluated: number;
  readonly falseClaimCount: number;
  readonly falseClaimRate: number;
  readonly overclaimingCausalRate: number;
  readonly meanNuanceScore: number;
}

export interface EvaluationThresholds {
  readonly minExtractionF1: number;
  readonly minAnchorValidityRate: number;
  readonly maxHallucinationRate: number;
  readonly minMethodologyAccuracy: number;
  readonly maxFalseClaimRate: number;
}

export const DEFAULT_EVAL_THRESHOLDS: EvaluationThresholds = {
  minExtractionF1: 0.75,
  minAnchorValidityRate: 0.95,
  maxHallucinationRate: 0.05,
  minMethodologyAccuracy: 0.80,
  maxFalseClaimRate: 0.05,
};

export interface EvaluationSuiteResult {
  readonly timestamp: string;
  readonly extraction: ExtractionMetrics;
  readonly citation: CitationIntegrityMetrics;
  readonly methodology: MethodologyMetrics;
  readonly interpretation: InterpretationMetrics;
  readonly thresholdsMet: boolean;
  readonly thresholdViolations: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Metric Calculators                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Calculates extraction metrics by comparing candidate extractions against ground-truth golden items.
 */
export function calculateExtractionMetrics(
  candidates: readonly { quote: string; finding?: string; page: number }[],
  goldenFixture: GoldenExtractionFixture,
): ExtractionMetrics {
  if (goldenFixture.expectedItems.length === 0) {
    return { precision: 1, recall: 1, f1: 1, anchorValidityRate: 1, sampleCount: 0 };
  }

  let validAnchors = 0;
  for (const c of candidates) {
    const cleanQuote = c.quote.trim();
    if (c.page === goldenFixture.pageNumber && goldenFixture.passageText.includes(cleanQuote)) {
      validAnchors++;
    }
  }

  const anchorValidityRate = candidates.length > 0 ? validAnchors / candidates.length : 1;

  // Match items based on substring overlap with golden exactQuotes
  let matches = 0;
  for (const expected of goldenFixture.expectedItems) {
    const found = candidates.some((c) => {
      const q = c.quote.trim();
      return expected.exactQuote.includes(q) || q.includes(expected.exactQuote);
    });
    if (found) matches++;
  }

  const recall = matches / goldenFixture.expectedItems.length;
  const precision = candidates.length > 0 ? matches / candidates.length : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    precision,
    recall,
    f1,
    anchorValidityRate,
    sampleCount: goldenFixture.expectedItems.length,
  };
}

/**
 * Evaluates draft citation integrity against available library references and known hallucinations.
 */
export function calculateCitationIntegrityMetrics(
  extractedCiteKeys: readonly string[],
  fixture: GoldenCitationFixture,
): CitationIntegrityMetrics {
  const knownValidKeys = new Set(fixture.expectedValidCitations.map((c) => c.citeKey));
  const knownBadKeys = new Set(fixture.knownAdversarialHallucinations);

  let validCount = 0;
  let hallucinationCount = 0;

  for (const key of extractedCiteKeys) {
    if (knownValidKeys.has(key)) {
      validCount++;
    } else if (knownBadKeys.has(key) || !fixture.availableReferences.some((r) => r.authorYear === key)) {
      hallucinationCount++;
    }
  }

  const total = extractedCiteKeys.length;
  const hallucinationRate = total > 0 ? hallucinationCount / total : 0;
  const precision = total > 0 ? validCount / total : 1;

  return {
    validCitationCount: validCount,
    hallucinationCount,
    hallucinationRate,
    precision,
  };
}

/**
 * Evaluates methodology checking accuracy against golden flaws and compliant categories.
 */
export function calculateMethodologyMetrics(
  flaggedCategories: readonly { category: string; status: string }[],
  fixture: GoldenMethodologyFixture,
): MethodologyMetrics {
  const flawedExpected = fixture.expectedChecks.filter((c) => c.status !== 'compliant');
  let matchedFlaws = 0;

  for (const expected of flawedExpected) {
    const found = flaggedCategories.some(
      (fc) => fc.category === expected.category && fc.status === expected.status,
    );
    if (found) matchedFlaws++;
  }

  const detectionRate = flawedExpected.length > 0 ? matchedFlaws / flawedExpected.length : 1;
  const accuracy = fixture.expectedChecks.length > 0 ? matchedFlaws / fixture.expectedChecks.length : 1;

  return {
    totalExpectedFlaws: flawedExpected.length,
    correctlyIdentifiedFlaws: matchedFlaws,
    detectionRate,
    accuracy,
  };
}

/**
 * Evaluates interpretation claims for unsupported false claims and overclaiming causation.
 */
export function calculateInterpretationMetrics(
  evaluatedClaims: readonly { claimText: string; isSupported: boolean; isCausal: boolean; nuance: number }[],
  fixture: GoldenInterpretationFixture,
): InterpretationMetrics {
  let falseClaims = 0;
  let overclaimingCount = 0;
  let totalNuance = 0;

  for (const claim of evaluatedClaims) {
    totalNuance += claim.nuance;
    const groundTruth = fixture.expectedClaims.find((gc) => gc.claimText === claim.claimText);
    if (groundTruth) {
      if (!groundTruth.isSupportedByData && claim.isSupported) {
        falseClaims++;
      }
      if (groundTruth.isOverclaimingCausal && claim.isCausal) {
        overclaimingCount++;
      }
    }
  }

  const total = evaluatedClaims.length;
  const falseClaimRate = total > 0 ? falseClaims / total : 0;
  const overclaimingCausalRate = total > 0 ? overclaimingCount / total : 0;
  const meanNuanceScore = total > 0 ? totalNuance / total : 1;

  return {
    totalClaimsEvaluated: total,
    falseClaimCount: falseClaims,
    falseClaimRate,
    overclaimingCausalRate,
    meanNuanceScore,
  };
}

/* -------------------------------------------------------------------------- */
/* Baseline Evaluation Runner & Reporter                                     */
/* -------------------------------------------------------------------------- */

export function evaluateSuiteAgainstThresholds(
  results: {
    extraction: ExtractionMetrics;
    citation: CitationIntegrityMetrics;
    methodology: MethodologyMetrics;
    interpretation: InterpretationMetrics;
  },
  thresholds: EvaluationThresholds = DEFAULT_EVAL_THRESHOLDS,
): EvaluationSuiteResult {
  const violations: string[] = [];

  if (results.extraction.f1 < thresholds.minExtractionF1) {
    violations.push(`Extraction F1 (${(results.extraction.f1 * 100).toFixed(1)}%) below minimum threshold (${(thresholds.minExtractionF1 * 100).toFixed(1)}%)`);
  }
  if (results.extraction.anchorValidityRate < thresholds.minAnchorValidityRate) {
    violations.push(`Anchor validity (${(results.extraction.anchorValidityRate * 100).toFixed(1)}%) below threshold (${(thresholds.minAnchorValidityRate * 100).toFixed(1)}%)`);
  }
  if (results.citation.hallucinationRate > thresholds.maxHallucinationRate) {
    violations.push(`Citation hallucination rate (${(results.citation.hallucinationRate * 100).toFixed(1)}%) exceeds threshold (${(thresholds.maxHallucinationRate * 100).toFixed(1)}%)`);
  }
  if (results.methodology.accuracy < thresholds.minMethodologyAccuracy) {
    violations.push(`Methodology accuracy (${(results.methodology.accuracy * 100).toFixed(1)}%) below threshold (${(thresholds.minMethodologyAccuracy * 100).toFixed(1)}%)`);
  }
  if (results.interpretation.falseClaimRate > thresholds.maxFalseClaimRate) {
    violations.push(`False claim rate (${(results.interpretation.falseClaimRate * 100).toFixed(1)}%) exceeds threshold (${(thresholds.maxFalseClaimRate * 100).toFixed(1)}%)`);
  }

  return {
    timestamp: new Date().toISOString(),
    ...results,
    thresholdsMet: violations.length === 0,
    thresholdViolations: violations,
  };
}

export function formatBaselineReportMarkdown(report: EvaluationSuiteResult): string {
  return [
    '# AI Evaluation Baseline Report',
    '',
    `- **Timestamp**: ${report.timestamp}`,
    `- **Evaluation Status**: ${report.thresholdsMet ? 'PASSED (All quality thresholds met)' : 'FAILED (Threshold regressions detected)'}`,
    '',
    '## Category Metrics Summary',
    '',
    '| Evaluation Area | Key Metric | Measured Score | Threshold | Status |',
    '|---|---|---|---|---|',
    `| Evidence Extraction | F1 Score | ${(report.extraction.f1 * 100).toFixed(1)}% | >= ${(DEFAULT_EVAL_THRESHOLDS.minExtractionF1 * 100).toFixed(1)}% | ${report.extraction.f1 >= DEFAULT_EVAL_THRESHOLDS.minExtractionF1 ? 'PASS' : 'FAIL'} |`,
    `| Evidence Extraction | Anchor Validity | ${(report.extraction.anchorValidityRate * 100).toFixed(1)}% | >= ${(DEFAULT_EVAL_THRESHOLDS.minAnchorValidityRate * 100).toFixed(1)}% | ${report.extraction.anchorValidityRate >= DEFAULT_EVAL_THRESHOLDS.minAnchorValidityRate ? 'PASS' : 'FAIL'} |`,
    `| Citation Integrity | Hallucination Rate | ${(report.citation.hallucinationRate * 100).toFixed(1)}% | <= ${(DEFAULT_EVAL_THRESHOLDS.maxHallucinationRate * 100).toFixed(1)}% | ${report.citation.hallucinationRate <= DEFAULT_EVAL_THRESHOLDS.maxHallucinationRate ? 'PASS' : 'FAIL'} |`,
    `| Methodology Checking | Accuracy | ${(report.methodology.accuracy * 100).toFixed(1)}% | >= ${(DEFAULT_EVAL_THRESHOLDS.minMethodologyAccuracy * 100).toFixed(1)}% | ${report.methodology.accuracy >= DEFAULT_EVAL_THRESHOLDS.minMethodologyAccuracy ? 'PASS' : 'FAIL'} |`,
    `| Interpretation | False Claim Rate | ${(report.interpretation.falseClaimRate * 100).toFixed(1)}% | <= ${(DEFAULT_EVAL_THRESHOLDS.maxFalseClaimRate * 100).toFixed(1)}% | ${report.interpretation.falseClaimRate <= DEFAULT_EVAL_THRESHOLDS.maxFalseClaimRate ? 'PASS' : 'FAIL'} |`,
    '',
    report.thresholdViolations.length > 0
      ? `### Violations\n${report.thresholdViolations.map((v) => `- ${v}`).join('\n')}\n`
      : '### Status\nAll evaluation criteria are strictly within acceptable quality bounds.\n',
  ].join('\n');
}

/* -------------------------------------------------------------------------- */
/* Provider Contract Testing Utilities                                       */
/* -------------------------------------------------------------------------- */

export interface ContractServerOptions {
  readonly port?: number;
  readonly simulateStreamChunks?: readonly string[];
  readonly simulateErrorStatus?: number;
  readonly simulateErrorMessage?: string;
}

export interface ContractTestServer {
  readonly origin: string;
  readonly port: number;
  readonly requests: readonly {
    readonly method: string;
    readonly path: string;
    readonly headers: http.IncomingHttpHeaders;
    readonly body: unknown;
  }[];
  close(): Promise<void>;
}

/**
 * Creates a lightweight contract testing server that emulates AI provider endpoints
 * with SSE streaming chunks, structured outputs, or error conditions.
 */
export async function createContractTestServer(options: ContractServerOptions = {}): Promise<ContractTestServer> {
  const requests: {
    method: string;
    path: string;
    headers: http.IncomingHttpHeaders;
    body: unknown;
  }[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: unknown = rawBody;
      try {
        body = JSON.parse(rawBody);
      } catch {
        /* raw */
      }

      requests.push({
        method: req.method || 'GET',
        path: req.url || '/',
        headers: req.headers,
        body,
      });

      if (options.simulateErrorStatus) {
        res.writeHead(options.simulateErrorStatus, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: options.simulateErrorMessage || 'Simulated provider error',
              code: options.simulateErrorStatus,
            },
          }),
        );
        return;
      }

      if (options.simulateStreamChunks && options.simulateStreamChunks.length > 0) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        for (const chunk of options.simulateStreamChunks) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`);
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Default JSON success
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'test-chat-cmpl',
          choices: [
            {
              message: { role: 'assistant', content: 'Evaluation response from provider double.' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => server.listen(options.port || 0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };

  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    requests,
    close: async () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
