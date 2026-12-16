import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.fn();
const eraseAccount = vi.fn();

vi.mock('../../../routing', () => ({ useRouter: () => ({ navigate }) }));
vi.mock('../../../lib/account-api', () => ({ eraseAccount: (...args: unknown[]) => eraseAccount(...args) }));

const auth = vi.hoisted(() => ({ value: null as null | { user: { email: string; id: string; name?: string } } }));
vi.mock('../../../auth', () => ({ useOptionalAuth: () => auth.value }));

import { PrivacyPage } from '../PrivacyPage';

beforeEach(() => {
  navigate.mockReset();
  eraseAccount.mockReset();
  auth.value = null;
});

describe('PrivacyPage', () => {
  it('explains what is kept and what the AI sees', () => {
    render(<PrivacyPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Your research is yours.' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What the AI sees' })).toBeInTheDocument();
    expect(screen.getByText(/does not store the prompt or the answer/i)).toBeInTheDocument();
    expect(screen.queryByTestId('account-erasure')).toBeNull();
  });

  it('offers account erasure to a signed-in person only after the phrase is typed', async () => {
    auth.value = { user: { id: 'u1', email: 'owner@example.com' } };
    eraseAccount.mockResolvedValue({ ok: true });
    render(<PrivacyPage />);

    const submit = screen.getByTestId('erasure-submit');
    expect(submit).toBeDisabled();
    expect(screen.getByText('owner@example.com')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('erasure-confirm'), { target: { value: 'erase my account' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() => expect(eraseAccount).toHaveBeenCalledWith('erase my account'));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'));
  });

  it('shows why an erasure was refused', async () => {
    auth.value = { user: { id: 'u1', email: 'owner@example.com' } };
    eraseAccount.mockResolvedValue({ ok: false, error: 'Failed to erase the account' });
    render(<PrivacyPage />);

    fireEvent.change(screen.getByTestId('erasure-confirm'), { target: { value: 'ERASE MY ACCOUNT' } });
    fireEvent.click(screen.getByTestId('erasure-submit'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to erase the account');
    expect(navigate).not.toHaveBeenCalled();
  });
});
