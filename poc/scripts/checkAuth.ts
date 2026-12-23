/**
 * Checks the account helpers (plan 09, step 1) against a throwaway database:
 * password hash and rule, users and email case, sessions and expiry, one-time tokens, settings.
 *
 * Usage: npm run check:auth
 */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Point db.ts at a temp file before it is imported.
const DB_FILE = join(tmpdir(), `wayfinder-check-auth-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_FILE;

const { db, HttpError } = await import('../server/db.ts');
const auth = await import('../server/auth.ts');
const { DEFAULT_EDITOR_SETTINGS } = await import('../src/core/settings.ts');

let failed = false;

function check(label: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`);
  if (!ok) failed = true;
}

/** The HTTP status of the error thrown by fn, or null if it did not throw an HttpError. */
function statusOf(fn: () => unknown): number | null {
  try {
    fn();
    return null;
  } catch (err) {
    return err instanceof HttpError ? err.status : null;
  }
}

const PAST = '2000-01-01T00:00:00.000Z';
const PW = 'garden-path-42';

try {
  // Passwords
  const stored = auth.hashPassword(PW);
  check('hash then verify', stored.startsWith('scrypt$') && auth.verifyPassword(PW, stored));
  check('wrong password fails', !auth.verifyPassword('garden-path-43', stored));
  check(
    'malformed stored hash returns false',
    !auth.verifyPassword(PW, '') &&
      !auth.verifyPassword(PW, 'scrypt$zz$zz') &&
      !auth.verifyPassword(PW, 'bcrypt$abc$def') &&
      !auth.verifyPassword(PW, stored + '$extra') &&
      !auth.verifyPassword(PW, stored.slice(0, -2)),
  );
  check('rule: too short', auth.passwordProblem('a1!') === auth.PASSWORD_RULE);
  check('rule: no number', auth.passwordProblem('garden-path-xx') === auth.PASSWORD_RULE);
  check('rule: no symbol', auth.passwordProblem('gardenpath42') === auth.PASSWORD_RULE);
  check('rule: valid password', auth.passwordProblem(PW) === null);

  // Users
  const ann = auth.createUser({ name: '  Ann Example ', email: '  MiXeD@Example.com ', password: PW });
  check('createUser lower-cases email', ann.email === 'mixed@example.com' && ann.name === 'Ann Example');
  check('createUser is unconfirmed by default', ann.emailVerifiedAt === null);
  check('findUserByEmail ignores case and spaces', auth.findUserByEmail('  MiXeD@Example.com ')?.id === ann.id);
  check('user never includes the password hash', !('password_hash' in ann) && !('passwordHash' in ann));
  check('duplicate email → 409', statusOf(() => auth.createUser({ name: 'Ann 2', email: 'mixed@EXAMPLE.com', password: PW })) === 409);
  check('bad email → 400', statusOf(() => auth.createUser({ name: 'X', email: 'not-an-email', password: PW })) === 400);
  check('empty name → 400', statusOf(() => auth.createUser({ name: '   ', email: 'x@example.com', password: PW })) === 400);
  check('weak password → 400', statusOf(() => auth.createUser({ name: 'X', email: 'x@example.com', password: 'short' })) === 400);
  check('checkLogin right password', auth.checkLogin('MIXED@example.com', PW)?.id === ann.id);
  check('checkLogin wrong password → null', auth.checkLogin('mixed@example.com', 'garden-path-99') === null);
  check('checkLogin unknown email → null', auth.checkLogin('nobody@example.com', PW) === null);

  const bob = auth.createUser({ name: 'Bob', email: 'bob@example.com', password: PW, verified: true });
  check('verified: true sets emailVerifiedAt', typeof bob.emailVerifiedAt === 'string');
  check('updateUser to a taken email → 409', statusOf(() => auth.updateUser(bob.id, { email: 'Mixed@example.com' })) === 409);
  const bob2 = auth.updateUser(bob.id, { name: 'Bobby', email: ' Bobby@Example.com' });
  check('updateUser changes name and email', bob2.name === 'Bobby' && bob2.email === 'bobby@example.com');

  // Sessions
  const token = auth.createSession(ann.id);
  check('session token works', auth.sessionUser(token)?.id === ann.id);
  check('session stores only the hash', !!db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(auth.hashToken(token)));
  check('missing / unknown session → null', auth.sessionUser(undefined) === null && auth.sessionUser('nope') === null);
  const old = auth.createSession(ann.id);
  db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(PAST, auth.hashToken(old));
  check('expired session → null', auth.sessionUser(old) === null);
  check('expired session row is deleted', !db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(auth.hashToken(old)));
  auth.endSession(token);
  check('endSession signs out', auth.sessionUser(token) === null);

  // Reset tokens
  const reset = auth.createResetToken(ann.id);
  check('reset token works once', auth.useResetToken(reset) === ann.id);
  check('reset token second use → null', auth.useResetToken(reset) === null);
  const oldReset = auth.createResetToken(ann.id);
  db.prepare('UPDATE password_resets SET expires_at = ? WHERE token_hash = ?').run(PAST, auth.hashToken(oldReset));
  check('expired reset token → null', auth.useResetToken(oldReset) === null);

  // setPassword ends sessions
  const s1 = auth.createSession(ann.id);
  const s2 = auth.createSession(ann.id);
  auth.setPassword(ann.id, 'new-garden-77');
  check('setPassword ends every session', auth.sessionUser(s1) === null && auth.sessionUser(s2) === null);
  check('setPassword: new password works, old fails', !!auth.checkLogin(ann.email, 'new-garden-77') && !auth.checkLogin(ann.email, PW));
  check('setPassword rejects a weak password', statusOf(() => auth.setPassword(ann.id, 'weak')) === 400);

  // Verify tokens
  const verify = auth.createVerifyToken(ann.id);
  check('verify token works', auth.useVerifyToken(verify) === ann.id);
  check('verify token sets emailVerifiedAt', typeof auth.getUser(ann.id)?.emailVerifiedAt === 'string');
  check('verify token second use → null', auth.useVerifyToken(verify) === null);
  const oldVerify = auth.createVerifyToken(ann.id);
  db.prepare('UPDATE email_verifications SET expires_at = ? WHERE token_hash = ?').run(PAST, auth.hashToken(oldVerify));
  check('expired verify token → null', auth.useVerifyToken(oldVerify) === null);

  // Settings
  check('settings start as the defaults', JSON.stringify(auth.getUserSettings(ann.id)) === JSON.stringify(DEFAULT_EDITOR_SETTINGS));
  const mine = {
    look: 'light',
    labels: 'all',
    hints: false,
    snap: false,
    rotateSnap: true,
    nudge: 5,
    placeMode: 'drag',
    leftDrag: 'orbit',
    rightDrag: 'pan',
    units: 'ft',
  } as const;
  auth.saveUserSettings(ann.id, mine);
  check('settings save/read round trip', JSON.stringify(auth.getUserSettings(ann.id)) === JSON.stringify(mine));
  auth.saveUserSettings(ann.id, { ...mine, look: 'neon', nudge: 3 } as unknown as typeof mine);
  const coerced = auth.getUserSettings(ann.id);
  check('bad settings fall back to defaults', coerced.look === 'dark' && coerced.nudge === 1 && coerced.units === 'ft');
} catch (err) {
  check('no unexpected error', false, (err as Error).stack ?? String(err));
} finally {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(DB_FILE + suffix, { force: true });
}

console.log(failed ? '\nFAILED' : '\nAll auth checks passed.');
process.exit(failed ? 1 : 0);
