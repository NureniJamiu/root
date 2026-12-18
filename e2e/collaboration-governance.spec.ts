import { addIdea, expect, openDashboard, test, waitForSaved } from './fixtures';
import type { Browser, Page } from '@playwright/test';

/**
 * Collaboration and governance exit check.
 *
 * One owner and one supervisor in two browser contexts: the owner invites a
 * supervisor, the supervisor reads the shared canvas, cannot edit it, and
 * leaves feedback on a research object. The owner sees the feedback on the same
 * object. No milestone labels appear anywhere in this file on purpose.
 */

function appOrigin(baseURL: string | undefined): string {
  return new URL(baseURL ?? 'http://localhost:5273').origin;
}

async function signUpIn(browser: Browser, baseURL: string | undefined, email: string): Promise<{ context: Awaited<ReturnType<Browser['newContext']>>; page: Page }> {
  const context = await browser.newContext({ baseURL: baseURL ?? 'http://localhost:5273' });
  const response = await context.request.post('/api/auth/sign-up/email', {
    data: { name: 'Supervisor', email, password: 'e2e-password-123!' },
    headers: { Origin: appOrigin(baseURL) },
  });
  expect(response.ok(), `sign-up failed: ${response.status()} ${await response.text()}`).toBeTruthy();
  const page = await context.newPage();
  return { context, page };
}

test('a supervisor reads, cannot edit, and comments on a shared project', async ({ dashboard: owner, browser, baseURL }) => {
  await addIdea(owner);
  await owner.getByTestId('node-editor-title').fill('Shared objective');
  await owner.getByTestId('node-editor-save').click();
  await waitForSaved(owner);

  const list = await owner.request.get('/api/projects');
  const [project] = (await list.json()) as Array<{ id: string }>;
  expect(project).toBeTruthy();
  const projectId = project!.id;

  const email = `supervisor-${Date.now()}@example.com`;
  const invited = await owner.request.post(`/api/projects/${projectId}/invites`, {
    data: { email, role: 'supervisor' },
    headers: { Origin: appOrigin(baseURL) },
  });
  expect(invited.ok(), `invite failed: ${invited.status()} ${await invited.text()}`).toBeTruthy();
  const invite = (await invited.json()) as { url: string };
  expect(invite.url).toContain('/invite?token=');

  // The owner's dialog records the invitation that was sent.
  await owner.getByTestId('btn-share').click();
  await expect(owner.getByTestId('share-dialog')).toBeVisible();
  await expect(owner.getByTestId('share-dialog')).toContainText(email);
  await owner.getByTestId('share-close').click();

  const { context, page: supervisor } = await signUpIn(browser, baseURL, email);
  try {
    await supervisor.goto(invite.url);
    await expect(supervisor.getByTestId('invite-accept')).toBeVisible();
    await supervisor.getByTestId('invite-accept-button').click();

    await expect(supervisor.getByTestId('canvas-view')).toBeVisible();
    await supervisor.waitForFunction(
      () => (window as unknown as { __ROOT_INITIALIZED__?: boolean }).__ROOT_INITIALIZED__ === true,
      undefined,
      { timeout: 15_000 },
    );

    // The shared project and its card are readable, with the role shown.
    await expect(supervisor.locator('[data-testid="node-title"]').filter({ hasText: 'Shared objective' })).toHaveCount(1);
    await expect(supervisor.getByTestId(`project-role-${projectId}`)).toHaveText(/supervisor/i);

    // No editing control is offered, and the canvas is read-only.
    await supervisor.locator('[data-testid^="node-card-"]').first().click();
    await expect(supervisor.getByTestId('feedback-panel')).toBeVisible();
    await expect(supervisor.getByTestId('btn-inspector-edit')).toHaveCount(0);
    await expect(supervisor.getByTestId('btn-add-idea')).toHaveCount(0);
    await supervisor.getByTestId('btn-header-menu').click();
    await expect(supervisor.getByTestId('btn-export')).toHaveCount(0);
    await supervisor.keyboard.press('Escape');

    // Feedback on the object itself.
    await supervisor.getByTestId('comment-composer').fill('This objective needs a measurable outcome.');
    await supervisor.getByTestId('comment-submit').click();
    await expect(
      supervisor.locator('li[data-testid^="comment-"]').filter({ hasText: 'This objective needs a measurable outcome.' }),
    ).toBeVisible();
  // The owner sees the same thread on the same card.
  await owner.reload();
  await openDashboard(owner);
  await expect(owner.locator('[data-testid="node-title"]').filter({ hasText: 'Shared objective' })).toHaveCount(1);
  await owner.locator('[data-testid^="node-card-"]').first().click();
  const ownerComment = owner
    .locator('li[data-testid^="comment-"]')
    .filter({ hasText: 'This objective needs a measurable outcome.' });
  await expect(ownerComment).toBeVisible();

  // The owner moderates by tombstoning the comment, not by erasing the thread,
  // and the deletion is recorded in project history with its author.
  await ownerComment.getByRole('button', { name: 'Delete' }).click();
  await owner.getByTestId('confirm-delete-comment').waitFor();
  await owner.getByTestId('confirm-dialog-confirm').click();
  await expect(owner.getByTestId('feedback-panel').getByText(/Deleted by/)).toBeVisible();
  await expect(owner.getByTestId('feedback-panel')).not.toContainText('This objective needs a measurable outcome.');

  await owner.getByTestId('btn-header-menu').click();
  await owner.getByTestId('btn-history').click();
  const history = owner.getByTestId('history-drawer');
  await expect(history).toContainText('Deleted a comment by');
  await expect(history).toContainText('This objective needs a measurable outcome.');

  // History is grouped by day, an event opens its actor and action, and a
  // checkpoint is available to restore.
  await expect(history.getByText('Today', { exact: true })).toBeVisible();
  await history.locator('[data-testid^="history-event-toggle-"]').first().click();
  await expect(history.locator('[data-testid^="history-event-detail-"]').first()).toContainText('Recorded');
  await expect(history.locator('[data-testid^="history-snapshot-"]').first()).toBeVisible();

  // The who filter reaches the server: supervisor-only hides the owner's
  // deletion and keeps the supervisor's comment.
  await history.getByTestId('history-actor').selectOption('supervisor');
  await expect(history).toContainText('Commented on');
  await expect(history).not.toContainText('Deleted a comment by');
  await history.getByTestId('history-actor').selectOption('');
  await expect(history).toContainText('Deleted a comment by');

  await owner.getByTestId('history-close').click();

  // The supervisor sees the same tombstone on reload, with the thread intact.
  await supervisor.reload();
  await expect(supervisor.getByTestId('canvas-view')).toBeVisible();
  await supervisor.waitForFunction(
    () => (window as unknown as { __ROOT_INITIALIZED__?: boolean }).__ROOT_INITIALIZED__ === true,
    undefined,
    { timeout: 15_000 },
  );
  await supervisor.locator('[data-testid^="node-card-"]').first().click();
  await expect(supervisor.getByTestId('feedback-panel').getByText(/Deleted by/)).toBeVisible();
  await expect(supervisor.getByTestId('feedback-panel')).not.toContainText(
    'This objective needs a measurable outcome.',
  );
  } finally {
    await context.close();
  }
});

