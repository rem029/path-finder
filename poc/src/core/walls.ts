/**
 * Pure geometry for thin room and floor walls (plan 03, step 4). No three.js, no store.
 *
 * A room with `walls: true` gets thin walls around its outline with one 2-cell door opening on the
 * side touching the most walkway. Both the scene (which draws the walls) and the pathfinder (which
 * only enters a walled room through its door) share `roomDoor` so the route always lands at the door.
 */
import type { Block, BlockDoor, DoorSide, Floor } from './types.ts';
import { DOOR_SIDES, isConnector } from './types.ts';
import { blockCellBounds, blockCellTest, blockOutline, blockRotation, isPlainBox, type Pt, trimsTo } from './blockShape.ts';
import { floorContains, shapeOutline } from './shape.ts';

export type { DoorSide };

export interface RoomDoor {
  side: DoorSide;
  /** Walkable outside cells forming the door threshold (1 or 2 adjacent cells). */
  cells: { x: number; y: number }[];
}

/** One straight wall segment in floor cells: [x0, y0, x1, y1]. */
export type WallSegment = [number, number, number, number];

/** Tie-breaking order when two sides touch the same number of walkable cells. */
const SIDE_ORDER: DoorSide[] = ['bottom', 'right', 'top', 'left'];
const EPS = 1e-4;

/** Walkable cell mask for one floor, matching pathfinder.ts (walkways + connectors, minus obstacles & walls). */
function walkableMask(floor: Floor, blocksOnFloor: Block[]): Uint8Array {
  const { gridW, gridH } = floor;
  const walkable = new Uint8Array(gridW * gridH);
  const paint = (b: Block, fn: (i: number, x: number, y: number) => void) => {
    const covers = blockCellTest(b, floor);
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let y = Math.max(0, y0); y < Math.min(gridH, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(gridW, x1); x++) {
        if (covers(x, y)) fn(y * gridW + x, x, y);
      }
    }
  };
  for (const b of blocksOnFloor) {
    if (b.floorId !== floor.id) continue;
    if (b.type === 'walkway') {
      const trim = trimsTo(b, floor);
      paint(b, (i, x, y) => { if (!trim || floorContains(floor, x + 0.5, y + 0.5)) walkable[i] = 1; });
    } else if (isConnector(b.type)) {
      paint(b, (i) => { walkable[i] = 1; });
    }
  }
  for (const b of blocksOnFloor) {
    if (b.floorId !== floor.id) continue;
    if (b.type === 'obstacle' || b.type === 'wall') paint(b, (i) => { walkable[i] = 0; });
  }
  return walkable;
}

/** Collects walkable outside cells touching a plain rectangular room, grouped by side. */
function rectOutsideCells(room: Block, floor: Floor, walkable: Uint8Array): Record<DoorSide, { x: number; y: number }[]> {
  const { gridW, gridH } = floor;
  const bySide: Record<DoorSide, { x: number; y: number }[]> = { top: [], right: [], bottom: [], left: [] };
  const add = (side: DoorSide, x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < gridW && y < gridH && walkable[y * gridW + x]) bySide[side].push({ x, y });
  };
  const { x0, y0, x1, y1 } = blockCellBounds(room);
  for (let x = x0; x < x1; x++) {
    add('top', x, y0 - 1);
    add('bottom', x, y1);
  }
  for (let y = y0; y < y1; y++) {
    add('left', x0 - 1, y);
    add('right', x1, y);
  }
  return bySide;
}

/** Collects walkable outside cells adjacent to a shaped room's covered cells, grouped by side. */
function shapedOutsideCells(room: Block, floor: Floor, walkable: Uint8Array): Record<DoorSide, { x: number; y: number }[]> {
  const { gridW, gridH } = floor;
  const covers = blockCellTest(room, floor);
  const { x0, y0, x1, y1 } = blockCellBounds(room);
  const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0);
  const cx1 = Math.min(gridW, x1), cy1 = Math.min(gridH, y1);
  const inside = new Set<number>();
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      if (covers(x, y)) inside.add(y * gridW + x);
    }
  }
  if (!inside.size) return rectOutsideCells(room, floor, walkable);

  const bySide: Record<DoorSide, { x: number; y: number }[]> = { top: [], right: [], bottom: [], left: [] };
  const seen: Record<DoorSide, Set<number>> = { top: new Set(), right: new Set(), bottom: new Set(), left: new Set() };
  const dirs: [DoorSide, number, number][] = [['top', 0, -1], ['right', 1, 0], ['bottom', 0, 1], ['left', -1, 0]];
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      if (!inside.has(y * gridW + x)) continue;
      for (const [side, dx, dy] of dirs) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
        const ni = ny * gridW + nx;
        const inBox = nx >= cx0 && nx < cx1 && ny >= cy0 && ny < cy1;
        if ((inBox && inside.has(ni)) || !walkable[ni] || seen[side].has(ni)) continue;
        seen[side].add(ni);
        bySide[side].push({ x: nx, y: ny });
      }
    }
  }
  return bySide;
}

