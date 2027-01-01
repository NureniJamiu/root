/**
 * Email verification and verified email change workflows (Issue #51).
 *
 * Provides:
 * - Verification token issuance with expiration and single-use enforcement
 * - Resend throttling to protect mailer quotas and prevent abuse
 * - Gating sensitive actions for verified-only accounts
 * - Dual-party email change verification (new address confirms, old address notified)
 * - Security audit events for verification lifecycle
 */

import crypto from 'node:crypto';
import {
  changeEmailVerificationMail,
  emailChangeNotificationMail,
  emailVerificationMail,
  sendMail,
} from './mailer';

export {
  changeEmailVerificationMail,
  emailChangeNotificationMail,
  emailVerificationMail,
};


export const DEFAULT_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds

export type EmailVerificationEventType =
  | 'email_verification_sent'
  | 'email_verified'
  | 'email_change_requested'
  | 'email_change_verified'
  | 'email_change_notified'
  | 'resend_throttled'
  | 'verification_failed';

export interface EmailVerificationAuditEvent {
  readonly id: string;
  readonly type: EmailVerificationEventType;
  readonly userId?: string | undefined;
  readonly email: string;
  readonly timestamp: string;
  readonly reason?: string | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
}

export interface VerificationToken {
  readonly id: string;
  readonly identifier: string; // e.g. email or "change-email:<userId>:<newEmail>"
  readonly token: string;
  readonly expiresAt: number; // Unix timestamp ms
  readonly createdAt: number; // Unix timestamp ms
  usedAt?: number | undefined;
}

export interface VerificationState {
  readonly email: string;
  readonly isVerified: boolean;
  readonly lastSentAt?: number | undefined;
}

export class ResendThrottledError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super(`Please wait ${retryAfterSeconds} seconds before requesting another verification email.`);
    this.name = 'ResendThrottledError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class EmailVerificationError extends Error {
  readonly code: 'TOKEN_EXPIRED' | 'TOKEN_ALREADY_USED' | 'INVALID_TOKEN' | 'EMAIL_NOT_VERIFIED' | 'IDENTIFIER_MISMATCH';
  constructor(
    code: 'TOKEN_EXPIRED' | 'TOKEN_ALREADY_USED' | 'INVALID_TOKEN' | 'EMAIL_NOT_VERIFIED' | 'IDENTIFIER_MISMATCH',
    message: string,
  ) {
    super(message);
    this.name = 'EmailVerificationError';
    this.code = code;
  }
}

/** Check if user object has verified email status. */
export function isEmailVerified(user: { emailVerified?: boolean | number | null | undefined }): boolean {
  return Boolean(user.emailVerified);
}

/**
 * Gate sensitive actions: throws an EmailVerificationError if the user's email is not verified.
 */
export function assertEmailVerified(
  user: { emailVerified?: boolean | number | null | undefined; email?: string | undefined },
  actionName = 'this action',
): void {
  if (!isEmailVerified(user)) {
    throw new EmailVerificationError(
      'EMAIL_NOT_VERIFIED',
      `Action "${actionName}" requires a verified email address. Please verify ${user.email || 'your email'} before proceeding.`,
    );
  }
}

export interface EmailVerificationManagerOptions {
  readonly tokenExpiryMs?: number;
  readonly resendCooldownMs?: number;
}

/**
 * Manages email verification tokens, rate-limiting, and verification transitions.
 */
export class EmailVerificationManager {
  private readonly tokenExpiryMs: number;
  private readonly resendCooldownMs: number;
  private readonly tokens = new Map<string, VerificationToken>();
  private readonly lastSentByIdentifier = new Map<string, number>();
  private readonly auditEvents: EmailVerificationAuditEvent[] = [];
  private readonly verifiedEmails = new Set<string>();

  constructor(options: EmailVerificationManagerOptions = {}) {
    this.tokenExpiryMs = options.tokenExpiryMs ?? DEFAULT_TOKEN_EXPIRY_MS;
    this.resendCooldownMs = options.resendCooldownMs ?? DEFAULT_RESEND_COOLDOWN_MS;
  }

  private recordAudit(
    type: EmailVerificationEventType,
    email: string,
    userId?: string,
    metadata?: Record<string, unknown>,
    reason?: string,
  ): EmailVerificationAuditEvent {
    const event: EmailVerificationAuditEvent = {
      id: crypto.randomUUID(),
      type,
      userId,
      email,
      timestamp: new Date().toISOString(),
      metadata,
      reason,
    };
    this.auditEvents.push(event);
    return event;
  }

  /**
   * Check resend cooldown for an identifier. Throws ResendThrottledError if too frequent.
   */
  checkResendCooldown(identifier: string, now = Date.now()): void {
    const lastSent = this.lastSentByIdentifier.get(identifier.toLowerCase());
    if (lastSent && now - lastSent < this.resendCooldownMs) {
      const waitSeconds = Math.ceil((this.resendCooldownMs - (now - lastSent)) / 1000);
      this.recordAudit('resend_throttled', identifier, undefined, { waitSeconds }, 'Resend requested before cooldown expired');
      throw new ResendThrottledError(waitSeconds);
    }
  }

