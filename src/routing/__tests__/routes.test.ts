import { describe, expect, it } from 'vitest';

import { matchRoute } from '../routes';

describe('matchRoute', () => {
  it('resolves the public pages', () => {
    expect(matchRoute('/')).toBe('/');
    expect(matchRoute('/about')).toBe('/about');
    expect(matchRoute('/pricing')).toBe('/pricing');
    expect(matchRoute('/privacy')).toBe('/privacy');
    expect(matchRoute('/privacy/')).toBe('/privacy');
  });

  it('ignores a query string or hash when picking the route', () => {
    expect(matchRoute('/auth/login?next=%2Finvite%3Ftoken%3Dabc')).toBe('/auth/login');
    expect(matchRoute('/auth/register?next=%2Finvite')).toBe('/auth/register');
    expect(matchRoute('/privacy#your-data')).toBe('/privacy');
  });

  it('falls back to the landing page for anything unknown', () => {
    expect(matchRoute('/nope')).toBe('/');
  });
});
