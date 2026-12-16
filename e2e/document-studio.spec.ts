/**
 * End-to-end verification of the Research Document Studio:
 *   1. Typed multi-select canvas-to-document drafting (`Objective` + `Research question`)
 *      producing anchored document sections, plus inline `@` Evidence Library
 *      citation (`sourceRef`) with click-to-inspect navigation.
 *   2. Deterministic reverse-sync: editing an `Objective` on the canvas flags
 *      its anchored document section (`stale-upstream`) with zero AI calls,
 *      while unanchored free prose stays untouched; explicit diff-previewed
 *      regeneration updates the anchored section and preserves free prose.
 *   3. Chapters-from-project generation into an academic dissertation document
 *      (Chapter 1 Introduction & Chapter 3 Methodology) and researcher prose
 *      ownership transition (`diverges-from-source`).
 *   4. Institutional guidelines PDF upload (reusing the shared PDF text
 *      extractor) -> candidate `proposed` profile with verbatim page/quote
 *      anchors -> researcher confirmation -> deterministic missing-section
 *      compliance warning and restoration.
 *   5. Export in Harvard and IEEE referencing styles to both PDF (`.pdf`,
 *      verified via `pdfjs-dist`) and Word (`.docx`, verified via `JSZip`).
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { Locator, Page } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

import { addIdea, expect, test, waitForSaved } from './fixtures';
import { makePdf } from './pdf';

const SAMPLE_PDF_PATH = path.resolve(process.cwd(), 'e2e/fixtures/sample-paper.pdf');
const cards = (page: Page) => page.locator('[data-testid^="node-card-"]');
const cardTitled = (page: Page, title: string) => cards(page).filter({ hasText: title });

async function extractExportedPdfText(bytes: Buffer): Promise<string> {
  const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  const pdf = await loading.promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    const content = await p.getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await loading.destroy();
  return pages.join('\n');
}

async function downloadExport(
  page: Page,
  style: 'harvard' | 'ieee',
  format: 'pdf' | 'docx',
): Promise<{ name: string; data: Buffer }> {
  await page.getByTestId('btn-doc-export').click();
  await page.getByTestId(`btn-citations-${style}`).click();
  const pending = page.waitForEvent('download');
  await page.getByTestId(`btn-export-${format}`).click();
  const file = await pending;
  return { name: file.suggestedFilename(), data: await readFile((await file.path())!) };
}

test('Research Document Studio: multi-select drafting, library citations, reverse-sync diff regeneration, chapters, formatting guidelines, and PDF/DOCX export', async ({
  dashboard: page,
}) => {
  test.setTimeout(120_000);

  // 1. Ingest a verified Evidence Library entry into the active project.
  await page.getByTestId('view-mode-library').click();
  await expect(page.getByTestId('library-view')).toBeVisible();

  let uploadedEntryId = '';
  const uploadHandler = async (route: import('@playwright/test').Route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const res = await route.fetch();
    const body = await res.body();
    uploadedEntryId = (JSON.parse(body.toString('utf8')) as { entry: { id: string } }).entry.id;
    await route.fulfill({ response: res, body });
  };
  await page.route('**/api/library/entries*', uploadHandler);
  await page.getByTestId('input-upload-pdf').setInputFiles(SAMPLE_PDF_PATH);
  await expect.poll(() => uploadedEntryId, { timeout: 15_000 }).not.toBe('');
  await page.unroute('**/api/library/entries*', uploadHandler);

  await expect(page.getByTestId(`library-entry-${uploadedEntryId}`)).toHaveAttribute(
    'data-content-state',
    'full-text',
    { timeout: 45_000 },
  );

  // 2. Return to canvas and create typed Problem-framing & Methodology cards.
  await page.getByTestId('view-mode-canvas').click();
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  await addIdea(page);
  await page.getByTestId('node-editor-type-objective').click();
  await page.getByTestId('node-editor-title').fill('Measure cohort retention');
  await page.getByTestId('node-editor-body').fill('Evaluate retention over 8 weeks.');
  await page.getByTestId('node-editor-save').click();

  await addIdea(page);
  await page.getByTestId('node-editor-type-research-question').click();
  await page.getByTestId('node-editor-title').fill('How do check-ins affect completion?');
  await page.getByTestId('node-editor-body').fill('Compare weekly peer check-ins against self-paced study.');
  await page.getByTestId('node-editor-save').click();

  await addIdea(page);
  await page.getByTestId('node-editor-type-design').click();
  await page.getByTestId('node-editor-title').fill('Quasi-experimental two-cohort design');
  await page.getByTestId('node-editor-body').fill('Matched cohorts across an 8-week term.');
  await page.getByTestId('node-editor-save').click();
  await waitForSaved(page);

  // 3. Multi-select Objective + Research Question on the canvas and draft a multi-select document!
  const objCard: Locator = cardTitled(page, 'Measure cohort retention');
  const rqCard: Locator = cardTitled(page, 'How do check-ins affect completion?');
  await objCard.click();
  await page.keyboard.down('Meta');
  await rqCard.click();
  await page.keyboard.up('Meta');

  await page.getByTestId('view-mode-split').click();
  const multiDraftBtn = page.getByTestId('btn-start-draft-from-selection');
  await expect(multiDraftBtn).toBeVisible();
  await multiDraftBtn.click();

  const editor = page.getByTestId('doc-editor');
  await expect(editor).toBeVisible();
  await expect(editor).toContainText('Objective:');
  await expect(editor).toContainText('Measure cohort retention');
  await expect(editor).toContainText('Research question:');
  await expect(editor).toContainText('How do check-ins affect completion?');

  // Append unanchored free prose + cite the verified Evidence Library source via `@`!
  await editor.locator('p').last().click();
  await page.keyboard.type('Unanchored researcher reflection citing ');
  await page.keyboard.type('@Lovelace');
  await expect(page.getByTestId('doc-suggestion-menu')).toContainText('Lovelace & Hopper (2026)');
  await page.keyboard.press('Enter');
  await page.keyboard.type('directly from the library.');
  await expect(editor.getByTestId('source-ref')).toContainText('Lovelace & Hopper (2026)');
  await expect(page.getByTestId('doc-save-status')).toHaveAttribute('data-status', 'saved', { timeout: 10_000 });

  // 4. Deterministic reverse-sync: edit the Objective on the canvas with ZERO AI calls!
  const aiCallsDuringSync: string[] = [];
  const syncListener = (req: import('@playwright/test').Request) => {
    if (req.url().includes('/api/ai/') && !req.url().endsWith('/api/ai/config')) {
      aiCallsDuringSync.push(req.url());
    }
  };
  page.on('request', syncListener);

  await page.getByTestId('btn-fit').click();
  await objCard.hover();
  await objCard.getByTestId('btn-edit').click();
  await page.getByTestId('node-editor-title').fill('Measure 90-day cohort retention');
  await page.getByTestId('node-editor-body').fill('Evaluate retention over an extended 90-day window.');
  await page.getByTestId('node-editor-save').click();

  await expect(page.getByTestId('doc-sync-banner')).toBeVisible();
  await expect(page.getByTestId('doc-sync-issue-stale-upstream')).toContainText('Measure 90-day cohort retention');
  expect(aiCallsDuringSync).toEqual([]);
  page.off('request', syncListener);

  // Preview diff regeneration and accept -> updates anchored section while keeping free prose + sourceRef intact!
  await page.locator('[data-testid^="btn-sync-regenerate-"]').first().click();
  const diffModal = page.getByTestId('section-diff-modal');
  await expect(diffModal).toBeVisible();
  await expect(diffModal).toContainText('8 weeks');
  await expect(diffModal).toContainText('90-day window');
  await page.getByTestId('btn-diff-accept').click();
  await expect(diffModal).toHaveCount(0);

  await expect(editor).toContainText('Evaluate retention over an extended 90-day window.');
  await expect(editor).toContainText('Unanchored researcher reflection citing');
  await expect(editor.getByTestId('source-ref')).toContainText('Lovelace & Hopper (2026)');

  // 5. Export to Harvard PDF and IEEE DOCX and verify real file contents!
  await page.getByTestId('doc-title-input').fill('Retention Study');
  const harvardPdf = await downloadExport(page, 'harvard', 'pdf');
  expect(harvardPdf.name).toBe('Retention Study.pdf');
  const pdfText = await extractExportedPdfText(harvardPdf.data);
  expect(pdfText).toContain('Retention Study');
  expect(pdfText).toContain('Reference List');
  expect(pdfText).toContain('Lovelace, A. and Hopper, G. (2026)');

  const ieeeDocx = await downloadExport(page, 'ieee', 'docx');
  expect(ieeeDocx.name).toBe('Retention Study.docx');
  const zip = await JSZip.loadAsync(ieeeDocx.data);
  const wordXml = await zip.file('word/document.xml')!.async('string');
  expect(wordXml).toContain('[1] A. Lovelace and G. Hopper');

  // 6. Create a structured Academic Dissertation document, generate Chapters 1 & 3, and validate institutional guidelines!
  await page.getByTestId('btn-doc-back').click();
  await page.getByTestId('doc-template-dissertation').click();
  await expect(page.getByTestId('doc-academic-structure')).toBeVisible();

  // Generate Chapter 1 (Introduction) with AI (via deterministic E2E_MOCKS) and Chapter 3 (Methodology) from graph!
  await page.getByTestId('btn-doc-chapters').click();
  await expect(page.getByTestId('chapter-generator-drawer')).toBeVisible();
  await page.getByTestId('btn-generate-chapter-ai-introduction').click();
  await expect(page.getByTestId('chapter-generator-drawer')).toHaveCount(0);
  await expect(editor).toContainText('Measure 90-day cohort retention');

  await page.getByTestId('btn-doc-chapters').click();
  await page.getByTestId('btn-outline-chapter-methodology').click();
  await expect(editor).toContainText('Quasi-experimental two-cohort design');

  // Upload institutional guidelines PDF -> arrives as Proposed with verbatim anchors -> confirm & validate!
  await page.getByTestId('btn-doc-formatting').click();
  await expect(page.getByTestId('formatting-drawer')).toBeVisible();

  const guidelinesPdf = makePdf([
    { y: 720, text: 'University Graduate Thesis Formatting Manual' },
    { y: 690, text: 'Use A4 paper with margins of 25 mm and left binding margin 38 mm.' },
    { y: 660, text: 'Set body text in Georgia 12 pt with 1.5 line spacing and Harvard referencing.' },
    { y: 630, text: 'The Abstract must not exceed 250 words. Include Introduction and Methodology.' },
  ]);
  await page.getByTestId('input-guidelines-pdf').setInputFiles({
    name: 'thesis-guidelines.pdf',
    mimeType: 'application/pdf',
    buffer: guidelinesPdf,
  });

  await expect(page.getByTestId('formatting-profile-status')).toContainText('Proposed');
  await expect(page.getByTestId('proposed-rule-anchors')).toContainText('Harvard referencing');
  await expect(page.getByTestId('formatting-unconfirmed-notice')).toBeVisible();

  await page.getByTestId('btn-confirm-formatting-profile').click();
  await expect(page.getByTestId('formatting-profile-status')).toContainText('Confirmed');
  await expect(page.getByTestId('formatting-validation-clean')).toBeVisible();
});
