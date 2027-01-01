import { betterAuth } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';
import type Database from 'better-sqlite3';

import type { D1Database } from './cloudflare';
import {
  changeEmailVerificationMail,
  emailChangeNotificationMail,
  emailVerificationMail,
  passwordResetMail,
  sendMail,
} from './mailer';
import { hashPassword, verifyPassword } from './password';

export interface AuthOptions {
  /** A local SQLite file, or the D1 database on Workers. */
  readonly database: Database.Database | D1Database;
  /** Public URL of the app. */
  readonly appUrl: string;
  /**
   * Keep sign-in rate limits in the database. Needed on Workers, where
   * memory is not shared between copies of the Worker.
   */
  readonly rateLimitInDatabase?: boolean;
  /**
   * Check the tables against Better Auth's schema on start-up. Off on
   * Workers: the check runs in the background of whichever request starts
   * the Worker, Cloudflare cancels it when that request ends, and every
   * sign-in after it would wait on it forever.
   */
  readonly validateSchema?: boolean;
}

export function createAuth({ database, appUrl, rateLimitInDatabase = false, validateSchema = true }: AuthOptions) {
  return betterAuth({
    // better-sqlite3 and D1 are both recognised by Better Auth directly.
    database: database as Database.Database,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      password: { hash: hashPassword, verify: verifyPassword },
      sendResetPassword: async ({ user, url }) => {
        await sendMail(passwordResetMail(user.email, user.name, url));
      },
    },
    // Email verification on sign up and verified email change (Issue #51)
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail(emailVerificationMail(user.email, user.name, url));
      },
      sendChangeEmailVerification: async ({ user, newEmail, url }) => {
        await sendMail(changeEmailVerificationMail(newEmail, user.email, user.name, url));
        await sendMail(emailChangeNotificationMail(user.email, user.name, newEmail));
      },
    },
    user: {
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: false,
      },
    },
    plugins: [
      // TOTP authenticator app + single-use backup codes, optional per user.
      // The TOTP secret and backup codes are stored encrypted with a key
      // derived from BETTER_AUTH_SECRET; rotating that secret breaks existing
      // MFA setups (users would need to recover with a backup code first).
      twoFactor({
        issuer: 'Root',
        totpOptions: { digits: 6, period: 30 },
        backupCodeOptions: { storeBackupCodes: 'encrypted' },
      }),
    ],
    // On by default in production; the limits for sign-in and reset are stricter.
    rateLimit: {
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/request-password-reset': { window: 60, max: 5 },
        '/two-factor/verify-totp': { window: 60, max: 10 },
        '/two-factor/verify-backup-code': { window: 60, max: 10 },
        '/two-factor/enable': { window: 60, max: 10 },
        '/two-factor/disable': { window: 60, max: 10 },
        '/verify-email': { window: 60, max: 10 },
        '/send-verification-email': { window: 60, max: 5 },
        '/change-email': { window: 60, max: 5 },
      },
      ...(rateLimitInDatabase ? { storage: 'database' as const } : {}),
    },
    advanced: {
      // Cloudflare puts the visitor's address here; other hosts use X-Forwarded-For.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'] },
      database: { validateSchema },
    },
    trustedOrigins: [appUrl, 'http://localhost:5173', 'http://localhost:3001'],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth['$Infer']['Session'];
export type User = Session['user'];
