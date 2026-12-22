# Testing and flake policy

Root has four layers of automated checks. CI runs all of them on every pull
request (`.github/workflows/ci.yml`).

| Layer | Command | What it covers |
| --- | --- | --- |
| Static checks | `npm run lint`, `npm run typecheck` | Type errors and lint rules |
| Unit tests | `npm run test:run` | Stores, routes, schema, UI components, and provider/registry contract tests |
| Browser E2E | `npm run e2e` | Full user flows in Chromium against the Node API server |
| Worker runtime integration | `npm run build && npm run test:worker` | The real Worker (`src/worker.ts`) under Wrangler/workerd with local D1 + R2 and fake HTTP providers |

## Provider contract tests

AI provider and scholarly-registry contract tests stand up real local HTTP
servers (`node:http`) and point the production client code at them through the
base-URL environment overrides:

- `GOOGLE_GENERATIVE_AI_BASE_URL`
- `ANTHROPIC_BASE_URL`
- `OPENROUTER_BASE_URL`
- `OLLAMA_BASE_URL`
- `OPENALEX_BASE_URL`

They exercise the real SDK/provider wire format, request paths, auth headers,
request bodies, response parsing and error propagation. Do not replace these
with in-process module mocks: a unit mock would keep passing after an upstream
API shape changes. When a provider changes its contract, update the fake
endpoint and the assertions together.

## Worker runtime integration

`tests/worker-runtime.test.ts` builds no mocks inside the Worker. It:

1. applies every D1 migration to a temporary local Wrangler state directory;
2. starts `wrangler dev --local --test-scheduled` with temporary D1 + R2 state;
3. starts fake OpenAlex and Ollama-compatible HTTP endpoints in the test
   process;
4. drives auth (sign-up, session, sign-out, sign-in), project save/load, R2
   asset and PDF original serving, document export (JSON + ZIP), and library
   ingestion including the PDF pipeline;
5. invokes the Cron Trigger handler with `/__scheduled?cron=*+*+*+*+*` and
   asserts the queued ingestion job drains to completion.

The test deletes its temporary Wrangler state directory when it finishes. The
Worker job needs `npm run build` first because the Worker serves the built
`dist/` assets.

## Flake policy

**A flaky test is a bug until proven otherwise.** Retries hide races and make
CI give false confidence, so CI does not retry failed tests.

1. **Fix the root cause.** Common causes are missing waits on an async save,
   clicking a tab while a request is still in flight, asserting on a loading
   state that can change, and fixed short timeouts under parallel load. Prefer
   waiting for the observable outcome (a response, an enabled button, a row)
   over adding arbitrary sleeps.
2. **Do not add retries.** Playwright retries are `0` by default in every
   environment, including local runs and CI. `E2E_RETRIES` exists only for
   local triage (`E2E_RETRIES=1 npm run e2e -- <spec>`); CI sets
   `E2E_RETRIES=0` and a PR must not rely on retries to pass.
3. **Do not raise timeouts to paper over a hang.** The Playwright config gives
   canvas loading and browser-side PDF extraction realistic headroom
   (`timeout: 60_000`, `expect.timeout: 15_000`), and tests may raise a specific
   assertion only with a comment explaining why. A test that consistently
   needs a longer timeout is likely waiting for the wrong signal.
4. **Keep parallelism bounded.** Playwright runs with 4 workers locally and 1
   worker in CI so CPU contention does not turn slow renders into failures.
   Override locally with `E2E_WORKERS`.
5. **Quarantine only when a fix is genuinely out of scope.** A quarantined test
   must:
   - be marked with `test.fixme` (or `test.skip`) and a comment naming the
     **owner** (person or team) and a tracking issue;
   - be listed in the quarantine table below;
   - have a removal plan and an expiry date;
   - never be silently deleted or left disabled without an owner.

   Quarantined tests still appear as skipped in the Playwright report and in
   CI output.

### Quarantined tests

| Test | Owner | Tracking issue | Reason | Expires |
| --- | --- | --- | --- | --- |
| _None currently_ | | | | |

When a quarantine is added or removed, update this table in the same pull
request.

## Reproducing and validating

Run the full browser suite three times with retries disabled before treating an
E2E change as stable:

```bash
for i in 1 2 3; do
  E2E_RETRIES=0 npm run e2e || exit 1
done
```

A single failing run is not excused by a passing retry. Reproduce it, fix the
race or quarantine it with an owner, then repeat the full suite.

Useful targeted checks while triaging:

```bash
npx playwright test e2e/analysis-and-coding.spec.ts --repeat-each=3
npx playwright test --trace on --workers=1
npx vitest run src/lib/ai/__tests__/providers.contract.test.ts
npx vitest run --config vitest.worker.config.ts
```
