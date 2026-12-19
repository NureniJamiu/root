import { useState } from 'react';
import type { FormEvent } from 'react';
import { renderSVG } from 'uqr';

import { useAuth } from '../../auth';
import { authClient } from '../../lib/auth-client';
import { Button } from '../../ui/Button';
import { FIELD_CLASS, LABEL_CLASS, StatusLine, messageFrom } from './accountUi';
import type { Status } from './accountUi';

interface Setup {
  readonly totpURI: string;
  readonly backupCodes: readonly string[];
}

/** Pull the Base32 setup key out of an `otpauth://` URI for manual entry. */
export function totpSecretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? '';
  } catch {
    return '';
  }
}

function backupCodesText(codes: readonly string[]): string {
  return `Root backup codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function downloadText(fileName: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

const BADGE_CLASS = 'shrink-0 inline-flex items-center rounded-full px-2 py-0.5 font-sans text-[11px] font-medium';

/** One-time codes panel: copy/download and a confirmation that they were saved. */
function BackupCodes({
  codes,
  onDone,
  doneLabel,
}: {
  readonly codes: readonly string[];
  readonly onDone?: () => void;
  readonly doneLabel?: string;
}): JSX.Element {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [downloaded, setDownloaded] = useState(false);

  const copy = async (): Promise<void> => {
    const ok = await copyToClipboard(codes.join('\n'));
    setCopied(ok ? 'copied' : 'failed');
  };

  const download = (): void => {
    try {
      downloadText('root-backup-codes.txt', backupCodesText(codes));
      setDownloaded(true);
    } catch {
      /* download is best-effort */
    }
  };

  return (
    <div className="flex flex-col gap-2.5" data-testid="mfa-shown-codes">
      <ul
        className="m-0 p-3 list-none grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-[6px] border border-rule bg-sunken font-mono text-[12.5px] text-ink-strong"
        aria-label="Backup codes"
      >
        {codes.map((code) => (
          <li key={code} data-testid="mfa-backup-code">
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => void copy()} data-testid="mfa-codes-copy">
          {copied === 'copied' ? 'Copied' : 'Copy codes'}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={download} data-testid="mfa-codes-download">
          {downloaded ? 'Downloaded' : 'Download .txt'}
        </Button>
        {copied === 'failed' && (
          <span className="font-sans text-[11.5px] text-muted" role="status">
            Couldn’t copy automatically — select the codes and copy them.
          </span>
        )}
        {onDone && (
          <Button type="button" size="sm" variant="primary" onClick={onDone} data-testid="mfa-codes-done">
            {doneLabel ?? 'Done'}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Settings → Security: switch TOTP two-factor authentication on or off, manage
 * backup codes. Setup is a two-step flow — enable creates an unverified secret
 * and codes, and the account is protected only once a code from the app checks
 * out. A password is required for every change.
 */
export function SecurityPanel(): JSX.Element {
  const { user, refresh } = useAuth();
  const enabled = Boolean(user?.twoFactorEnabled);

  const [status, setStatus] = useState<Status | null>(null);

  // Enable flow
  const [enableOpen, setEnableOpen] = useState(false);
  const [enablePassword, setEnablePassword] = useState('');
  const [enableBusy, setEnableBusy] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codesAcknowledged, setCodesAcknowledged] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Regenerate backup codes
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [regenBusy, setRegenBusy] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [freshCodes, setFreshCodes] = useState<readonly string[] | null>(null);

  // Disable flow
  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableBusy, setDisableBusy] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);

  const resetEnable = (): void => {
    setEnableOpen(false);
    setEnablePassword('');
    setEnableError(null);
    setSetup(null);
    setCodesAcknowledged(false);
    setVerifyCode('');
    setVerifyError(null);
  };

  const handleEnableStart = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!enablePassword) {
      setEnableError('Enter your password to continue.');
      return;
    }
    setEnableBusy(true);
    setEnableError(null);
    try {
      const { data, error } = await authClient.twoFactor.enable({ password: enablePassword });
      if (error) throw error;
      if (!data || data.method !== 'totp') throw new Error('Authenticator app setup is not available.');
      setSetup({ totpURI: data.totpURI, backupCodes: data.backupCodes ?? [] });
      setEnablePassword('');
      setVerifyCode('');
      setCodesAcknowledged(false);
    } catch (err) {
      setEnableError(messageFrom(err, 'Could not start two-factor setup. Try again.'));
    } finally {
      setEnableBusy(false);
    }
  };

  const handleVerify = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const clean = verifyCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(clean)) {
      setVerifyError('Enter the 6-digit code from your authenticator app.');
      return;
    }
    setVerifyBusy(true);
    setVerifyError(null);
    try {
      const { error } = await authClient.twoFactor.verifyTotp({ code: clean });
      if (error) throw error;
      await refresh();
      resetEnable();
      setStatus({ kind: 'ok', text: 'Two-factor authentication is on.' });
    } catch (err) {
      setVerifyError(messageFrom(err, 'That code could not be verified. Try again.'));
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleRegenerate = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!regenPassword) {
      setRegenError('Enter your password to continue.');
      return;
    }
    setRegenBusy(true);
    setRegenError(null);
    try {
      const { data, error } = await authClient.twoFactor.generateBackupCodes({ password: regenPassword });
      if (error) throw error;
      setFreshCodes(data?.backupCodes ?? []);
      setRegenPassword('');
      setRegenOpen(false);
      setCodesAcknowledged(false);
      setStatus({ kind: 'ok', text: 'New backup codes generated. The old codes no longer work.' });
    } catch (err) {
      setRegenError(messageFrom(err, 'Could not generate new backup codes. Try again.'));
    } finally {
      setRegenBusy(false);
    }
  };

  const handleDisable = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!disablePassword) {
      setDisableError('Enter your password to continue.');
      return;
    }
    setDisableBusy(true);
    setDisableError(null);
    try {
      const { error } = await authClient.twoFactor.disable({ password: disablePassword });
      if (error) throw error;
      await refresh();
      setDisableOpen(false);
      setDisablePassword('');
      setFreshCodes(null);
      setStatus({ kind: 'ok', text: 'Two-factor authentication is off.' });
    } catch (err) {
      setDisableError(messageFrom(err, 'Could not turn off two-factor authentication. Try again.'));
    } finally {
      setDisableBusy(false);
    }
  };

  const secret = setup ? totpSecretFromUri(setup.totpURI) : '';
  const qrSvg = setup
    ? renderSVG(setup.totpURI, { ecc: 'M', border: 2, pixelSize: 6, whiteColor: '#ffffff', blackColor: '#1b1c1c' })
    : '';

  return (
    <div className="flex flex-col gap-6" data-testid="security-panel">
      <section
        className="rounded-[8px] border border-rule bg-panel p-5 flex flex-col gap-4"
        aria-labelledby="mfa-heading"
        data-testid="mfa-card"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="mfa-heading" className="m-0 font-sans text-[14px] font-medium text-ink-strong">
              Two-factor authentication
            </h2>
            <p className="m-0 mt-1 font-sans text-[12.5px] leading-[18px] text-muted">
              Add a second step at sign-in using an authenticator app (TOTP). Optional, but recommended.
            </p>
          </div>
          <span
            className={`${BADGE_CLASS} ${enabled ? 'bg-accent/10 text-accent' : 'bg-sunken text-muted'}`}
            data-testid="mfa-status"
          >
            {enabled ? 'On' : 'Off'}
          </span>
        </div>

        <StatusLine status={status} testId="mfa-status-message" />

        {!enabled && !setup && !enableOpen && (
          <>
            <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read" data-testid="mfa-recommendation">
              <span className="font-medium text-ink-strong">Recommended.</span> Without it, anyone with your password
              can sign in. With it, they also need a code from your phone.
            </p>
            <div>
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={() => {
                  setStatus(null);
                  setEnableOpen(true);
                }}
                data-testid="mfa-enable-open"
              >
                Set up authenticator app
              </Button>
            </div>
          </>
        )}

        {!enabled && enableOpen && !setup && (
          <form onSubmit={(e) => void handleEnableStart(e)} className="flex flex-col gap-3" data-testid="mfa-enable-form">
            <div>
              <label htmlFor="mfa-enable-password" className={LABEL_CLASS}>
                Confirm your password
              </label>
              <input
                id="mfa-enable-password"
                type="password"
                autoComplete="current-password"
                value={enablePassword}
                onChange={(e) => setEnablePassword(e.target.value)}
                className={FIELD_CLASS}
                data-testid="mfa-enable-password"
              />
              <p className="m-0 mt-1.5 font-sans text-[11.5px] text-muted">
                We ask for your password before changing sign-in security.
              </p>
            </div>
            {enableError && (
              <p className="m-0 font-sans text-[12.5px] text-danger" role="alert" data-testid="mfa-enable-error">
                {enableError}
              </p>
            )}
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" variant="primary" loading={enableBusy} data-testid="mfa-enable-submit">
                Continue
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={resetEnable} data-testid="mfa-enable-cancel">
                Cancel
              </Button>
            </div>
          </form>
        )}

        {!enabled && setup && (
          <div className="flex flex-col gap-5" data-testid="mfa-setup">
            <div className="flex flex-col gap-3">
              <h3 className="m-0 font-sans text-[13px] font-medium text-ink-strong">1. Scan with your authenticator app</h3>
              <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read">
                Use Google Authenticator, 1Password, Authy or any TOTP app. If you can’t scan, enter the setup key
                manually.
              </p>
              <div className="flex flex-wrap items-start gap-4">
                <div
                  className="w-[188px] h-[188px] p-2 rounded-[8px] border border-rule bg-white shrink-0 [&>svg]:w-full [&>svg]:h-full"
                  aria-label="Authenticator setup QR code"
                  role="img"
                  data-testid="mfa-qr"
                  dangerouslySetInnerHTML={{ __html: qrSvg }}
                />
                <div className="flex flex-col gap-2 min-w-0 flex-1">
                  <span className={LABEL_CLASS}>Setup key</span>
                  <code
                    className="block break-all rounded-[6px] border border-rule bg-sunken px-3 py-2 font-mono text-[12px] text-ink-strong"
                    data-testid="mfa-secret"
                  >
                    {secret || setup.totpURI}
                  </code>
                  {secret && (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void copyToClipboard(secret)}
                        data-testid="mfa-copy-secret"
                      >
                        Copy key
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5">
              <h3 className="m-0 font-sans text-[13px] font-medium text-ink-strong">2. Save your backup codes</h3>
              <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read">
                Each code works once if you lose your authenticator. They are shown only now, so keep them somewhere
                safe.
              </p>
              <BackupCodes codes={setup.backupCodes} />
              <label className="flex items-start gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={codesAcknowledged}
                  onChange={(e) => setCodesAcknowledged(e.target.checked)}
                  className="mt-0.5"
                  data-testid="mfa-codes-saved"
                />
                <span className="font-sans text-[12.5px] leading-[18px] text-ink-read">
                  I’ve saved these backup codes somewhere safe.
                </span>
              </label>
            </div>

            <form onSubmit={(e) => void handleVerify(e)} className="flex flex-col gap-3" data-testid="mfa-verify-form">
              <div>
                <h3 className="m-0 font-sans text-[13px] font-medium text-ink-strong">3. Enter a code to confirm</h3>
                <p className="m-0 mt-1 font-sans text-[12.5px] leading-[18px] text-ink-read">
                  Type the 6-digit code your app shows for Root.
                </p>
              </div>
              <div className="max-w-[200px]">
                <label htmlFor="mfa-verify-code" className={LABEL_CLASS}>
                  Authentication code
                </label>
                <input
                  id="mfa-verify-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder="000000"
                  className={`${FIELD_CLASS} tracking-[0.2em]`}
                  data-testid="mfa-verify-code"
                />
              </div>
              {verifyError && (
                <p className="m-0 font-sans text-[12.5px] text-danger" role="alert" data-testid="mfa-verify-error">
                  {verifyError}
                </p>
              )}
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  loading={verifyBusy}
                  disabled={!codesAcknowledged}
                  data-testid="mfa-verify-submit"
                >
                  Turn on two-factor authentication
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={resetEnable} data-testid="mfa-setup-cancel">
                  Cancel
                </Button>
              </div>
              {!codesAcknowledged && (
                <p className="m-0 font-sans text-[11.5px] text-muted">
                  Tick the box above once your backup codes are saved.
                </p>
              )}
            </form>
          </div>
        )}

        {enabled && (
          <div className="flex flex-col gap-4" data-testid="mfa-enabled">
            <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read">
              Signing in asks for a 6-digit code from your authenticator app. If you lose your device, use one of your
              backup codes instead.
            </p>

            {freshCodes && (
              <div className="flex flex-col gap-2.5">
                <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read">
                  Save these new backup codes now — they won’t be shown again.
                </p>
                <BackupCodes
                  codes={freshCodes}
                  onDone={() => {
                    setFreshCodes(null);
                    setCodesAcknowledged(false);
                  }}
                />
              </div>
            )}

            {regenOpen && !freshCodes && (
              <form onSubmit={(e) => void handleRegenerate(e)} className="flex flex-col gap-3" data-testid="mfa-regenerate-form">
                <div>
                  <label htmlFor="mfa-regenerate-password" className={LABEL_CLASS}>
                    Confirm your password
                  </label>
                  <input
                    id="mfa-regenerate-password"
                    type="password"
                    autoComplete="current-password"
                    value={regenPassword}
                    onChange={(e) => setRegenPassword(e.target.value)}
                    className={FIELD_CLASS}
                    data-testid="mfa-regenerate-password"
                  />
                </div>
                {regenError && (
                  <p className="m-0 font-sans text-[12.5px] text-danger" role="alert" data-testid="mfa-regenerate-error">
                    {regenError}
                  </p>
                )}
                <div className="flex items-center gap-2">
                  <Button type="submit" size="sm" variant="primary" loading={regenBusy} data-testid="mfa-regenerate-submit">
                    Generate new codes
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setRegenOpen(false);
                      setRegenPassword('');
                      setRegenError(null);
                    }}
                    data-testid="mfa-regenerate-cancel"
                  >
                    Cancel
                  </Button>
                </div>
                <p className="m-0 font-sans text-[11.5px] text-muted">
                  Generating new codes stops your old backup codes from working.
                </p>
              </form>
            )}

            {!regenOpen && !freshCodes && !disableOpen && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setStatus(null);
                    setRegenOpen(true);
                    setRegenPassword('');
                    setRegenError(null);
                  }}
                  data-testid="mfa-regenerate-open"
                >
                  Regenerate backup codes
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-danger hover:bg-danger-soft"
                  onClick={() => {
                    setStatus(null);
                    setDisableOpen(true);
                    setDisablePassword('');
                    setDisableError(null);
                  }}
                  data-testid="mfa-disable-open"
                >
                  Turn off two-factor authentication
                </Button>
              </div>
            )}

            {disableOpen && (
              <form
                onSubmit={(e) => void handleDisable(e)}
                className="flex flex-col gap-3 rounded-[6px] border border-rule bg-sunken/60 p-3.5"
                data-testid="mfa-disable-form"
              >
                <p className="m-0 font-sans text-[12.5px] leading-[18px] text-ink-read">
                  Turning off two-factor removes the extra sign-in step and invalidates your backup codes.
                </p>
                <div>
                  <label htmlFor="mfa-disable-password" className={LABEL_CLASS}>
                    Confirm your password
                  </label>
                  <input
                    id="mfa-disable-password"
                    type="password"
                    autoComplete="current-password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className={FIELD_CLASS}
                    data-testid="mfa-disable-password"
                  />
                </div>
                {disableError && (
                  <p className="m-0 font-sans text-[12.5px] text-danger" role="alert" data-testid="mfa-disable-error">
                    {disableError}
                  </p>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    className="bg-danger hover:bg-danger-strong"
                    loading={disableBusy}
                    data-testid="mfa-disable-submit"
                  >
                    Turn off two-factor
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDisableOpen(false);
                      setDisablePassword('');
                      setDisableError(null);
                    }}
                    data-testid="mfa-disable-cancel"
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
