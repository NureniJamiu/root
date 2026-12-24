import { describe, expect, it } from 'vitest';

import { matchRoute } from '../routes';

describe('matchRoute', () => {
  it('resolves the public pages', () => {
    expect(matchRoute('/')).toBe('/');
    expect(matchRoute('/about')).toBe('/about');
    expect(matchRoute('/pricing')).toBe('/pricing');
    expect(matchRoute('/privacy')).toBe('/privacy');
    expect(matchRoute('/privacy/')).toBe('/privacy');
    expect(matchRoute('/terms')).toBe('/terms');
    expect(matchRoute('/terms/')).toBe('/terms');
    expect(matchRoute('/dpa')).toBe('/dpa');
    expect(matchRoute('/dpa/')).toBe('/dpa');
    expect(matchRoute('/research-data')).toBe('/research-data');
    expect(matchRoute('/research-data/')).toBe('/research-data');
    expect(matchRoute('/retention')).toBe('/retention');
    expect(matchRoute('/retention/')).toBe('/retention');
    expect(matchRoute('/profile')).toBe('/profile');
    expect(matchRoute('/settings')).toBe('/settings');
  });

  it('resolves the academy catalog and lesson routes', () => {
    expect(matchRoute('/learn')).toBe('/learn');
    expect(matchRoute('/learn/')).toBe('/learn');
    expect(matchRoute('/learn/foundations/how-root-works')).toBe('/learn/foundations/how-root-works');
    expect(matchRoute('/learn/foundations/how-root-works/')).toBe('/learn/foundations/how-root-works');
    expect(matchRoute('/learn/foundations/how-root-works?from=home#takeaway')).toBe(
      '/learn/foundations/how-root-works',
    );
  });

  it('resolves the signed-in account pages with their query string intact to the route', () => {
    expect(matchRoute('/settings?tab=ai')).toBe('/settings');
    expect(matchRoute('/settings/?tab=billing')).toBe('/settings');
    expect(matchRoute('/profile/')).toBe('/profile');
  });

  it('resolves the legal page aliases to their canonical routes', () => {
    expect(matchRoute('/terms-of-service')).toBe('/terms');
    expect(matchRoute('/subprocessors')).toBe('/dpa');
    expect(matchRoute('/data-processing-agreement')).toBe('/dpa');
    expect(matchRoute('/research-guidance')).toBe('/research-data');
    expect(matchRoute('/retention-policy')).toBe('/retention');
  });

  it('ignores a query string or hash when picking the route', () => {
    expect(matchRoute('/auth/login?next=%2Finvite%3Ftoken%3Dabc')).toBe('/auth/login');
    expect(matchRoute('/auth/register?next=%2Finvite')).toBe('/auth/register');
    expect(matchRoute('/privacy#your-data')).toBe('/privacy');
    expect(matchRoute('/terms#plans')).toBe('/terms');
    expect(matchRoute('/retention?from=privacy')).toBe('/retention');
  });

  it('falls back to the landing page for anything unknown', () => {
    expect(matchRoute('/nope')).toBe('/');
  });
});
