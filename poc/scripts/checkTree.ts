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
import type { Block, BlockGroup, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS, isDestination, isStartPoint, visitorRole } from '../src/core/types.ts';
import { checkTree, flattenDoc, upgradeMap } from '../src/core/tree.ts';
import type { MapDoc, TreeBlock } from '../src/core/tree.ts';
import { blockSiteRect, floorElevation, floorWorldRect, fromSite, toSite } from '../src/core/buildings.ts';
import { findRoute } from '../src/core/pathfinder.ts';
import { floorWallSegments, roomDoor, roomWallSegments } from '../src/core/walls.ts';
import { checkWalkways } from '../src/core/walkways.ts';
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

/** Step 4(a): wall block cutting the ground-floor main corridor of Demo office. */
function checkWallCut(demos: MapData[]): string[] {
  const problems: string[] = [];
  const office = demos.find((m) => m.name === 'Demo office') ?? demos[0];
  const g = office.floors.find((f) => f.level === 0) ?? office.floors[0];
  const lobby = office.blocks.find((b) => b.floorId === g.id && b.label === 'Lobby');
  const cafe = office.blocks.find((b) => b.floorId === g.id && b.label === 'Cafe');
  if (!lobby || !cafe) return ['Demo office missing Lobby or Cafe'];

  const before = findRoute(office, lobby.id, cafe.id, { avoidStairs: false });
  if (!before.found || before.floorChanges !== 0) {
    problems.push(`Expected direct ground-floor route Lobby → Cafe before wall (found=${before.found}, changes=${before.floorChanges})`);
  }

  const walled = json(office);
  walled.name = `${office.name} (wall cut)`;
  const wallBlock: Block = {
    id: 'wall-cut-1', floorId: g.id, type: 'wall', x: 23, y: 12, w: 1, h: 4,
    ...TYPE_DEFAULTS.wall, label: 'Divider wall', linkId: null, direction: 'both',
  };
  walled.blocks.push(wallBlock);

  if (visitorRole(wallBlock) !== 'none') problems.push(`Wall visitorRole should be 'none', got '${visitorRole(wallBlock)}'`);
  const after = findRoute(walled, lobby.id, cafe.id, { avoidStairs: false });
  const afterStepFree = findRoute(walled, lobby.id, cafe.id, { avoidStairs: true });
  if (after.found && after.distance <= before.distance + 1) {
    problems.push(`Wall did not force detour: before=${before.distance.toFixed(1)}, after=${after.distance.toFixed(1)}`);
  }
  if (afterStepFree.found) {
    problems.push('Expected step-free route Lobby → Cafe to fail once wall cuts the corridor');
  }

  // Tidy walkways treats walls as covering walkway cells, same as obstacles.
  const wc = checkWalkways(g, walled.blocks.filter((b) => b.floorId === g.id));
  if (wc.overlaps < 4) problems.push(`Expected wall over corridor to count as walkway overlap (>= 4), got ${wc.overlaps}`);

  // Round trip of the wall-cut map must be lossless.
  problems.push(...checkMap(walled).problems);
  return problems;
}

