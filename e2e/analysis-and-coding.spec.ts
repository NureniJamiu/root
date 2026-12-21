/**
 * M7 analysis & coding workspace check:
 *   1. Quantitative: methodology-gated Welch t-test on an immutable tabular
 *      version → inspect statistics, assumptions and exact executable script,
 *      download the script → promote into a traceable researcher Finding that
 *      opens M3's literature comparison. Then import an external SPSS result
 *      with assumptions and syntax as the escape hatch.
 *   2. Qualitative: code exact transcript spans, propose AI candidate codes
 *      (kept inert until accepted), accept/rename/merge/reject candidates,
 *      synthesize an accepted theme with contrasting perspective, negative
 *      cases and Objective / Research Question links, then promote the theme
 *      into a traceable Finding and open literature comparison.
 */
import { readFile } from 'node:fs/promises';

import type { Page } from '@playwright/test';

import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';

const allowance = { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' };

const SCORES_CSV = 'id,score,group\np1,1,A\np2,2,A\np3,2,A\np4,3,A\np5,5,B\np6,6,B\np7,6,B\np8,7,B\n';

const TRANSCRIPT = [
  'Interviewer: How do you handle shift handoffs?',
  'P1: We lose track when shifts change.',
  'P2: The checklist helps a lot.',
  'P1: Sometimes the checklist is ignored.',
].join('\n');

type DebugWindow = {
  __ROOT_CANVAS_ACTIONS__: { select(id: string | null): void };
  __ROOT_CANVAS_STORE__: {
    getState(): {
      canvas: {
        nodes: Array<{
          id: string;
          title: string;
          type: string;
          body: string;
          fields: Record<string, unknown>;
        }>;
        edges: Array<{ id: string; source: string; target: string; relationType: string }>;
      };
    };
  };
};

async function mockAiConfig(page: Page): Promise<void> {
  await page.route('**/api/ai/config', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        plan: 'pro',
        planLabel: 'Pro',
        features: [
          'ai.map',
          'ai.expand',
          'ai.rewrite',
          'ai.ask',
          'ai.capture',
          'ai.tidy',
          'ai.methodology',
          'ai.interpret',
          'ai.code',
          'ai.transcribe',
          'ai.query',
          'ai.script',
          'ai.describe',
          'ai.draft',
          'ai.review',
          'ai.research',
          'models.premium',
        ],
        allowance: { ...allowance, used: 0 },
        models: [],
        selectedModelId: null,
        activeModels: { fast: 'google:gemini-3.8-flash', smart: 'google:gemini-3.8-flash' },
        keys: [],
        appProviders: ['google'],
        acceptRates: [],
        semanticSearch: true,
        researchSources: ['Wikipedia', 'OpenAlex'],
      },
    }),
  );
}

async function addStandalone(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as DebugWindow).__ROOT_CANVAS_ACTIONS__.select(null),
  );
  await addIdea(page);
}

async function canvasNodes(page: Page): Promise<Array<{ id: string; title: string; type: string }>> {
  return page.evaluate(() =>
    (window as unknown as DebugWindow).__ROOT_CANVAS_STORE__.getState().canvas.nodes.map((n) => ({
      id: n.id,
      title: n.title,
      type: n.type,
    })),
  );
}

async function nodeId(page: Page, title: string): Promise<string> {
  const found = (await canvasNodes(page)).find((n) => n.title === title);
  expect(found, `expected canvas node "${title}"`).toBeTruthy();
  return found!.id;
}

async function activeProjectId(page: Page): Promise<string> {
  const id = await page.evaluate(() => localStorage.getItem('root-ui:active-project-id'));
  expect(id).toBeTruthy();
  return id!;
}

function idFromTestId(testId: string | null, prefix: string): string {
  expect(testId, `expected testid starting with ${prefix}`).toBeTruthy();
  return testId!.slice(prefix.length);
}

async function startProject(page: Page, objective: string, topic: string): Promise<void> {
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('intake-has-topic').click();
  await page.getByTestId('intake-topic').fill(topic);
  await page.getByTestId('intake-continue').click();
  await page.getByTestId('next-step-add-objective-action').click();
  await page.getByTestId('node-editor-title').fill(objective);
  await page.getByTestId('node-editor-save').click();
}

async function addVariable(
  page: Page,
  title: string,
  role: 'dependent' | 'independent',
  level: 'nominal' | 'ordinal' | 'interval' | 'ratio',
): Promise<void> {
  await addStandalone(page);
  await page.getByTestId('node-editor-type-variable').click();
  await page.getByTestId('node-editor-title').fill(title);
  await page.getByTestId('node-editor-field-role').selectOption(role);
  await page.getByTestId('node-editor-field-measurementLevel').selectOption(level);
  await page.getByTestId('node-editor-save').click();
}

