import { NextResponse } from 'next/server';
import { rejectIfCrossOrigin } from '../../../../lib/requestOrigin.ts';
import { getSupabase } from '../../../../lib/supabase';
import { hashPassword, passwordNeedsRehash, verifyPassword } from '../../../../lib/cryptoPin';
import { upgradeStoredHash } from '../../../../lib/hashUpgrade';
import { createSession, hasTrustedLoginDevice, revokeAllSessions } from '../../../../lib/cookies';
import { toPublicAccount } from '../../../../lib/publicAccount';
import { apiErrorBody } from '../../../../lib/apiError';
import {
  consumeEmailVerificationCode,
  issueEmailVerificationCode,
} from '../../../../lib/emailVerify.ts';
import {
  clearFailedLogins,
  loginLockState,
  loginLockedMessage,
  LOGIN_LOCKED,
  recordFailedLogin,
} from '../../../../lib/loginAttempts.ts';
import { closureOf, isMissingClosureColumn } from '../../../../lib/accountClosure.ts';
import { clientIpKey } from '../../../../lib/clientIp.ts';

const ROUTE = 'POST /api/auth/login';

/**
 * What an unknown email (or an account with no password) is checked against:
 * a v2 hash, built once per server instance on first use. verifyPassword
 * brings every stored format to the cost of a v2 check (web/lib/cryptoPin.ts),
 * so a failed login takes the same time whether the email is unknown or the
 * account is on an old v1 hash or a current one.
 */
let dummyHash: Promise<string> | null = null;
function dummyPasswordHash(): Promise<string> {
  if (!dummyHash) {
    dummyHash = hashPassword('flizy-login-timing-dummy');
    // A failed build is not kept: a cached rejection would answer every
    // unknown email with a 500 instead of the 401 an account gets.
    dummyHash.catch(() => {
      dummyHash = null;
    });
  }
  return dummyHash;
}

function lockedResponse(retryAfterText: string) {
  return NextResponse.json(
    { error: loginLockedMessage(retryAfterText), code: LOGIN_LOCKED },
    { status: 429 }
  );
}

export async function POST(req: Request) {
  const denied = rejectIfCrossOrigin(req);
  if (denied) return denied;
  try {
    const body = await req.json();
    const email = String(body.email || '')
      .trim()
      .toLowerCase();
    const password = String(body.password || '');
    const code = String(body.code || '').replace(/\D/g, '');

    const supabase = getSupabase();
    const ipKey = clientIpKey(req.headers);

    if (email) {
      const lock = await loginLockState(supabase, email, ipKey);
      if (lock.locked && lock.retryAfterText) {
        return lockedResponse(lock.retryAfterText);
      }
    }

    let { data, error } = await supabase
      .from('accounts')
      .select('id, email, email_verified_at, password_hash, display_name, deleted_at, deactivated_at')
      .eq('email', email)
      .maybeSingle();

    if (error && isMissingClosureColumn(error)) {
      const retry = await supabase
        .from('accounts')
        .select('id, email, email_verified_at, password_hash, display_name')
        .eq('email', email)
        .maybeSingle();
      data = retry.data ? { ...retry.data, deleted_at: null, deactivated_at: null } : null;
      error = retry.error;
    }

    // An account lookup that fails must not describe the accounts table to
    // whoever is trying to log in.
    if (error) {
      return NextResponse.json(apiErrorBody(ROUTE, error), { status: 500 });
    }
    // Deliberately identical whether the email is unknown or the password is
    // wrong: this one stays as written. Unknown addresses still pay scrypt so
    // the 401 is not the cheap path, then they climb the same lockout ladder.
    const stored = data?.password_hash || (await dummyPasswordHash());
    const matches = await verifyPassword(password, stored);
    if (!data?.password_hash || !matches) {
      if (email) {
        const recorded = await recordFailedLogin(supabase, email, ipKey);
        if (recorded.retryAfterText) {
          return lockedResponse(recorded.retryAfterText);
        }
      }
      return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
    }
    // The password is right. One still in the old format is rewritten, best effort.
    if (passwordNeedsRehash(stored)) {
      await upgradeStoredHash(supabase, data.id, 'password_hash', stored, () => hashPassword(password));
    }

    /*
     * An unrecognised browser needs the emailed code on every runtime. A local
     * build has no mail transport, so issueEmailVerificationCode returns the
     * code as `devCode` there and LoginForm shows it; the step itself is never
     * skipped, so development exercises the same path production does.
     */
    const remembered = await hasTrustedLoginDevice(data.id);
    if (!remembered && !code) {
      const issued = await issueEmailVerificationCode({
        accountId: data.id,
        email: data.email,
        purpose: 'login',
      });
      if (!issued.ok) {
        return NextResponse.json(
          { error: issued.error, code: issued.code || 'LOGIN_CODE' },
          { status: issued.status }
        );
      }
      return NextResponse.json({
        needsCode: true,
        email: data.email,
        ...(issued.devCode ? { devCode: issued.devCode } : {}),
      });
    }

    if (!remembered && code) {
      const consumed = await consumeEmailVerificationCode({
        accountId: data.id,
        email: data.email,
        purpose: 'login',
        code,
      });
      if (!consumed.ok) {
        return NextResponse.json(
          { error: consumed.error, code: consumed.code || 'LOGIN_CODE' },
          { status: consumed.status }
        );
      }
    }

    if (closureOf(data) !== 'open') {
      // Drop every old session before the pause flag clears. A revoke that
      // failed at deactivate would otherwise start working again the moment
      // this update lands, and this request has not created its own row yet.
      // The same sign-in clears an older deleted_at, so the email comes back
      // to this row rather than a new one.
      try {
        await revokeAllSessions(data.id);
      } catch (err) {
        return NextResponse.json(apiErrorBody(ROUTE, err), { status: 500 });
      }
      const { data: restored, error: restoreError } = await supabase
        .from('accounts')
        .update({ deactivated_at: null, deleted_at: null })
        .eq('id', data.id)
        .select('id')
        .maybeSingle();
      if (restoreError && !isMissingClosureColumn(restoreError)) {
        return NextResponse.json(apiErrorBody(ROUTE, restoreError), { status: 500 });
      }
      if (!restoreError && !restored) {
        return NextResponse.json(apiErrorBody(ROUTE, new Error('restore matched no row')), { status: 500 });
      }
    }

    await createSession(data.id);
    await clearFailedLogins(supabase, email, ipKey);
    return NextResponse.json({
      account: toPublicAccount({
        email: data.email,
        email_verified_at: data.email_verified_at,
        display_name: data.display_name,
      }),
    });
  } catch (err) {
    return NextResponse.json(apiErrorBody(ROUTE, err), { status: 500 });
  }
}