/** Step 4(b): 3-floor building with linked elevator (G, 1F, 2F) routes G → 2F in one step with avoidStairs. */
function checkElevatorRoute(): string[] {
  const problems: string[] = [];
  const mkFloor = (id: string, name: string, level: number): Floor => ({
    id, name, level, gridW: 20, gridH: 20, visible: true, buildingId: 'tower-a',
  });
  const mk = (id: string, floorId: string, type: Block['type'], x: number, y: number, w: number, h: number, extra: Partial<Block> = {}): Block => ({
    id, floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra,
  });

  const floors = [mkFloor('f-g', 'G', 0), mkFloor('f-1', '1F', 1), mkFloor('f-2', '2F', 2)];
  const blocks: Block[] = [
    ...floors.flatMap((f) => [
      mk(`w-${f.id}`, f.id, 'walkway', 2, 8, 16, 4, { label: '' }),
      // Set direction: 'up' on elevators to verify pure elevator groups ignore direction and go both ways.
      mk(`el-${f.id}`, f.id, 'elevator', 9, 9, 2, 2, { label: 'Main lift', linkId: 'lift-a', direction: 'up' }),
    ]),
    mk('rm-g', 'f-g', 'room', 2, 4, 4, 4, { label: 'Lobby' }),
    mk('rm-2', 'f-2', 'room', 14, 4, 4, 4, { label: 'Sky office' }),
  ];
  const map: MapData = {
    id: 'elev-route-test', name: 'Elevator test',
    settings: { ...DEFAULT_SETTINGS },
    buildings: [{ id: 'tower-a', name: 'Tower A', x: 0, y: 0 }],
    floors, blocks,
  };

  const up = findRoute(map, 'rm-g', 'rm-2', { avoidStairs: true });
  const upConns = up.steps.filter((s) => s.kind === 'connector');
  if (!up.found) problems.push(`G → 2F step-free elevator route not found: ${up.reason}`);
  else if (upConns.length !== 1) problems.push(`Expected 1 connector step G → 2F, got ${upConns.length}`);
  else {
    const c = upConns[0];
    if (c.type !== 'elevator' || c.fromFloorId !== 'f-g' || c.toFloorId !== 'f-2' || !c.up) {
      problems.push(`Unexpected elevator step G → 2F: ${JSON.stringify(c)}`);
    }
  }

  const down = findRoute(map, 'rm-2', 'rm-g', { avoidStairs: true });
  const downConns = down.steps.filter((s) => s.kind === 'connector');
  if (!down.found || downConns.length !== 1 || downConns[0].type !== 'elevator' || downConns[0].fromFloorId !== 'f-2' || downConns[0].toFloorId !== 'f-g' || downConns[0].up) {
    problems.push(`Unexpected reverse elevator route 2F → G: found=${down.found}, steps=${JSON.stringify(downConns)}`);
  }

  problems.push(...checkMap(map).problems);
  return problems;
}

/** Step 4(c): walled room routes only through its door cells; roomWallSegments & floorWallSegments geometry. */
function checkWalledRoom(): string[] {
  const problems: string[] = [];
  const floor: Floor = { id: 'f-0', name: 'G', level: 0, gridW: 20, gridH: 16, visible: true, walls: true };
  const mk = (id: string, type: Block['type'], x: number, y: number, w: number, h: number, extra: Partial<Block> = {}): Block => ({
    id, floorId: floor.id, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra,
  });

  // Top walkway touches 2 cells of Target (shorter from Start); bottom walkway touches all 6 cells (door side).
  const start = mk('rm-start', 'room', 1, 4, 3, 2, { label: 'Start' });
  const target = mk('rm-target', 'room', 6, 6, 6, 4, { label: 'Walled room', walls: true });
  const isolated = mk('rm-iso', 'room', 15, 1, 3, 3, { label: 'Isolated', walls: true });
  const blocks: Block[] = [
    mk('w-top', 'walkway', 4, 4, 4, 2, { label: '' }),
    mk('w-left', 'walkway', 2, 6, 2, 6, { label: '' }),
    mk('w-bot', 'walkway', 4, 10, 10, 2, { label: '' }),
    start, target, isolated,
  ];
  const map: MapData = { id: 'wall-room-test', name: 'Walled room test', settings: { ...DEFAULT_SETTINGS }, floors: [floor], blocks };

  const door = roomDoor(target, blocks, floor);
  if (!door || door.side !== 'bottom' || door.cells.length !== 2) {
    problems.push(`Expected 2-cell bottom door on Target, got ${JSON.stringify(door)}`);
  } else {
    try {
      deepStrictEqual(door.cells, [{ x: 8, y: 10 }, { x: 9, y: 10 }]);
    } catch (err) {
      problems.push(`Unexpected door cells: ${(err as Error).message}`);
    }
    const segs = roomWallSegments(target, door, floor);
    if (segs.length !== 5) problems.push(`Expected 5 wall segments for rect room with middle door, got ${segs.length}`);
  }

  const route = findRoute(map, start.id, target.id, { avoidStairs: false });
  if (!route.found) {
    problems.push(`Route to walled room failed: ${route.reason}`);
  } else if (door) {
    const entry = route.points[route.points.length - 2];
    const ex = Math.floor(entry.x), ey = Math.floor(entry.y);
    if (!door.cells.some((c) => c.x === ex && c.y === ey)) {
      problems.push(`Route did not enter walled room via a door cell: entry=(${ex},${ey}), door=${JSON.stringify(door.cells)}`);
    }
    // Without walls, the route enters straight from the closer top walkway.
    const openMap = json(map);
    delete openMap.blocks.find((b) => b.id === target.id)!.walls;
    const openRoute = findRoute(openMap, start.id, target.id, { avoidStairs: false });
    if (!openRoute.found || route.distance <= openRoute.distance) {
      problems.push(`Expected walled route (${route.distance.toFixed(1)}) to be longer than unwalled (${openRoute.distance.toFixed(1)})`);
    }
  }

  // Walled room touching no walkway has no door and cannot be routed to.
  if (roomDoor(isolated, blocks, floor) !== null) problems.push('Expected isolated walled room to have null door');
  if (findRoute(map, start.id, isolated.id, { avoidStairs: false }).found) {
    problems.push('Expected route to isolated walled room to fail');
  }

  // Floor wall segments: grid floor → 4 segments; oval floor with hole → outer + hole segments.
  if (floorWallSegments(floor).length !== 4) problems.push('Expected 4 segments for grid floor outline');
  const ovalFloor: Floor = {
    ...floor,
    shape: { kind: 'oval', cx: 10, cy: 8, w: 18, h: 14, rotation: 0, radius: 0, holeW: 4, holeH: 4, holeX: 0, holeY: 0 },
  };
  if (floorWallSegments(ovalFloor).length <= 160) problems.push('Expected oval floor with hole to include both outer and hole wall segments');

  // Shaped room walls (oval) drop the door band cleanly.
  const ovalRoom = mk('rm-oval', 'room', 6, 6, 6, 4, { shape: 'oval', walls: true });
  const ovalFull = roomWallSegments(ovalRoom, null, floor);
  const ovalDoor = roomWallSegments(ovalRoom, door, floor);
  if (ovalDoor.length >= ovalFull.length) problems.push('Expected door to cut segments out of oval room outline');

  return problems;
}

