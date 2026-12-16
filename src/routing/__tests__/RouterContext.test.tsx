import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { RouterProvider, useRouter } from '../RouterContext';

function Probe(): JSX.Element {
  const { currentRoute, pathname, navigate } = useRouter();
  return (
    <div>
      <span data-testid="route">{currentRoute}</span>
      <span data-testid="pathname">{pathname}</span>
      <button type="button" onClick={() => navigate('/auth/login?next=%2Finvite%3Ftoken%3Dabc')}>
        Sign in
      </button>
      <button type="button" onClick={() => navigate('/auth/register?next=%2Finvite')}>
        Create an account
      </button>
    </div>
  );
}

function renderProbe(): void {
  render(
    <RouterProvider>
      <Probe />
    </RouterProvider>,
  );
}

describe('RouterProvider', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('routes on the path when the destination carries a query string', () => {
    renderProbe();
    expect(screen.getByTestId('route')).toHaveTextContent('/');

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(screen.getByTestId('route')).toHaveTextContent('/auth/login');
    expect(screen.getByTestId('pathname')).toHaveTextContent('/auth/login');
    expect(window.location.pathname).toBe('/auth/login');
    expect(window.location.search).toBe('?next=%2Finvite%3Ftoken%3Dabc');
  });

  it('keeps the invitation next for account creation too', () => {
    renderProbe();

    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));

    expect(screen.getByTestId('route')).toHaveTextContent('/auth/register');
    expect(window.location.search).toBe('?next=%2Finvite');
  });
});
