/**
 * One-time seed of starter accounts (plan 09, step 6):
 * - Demo owns every pre-existing map, with unsaved default settings.
 * - Noor Haddad and Theo Lindqvist are invented demo users with distinct settings and small maps.
 * Runs only while the `users` table is empty.
 */
import { randomBytes } from 'node:crypto';
import { DEFAULT_EDITOR_SETTINGS } from '../src/core/settings.ts';
import { createUser, passwordProblem, saveUserSettings } from './auth.ts';
import { db, saveMap, setMapOwner } from './db.ts';
import { env } from './env.ts';
import { noorMaps, theoMaps } from './accountMapsSeed.ts';

function pickPassword(email: string, fromEnv: string): string {
  if (fromEnv && !passwordProblem(fromEnv)) return fromEnv;
  const generated = `${randomBytes(12).toString('base64url')}-7`;
  console.log(`Seed account ${email} password (generated): ${generated}`);
  return generated;
}

export function seedAccounts(): void {
  try {
    const count = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    if (count > 0) return;

    // 1. Demo account owns every map created before accounts existed; settings stay unsaved defaults.
    const demo = createUser({
      name: 'Demo',
      email: 'demo@wayfinder.test',
      password: pickPassword('demo@wayfinder.test', env.DEMO_PASSWORD),
      verified: true,
    });
    db.prepare('UPDATE maps SET owner_id = ? WHERE owner_id IS NULL').run(demo.id);

    // 2. Noor Haddad: light look, feet, orbit on left drag, hints off.
    const noor = createUser({
      name: 'Noor Haddad',
      email: 'noor@wayfinder.test',
      password: pickPassword('noor@wayfinder.test', env.SEED_USER2_PASSWORD),
      verified: true,
    });
    saveUserSettings(noor.id, {
      ...DEFAULT_EDITOR_SETTINGS,
      look: 'light',
      units: 'ft',
      leftDrag: 'orbit',
      hints: false,
    });
    for (const m of noorMaps()) {
      const saved = saveMap(m);
      setMapOwner(saved.id, noor.id);
    }

    // 3. Theo Lindqvist: defaults except snap off.
    const theo = createUser({
      name: 'Theo Lindqvist',
      email: 'theo@wayfinder.test',
      password: pickPassword('theo@wayfinder.test', env.SEED_USER3_PASSWORD),
      verified: true,
    });
    saveUserSettings(theo.id, {
      ...DEFAULT_EDITOR_SETTINGS,
      snap: false,
    });
    for (const m of theoMaps()) {
      const saved = saveMap(m);
      setMapOwner(saved.id, theo.id);
    }
  } catch (err) {
    console.error('Account seed failed:', err instanceof Error ? err.message : 'unknown error');
  }
}
