/**
 * Checks the HTTP API (plan 09, step 3) through `app.fetch` against a throwaway DB:
 * signup, confirm, login, cookies, map owner checks, same-origin, forgot/reset,
 * settings, profile update, rate limits and public published routes.
 *
 * Usage: npm run check:api
 */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Configure throwaway DB, mail capture and APP_URL before importing the server modules.
const DB_FILE = join(tmpdir(), `wayfinder-check-api-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_FILE;
process.env.MAIL_CAPTURE = '1';
process.env.APP_URL = 'https://example.test';

const { db } = await import('../server/db.ts');
const { app } = await import('../server/api.ts');
const { outbox } = await import('../server/mail.ts');
const { DEFAULT_EDITOR_SETTINGS } = await import('../src/core/settings.ts');

let failed = false;

function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`);
  if (!ok) failed = true;
}

interface ReqOpts {
  cookie?: string;
  body?: unknown;
  rawBody?: Uint8Array;
  origin?: string;
  ip?: string;
}

async function req(method: string, path: string, opts: ReqOpts = {}): Promise<Response> {
  const headers = new Headers();
  if (opts.cookie) headers.set('Cookie', opts.cookie);
  if (opts.origin) headers.set('Origin', opts.origin);
  if (opts.ip) headers.set('X-Forwarded-For', opts.ip);
  let body: BodyInit | undefined;
  if (opts.rawBody) {
    body = opts.rawBody as Uint8Array<ArrayBuffer>;
  } else if (opts.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.body);
  }
  return app.fetch(new Request(`http://x${path}`, { method, headers, body }));
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

/** Pulls the `wf_session=...` pair out of `Set-Cookie`. */
function extractCookie(res: Response): string {
  const sc = res.headers.get('set-cookie') ?? '';
  const m = /wf_session=([^;]+)/.exec(sc);
  return m ? `wf_session=${m[1]}` : '';
}

function tokenFromText(text: string): string {
  const m = /[?&]token=([^\s]+)/.exec(text);
  return m ? decodeURIComponent(m[1]) : '';
}

// Tiny valid PNG header (enough for sniffImage).
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PW1 = 'garden-path-42';
const PW2 = 'meadow-walk-99';

