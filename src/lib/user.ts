/** Anything that can identify a signed-in person for an avatar. */
export interface UserIdentity {
  readonly name?: string | undefined;
  readonly email: string;
}

/** One or two letters for the round avatar: initials from a name, else the email. */
export function initialsFor(user: UserIdentity): string {
  const source = user.name?.trim() || user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[1]![0]}` : source.slice(0, 2);
  return letters.toUpperCase();
}
