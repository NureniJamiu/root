import { lazy, Suspense } from 'react';

import { useRouter } from './RouterContext';
import {
  ForgotPasswordPage,
  InvitePage,
  LoginPage,
  RegisterPage,
  ResetPasswordPage,
  TwoFactorPage,
} from '../pages/auth';

// The landing page (animations) and the dashboard (canvas, editor) are the two
// heavy routes; each loads only when it is visited.
const LandingPage = lazy(() => import('../pages/public/LandingPage').then((m) => ({ default: m.LandingPage })));
const AboutPage = lazy(() => import('../pages/public/AboutPage').then((m) => ({ default: m.AboutPage })));
const PricingPage = lazy(() => import('../pages/public/PricingPage').then((m) => ({ default: m.PricingPage })));
const PrivacyPage = lazy(() => import('../pages/public/PrivacyPage').then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import('../pages/public/TermsPage').then((m) => ({ default: m.TermsPage })));
const DpaPage = lazy(() => import('../pages/public/DpaPage').then((m) => ({ default: m.DpaPage })));
const ResearchDataPage = lazy(() =>
  import('../pages/public/ResearchDataPage').then((m) => ({ default: m.ResearchDataPage })),
);
const RetentionPage = lazy(() => import('../pages/public/RetentionPage').then((m) => ({ default: m.RetentionPage })));
// Academy pages share the public shell's editorial type and landing styles.
const AcademyPage = lazy(() => import('../pages/learn/AcademyPage').then((m) => ({ default: m.AcademyPage })));
const LessonPage = lazy(() => import('../pages/learn/LessonPage').then((m) => ({ default: m.LessonPage })));
const DashboardPage = lazy(() => import('../pages/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const ProfilePage = lazy(() => import('../pages/account/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const SettingsPage = lazy(() => import('../pages/account/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function RouteFallback(): JSX.Element {
  return <div className="min-h-screen bg-paper" aria-busy="true" />;
}

function Route(): JSX.Element {
  const { currentRoute } = useRouter();

  switch (currentRoute) {
    case '/':
      return <LandingPage />;
    case '/about':
      return <AboutPage />;
    case '/pricing':
      return <PricingPage />;
    case '/privacy':
      return <PrivacyPage />;
    case '/terms':
      return <TermsPage />;
    case '/dpa':
      return <DpaPage />;
    case '/research-data':
      return <ResearchDataPage />;
    case '/retention':
      return <RetentionPage />;
    case '/learn':
      return <AcademyPage />;
    case '/auth/login':
      return <LoginPage />;
    case '/auth/register':
      return <RegisterPage />;
    case '/auth/forgot-password':
      return <ForgotPasswordPage />;
    case '/auth/reset-password':
      return <ResetPasswordPage />;
    case '/auth/two-factor':
      return <TwoFactorPage />;
    case '/invite':
      return <InvitePage />;
    case '/dashboard':
      return <DashboardPage />;
    case '/profile':
      return <ProfilePage />;
    case '/settings':
      return <SettingsPage />;
    default:
      if (currentRoute.startsWith('/learn/')) return <LessonPage />;
      return <LandingPage />;
  }
}

export function RootRouter(): JSX.Element {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Route />
    </Suspense>
  );
}
