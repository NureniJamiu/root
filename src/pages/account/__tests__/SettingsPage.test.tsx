import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { SettingsPage } from '../SettingsPage';
import { aiConfigActions, useAiConfigStore } from '../../../ai/aiConfig';
import { useBillingStore } from '../../../billing/billing';
import type { AiConfig } from '../../../lib/ai/contracts';
import { PLAN_DEFINITIONS } from '../../../lib/ai/plans';
import type { BillingStatus } from '../../../lib/billing/contracts';
import { setThemePreference } from '../../../theme/theme';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada Lovelace' },
}));

vi.mock('../../../auth', () => ({
  AuthGuard: ({ children }: { readonly children: ReactNode }) => children,
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock('../../../routing', () => ({
  useRouter: () => ({ navigate: mocks.navigate, pathname: window.location.pathname }),
}));

vi.mock('../../../lib/projects-api', () => ({
  fetchProjects: async () => [],
  createProjectApi: async () => null,
}));

const CONFIG: AiConfig = {
  enabled: true,
  plan: 'pro',
  planLabel: 'Pro',
  features: [...PLAN_DEFINITIONS.pro.features],
  allowance: { used: 2, limit: 1000, resetsAt: '2099-01-01T00:00:00.000Z' },
  models: [],
  selectedModelId: null,
  activeModels: { fast: null, smart: null },
  keys: [{ provider: 'google', last4: '1234' }],
  appProviders: ['google'],
  acceptRates: [],
  semanticSearch: true,
  researchSources: ['Wikipedia'],
};

const BILLING: BillingStatus = {
  enabled: true,
  testMode: true,
  plan: 'free',
  status: null,
  periodEnd: null,
  cancelAtPeriodEnd: false,
  hasBillingAccount: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.history.pushState({}, '', '/settings');
  setThemePreference('system');
  aiConfigActions.set(CONFIG);
  useBillingStore.setState({ status: BILLING, busy: false, error: null });
});

afterEach(() => {
  setThemePreference('system');
  useAiConfigStore.setState({ config: null, status: 'idle' });
  useBillingStore.setState({ status: null, busy: false, error: null });
});

describe('SettingsPage', () => {
  it('shows General & Appearance with working theme and default view controls', () => {
    render(<SettingsPage />);

    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByTestId('settings-tab-general')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('settings-theme-system')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('settings-default-view-canvas')).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByTestId('settings-theme-dark'));
    expect(localStorage.getItem('root.theme')).toBe('dark');
    expect(screen.getByTestId('settings-theme-dark')).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByTestId('settings-default-view-write'));
    expect(localStorage.getItem('root-ui:view-mode')).toBe('write');
    expect(screen.getByTestId('settings-default-view-write')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('settings-default-view-canvas')).toHaveAttribute('aria-checked', 'false');
  });

  it('switches between AI & Models and Plan & Billing tabs and keeps the tab in the URL', () => {
    render(<SettingsPage />);

    fireEvent.click(screen.getByTestId('settings-tab-ai'));
    expect(window.location.search).toBe('?tab=ai');
    expect(screen.getByTestId('settings-tab-ai')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('settings-panel-ai')).toBeInTheDocument();
    expect(screen.getByTestId('ai-settings')).toBeInTheDocument();
    expect(screen.getByTestId('ai-model-auto')).toBeInTheDocument();
    expect(screen.getByTestId('ai-key-google')).toHaveTextContent('Google');
    expect(screen.getByTestId('ai-key-google')).toHaveTextContent('Your key ····1234');
    expect(screen.getByTestId('ai-test-connection')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('settings-tab-billing'));
    expect(window.location.search).toBe('?tab=billing');
    expect(screen.getByTestId('settings-panel-billing')).toBeInTheDocument();
    expect(screen.getByTestId('billing-section')).toHaveTextContent('Pro adds drafting');
    expect(screen.getByTestId('billing-upgrade')).toBeInTheDocument();

    expect(screen.getByTestId('settings-panel-billing')).toHaveTextContent(/30 days by default/);

    fireEvent.click(screen.getByTestId('ai-privacy-link'));
    expect(mocks.navigate).toHaveBeenCalledWith('/privacy');
    fireEvent.click(screen.getByTestId('ai-retention-policy-link'));
    expect(mocks.navigate).toHaveBeenCalledWith('/retention');
    fireEvent.click(screen.getByTestId('research-data-guide-link'));
    expect(mocks.navigate).toHaveBeenCalledWith('/research-data');

    fireEvent.click(screen.getByTestId('settings-tab-general'));
    expect(window.location.search).toBe('');
    expect(screen.getByTestId('settings-panel-general')).toBeInTheDocument();
  });

  it('opens the tab named in the URL', () => {
    window.history.pushState({}, '', '/settings?tab=billing');
    render(<SettingsPage />);

    expect(screen.getByTestId('settings-tab-billing')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('settings-panel-billing')).toBeInTheDocument();
    expect(screen.getByTestId('billing-section')).toBeInTheDocument();
  });

  it('shows the Security tab with two-factor settings', () => {
    render(<SettingsPage />);

    fireEvent.click(screen.getByTestId('settings-tab-security'));
    expect(window.location.search).toBe('?tab=security');
    expect(screen.getByTestId('settings-panel-security')).toBeInTheDocument();
    expect(screen.getByTestId('mfa-card')).toBeInTheDocument();
    expect(screen.getByTestId('mfa-status')).toHaveTextContent('Off');

    window.history.pushState({}, '', '/settings?tab=security');
  });

  it('navigates between account pages and the workspace from the shared rail', () => {
    render(<SettingsPage />);

    expect(screen.getByTestId('structural-index-rail')).toBeInTheDocument();
    expect(screen.getByTestId('btn-settings')).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByTestId('rail-user-profile'));
    fireEvent.click(screen.getByTestId('profile-menu-profile'));
    expect(mocks.navigate).toHaveBeenCalledWith('/profile');

    fireEvent.click(screen.getByTestId('rail-nav-canvas'));
    expect(mocks.navigate).toHaveBeenCalledWith('/dashboard');
    expect(localStorage.getItem('root-ui:view-mode')).toBe('canvas');
  });
});
