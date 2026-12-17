/**
 * Proves the block-tree converter is lossless (plan 03, steps 1–3).
 * For every demo map, and every MapData JSON file given as an argument:
 *  - checkTree(upgradeMap(m)) finds no problems;
 *  - flattenDoc(upgradeMap(m)) deep-equals m;
 *  - routes between start points and destinations are the same on both (both avoidStairs values).
 * Plus synthetic maps for nested groups (step 2), buildings & floor heights (step 3), version-1 doc
 * loading, and `floorElevation` stacking checks.
 *
 * Usage: npm run check:tree [-- map1.json map2.json …]
 */
import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import type { BlockGroup, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, isDestination, isStartPoint } from '../src/core/types.ts';
import { checkTree, flattenDoc, upgradeMap } from '../src/core/tree.ts';
import type { MapDoc, TreeBlock } from '../src/core/tree.ts';
import { floorElevation } from '../src/core/buildings.ts';
import { findRoute } from '../src/core/pathfinder.ts';
import { demoMaps } from '../server/seed.ts';
import { parseMap } from '../server/validate.ts';

const MAX_PAIRS = 400;
const json = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

/** Checks one map; returns the number of route pairs compared and the problems found. */
function checkMap(m: MapData): { pairs: number; problems: string[] } {
  const problems: string[] = [];
  const doc = upgradeMap(m);
  problems.push(...checkTree(doc));

  const back = flattenDoc(doc);
  try {
    deepStrictEqual(json(back), json(m));
  } catch (err) {
    problems.push(`Round trip differs: ${(err as Error).message.slice(0, 2000)}`);
  }

  let pairs = 0;
  outer: for (const a of m.blocks) {
    if (!isStartPoint(a.type)) continue;
    for (const b of m.blocks) {
      if (a.id === b.id || !isDestination(b)) continue;
      if (pairs >= MAX_PAIRS) break outer;
      pairs++;
      for (const avoidStairs of [false, true]) {
        const before = json(findRoute(m, a.id, b.id, { avoidStairs }));
        const after = json(findRoute(back, a.id, b.id, { avoidStairs }));
        try {
          deepStrictEqual(after, before);
        } catch {
          problems.push(`Route differs: "${a.label}" → "${b.label}" (avoidStairs ${avoidStairs})`);
        }
      }
    }
  }
  return { pairs, problems };
}

/**
 * A map with a group inside a group: the first demo map with groups, its second group nested in its
 * first when both sit on one floor; otherwise a small two-group example on that map's first floor.
 */
function nestedCase(demos: MapData[]): MapData {
  const src = demos.find((m) => (m.settings.groups?.length ?? 0) > 0) ?? demos[0];
  const m = json(src);
  m.name = `${src.name} (nested group)`;
  const [outer, inner] = m.settings.groups ?? [];
  if (outer && inner && outer.floorId === inner.floorId) {
    inner.parentId = outer.id;
    return m;
  }
  const floor = m.floors[0];
  const a: BlockGroup = { id: 'nested-outer', name: 'Outer', floorId: floor.id };
  const b: BlockGroup = { id: 'nested-inner', name: 'Inner', floorId: floor.id, parentId: a.id };
  m.settings.groups = [...(m.settings.groups ?? []), a, b];
  const loose = m.blocks.filter((x) => x.floorId === floor.id && !x.groupId).slice(0, 4);
  loose.forEach((x, i) => (x.groupId = i < 2 ? a.id : b.id));
  return m;
}

/**
 * A demo map given two buildings (one turned 1 with elevation 2, custom height on one floor) plus
 * a site floor sitting directly on the layout.
 */
function buildingsCase(demos: MapData[]): MapData {
  const src = demos.find((m) => m.floors.length >= 2) ?? demos[0];
  const m = json(src);
  m.name = `${src.name} (buildings)`;
  m.buildings = [
    { id: 'b-main', name: 'Main Building', x: 0, y: 0 },
    { id: 'b-annex', name: 'Annex', x: 50, y: 12, turn: 1, elevation: 2 },
  ];
  m.floors[0].buildingId = 'b-main';
  m.floors[0].height = 6;
  if (m.floors[1]) m.floors[1].buildingId = 'b-annex';
  m.floors.push({ id: 'site-ground', name: 'Site', level: 0, gridW: 40, gridH: 28, visible: true });
  return m;
}

/** Checks that a step-1 (version 1) doc with `building-1` flattens back to a site-only map. */
function checkVersion1Doc(src: MapData): string[] {
  const problems: string[] = [];
  const v2 = upgradeMap(src);
  const b1: TreeBlock = {
    id: 'building-1', parentId: null, kind: 'building', label: 'Building',
    x: 0, y: 0,
    w: Math.max(1, ...src.floors.map((f) => f.gridW)),
    h: Math.max(1, ...src.floors.map((f) => f.gridH)),
    height: 0, color: '#ffffff', linkId: null, direction: 'both',
  };
  const v1: MapDoc = {
    ...v2,
    version: 1,
    blocks: [
      b1,
      ...v2.blocks.map((b) => (b.kind === 'floor' ? { ...b, parentId: 'building-1' } : b)),
    ],
  };
  problems.push(...checkTree(v1));
  const flat = flattenDoc(v1);
  try {
    deepStrictEqual(json(flat), json(src));
  } catch (err) {
    problems.push(`v1 flatten differs: ${(err as Error).message.slice(0, 2000)}`);
  }
  return problems;
}

