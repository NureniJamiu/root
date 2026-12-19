/**
 * Data Workspace foundation check:
 *   1. Upload an immutable CSV dataset linked to the collecting Instrument and
 *      contributing Objective.
 *   2. Map a column to a Variable and review deterministic quality flags.
 *   3. Dispose of a flag by transforming a cell in a derived version, leaving
 *      the original upload and version 1 untouched.
 *   4. Ignore a remaining flag and confirm pending counts update.
 *   5. Download the original source and confirm everything survives a reload.
 */
import { readFile } from 'node:fs/promises';

import type { Locator, Page } from '@playwright/test';

import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';

const cards = (page: Page) => page.locator('[data-testid^="node-card-"]');
const cardTitled = (page: Page, title: string) => cards(page).filter({ hasText: title });

async function idOf(card: Locator): Promise<string> {
  const testId = await card.getAttribute('data-testid');
  return testId!.replace('node-card-', '');
}

const CSV = 'id,trust,note\np1,5,ok\np2,9,too high\np3,4,ok\np3,4,ok\np4,,ok\n';

test('upload an immutable dataset, map columns, review flags and derive a transformed working copy', async ({
  dashboard: page,
}) => {
  // 1. A fresh project with an Objective, Variable, Instrument and InstrumentItem.
  await page.getByTestId('btn-new-project').click();
  await page.getByTestId('intake-has-topic').click();
  await page.getByTestId('intake-topic').fill('Teammate trust and handoffs');
  await page.getByTestId('intake-continue').click();

  await page.getByTestId('next-step-add-objective-action').click();
  await page.getByTestId('node-editor-title').fill('Measure teammate trust after handoffs');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();
  const objCard = cardTitled(page, 'Measure teammate trust after handoffs');
  const objId = await idOf(objCard);

  await addIdea(page);
  await page.getByTestId('node-editor-type-variable').click();
  await page.getByTestId('node-editor-title').fill('Trust score');
  await page.getByTestId('node-editor-field-measurementLevel').selectOption('ordinal');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();
  const varCard = cardTitled(page, 'Trust score');
  const varId = await idOf(varCard);

  await addIdea(page);
  await page.getByTestId('node-editor-type-instrument').click();
  await page.getByTestId('node-editor-title').fill('Handoff Trust Questionnaire');
  await page.getByTestId('node-editor-field-kind').selectOption('questionnaire');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();
  const instCard = cardTitled(page, 'Handoff Trust Questionnaire');
  const instId = await idOf(instCard);

  await addIdea(page);
  await page.getByTestId('node-editor-type-instrument-item').click();
  await page.getByTestId('node-editor-title').fill('I trust my teammates during handoffs.');
  await page.getByTestId('node-editor-field-responseFormat').selectOption('numeric');
  await page.getByTestId('node-editor-field-validationMin').fill('1');
  await page.getByTestId('node-editor-field-validationMax').fill('5');
  await page.getByTestId('node-editor-save').click();
  await page.getByTestId('btn-fit').click();
  const itemCard = cardTitled(page, 'I trust my teammates during handoffs.');
  const itemId = await idOf(itemCard);

  await page.evaluate(
    ([iId, itId, vId, oId]) => {
      const actions = (window as unknown as { __ROOT_CANVAS_ACTIONS__: { connect: (ends: unknown) => void } })
        .__ROOT_CANVAS_ACTIONS__;
      actions.connect({ source: iId, target: itId, sourceSide: 'bottom', targetSide: 'top' });
      actions.connect({ source: itId, target: vId, sourceSide: 'left', targetSide: 'right' });
      actions.connect({ source: itId, target: oId, sourceSide: 'left', targetSide: 'right' });
    },
    [instId, itemId, varId, objId] as const,
  );
  await expect(itemCard.getByTestId('node-evidence-badge')).toHaveCount(0);
  await waitForSaved(page);

  // 2. Open Data & Analysis and upload the immutable CSV.
  await page.getByTestId('rail-data-analysis').click();
  await expect(page.getByTestId('data-workspace-drawer')).toBeVisible();

  await page.getByTestId('dataset-upload-title').fill('Week 1 trust survey');
  await page.getByTestId('dataset-upload-description').fill('Exported from the paper questionnaire');
  await page.getByTestId('dataset-upload-file').setInputFiles({
    name: 'trust-survey.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CSV),
  });
  await page.getByTestId('dataset-upload-instrument').selectOption(instId);
  await page.getByTestId(`dataset-upload-objective-${objId}`).check();
  await page.getByTestId('dataset-upload-submit').click();

  await expect(page.getByTestId('dataset-upload-section')).toBeVisible();
  await expect(page.getByTestId('dataset-source-section')).toContainText('trust-survey.csv');
  await expect(page.getByTestId('dataset-source-section')).toContainText('CSV');
  await expect(page.getByTestId('dataset-source-section')).toContainText('Handoff Trust Questionnaire');
  await expect(page.getByTestId('dataset-source-section')).toContainText('Measure teammate trust after handoffs');
  await expect(page.getByTestId('dataset-version-1')).toContainText('original');
  await expect(page.getByTestId('dataset-list-section')).toContainText('Week 1 trust survey');
  await expect(page.getByTestId('dataset-list-section')).toContainText('3 columns');
  await expect(page.getByTestId('dataset-list-section')).toContainText('5 rows');

  // Original source download returns the uploaded bytes verbatim.
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('dataset-source-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('trust-survey.csv');
  expect(await readFile((await download.path())!, 'utf8')).toBe(CSV);

  // 3. Map `trust` to the Variable; deterministic rules flag 9 and the missing value.
  await page.getByTestId('dataset-mapping-select-trust').selectOption(varId);
  await page.getByTestId('dataset-mapping-save').click();
  await expect(page.getByTestId('dataset-quality-pending-count')).toContainText('pending');

  const outOfRange = page.locator('[data-testid^="dataset-flag-"][data-flag-code="out-of-range"]');
  await expect(outOfRange).toHaveCount(1);
  await expect(outOfRange).toContainText('trust');
  const missing = page.locator('[data-testid^="dataset-flag-"][data-flag-code="missing-value"]');
  await expect(missing).toHaveCount(1);

  // 4. Transform the out-of-range cell -> derived version 2 with a transformation log.
  await outOfRange.locator('[data-testid^="flag-transform-open-"]').click();
  await outOfRange.locator('[data-testid^="flag-transform-input-"]').fill('4');
  await outOfRange.locator('[data-testid^="flag-transform-apply-"]').click();

  await expect(page.getByTestId('dataset-version-2')).toContainText('v1');
  await expect(page.getByTestId('dataset-version-meta')).toContainText('v2');
  await expect(page.getByTestId('dataset-version-meta')).toContainText('Transformed row 2, trust');
  await expect(page.getByTestId('dataset-version-meta')).toContainText('9');
  await expect(page.getByTestId('dataset-transformation-log')).toContainText('Transformed row 2, “trust”: “9” → “4”');
  await expect(
    page.locator('[data-testid^="dataset-flag-"][data-flag-code="out-of-range"]'),
  ).toHaveCount(0);
  // Version 2 no longer has the bad value in the preview.
  await expect(page.getByTestId('dataset-preview-section')).toContainText('4');

  // Switch back to version 1: original data remains, flag is marked resolved in v2.
  await page.getByTestId('dataset-version-1').click();
  await expect(page.getByTestId('dataset-version-meta')).toContainText('v1 · Original');
  const resolvedOutOfRange = page.locator(
    '[data-testid^="dataset-flag-"][data-flag-code="out-of-range"]',
  );
  await expect(resolvedOutOfRange).toHaveCount(1);
  await expect(resolvedOutOfRange).toHaveAttribute('data-flag-disposition', 'transform');
  await expect(resolvedOutOfRange).toContainText('Cell transformed → v2');

  // 5. Switch back to v2 and ignore the remaining missing-value flag.
  await page.getByTestId('dataset-version-2').click();
  const remainingMissing = page.locator(
    '[data-testid^="dataset-flag-"][data-flag-code="missing-value"]',
  );
  await expect(remainingMissing).toHaveCount(1);
  const pendingBefore = await page.getByTestId('dataset-quality-pending-count').innerText();
  await remainingMissing.locator('[data-testid^="flag-ignore-"]').click();
  await expect(remainingMissing).toHaveAttribute('data-flag-disposition', 'ignore');
  await expect(page.getByTestId('dataset-quality-pending-count')).not.toHaveText(pendingBefore);

  // 6. Reload and confirm the dataset, versions, mapping and quality state persist.
  await waitForSaved(page);
  await page.reload();
  await openDashboard(page);
  await page.getByTestId('rail-data-analysis').click();
  await expect(page.getByTestId('dataset-list-section')).toContainText('Week 1 trust survey');
  await page.getByTestId('dataset-version-2').click();
  await expect(page.getByTestId('dataset-version-meta')).toContainText('Transformed row 2, trust (out-of-range)');
  await expect(page.getByTestId('dataset-mapping-select-trust')).toHaveValue(varId);
  await expect(
    page.locator('[data-testid^="dataset-flag-"][data-flag-code="missing-value"]'),
  ).toHaveAttribute('data-flag-disposition', 'ignore');
});
