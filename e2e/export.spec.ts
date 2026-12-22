import { readFile } from 'node:fs/promises';

import JSZip from 'jszip';
import type { Page } from '@playwright/test';

import { addIdea, expect, test, waitForSaved } from './fixtures';

/**
 * E2E: export the open document as Markdown and Word, with the ideas it
 * cites turned into footnotes. Exports what is on screen, unsaved typing
 * included.
 */

async function writeCitingDocument(page: Page): Promise<void> {
  await addIdea(page);
  await page.getByTestId('node-editor-title').fill('Sleep improves memory');
  await page.getByTestId('node-editor-save').click();
  await waitForSaved(page);

  await page.getByTestId('view-mode-split').click();
  await page.getByTestId('doc-template-blank').click();
  const prose = page.getByTestId('doc-editor');
  await expect(prose).toBeVisible();
  await page.getByTestId('doc-title-input').fill('Sleep and learning');
  await prose.click();
  await page.keyboard.type('Evidence: ');
  await page.keyboard.type('@Sleep');
  await expect(page.getByTestId('doc-suggestion-menu')).toContainText('Sleep improves memory');
  await page.keyboard.press('Enter');
  await page.keyboard.type('is the strongest finding.');
}

async function download(page: Page, format: 'markdown' | 'docx' | 'pdf'): Promise<{ name: string; data: Buffer }> {
  await page.getByTestId('btn-doc-export').click();
  const pending = page.waitForEvent('download');
  await page.getByTestId(`btn-export-${format}`).click();
  const file = await pending;
  return { name: file.suggestedFilename(), data: await readFile((await file.path())!) };
}

test('export a document as Markdown and Word with footnotes', async ({ dashboard: page }) => {
  await writeCitingDocument(page);

  const md = await download(page, 'markdown');
  expect(md.name).toBe('Sleep and learning.md');
  const text = md.data.toString('utf8');
  expect(text).toContain('# Sleep and learning');
  expect(text).toMatch(/Evidence: Sleep improves memory\[\^1\]\s?is the strongest finding\./);
  expect(text).toContain('[^1]: Sleep improves memory (Topic).');

  const word = await download(page, 'docx');
  expect(word.name).toBe('Sleep and learning.docx');
  const zip = await JSZip.loadAsync(word.data);
  expect(await zip.file('word/document.xml')!.async('string')).toContain('w:footnoteReference');
  expect(await zip.file('word/footnotes.xml')!.async('string')).toContain('Sleep improves memory (Topic).');

  const pdf = await download(page, 'pdf');
  expect(pdf.name).toBe('Sleep and learning.pdf');
  expect(pdf.data.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(pdf.data.byteLength).toBeGreaterThan(800);
});

test('build a versioned submission package with an anonymised manuscript', async ({ dashboard: page }) => {
  test.setTimeout(90_000);
  await writeCitingDocument(page);

  await page.getByTestId('btn-doc-submit').click();
  await expect(page.getByTestId('submission-dialog')).toBeVisible();
  await page.getByTestId('submission-venue').fill('Journal of Sleep Research');
  await page
    .getByTestId('submission-authors')
    .fill('Jane Smith | Example University | jane@example.edu | corresponding');
  await page.getByTestId('submission-keywords').fill('sleep, memory');
  await expect(page.getByTestId('submission-cover-letter')).toHaveValue(
    /Dear Editors of Journal of Sleep Research/,
  );

  const pending = page.waitForEvent('download');
  await page.getByTestId('submission-generate').click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe('sleep-and-learning-submission-v1.zip');
  const archive = await JSZip.loadAsync(await readFile((await file.path())!));

  const manifest = JSON.parse(await archive.file('manifest.json')!.async('string')) as {
    format: string;
    packageVersion: number;
    venue: string;
    anonymised: boolean;
    documentRevision: number;
  };
  expect(manifest).toMatchObject({
    format: 'root-submission',
    packageVersion: 1,
    venue: 'Journal of Sleep Research',
    anonymised: true,
  });
  expect(manifest.documentRevision).toBeGreaterThanOrEqual(1);
  expect(manifest).not.toHaveProperty('authors');

  const cover = await archive.file('cover-letter.md')!.async('string');
  expect(cover).toContain('Jane Smith');
  expect(cover).toContain('jane@example.edu');

  const title = await JSZip.loadAsync(await archive.file('title-page.docx')!.async('nodebuffer'));
  const titleXml = await title.file('word/document.xml')!.async('string');
  expect(titleXml).toContain('Jane Smith');
  expect(titleXml).toContain('Example University');
  expect(titleXml).toContain('Corresponding author: Jane Smith');
  expect(titleXml).toContain('Word count:');
  expect(titleXml).toContain('Keywords: sleep, memory');

  const anonymised = await JSZip.loadAsync(
    await archive.file('manuscript-anonymised.docx')!.async('nodebuffer'),
  );
  expect(await anonymised.file('docProps/core.xml')!.async('string')).not.toContain('Jane Smith');
  const docXml = await anonymised.file('word/document.xml')!.async('string');
  expect(docXml).toContain('Sleep and learning');
  expect(docXml).not.toContain('Jane Smith');
  expect(
    Object.keys(anonymised.files).some((name) => /word\/(header|footer)\d+\.xml$/.test(name)),
  ).toBe(false);
  expect((await archive.file('manuscript-anonymised.pdf')!.async('nodebuffer')).subarray(0, 5).toString('ascii')).toBe(
    '%PDF-',
  );

  // The package is recorded as version 1 and the next dialog starts at version 2.
  await page.getByTestId('btn-doc-submit').click();
  await expect(page.getByTestId('submission-history')).toContainText('v1 · Journal of Sleep Research');
  await expect(page.getByTestId('submission-dialog')).toContainText('v2');
});
