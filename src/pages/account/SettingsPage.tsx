import { useEffect, useState } from 'react';

import {
  AiSettingsPanel,
  Allowance,
  SettingsSection,
  aiConfigActions,
  useAiConfigStore,
} from '../../ai';
import { AuthGuard } from '../../auth';
import { BillingSection } from '../../billing';
import type { ViewMode } from '../../layout/AppHeader';
import { FEATURES, FEATURE_LABELS } from '../../lib/ai/plans';
import { useRouter } from '../../routing';
import { setThemePreference, useTheme } from '../../theme/theme';
import type { ThemePreference } from '../../theme/theme';
import { AccountLayout } from './AccountLayout';
import { SecurityPanel } from './SecurityPanel';

type SettingsTab = 'general' | 'ai' | 'security' | 'billing';

const TABS: ReadonlyArray<{ id: SettingsTab; label: string; testId: string }> = [
  { id: 'general', label: 'General & Appearance', testId: 'settings-tab-general' },
  { id: 'ai', label: 'AI & Models', testId: 'settings-tab-ai' },
  { id: 'security', label: 'Security', testId: 'settings-tab-security' },
  { id: 'billing', label: 'Plan & Billing', testId: 'settings-tab-billing' },
];

function readInitialTab(): SettingsTab {
  if (typeof window === 'undefined') return 'general';
  const tab = new URLSearchParams(window.location.search).get('tab');
  return tab === 'ai' || tab === 'security' || tab === 'billing' ? tab : 'general';
}

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string; hint: string }> = [
  { value: 'light', label: 'Light', hint: 'Warm paper surfaces.' },
  { value: 'dark', label: 'Dark', hint: 'Low-light workspace.' },
  { value: 'system', label: 'Match system', hint: 'Follow your device setting.' },
];

const VIEW_OPTIONS: ReadonlyArray<{ value: ViewMode; label: string; hint: string }> = [
  { value: 'canvas', label: 'Canvas', hint: 'Ideas and connectors first.' },
  { value: 'split', label: 'Split', hint: 'Canvas beside the open document.' },
  { value: 'write', label: 'Write', hint: 'Document only.' },
];

// Shared with AppShell: the workspace's saved view mode, applied next time it opens.
const VIEW_MODE_KEY = 'root-ui:view-mode';

function readDefaultView(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_MODE_KEY);
    return stored === 'split' || stored === 'write' ? stored : 'canvas';
  } catch {
    return 'canvas';
  }
}

function GeneralPanel(): JSX.Element {
  const { preference } = useTheme();
  const [defaultView, setDefaultView] = useState<ViewMode>(readDefaultView);

  const chooseView = (mode: ViewMode): void => {
    setDefaultView(mode);
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      /* preference is best-effort */
    }
  };

  return (
    <div className="flex flex-col gap-7" data-testid="settings-panel-general">
      <SettingsSection title="Theme">
        <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
          Choose how Root looks while you work.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
          {THEME_OPTIONS.map((option) => {
            const checked = preference === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => setThemePreference(option.value)}
                className={`text-left px-3 py-2.5 rounded-[6px] border transition-colors cursor-pointer ${
                  checked ? 'border-accent bg-sunken' : 'border-rule hover:border-ink'
                }`}
                data-testid={`settings-theme-${option.value}`}
              >
                <span className="block font-sans text-[13px] font-medium text-ink-strong">{option.label}</span>
                <span className="block font-sans text-[11.5px] text-ink-3">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection title="Default view">
        <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
          How the workspace opens when you come back.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Default view">
          {VIEW_OPTIONS.map((option) => {
            const checked = defaultView === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => chooseView(option.value)}
                className={`text-left px-3 py-2.5 rounded-[6px] border transition-colors cursor-pointer ${
                  checked ? 'border-accent bg-sunken' : 'border-rule hover:border-ink'
                }`}
                data-testid={`settings-default-view-${option.value}`}
              >
                <span className="block font-sans text-[13px] font-medium text-ink-strong">{option.label}</span>
                <span className="block font-sans text-[11.5px] text-ink-3">{option.hint}</span>
              </button>
            );
          })}
        </div>
      </SettingsSection>
    </div>
  );
}

