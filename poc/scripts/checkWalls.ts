import { mergeBlocks } from '../src/core/merge.ts';
import { findRoute } from '../src/core/pathfinder.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS, type Block, type BlockType, type Floor, type MapData } from '../src/core/types.ts';
import { closestOnSegment, roomDoor, roomWallSegments, type RoomDoor, type WallSegment } from '../src/core/walls.ts';

const floor: Floor = { id: 'f1', name: 'Floor 1', level: 0, gridW: 20, gridH: 20, visible: true };

const mk = (
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: Partial<Block> & { type?: BlockType } = {},
): Block => {
  const type = opts.type ?? 'room';
  return {
    id,
    floorId: floor.id,
    type,
    x,
    y,
    w,
    h,
    height: TYPE_DEFAULTS[type].height,
    color: TYPE_DEFAULTS[type].color,
    label: '',
    linkId: null,
    direction: 'both',
    ...opts,
  };
};

const mkMap = (blocks: Block[]): MapData => ({
  id: 'check-walls',
  name: 'Walls check',
  settings: DEFAULT_SETTINGS,
  floors: [floor],
  blocks,
});

const totalLength = (segs: WallSegment[]) =>
  segs.reduce((sum, [ax, ay, bx, by]) => sum + Math.hypot(bx - ax, by - ay), 0);

const minDistToSegs = (px: number, py: number, segs: WallSegment[]) => {
  let best = Infinity;
  for (const s of segs) {
    const d = Math.sqrt(closestOnSegment(px, py, s).dist2);
    if (d < best) best = d;
  }
  return best;
};

const doorEdgeMidpoint = (door: RoomDoor): [number, number] => {
  if (door.side === 'top' || door.side === 'bottom') {
    const x0 = Math.min(...door.cells.map((c) => c.x));
    const x1 = Math.max(...door.cells.map((c) => c.x)) + 1;
    const cy = door.cells[0].y;
    return [(x0 + x1) / 2, door.side === 'top' ? cy + 1 : cy];
  }
  const y0 = Math.min(...door.cells.map((c) => c.y));
  const y1 = Math.max(...door.cells.map((c) => c.y)) + 1;
  const cx = door.cells[0].x;
  return [door.side === 'left' ? cx + 1 : cx, (y0 + y1) / 2];
};

const near = (a: number, b: number, eps = 1e-4) => Math.abs(a - b) <= eps;

function makeLRoom(): Block {
  const res = mergeBlocks(
    mkMap([
      mk('a', 2, 2, 6, 2, { walls: true, label: 'L Room' }),
      mk('b', 2, 4, 2, 4),
    ]),
    ['a', 'b'],
  );
  if (!res.ok) throw new Error(`merge failed: ${res.reason}`);
  return res.block;
}

let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

check('1. L-shaped room door at bottom of short leg (row 8)', () => {
  const lRoom = makeLRoom();
  const blocks = [lRoom, mk('w1', 2, 8, 2, 1, { type: 'walkway' })];
  const door = roomDoor(lRoom, blocks, floor);
  assert(door, 'expected a door');
  assert(door.side === 'bottom', `expected side "bottom", got "${door.side}"`);
  assert(door.cells.length === 2, `expected 2 door cells, got ${door.cells.length}`);
  assert(door.cells.every((c) => c.y === 8), `expected cells on row 8, got ${JSON.stringify(door.cells)}`);

  const segs = roomWallSegments(lRoom, door, floor);
  const [mx, my] = doorEdgeMidpoint(door);
  const gapDist = minDistToSegs(mx, my, segs);
  assert(gapDist > 0.1, `expected gap at door midpoint (${mx}, ${my}), nearest segment distance ${gapDist}`);

  // Other bottom-facing edge (long arm at y=4), top edge, and jambs remain walled.
  assert(minDistToSegs(6, 4, segs) < 1e-4, 'expected long-arm bottom edge at (6, 4) to remain walled');
  assert(minDistToSegs(5, 2, segs) < 1e-4, 'expected top edge at (5, 2) to remain walled');
  assert(minDistToSegs(2, 7.5, segs) < 1e-4, 'expected left jamb at (2, 7.5) to remain walled');
  assert(minDistToSegs(4, 7.5, segs) < 1e-4, 'expected right jamb at (4, 7.5) to remain walled');
});