test('an invitation link sends a signed-out visitor to the auth pages', async ({ dashboard: owner, browser, baseURL }) => {
  const list = await owner.request.get('/api/projects');
  const [project] = (await list.json()) as Array<{ id: string }>;
  const email = `invitee-${Date.now()}@example.com`;
  const invited = await owner.request.post(`/api/projects/${project!.id}/invites`, {
    data: { email, role: 'viewer' },
    headers: { Origin: appOrigin(baseURL) },
  });
  expect(invited.ok()).toBeTruthy();
  const { url } = (await invited.json()) as { url: string };

  const context = await browser.newContext({ baseURL: baseURL ?? 'http://localhost:5273' });
  const page = await context.newPage();
  try {
    await page.goto(url);
    await expect(page.getByTestId('invite-signed-out')).toBeVisible();

    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForURL(/\/auth\/login\?next=/);
    await expect(page.getByRole('heading', { name: 'Sign In' })).toBeVisible();
    expect(page.url()).toContain(encodeURIComponent('/invite?token='));

    await page.goto(url);
    await page.getByRole('button', { name: 'Create an Account' }).click();
    await page.waitForURL(/\/auth\/register\?next=/);
    await expect(page.getByRole('heading', { name: 'Create Account' })).toBeVisible();
    expect(page.url()).toContain(encodeURIComponent('/invite?token='));
  } finally {
    await context.close();
  }
});
