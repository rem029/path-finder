/**
 * Checks the one-time account seed (plan 09, step 6) against a throwaway database:
 * three confirmed users, demo owns all demo maps, Noor & Theo see only their own maps,
 * saved settings match, running seedAccounts() twice is a no-op, and every room on the
 * new maps is reachable from the first room.
 *
 * Usage: npm run check:seed
 */
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MapData } from '../src/core/types.ts';

const DB_FILE = join(tmpdir(), `wayfinder-check-seed-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_FILE;
process.env.MAIL_CAPTURE = '1';
process.env.APP_URL = 'https://example.test';
process.env.DEMO_PASSWORD = 'demo-seed-pass-1!';
process.env.SEED_USER2_PASSWORD = 'noor-seed-pass-2!';
process.env.SEED_USER3_PASSWORD = 'theo-seed-pass-3!';

const { db } = await import('../server/db.ts');
const { app } = await import('../server/api.ts');
const { seedAccounts } = await import('../server/accountSeed.ts');
const { demoMaps } = await import('../server/seed.ts');
const { findRoute } = await import('../src/core/pathfinder.ts');

let failed = false;

function check(label: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `\n      ${detail}` : ''}`);
  if (!ok) failed = true;
}

async function login(email: string, password: string, ip: string): Promise<string> {
  const res = await app.fetch(
    new Request('http://x/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({ email, password }),
    }),
  );
  if (res.status !== 200) throw new Error(`Login failed for ${email}: HTTP ${res.status}`);
  const sc = res.headers.get('set-cookie') ?? '';
  const m = /wf_session=([^;]+)/.exec(sc);
  return m ? `wf_session=${m[1]}` : '';
}

async function getJson<T>(path: string, cookie: string): Promise<T> {
  const res = await app.fetch(new Request(`http://x${path}`, { headers: { Cookie: cookie } }));
  if (res.status !== 200) throw new Error(`GET ${path} returned HTTP ${res.status}`);
  return (await res.json()) as T;
}

try {
  // 1. Three users exist and are confirmed
  const users = db.prepare('SELECT id, email, email_verified_at FROM users ORDER BY email').all() as Array<{
    id: string;
    email: string;
    email_verified_at: string | null;
  }>;
  check(
    'three confirmed seed users exist',
    users.length === 3 &&
      users.map((u) => u.email).join(',') === 'demo@wayfinder.test,noor@wayfinder.test,theo@wayfinder.test' &&
      users.every((u) => typeof u.email_verified_at === 'string'),
  );

  // 2. Every demo map is owned by Demo and no maps have NULL owner_id
  const expectedDemoNames = demoMaps().map((m) => m.name).sort();
  const demoUser = users.find((u) => u.email === 'demo@wayfinder.test')!;
  const orphanCount = (db.prepare('SELECT COUNT(*) AS n FROM maps WHERE owner_id IS NULL').get() as { n: number }).n;
  const demoOwned = (
    db.prepare('SELECT name FROM maps WHERE owner_id = ?').all(demoUser.id) as Array<{ name: string }>
  )
    .map((r) => r.name)
    .sort();
  check(
    'demo owns every demo map and no map has null owner',
    orphanCount === 0 && JSON.stringify(demoOwned) === JSON.stringify(expectedDemoNames),
    `orphans=${orphanCount}, demoOwned=${demoOwned.length}, expected=${expectedDemoNames.length}`,
  );

  // 3. Log in as each user and verify GET /api/maps isolation
  const demoCookie = await login('demo@wayfinder.test', process.env.DEMO_PASSWORD!, '198.51.100.10');
  const noorCookie = await login('noor@wayfinder.test', process.env.SEED_USER2_PASSWORD!, '198.51.100.11');
  const theoCookie = await login('theo@wayfinder.test', process.env.SEED_USER3_PASSWORD!, '198.51.100.12');

  const demoList = await getJson<Array<{ id: string; name: string }>>('/api/maps', demoCookie);
  const noorList = await getJson<Array<{ id: string; name: string }>>('/api/maps', noorCookie);
  const theoList = await getJson<Array<{ id: string; name: string }>>('/api/maps', theoCookie);

  check('Demo GET /api/maps returns all demo maps', demoList.length === expectedDemoNames.length);
  check(
    'Noor GET /api/maps returns only Willow Clinic and Pebble Library',
    JSON.stringify(noorList.map((m) => m.name).sort()) === JSON.stringify(['Pebble Library', 'Willow Clinic']),
  );
  check(
    'Theo GET /api/maps returns only Harbor Lane Studios',
    JSON.stringify(theoList.map((m) => m.name)) === JSON.stringify(['Harbor Lane Studios']),
  );

  // 4. Settings match for Demo (unsaved), Noor (light/ft/orbit/hints off) and Theo (snap off)
  const demoSet = await getJson<{ saved: boolean }>('/api/me/settings', demoCookie);
  const noorSet = await getJson<{ saved: boolean; settings: Record<string, unknown> }>('/api/me/settings', noorCookie);
  const theoSet = await getJson<{ saved: boolean; settings: Record<string, unknown> }>('/api/me/settings', theoCookie);
  check('Demo settings remain unsaved defaults', demoSet.saved === false);
  check(
    'Noor settings saved: light look, ft, orbit left drag, hints off',
    noorSet.saved === true &&
      noorSet.settings.look === 'light' &&
      noorSet.settings.units === 'ft' &&
      noorSet.settings.leftDrag === 'orbit' &&
      noorSet.settings.hints === false,
  );
  check(
    'Theo settings saved: defaults except snap off',
    theoSet.saved === true && theoSet.settings.snap === false && theoSet.settings.look === 'dark' && theoSet.settings.units === 'm',
  );

  // 5. Running seedAccounts() a second time adds nothing
  const usersBefore = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const mapsBefore = (db.prepare('SELECT COUNT(*) AS n FROM maps').get() as { n: number }).n;
  seedAccounts();
  const usersAfter = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  const mapsAfter = (db.prepare('SELECT COUNT(*) AS n FROM maps').get() as { n: number }).n;
  check('seedAccounts() second call is a no-op', usersBefore === usersAfter && mapsBefore === mapsAfter);

  // 6. Every room on each new map has a route from the first room
  const newMaps: MapData[] = [];
  for (const m of noorList) newMaps.push(await getJson<MapData>(`/api/maps/${m.id}`, noorCookie));
  for (const m of theoList) newMaps.push(await getJson<MapData>(`/api/maps/${m.id}`, theoCookie));

  for (const map of newMaps) {
    const rooms = map.blocks.filter((b) => b.type === 'room');
    const first = rooms[0];
    const unreachable = rooms
      .slice(1)
      .filter((r) => !findRoute(map, first.id, r.id, { avoidStairs: false }).found)
      .map((r) => r.label);
    check(
      `all ${rooms.length} rooms reachable in ${map.name}`,
      rooms.length >= 2 && unreachable.length === 0,
      unreachable.length ? `unreachable from ${first.label}: ${unreachable.join(', ')}` : '',
    );
  }
} catch (err) {
  check('no unexpected error', false, (err as Error).stack ?? String(err));
} finally {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(DB_FILE + suffix, { force: true });
}

console.log(failed ? '\nFAILED' : '\nAll seed checks passed.');
process.exit(failed ? 1 : 0);
