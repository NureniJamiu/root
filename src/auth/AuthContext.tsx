import React, { createContext, useContext, useMemo, useCallback } from 'react';
import type { AuthState, AuthUser, SignInResult } from './types';
import { authClient } from '../lib/auth-client';

interface AuthContextValue extends AuthState {
  signIn: (email: string, password: string) => Promise<SignInResult>;
  signOut: () => Promise<void>;
  /** Ask the server for the current session again (after a profile edit). */
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { readonly children: React.ReactNode }): JSX.Element {
  const { data: session, isPending: isLoading, refetch } = authClient.useSession();

  const user: AuthUser | null = session?.user
    ? {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name ?? undefined,
        twoFactorEnabled: Boolean(session.user.twoFactorEnabled),
      }
    : null;

  const signIn = useCallback(async (email: string, password: string): Promise<SignInResult> => {
    const { data, error } = await authClient.signIn.email({ email, password });
    if (error) {
      throw new Error(error.message ?? 'Sign in failed');
    }
    // With MFA switched on Better Auth issues no session yet: the account
    // still has to pass the second-factor challenge.
    const twoFactor = Boolean((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect);
    return { requiresTwoFactor: twoFactor };
  }, []);

  const signOut = useCallback(async () => {
    await authClient.signOut();
  }, []);

  const refresh = useCallback(async () => {
    await refetch();
  }, [refetch]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isLoading,
      signIn,
      signOut,
      refresh,
    }),
    [user, isLoading, signIn, signOut, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