/** Step 4(d): `walls` on a room and a floor round-trips through parseMap + upgradeMap / flattenDoc. */
function checkWallsRoundTrip(): string[] {
  const problems: string[] = [];
  const raw: any = {
    id: 'walls-rt', name: 'Walls round trip',
    settings: { ...DEFAULT_SETTINGS },
    floors: [
      { id: 'f1', name: 'G', level: 0, gridW: 20, gridH: 20, visible: true, walls: true },
      { id: 'f2', name: '1F', level: 1, gridW: 20, gridH: 20, visible: true, walls: false },
    ],
    blocks: [
      { id: 'w1', floorId: 'f1', type: 'walkway', x: 2, y: 8, w: 16, h: 4, ...TYPE_DEFAULTS.walkway, label: '', linkId: null, direction: 'both', walls: true },
      { id: 'r1', floorId: 'f1', type: 'room', x: 4, y: 4, w: 4, h: 4, ...TYPE_DEFAULTS.room, label: 'Walled shop', linkId: null, direction: 'both', walls: true },
      { id: 'r2', floorId: 'f1', type: 'room', x: 10, y: 4, w: 4, h: 4, ...TYPE_DEFAULTS.room, label: 'Open shop', linkId: null, direction: 'both', walls: false },
      { id: 'wl1', floorId: 'f1', type: 'wall', x: 2, y: 12, w: 4, h: 1, ...TYPE_DEFAULTS.wall, label: 'Wall 1', linkId: null, direction: 'both', walls: true },
      { id: 'el1', floorId: 'f1', type: 'elevator', x: 14, y: 9, w: 2, h: 2, ...TYPE_DEFAULTS.elevator, label: 'Lift', linkId: 'l1', direction: 'both' },
      { id: 'el2', floorId: 'f2', type: 'elevator', x: 14, y: 9, w: 2, h: 2, ...TYPE_DEFAULTS.elevator, label: 'Lift', linkId: 'l1', direction: 'both' },
    ],
  };

  const parsed = parseMap(raw.id, raw);
  if (parsed.floors[0].walls !== true) problems.push('parseMap dropped Floor.walls = true');
  if ('walls' in parsed.floors[1]) problems.push('parseMap kept Floor.walls = false');
  if (parsed.blocks.find((b) => b.id === 'r1')?.walls !== true) problems.push('parseMap dropped room Block.walls = true');
  if ('walls' in parsed.blocks.find((b) => b.id === 'r2')!) problems.push('parseMap kept room Block.walls = false');
  if ('walls' in parsed.blocks.find((b) => b.id === 'w1')!) problems.push('parseMap kept walls on walkway');
  if ('walls' in parsed.blocks.find((b) => b.id === 'wl1')!) problems.push('parseMap kept walls on wall block');

  const doc = upgradeMap(parsed);
  problems.push(...checkTree(doc));
  if (doc.blocks.find((b) => b.id === 'f1')?.walls !== true) problems.push('upgradeMap lost floor walls');
  if (doc.blocks.find((b) => b.id === 'r1')?.walls !== true) problems.push('upgradeMap lost room walls');

  const flat = flattenDoc(doc);
  try {
    deepStrictEqual(json(flat), json(parsed));
  } catch (err) {
    problems.push(`walls round trip differs: ${(err as Error).message.slice(0, 2000)}`);
  }
  return problems;
}

