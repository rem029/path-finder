// Snapshot every demo map's routes, walls and walkway checks, to prove a refactor changes nothing.
// node scripts/checkRoutesSnapshot.ts save   → writes the baseline
// node scripts/checkRoutesSnapshot.ts        → compares against it
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

let s = 12345;
Math.random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);

const { demoMaps } = await import('../server/seed.ts');
const { parseMap } = await import('../server/validate.ts');
const { findRoute, unreachablePlaces } = await import('../src/core/pathfinder.ts');
const { floorWallSegments, roomDoor, roomWallSegments } = await import('../src/core/walls.ts');
const { checkWalkways } = await import('../src/core/walkways.ts');
const { isDestination } = await import('../src/core/types.ts');

const FILE = '/tmp/claude-1000/s/737593887752/scratchpad/routes-baseline.json';
const out: Record<string, unknown> = {};
const r2 = (n: number) => Math.round(n * 1000) / 1000;

for (const raw of demoMaps()) {
  const map = parseMap(raw.id, raw);
  const dest = map.blocks.filter((b) => isDestination(b));
  const pick = dest.filter((_, i) => i % Math.max(1, Math.floor(dest.length / 25)) === 0);
  const routes: string[] = [];
  for (const a of pick.slice(0, 5)) for (const b of pick) {
    if (a.id === b.id) continue;
    for (const avoidStairs of [false, true]) {
      const r = findRoute(map, a.id, b.id, { avoidStairs });
      routes.push(`${a.label}->${b.label}${avoidStairs ? ' sf' : ''}: ${r.found ? r2(r.distance) : 'X ' + r.reason} | ${r.points.map((p) => `${p.floorId.slice(-4)}:${r2(p.x)},${r2(p.y)}`).join(' ')}`);
    }
  }
  const floors = map.floors.map((f) => {
    const on = map.blocks.filter((b) => b.floorId === f.id);
    const rooms = on.filter((b) => b.type === 'room').map((rm) => JSON.stringify(roomWallSegments(rm, roomDoor(rm, on, f), f)));
    const wk = checkWalkways(f, on);
    return {
      floor: f.name,
      unreachable: unreachablePlaces(map, f.id).map((b) => b.label),
      floorWalls: JSON.stringify(floorWallSegments(f, on)),
      rooms,
      walkways: JSON.stringify(wk),
    };
  });
  // Ids are random per seed run: swap each for a stable number in order of appearance.
  const ids = new Map<string, number>();
  const stable = (v: unknown) => JSON.parse(JSON.stringify(v).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (m) => {
    if (!ids.has(m)) ids.set(m, ids.size);
    return '#' + ids.get(m);
  }));
  for (const f of map.floors) stable(f.id);
  for (const b of map.blocks) stable(b.id);
  out[map.name] = stable({ routes: routes.map((r) => r.replace(/(\S{4}):(?=[-\d])/g, (_, k) => (map.floors.find((f) => f.id.endsWith(k))?.name ?? k) + ':')), floors });
}

if (process.argv[2] === 'save') {
  writeFileSync(FILE, JSON.stringify(out));
  console.log('Saved baseline to', FILE);
} else {
  if (!existsSync(FILE)) throw new Error('No baseline: run with "save" first');
  const base = JSON.parse(readFileSync(FILE, 'utf8'));
  let diffs = 0;
  for (const name of Object.keys(base)) {
    const a = JSON.stringify(base[name]), b = JSON.stringify(out[name]);
    if (a === b) { console.log('OK  ', name); continue; }
    diffs++;
    console.log('DIFF', name);
    const ra = base[name].routes as string[], rb = (out[name] as any)?.routes as string[] ?? [];
    ra.forEach((x, i) => { if (x !== rb[i]) console.log('   was', x, '\n   now', rb[i]); });
    (base[name].floors as any[]).forEach((f, i) => { const g = (out[name] as any).floors[i]; const ks = Object.keys(f).filter((k) => JSON.stringify(f[k]) !== JSON.stringify(g?.[k])); if (ks.length) console.log('   floor differs:', f.floor, ks.join(',')); });
  }
  console.log(diffs ? `${diffs} map(s) changed` : 'All maps unchanged');
  process.exit(diffs ? 1 : 0);
}
