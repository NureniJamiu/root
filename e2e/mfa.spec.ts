import { createHmac } from 'node:crypto';
import type { Page } from '@playwright/test';

import { PASSWORD, expect, test } from './fixtures';

/**
 * E2E: optional TOTP two-factor authentication.
 *
 *   - Enable it from Settings → Security with a password, QR/key setup and
 *     backup codes, confirming with a code from the authenticator.
 *   - Signing in then stops at the challenge: a TOTP code or a backup code
 *     completes the session.
 *   - Turning it off needs the password, and sign-in goes back to one step.
 */

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '')) {
    const digit = BASE32.indexOf(char);
    if (digit === -1) throw new Error(`Invalid Base32 secret: ${input}`);
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value = bits > 0 ? value & ((1 << bits) - 1) : 0;
    }
  }
  return Buffer.from(bytes);
}

function totp(secret: string): string {
  const counter = BigInt(Math.floor(Date.now() / 30_000));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, '0');
}

async function signInThroughChallenge(page: Page, email: string): Promise<void> {
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.getByPlaceholder('••••••••').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/auth\/two-factor\?next=/);
  await expect(page.getByTestId('two-factor-form')).toBeVisible();
}

async function signOut(page: Page): Promise<void> {
  await page.getByTestId('rail-user-profile').click();
  await page.getByTestId('btn-sign-out').click();
  await expect(page).toHaveURL(/\/auth\/login$/);
}

test('enable TOTP two-factor authentication, sign in with codes, then turn it off', async ({ dashboard: page }) => {
  await page.goto('/settings?tab=security');
  await expect(page.getByTestId('settings-page')).toBeVisible();
  await expect(page.getByTestId('mfa-status')).toHaveText('Off');
  await expect(page.getByTestId('mfa-recommendation')).toContainText('Recommended');

  // Start setup with the account password.
  await page.getByTestId('mfa-enable-open').click();
  await page.getByTestId('mfa-enable-password').fill(PASSWORD);
  await page.getByTestId('mfa-enable-submit').click();
  await expect(page.getByTestId('mfa-setup')).toBeVisible();

  const secret = ((await page.getByTestId('mfa-secret').textContent()) ?? '').trim();
  expect(secret).toMatch(/^[A-Z2-7]+$/);
  const backupCodes = await page.getByTestId('mfa-backup-code').allTextContents();
  expect(backupCodes).toHaveLength(10);

  // The account is not protected until a code from the app checks out.
  await expect(page.getByTestId('mfa-verify-submit')).toBeDisabled();
  await page.getByTestId('mfa-codes-saved').check();
  await page.getByTestId('mfa-verify-code').fill(totp(secret));
  await page.getByTestId('mfa-verify-submit').click();
  await expect(page.getByTestId('mfa-status')).toHaveText('On');
  await expect(page.getByTestId('mfa-enabled')).toBeVisible();

  const session = (await (await page.request.get('/api/auth/get-session')).json()) as { user: { email: string } };
  const email = session.user.email;

  await signOut(page);

  // Signing in now stops at the challenge; the authenticator code finishes it.
  await signInThroughChallenge(page, email);
  await page.getByTestId('two-factor-code').fill('000000');
  await page.getByTestId('two-factor-submit').click();
  await expect(page.getByTestId('two-factor-error')).toBeVisible();
  await page.getByTestId('two-factor-code').fill(totp(secret));
  await page.getByTestId('two-factor-submit').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  await signOut(page);

  // A backup code also completes sign-in.
  await signInThroughChallenge(page, email);
  await page.getByTestId('two-factor-use-backup').click();
  await page.getByTestId('two-factor-backup-code').fill(backupCodes[0]!);
  await page.getByTestId('two-factor-submit').click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('canvas-view')).toBeVisible();

  // Turning it off needs the password.
  await page.goto('/settings?tab=security');
  await expect(page.getByTestId('mfa-status')).toHaveText('On');
  await page.getByTestId('mfa-disable-open').click();
  await page.getByTestId('mfa-disable-password').fill('not-the-password');
  await page.getByTestId('mfa-disable-submit').click();
  await expect(page.getByTestId('mfa-disable-error')).toBeVisible();
  await page.getByTestId('mfa-disable-password').fill(PASSWORD);
  await page.getByTestId('mfa-disable-submit').click();
  await expect(page.getByTestId('mfa-status')).toHaveText('Off');
  await expect(page.getByTestId('mfa-enable-open')).toBeVisible();

  // Without MFA, sign-in goes straight to the dashboard again.
  await signOut(page);
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.getByPlaceholder('••••••••').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('canvas-view')).toBeVisible();
});