/** Synthetic campus map for step 5: Site (60×40) + Tower A at (20,5) turn 1 with floors G and 1F (20×12). */
function doorwayCampusMap(): MapData {
  const site: Floor = { id: 'f-site', name: 'Site', level: 0, gridW: 60, gridH: 40, visible: true };
  const towerG: Floor = { id: 'f-g', name: 'G', level: 0, gridW: 20, gridH: 12, visible: true, buildingId: 'tower-a' };
  const tower1: Floor = { id: 'f-1', name: '1F', level: 1, gridW: 20, gridH: 12, visible: true, buildingId: 'tower-a' };
  const map: MapData = {
    id: 'doorway-campus', name: 'Doorway campus',
    settings: { ...DEFAULT_SETTINGS },
    buildings: [{ id: 'tower-a', name: 'Tower A', x: 20, y: 5, turn: 1 }],
    floors: [site, towerG, tower1],
    blocks: [],
  };
  const mk = (id: string, floorId: string, type: Block['type'], x: number, y: number, w: number, h: number, extra: Partial<Block> = {}): Block => ({
    id, floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra,
  });

  // Doorway on the site at x=20..21, y=14..16; compute matching cells on Tower G via fromSite.
  const c0 = fromSite(map, towerG, 20, 14);
  const c1 = fromSite(map, towerG, 21, 16);
  const gx = Math.min(c0.x, c1.x), gy = Math.min(c0.y, c1.y);
  const gw = Math.abs(c1.x - c0.x), gh = Math.abs(c1.y - c0.y);

  map.blocks = [
    mk('rm-gate', 'f-site', 'room', 4, 13, 4, 4, { label: 'Gate' }),
    mk('w-site', 'f-site', 'walkway', 8, 14, 12, 2, { label: '' }),
    mk('dw-site', 'f-site', 'doorway', 20, 14, 1, 2, { label: 'North door', linkId: 'ent-a' }),
    mk('dw-g', 'f-g', 'doorway', gx, gy, gw, gh, { label: 'North door', linkId: 'ent-a' }),
    mk('w-g', 'f-g', 'walkway', 2, 5, 16, 6, { label: '' }),
    mk('st-g', 'f-g', 'stairs', 10, 6, 2, 2, { label: 'Main stairs', linkId: 'st-a' }),
    mk('w-1', 'f-1', 'walkway', 2, 5, 16, 6, { label: '' }),
    mk('st-1', 'f-1', 'stairs', 10, 6, 2, 2, { label: 'Main stairs', linkId: 'st-a' }),
    mk('rm-office', 'f-1', 'room', 14, 1, 4, 4, { label: 'Office' }),
  ];
  return map;
}

