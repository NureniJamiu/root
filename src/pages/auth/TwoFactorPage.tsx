import React, { useRef, useState } from 'react';
import { useRouter } from '../../routing';
import { useAuth } from '../../auth';
import { authClient } from '../../lib/auth-client';
import { AuthLayout } from './AuthLayout';
import { Button } from '../../ui';

type ChallengeMode = 'totp' | 'backup';

/**
 * Second step of signing in when the account has two-factor authentication on.
 * Better Auth holds a short-lived challenge cookie from the password step; the
 * session is only issued once a TOTP code or a backup code checks out.
 */
export function TwoFactorPage(): JSX.Element {
  const { navigate } = useRouter();
  const { refresh } = useAuth();
  const [mode, setMode] = useState<ChallengeMode>('totp');
  const [code, setCode] = useState('');
  const [trustDevice, setTrustDevice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Blocks a second submit (a double click or Enter) before the button re-renders as disabled.
  const submitting = useRef(false);

  const next = new URLSearchParams(window.location.search).get('next');
  const destination = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
  const nextQuery = `?next=${encodeURIComponent(destination)}`;

  const switchMode = (nextMode: ChallengeMode): void => {
    setMode(nextMode);
    setCode('');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const clean = code.replace(/\s+/g, '');
    if (!clean) {
      setError(mode === 'totp' ? 'Enter the 6-digit code from your authenticator app.' : 'Enter one of your backup codes.');
      return;
    }
    if (mode === 'totp' && !/^\d{6}$/.test(clean)) {
      setError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    submitting.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const { error: verifyError } =
        mode === 'totp'
          ? await authClient.twoFactor.verifyTotp({ code: clean, trustDevice })
          : await authClient.twoFactor.verifyBackupCode({ code: clean });
      if (verifyError) {
        setError(verifyError.message ?? 'That code could not be verified. Try again.');
        submitting.current = false;
        setIsSubmitting(false);
        return;
      }
      await refresh();
      // The session exists now; the router takes over so the destination's
      // guard sees the refreshed account.
      navigate(destination);
      submitting.current = false;
      setIsSubmitting(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That code could not be verified. Try again.');
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Two-factor verification"
      subtitle="Confirm it's you with your authenticator app or a backup code."
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4" data-testid="two-factor-form">
        {mode === 'totp' ? (
          <div>
            <label className="block text-[12px] font-sans font-medium text-muted mb-1.5">
              Authentication code
            </label>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="000000"
              maxLength={6}
              aria-label="Authentication code"
              className="w-full text-sm tracking-[0.25em] bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
              data-testid="two-factor-code"
            />
            <p className="m-0 mt-1.5 text-[12px] font-sans text-muted">
              Open your authenticator app and enter the current 6-digit code.
            </p>
          </div>
        ) : (
          <div>
            <label className="block text-[12px] font-sans font-medium text-muted mb-1.5">
              Backup code
            </label>
            <input
              type="text"
              autoComplete="off"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="ABCDE-FGHIJ"
              aria-label="Backup code"
              className="w-full text-sm bg-panel text-ink placeholder:text-faint border border-rule-2 px-3 py-2 rounded-[6px] focus:border-ink-strong outline-none font-sans"
              data-testid="two-factor-backup-code"
            />
            <p className="m-0 mt-1.5 text-[12px] font-sans text-muted">
              Each backup code works once. Enter one of the codes you saved when you set up two-factor authentication.
            </p>
          </div>
        )}

        {mode === 'totp' && (
          <label className="flex items-start gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
              className="mt-0.5 accent-current"
              data-testid="two-factor-trust-device"
            />
            <span className="font-sans text-[12.5px] leading-[18px] text-ink-read">
              Trust this device for 30 days
              <span className="block text-[11.5px] text-muted">Skip the code on this browser until then.</span>
            </span>
          </label>
        )}

        {error && (
          <p className="m-0 text-[12px] text-danger font-sans" role="alert" data-testid="two-factor-error">
            {error}
          </p>
        )}

        <Button
          type="submit"
          variant="primary"
          size="md"
          loading={isSubmitting}
          className="mt-1 w-full"
          data-testid="two-factor-submit"
        >
          Verify
        </Button>

        <div className="flex flex-col gap-2 pt-2 border-t border-sunken text-center">
          {mode === 'totp' ? (
            <button
              type="button"
              onClick={() => switchMode('backup')}
              className="text-[12.5px] font-sans font-medium text-topic hover:underline cursor-pointer bg-transparent border-0 p-0"
              data-testid="two-factor-use-backup"
            >
              Use a backup code instead
            </button>
          ) : (
            <button
              type="button"
              onClick={() => switchMode('totp')}
              className="text-[12.5px] font-sans font-medium text-topic hover:underline cursor-pointer bg-transparent border-0 p-0"
              data-testid="two-factor-use-app"
            >
              Use your authenticator app instead
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/auth/login${nextQuery}`)}
            className="text-[12.5px] font-sans text-muted hover:text-ink-strong transition-colors cursor-pointer bg-transparent border-0 p-0"
            data-testid="two-factor-back-to-login"
          >
            Back to sign in
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
