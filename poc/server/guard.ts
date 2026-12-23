/**
 * Request guards and helpers for the API (plan 09, step 3):
 * session cookies, requireUser, same-origin check, client IP, rate limiting, string coercion.
 */
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { SESSION_DAYS, createSession, sessionUser } from './auth.ts';
import type { User } from './auth.ts';
import { env } from './env.ts';

export type AppEnv = { Variables: { user: User } };

export const SESSION_COOKIE = 'wf_session';
export const TOO_MANY_MSG = 'Too many tries. Wait a few minutes and try again.';

const COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const,
  path: '/',
};

export function startSession(c: Context, userId: string): void {
  const token = createSession(userId);
  setCookie(c, SESSION_COOKIE, token, { ...COOKIE_OPTS, maxAge: SESSION_DAYS * 86400 });
}

export function clearSession(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, COOKIE_OPTS);
}

export function sessionToken(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

export function currentUser(c: Context): User | null {
  return sessionUser(sessionToken(c));
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: 'Sign in first.' }, 401);
  c.set('user', user);
  await next();
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function expectedOrigin(): string | null {
  try {
    return env.APP_URL ? new URL(env.APP_URL).origin : null;
  } catch {
    return null;
  }
}

/**
 * Blocks cross-site writes on `/api/*`.
 * Browsers always send an `Origin` header on non-GET/HEAD/OPTIONS requests;
 * requests with no `Origin` (e.g. curl or server scripts) pass through.
 */
export const sameOrigin: MiddlewareHandler = async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    const origin = c.req.header('origin');
    if (origin) {
      const expected = expectedOrigin();
      if (!expected || origin !== expected) return c.json({ error: 'Wrong origin.' }, 403);
    }
  }
  await next();
};

/**
 * Client IP from the LAST entry of `X-Forwarded-For`: our proxy (Coolify/Traefik)
 * appends the real peer address on the right; earlier entries can be forged.
 */
export function clientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  if (!xff) return 'local';
  const last = xff.split(',').at(-1)?.trim();
  return last || 'local';
}

// ── In-memory rate limiter ─────────────────────────────────
interface Bucket {
  hits: number[];
  windowMs: number;
}

const buckets = new Map<string, Bucket>();
let limitCalls = 0;

function pruneBuckets(now: number): void {
  for (const [k, b] of buckets) {
    const cutoff = now - b.windowMs;
    while (b.hits.length && b.hits[0] <= cutoff) b.hits.shift();
    if (b.hits.length === 0) buckets.delete(k);
  }
}

/** Returns true when allowed, false when the key has reached `max` hits inside `windowMs`. */
export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  if (++limitCalls % 500 === 0 || buckets.size > 5000) pruneBuckets(now);
  const cutoff = now - windowMs;
  let b = buckets.get(key);
  if (!b) {
    b = { hits: [], windowMs };
    buckets.set(key, b);
  } else {
    b.windowMs = windowMs;
    while (b.hits.length && b.hits[0] <= cutoff) b.hits.shift();
  }
  if (b.hits.length >= max) return false;
  b.hits.push(now);
  return true;
}

/** Coerces a JSON field to a bounded string (non-string → ''). */
export function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}