/** Step 5(a): routing across a site→building doorway and stairs, plus step-free check with/without elevator. */
function checkDoorways(): string[] {
  const problems: string[] = [];
  const map = doorwayCampusMap();
  const dwSite = map.blocks.find((b) => b.id === 'dw-site')!;
  const dwG = map.blocks.find((b) => b.id === 'dw-g')!;

  if (visitorRole(dwSite) !== 'none') problems.push(`Doorway visitorRole should be 'none', got '${visitorRole(dwSite)}'`);
  try {
    deepStrictEqual(blockSiteRect(map, map.floors[1], dwG), blockSiteRect(map, map.floors[0], dwSite));
  } catch (err) {
    problems.push(`Doorways do not line up on site: ${(err as Error).message}`);
  }

  const route = findRoute(map, 'rm-gate', 'rm-office', { avoidStairs: false });
  const conns = route.steps.filter((s) => s.kind === 'connector');
  if (!route.found) problems.push(`Gate → Office route not found: ${route.reason}`);
  else {
    if (conns.length !== 2 || conns[0].type !== 'doorway' || conns[1].type !== 'stairs') {
      problems.push(`Expected [doorway, stairs] steps, got ${JSON.stringify(conns)}`);
    } else if (conns[0].up !== false) {
      problems.push('Expected doorway step up=false');
    }
    if (route.floorChanges !== 1) problems.push(`Expected floorChanges=1, got ${route.floorChanges}`);
    if (!(route.distance > 0)) problems.push(`Expected distance > 0, got ${route.distance}`);
  }

  // Unnamed doorway falls back to 'the door'.
  const unnamed = json(map);
  unnamed.blocks.find((b) => b.id === 'dw-site')!.label = '';
  const unnamedDoor = findRoute(unnamed, 'rm-gate', 'rm-office', { avoidStairs: false }).steps
    .find((s) => s.kind === 'connector' && s.type === 'doorway');
  if (!unnamedDoor || unnamedDoor.kind !== 'connector' || unnamedDoor.label !== 'the door') {
    problems.push(`Expected unnamed doorway label 'the door', got ${JSON.stringify(unnamedDoor)}`);
  }

  // Step-free fails without an elevator, and succeeds once an elevator pair is linked.
  if (findRoute(map, 'rm-gate', 'rm-office', { avoidStairs: true }).found) {
    problems.push('Expected avoidStairs route without elevator to fail');
  }
  const withLift = json(map);
  withLift.blocks.push(
    { id: 'el-g', floorId: 'f-g', type: 'elevator', x: 4, y: 6, w: 2, h: 2, ...TYPE_DEFAULTS.elevator, label: 'Lift', linkId: 'el-a', direction: 'both' },
    { id: 'el-1', floorId: 'f-1', type: 'elevator', x: 4, y: 6, w: 2, h: 2, ...TYPE_DEFAULTS.elevator, label: 'Lift', linkId: 'el-a', direction: 'both' },
  );
  const stepFree = findRoute(withLift, 'rm-gate', 'rm-office', { avoidStairs: true });
  const sfConns = stepFree.steps.filter((s) => s.kind === 'connector');
  if (!stepFree.found || sfConns.length !== 2 || sfConns[0].type !== 'doorway' || sfConns[1].type !== 'elevator' || stepFree.floorChanges !== 1) {
    problems.push(`Unexpected step-free doorway+elevator route: found=${stepFree.found}, changes=${stepFree.floorChanges}, conns=${JSON.stringify(sfConns)}`);
  }

  problems.push(...checkMap(map).problems);
  return problems;
}

/** Step 5(b): closing either side of a doorway blocks the route. */
function checkDoorwayClosed(): string[] {
  const problems: string[] = [];
  for (const id of ['dw-site', 'dw-g']) {
    const m = doorwayCampusMap();
    m.blocks.find((b) => b.id === id)!.closed = true;
    const r = findRoute(m, 'rm-gate', 'rm-office', { avoidStairs: false });
    if (r.found) problems.push(`Expected route to fail when ${id} is closed`);
  }
  return problems;
}

/** Step 5(c): toSite / fromSite exact round trip for turns 0–3 (and blockSiteRect matches floorWorldRect). */
function checkSiteCoords(): string[] {
  const problems: string[] = [];
  const pts: [number, number][] = [[0, 0], [20, 12], [3.5, 7.25], [19.5, 0.5]];
  for (const turn of [0, 1, 2, 3]) {
    const floor: Floor = { id: 'f-g', name: 'G', level: 0, gridW: 20, gridH: 12, visible: true, buildingId: 'b1' };
    const map: MapData = {
      id: `turn-${turn}`, name: `Turn ${turn}`, settings: { ...DEFAULT_SETTINGS },
      buildings: [{ id: 'b1', name: 'Tower', x: 20, y: 5, turn }],
      floors: [floor], blocks: [],
    };
    for (const [x, y] of pts) {
      const s = toSite(map, floor, x, y);
      const back = fromSite(map, floor, s.x, s.y);
      if (Math.abs(back.x - x) > 1e-9 || Math.abs(back.y - y) > 1e-9) {
        problems.push(`turn ${turn}: (${x},${y}) -> (${s.x},${s.y}) -> (${back.x},${back.y})`);
      }
    }
    try {
      deepStrictEqual(blockSiteRect(map, floor, { x: 0, y: 0, w: floor.gridW, h: floor.gridH }), floorWorldRect(map, floor));
    } catch (err) {
      problems.push(`turn ${turn} blockSiteRect != floorWorldRect: ${(err as Error).message}`);
    }
  }
  return problems;
}

