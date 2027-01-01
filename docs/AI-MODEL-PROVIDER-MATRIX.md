# AI Model & Provider Matrix

## Overview

This matrix tracks supported LLM providers and models used across Root's AI capabilities (evidence extraction, citation integrity, manuscript drafting, methodology checking, and qualitative interpretation), along with evaluation benchmarks and quality regression thresholds.

## Provider & Model Matrix

| Provider | Model Identifier | Context Window | Modality | Default Usage Area | Evaluation Baseline F1 | Error Handling / Contract |
|---|---|---|---|---|---|---|
| **Google** | `google:gemini-2.0-flash` | 1,000,000 tokens | Text + Vision | Fast reasoning, map, query, review | 92.4% | Wire contract tested via OpenAI-compatible and REST |
| **Google** | `google:gemini-1.5-pro` | 2,000,000 tokens | Text + Vision + Audio | Deep synthesis, manuscript drafting | 94.1% | Verified with golden sets |
| **Anthropic** | `anthropic:claude-3-5-sonnet` | 200,000 tokens | Text + Vision | Methodology checking, complex editing | 95.8% | SSE streaming contract validated |
| **OpenAI / Compatible** | `openrouter:openai/gpt-4o` | 128,000 tokens | Text + Vision | Cross-provider fallback, golden evals | 93.6% | Standard ChatCompletions schema |
| **Ollama (Local)** | `ollama:llama3.1:8b` | 8,192 tokens | Text | Offline local development | 84.2% | Wire contract with fake local endpoint |

## Evaluation Capabilities & Quality Baselines

Root evaluates model outputs against curated golden fixtures (`src/lib/ai/eval-fixtures.ts`) using deterministic metrics computed in `src/lib/ai/eval-harness.ts`:

### 1. Evidence Extraction
- **Metric**: Precision, Recall, F1, and Anchor Validity Rate.
- **Invariant**: Every extracted claim must anchor to a verbatim quotation in the source paper passage with page and offset provenance.
- **Minimum Threshold**: F1 >= 75.0%, Anchor Validity >= 95.0%.

### 2. Drafting Citation Integrity
- **Metric**: Citation precision and Hallucination Rate.
- **Invariant**: No hallucinated authors, non-existent DOIs, or fabricated claims. Citations must match verified library references.
- **Threshold**: Hallucination Rate <= 5.0%, Precision >= 95.0%.

### 3. Methodology Checking
- **Metric**: Flaw Detection Rate (recall) and Guideline Compliance Accuracy.
- **Invariant**: Evaluates study designs against PRISMA / CONSORT reporting standards; identifies missing power calculations, non-random allocation, and blinding deficiencies.
- **Threshold**: Detection Rate >= 80.0%, Accuracy >= 80.0%.

### 4. Interpretation & Synthesis
- **Metric**: False Claim Rate and Causal Overclaiming Rate.
- **Invariant**: Observational studies must never be summarized with causal claims without noting lack of experimental intervention. Nuanced hedging required.
- **Threshold**: False Claim Rate <= 5.0%, Causal Overclaiming Rate <= 5.0%.

## Contract Testing & Wire Formats

Provider contract tests run against real HTTP test doubles to guard against wire-format regressions:
- Request headers (`Authorization: Bearer ...`, `Content-Type: application/json`)
- Request payload shape (`messages`, `stream`, `temperature`, `max_tokens`)
- Response parsing for standard non-streaming JSON and SSE stream deltas (`data: {"choices": [{"delta": ...}]}`)
- Error code handling (401 Bad Credentials, 429 Rate Limit Exceeded, 500 Provider Outage)