/** Maps a room-frame door (`side`, `at`) into floor-grid side and direction by the room's rotation rounded to 90°. */
function mapRoomDoor(door: BlockDoor, deg: number): { side: DoorSide; at: number } {
  // Positive `deg` turns clockwise on the plan (x right, y down): top → right → bottom → left.
  const q = ((Math.round(deg / 90) % 4) + 4) % 4;
  const side = DOOR_SIDES[(DOOR_SIDES.indexOf(door.side) + q) % 4];
  const clamped = Math.max(0, Math.min(1, door.at));
  // Flip `at` when the rotation reverses the side's left→right / top→bottom sweep on the floor grid.
  const flip =
    q === 2 ||
    (q === 1 && (door.side === 'right' || door.side === 'left')) ||
    (q === 3 && (door.side === 'top' || door.side === 'bottom'));
  return { side, at: flip ? 1 - clamped : clamped };
}

/** Picks the 2 adjacent cells nearest `target` along `side` (defaulting to the room's middle; 1 cell if no adjacent pair exists). */
function pickDoorCells(room: Block, side: DoorSide, cells: { x: number; y: number }[], target?: number): { x: number; y: number }[] {
  const horiz = side === 'top' || side === 'bottom';
  const aim = target ?? (horiz ? room.x + room.w / 2 : room.y + room.h / 2);
  const sorted = [...cells].sort((a, b) => (horiz ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));

  let bestPair: [{ x: number; y: number }, { x: number; y: number }] | null = null;
  let bestPairDist = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      const adjacent = horiz ? a.y === b.y && b.x === a.x + 1 : a.x === b.x && b.y === a.y + 1;
      if (!adjacent) continue;
      const pairMid = horiz ? a.x + 1 : a.y + 1;
      const d = Math.abs(pairMid - aim);
      if (d < bestPairDist - 1e-9) {
        bestPairDist = d;
        bestPair = [a, b];
      }
    }
  }
  if (bestPair) return bestPair;

  let best = sorted[0];
  let bestDist = Infinity;
  for (const c of sorted) {
    const d = Math.abs((horiz ? c.x + 0.5 : c.y + 0.5) - aim);
    if (d < bestDist - 1e-9) {
      bestDist = d;
      best = c;
    }
  }
  return [best];
}

/**
 * Finds the door for a walled room. When `room.door` is set, maps its room-frame side/position onto
 * the floor grid and picks 2 adjacent outside cells there (even if not walkable), falling back to
 * automatic if that side has no outside cells on the floor. Otherwise picks the side with the most
 * adjacent walkable cells (ties: bottom, right, top, left), and the 2 adjacent outside cells nearest
 * the middle of that side (1 if only one exists). Null when no side touches a walkway. Deterministic.
 * Pass `walkable` (gridW × gridH) to evaluate against a prebuilt walkable mask instead of `blocksOnFloor`.
 */
