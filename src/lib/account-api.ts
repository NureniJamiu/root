/**
 * Account erasure.
 *
 * The confirmation phrase is checked on the server too; sending it from here is
 * the deliberate second step, not the safeguard.
 */

export interface EraseResult {
  readonly ok: boolean;
  readonly error?: string;
}

export async function eraseAccount(confirm: string): Promise<EraseResult> {
  try {
    const res = await fetch('/api/account', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ confirm }),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: body.error ?? 'Could not erase the account.' };
  } catch {
    return { ok: false, error: 'Could not reach the server.' };
  }
}
