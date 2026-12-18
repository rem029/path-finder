import { demoOasis } from '../server/seed.ts';
import { parseMap } from '../server/validate.ts';
import { findRoute, type RouteResult, type RouteStep } from '../src/core/pathfinder.ts';
import { blockSiteRect, buildingOf, floorWorldRect } from '../src/core/buildings.ts';
import { floorContains } from '../src/core/shape.ts';
import { isDestination, type MapData } from '../src/core/types.ts';

const raw = demoOasis();
const map = parseMap(raw.id, raw);

const floorTitle = (m: MapData, floorId: string) => {
  const fl = m.floors.find((f) => f.id === floorId);
  if (!fl) return '?';
  const b = buildingOf(m, fl);
  return b ? `${b.name} · ${fl.name}` : fl.name;
};

const formatStep = (m: MapData, s: RouteStep): string => {
  switch (s.kind) {
    case 'start':
      return `Start at ${s.label} (${floorTitle(m, s.floorId)})`;
    case 'walk':
      return s.along
        ? `Walk ${Math.round(s.distance)} m along ${s.along.label} (${floorTitle(m, s.floorId)})`
        : `Walk ${Math.round(s.distance)} m (${floorTitle(m, s.floorId)})`;
    case 'connector': {
      if (s.type === 'doorway') {
        const fromF = m.floors.find((f) => f.id === s.fromFloorId);
        const toF = m.floors.find((f) => f.id === s.toFloorId);
        const fromB = fromF ? buildingOf(m, fromF) : undefined;
        const toB = toF ? buildingOf(m, toF) : undefined;
        if (!toB && fromB) return `Leave by ${s.label} -> ${floorTitle(m, s.toFloorId)}`;
        if (toB && !fromB) return `Enter ${toB.name} by ${s.label} -> ${floorTitle(m, s.toFloorId)}`;
        if (toB && fromB && toB.id !== fromB.id) return `Cross ${s.label} to ${toB.name} (${floorTitle(m, s.toFloorId)})`;
        return `Go through ${s.label} -> ${floorTitle(m, s.toFloorId)}`;
      }
      if (s.type === 'elevator') return `Take ${s.label} to ${floorTitle(m, s.toFloorId)}`;
      const dir = /\b(up|down)\b/i.test(s.label) ? '' : s.up ? ' up' : ' down';
      return `Take ${s.label}${dir} to ${floorTitle(m, s.toFloorId)}`;
    }
    case 'arrive':
      return `Arrive at ${s.label} (${floorTitle(m, s.floorId)})`;
  }
};

const byLabel = (label: string, floorPrefix?: string) => {
  const b = map.blocks.find((x) => {
    if (x.label !== label) return false;
    if (!floorPrefix) return true;
    const fl = map.floors.find((f) => f.id === x.floorId);
    return fl?.name.startsWith(floorPrefix) ?? false;
  });
  if (!b) throw new Error(`Block not found: ${label}${floorPrefix ? ` on ${floorPrefix}` : ''}`);
  return b;
};

// ── Layout summary & geometry checks.
console.log(`=== ${map.name} (validated by parseMap) ===`);
console.log(`Floors: ${map.floors.length}, Buildings: ${map.buildings?.length ?? 0}, Blocks: ${map.blocks.length}`);

for (const fl of map.floors) {
  const screens = map.blocks.filter((b) => b.floorId === fl.id && b.type === 'kiosk').map((b) => b.label);
  const dests = map.blocks.filter((b) => b.floorId === fl.id && isDestination(b)).length;
  console.log(`  Floor: ${floorTitle(map, fl.id)} (level ${fl.level}, ${fl.gridW}x${fl.gridH}) — ${dests} destinations, screens: [${screens.join(', ')}]`);
}

const mallG = map.floors.find((f) => !f.buildingId && f.level === 0)!;
for (const b of map.buildings ?? []) {
  const g = map.floors.find((f) => f.buildingId === b.id && f.level === 0)!;
  const r = floorWorldRect(map, g);
  console.log(`\nBuilding ${b.name}: pos=(${b.x}, ${b.y}), turn=${b.turn ?? 0}, local=${g.gridW}x${g.gridH}, site=[${r.x0}, ${r.x1}) x [${r.y0}, ${r.y1})`);
  // Check which site cells of the building sit inside the mall oval (only doorway cells should).
  const doors = map.blocks.filter((d) => d.floorId === g.id && d.type === 'doorway').map((d) => blockSiteRect(map, g, d));
  const overlapNonDoor: string[] = [];
  for (let sy = r.y0; sy < r.y1; sy++) {
    for (let sx = r.x0; sx < r.x1; sx++) {
      if (!floorContains(mallG, sx + 0.5, sy + 0.5)) continue;
      const inDoor = doors.some((d) => sx >= d.x0 && sx < d.x1 && sy >= d.y0 && sy < d.y1);
      if (!inDoor) overlapNonDoor.push(`(${sx},${sy})`);
    }
  }
  if (overlapNonDoor.length) {
    throw new Error(`Building ${b.name} overlaps mall oval outside doorways at: ${overlapNonDoor.join(', ')}`);
  }
  console.log(`  Oval overlap check: OK (only doorway cells sit on mall G edge)`);
}

