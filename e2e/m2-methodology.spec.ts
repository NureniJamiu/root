/**
 * Milestone 2 exit check (`m2-plan.md` §1, `product-decisions.md` §7, §7a–7c):
 *   1. Open a project with an Objective and a nominal Variable.
 *   2. Run the Stage 5 Methodology Intake diagnostic → inspect candidate
 *      methodology nodes with justifications and ruled-out alternatives.
 *   3. Accept candidate nodes node-by-node (one unedited, one edited inline),
 *      verifying `origin: 'ai'`, `edited` tracking, and automatic typed edges.
 *   4. Introduce a deterministic incompatibility (nominal Variable + Pearson
 *      correlation) → verify `methodology-analysis-mismatch` fires with zero AI
 *      calls, and clears when switched to Chi-square.
 *   5. Create an Instrument and InstrumentItem → verify deterministic
 *      traceability warnings (`instrument-without-items`,
 *      `instrument-item-unlinked`, `objective-without-instrument-item`) fire
 *      and clear once linked.
 *   6. Export the instrument as Markdown, Word (.docx), and JSON, reload, and
 *      verify all methodology nodes, fields, edges, and provenance persist.
 */
import { readFile } from 'node:fs/promises';

import JSZip from 'jszip';
import type { Locator, Page } from '@playwright/test';

import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';

const cards = (page: Page) => page.locator('[data-testid^="node-card-"]');
const cardTitled = (page: Page, title: string) => cards(page).filter({ hasText: title });

async function idOf(card: Locator): Promise<string> {
  const testId = await card.getAttribute('data-testid');
  return testId!.replace('node-card-', '');
}

