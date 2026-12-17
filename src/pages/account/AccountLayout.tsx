import type { ReactNode } from 'react';

import { ToastSurface } from '../../app/Toasts';
import { RootLogo } from '../../layout/Logo';
import { useRouter } from '../../routing';
import type { AppRoute } from '../../routing/routes';

const NAV: ReadonlyArray<{ label: string; to: AppRoute }> = [
  { label: 'Workspace', to: '/dashboard' },
  { label: 'Profile', to: '/profile' },
  { label: 'Settings', to: '/settings' },
];

interface AccountLayoutProps {
  readonly title: string;
  readonly lede?: string;
  readonly children: ReactNode;
}

/** Shared frame for the signed-in Profile and Settings pages. */
export function AccountLayout({ title, lede, children }: AccountLayoutProps): JSX.Element {
  const { navigate, pathname } = useRouter();

  return (
    <div className="min-h-screen bg-paper text-ink flex flex-col">
      <header className="sticky top-0 z-30 border-b border-rule bg-panel">
        <div className="w-full max-w-3xl mx-auto px-5 h-12 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="flex items-center hover:opacity-80 transition-opacity cursor-pointer shrink-0"
            title="Back to workspace"
            aria-label="Back to workspace"
          >
            <RootLogo className="h-6 w-auto" />
          </button>
          <nav className="flex items-center gap-1" aria-label="Account pages">
            {NAV.map((item) => {
              const active = pathname === item.to;
              return (
                <button
                  key={item.to}
                  type="button"
                  onClick={() => navigate(item.to)}
                  aria-current={active ? 'page' : undefined}
                  className={`h-7 px-2.5 rounded-[6px] font-sans text-[12px] font-medium transition-colors cursor-pointer ${
                    active ? 'bg-sunken-2 text-ink-strong' : 'text-muted hover:text-ink-strong hover:bg-sunken'
                  }`}
                  data-testid={`account-nav-${item.label.toLowerCase()}`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="flex-1 w-full max-w-3xl mx-auto px-5 py-8 md:py-10">
        <div className="mb-7">
          <h1 className="m-0 font-sans text-[26px] font-medium tracking-tight text-ink-strong">{title}</h1>
          {lede && <p className="m-0 mt-1.5 font-sans text-[13.5px] leading-[20px] text-muted max-w-xl">{lede}</p>}
        </div>
        {children}
      </main>

      <ToastSurface />
    </div>
  );
}
