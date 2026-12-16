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

  it('falls back to the landing page for anything unknown', () => {
    expect(matchRoute('/nope')).toBe('/');
  });
});
