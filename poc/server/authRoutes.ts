/**
 * Account HTTP routes (plan 09, step 3): `/api/auth/*` and `/api/me*`.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  checkLogin,
  cleanSettings,
  createResetToken,
  createUser,
  createVerifyToken,
  endSession,
  findUserByEmail,
  getUser,
  getUserSettings,
  markVerified,
  normEmail,
  passwordProblem,
  saveUserSettings,
  setPassword,
  settingsSaved,
  updateUser,
  useResetToken,
  useVerifyToken,
} from './auth.ts';
import { sendPasswordChangedEmail, sendResetEmail, sendVerifyEmail, trySend } from './mail.ts';
import {
  TOO_MANY_MSG,
  clearSession,
  clientIp,
  currentUser,
  rateLimit,
  requireUser,
  sessionToken,
  startSession,
  str,
} from './guard.ts';
import type { AppEnv } from './guard.ts';

const MIN_MS = 60 * 1000;
const HOUR_MS = 60 * MIN_MS;
const BAD_LINK = 'This link has expired or was already used.';

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const raw: unknown = await c.req.json().catch(() => ({}));
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

// ── /api/auth/* ────────────────────────────────────────────
export const authApp = new Hono<AppEnv>();

authApp.post('/signup', async (c) => {
  if (!rateLimit(`signup:ip:${clientIp(c)}`, 10, HOUR_MS)) return c.json({ error: TOO_MANY_MSG }, 429);
  const body = await jsonBody(c);
  const user = createUser({
    name: str(body.name, 200),
    email: str(body.email, 250),
    password: str(body.password, 250),
  });
  const token = createVerifyToken(user.id);
  trySend(sendVerifyEmail(user.email, user.name, token));
  return c.json({ ok: true }, 201);
});

authApp.post('/verify', async (c) => {
  const body = await jsonBody(c);
  const token = str(body.token, 200);
  if (!token || !useVerifyToken(token)) return c.json({ error: BAD_LINK }, 400);
  return c.json({ ok: true });
});

authApp.post('/resend', async (c) => {
  const body = await jsonBody(c);
  const email = normEmail(str(body.email, 250));
  if (!rateLimit(`resend:ip:${clientIp(c)}`, 20, HOUR_MS) || (email && !rateLimit(`resend:email:${email}`, 5, HOUR_MS))) {
    return c.json({ error: TOO_MANY_MSG }, 429);
  }
  if (email) {
    const user = findUserByEmail(email);
    if (user && !user.emailVerifiedAt) {
      trySend(sendVerifyEmail(user.email, user.name, createVerifyToken(user.id)));
    }
  }
  return c.json({ ok: true });
});

authApp.post('/login', async (c) => {
  const body = await jsonBody(c);
  const email = normEmail(str(body.email, 250));
  const password = str(body.password, 250);
  if (
    !rateLimit(`login:ip:${clientIp(c)}`, 10, 15 * MIN_MS) ||
    (email && !rateLimit(`login:email:${email}`, 10, 15 * MIN_MS))
  ) {
    return c.json({ error: TOO_MANY_MSG }, 429);
  }
  const user = checkLogin(email, password);
  if (!user) return c.json({ error: 'Wrong email or password.' }, 401);
  if (!user.emailVerifiedAt) return c.json({ error: 'Confirm your email first.', unconfirmed: true }, 403);
  startSession(c, user.id);
  return c.json({ user });
});

authApp.post('/logout', (c) => {
  const token = sessionToken(c);
  if (token) endSession(token);
  clearSession(c);
  return c.body(null, 204);
});

authApp.get('/me', (c) => c.json({ user: currentUser(c) }));

authApp.post('/forgot', async (c) => {
  const body = await jsonBody(c);
  const email = normEmail(str(body.email, 250));
  if (!rateLimit(`forgot:ip:${clientIp(c)}`, 20, HOUR_MS) || (email && !rateLimit(`forgot:email:${email}`, 5, HOUR_MS))) {
    return c.json({ error: TOO_MANY_MSG }, 429);
  }
  if (email) {
    const user = findUserByEmail(email);
    if (user) trySend(sendResetEmail(user.email, user.name, createResetToken(user.id)));
  }
  return c.json({ ok: true });
});

authApp.post('/reset', async (c) => {
  if (!rateLimit(`reset:ip:${clientIp(c)}`, 20, HOUR_MS)) return c.json({ error: TOO_MANY_MSG }, 429);
  const body = await jsonBody(c);
  const token = str(body.token, 200);
  const password = str(body.password, 250);
  // Check the password rule first so a weak password does not burn the one-time token.
  const problem = passwordProblem(password);
  if (problem) return c.json({ error: problem }, 400);
  const userId = token ? useResetToken(token) : null;
  if (!userId) return c.json({ error: BAD_LINK }, 400);
  setPassword(userId, password);
  markVerified(userId);
  const user = getUser(userId);
  if (user) trySend(sendPasswordChangedEmail(user.email, user.name));
  return c.json({ ok: true });
});

// ── /api/me* ───────────────────────────────────────────────
export const meApp = new Hono<AppEnv>();
meApp.use('*', requireUser);

meApp.get('/settings', (c) => {
  const id = c.get('user').id;
  return c.json({ settings: getUserSettings(id), saved: settingsSaved(id) });
});

meApp.put('/settings', async (c) => {
  const body = await jsonBody(c);
  const settings = cleanSettings(body);
  saveUserSettings(c.get('user').id, settings);
  return c.json(settings);
});

meApp.put('/', async (c) => {
  const me = c.get('user');
  if (!rateLimit(`me:user:${me.id}`, 10, 15 * MIN_MS)) return c.json({ error: TOO_MANY_MSG }, 429);
  const body = await jsonBody(c);
  const currentPassword = str(body.currentPassword, 250);
  if (!checkLogin(me.email, currentPassword)) {
    return c.json({ error: 'Your current password is wrong.' }, 401);
  }

  const newPassword = typeof body.password === 'string' && body.password.length > 0 ? str(body.password, 250) : '';
  if (newPassword) {
    const problem = passwordProblem(newPassword);
    if (problem) return c.json({ error: problem }, 400);
  }

  const patch: { name?: string; email?: string } = {};
  if (body.name !== undefined) patch.name = str(body.name, 200);
  if (body.email !== undefined) patch.email = str(body.email, 250);
  const updated = patch.name !== undefined || patch.email !== undefined ? updateUser(me.id, patch) : me;

  if (newPassword) {
    setPassword(me.id, newPassword);
    startSession(c, me.id);
    trySend(sendPasswordChangedEmail(updated.email, updated.name));
  }
  return c.json({ user: updated });
});
