// @vitest-environment node
import Database from 'better-sqlite3';
import { createOTP } from '@better-auth/utils/otp';
import { base32 } from '@better-auth/utils/base32';
import { beforeEach, describe, expect, it } from 'vitest';

import { createAuth } from '../auth';
import { ensureSchema } from '../schema';

const ORIGIN = 'http://localhost:5173';
const BASE = 'http://localhost:3001/api/auth';
const PASSWORD = 'correct-horse-battery';

let db: Database.Database;
let auth: ReturnType<typeof createAuth>;

beforeEach(() => {
  db = new Database(':memory:');
  ensureSchema(db);
  auth = createAuth({ database: db, appUrl: ORIGIN, validateSchema: false });
});

function cookieHeader(res: Response, previous = ''): string {
  const jar = new Map<string, string>();
  for (const part of previous.split('; ').filter(Boolean)) {
    const [name, ...rest] = part.split('=');
    jar.set(name!, rest.join('='));
  }
  for (const raw of res.headers.getSetCookie()) {
    const pair = raw.split(';')[0]!;
    const [name, ...rest] = pair.split('=');
    jar.set(name!, rest.join('='));
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function call(
  path: string,
  { method = 'POST', body, cookie = '' }: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<Response> {
  return auth.handler(
    new Request(`${BASE}${path}`, {
      method,
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

async function signUp(email: string): Promise<string> {
  const res = await call('/sign-up/email', {
    body: { name: 'Ada Lovelace', email, password: PASSWORD },
  });
  expect(res.status).toBe(200);
  return cookieHeader(res);
}

async function totpFor(uri: string): Promise<string> {
  // The otpauth URI carries the Base32-encoded secret; HMAC uses the raw bytes.
  const encoded = new URL(uri).searchParams.get('secret')!;
  const secret = new TextDecoder().decode(base32.decode(encoded));
  return createOTP(secret, { digits: 6, period: 30 }).totp();
}

describe('two-factor authentication flow', () => {
  it('enables TOTP only after verifying a code, then requires it to sign in', async () => {
    const email = 'ada@example.com';
    let cookie = await signUp(email);

    // Enable creates an unverified secret and backup codes; MFA stays off.
    const enableRes = await call('/two-factor/enable', { body: { password: PASSWORD }, cookie });
    expect(enableRes.status).toBe(200);
    const enabled = (await enableRes.json()) as { method: string; totpURI: string; backupCodes: string[] };
    expect(enabled.method).toBe('totp');
    expect(enabled.totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(enabled.backupCodes).toHaveLength(10);
    const dbUser = () => db.prepare('SELECT twoFactorEnabled FROM "user" WHERE email = ?').get(email) as {
      twoFactorEnabled: number | null;
    };
    expect(Boolean(dbUser().twoFactorEnabled)).toBe(false);
    // The secret is stored encrypted, not as the raw Base32 key.
    const stored = db.prepare('SELECT secret, backupCodes FROM "twoFactor"').get() as {
      secret: string;
      backupCodes: string;
    };
    const rawSecret = new URL(enabled.totpURI).searchParams.get('secret')!;
    expect(stored.secret).not.toContain(rawSecret);
    expect(stored.backupCodes).not.toContain(enabled.backupCodes[0]!);

    // A wrong code is refused and leaves MFA off.
    const badVerify = await call('/two-factor/verify-totp', {
      body: { code: '000000' },
      cookie,
    });
    expect(badVerify.status).toBe(401);
    expect(Boolean(dbUser().twoFactorEnabled)).toBe(false);

    // Verifying a real code turns MFA on and rotates the session.
    const verifyEnable = await call('/two-factor/verify-totp', {
      body: { code: await totpFor(enabled.totpURI) },
      cookie,
    });
    expect(verifyEnable.status).toBe(200);
    cookie = cookieHeader(verifyEnable, cookie);
    expect(Boolean(dbUser().twoFactorEnabled)).toBe(true);

    // A fresh password sign-in stops at the challenge and issues no session.
    const signInRes = await call('/sign-in/email', { body: { email, password: PASSWORD } });
    expect(signInRes.status).toBe(200);
    expect(await signInRes.clone().json()).toMatchObject({ twoFactorRedirect: true });
    let challengeCookie = cookieHeader(signInRes);
    expect(challengeCookie).toContain('better-auth.two_factor=');

    const preSession = await call('/get-session', { method: 'GET', cookie: challengeCookie });
    expect(await preSession.json()).toBeNull();

    // Finishing with the TOTP code creates the session.
    const verifyRes = await call('/two-factor/verify-totp', {
      body: { code: await totpFor(enabled.totpURI) },
      cookie: challengeCookie,
    });
    expect(verifyRes.status).toBe(200);
    const sessionCookie = cookieHeader(verifyRes, challengeCookie);
    expect(sessionCookie).toContain('better-auth.session_token=');
    const session = await call('/get-session', { method: 'GET', cookie: sessionCookie });
    const sessionBody = await session.json();
    expect(sessionBody.user.email).toBe(email);
    expect(sessionBody.user.twoFactorEnabled).toBe(true);

    // A backup code works once and is then rejected.
    const secondSignIn = await call('/sign-in/email', { body: { email, password: PASSWORD } });
    challengeCookie = cookieHeader(secondSignIn);
    const code = enabled.backupCodes[0]!;
    const backupRes = await call('/two-factor/verify-backup-code', {
      body: { code },
      cookie: challengeCookie,
    });
    expect(backupRes.status).toBe(200);
    expect(cookieHeader(backupRes, challengeCookie)).toContain('better-auth.session_token=');

    const thirdSignIn = await call('/sign-in/email', { body: { email, password: PASSWORD } });
    challengeCookie = cookieHeader(thirdSignIn);
    const reused = await call('/two-factor/verify-backup-code', { body: { code }, cookie: challengeCookie });
    expect(reused.status).toBe(401);

    // Turning MFA off needs the right password.
    const wrongPassword = await call('/two-factor/disable', { body: { password: 'nope' }, cookie: sessionCookie });
    expect(wrongPassword.status).toBe(400);
    expect(Boolean(dbUser().twoFactorEnabled)).toBe(true);

    const disableRes = await call('/two-factor/disable', {
      body: { password: PASSWORD },
      cookie: sessionCookie,
    });
    expect(disableRes.status).toBe(200);
    expect(Boolean(dbUser().twoFactorEnabled)).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM "twoFactor"').get()).toEqual({ n: 0 });

    // Without MFA, a normal sign-in issues a session straight away.
    const plainSignIn = await call('/sign-in/email', { body: { email, password: PASSWORD } });
    const plainBody = await plainSignIn.json();
    expect(plainBody.twoFactorRedirect).toBeUndefined();
    expect(plainBody.user.twoFactorEnabled).toBe(false);
    expect(cookieHeader(plainSignIn)).toContain('better-auth.session_token=');
  });
});