console.log('\nDoorway links:');
const doorGroups = new Map<string, typeof map.blocks>();
for (const b of map.blocks) {
  if (b.type === 'doorway' && b.linkId) {
    (doorGroups.get(b.linkId) ?? doorGroups.set(b.linkId, []).get(b.linkId)!).push(b);
  }
}
for (const group of doorGroups.values()) {
  const rects = group.map((d) => {
    const fl = map.floors.find((f) => f.id === d.floorId)!;
    return { fl, d, r: blockSiteRect(map, fl, d) };
  });
  const desc = rects.map(({ fl, d, r }) =>
    `${floorTitle(map, fl.id)} local(${d.x},${d.y},${d.w}x${d.h}) site[${r.x0}..${r.x1})x[${r.y0}..${r.y1})`);
  console.log(`  ${group[0].label}: ${desc.join(' <-> ')}`);
  for (let i = 1; i < rects.length; i++) {
    const a = rects[0].r, b = rects[i].r;
    if (a.x0 !== b.x0 || a.y0 !== b.y0 || a.x1 !== b.x1 || a.y1 !== b.y1) {
      throw new Error(`Doorway ${group[0].label} site cells do not match!`);
    }
  }
}

// ── Route checks.
const printRoute = (title: string, fromLabel: string, toLabel: string, avoidStairs: boolean, fromFloor?: string): RouteResult => {
  const res = findRoute(map, byLabel(fromLabel, fromFloor).id, byLabel(toLabel).id, { avoidStairs });
  console.log(`\n--- ${title}${avoidStairs ? ' [step-free]' : ''} ---`);
  console.log(`found=${res.found} distance=${res.distance.toFixed(1)}m floorChanges=${res.floorChanges}${res.reason ? ` reason=${res.reason}` : ''}`);
  for (const st of res.steps) console.log(`  - ${formatStep(map, st)}`);
  return res;
};

const routeCases: [string, string, string, boolean, string?][] = [
  ['Main entrance -> Garden lawn', 'Main entrance', 'Garden lawn', false],
  ['Main entrance -> Garden lawn', 'Main entrance', 'Garden lawn', true],
  ['Main entrance -> Hotel reception', 'Main entrance', 'Hotel reception', false],
  ['Main entrance -> Hotel reception', 'Main entrance', 'Hotel reception', true],
  ['3F shop (Gadget Hub) -> Hotel reception', 'Gadget Hub', 'Hotel reception', false, '3F'],
  ['3F shop (Gadget Hub) -> Hotel reception', 'Gadget Hub', 'Hotel reception', true, '3F'],
];

let failed = 0;
for (const [title, from, to, avoidStairs, fromFloor] of routeCases) {
  const r = printRoute(title, from, to, avoidStairs, fromFloor);
  if (!r.found) failed++;
}

// ── Reachability check: every destination on every floor from Main entrance (normal & step-free).
const mainEntrance = byLabel('Main entrance');
const destinations = map.blocks.filter((b) => isDestination(b) && b.id !== mainEntrance.id);
const unreachableNormal: string[] = [];
const unreachableStepFree: string[] = [];

for (const dest of destinations) {
  const r1 = findRoute(map, mainEntrance.id, dest.id, { avoidStairs: false });
  if (!r1.found) unreachableNormal.push(`${dest.label} (${floorTitle(map, dest.floorId)}): ${r1.reason}`);
  const r2 = findRoute(map, mainEntrance.id, dest.id, { avoidStairs: true });
  if (!r2.found) unreachableStepFree.push(`${dest.label} (${floorTitle(map, dest.floorId)}): ${r2.reason}`);
}

console.log(`\n=== Reachability from Main entrance (${destinations.length} destinations) ===`);
console.log(`Normal:    ${destinations.length - unreachableNormal.length}/${destinations.length} reachable`);
for (const u of unreachableNormal) console.log(`  UNREACHABLE: ${u}`);
console.log(`Step-free: ${destinations.length - unreachableStepFree.length}/${destinations.length} reachable`);
for (const u of unreachableStepFree) console.log(`  UNREACHABLE (step-free): ${u}`);

if (failed > 0 || unreachableNormal.length > 0 || unreachableStepFree.length > 0) {
  process.exitCode = 1;
}