  /**
   * Create a secure verification token for an identifier (e.g. email).
   */
  createToken(identifier: string, now = Date.now()): VerificationToken {
    this.checkResendCooldown(identifier, now);

    const token = crypto.randomBytes(32).toString('hex');
    const record: VerificationToken = {
      id: crypto.randomUUID(),
      identifier: identifier.toLowerCase(),
      token,
      expiresAt: now + this.tokenExpiryMs,
      createdAt: now,
    };

    this.tokens.set(token, record);
    this.lastSentByIdentifier.set(identifier.toLowerCase(), now);
    return record;
  }

  /**
   * Verify a token against its expected identifier.
   */
  verifyToken(identifier: string, token: string, now = Date.now()): VerificationToken {
    const record = this.tokens.get(token);
    if (!record) {
      this.recordAudit('verification_failed', identifier, undefined, undefined, 'Invalid token');
      throw new EmailVerificationError('INVALID_TOKEN', 'The verification token is invalid.');
    }

    if (record.identifier !== identifier.toLowerCase()) {
      this.recordAudit('verification_failed', identifier, undefined, undefined, 'Identifier mismatch');
      throw new EmailVerificationError('IDENTIFIER_MISMATCH', 'The token does not match the requested address.');
    }

    if (record.usedAt !== undefined) {
      this.recordAudit('verification_failed', identifier, undefined, undefined, 'Token already used');
      throw new EmailVerificationError('TOKEN_ALREADY_USED', 'This verification link has already been used.');
    }

    if (now > record.expiresAt) {
      this.recordAudit('verification_failed', identifier, undefined, undefined, 'Token expired');
      throw new EmailVerificationError('TOKEN_EXPIRED', 'The verification link has expired. Please request a new one.');
    }

    // Mark single-use consumption
    record.usedAt = now;
    this.verifiedEmails.add(identifier.toLowerCase());
    this.recordAudit('email_verified', identifier, undefined, { tokenId: record.id });
    return record;
  }

  /**
   * Send initial account registration verification email.
   */
  async sendRegistrationVerification(
    user: { id?: string; email: string; name?: string },
    appUrl: string,
    now = Date.now(),
  ): Promise<{ token: string; url: string }> {
    const record = this.createToken(user.email, now);
    const verifyUrl = `${appUrl.replace(/\/$/, '')}/verify-email?token=${record.token}&email=${encodeURIComponent(user.email)}`;

    await sendMail(emailVerificationMail(user.email, user.name || '', verifyUrl));
    this.recordAudit('email_verification_sent', user.email, user.id, { tokenId: record.id });
    return { token: record.token, url: verifyUrl };
  }

  /**
   * Initiate email change request:
   * 1. Check cooldown and generate token for new address.
   * 2. Send verification link to new email address.
   * 3. Send security notification to old email address.
   */
  async requestEmailChange(
    user: { id: string; email: string; name?: string },
    newEmail: string,
    appUrl: string,
    now = Date.now(),
  ): Promise<{ token: string; url: string }> {
    const cleanNew = newEmail.trim().toLowerCase();
    const cleanOld = user.email.trim().toLowerCase();

    if (cleanNew === cleanOld) {
      throw new Error('New email address must be different from current email address.');
    }

    const identifier = `change-email:${user.id}:${cleanNew}`;
    const record = this.createToken(identifier, now);
    const verifyUrl = `${appUrl.replace(/\/$/, '')}/verify-email-change?token=${record.token}&userId=${user.id}&newEmail=${encodeURIComponent(cleanNew)}`;

    // Send confirmation to new email
    await sendMail(changeEmailVerificationMail(cleanNew, cleanOld, user.name || '', verifyUrl));
    this.recordAudit('email_change_requested', cleanNew, user.id, { oldEmail: cleanOld, tokenId: record.id });

    // Send security notification to old email
    await sendMail(emailChangeNotificationMail(cleanOld, user.name || '', cleanNew));
    this.recordAudit('email_change_notified', cleanOld, user.id, { newEmail: cleanNew });

    return { token: record.token, url: verifyUrl };
  }

  /**
   * Confirm email change with token.
   */
  confirmEmailChange(
    userId: string,
    newEmail: string,
    token: string,
    now = Date.now(),
  ): { success: boolean; newEmail: string } {
    const cleanNew = newEmail.trim().toLowerCase();
    const identifier = `change-email:${userId}:${cleanNew}`;

    this.verifyToken(identifier, token, now);
    this.verifiedEmails.add(cleanNew);
    this.recordAudit('email_change_verified', cleanNew, userId);

    return { success: true, newEmail: cleanNew };
  }

  isVerified(email: string): boolean {
    return this.verifiedEmails.has(email.toLowerCase());
  }

  getAuditEvents(filter?: { email?: string; userId?: string; type?: EmailVerificationEventType }): EmailVerificationAuditEvent[] {
    return this.auditEvents.filter((ev) => {
      if (filter?.email && ev.email.toLowerCase() !== filter.email.toLowerCase()) return false;
      if (filter?.userId && ev.userId !== filter.userId) return false;
      if (filter?.type && ev.type !== filter.type) return false;
      return true;
    });
  }
}
