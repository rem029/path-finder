import { demoRiversideCampus } from '../server/riversideSeed.ts';
import { parseMap } from '../server/validate.ts';
import { findRoute, type RouteResult, type RouteStep } from '../src/core/pathfinder.ts';
import { blockSiteRect, buildingOf, floorWorldRect } from '../src/core/buildings.ts';
import { isDestination, type MapData } from '../src/core/types.ts';

const raw = demoRiversideCampus();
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

const byLabel = (label: string) => {
  const b = map.blocks.find((x) => x.label === label);
  if (!b) throw new Error(`Block not found: ${label}`);
  return b;
};

// ── Layout summary & geometry checks.
console.log(`=== ${map.name} (validated by parseMap) ===`);
console.log(`Floors: ${map.floors.length}, Buildings: ${map.buildings?.length ?? 0}, Blocks: ${map.blocks.length}`);

const footprints: { name: string; x0: number; y0: number; x1: number; y1: number }[] = [];
for (const b of map.buildings ?? []) {
  const g = map.floors.find((f) => f.buildingId === b.id && f.level === 0)!;
  const r = floorWorldRect(map, g);
  footprints.push({ name: b.name, ...r });
  console.log(`Building ${b.name}: pos=(${b.x}, ${b.y}), turn=${b.turn ?? 0}, local=${g.gridW}x${g.gridH}, site=[${r.x0}, ${r.x1}) x [${r.y0}, ${r.y1})`);
}
for (let i = 0; i < footprints.length; i++) {
  for (let j = i + 1; j < footprints.length; j++) {
    const a = footprints[i], b = footprints[j];
    const overlap = a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
    if (overlap) throw new Error(`Building overlap: ${a.name} and ${b.name}`);
  }
}

console.log('\nDoorway links:');
const doorGroups = new Map<string, typeof map.blocks>();
for (const b of map.blocks) {
  if (b.type === 'doorway' && b.linkId) {
    (doorGroups.get(b.linkId) ?? doorGroups.set(b.linkId, []).get(b.linkId)!).push(b);
  }
}
for (const group of doorGroups.values()) {
  const desc = group.map((d) => {
    const fl = map.floors.find((f) => f.id === d.floorId)!;
    const r = blockSiteRect(map, fl, d);
    return `${floorTitle(map, fl.id)} local(${d.x},${d.y},${d.w}x${d.h}) site[${r.x0}..${r.x1})x[${r.y0}..${r.y1})`;
  });
  console.log(`  ${group[0].label}: ${desc.join(' <-> ')}`);
}

// ── Route checks.
const printRoute = (title: string, fromLabel: string, toLabel: string, avoidStairs: boolean): RouteResult => {
  const res = findRoute(map, byLabel(fromLabel).id, byLabel(toLabel).id, { avoidStairs });
  console.log(`\n--- ${title}${avoidStairs ? ' [step-free]' : ''} ---`);
  console.log(`found=${res.found} distance=${res.distance.toFixed(1)}m floorChanges=${res.floorChanges}${res.reason ? ` reason=${res.reason}` : ''}`);
  for (const st of res.steps) console.log(`  - ${formatStep(map, st)}`);
  return res;
};

const routeCases: [string, string, string, boolean][] = [
  ['Main gate -> North Tower 2F office (Studio 2B)', 'Main gate', 'Studio 2B', false],
  ['Main gate -> South Tower 1F room (Wren Studio)', 'Main gate', 'Wren Studio', false],
  ['North Tower 1F (Kestrel Room) -> South Tower 1F (Wren Studio) via Skybridge', 'Kestrel Room', 'Wren Studio', false],
  ['Main gate -> The Arcade 1F shop (Thread & Loom)', 'Main gate', 'Thread & Loom', false],
  ['North Tower 2F (Studio 2B) -> The Arcade G shop (Linden Books)', 'Studio 2B', 'Linden Books', false],
  ['North Tower 2F (Studio 2B) -> The Arcade G shop (Linden Books)', 'Studio 2B', 'Linden Books', true],
  ['Main gate -> North Tower 2F office (Studio 2B)', 'Main gate', 'Studio 2B', true],
  ['Main gate -> South Tower 1F room (Wren Studio)', 'Main gate', 'Wren Studio', true],
  ['Main gate -> The Arcade 1F shop (Thread & Loom)', 'Main gate', 'Thread & Loom', true],
];

let failed = 0;
for (const [title, from, to, avoidStairs] of routeCases) {
  const r = printRoute(title, from, to, avoidStairs);
  if (!r.found) failed++;
}

// ── Reachability check: every destination room from Main gate (both normal & step-free).
const mainGate = byLabel('Main gate');
const destinations = map.blocks.filter((b) => isDestination(b) && b.id !== mainGate.id);
const unreachableNormal: string[] = [];
const unreachableStepFree: string[] = [];

for (const dest of destinations) {
  const r1 = findRoute(map, mainGate.id, dest.id, { avoidStairs: false });
  if (!r1.found) unreachableNormal.push(`${dest.label} (${floorTitle(map, dest.floorId)}): ${r1.reason}`);
  const r2 = findRoute(map, mainGate.id, dest.id, { avoidStairs: true });
  if (!r2.found) unreachableStepFree.push(`${dest.label} (${floorTitle(map, dest.floorId)}): ${r2.reason}`);
}

console.log(`\n=== Reachability from Main gate (${destinations.length} destinations) ===`);
console.log(`Normal:    ${destinations.length - unreachableNormal.length}/${destinations.length} reachable`);
for (const u of unreachableNormal) console.log(`  UNREACHABLE: ${u}`);
console.log(`Step-free: ${destinations.length - unreachableStepFree.length}/${destinations.length} reachable`);
for (const u of unreachableStepFree) console.log(`  UNREACHABLE (step-free): ${u}`);

if (failed > 0 || unreachableNormal.length > 0 || unreachableStepFree.length > 0) {
  process.exitCode = 1;
}
