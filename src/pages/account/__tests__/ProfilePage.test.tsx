import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { ProfilePage } from '../ProfilePage';

const mocks = vi.hoisted(() => ({
  updateUser: vi.fn(),
  changeEmail: vi.fn(),
  changePassword: vi.fn(),
  refresh: vi.fn(),
  navigate: vi.fn(),
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Lovelace' },
}));

vi.mock('../../../auth', () => ({
  AuthGuard: ({ children }: { readonly children: ReactNode }) => children,
  useAuth: () => ({ user: mocks.user, refresh: mocks.refresh }),
}));

vi.mock('../../../lib/auth-client', () => ({
  authClient: {
    updateUser: mocks.updateUser,
    changeEmail: mocks.changeEmail,
    changePassword: mocks.changePassword,
  },
}));

vi.mock('../../../routing', () => ({
  useRouter: () => ({ navigate: mocks.navigate, pathname: '/profile' }),
}));

vi.mock('../../../lib/projects-api', () => ({
  fetchProjects: async () => [],
  createProjectApi: async () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateUser.mockResolvedValue({ error: null });
  mocks.changeEmail.mockResolvedValue({ error: null });
  mocks.changePassword.mockResolvedValue({ error: null });
  mocks.refresh.mockResolvedValue(undefined);
});

describe('ProfilePage', () => {
  it('shows the account details and updates avatar initials as the name is edited', () => {
    render(<ProfilePage />);

    expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument();
    expect(screen.getByTestId('profile-avatar')).toHaveTextContent('AL');
    expect(screen.getByTestId('profile-name-input')).toHaveValue('Ada Lovelace');
    expect(screen.getByTestId('profile-email')).toHaveValue('ada@example.com');
    expect(screen.getByRole('button', { name: 'Save email' })).toBeDisabled();

    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'Grace Hopper' } });
    expect(screen.getByTestId('profile-avatar')).toHaveTextContent('GH');
  });

  it('saves a display name and reports errors from validation or the server', async () => {
    render(<ProfilePage />);

    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('profile-save-name'));
    expect(await screen.findByTestId('profile-name-status')).toHaveTextContent('Enter a name to show on your projects.');
    expect(mocks.updateUser).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'Grace Hopper' } });
    fireEvent.click(screen.getByTestId('profile-save-name'));
    await waitFor(() => expect(screen.getByTestId('profile-name-status')).toHaveTextContent('Display name saved.'));
    expect(mocks.updateUser).toHaveBeenCalledWith({ name: 'Grace Hopper' });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    mocks.updateUser.mockResolvedValueOnce({ error: { message: 'Name is not allowed' } });
    fireEvent.change(screen.getByTestId('profile-name-input'), { target: { value: 'Another Name' } });
    fireEvent.click(screen.getByTestId('profile-save-name'));
    expect(await screen.findByTestId('profile-name-status')).toHaveTextContent('Name is not allowed');
  });

  it('validates and changes the sign-in email', async () => {
    render(<ProfilePage />);

    fireEvent.change(screen.getByTestId('profile-email'), { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByTestId('profile-save-email'));
    expect(await screen.findByTestId('profile-email-status')).toHaveTextContent('Enter a valid email address.');
    expect(mocks.changeEmail).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('profile-email'), { target: { value: 'Grace@Example.com' } });
    fireEvent.click(screen.getByTestId('profile-save-email'));
    await waitFor(() => expect(screen.getByTestId('profile-email-status')).toHaveTextContent('Sign-in email updated.'));
    expect(mocks.changeEmail).toHaveBeenCalledWith({ newEmail: 'grace@example.com' });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('validates the new password and reports server errors', async () => {
    render(<ProfilePage />);

    fireEvent.change(screen.getByTestId('profile-current-password'), { target: { value: 'oldpassword' } });
    fireEvent.change(screen.getByTestId('profile-new-password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByTestId('profile-confirm-password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByTestId('profile-save-password'));
    expect(await screen.findByTestId('profile-password-status')).toHaveTextContent(
      'Use at least 8 characters for the new password.',
    );
    expect(mocks.changePassword).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('profile-new-password'), { target: { value: 'newpassword1' } });
    fireEvent.change(screen.getByTestId('profile-confirm-password'), { target: { value: 'different1' } });
    fireEvent.click(screen.getByTestId('profile-save-password'));
    expect(await screen.findByTestId('profile-password-status')).toHaveTextContent(
      'The new passwords do not match.',
    );

    mocks.changePassword.mockResolvedValueOnce({ error: { message: 'Current password is incorrect' } });
    fireEvent.change(screen.getByTestId('profile-confirm-password'), { target: { value: 'newpassword1' } });
    fireEvent.click(screen.getByTestId('profile-save-password'));
    expect(await screen.findByTestId('profile-password-status')).toHaveTextContent('Current password is incorrect');

    mocks.changePassword.mockResolvedValueOnce({ error: null });
    fireEvent.click(screen.getByTestId('profile-save-password'));
    await waitFor(() =>
      expect(screen.getByTestId('profile-password-status')).toHaveTextContent(
        'Password updated. Other devices were signed out.',
      ),
    );
    expect(mocks.changePassword).toHaveBeenLastCalledWith({
      currentPassword: 'oldpassword',
      newPassword: 'newpassword1',
      revokeOtherSessions: true,
    });
    expect(screen.getByTestId('profile-current-password')).toHaveValue('');
    expect(screen.getByTestId('profile-new-password')).toHaveValue('');
    expect(screen.getByTestId('profile-confirm-password')).toHaveValue('');
  });
});