try {
  // 1. Signup + verify mail
  const rSignup = await req('POST', '/api/auth/signup', {
    body: { name: 'Ann Example', email: 'Ann@Example.test', password: PW1 },
  });
  check('signup → 201', rSignup.status === 201);
  const verifyMail = outbox.pop();
  const verifyToken = verifyMail ? tokenFromText(verifyMail.text) : '';
  check('signup captures verify email with token', !!verifyMail && verifyMail.to === 'ann@example.test' && !!verifyToken);

  // 2. Login before confirming → 403 unconfirmed
  const rUnconfirmed = await req('POST', '/api/auth/login', {
    body: { email: 'ann@example.test', password: PW1 },
  });
  const unconfirmedBody = await json<{ unconfirmed?: boolean }>(rUnconfirmed);
  check('login before confirm → 403 unconfirmed', rUnconfirmed.status === 403 && unconfirmedBody.unconfirmed === true);

  // Resend for unknown and unconfirmed both answer 200; only unconfirmed gets mail
  const rResendUnknown = await req('POST', '/api/auth/resend', { body: { email: 'ghost@example.test' } });
  check('resend unknown → 200, no mail', rResendUnknown.status === 200 && outbox.length === 0);
  const rResendKnown = await req('POST', '/api/auth/resend', { body: { email: 'ann@example.test' } });
  const resendMail = outbox.pop();
  check('resend unconfirmed → 200 + mail', rResendKnown.status === 200 && !!resendMail);

  // 3. Verify token works once, second use → 400
  const rVerify1 = await req('POST', '/api/auth/verify', { body: { token: verifyToken } });
  const rVerify2 = await req('POST', '/api/auth/verify', { body: { token: verifyToken } });
  check('verify token → 200 then 400', rVerify1.status === 200 && rVerify2.status === 400);

  // 4. Login wrong → 401, right → 200 + cookie flags
  const rWrong = await req('POST', '/api/auth/login', {
    body: { email: 'ann@example.test', password: 'wrong-password-1!' },
  });
  check('login wrong password → 401', rWrong.status === 401);

  const rLogin = await req('POST', '/api/auth/login', {
    body: { email: 'ANN@example.test', password: PW1 },
  });
  const setCookie = rLogin.headers.get('set-cookie') ?? '';
  const cookie1 = extractCookie(rLogin);
  check(
    'login right → 200 + HttpOnly/Secure/SameSite=Lax cookie',
    rLogin.status === 200 &&
      !!cookie1 &&
      /HttpOnly/i.test(setCookie) &&
      /Secure/i.test(setCookie) &&
      /SameSite=Lax/i.test(setCookie),
  );

  // 5. /auth/me with and without cookie
  const rMeNo = await req('GET', '/api/auth/me');
  const rMeYes = await req('GET', '/api/auth/me', { cookie: cookie1 });
  check(
    '/auth/me returns null without cookie and user with cookie',
    rMeNo.status === 200 &&
      (await json<{ user: unknown }>(rMeNo)).user === null &&
      rMeYes.status === 200 &&
      (await json<{ user: { email: string } }>(rMeYes)).user?.email === 'ann@example.test',
  );

  // 6. /maps without cookie → 401
  const rMapsNo = await req('GET', '/api/maps');
  check('/maps without cookie → 401', rMapsNo.status === 401);

  // 7. Create map → 201, list shows it
  const rCreate = await req('POST', '/api/maps', { cookie: cookie1, body: { name: 'Ann Hall' } });
  const map1 = await json<{ id: string; name: string; floors: unknown[]; blocks: unknown[]; settings: unknown }>(rCreate);
  const rList1 = await req('GET', '/api/maps', { cookie: cookie1 });
  const list1 = await json<Array<{ id: string }>>(rList1);
  check('create map → 201 and list shows it', rCreate.status === 201 && list1.some((m) => m.id === map1.id));

  // 8. Second user cannot access first user's map (all 404) and doesn't see it in list
  await req('POST', '/api/auth/signup', {
    body: { name: 'Bob Example', email: 'bob@example.test', password: PW1 },
  });
  const bobToken = tokenFromText(outbox.pop()?.text ?? '');
  await req('POST', '/api/auth/verify', { body: { token: bobToken } });
  const rBobLogin = await req('POST', '/api/auth/login', {
    body: { email: 'bob@example.test', password: PW1 },
  });
  const cookie2 = extractCookie(rBobLogin);

  const rList2 = await req('GET', '/api/maps', { cookie: cookie2 });
  const list2 = await json<Array<{ id: string }>>(rList2);
  check('second user does not see first user map in list', rList2.status === 200 && list2.length === 0);

  const bobProbes = await Promise.all([
    req('GET', `/api/maps/${map1.id}`, { cookie: cookie2 }),
    req('PUT', `/api/maps/${map1.id}`, { cookie: cookie2, body: map1 }),
    req('DELETE', `/api/maps/${map1.id}`, { cookie: cookie2 }),
    req('GET', `/api/maps/${map1.id}/publish`, { cookie: cookie2 }),
    req('POST', `/api/maps/${map1.id}/publish`, { cookie: cookie2, body: {} }),
    req('DELETE', `/api/maps/${map1.id}/publish`, { cookie: cookie2 }),
    req('POST', `/api/maps/${map1.id}/archive`, { cookie: cookie2 }),
    req('DELETE', `/api/maps/${map1.id}/archive`, { cookie: cookie2 }),
    req('POST', `/api/maps/${map1.id}/images`, { cookie: cookie2, rawBody: PNG_BYTES }),
  ]);
  check(
    'second user gets 404 on every map route of first user',
    bobProbes.every((r) => r.status === 404),
    `statuses: ${bobProbes.map((r) => r.status).join(', ')}`,
  );

  // 9. Publish and check public endpoint works with NO cookie
  const rPub = await req('POST', `/api/maps/${map1.id}/publish`, { cookie: cookie1, body: {} });
  const pubInfo = await json<{ publishId: string | null }>(rPub);
  const rPublic = await req('GET', `/api/public/${pubInfo.publishId}`);
  check('public map works without cookie after publishing', rPub.status === 200 && !!pubInfo.publishId && rPublic.status === 200);

  // 10. Same-origin check
  const rBadOrigin = await req('POST', '/api/maps', {
    cookie: cookie1,
    origin: 'https://evil.test',
    body: { name: 'Evil' },
  });
  const rGoodOrigin = await req('POST', '/api/maps', {
    cookie: cookie1,
    origin: 'https://example.test',
    body: { name: 'Good Origin Map' },
  });
  check('wrong Origin → 403, matching Origin → 201', rBadOrigin.status === 403 && rGoodOrigin.status === 201);

  // 11. Forgot for unknown and known email: both 200, only known gets mail
  outbox.length = 0;
  const rForgotUnknown = await req('POST', '/api/auth/forgot', { body: { email: 'nobody@example.test' } });
  check('forgot unknown → 200, no mail', rForgotUnknown.status === 200 && outbox.length === 0);
  const rForgotKnown = await req('POST', '/api/auth/forgot', { body: { email: 'ann@example.test' } });
  const resetMail = outbox.pop();
  const resetToken = resetMail ? tokenFromText(resetMail.text) : '';
  check('forgot known → 200 + reset email with token', rForgotKnown.status === 200 && !!resetToken);

  // 12. Reset with weak password → 400 and token still works after
  const rResetWeak = await req('POST', '/api/auth/reset', { body: { token: resetToken, password: 'short' } });
  check('reset with weak password → 400', rResetWeak.status === 400);

  const rResetOk = await req('POST', '/api/auth/reset', { body: { token: resetToken, password: PW2 } });
  const changedMail = outbox.pop();
  check('reset with valid password → 200 + password-changed mail', rResetOk.status === 200 && !!changedMail);

  // Old session is now invalid; old password fails; new password works
  const rOldSession = await req('GET', '/api/maps', { cookie: cookie1 });
  const rOldPw = await req('POST', '/api/auth/login', { body: { email: 'ann@example.test', password: PW1 }, ip: '198.51.100.2' });
  const rNewPw = await req('POST', '/api/auth/login', { body: { email: 'ann@example.test', password: PW2 }, ip: '198.51.100.2' });
  const cookie1New = extractCookie(rNewPw);
  check(
    'after reset: old session → 401, old pw → 401, new pw → 200',
    rOldSession.status === 401 && rOldPw.status === 401 && rNewPw.status === 200 && !!cookie1New,
  );

  // 13. Settings GET defaults ({ settings, saved: false }), PUT junk cleaned, PUT valid round-trips ({ settings, saved: true })
  const rSetDef = await req('GET', '/api/me/settings', { cookie: cookie1New });
  const setDefBody = await json<{ settings: unknown; saved: boolean }>(rSetDef);
  check(
    'GET /me/settings returns defaults with saved: false',
    rSetDef.status === 200 &&
      setDefBody.saved === false &&
      JSON.stringify(setDefBody.settings) === JSON.stringify(DEFAULT_EDITOR_SETTINGS),
  );
  const rSetJunk = await req('PUT', '/api/me/settings', {
    cookie: cookie1New,
    body: { look: 'neon', nudge: 99, units: 'ft', snap: false },
  });
  const cleaned = await json<{ look: string; nudge: number; units: string; snap: boolean }>(rSetJunk);
  check(
    'PUT /me/settings cleans junk values',
    rSetJunk.status === 200 && cleaned.look === 'dark' && cleaned.nudge === 1 && cleaned.units === 'ft' && cleaned.snap === false,
  );
  const custom = {
    look: 'light',
    labels: 'all',
    hints: false,
    snap: false,
    rotateSnap: false,
    nudge: 2,
    placeMode: 'drag',
    leftDrag: 'orbit',
    rightDrag: 'pan',
    units: 'ft',
  };
  await req('PUT', '/api/me/settings', { cookie: cookie1New, body: custom });
  const rSetBack = await req('GET', '/api/me/settings', { cookie: cookie1New });
  const setBackBody = await json<{ settings: unknown; saved: boolean }>(rSetBack);
  check(
    'PUT/GET /me/settings round-trip with saved: true',
    setBackBody.saved === true && JSON.stringify(setBackBody.settings) === JSON.stringify(custom),
  );

  // 14. PUT /me with wrong currentPassword → 401, right → name changes
  const rMeWrong = await req('PUT', '/api/me', {
    cookie: cookie1New,
    body: { name: 'Nope', currentPassword: 'wrong-password-1!' },
  });
  const rMeRight = await req('PUT', '/api/me', {
    cookie: cookie1New,
    body: { name: 'Ann Updated', currentPassword: PW2 },
  });
  const meUpdated = await json<{ user: { name: string } }>(rMeRight);
  check(
    'PUT /me: wrong currentPassword → 401, right → updates name',
    rMeWrong.status === 401 && rMeRight.status === 200 && meUpdated.user?.name === 'Ann Updated',
  );

  // 15. Logout ends session
  const rLogout = await req('POST', '/api/auth/logout', { cookie: cookie1New });
  const rAfterLogout = await req('GET', '/api/maps', { cookie: cookie1New });
  check('logout → 204 and invalidates session', rLogout.status === 204 && rAfterLogout.status === 401);

  // 16. Rate limit: 11 wrong logins for one email → the 11th is 429
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) {
    const r = await req('POST', '/api/auth/login', {
      body: { email: 'ratelimit@example.test', password: 'wrong-password-1!' },
      ip: `203.0.113.${i + 1}`,
    });
    statuses.push(r.status);
  }
  check(
    'rate limit: 10 wrong logins → 401, 11th → 429',
    statuses.slice(0, 10).every((s) => s === 401) && statuses[10] === 429,
    `statuses: ${statuses.join(', ')}`,
  );
} catch (err) {
  check('no unexpected error', false, (err as Error).stack ?? String(err));
} finally {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(DB_FILE + suffix, { force: true });
}

console.log(failed ? '\nFAILED' : '\nAll API checks passed.');
process.exit(failed ? 1 : 0);
