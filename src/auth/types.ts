export interface AuthUser {
  readonly id: string;
  readonly email: string;
  readonly name?: string;
  /** Whether TOTP two-factor authentication is switched on for this account. */
  readonly twoFactorEnabled: boolean;
}

export interface AuthState {
  readonly user: AuthUser | null;
  readonly isAuthenticated: boolean;
  readonly isLoading: boolean;
}

/** What a successful password check still needs before a session is issued. */
export interface SignInResult {
  readonly requiresTwoFactor: boolean;
}
