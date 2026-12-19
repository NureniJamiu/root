import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SecurityPanel } from '../SecurityPanel';

const mocks = vi.hoisted(() => ({
  enable: vi.fn(),
  verifyTotp: vi.fn(),
  generateBackupCodes: vi.fn(),
  disable: vi.fn(),
  refresh: vi.fn(),
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Lovelace', twoFactorEnabled: false },
}));

vi.mock('../../../auth', () => ({
  useAuth: () => ({ user: mocks.user, refresh: mocks.refresh }),
}));

vi.mock('../../../lib/auth-client', () => ({
  authClient: {
    twoFactor: {
      enable: mocks.enable,
      verifyTotp: mocks.verifyTotp,
      generateBackupCodes: mocks.generateBackupCodes,
      disable: mocks.disable,
    },
  },
}));

const TOTP_URI =
  'otpauth://totp/Root:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Root';
const CODES = ['ABCDE-12345', 'FGHIJ-67890', 'KLMNO-24680'];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = { id: 'u1', email: 'ada@example.com', name: 'Ada Lovelace', twoFactorEnabled: false };
  mocks.refresh.mockResolvedValue(undefined);
  mocks.enable.mockResolvedValue({
    data: { method: 'totp', totpURI: TOTP_URI, backupCodes: CODES },
    error: null,
  });
  mocks.verifyTotp.mockResolvedValue({ data: {}, error: null });
  mocks.generateBackupCodes.mockResolvedValue({ data: { backupCodes: ['NEWAA-11111', 'NEWBB-22222'] }, error: null });
  mocks.disable.mockResolvedValue({ data: { status: true }, error: null });
});