/** Checks floorElevation on every demo map and on a hand-computed custom-height + negative-level map. */
function checkElevations(demos: MapData[]): string[] {
  const problems: string[] = [];
  for (const m of demos) {
    for (const f of m.floors) {
      const got = floorElevation(m, f);
      const want = f.level * m.settings.floorHeight;
      if (got !== want) problems.push(`${m.name} / ${f.name}: got ${got}, want ${want}`);
    }
  }

  const mk = (id: string, level: number, buildingId?: string, height?: number): Floor => ({
    id, name: id, level, gridW: 20, gridH: 20, visible: true,
    ...(buildingId ? { buildingId } : {}),
    ...(height !== undefined ? { height } : {}),
  });
  const fB2 = mk('b2', -2, 'b1', 3);
  const fB1 = mk('b1', -1, 'b1', 3.5);
  const fG = mk('g', 0, 'b1', 6);
  const f1 = mk('f1', 1, 'b1'); // absent height → default 4
  const f3 = mk('f3', 3, 'b1', 5); // level 2 missing → default 4
  const fSite1 = mk('site1', 1); // independent site stack
  const custom: MapData = {
    id: 'elev-test', name: 'Elevation test',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4 },
    buildings: [{ id: 'b1', name: 'Tower', x: 0, y: 0, elevation: 2.5 }],
    floors: [fB2, fB1, fG, f1, f3, fSite1],
    blocks: [],
  };
  const expected: [Floor, number][] = [
    [fB2, -4],     // 2.5 - 3 - 3.5
    [fB1, -1],     // 2.5 - 3.5
    [fG, 2.5],     // 2.5
    [f1, 8.5],     // 2.5 + 6
    [f3, 16.5],    // 2.5 + 6 + 4 + 4
    [fSite1, 4],   // 0 + 4 (site is independent of building b1)
  ];
  for (const [f, want] of expected) {
    try {
      strictEqual(floorElevation(custom, f), want);
    } catch (err) {
      problems.push(`Custom elevation ${f.id}: ${(err as Error).message}`);
    }
  }
  return problems;
}

const demos = demoMaps();
const nested = nestedCase(demos);
const withBuildings = buildingsCase(demos);
const withBuildingsNormalized = parseMap(withBuildings.id, withBuildings);
const maps: MapData[] = [
  ...demos,
  nested,
  withBuildings,
  withBuildingsNormalized,
  ...process.argv.slice(2).map((path) => JSON.parse(readFileSync(path, 'utf8')) as MapData),
];

let failed = false;
for (const m of maps) {
  const { pairs, problems } = checkMap(m);
  console.log(`${problems.length ? 'FAIL' : 'OK  '}  ${m.name}  (${pairs} pairs)`);
  for (const p of problems.slice(0, 10)) console.log(`      ${p}`);
  if (problems.length > 10) console.log(`      … and ${problems.length - 10} more`);
  if (problems.length) failed = true;
}

// The nested case must really nest: a group block whose parent is a group block.
const nestedDoc = upgradeMap(nested);
const kindOf = new Map(nestedDoc.blocks.map((b) => [b.id, b.kind]));
if (!nestedDoc.blocks.some((b) => b.kind === 'group' && b.parentId !== null && kindOf.get(b.parentId) === 'group')) {
  console.log(`FAIL  ${nested.name}: no group inside a group in the tree`);
  failed = true;
}

// The buildings case must emit a v2 doc with both buildings, ownHeight on the custom floor, and a site floor.
const bDoc = upgradeMap(withBuildings);
const bProblems: string[] = [];
if (bDoc.version !== 2) bProblems.push(`expected version 2, got ${bDoc.version}`);
if (bDoc.blocks.filter((b) => b.kind === 'building').length !== 2) bProblems.push('expected 2 building blocks');
if (!bDoc.blocks.some((b) => b.kind === 'floor' && b.parentId === 'b-main' && b.ownHeight === true && b.height === 6)) {
  bProblems.push('expected floor in b-main with ownHeight=true and height=6');
}
if (!bDoc.blocks.some((b) => b.kind === 'floor' && b.id === 'site-ground' && b.parentId === null)) {
  bProblems.push('expected site floor with parentId=null');
}
console.log(`${bProblems.length ? 'FAIL' : 'OK  '}  buildings tree shape`);
for (const p of bProblems) console.log(`      ${p}`);
if (bProblems.length) failed = true;

// Version-1 doc compatibility: old building-1 wrapper flattens back to site floors without buildings.
const v1Problems = checkVersion1Doc(demos[0]);
console.log(`${v1Problems.length ? 'FAIL' : 'OK  '}  version-1 doc compatibility`);
for (const p of v1Problems) console.log(`      ${p}`);
if (v1Problems.length) failed = true;

// floorElevation checks on all demo maps + hand-computed custom heights and negative levels.
const elevProblems = checkElevations(demos);
console.log(`${elevProblems.length ? 'FAIL' : 'OK  '}  floorElevation checks`);
for (const p of elevProblems) console.log(`      ${p}`);
if (elevProblems.length) failed = true;

process.exit(failed ? 1 : 0);