const allowance = { used: 1, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' };
const meta = { model: { id: 'google:gemini-3.8-flash', label: 'Gemini 3.8 Flash' }, allowance, ownKey: false };

test('M2 methodology diagnostic, node-by-node acceptance, deterministic consistency & traceability rules, export, and reload', async ({
  dashboard: page,
}) => {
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
        researchSources: ['Wikipedia'],
      },
    }),
  );

  // 1. Start a project via intake and create an Objective + a nominal Variable.
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('intake-has-topic').click();
  await page.getByTestId('intake-topic').fill('Async team handoffs');
  await page.getByTestId('intake-continue').click();

  await page.getByTestId('next-step-add-objective-action').click();
  await page.getByTestId('node-editor-title').fill('Evaluate async handoff reliability');
  await page.getByTestId('node-editor-save').click();

  await addIdea(page);
  await page.getByTestId('node-editor-type-variable').click();
  await page.getByTestId('node-editor-title').fill('Shift schedule type');
  await page.getByTestId('node-editor-field-role').selectOption('dependent');
  await page.getByTestId('node-editor-field-measurementLevel').selectOption('nominal');
  await page.getByTestId('node-editor-save').click();

  const objCard = cardTitled(page, 'Evaluate async handoff reliability');
  const varCard = cardTitled(page, 'Shift schedule type');
  const objId = await idOf(objCard);
  const varId = await idOf(varCard);

  // Mock `/api/ai/methodology` to return a self-checked candidate subgraph.
  let methodologyCalls = 0;
  await page.route('**/api/ai/methodology', (route) => {
    methodologyCalls += 1;
    return route.fulfill({
      json: {
        ...meta,
        summary: 'A quantitative cross-sectional survey tailored to categorical shift comparisons.',
        selfChecked: true,
        repairedCount: 0,
        nodes: [
          {
            key: 'm_app',
            type: 'approach',
            title: 'Quantitative cross-cohort approach',
            body: 'Structured comparison across shift cohorts.',
            fields: { paradigm: 'quantitative' },
            rationale: {
              justification: 'Quantitative paradigm supports categorical comparisons across shift types.',
              ruledOut: [{ option: 'Pure ethnography', reason: 'Cannot compare prevalence across all shift teams.' }],
            },
          },
          {
            key: 'm_des',
            type: 'design',
            title: 'Cross-sectional survey design',
            body: 'Single-wave survey across teams.',
            fields: { category: 'survey' },
            rationale: {
              justification: 'Captures team handoff reliability without disrupting live operations.',
              ruledOut: [{ option: 'True experiment', reason: 'Shift schedules cannot be randomly assigned.' }],
            },
          },
        ],
        edges: [{ from: 'm_app', to: 'm_des', relationType: 'uses-design' }],
      },
    });
  });

  // 2. Focus Stage 5 (Methodology) and launch the Methodology Intake diagnostic.
  await page.getByTestId('stage-methodology').click();
  await page.getByTestId('next-step-run-methodology-intake-action').click();
  await expect(page.getByTestId('methodology-drawer')).toBeVisible();

  await page.getByTestId('methodology-constraints').fill('6-week window; no random assignment');
  await page.getByTestId('methodology-propose-submit').click();

  await expect(page.getByTestId('methodology-self-checked')).toHaveText('Consistency-checked');
  await expect(page.getByTestId('methodology-candidate-m_app')).toContainText('Pure ethnography');
  await expect(page.getByTestId('methodology-candidate-m_des')).toContainText('Shift schedules cannot be randomly assigned');
  expect(methodologyCalls).toBe(1);

  // 3. Accept m_app unedited, then edit m_des inline and accept it.
  await page.getByTestId('methodology-accept-m_app').click();
  await page.getByTestId('methodology-edit-toggle-m_des').click();
  await page.getByTestId('methodology-edit-title-m_des').fill('Edited cross-sectional survey design');
  await page.getByTestId('methodology-accept-m_des').click();
  await page.getByTestId('methodology-drawer-close').click();

  await page.getByTestId('stage-all').click();
  await expect(cardTitled(page, 'Quantitative cross-cohort approach')).toHaveCount(1);
  await expect(cardTitled(page, 'Edited cross-sectional survey design')).toHaveCount(1);
  await expect(cardTitled(page, 'Quantitative cross-cohort approach').getByTestId('node-rationale-badge')).toBeVisible();

  // 4. Deterministic compatibility check (with ZERO AI calls!):
  //    Add a Pearson correlation analysis linked to the nominal Variable → flags mismatch!
  const aiCallsDuringRules: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/ai/') && !req.url().endsWith('/api/ai/config')) {
      aiCallsDuringRules.push(req.url());
    }
  });

  await addIdea(page);
  await page.getByTestId('node-editor-type-analysis-technique').click();
  await page.getByTestId('node-editor-title').fill('Handoff correlation test');
  await page.getByTestId('node-editor-field-family').selectOption('correlation-pearson');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();

  const analysisCard = cardTitled(page, 'Handoff correlation test');
  const analysisId = await idOf(analysisCard);

  // Connect Variable -> AnalysisTechnique via store action (`analyzes-with`)
  await page.evaluate(
    ([vId, aId]) => {
      const actions = (window as unknown as { __ROOT_CANVAS_ACTIONS__: { connect: (ends: unknown) => void } })
        .__ROOT_CANVAS_ACTIONS__;
      actions.connect({ source: vId, target: aId, sourceSide: 'right', targetSide: 'left' });
    },
    [varId, analysisId] as const,
  );

  await expect(analysisCard.getByTestId('node-evidence-badge')).toContainText('Incompatible measurement scale');
  expect(aiCallsDuringRules).toEqual([]);

  // Switch analysis to chi-square → deterministic warning clears immediately!
  await analysisCard.hover();
  await analysisCard.getByTestId('btn-edit').click();
  await page.getByTestId('node-editor-field-family').selectOption('chi-square');
  await page.getByTestId('node-editor-save').click();
  await expect(analysisCard.getByTestId('node-evidence-badge')).toHaveCount(0);

  // 5. Instrument & InstrumentItem traceability rules:
  await addIdea(page);
  await page.getByTestId('node-editor-type-instrument').click();
  await page.getByTestId('node-editor-title').fill('Handoff Reliability Questionnaire');
  await page.getByTestId('node-editor-field-kind').selectOption('questionnaire');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();

  const instCard = cardTitled(page, 'Handoff Reliability Questionnaire');
  const instId = await idOf(instCard);
  await expect(instCard.getByTestId('node-evidence-badge')).toContainText('No items');
  await expect(objCard.getByTestId('node-evidence-badge')).toContainText('No instrument coverage');

  await addIdea(page);
  await page.getByTestId('node-editor-type-instrument-item').click();
  await page.getByTestId('node-editor-title').fill('Which shift handoff checklist was completed?');
  await page.getByTestId('node-editor-field-responseFormat').selectOption('multiple-choice');
  await page.getByTestId('node-editor-field-options').fill('Morning shift\nNight shift');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();

  const itemCard = cardTitled(page, 'Which shift handoff checklist was completed?');
  const itemId = await idOf(itemCard);
  await expect(itemCard.getByTestId('node-evidence-badge')).toContainText('Unlinked item');

  // Link Instrument -> InstrumentItem (`contains-item`), InstrumentItem -> Objective (`addresses`), InstrumentItem -> Variable (`measures`).
  await page.evaluate(
    ([iId, itId, oId, vId]) => {
      const actions = (window as unknown as { __ROOT_CANVAS_ACTIONS__: { connect: (ends: unknown) => void } })
        .__ROOT_CANVAS_ACTIONS__;
      actions.connect({ source: iId, target: itId, sourceSide: 'bottom', targetSide: 'top' });
      actions.connect({ source: itId, target: oId, sourceSide: 'left', targetSide: 'right' });
      actions.connect({ source: itId, target: vId, sourceSide: 'left', targetSide: 'bottom' });
    },
    [instId, itemId, objId, varId] as const,
  );

  await page.getByTestId('btn-fit').click();
  await expect(instCard.getByTestId('node-evidence-badge')).toHaveCount(0);
  await expect(itemCard.getByTestId('node-evidence-badge')).toHaveCount(0);
  await expect(objCard.getByTestId('node-evidence-badge')).toContainText('No research question'); // only M0 framing rule remains, no M2 coverage gap!
  expect(aiCallsDuringRules).toEqual([]);

  // 6. Export Instrument (Markdown, Word .docx, JSON) from Methodology Drawer.
  await page.getByTestId('btn-methodology').click();
  await expect(page.getByTestId(`instrument-export-card-${instId}`)).toContainText('1 item');

  const mdPending = page.waitForEvent('download');
  await page.getByTestId(`btn-export-instrument-markdown-${instId}`).click();
  const mdFile = await mdPending;
  expect(mdFile.suggestedFilename()).toBe('Handoff Reliability Questionnaire.md');
  const mdText = (await readFile((await mdFile.path())!)).toString('utf8');
  expect(mdText).toContain('# Handoff Reliability Questionnaire');
  expect(mdText).toContain('Which shift handoff checklist was completed?');
  expect(mdText).toContain('Evaluate async handoff reliability');
  expect(mdText).toContain('Shift schedule type (nominal)');

  const docxPending = page.waitForEvent('download');
  await page.getByTestId(`btn-export-instrument-docx-${instId}`).click();
  const docxFile = await docxPending;
  expect(docxFile.suggestedFilename()).toBe('Handoff Reliability Questionnaire.docx');
  const zip = await JSZip.loadAsync(await readFile((await docxFile.path())!));
  const docXml = await zip.file('word/document.xml')!.async('string');
  expect(docXml).toContain('Handoff Reliability Questionnaire');
  expect(docXml).toContain('Evaluate async handoff reliability');

  const jsonPending = page.waitForEvent('download');
  await page.getByTestId(`btn-export-instrument-json-${instId}`).click();
  const jsonFile = await jsonPending;
  expect(jsonFile.suggestedFilename()).toBe('Handoff Reliability Questionnaire.json');
  const parsedJson = JSON.parse((await readFile((await jsonFile.path())!)).toString('utf8')) as {
    items: Array<{ id: string; options: string[] }>;
  };
  expect(parsedJson.items[0]).toMatchObject({ id: itemId, options: ['Morning shift', 'Night shift'] });

  // Reload and verify full persistence of types, fields, edges, and AI rationale provenance.
  await waitForSaved(page);
  await page.reload();
  await openDashboard(page);
  await page.getByTestId('btn-fit').click();

  await expect(cardTitled(page, 'Edited cross-sectional survey design')).toHaveCount(1);
  await expect(cardTitled(page, 'Handoff Reliability Questionnaire')).toHaveCount(1);

  const projectId = await page.evaluate(() => localStorage.getItem('root-ui:active-project-id'));
  const stored = (await (await page.request.get(`/api/projects/${projectId}`)).json()) as {
    canvas: {
      nodes: Array<{
        title: string;
        type: string;
        fields: Record<string, unknown>;
        provenance: { origin: string; edited: boolean; ai?: { feature: string; rationale?: { justification: string } } };
      }>;
      edges: Array<{ relationType: string }>;
    };
  };

  const savedApproach = stored.canvas.nodes.find((n) => n.type === 'approach')!;
  const savedDesign = stored.canvas.nodes.find((n) => n.type === 'design')!;
  const savedItem = stored.canvas.nodes.find((n) => n.type === 'instrument-item')!;

  expect(savedApproach.provenance).toMatchObject({
    origin: 'ai',
    edited: false,
    ai: { feature: 'ai.methodology' },
  });
  expect(savedApproach.provenance.ai?.rationale?.justification).toContain('Quantitative paradigm');
  expect(savedDesign.provenance).toMatchObject({
    origin: 'ai',
    edited: true,
    ai: { feature: 'ai.methodology' },
  });
  expect(savedItem.fields).toEqual({
    responseFormat: 'multiple-choice',
    options: ['Morning shift', 'Night shift'],
  });
  expect(stored.canvas.edges.map((e) => e.relationType)).toEqual(
    expect.arrayContaining(['uses-design', 'analyzes-with', 'contains-item', 'addresses', 'measures']),
  );
});
