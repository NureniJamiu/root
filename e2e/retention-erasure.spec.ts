import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';

/**
 * Trash, export and account erasure through the UI and the routes they call.
 * A project is restorable for its window, gone after a purge, downloadable
 * before any of that, and the account can erase itself behind a phrase.
 */

async function firstProjectId(page: Parameters<typeof openDashboard>[0]): Promise<string> {
  const list = await page.request.get('/api/projects');
  const projects = (await list.json()) as Array<{ id: string }>;
  expect(projects[0], 'the fixture should have a project').toBeTruthy();
  return projects[0]!.id;
}

test('a project moves to the trash, comes back, exports, then goes for good', async ({ dashboard: page }) => {
  await addIdea(page);
  await page.getByTestId('node-editor-title').fill('Retention study');
  await page.getByTestId('node-editor-save').click();
  await waitForSaved(page);

  const projectId = await firstProjectId(page);

  // Move to the trash: the row leaves the project list and appears under Trash.
  await page.getByTestId('project-switcher').click();
  await page.getByTestId(`btn-delete-project-${projectId}`).click();
  await page.getByTestId(`btn-confirm-delete-project-${projectId}`).click();
  await page.getByTestId('project-switcher').click();
  await expect(page.getByTestId(`project-item-${projectId}`)).toHaveCount(0);
  await expect(page.getByTestId('rail-trash')).toBeVisible();
  await page.getByTestId('btn-toggle-trash').click();
  await expect(page.getByTestId(`trash-item-${projectId}`)).toBeVisible();

  // A trashed project cannot be opened through the API.
  expect((await page.request.get(`/api/projects/${projectId}`)).status()).not.toBe(200);

  // Restore it.
  await page.getByTestId(`btn-restore-project-${projectId}`).click();
  await page.getByTestId('project-switcher').click();
  await expect(page.getByTestId(`project-item-${projectId}`)).toBeVisible();

  // JSON export: the manifest names the format and carries the canvas.
  const exported = await page.request.get(`/api/projects/${projectId}/export?format=json`);
  expect(exported.ok()).toBeTruthy();
  const archive = (await exported.json()) as { format: string; project: { id: string }; canvas: { nodes: unknown[] } };
  expect(archive.format).toBe('root-project');
  expect(archive.project.id).toBe(projectId);
  expect(archive.canvas.nodes.length).toBeGreaterThan(0);

  // ZIP export through the dialog downloads a zip file.
  await page.getByTestId('btn-header-menu').click();
  await page.getByTestId('btn-export').click();
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-download').click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);

  // Trash it again and purge it for good.
  await page.getByTestId('project-switcher').click();
  await page.getByTestId(`btn-delete-project-${projectId}`).click();
  await page.getByTestId(`btn-confirm-delete-project-${projectId}`).click();
  await expect(page.getByTestId(`btn-purge-project-${projectId}`)).toBeVisible();
  await page.getByTestId(`btn-purge-project-${projectId}`).click();
  await page.getByTestId(`btn-confirm-purge-project-${projectId}`).click();

  await expect(page.getByTestId(`trash-item-${projectId}`)).toHaveCount(0);
  expect((await page.request.get(`/api/projects/${projectId}`)).status()).not.toBe(200);
});

test('the account can be erased from the privacy page', async ({ dashboard: page }) => {
  await addIdea(page);
  await page.getByTestId('node-editor-title').fill('Erased with the account');
  await page.getByTestId('node-editor-save').click();
  await waitForSaved(page);

  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Your research is yours.' })).toBeVisible();
  await page.getByTestId('erasure-confirm').fill('erase my account');
  await page.getByTestId('erasure-submit').click();

  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get('/api/projects')).status()).toBe(401);
});
