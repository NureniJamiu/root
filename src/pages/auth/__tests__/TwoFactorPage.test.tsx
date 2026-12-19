import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TwoFactorPage } from '../TwoFactorPage';

const mocks = vi.hoisted(() => ({
  verifyTotp: vi.fn(),
  verifyBackupCode: vi.fn(),
  refresh: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('../../../lib/auth-client', () => ({
  authClient: {
    twoFactor: {
      verifyTotp: mocks.verifyTotp,
      verifyBackupCode: mocks.verifyBackupCode,
    },
  },
}));

vi.mock('../../../auth', () => ({
  useAuth: () => ({ refresh: mocks.refresh }),
}));

vi.mock('../../../routing', () => ({
  useRouter: () => ({ navigate: mocks.navigate, pathname: '/auth/two-factor' }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, '', '/auth/two-factor');
  mocks.verifyTotp.mockResolvedValue({ data: {}, error: null });
  mocks.verifyBackupCode.mockResolvedValue({ data: {}, error: null });
  mocks.refresh.mockResolvedValue(undefined);
});

describe('TwoFactorPage', () => {
  it('validates and verifies a TOTP code, then continues to the destination', async () => {
    window.history.pushState({}, '', '/auth/two-factor?next=%2Fsettings');
    render(<TwoFactorPage />);

    expect(screen.getByRole('heading', { name: /Two-factor verification/i })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('two-factor-submit'));
    expect(screen.getByTestId('two-factor-error')).toHaveTextContent('Enter the 6-digit code');

    fireEvent.change(screen.getByTestId('two-factor-code'), { target: { value: '12ab' } });
    fireEvent.click(screen.getByTestId('two-factor-submit'));
    expect(screen.getByTestId('two-factor-error')).toHaveTextContent('Enter the 6-digit code');
    expect(mocks.verifyTotp).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('two-factor-code'), { target: { value: '123 456' } });
    mocks.verifyTotp.mockResolvedValueOnce({ data: null, error: { message: 'Invalid code' } });
    fireEvent.click(screen.getByTestId('two-factor-submit'));
    expect(await screen.findByTestId('two-factor-error')).toHaveTextContent('Invalid code');
    expect(mocks.navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('two-factor-trust-device'));
    fireEvent.change(screen.getByTestId('two-factor-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('two-factor-submit'));

    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/settings'));
    expect(mocks.verifyTotp).toHaveBeenLastCalledWith({ code: '123456', trustDevice: true });
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it('switches to a backup code and verifies it', async () => {
    window.history.pushState({}, '', '/auth/two-factor');
    render(<TwoFactorPage />);

    fireEvent.click(screen.getByTestId('two-factor-use-backup'));
    expect(screen.getByTestId('two-factor-backup-code')).toBeInTheDocument();
    expect(screen.queryByTestId('two-factor-trust-device')).not.toBeInTheDocument();

    mocks.verifyBackupCode.mockResolvedValueOnce({ data: null, error: { message: 'Invalid backup code' } });
    fireEvent.change(screen.getByTestId('two-factor-backup-code'), { target: { value: 'ABCDE-FGHIJ' } });
    fireEvent.click(screen.getByTestId('two-factor-submit'));
    expect(await screen.findByTestId('two-factor-error')).toHaveTextContent('Invalid backup code');

    fireEvent.change(screen.getByTestId('two-factor-backup-code'), { target: { value: 'ABCDE-FGHIJ' } });
    fireEvent.click(screen.getByTestId('two-factor-submit'));
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/dashboard'));
    expect(mocks.verifyBackupCode).toHaveBeenLastCalledWith({ code: 'ABCDE-FGHIJ' });
  });

  it('can return to sign-in preserving the next destination', () => {
    window.history.pushState({}, '', '/auth/two-factor?next=%2Fsettings%3Ftab%3Dsecurity');
    render(<TwoFactorPage />);

    fireEvent.click(screen.getByTestId('two-factor-back-to-login'));
    expect(mocks.navigate).toHaveBeenCalledWith('/auth/login?next=%2Fsettings%3Ftab%3Dsecurity');
  });
});
