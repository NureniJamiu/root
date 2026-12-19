import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { AuthGuard, useAuth } from '../../auth';
import { authClient } from '../../lib/auth-client';
import { initialsFor } from '../../lib/user';
import { Button } from '../../ui/Button';
import { AccountLayout } from './AccountLayout';

function messageFrom(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

interface Status {
  readonly kind: 'ok' | 'error';
  readonly text: string;
}

function StatusLine({ status, testId }: { readonly status: Status | null; readonly testId: string }): JSX.Element | null {
  if (!status) return null;
  return (
    <p
      className={`m-0 font-sans text-[12.5px] ${status.kind === 'ok' ? 'text-accent' : 'text-question'}`}
      role={status.kind === 'error' ? 'alert' : 'status'}
      data-testid={testId}
    >
      {status.text}
    </p>
  );
}

function SectionCard({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}): JSX.Element {
  return (
    <section className="rounded-[8px] border border-rule bg-panel p-5 flex flex-col gap-4">
      <div>
        <h2 className="m-0 font-sans text-[14px] font-medium text-ink-strong">{title}</h2>
        {description && <p className="m-0 mt-1 font-sans text-[12.5px] leading-[18px] text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

const FIELD_CLASS =
  'w-full h-9 px-3 rounded-[6px] border border-rule bg-paper font-sans text-[13px] text-ink-strong placeholder:text-faint focus:outline-none focus:border-accent';
const LABEL_CLASS = 'block font-sans text-[12px] font-medium text-muted mb-1.5';

function ProfileContent(): JSX.Element {
  const { user, refresh } = useAuth();
  const email = user?.email ?? '';

  const [nameDraft, setNameDraft] = useState(user?.name ?? '');
  const [nameBusy, setNameBusy] = useState(false);
  const [nameStatus, setNameStatus] = useState<Status | null>(null);

  const [emailDraft, setEmailDraft] = useState(email);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailStatus, setEmailStatus] = useState<Status | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordStatus, setPasswordStatus] = useState<Status | null>(null);

  const initials = initialsFor({ name: nameDraft.trim() || undefined, email });

  const handleNameSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const clean = nameDraft.trim();
    if (!clean) {
      setNameStatus({ kind: 'error', text: 'Enter a name to show on your projects.' });
      return;
    }
    setNameBusy(true);
    setNameStatus(null);
    try {
      const { error } = await authClient.updateUser({ name: clean });
      if (error) throw error;
      await refresh();
      setNameDraft(clean);
      setNameStatus({ kind: 'ok', text: 'Display name saved.' });
    } catch (err) {
      setNameStatus({ kind: 'error', text: messageFrom(err, 'The name could not be saved. Try again.') });
    } finally {
      setNameBusy(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const clean = emailDraft.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setEmailStatus({ kind: 'error', text: 'Enter a valid email address.' });
      return;
    }
    if (clean === email.toLowerCase()) {
      setEmailStatus({ kind: 'ok', text: 'That is already your sign-in email.' });
      return;
    }
    setEmailBusy(true);
    setEmailStatus(null);
    try {
      const { error } = await authClient.changeEmail({ newEmail: clean });
      if (error) throw error;
      await refresh();
      setEmailDraft(clean);
      setEmailStatus({ kind: 'ok', text: 'Sign-in email updated.' });
    } catch (err) {
      setEmailStatus({ kind: 'error', text: messageFrom(err, 'The email could not be changed. Try again.') });
    } finally {
      setEmailBusy(false);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setPasswordStatus({ kind: 'error', text: 'Use at least 8 characters for the new password.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordStatus({ kind: 'error', text: 'The new passwords do not match.' });
      return;
    }
    if (!currentPassword) {
      setPasswordStatus({ kind: 'error', text: 'Enter your current password.' });
      return;
    }
    setPasswordBusy(true);
    setPasswordStatus(null);
    try {
      const { error } = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (error) throw error;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordStatus({ kind: 'ok', text: 'Password updated. Other devices were signed out.' });
    } catch (err) {
      setPasswordStatus({ kind: 'error', text: messageFrom(err, 'The password could not be changed. Try again.') });
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <AccountLayout
      title="Profile"
      lede="Your name, sign-in email and password."
      activePage="profile"
    >
      <div className="flex flex-col gap-4" data-testid="profile-page">
        <SectionCard title="Display name" description="This is how you appear on projects you own or collaborate on.">
          <div className="flex items-center gap-3">
            <span
              className="w-11 h-11 rounded-full bg-accent text-on-accent flex items-center justify-center shrink-0 font-sans text-[14px] font-semibold"
              aria-hidden="true"
              data-testid="profile-avatar"
            >
              {initials}
            </span>
            <span className="font-sans text-[12.5px] text-muted">
              Your avatar shows your initials, updated as you type.
            </span>
          </div>
          <form onSubmit={(e) => void handleNameSubmit(e)} className="flex flex-col gap-3">
            <div>
              <label htmlFor="profile-name" className={LABEL_CLASS}>
                Display name
              </label>
              <input
                id="profile-name"
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                maxLength={80}
                placeholder="Your name"
                className={FIELD_CLASS}
                data-testid="profile-name-input"
              />
            </div>
            <StatusLine status={nameStatus} testId="profile-name-status" />
            <div>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                loading={nameBusy}
                data-testid="profile-save-name"
              >
                Save name
              </Button>
            </div>
          </form>
        </SectionCard>

        <SectionCard title="Sign-in email" description="You use this email to sign in and receive project invitations.">
          <form onSubmit={(e) => void handleEmailSubmit(e)} noValidate className="flex flex-col gap-3">
            <div>
              <label htmlFor="profile-email" className={LABEL_CLASS}>
                Email address
              </label>
              <input
                id="profile-email"
                type="email"
                value={emailDraft}
                onChange={(e) => setEmailDraft(e.target.value)}
                autoComplete="email"
                className={FIELD_CLASS}
                data-testid="profile-email"
              />
            </div>
            <StatusLine status={emailStatus} testId="profile-email-status" />
            <div>
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                loading={emailBusy}
                disabled={emailDraft.trim().toLowerCase() === email.toLowerCase()}
                data-testid="profile-save-email"
              >
                Save email
              </Button>
            </div>
          </form>
        </SectionCard>

        <SectionCard
          title="Password & security"
          description="Choose a new password. Changing it signs you out on your other devices."
        >
          <form onSubmit={(e) => void handlePasswordSubmit(e)} className="flex flex-col gap-3">
            <div>
              <label htmlFor="profile-current-password" className={LABEL_CLASS}>
                Current password
              </label>
              <input
                id="profile-current-password"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                className={FIELD_CLASS}
                data-testid="profile-current-password"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="profile-new-password" className={LABEL_CLASS}>
                  New password
                </label>
                <input
                  id="profile-new-password"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  className={FIELD_CLASS}
                  data-testid="profile-new-password"
                />
              </div>
              <div>
                <label htmlFor="profile-confirm-password" className={LABEL_CLASS}>
                  Confirm new password
                </label>
                <input
                  id="profile-confirm-password"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  className={FIELD_CLASS}
                  data-testid="profile-confirm-password"
                />
              </div>
            </div>
            <StatusLine status={passwordStatus} testId="profile-password-status" />
            <div>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                loading={passwordBusy}
                data-testid="profile-save-password"
              >
                Update password
              </Button>
            </div>
          </form>
        </SectionCard>
      </div>
    </AccountLayout>
  );
}

/** Signed-in profile: display name, avatar initials, email and password. */
export function ProfilePage(): JSX.Element {
  return (
    <AuthGuard>
      <ProfileContent />
    </AuthGuard>
  );
}