async function addInstrument(page: Page, title: string): Promise<void> {
  await addStandalone(page);
  await page.getByTestId('node-editor-type-instrument').click();
  await page.getByTestId('node-editor-title').fill(title);
  await page.getByTestId('node-editor-field-kind').selectOption('questionnaire');
  await page.getByTestId('node-editor-save').click();
}

test('run a gated quantitative test, inspect its script, import external results and promote to literature comparison', async ({
  dashboard: page,
}) => {
  await startProject(page, 'Compare trust across teams', 'Team trust and handoffs');

  await addStandalone(page);
  await page.getByTestId('node-editor-type-approach').click();
  await page.getByTestId('node-editor-title').fill('Quantitative approach');
  await page.getByTestId('node-editor-field-paradigm').selectOption('quantitative');
  await page.getByTestId('node-editor-save').click();

  await addVariable(page, 'Trust score', 'dependent', 'ratio');
  await addVariable(page, 'Team group', 'independent', 'nominal');
  await addInstrument(page, 'Handoff trust survey');
  await waitForSaved(page);

  const objId = await nodeId(page, 'Compare trust across teams');
  const instId = await nodeId(page, 'Handoff trust survey');

  // Upload an immutable tabular dataset and map its independent/dependent columns.
  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('dataset-upload-title').fill('Week 1 trust scores');
  await page.getByTestId('dataset-upload-file').setInputFiles({
    name: 'trust-scores.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(SCORES_CSV),
  });
  await page.getByTestId('dataset-upload-instrument').selectOption(instId);
  await page.getByTestId(`dataset-upload-objective-${objId}`).check();
  await page.getByTestId('dataset-upload-submit').click();
  await expect(page.getByTestId('dataset-source-section')).toContainText('trust-scores.csv');

  await page.getByTestId('dataset-mapping-select-score').selectOption(await nodeId(page, 'Trust score'));
  await page.getByTestId('dataset-mapping-select-group').selectOption(await nodeId(page, 'Team group'));
  await page.getByTestId('dataset-mapping-save').click();
  await expect(page.getByTestId('dataset-quality-pending-count')).toContainText('pending');

  // Run the methodology-gated Welch t-test.
  await page.getByTestId('data-tab-quantitative').click();
  await expect(page.getByTestId('quantitative-panel')).toBeVisible();
  await expect(page.getByTestId('analysis-version-meta')).toContainText('8 rows');
  await page.getByTestId('analysis-technique-select').selectOption('welch-t');
  await page.getByTestId('analysis-column-role-score').selectOption('outcome');
  await page.getByTestId('analysis-column-role-group').selectOption('group');
  await expect(page.getByTestId('analysis-gate-status')).toHaveAttribute('data-gate-ok', 'true');
  await page.getByTestId('analysis-run-submit').click();

  await expect(page.getByTestId('analysis-result-detail')).toBeVisible();
  await expect(page.getByTestId('analysis-result-detail')).toContainText('Welch');
  await expect(page.getByTestId('analysis-statistics')).toContainText('p');
  await expect(page.getByTestId('analysis-assumptions')).toContainText('Approximate normality');
  await expect(page.getByTestId('analysis-result-detail')).toContainText('Native Python worker');
  await expect(page.getByTestId('analysis-script-section')).toBeVisible();
  const scriptText = await page.getByTestId('analysis-script-content').innerText();
  expect(scriptText).toContain('welch-t');
  expect(scriptText).toContain('SCRIPT_VERSION');

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('analysis-script-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.py$/);
  const downloaded = await readFile((await download.path())!, 'utf8');
  expect(downloaded).toContain('welch-t');
  expect(downloaded).toContain('SCRIPT_VERSION');

  // Promote the result into a traceable researcher Finding and open literature comparison.
  await page.getByTestId('analysis-promote-and-compare').click();
  await expect(page.getByTestId('interpretation-drawer')).toBeVisible();
  const promotedTitle = await page.evaluate(() => {
    const canvas = (window as unknown as DebugWindow).__ROOT_CANVAS_STORE__.getState().canvas;
    return canvas.nodes.find((n) => n.type === 'finding' && typeof n.fields.analysisResultId === 'string')
      ?.title ?? null;
  });
  expect(promotedTitle).toContain('Welch');
  await expect(page.getByTestId('interpret-findings')).toContainText(promotedTitle!);
  const selectedCheckbox = page.locator('[data-testid^="interpret-select-"]:checked');
  await expect(selectedCheckbox).toHaveCount(1);
  await page.getByTestId('interpret-close').click();

  await waitForSaved(page);
  const projectId = await activeProjectId(page);
  const snapshot = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: {
      nodes: Array<{
        id: string;
        type: string;
        title: string;
        fields: Record<string, unknown>;
      }>;
      edges: Array<{ source: string; target: string; relationType: string }>;
    };
  };
  const finding = snapshot.canvas.nodes.find(
    (n) => n.type === 'finding' && typeof n.fields.analysisResultId === 'string',
  );
  expect(finding).toMatchObject({
    type: 'finding',
    fields: {
      datasetVersionNumber: 1,
      analysisResultId: expect.any(String),
    },
  });
  expect(finding!.fields.dataSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(finding!.fields.datasetId).toBeTruthy();

  // External analysis import remains available as the escape hatch.
  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('data-tab-quantitative').click();
  await expect(page.getByTestId('analysis-import-section')).toBeVisible();
  await page.getByTestId('analysis-import-tool').selectOption('SPSS');
  await page.getByTestId('analysis-import-technique').fill('linear-regression');
  await page.getByTestId('analysis-import-title').fill('SPSS regression output');
  await page.getByTestId('analysis-import-summary').fill('Satisfaction predicts retention, R² = .64.');
  await page
    .getByTestId('analysis-import-assumptions-json')
    .fill('[{"label":"Residual normality","passed":true,"detail":"Shapiro-Wilk p = .20"}]');
  await page.getByTestId('analysis-import-script').fill('REGRESSION /MISSING LISTWISE.');
  await page.getByTestId('analysis-import-submit').click();

  await expect(page.getByTestId('analysis-result-detail')).toContainText('SPSS regression output');
  await expect(page.getByTestId('analysis-result-detail')).toContainText('External (SPSS)');
  await expect(page.getByTestId('analysis-result-detail')).toContainText('Satisfaction predicts retention');
  await expect(page.getByTestId('analysis-assumptions')).toContainText('Residual normality');
  await expect(page.getByTestId('analysis-script-content')).toContainText('REGRESSION /MISSING LISTWISE.');
  await expect(page.getByTestId('analysis-results-section')).toContainText('Welch');
  await expect(page.getByTestId('analysis-results-section')).toContainText('SPSS regression output');
});

test('ask a dataset in natural language, inspect the validated plan and run it after acceptance', async ({
  dashboard: page,
}) => {
  await mockAiConfig(page);
  await openDashboard(page);

  await startProject(page, 'Compare trust across teams', 'Team trust and handoffs');

  await addStandalone(page);
  await page.getByTestId('node-editor-type-approach').click();
  await page.getByTestId('node-editor-title').fill('Quantitative approach');
  await page.getByTestId('node-editor-field-paradigm').selectOption('quantitative');
  await page.getByTestId('node-editor-save').click();

  await addVariable(page, 'Trust score', 'dependent', 'ratio');
  await addVariable(page, 'Team group', 'independent', 'nominal');
  await addInstrument(page, 'Handoff trust survey');
  await waitForSaved(page);

  const objId = await nodeId(page, 'Compare trust across teams');
  const instId = await nodeId(page, 'Handoff trust survey');

  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('dataset-upload-title').fill('Week 1 trust scores');
  await page.getByTestId('dataset-upload-file').setInputFiles({
    name: 'trust-scores.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(SCORES_CSV),
  });
  await page.getByTestId('dataset-upload-instrument').selectOption(instId);
  await page.getByTestId(`dataset-upload-objective-${objId}`).check();
  await page.getByTestId('dataset-upload-submit').click();
  await expect(page.getByTestId('dataset-source-section')).toContainText('trust-scores.csv');

  await page.getByTestId('dataset-mapping-select-score').selectOption(await nodeId(page, 'Trust score'));
  await page.getByTestId('dataset-mapping-select-group').selectOption(await nodeId(page, 'Team group'));
  await page.getByTestId('dataset-mapping-save').click();
  await expect(page.getByTestId('dataset-quality-pending-count')).toContainText('pending');

  // Ask the dataset in natural language: the model proposes a plan, the server validates it.
  await page.getByTestId('data-tab-ask').click();
  await expect(page.getByTestId('conversational-panel')).toBeVisible();
  await expect(page.getByTestId('conversational-version-meta')).toContainText('8 rows');
  await page
    .getByTestId('conversational-query-input')
    .fill('Compare trust scores across team groups');
  const planPromise = page.waitForResponse((r) => r.url().includes('/api/ai/query-plan'));
  await page.getByTestId('conversational-plan-submit').click();
  const planResponse = await planPromise;
  expect(planResponse.status(), await planResponse.text()).toBe(200);

  // The inspectable plan is shown behind acceptance and nothing has been stored yet.
  await expect(page.getByTestId('conversational-plan-section')).toBeVisible();
  await expect(page.getByTestId('conversational-plan-technique')).toContainText('Welch');
  await expect(page.getByTestId('conversational-plan-rationale')).toContainText('Welch');
  await expect(page.getByTestId('conversational-plan-cautions')).toContainText('group sizes');
  await expect(page.getByTestId('conversational-plan-columns')).toContainText('score → outcome');
  await expect(page.getByTestId('conversational-gate-status')).toHaveAttribute('data-gate-ok', 'true');
  const projectId = await activeProjectId(page);
  const before = (await (await page.request.get(`/api/projects/${projectId}/analyses`)).json()) as unknown[];
  expect(before).toHaveLength(0);

  // Accept the plan to run the ordinary inspectable script and store query provenance.
  await page.getByTestId('conversational-run-submit').click();
  await expect(page.getByTestId('conversational-result-section')).toBeVisible();
  await expect(page.getByTestId('conversational-result-title')).toContainText(
    'Compare trust scores across team groups',
  );
  await expect(page.getByTestId('conversational-result-summary')).toContainText('Welch');
  await expect(page.getByTestId('conversational-result-provenance')).toContainText(
    'Compare trust scores across team groups',
  );
  await expect(page.getByTestId('conversational-result-script')).toContainText('welch-t');

  const after = (await (await page.request.get(`/api/projects/${projectId}/analyses`)).json()) as Array<{
    technique: string;
    parameters: { conversational?: { query?: string } };
  }>;
  expect(after).toHaveLength(1);
  expect(after[0]!.technique).toBe('welch-t');
  expect(after[0]!.parameters.conversational?.query).toBe(
    'Compare trust scores across team groups',
  );
});

test('log an experimental protocol, audit condition allocation and randomization, and export its trial table', async ({
  dashboard: page,
}) => {
  await openDashboard(page);

  await startProject(page, 'Test the handoff checklist', 'Checklist intervention');

  await addInstrument(page, 'Trial apparatus log');
  await addStandalone(page);
  await page.getByTestId('node-editor-type-design').click();
  await page.getByTestId('node-editor-title').fill('Randomized design');
  await page.getByTestId('node-editor-field-category').selectOption('experimental');
  await page.getByTestId('node-editor-save').click();

  await addStandalone(page);
  await page.getByTestId('node-editor-type-treatment').click();
  await page.getByTestId('node-editor-title').fill('Checklist condition');
  await page.getByTestId('node-editor-field-kind').selectOption('experimental');
  await page.getByTestId('node-editor-save').click();

  await addStandalone(page);
  await page.getByTestId('node-editor-type-treatment').click();
  await page.getByTestId('node-editor-title').fill('Control condition');
  await page.getByTestId('node-editor-field-kind').selectOption('control');
  await page.getByTestId('node-editor-save').click();

  await addStandalone(page);
  await page.getByTestId('node-editor-type-randomization').click();
  await page.getByTestId('node-editor-title').fill('Block randomization');
  await page.getByTestId('node-editor-field-method').selectOption('block');
  await page.getByTestId('node-editor-save').click();
  await waitForSaved(page);

  const objId = await nodeId(page, 'Test the handoff checklist');
  const instId = await nodeId(page, 'Trial apparatus log');
  const designId = await nodeId(page, 'Randomized design');
  const checklistId = await nodeId(page, 'Checklist condition');
  const controlId = await nodeId(page, 'Control condition');
  const randomizationId = await nodeId(page, 'Block randomization');

  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('data-tab-protocol').click();
  await expect(page.getByTestId('protocol-panel')).toBeVisible();

  await page.getByTestId('protocol-title').fill('Checklist intervention pilot');
  await page.getByTestId('protocol-description').fill('Four-subject block-randomized pilot.');
  await page.getByTestId('protocol-design').selectOption('between');
  await page.getByTestId('protocol-instrument').selectOption(instId);
  await page.getByTestId('protocol-design-node').selectOption(designId);
  await page.getByTestId('protocol-randomization-node').selectOption(randomizationId);
  await page.getByTestId(`protocol-objective-${objId}`).check();
  await page.getByTestId('protocol-create-submit').click();

  await expect(page.getByTestId('protocol-detail-title')).toContainText('Checklist intervention pilot');
  await expect(page.getByTestId('protocol-instrument-link')).toContainText('Trial apparatus log');
  await expect(page.getByTestId('protocol-audit-status')).toHaveAttribute('data-audit-ok', 'false');

  // Define two treatment-linked conditions with planned allocation.
  await page.getByTestId('protocol-condition-name').fill('Checklist');
  await page.getByTestId('protocol-condition-role').selectOption('experimental');
  await page.getByTestId('protocol-condition-planned').fill('2');
  await page.getByTestId('protocol-condition-treatment').selectOption(checklistId);
  await page.getByTestId('protocol-condition-add').click();
  await expect(page.getByTestId('protocol-condition-row-Checklist')).toContainText('experimental');

  await page.getByTestId('protocol-condition-name').fill('Control');
  await page.getByTestId('protocol-condition-role').selectOption('control');
  await page.getByTestId('protocol-condition-planned').fill('2');
  await page.getByTestId('protocol-condition-treatment').selectOption(controlId);
  await page.getByTestId('protocol-condition-add').click();
  await expect(page.getByTestId('protocol-condition-row-Control')).toContainText('control');

  const logTrial = async (subject: string, condition: string, outcome: string, notes = '') => {
    const rowsBefore = await page.locator('[data-testid^="protocol-trial-row-"]').count();
    await page.getByTestId('protocol-trial-subject').fill(subject);
    await page.getByTestId('protocol-trial-condition').selectOption(condition);
    await page.getByTestId('protocol-trial-outcome').fill(outcome);
    if (notes) await page.getByTestId('protocol-trial-notes').fill(notes);
    await page.getByTestId('protocol-trial-submit').click();
    await expect(page.locator('[data-testid^="protocol-trial-row-"]')).toHaveCount(rowsBefore + 1);
  };

  await logTrial('S1', 'Checklist', '8', 'smooth handoff');
  await logTrial('S2', 'Control', '4');
  await logTrial('S3', 'Control', '5');
  await logTrial('S4', 'Checklist', '7');

  // Balanced allocation and predictable-free assignment order pass the audit.
  await expect(page.getByTestId('protocol-audit-status')).toHaveAttribute('data-audit-ok', 'true');
  await expect(page.getByTestId('protocol-check-condition-balance')).toHaveAttribute('data-check-passed', 'true');
  await expect(page.getByTestId('protocol-check-randomization-predictability')).toHaveAttribute(
    'data-check-passed',
    'true',
  );
  await expect(page.getByTestId('protocol-randomization-audit')).toContainText('Method: block');
  await expect(page.getByTestId('protocol-randomization-audit')).toContainText(
    'Checklist → Control → Control → Checklist',
  );
  await expect(page.getByTestId('protocol-condition-row-Checklist')).toContainText('Checklist condition');

  // A duplicate subject × condition × trial row is flagged, then removable.
  await logTrial('S1', 'Checklist', '8');
  await expect(page.getByTestId('protocol-audit-status')).toHaveAttribute('data-audit-ok', 'false');
  await expect(page.getByTestId('protocol-check-duplicate-trials')).toHaveAttribute(
    'data-check-passed',
    'false',
  );
  const trialRows = page.locator('[data-testid^="protocol-trial-row-"]');
  const lastRow = trialRows.last();
  const lastTrialTestId = await lastRow.getAttribute('data-testid');
  const lastTrialId = idFromTestId(lastTrialTestId, 'protocol-trial-row-');
  await page.getByTestId(`protocol-trial-remove-${lastTrialId}`).click();
  await expect(trialRows).toHaveCount(4);
  await expect(page.getByTestId('protocol-audit-status')).toHaveAttribute('data-audit-ok', 'true');

  // The trial table downloads as CSV.
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('protocol-trials-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.csv$/);
  const csv = await readFile((await download.path())!, 'utf8');
  expect(csv).toContain('S1,1,Checklist,8');
  expect(csv).toContain('smooth handoff');

  const projectId = await activeProjectId(page);
  const protocols = (await (await page.request.get(`/api/projects/${projectId}/protocols`)).json()) as Array<{
    trialCount: number;
    conditionCount: number;
    ok: boolean;
  }>;
  expect(protocols).toHaveLength(1);
  expect(protocols[0]).toMatchObject({ trialCount: 4, conditionCount: 2, ok: true });
});

test('code transcript spans with human-reviewed AI candidates, synthesize a theme and promote it into literature comparison', async ({
  dashboard: page,
}) => {
  await mockAiConfig(page);
  await openDashboard(page);

  await startProject(page, 'Understand handoff coordination', 'Shift handoffs');

  await addStandalone(page);
  await page.getByTestId('node-editor-type-research-question').click();
  await page.getByTestId('node-editor-title').fill('How do teams coordinate shift handoffs?');
  await page.getByTestId('node-editor-save').click();

  await addInstrument(page, 'Handoff interview guide');
  await waitForSaved(page);

  const objId = await nodeId(page, 'Understand handoff coordination');
  const rqId = await nodeId(page, 'How do teams coordinate shift handoffs?');
  const instId = await nodeId(page, 'Handoff interview guide');

  // Upload an immutable transcript.
  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('dataset-upload-title').fill('Shift handoff interview');
  await page.getByTestId('dataset-upload-file').setInputFiles({
    name: 'handoff-interview.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(TRANSCRIPT),
  });
  await page.getByTestId('dataset-upload-instrument').selectOption(instId);
  await page.getByTestId(`dataset-upload-objective-${objId}`).check();
  await page.getByTestId('dataset-upload-submit').click();
  await expect(page.getByTestId('dataset-source-section')).toContainText('handoff-interview.txt');

  await page.getByTestId('data-tab-qualitative').click();
  await expect(page.getByTestId('qualitative-panel')).toBeVisible();
  await expect(page.getByTestId('transcript-row-1')).toContainText('We lose track when shifts change.');
  await expect(page.getByTestId('transcript-row-2')).toContainText('The checklist helps a lot.');

  // Add a researcher code anchored to exact character offsets in row 2.
  await page.getByTestId('qualitative-code-row').fill('2');
  await page.getByTestId('qualitative-code-start').fill('3');
  await page.getByTestId('qualitative-code-end').fill('13');
  await expect(page.getByTestId('qualitative-code-quote-preview')).toContainText('lose track');
  await page.getByTestId('qualitative-code-label').fill('Coordination breakdown');
  await page.getByTestId('qualitative-code-notes').fill('Marks memory loss during shift changes.');
  await page.getByTestId('qualitative-code-submit').click();

  const researcherCode = page
    .locator('[data-testid^="qualitative-code-"][data-code-origin="researcher"]')
    .filter({ hasText: 'Coordination breakdown' });
  await expect(researcherCode).toHaveCount(1);
  await expect(researcherCode).toHaveAttribute('data-code-status', 'accepted');
  const researcherCodeId = idFromTestId(await researcherCode.getAttribute('data-testid'), 'qualitative-code-');

  // AI proposes span-anchored candidates behind human acceptance.
  await page.getByTestId('qualitative-ai-guidance').fill('Focus on coordination during handoffs');
  const codeResponsePromise = page.waitForResponse((r) => r.url().includes('/api/ai/code'));
  await page.getByTestId('qualitative-ai-code').click();
  const codeResponse = await codeResponsePromise;
  expect(codeResponse.status(), await codeResponse.text()).toBe(200);
  const aiCandidates = page.locator('[data-testid^="qualitative-code-"][data-code-origin="ai"]');
  await expect(aiCandidates).toHaveCount(4, { timeout: 15_000 });
  await expect(page.locator('[data-code-origin="ai"][data-code-status="candidate"]')).toHaveCount(4);

  // Candidates are listed in transcript row order. Read their ids from the DOM.
  const candidateIds = await aiCandidates.evaluateAll((els) =>
    els.map((el) => (el.getAttribute('data-testid') ?? '').replace('qualitative-code-', '')),
  );
  const [openingCodeId, targetCodeId, bypassCodeId, workloadCodeId] = candidateIds as [
    string,
    string,
    string,
    string,
  ];
  await expect(page.getByTestId(`qualitative-code-${openingCodeId}`)).toContainText('How do you handle shift handoffs?');
  await expect(page.getByTestId(`qualitative-code-${targetCodeId}`)).toContainText('Checklist support');
  await expect(page.getByTestId(`qualitative-code-${bypassCodeId}`)).toContainText('Checklist bypass');
  await expect(page.getByTestId(`qualitative-code-${workloadCodeId}`)).toContainText('Workload pressure');

  // Accept and rename the "Checklist support" candidate into a target code.
  await page.getByTestId(`code-accept-${targetCodeId}`).click();
  await expect(page.getByTestId(`qualitative-code-${targetCodeId}`)).toHaveAttribute('data-code-status', 'accepted');
  await page.getByTestId(`code-edit-open-${targetCodeId}`).click();
  await page.getByTestId(`code-edit-label-${targetCodeId}`).fill('Shift-change amnesia');
  await page.getByTestId(`code-edit-notes-${targetCodeId}`).fill('Loses track when shifts change.');
  await page.getByTestId(`code-edit-save-${targetCodeId}`).click();
  await expect(page.getByTestId(`qualitative-code-${targetCodeId}`)).toContainText('Shift-change amnesia');

  // Accept a second AI candidate for the theme and negative-case setup.
  await page.getByTestId(`code-accept-${openingCodeId}`).click();
  await expect(page.getByTestId(`qualitative-code-${openingCodeId}`)).toHaveAttribute('data-code-status', 'accepted');

  // Merge the "Checklist bypass" candidate into the accepted target code.
  await page.getByTestId(`code-merge-target-${bypassCodeId}`).selectOption(targetCodeId);
  await page.getByTestId(`code-merge-${bypassCodeId}`).click();
  await expect(page.getByTestId(`qualitative-code-${bypassCodeId}`)).toHaveAttribute('data-code-status', 'merged');
  await expect(page.getByTestId(`qualitative-code-${bypassCodeId}`)).toContainText('Shift-change amnesia');

  // Reject the remaining candidate; it stays out of theme options.
  await page.getByTestId(`code-reject-${workloadCodeId}`).click();
  await expect(page.getByTestId(`qualitative-code-${workloadCodeId}`)).toHaveAttribute('data-code-status', 'rejected');

  // Synthesize a theme linked to Objective / Research Question with contrasting nuance.
  await page.getByTestId('theme-title').fill('Handoff coordination and checklists');
  await page.getByTestId('theme-description').fill('Handoffs depend on shared memory and checklist rituals.');
  await page.getByTestId(`theme-code-${targetCodeId}`).check();
  await page.getByTestId(`theme-code-${openingCodeId}`).check();
  await page.getByTestId(`theme-objective-${objId}`).check();
  await page.getByTestId(`theme-rq-${rqId}`).check();
  await page
    .getByTestId('theme-contrast')
    .fill('One team says the written checklist always prevents missed tasks.');
  await page.getByTestId(`theme-negative-${researcherCodeId}`).check();
  await page.getByTestId('theme-create-submit').click();

  const theme = page.locator('li[data-testid^="qualitative-theme-"]', {
    hasText: 'Handoff coordination and checklists',
  });
  await expect(theme).toHaveCount(1);
  const themeId = idFromTestId(await theme.getAttribute('data-testid'), 'qualitative-theme-');
  await expect(theme).toContainText('Shift-change amnesia');
  await expect(theme).toContainText('One team says the written checklist always prevents missed tasks.');
  await expect(theme).toContainText('Understand handoff coordination');
  await expect(theme).toContainText('How do teams coordinate shift handoffs?');
  await expect(theme).toContainText('lose track');
  await expect(theme).toContainText('Contrasting perspective');

  // Promote the accepted theme into a traceable Finding and open literature comparison.
  await page.getByTestId(`theme-promote-and-compare-${themeId}`).click();
  await expect(page.getByTestId('interpretation-drawer')).toBeVisible();
  await expect(page.getByTestId('interpret-findings')).toContainText('Handoff coordination and checklists');
  await expect(page.locator('[data-testid^="interpret-select-"]:checked')).toHaveCount(1);
  await page.getByTestId('interpret-close').click();

  await waitForSaved(page);
  const projectId = await activeProjectId(page);
  const snapshot = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: {
      nodes: Array<{
        id: string;
        type: string;
        title: string;
        body: string;
        fields: Record<string, unknown>;
      }>;
      edges: Array<{ source: string; target: string; relationType: string }>;
    };
  };
  const finding = snapshot.canvas.nodes.find(
    (n) => n.type === 'finding' && n.fields.qualitativeThemeId === themeId,
  );
  expect(finding).toMatchObject({
    type: 'finding',
    title: 'Handoff coordination and checklists',
    fields: {
      datasetVersionNumber: 1,
      qualitativeThemeId: themeId,
    },
  });
  expect(finding!.body).toContain('Handoffs depend on shared memory');
  expect(finding!.body).toContain('One team says the written checklist always prevents missed tasks.');
  expect(finding!.fields.dataSha256).toMatch(/^[a-f0-9]{64}$/);
  const answersEdge = snapshot.canvas.edges.find(
    (e) => e.source === finding!.id && e.target === rqId && e.relationType === 'answers',
  );
  expect(answersEdge).toBeTruthy();
});


const WAV_BYTES = (() => {
  const sampleRate = 8000;
  const dataSize = sampleRate * 6;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  buffer.fill(128, 44);
  return buffer;
})();

const SIDECAR_SRT = [
  '1',
  '00:00:00,000 --> 00:00:02,400',
  'P1: Welcome to the session.',
  '',
  '2',
  '00:00:02,500 --> 00:00:05,400',
  'P2: Thanks. Let us walk through the checklist.',
  '',
].join('\n');

test('upload audio, derive a timestamped transcript with AI or a sidecar, and code spans with playback cues', async ({
  dashboard: page,
}) => {
  await mockAiConfig(page);
  await openDashboard(page);

  await startProject(page, 'Understand handoff coordination', 'Shift handoff audio study');
  await addInstrument(page, 'Shift handoff recording guide');
  await waitForSaved(page);

  const objId = await nodeId(page, 'Understand handoff coordination');
  const instId = await nodeId(page, 'Shift handoff recording guide');

  await page.getByTestId('rail-data-analysis').click();
  await page.getByTestId('dataset-upload-title').fill('Shift handoff session audio');
  await page.getByTestId('dataset-upload-description').fill('Recording from the morning handoff');
  await page.getByTestId('dataset-upload-file').setInputFiles({
    name: 'handoff-session.wav',
    mimeType: 'audio/wav',
    buffer: WAV_BYTES,
  });
  await page.getByTestId('dataset-upload-instrument').selectOption(instId);
  await page.getByTestId(`dataset-upload-objective-${objId}`).check();
  await page.getByTestId('dataset-upload-submit').click();

  // The audio upload is stored as an immutable source with no derived transcript yet.
  await expect(page.getByTestId('dataset-source-section')).toContainText('handoff-session.wav');
  await expect(page.getByTestId('dataset-list-section')).toContainText('no transcript version yet');
  await expect(page.getByTestId('dataset-media-section')).toBeVisible();
  await expect(page.getByTestId('dataset-media-player')).toBeVisible();
  await expect(page.getByTestId('dataset-versions-empty')).toBeVisible();
  await expect(page.getByTestId('dataset-versions-section')).toContainText('No transcript versions yet');
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('dataset-source-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('handoff-session.wav');
  expect(await readFile((await download.path())!)).toEqual(WAV_BYTES);

  // Derive v1 by AI transcription; the response must carry validated, timed segments.
  await page.getByTestId('dataset-transcribe-guidance').fill('Label speakers clearly');
  const transcribePromise = page.waitForResponse((r) => r.url().includes('/api/ai/transcribe'));
  await page.getByTestId('dataset-transcribe-submit').click();
  const transcribeResponse = await transcribePromise;
  expect(transcribeResponse.status(), await transcribeResponse.text()).toBe(200);
  await expect(page.getByTestId('dataset-version-1')).toBeVisible();
  await expect(page.getByTestId('dataset-transformation-log')).toContainText('AI transcript: 3 diarized segments');
  await expect(page.getByTestId('dataset-preview-section')).toContainText('Welcome to the session.');
  await expect(page.getByTestId('dataset-list-section')).toContainText('3 rows');

  // Derive v2 from an .srt sidecar with the same timed transcript columns.
  await page.getByTestId('dataset-sidecar-file').setInputFiles({
    name: 'handoff-session.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(SIDECAR_SRT),
  });
  const sidecarPromise = page.waitForResponse((r) => r.url().includes('/transcript'));
  await page.getByTestId('dataset-sidecar-submit').click();
  const sidecarResponse = await sidecarPromise;
  expect(sidecarResponse.status(), await sidecarResponse.text()).toBe(201);
  await expect(page.getByTestId('dataset-version-2')).toContainText('← v1');
  await expect(page.getByTestId('dataset-transformation-log')).toContainText(
    'Imported transcript sidecar',
  );
  await expect(page.getByTestId('dataset-preview-section')).toContainText('P1');
  await expect(page.getByTestId('dataset-preview-section')).toContainText('2400');

  // Code a verified span in the media transcript and see its timestamp anchor.
  await page.getByTestId('data-tab-qualitative').click();
  await expect(page.getByTestId('qualitative-panel')).toBeVisible();
  await expect(page.getByTestId('qualitative-media-section')).toBeVisible();
  await expect(page.getByTestId('qualitative-media-player')).toBeVisible();
  await expect(page.getByTestId('qualitative-media-status')).toContainText(
    'Click a row timestamp below to seek',
  );
  await expect(page.getByTestId('transcript-timestamp-0')).toContainText('00:00.0–00:02.4');
  await expect(page.getByTestId('transcript-timestamp-1')).toContainText('00:02.5–00:05.4');
  await expect(page.getByTestId('transcript-row-0')).toContainText('Welcome to the session.');

  // Clicking a row timestamp seeks the player and reports the media cue.
  await page.getByTestId('transcript-timestamp-1').click();
  await expect(page.getByTestId('qualitative-media-status')).toContainText(
    'Media cue: 00:02.5',
  );

  await page.getByTestId('qualitative-code-row').fill('0');
  await page.getByTestId('qualitative-code-start').fill('0');
  await page.getByTestId('qualitative-code-end').fill('7');
  await expect(page.getByTestId('qualitative-code-quote-preview')).toContainText('Welcome');
  await page.getByTestId('qualitative-code-label').fill('Opening');
  await page.getByTestId('qualitative-code-notes').fill('Session start.');
  await page.getByTestId('qualitative-code-submit').click();

  const code = page
    .locator('[data-testid^="qualitative-code-"][data-code-origin="researcher"]')
    .filter({ hasText: 'Opening' });
  await expect(code).toHaveCount(1);
  await expect(code).toContainText('00:00.0–00:02.4');
  await expect(code).toContainText('P1');

  // The coded span row in the API stays tied to transcript version 2's timing.
  const projectId = await activeProjectId(page);
  const detail = (await (await page.request.get(`/api/projects/${projectId}/datasets`)).json()) as Array<{
    id: string;
    kind: string;
    latestVersion: number | null;
  }>;
  const media = detail.find((d) => d.kind === 'media');
  expect(media).toMatchObject({ kind: 'media', latestVersion: 2 });
});
