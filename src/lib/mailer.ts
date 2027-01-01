/**
 * Outgoing email for the API server (password reset links).
 *
 * With `RESEND_API_KEY` and `EMAIL_FROM` set, mail goes out through Resend's
 * HTTP API. Without them (local development) the message is printed to the
 * server log instead, so the reset flow still works end to end.
 *
 * When `DEV_MAILBOX=1` and the server is not in production, the last message
 * sent to each address is also kept in memory and served at
 * `GET /api/dev/mailbox?to=…` so the e2e suite can follow a reset link.
 */

import type { MemberRole } from './access';

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const devMailbox = new Map<string, Mail>();

export function devMailboxEnabled(): boolean {
  return process.env.DEV_MAILBOX === '1' && process.env.NODE_ENV !== 'production';
}

/** The last message sent to `to` (development mailbox only). */
export function lastMailTo(to: string): Mail | undefined {
  return devMailbox.get(to.toLowerCase());
}

export async function sendMail(mail: Mail): Promise<void> {
  if (devMailboxEnabled()) devMailbox.set(mail.to.toLowerCase(), mail);

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    console.log(`\n[mail] To: ${mail.to}\n[mail] Subject: ${mail.subject}\n${mail.text}\n`);
    return;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html }),
  });
  if (!res.ok) {
    throw new Error(`Email could not be sent (${res.status}): ${await res.text()}`);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function passwordResetMail(to: string, name: string, url: string): Mail {
  const greeting = name.trim() ? `Hi ${name.trim()},` : 'Hi,';
  return {
    to,
    subject: 'Reset your Root password',
    text: `${greeting}\n\nSomeone asked to reset the password for your Root account. Open this link to choose a new one:\n\n${url}\n\nThe link works for one hour. If you didn't ask for this, you can ignore this email.`,
    html: `<p>${escapeHtml(greeting)}</p><p>Someone asked to reset the password for your Root account. Open this link to choose a new one:</p><p><a href="${escapeHtml(url)}">Reset your password</a></p><p>The link works for one hour. If you didn't ask for this, you can ignore this email.</p>`,
  };
}


/** Tell someone they have been invited to collaborate on a shared project. */
export function projectInviteMail(
  to: string,
  inviterName: string,
  projectTitle: string,
  role: MemberRole,
  url: string,
): Mail {
  const who = inviterName.trim() || 'A researcher';
  const access =
    role === 'editor'
      ? 'You can read the project, edit its canvas and documents, and leave feedback.'
      : role === 'viewer'
        ? 'You can read the project.'
        : 'You can read the project and leave feedback on its research objects.';
  const verb = role === 'editor' ? 'collaborate on' : 'review';
  return {
    to,
    subject: `${who} invited you to ${verb} “${projectTitle}”`,
    text: `${who} invited you to Root to ${verb} “${projectTitle}”.\n\n${access}\n\nOpen this link to accept:\n\n${url}\n\nThe invitation works once and for seven days.\n\nIf you weren't expecting this, you can ignore the email.`,
    html: `<p>${escapeHtml(who)} invited you to Root to ${verb} <strong>${escapeHtml(projectTitle)}</strong>.</p><p>${escapeHtml(access)}</p><p><a href="${escapeHtml(url)}">Accept the invitation</a></p><p>The invitation works once and for seven days.</p><p>If you weren't expecting this, you can ignore the email.</p>`,
  };
}

/** Verification email sent to confirm a new account's email address. */
export function emailVerificationMail(to: string, name: string, url: string): Mail {
  const greeting = name.trim() ? `Hi ${name.trim()},` : 'Hi,';
  return {
    to,
    subject: 'Verify your Root email address',
    text: `${greeting}\n\nThanks for signing up for Root. Confirm your email address by opening this link:\n\n${url}\n\nThe link works for 24 hours. If you didn't create a Root account, you can ignore this email.`,
    html: `<p>${escapeHtml(greeting)}</p><p>Thanks for signing up for Root. Confirm your email address by opening this link:</p><p><a href="${escapeHtml(url)}">Verify email address</a></p><p>The link works for 24 hours. If you didn't create a Root account, you can ignore this email.</p>`,
  };
}

/** Verification email sent to the new email address when changing account email. */
export function changeEmailVerificationMail(
  to: string,
  currentEmail: string,
  name: string,
  url: string,
): Mail {
  const greeting = name.trim() ? `Hi ${name.trim()},` : 'Hi,';
  return {
    to,
    subject: 'Confirm your new Root sign-in email',
    text: `${greeting}\n\nYou requested to change your Root account email from ${currentEmail} to ${to}. Confirm this new address by opening this link:\n\n${url}\n\nThe link works for 24 hours. If you didn't request this change, you can ignore this email.`,
    html: `<p>${escapeHtml(greeting)}</p><p>You requested to change your Root account email from <strong>${escapeHtml(currentEmail)}</strong> to <strong>${escapeHtml(to)}</strong>.</p><p><a href="${escapeHtml(url)}">Confirm new email address</a></p><p>The link works for 24 hours. If you didn't request this change, you can ignore this email.</p>`,
  };
}

/** Security notification sent to the existing/old email address when an email change is requested. */
export function emailChangeNotificationMail(
  oldEmail: string,
  name: string,
  newEmail: string,
): Mail {
  const greeting = name.trim() ? `Hi ${name.trim()},` : 'Hi,';
  return {
    to: oldEmail,
    subject: 'Security alert: Email change requested for your Root account',
    text: `${greeting}\n\nA request was made to change the sign-in email for your Root account to ${newEmail}.\n\nIf you made this request, please verify the new address via the confirmation link sent to ${newEmail}.\n\nIf you did NOT request this change, please sign in immediately and update your password to secure your account.`,
    html: `<p>${escapeHtml(greeting)}</p><p>A request was made to change the sign-in email for your Root account to <strong>${escapeHtml(newEmail)}</strong>.</p><p>If you made this request, please verify the new address via the confirmation link sent to that address.</p><p><strong>If you did NOT request this change</strong>, please sign in immediately and update your password to secure your account.</p>`,
  };
}