check('2. L-shaped room door at inner-corner bottom edge (row 4)', () => {
  const lRoom = makeLRoom();
  const blocks = [lRoom, mk('w1', 4, 4, 4, 1, { type: 'walkway' })];
  const door = roomDoor(lRoom, blocks, floor);
  assert(door, 'expected a door');
  assert(door.side === 'bottom', `expected side "bottom", got "${door.side}"`);
  assert(door.cells.length === 2, `expected 2 door cells, got ${door.cells.length}`);
  assert(door.cells.every((c) => c.y === 4 && c.x >= 4 && c.x < 8), `unexpected door cells ${JSON.stringify(door.cells)}`);

  const segs = roomWallSegments(lRoom, door, floor);
  const [mx, my] = doorEdgeMidpoint(door);
  const gapDist = minDistToSegs(mx, my, segs);
  assert(gapDist > 0.1, `expected gap at door midpoint (${mx}, ${my}), nearest segment distance ${gapDist}`);

  // Outer box bottom at row 8 and inner vertical wall remain walled.
  assert(minDistToSegs(3, 8, segs) < 1e-4, 'expected short-leg bottom at (3, 8) to remain walled');
  assert(minDistToSegs(4, 5, segs) < 1e-4, 'expected inner vertical wall at (4, 5) to remain walled');
  assert(minDistToSegs(5, 2, segs) < 1e-4, 'expected top edge at (5, 2) to remain walled');
});

check('3. Unturned oval room with walkway below', () => {
  const oval = mk('o', 4, 2, 6, 4, { shape: 'oval', walls: true });
  const blocks = [oval, mk('w1', 4, 6, 6, 2, { type: 'walkway' })];
  const door = roomDoor(oval, blocks, floor);
  assert(door, 'expected a door');
  assert(door.side === 'bottom', `expected side "bottom", got "${door.side}"`);

  const fullSegs = roomWallSegments(oval, null, floor);
  const doorSegs = roomWallSegments(oval, door, floor);
  const [mx, my] = doorEdgeMidpoint(door);
  const gapDist = minDistToSegs(mx, my, doorSegs);
  assert(gapDist > 0.3, `expected gap > 0.3 at door midpoint (${mx}, ${my}), got ${gapDist}`);
  assert(
    totalLength(doorSegs) < totalLength(fullSegs) - 0.5,
    `expected shorter wall length with door: ${totalLength(doorSegs)} vs ${totalLength(fullSegs)}`,
  );
});

check('4. Plain rectangle walled room unchanged', () => {
  const rect = mk('r', 2, 2, 6, 4, { walls: true });
  const blocks = [rect, mk('w1', 2, 6, 6, 2, { type: 'walkway' })];
  const door = roomDoor(rect, blocks, floor);
  assert(door, 'expected a door');
  assert(door.side === 'bottom', `expected side "bottom", got "${door.side}"`);
  assert(door.cells.length === 2, `expected 2 door cells, got ${door.cells.length}`);
  assert(door.cells.every((c) => c.y === 6), `expected cells on row 6, got ${JSON.stringify(door.cells)}`);

  const segs = roomWallSegments(rect, door, floor);
  const [mx, my] = doorEdgeMidpoint(door);
  assert(minDistToSegs(mx, my, segs) > 0.5, `expected gap at box edge midpoint (${mx}, ${my})`);
  assert(minDistToSegs(2.5, 6, segs) < 1e-4, 'expected left portion of bottom edge to remain walled');
  assert(minDistToSegs(7.5, 6, segs) < 1e-4, 'expected right portion of bottom edge to remain walled');
  assert(minDistToSegs(5, 2, segs) < 1e-4, 'expected top edge to remain walled');
  assert(near(totalLength(segs), 2 * (6 + 4) - 2), `unexpected wall length ${totalLength(segs)}`);
});

check('5. Route into merged L room enters through door cells', () => {
  const lRoom = makeLRoom();
  const walk = mk('w1', 2, 8, 2, 3, { type: 'walkway' });
  const start = mk('s1', 2, 10, 1, 1, { type: 'marker', label: 'Start' });
  const blocks = [lRoom, walk, start];
  const door = roomDoor(lRoom, blocks, floor);
  assert(door, 'expected a door');

  const route = findRoute(mkMap(blocks), start.id, lRoom.id, { avoidStairs: false });
  assert(route.found, `expected route, got: ${route.reason}`);
  assert(route.points.length >= 2, `expected at least 2 route points, got ${route.points.length}`);

  const lastWalkPt = route.points[route.points.length - 2];
  const reachedDoor = door.cells.some(
    (c) => Math.floor(lastWalkPt.x) === c.x && Math.floor(lastWalkPt.y) === c.y,
  );
  assert(
    reachedDoor,
    `expected last walkway point (${lastWalkPt.x}, ${lastWalkPt.y}) in door cells ${JSON.stringify(door.cells)}; route=${JSON.stringify(route.points)}`,
  );
});

if (failed > 0) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll 5 checks passed.');