export function roomDoor(room: Block, blocksOnFloor: Block[], floor: Floor, walkable?: Uint8Array): RoomDoor | null {
  const plain = isPlainBox(room, floor);
  if (room.door) {
    const { side, at } = mapRoomDoor(room.door, blockRotation(room));
    const all = new Uint8Array(floor.gridW * floor.gridH).fill(1);
    const allBySide = plain ? rectOutsideCells(room, floor, all) : shapedOutsideCells(room, floor, all);
    const candidates = allBySide[side];
    if (candidates.length) {
      const horiz = side === 'top' || side === 'bottom';
      const sorted = [...candidates].sort((a, b) => (horiz ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
      const lo = horiz ? sorted[0].x : sorted[0].y;
      const hi = (horiz ? sorted[sorted.length - 1].x : sorted[sorted.length - 1].y) + 1;
      return { side, cells: pickDoorCells(room, side, sorted, lo + at * (hi - lo)) };
    }
  }

  const mask = walkable ?? walkableMask(floor, blocksOnFloor);
  const bySide = plain
    ? rectOutsideCells(room, floor, mask)
    : shapedOutsideCells(room, floor, mask);

  let bestSide: DoorSide | null = null;
  let bestCells: { x: number; y: number }[] = [];
  for (const side of SIDE_ORDER) {
    if (bySide[side].length > bestCells.length) {
      bestSide = side;
      bestCells = bySide[side];
    }
  }
  if (!bestSide) return null;
  return { side: bestSide, cells: pickDoorCells(room, bestSide, bestCells) };
}

/** Closed polygon loop → non-degenerate line segments. */
function loopSegments(pts: Pt[]): WallSegment[] {
  const out: WallSegment[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) out.push([a[0], a[1], b[0], b[1]]);
  }
  return out;
}

/** Subtracts an axis-aligned box [x0, x1] × [y0, y1] from one segment, returning the kept 0, 1 or 2 pieces. */
function subtractBox(seg: WallSegment, x0: number, y0: number, x1: number, y1: number): WallSegment[] {
  const [ax, ay, bx, by] = seg;
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  const clip = (p: number, q: number) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  const hits = clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
  if (!hits || t1 - t0 <= 1e-6) return [seg];
  const out: WallSegment[] = [];
  if (t0 > 1e-6) out.push([ax, ay, ax + dx * t0, ay + dy * t0]);
  if (t1 < 1 - 1e-6) out.push([ax + dx * t1, ay + dy * t1, bx, by]);
  return out;
}

/**
 * Wall segments for a room's outline in floor cells, with a gap for `door` (when given).
 * Plain rectangles use exact edge splits; turned rooms subtract each door cell expanded by 0.5;
 * other shapes use `blockOutline` clipped by a 2-cell band covering the door cell and the room
 * cell beside it.
 */
export function roomWallSegments(room: Block, door: RoomDoor | null, floor?: Floor | null): WallSegment[] {
  const { x0, y0, x1, y1 } = blockCellBounds(room);
  const hasDoor = !!door && door.cells.length > 0;

  if (isPlainBox(room, floor)) {
    const out: WallSegment[] = [];
    const spanX = hasDoor && (door.side === 'top' || door.side === 'bottom')
      ? [Math.max(x0, Math.min(...door.cells.map((c) => c.x))), Math.min(x1, Math.max(...door.cells.map((c) => c.x)) + 1)]
      : null;
    const spanY = hasDoor && (door.side === 'left' || door.side === 'right')
      ? [Math.max(y0, Math.min(...door.cells.map((c) => c.y))), Math.min(y1, Math.max(...door.cells.map((c) => c.y)) + 1)]
      : null;

    const addH = (y: number, cut: number[] | null) => {
      if (!cut || cut[1] <= cut[0]) { out.push([x0, y, x1, y]); return; }
      if (cut[0] > x0) out.push([x0, y, cut[0], y]);
      if (cut[1] < x1) out.push([cut[1], y, x1, y]);
    };
    const addV = (x: number, cut: number[] | null) => {
      if (!cut || cut[1] <= cut[0]) { out.push([x, y0, x, y1]); return; }
      if (cut[0] > y0) out.push([x, y0, x, cut[0]]);
      if (cut[1] < y1) out.push([x, cut[1], x, y1]);
    };

    addH(y0, door?.side === 'top' ? spanX : null);
    addV(x1, door?.side === 'right' ? spanY : null);
    addH(y1, door?.side === 'bottom' ? spanX : null);
    addV(x0, door?.side === 'left' ? spanY : null);
    return out;
  }

  const { outer, holes } = blockOutline(room, floor);
  let segs = loopSegments(outer);
  if (hasDoor) {
    if (blockRotation(room) !== 0) {
      // Turned rooms: cut the gap by subtracting each door cell's square grown by 0.5 cell on every side.
      for (const c of door.cells) {
        segs = segs.flatMap((s) => subtractBox(s, c.x - 0.5, c.y - 0.5, c.x + 1.5, c.y + 1.5));
      }
    } else {
      // 2-cell band covering the door cell and the room cell beside it, inset slightly so
      // perpendicular jamb walls and the opposite wall (on 1-cell-thick parts) stay intact.
      // Works for curved outlines (ovals/hexagons) and merged concave shapes (L/T rooms).
      let bx0: number, by0: number, bx1: number, by1: number;
      if (door.side === 'top' || door.side === 'bottom') {
        const d0 = Math.min(...door.cells.map((c) => c.x));
        const d1 = Math.max(...door.cells.map((c) => c.x)) + 1;
        const cy = door.cells[0].y;
        bx0 = d0 + EPS;
        bx1 = d1 - EPS;
        if (door.side === 'top') { by0 = cy + EPS; by1 = cy + 2 - EPS; }
        else { by0 = cy - 1 + EPS; by1 = cy + 1 - EPS; }
      } else {
        const d0 = Math.min(...door.cells.map((c) => c.y));
        const d1 = Math.max(...door.cells.map((c) => c.y)) + 1;
        const cx = door.cells[0].x;
        by0 = d0 + EPS;
        by1 = d1 - EPS;
        if (door.side === 'left') { bx0 = cx + EPS; bx1 = cx + 2 - EPS; }
        else { bx0 = cx - 1 + EPS; bx1 = cx + 1 - EPS; }
      }
      if (bx1 > bx0 && by1 > by0) {
        segs = segs.flatMap((s) => subtractBox(s, bx0, by0, bx1, by1));
      }
    }
    // Drop the EPS-long slivers the inset band leaves at the door jambs.
    segs = segs.filter(([ax, ay, bx, by]) => Math.hypot(bx - ax, by - ay) > 1e-3);
  }
  for (const h of holes) segs.push(...loopSegments(h));
  return segs;
}

/** Floor outline segments: grid rectangle, or smooth shape outer loop + optional hole. */
export function floorOutlineSegments(floor: Floor): WallSegment[] {
  if (!floor.shape || floor.shape.kind === 'grid') {
    return [
      [0, 0, floor.gridW, 0],
      [floor.gridW, 0, floor.gridW, floor.gridH],
      [floor.gridW, floor.gridH, 0, floor.gridH],
      [0, floor.gridH, 0, 0],
    ];
  }
  const { outer, hole } = shapeOutline(floor.shape);
  return [...loopSegments(outer), ...(hole ? loopSegments(hole) : [])];
}

/** Closest point on segment [ax, ay, bx, by] to (px, py), plus squared distance. */
export function closestOnSegment(px: number, py: number, [ax, ay, bx, by]: WallSegment): { x: number; y: number; dist2: number } {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { x, y, dist2: (px - x) ** 2 + (py - y) ** 2 };
}

/**
 * Wall segments along a floor's outline (grid rectangle, or smooth shape including any hole),
 * with gaps cut where doorways on that floor overlap the outline.
 */
export function floorWallSegments(floor: Floor, blocksOnFloor: Block[] = []): WallSegment[] {
  let segs = floorOutlineSegments(floor);
  for (const b of blocksOnFloor) {
    if (b.floorId !== floor.id || b.type !== 'doorway') continue;
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    segs = segs.flatMap((s) => subtractBox(s, x0 - EPS, y0 - EPS, x1 + EPS, y1 + EPS));
  }
  return segs;
}

/**
 * Snaps a doorway on a building floor onto the nearest point of the floor's wall/outline:
 * grid floors → nearest side to its centre, lying along that edge and clamped inside the grid;
 * shaped floors → centred on the nearest outline point, rounded and clamped.
 * Returns null only when nothing changes (same x, y, w, h and no rotation).
 */
export function doorwayOnWall(
  floor: Floor,
  b: Pick<Block, 'x' | 'y' | 'w' | 'h' | 'rotation'>,
): { x: number; y: number; w: number; h: number } | null {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)) || 0;

  let x: number, y: number, w: number, h: number;
  if (!floor.shape || floor.shape.kind === 'grid') {
    const sides: [DoorSide, number][] = [
      ['top', Math.abs(cy)],
      ['bottom', Math.abs(floor.gridH - cy)],
      ['left', Math.abs(cx)],
      ['right', Math.abs(floor.gridW - cx)],
    ];
    let nearest = sides[0][0];
    let best = sides[0][1];
    for (let i = 1; i < sides.length; i++) {
      if (sides[i][1] < best) { best = sides[i][1]; nearest = sides[i][0]; }
    }
    const long = Math.max(b.w, b.h);
    const short = Math.min(b.w, b.h);
    const horiz = nearest === 'top' || nearest === 'bottom';
    w = Math.max(1, Math.min(floor.gridW, Math.round(horiz ? long : short)));
    h = Math.max(1, Math.min(floor.gridH, Math.round(horiz ? short : long)));
    x = nearest === 'left' ? 0 : nearest === 'right' ? floor.gridW - w : clamp(Math.round(cx - w / 2), 0, floor.gridW - w);
    y = nearest === 'top' ? 0 : nearest === 'bottom' ? floor.gridH - h : clamp(Math.round(cy - h / 2), 0, floor.gridH - h);
  } else {
    const segs = floorOutlineSegments(floor);
    if (!segs.length) return null;
    let best = closestOnSegment(cx, cy, segs[0]);
    for (let i = 1; i < segs.length; i++) {
      const c = closestOnSegment(cx, cy, segs[i]);
      if (c.dist2 < best.dist2) best = c;
    }
    w = Math.max(1, Math.min(floor.gridW, Math.round(b.w)));
    h = Math.max(1, Math.min(floor.gridH, Math.round(b.h)));
    x = clamp(Math.round(best.x - w / 2), 0, floor.gridW - w);
    y = clamp(Math.round(best.y - h / 2), 0, floor.gridH - h);
  }

  if (x === b.x && y === b.y && w === b.w && h === b.h && !b.rotation) return null;
  return { x, y, w, h };
}
