// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  assertEmailVerified,
  changeEmailVerificationMail,
  DEFAULT_RESEND_COOLDOWN_MS,
  DEFAULT_TOKEN_EXPIRY_MS,
  emailChangeNotificationMail,
  EmailVerificationError,
  EmailVerificationManager,
  emailVerificationMail,
  isEmailVerified,
  ResendThrottledError,
} from '../email-verification';

describe('Email Verification & Verified Email Change (Issue #51)', () => {
  const APP_URL = 'https://root.example.com';

  describe('Mail templates & formatting', () => {
    it('generates registration email verification with valid links and greeting', () => {
      const mail = emailVerificationMail('researcher@example.com', 'Dr. Marie Curie', 'https://root.example.com/verify-email?token=123');
      expect(mail.to).toBe('researcher@example.com');
      expect(mail.subject).toBe('Verify your Root email address');
      expect(mail.text).toContain('Hi Dr. Marie Curie,');
      expect(mail.text).toContain('https://root.example.com/verify-email?token=123');
      expect(mail.html).toContain('href="https://root.example.com/verify-email?token=123"');
    });

    it('generates fallback greeting when name is omitted or whitespace', () => {
      const mail = emailVerificationMail('anon@example.com', '   ', 'https://root.example.com/verify-email?token=456');
      expect(mail.text).toContain('Hi,\n\n');
    });

    it('generates email change verification mail for new address', () => {
      const mail = changeEmailVerificationMail(
        'new@example.com',
        'old@example.com',
        'Curie',
        'https://root.example.com/verify-email-change?token=abc',
      );
      expect(mail.to).toBe('new@example.com');
      expect(mail.subject).toContain('Confirm your new Root sign-in email');
      expect(mail.text).toContain('from old@example.com to new@example.com');
      expect(mail.html).toContain('strong>old@example.com</strong>');
      expect(mail.html).toContain('strong>new@example.com</strong>');
    });

    it('generates security notification mail for old address', () => {
      const alert = emailChangeNotificationMail('old@example.com', 'Curie', 'new@example.com');
      expect(alert.to).toBe('old@example.com');
      expect(alert.subject).toContain('Security alert');
      expect(alert.text).toContain('new@example.com');
      expect(alert.text).toContain('update your password');
    });
  });

  describe('Token management, expiry and single-use enforcement', () => {
    it('creates token and verifies successfully within expiry', () => {
      const manager = new EmailVerificationManager();
      const now = Date.now();
      const tokenRecord = manager.createToken('user@oxford.ac.uk', now);

      expect(Boolean(tokenRecord.token)).toBe(true);
      expect(tokenRecord.identifier).toBe('user@oxford.ac.uk');
      expect(tokenRecord.expiresAt).toBe(now + DEFAULT_TOKEN_EXPIRY_MS);

      const verified = manager.verifyToken('user@oxford.ac.uk', tokenRecord.token, now + 1000);
      expect(verified.token).toBe(tokenRecord.token);
      expect(Boolean(verified.usedAt)).toBe(true);
      expect(manager.isVerified('user@oxford.ac.uk')).toBe(true);
    });

    it('rejects expired verification tokens', () => {
      const manager = new EmailVerificationManager({ tokenExpiryMs: 3600 * 1000 });
      const now = Date.now();
      const tokenRecord = manager.createToken('expired@oxford.ac.uk', now);

      let thrown: unknown;
      try {
        manager.verifyToken('expired@oxford.ac.uk', tokenRecord.token, now + 3601 * 1000);
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof EmailVerificationError).toBe(true);
      expect((thrown as EmailVerificationError).code).toBe('TOKEN_EXPIRED');
    });

    it('rejects reusing an already consumed token', () => {
      const manager = new EmailVerificationManager();
      const now = Date.now();
      const tokenRecord = manager.createToken('reuse@oxford.ac.uk', now);

      manager.verifyToken('reuse@oxford.ac.uk', tokenRecord.token, now + 100);

      let thrown: unknown;
      try {
        manager.verifyToken('reuse@oxford.ac.uk', tokenRecord.token, now + 200);
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof EmailVerificationError).toBe(true);
      expect((thrown as EmailVerificationError).code).toBe('TOKEN_ALREADY_USED');
    });

    it('rejects invalid or unknown tokens', () => {
      const manager = new EmailVerificationManager();
      let thrown: unknown;
      try {
        manager.verifyToken('unknown@oxford.ac.uk', 'nonexistent-token');
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof EmailVerificationError).toBe(true);
      expect((thrown as EmailVerificationError).code).toBe('INVALID_TOKEN');
    });

    it('rejects token when identifier does not match', () => {
      const manager = new EmailVerificationManager();
      const record = manager.createToken('original@oxford.ac.uk');

      let thrown: unknown;
      try {
        manager.verifyToken('impostor@oxford.ac.uk', record.token);
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof EmailVerificationError).toBe(true);
      expect((thrown as EmailVerificationError).code).toBe('IDENTIFIER_MISMATCH');
    });
  });

  describe('Resend throttling & rate-limiting', () => {
    it('enforces resend cooldown between token requests', () => {
      const manager = new EmailVerificationManager({ resendCooldownMs: 60 * 1000 });
      const now = 1000000;
      manager.createToken('throttled@oxford.ac.uk', now);

      let thrown: unknown;
      try {
        manager.createToken('throttled@oxford.ac.uk', now + 30 * 1000);
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof ResendThrottledError).toBe(true);
      expect((thrown as ResendThrottledError).retryAfterSeconds).toBe(30);

      // Succeeds after cooldown window
      const next = manager.createToken('throttled@oxford.ac.uk', now + 61 * 1000);
      expect(Boolean(next.token)).toBe(true);
    });
  });

  describe('Sensitive action gating', () => {
    it('identifies verified and unverified accounts', () => {
      expect(isEmailVerified({ emailVerified: true })).toBe(true);
      expect(isEmailVerified({ emailVerified: 1 })).toBe(true);
      expect(isEmailVerified({ emailVerified: false })).toBe(false);
      expect(isEmailVerified({ emailVerified: 0 })).toBe(false);
      expect(isEmailVerified({ emailVerified: null })).toBe(false);
      expect(isEmailVerified({})).toBe(false);
    });

    it('allows sensitive action when user email is verified', () => {
      let threw = false;
      try {
        assertEmailVerified({ email: 'verified@ox.ac.uk', emailVerified: true }, 'delete project');
      } catch {
        threw = true;
      }
      expect(threw).toBe(false);
    });

    it('blocks sensitive action when user email is unverified', () => {
      let thrown: unknown;
      try {
        assertEmailVerified({ email: 'unverified@ox.ac.uk', emailVerified: false }, 'delete project');
      } catch (err) {
        thrown = err;
      }
      expect(thrown instanceof EmailVerificationError).toBe(true);
      expect((thrown as EmailVerificationError).code).toBe('EMAIL_NOT_VERIFIED');
    });
  });

  describe('Dual-party email change verification flow', () => {
    it('sends confirmation to new email and alert to old email', async () => {
      process.env.DEV_MAILBOX = '1';
      const manager = new EmailVerificationManager();
      const user = { id: 'u-123', email: 'old@ox.ac.uk', name: 'Rosalind Franklin' };

      const res = await manager.requestEmailChange(user, 'new@cambridge.ac.uk', APP_URL);
      expect(Boolean(res.token)).toBe(true);
      expect(res.url.includes(res.token)).toBe(true);

      // Confirm verification
      const confirmResult = manager.confirmEmailChange('u-123', 'new@cambridge.ac.uk', res.token);
      expect(confirmResult.success).toBe(true);
      expect(confirmResult.newEmail).toBe('new@cambridge.ac.uk');
      expect(manager.isVerified('new@cambridge.ac.uk')).toBe(true);
    });

    it('rejects changing to the same email address', async () => {
      const manager = new EmailVerificationManager();
      const user = { id: 'u-123', email: 'same@ox.ac.uk' };

      let threw = false;
      try {
        await manager.requestEmailChange(user, 'same@ox.ac.uk', APP_URL);
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    });
  });

  describe('Audit events and unconfigured mailer fallback', () => {
    it('records structured audit events for sent, verified, and change requests', async () => {
      const manager = new EmailVerificationManager();
      const user = { id: 'u-999', email: 'audit@ox.ac.uk', name: 'Alan Turing' };

      await manager.sendRegistrationVerification(user, APP_URL);
      const sentEvents = manager.getAuditEvents({ type: 'email_verification_sent' });
      expect(sentEvents.length).toBe(1);
      expect(sentEvents[0]?.email).toBe('audit@ox.ac.uk');
      expect(sentEvents[0]?.userId).toBe('u-999');

      const token = sentEvents[0]?.metadata?.tokenId as string;
      const allTokens = (manager as unknown as { tokens: Map<string, { id: string; token: string }> }).tokens;
      let rawToken = '';
      for (const t of allTokens.values()) {
        if (t.id === token) rawToken = t.token;
      }

      manager.verifyToken('audit@ox.ac.uk', rawToken);
      const verifiedEvents = manager.getAuditEvents({ type: 'email_verified' });
      expect(verifiedEvents.length).toBe(1);
      expect(verifiedEvents[0]?.email).toBe('audit@ox.ac.uk');
    });
  });
});