function BillingPanel(): JSX.Element {
  const config = useAiConfigStore((s) => s.config);
  const { navigate } = useRouter();

  return (
    <div className="flex flex-col gap-7" data-testid="settings-panel-billing">
      <SettingsSection title="Plan">
        <Allowance />
        <BillingSection />
        {config && (
          <ul className="m-0 p-0 list-none grid grid-cols-2 gap-x-3 gap-y-1">
            {FEATURES.map((f) => {
              const on = config.features.includes(f);
              return (
                <li key={f} className={`font-sans text-[13px] ${on ? 'text-ink' : 'text-faint'}`}>
                  {on ? '✓' : '—'} {FEATURE_LABELS[f]}
                  {!on && <span className="font-sans text-[11px] text-muted"> · Pro</span>}
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>

      <SettingsSection title="Your data">
        <p className="m-0 font-sans text-[13px] leading-[19px] text-ink-read">
          Projects in Trash stay restorable for 30 days by default, then are purged automatically. Download a
          project any time from its Export menu, or erase your account from the privacy page.
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button
            type="button"
            onClick={() => navigate('/privacy')}
            className="font-sans text-[13px] text-ink underline decoration-rule underline-offset-[3px] hover:decoration-ink transition-colors cursor-pointer bg-transparent border-0 p-0"
            data-testid="ai-privacy-link"
          >
            Read the privacy page
          </button>
          <button
            type="button"
            onClick={() => navigate('/retention')}
            className="font-sans text-[13px] text-ink underline decoration-rule underline-offset-[3px] hover:decoration-ink transition-colors cursor-pointer bg-transparent border-0 p-0"
            data-testid="ai-retention-policy-link"
          >
            Retention policy
          </button>
          <button
            type="button"
            onClick={() => navigate('/research-data')}
            className="font-sans text-[13px] text-ink underline decoration-rule underline-offset-[3px] hover:decoration-ink transition-colors cursor-pointer bg-transparent border-0 p-0"
            data-testid="research-data-guide-link"
          >
            Research-data guidance
          </button>
        </div>
      </SettingsSection>
    </div>
  );
}

function SettingsContent(): JSX.Element {
  const [tab, setTab] = useState<SettingsTab>(readInitialTab);

  useEffect(() => {
    void aiConfigActions.load();
  }, []);

  const selectTab = (next: SettingsTab): void => {
    setTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'general') params.delete('tab');
    else params.set('tab', next);
    const search = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`,
    );
  };

  return (
    <AccountLayout
      title="Settings"
      lede="Appearance, AI tools, security and your plan in one place."
      activePage="settings"
    >
      <div data-testid="settings-page">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap items-center gap-1 border-b border-rule mb-6"
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`settings-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`settings-panel-${item.id}`}
                onClick={() => selectTab(item.id)}
                className={`h-9 px-3 -mb-px border-b-2 font-sans text-[12.5px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-inverse text-ink-strong'
                    : 'border-transparent text-muted hover:text-ink-strong'
                }`}
                data-testid={item.testId}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`settings-panel-${tab}`}
          aria-labelledby={`settings-tab-${tab}`}
        >
          {tab === 'general' && <GeneralPanel />}
          {tab === 'ai' && (
            <div data-testid="settings-panel-ai">
              <AiSettingsPanel />
            </div>
          )}
          {tab === 'security' && (
            <div data-testid="settings-panel-security">
              <SecurityPanel />
            </div>
          )}
          {tab === 'billing' && <BillingPanel />}
        </div>
      </div>
    </AccountLayout>
  );
}

/** Signed-in settings page: appearance, AI & models, and plan & billing. */
export function SettingsPage(): JSX.Element {
  return (
    <AuthGuard>
      <SettingsContent />
    </AuthGuard>
  );
}
