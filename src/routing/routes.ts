/**
 * Application routes and navigation contracts.
 */

export type AppRoute =
  | '/'
  | '/about'
  | '/pricing'
  | '/privacy'
  | '/terms'
  | '/dpa'
  | '/research-data'
  | '/retention'
  | '/learn'
  | `/learn/${string}`
  | '/auth/login'
  | '/auth/register'
  | '/auth/forgot-password'
  | '/auth/reset-password'
  | '/auth/two-factor'
  | '/invite'
  | '/dashboard'
  | '/profile'
  | '/settings';

export interface RouteMatch {
  route: AppRoute;
  pathname: string;
}

/**
 * Normalizes browser pathname to a supported AppRoute or fallback.
 */
export function matchRoute(pathname: string): AppRoute {
  // Callers may pass a full URL path with a query string or hash; only the path
  // picks the route.
  const pathOnly = pathname.split('?')[0]!.split('#')[0]!;
  const cleanPath = pathOnly.replace(/\/+$/, '') || '/';

  if (cleanPath === '/learn' || cleanPath === '/learn/') return '/learn';
  if (cleanPath.startsWith('/learn/')) return cleanPath as `/learn/${string}`;

  switch (cleanPath) {
    case '':
    case '/':
      return '/';
    case '/about':
      return '/about';
    case '/pricing':
      return '/pricing';
    case '/privacy':
      return '/privacy';
    case '/terms':
    case '/terms-of-service':
      return '/terms';
    case '/dpa':
    case '/subprocessors':
    case '/data-processing-agreement':
      return '/dpa';
    case '/research-data':
    case '/research-guidance':
      return '/research-data';
    case '/retention':
    case '/retention-policy':
      return '/retention';
    case '/auth/login':
    case '/login':
      return '/auth/login';
    case '/auth/register':
    case '/register':
    case '/signup':
      return '/auth/register';
    case '/auth/forgot-password':
    case '/forgot-password':
      return '/auth/forgot-password';
    case '/auth/reset-password':
    case '/reset-password':
      return '/auth/reset-password';
    case '/auth/two-factor':
    case '/two-factor':
      return '/auth/two-factor';
    case '/invite':
      return '/invite';
    case '/dashboard':
    case '/app':
      return '/dashboard';
    case '/profile':
      return '/profile';
    case '/settings':
      return '/settings';
    default:
      return '/';
  }
}
