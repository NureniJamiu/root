import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';

import { UI_PROJECTS_OPEN_KEY } from '../persistence';

export interface DashboardLayoutProps {
  /** Whether the left rail is shown. */
  readonly isSidebarOpen: boolean;
  readonly rail: ReactNode;
  readonly header: ReactNode;
  readonly children: ReactNode;
}

/**
 * Shared frame for the signed-in pages: the StructuralIndexRail on the left
 * and a full-height column with the AppHeader on top and the page below.
 * The workspace (AppShell) and the account pages (Settings, Profile) all use
 * this layout so navigation and chrome stay consistent.
 */
export function DashboardLayout({
  isSidebarOpen,
  rail,
  header,
  children,
}: DashboardLayoutProps): JSX.Element {
  return (
    <div
      id="root-app"
      className="w-screen h-screen flex bg-canvas overflow-hidden select-none"
      style={{
        width: '100vw',
        height: '100vh',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Left: sidebar — full height, owns brand + account */}
      <div
        className={`h-full transition-[width,opacity] duration-200 ease-out shrink-0 overflow-hidden ${
          isSidebarOpen ? 'w-[264px] opacity-100' : 'w-0 opacity-0 pointer-events-none'
        }`}
        aria-hidden={!isSidebarOpen}
      >
        {rail}
      </div>

      {/* Right: header above the page content */}
      <div className="flex-1 min-w-0 h-full flex flex-col">
        {header}
        {children}
      </div>
    </div>
  );
}

/**
 * Open/closed state for the dashboard rail, remembered in localStorage the
 * same way the workspace remembers it.
 */
export function useSidebarPreference(): readonly [boolean, (open: boolean) => void] {
  const [isOpen, setIsOpen] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(UI_PROJECTS_OPEN_KEY);
      return stored !== null ? stored === 'true' : true;
    } catch {
      return true;
    }
  });

  const setOpen = useCallback((next: boolean) => {
    setIsOpen(next);
    try {
      localStorage.setItem(UI_PROJECTS_OPEN_KEY, String(next));
    } catch {
      /* preference is best-effort */
    }
  }, []);

  return [isOpen, setOpen] as const;
}