/** Step 5(d): floorWallSegments cuts a gap where a doorway sits on the floor outline. */
function checkFloorWallGap(): string[] {
  const problems: string[] = [];
  const floor: Floor = { id: 'f-0', name: 'G', level: 0, gridW: 20, gridH: 12, visible: true, walls: true };
  const segLen = (segs: [number, number, number, number][]) =>
    segs.reduce((sum, [x0, y0, x1, y1]) => sum + Math.hypot(x1 - x0, y1 - y0), 0);

  const fullLen = segLen(floorWallSegments(floor));
  const doorBottom: Block = {
    id: 'dw-1', floorId: floor.id, type: 'doorway', x: 9, y: 11, w: 2, h: 1,
    ...TYPE_DEFAULTS.doorway, linkId: 'e1', direction: 'both',
  };
  const cutBottom = segLen(floorWallSegments(floor, [doorBottom]));
  if (Math.abs((fullLen - cutBottom) - doorBottom.w) > 1e-2) {
    problems.push(`Bottom doorway gap: expected length drop ${doorBottom.w}, got ${(fullLen - cutBottom).toFixed(4)}`);
  }

  const doorLeft: Block = {
    id: 'dw-2', floorId: floor.id, type: 'doorway', x: 0, y: 4, w: 1, h: 3,
    ...TYPE_DEFAULTS.doorway, linkId: 'e2', direction: 'both',
  };
  const cutLeft = segLen(floorWallSegments(floor, [doorLeft]));
  if (Math.abs((fullLen - cutLeft) - doorLeft.h) > 1e-2) {
    problems.push(`Left doorway gap: expected length drop ${doorLeft.h}, got ${(fullLen - cutLeft).toFixed(4)}`);
  }
  return problems;
}

/** Step 5(e): doorway blocks with linkId and closed round-trip through parseMap + upgradeMap / flattenDoc. */
function checkDoorwayRoundTrip(): string[] {
  const problems: string[] = [];
  const raw: any = {
    id: 'doorway-rt', name: 'Doorway round trip',
    settings: { ...DEFAULT_SETTINGS },
    buildings: [{ id: 'b1', name: 'Tower A', x: 10, y: 5, turn: 1 }],
    floors: [
      { id: 'f-site', name: 'Site', level: 0, gridW: 40, gridH: 30, visible: true },
      { id: 'f-g', name: 'G', level: 0, gridW: 20, gridH: 12, visible: true, buildingId: 'b1' },
    ],
    blocks: [
      { id: 'dw-1', floorId: 'f-site', type: 'doorway', x: 10, y: 10, w: 1, h: 2, ...TYPE_DEFAULTS.doorway, label: 'North door', linkId: 'ent-1', direction: 'both', closed: true, walls: true },
      { id: 'dw-2', floorId: 'f-g', type: 'doorway', x: 5, y: 11, w: 2, h: 1, ...TYPE_DEFAULTS.doorway, label: 'North door', linkId: 'ent-1', direction: 'both' },
    ],
  };

  const parsed = parseMap(raw.id, raw);
  const d1 = parsed.blocks.find((b) => b.id === 'dw-1');
  const d2 = parsed.blocks.find((b) => b.id === 'dw-2');
  if (d1?.type !== 'doorway' || d2?.type !== 'doorway') problems.push('parseMap did not keep doorway type');
  if (d1?.linkId !== 'ent-1' || d2?.linkId !== 'ent-1') problems.push('parseMap did not keep doorway linkId');
  if (d1?.closed !== true) problems.push('parseMap dropped doorway closed=true');
  if (d1 && 'walls' in d1) problems.push('parseMap kept walls on doorway');

  const doc = upgradeMap(parsed);
  problems.push(...checkTree(doc));
  const flat = flattenDoc(doc);
  try {
    deepStrictEqual(json(flat), json(parsed));
  } catch (err) {
    problems.push(`doorway round trip differs: ${(err as Error).message.slice(0, 2000)}`);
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

// Step 4 checks: wall corridor cut, 3-floor elevator route, walled room door routing, walls round trip.
for (const [label, list] of [
  ['wall corridor cut', checkWallCut(demos)],
  ['3-floor elevator route', checkElevatorRoute()],
  ['walled room & geometry', checkWalledRoom()],
  ['walls parseMap + tree round trip', checkWallsRoundTrip()],
  ['doorways', checkDoorways()],
  ['doorway closed', checkDoorwayClosed()],
  ['toSite/fromSite', checkSiteCoords()],
  ['floor wall gap', checkFloorWallGap()],
  ['doorway parseMap + tree round trip', checkDoorwayRoundTrip()],
] as const) {
  console.log(`${list.length ? 'FAIL' : 'OK  '}  ${label}`);
  for (const p of list) console.log(`      ${p}`);
  if (list.length) failed = true;
}

process.exit(failed ? 1 : 0);
