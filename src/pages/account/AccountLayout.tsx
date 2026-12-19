import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { AppHeader, DashboardLayout, StructuralIndexRail, useSidebarPreference } from '../../layout';
import type { ProjectItem, ViewMode } from '../../layout';
import { useAuth } from '../../auth';
import { emptyCanvas } from '../../data';
import { createProjectApi, fetchProjects } from '../../lib/projects-api';
import { UI_ACTIVE_PROJECT_KEY } from '../../persistence';
import { useRouter } from '../../routing';

const VIEW_MODE_KEY = 'root-ui:view-mode';

function nextProjectTitle(projects: readonly ProjectItem[]): string {
  const taken = new Set(projects.map((project) => project.title));
  let n = 1;
  while (taken.has(`Project ${n}`)) n += 1;
  return `Project ${n}`;
}

function readActiveProjectId(): string {
  try {
    return localStorage.getItem(UI_ACTIVE_PROJECT_KEY) ?? '';
  } catch {
    return '';
  }
}

interface AccountLayoutProps {
  readonly title: string;
  readonly lede?: string;
  readonly activePage?: 'profile' | 'settings';
  readonly children: ReactNode;
}

/**
 * Frame for the signed-in Profile and Settings pages. Uses the same rail and
 * header as the workspace so the account pages feel part of the dashboard.
 */
export function AccountLayout({ title, lede, activePage, children }: AccountLayoutProps): JSX.Element {
  const { navigate } = useRouter();
  const { user, signOut } = useAuth();
  const [isSidebarOpen, setSidebarOpen] = useSidebarPreference();
  const [projects, setProjects] = useState<readonly ProjectItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState(readActiveProjectId);

  useEffect(() => {
    let cancelled = false;
    void fetchProjects().then((listed) => {
      if (!cancelled && listed) setProjects(listed);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const openProject = (id: string): void => {
    setActiveProjectId(id);
    try {
      localStorage.setItem(UI_ACTIVE_PROJECT_KEY, id);
    } catch {
      /* preference is best-effort */
    }
    navigate('/dashboard');
  };

  const handleNewProject = async (): Promise<void> => {
    const projectTitle = nextProjectTitle(projects);
    const canvas = { ...emptyCanvas(), title: projectTitle };
    const created = await createProjectApi({ id: canvas.id, title: projectTitle, canvas });
    if (!created) return;
    openProject(created.id);
  };

  const handleSelectView = (mode: ViewMode): void => {
    try {
      localStorage.setItem(VIEW_MODE_KEY, mode);
    } catch {
      /* preference is best-effort */
    }
    navigate('/dashboard');
  };

  const handleSignOut = async (): Promise<void> => {
    try {
      await signOut();
    } catch {
      /* ignore */
    }
    navigate('/auth/login');
  };

  return (
    <DashboardLayout
      isSidebarOpen={isSidebarOpen}
      header={
        <AppHeader
          title={title}
          onAddNode={() => undefined}
          isSidebarOpen={isSidebarOpen}
          onToggleSidebar={() => setSidebarOpen(!isSidebarOpen)}
          onNavigateHome={() => navigate('/dashboard')}
          readOnly
        />
      }
      rail={
        <StructuralIndexRail
          nodeCount={0}
          onClose={() => setSidebarOpen(false)}
          projects={projects}
          activeProjectId={activeProjectId}
          onSelectProject={openProject}
          onNewProject={() => void handleNewProject()}
          onNavigateHome={() => navigate('/dashboard')}
          user={user}
          onSignOut={() => void handleSignOut()}
          onSelectView={handleSelectView}
          canUseLibrary={false}
          onOpenSettings={() => navigate('/settings')}
          onOpenProfile={() => navigate('/profile')}
          activePage={activePage}
          onOpenAcademy={() => navigate('/learn')}
        />
      }
    >
      <main className="flex-1 min-h-0 overflow-y-auto bg-paper text-ink">
        <div className="w-full max-w-3xl mx-auto px-5 py-8 md:py-10">
          <div className="mb-7">
            <h1 className="m-0 font-sans text-[26px] font-medium tracking-tight text-ink-strong">{title}</h1>
            {lede && <p className="m-0 mt-1.5 font-sans text-[13.5px] leading-[20px] text-muted max-w-xl">{lede}</p>}
          </div>
          {children}
        </div>
      </main>
    </DashboardLayout>
  );
}