describe('SecurityPanel', () => {
  it('shows MFA as off with a recommendation and starts the setup wizard with a password', async () => {
    render(<SecurityPanel />);

    expect(screen.getByTestId('mfa-status')).toHaveTextContent('Off');
    expect(screen.getByTestId('mfa-recommendation')).toHaveTextContent('Recommended');
    expect(screen.queryByTestId('mfa-enabled')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('mfa-enable-open'));
    fireEvent.click(screen.getByTestId('mfa-enable-submit'));
    expect(screen.getByTestId('mfa-enable-error')).toHaveTextContent('Enter your password to continue.');
    expect(mocks.enable).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('mfa-enable-password'), { target: { value: 'wrongpass' } });
    mocks.enable.mockResolvedValueOnce({ data: null, error: { message: 'Invalid password' } });
    fireEvent.click(screen.getByTestId('mfa-enable-submit'));
    expect(await screen.findByTestId('mfa-enable-error')).toHaveTextContent('Invalid password');

    fireEvent.change(screen.getByTestId('mfa-enable-password'), { target: { value: 'correct-password' } });
    fireEvent.click(screen.getByTestId('mfa-enable-submit'));

    expect(await screen.findByTestId('mfa-setup')).toBeInTheDocument();
    expect(mocks.enable).toHaveBeenLastCalledWith({ password: 'correct-password' });
    expect(screen.getByTestId('mfa-secret')).toHaveTextContent('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
    expect(screen.getByTestId('mfa-qr').querySelector('svg')).not.toBeNull();
    expect(screen.getAllByTestId('mfa-backup-code').map((el) => el.textContent)).toEqual(CODES);

    // Can't finish until the backup codes are acknowledged.
    expect(screen.getByTestId('mfa-verify-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('mfa-codes-saved'));
    expect(screen.getByTestId('mfa-verify-submit')).toBeEnabled();

    fireEvent.change(screen.getByTestId('mfa-verify-code'), { target: { value: '12345' } });
    fireEvent.click(screen.getByTestId('mfa-verify-submit'));
    expect(screen.getByTestId('mfa-verify-error')).toHaveTextContent('Enter the 6-digit code');
    expect(mocks.verifyTotp).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('mfa-verify-code'), { target: { value: '123 456' } });
    mocks.verifyTotp.mockResolvedValueOnce({ data: null, error: { message: 'Invalid code' } });
    fireEvent.click(screen.getByTestId('mfa-verify-submit'));
    expect(await screen.findByTestId('mfa-verify-error')).toHaveTextContent('Invalid code');

    mocks.refresh.mockImplementationOnce(async () => {
      mocks.user = { ...mocks.user, twoFactorEnabled: true };
    });
    fireEvent.change(screen.getByTestId('mfa-verify-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('mfa-verify-submit'));

    await waitFor(() => expect(screen.getByTestId('mfa-status')).toHaveTextContent('On'));
    expect(mocks.verifyTotp).toHaveBeenLastCalledWith({ code: '123456' });
    expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.getByTestId('mfa-status-message')).toHaveTextContent('Two-factor authentication is on.');
    expect(screen.getByTestId('mfa-enabled')).toBeInTheDocument();
  });

  it('lets an enabled account regenerate backup codes after confirming its password', async () => {
    mocks.user = { ...mocks.user, twoFactorEnabled: true };
    render(<SecurityPanel />);

    expect(screen.getByTestId('mfa-status')).toHaveTextContent('On');
    fireEvent.click(screen.getByTestId('mfa-regenerate-open'));
    fireEvent.change(screen.getByTestId('mfa-regenerate-password'), { target: { value: 'bad' } });
    mocks.generateBackupCodes.mockResolvedValueOnce({ data: null, error: { message: 'Invalid password' } });
    fireEvent.click(screen.getByTestId('mfa-regenerate-submit'));
    expect(await screen.findByTestId('mfa-regenerate-error')).toHaveTextContent('Invalid password');

    fireEvent.change(screen.getByTestId('mfa-regenerate-password'), { target: { value: 'good-password' } });
    fireEvent.click(screen.getByTestId('mfa-regenerate-submit'));
    await waitFor(() => expect(screen.getByTestId('mfa-shown-codes')).toBeInTheDocument());
    expect(screen.getAllByTestId('mfa-backup-code').map((el) => el.textContent)).toEqual([
      'NEWAA-11111',
      'NEWBB-22222',
    ]);

    fireEvent.click(screen.getByTestId('mfa-codes-done'));
    expect(screen.queryByTestId('mfa-shown-codes')).not.toBeInTheDocument();
    expect(screen.getByTestId('mfa-regenerate-open')).toBeInTheDocument();
  });

  it('turns MFA off after confirming the password and reports failures', async () => {
    mocks.user = { ...mocks.user, twoFactorEnabled: true };
    render(<SecurityPanel />);

    fireEvent.click(screen.getByTestId('mfa-disable-open'));
    fireEvent.click(screen.getByTestId('mfa-disable-submit'));
    expect(screen.getByTestId('mfa-disable-error')).toHaveTextContent('Enter your password to continue.');

    fireEvent.change(screen.getByTestId('mfa-disable-password'), { target: { value: 'wrong' } });
    mocks.disable.mockResolvedValueOnce({ data: null, error: { message: 'Invalid password' } });
    fireEvent.click(screen.getByTestId('mfa-disable-submit'));
    expect(await screen.findByTestId('mfa-disable-error')).toHaveTextContent('Invalid password');

    mocks.refresh.mockImplementationOnce(async () => {
      mocks.user = { ...mocks.user, twoFactorEnabled: false };
    });
    fireEvent.change(screen.getByTestId('mfa-disable-password'), { target: { value: 'good-password' } });
    fireEvent.click(screen.getByTestId('mfa-disable-submit'));

    await waitFor(() => expect(screen.getByTestId('mfa-status')).toHaveTextContent('Off'));
    expect(mocks.disable).toHaveBeenLastCalledWith({ password: 'good-password' });
    expect(screen.getByTestId('mfa-status-message')).toHaveTextContent('Two-factor authentication is off.');
    expect(screen.getByTestId('mfa-enable-open')).toBeInTheDocument();
  });
});
