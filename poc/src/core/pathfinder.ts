import { isConnector, isStartPoint, visitorRole } from './types.ts';
import type { Block, BlockType, Floor, MapData } from './types.ts';
import { blockSiteRect, buildingOf, floorCoversSitePoint, floorElevation, floorPlacement, fromSite, rotTrig, toSite } from './buildings.ts';
import { floorContains, shapeContains } from './shape.ts';
import { blockCellBounds, blockCellTest, blockCellTouch, isPlainBox, trimsTo } from './blockShape.ts';
import { closestOnSegment, floorOutlineSegments, roomDoor } from './walls.ts';

export interface RouteOptions {
  avoidStairs: boolean;
}

export interface RoutePoint {
  floorId: string;
  /** Cell-centre coordinates in grid units (x along world X, y along world Z). */
  x: number;
  y: number;
}

export type RouteStep =
  | { kind: 'start'; label: string; floorId: string }
  /** `along`: a named walkway (with details) that most of this walk follows. */
  | { kind: 'walk'; floorId: string; distance: number; along?: { label: string; blockId: string } }
  /** `notice`: the connector's notice, shown as a warning in the directions. */
  | { kind: 'connector'; type: BlockType; label: string; blockId: string; fromFloorId: string; toFloorId: string; up: boolean; notice?: string }
  | { kind: 'arrive'; label: string; floorId: string };

export interface RouteResult {
  found: boolean;
  reason?: string;
  fromId: string;
  toId: string;
  points: RoutePoint[];
  steps: RouteStep[];
  /** Metres walked (including doorway crossings; stair/escalator/elevator cost is not included). */
  distance: number;
  floorChanges: number;
}

/** Cost of moving one level, in cell units. Escalators are preferred over stairs. */
const LEVEL_COST: Record<string, number> = { escalator: 4, stairs: 7 };
/**
 * Elevator cost = fixed wait + small per-level ride cost (in cell units):
 *  - 8 cells fixed wait: for a 1-level hop (10) escalators (4) and stairs (7) stay preferred.
 *  - 2 cells per level: for longer trips (3+ levels) or when avoiding stairs, one lift ride beats walking floors.
 */
const ELEVATOR_WAIT = 8;
const ELEVATOR_PER_LEVEL = 2;
const SQRT2 = Math.SQRT2;

interface FloorGrid {
  floor: Floor;
  index: number;
  offset: number;
  walkable: Uint8Array;
  /** Block index + 1 of the connector covering a cell, or 0. */
  connector: Int32Array;
}

interface VerticalLink {
  target: Block;
  targetGrid: FloorGrid;
  up: boolean;
  cost: number;
}

/** Builds per-floor walkability grids: walkways and connectors are walkable, obstacles and walls block every cell they touch. */
function buildGrids(map: MapData, blocks: Block[]) {
  const grids = new Map<string, FloorGrid>();
  let offset = 0;
  [...map.floors].sort((a, b) => a.level - b.level).forEach((floor, index) => {
    const size = floor.gridW * floor.gridH;
    grids.set(floor.id, {
      floor, index, offset,
      walkable: new Uint8Array(size),
      connector: new Int32Array(size),
    });
    offset += size;
  });

  // Walkways and connectors use the centre rule (`blockCellTest`); obstacles and walls pass `blockCellTouch`.
  const paint = (b: Block, fn: (g: FloorGrid, i: number) => void, test = blockCellTest) => {
    const g = grids.get(b.floorId);
    if (!g) return;
    const { gridW, gridH } = g.floor;
    const covers = test(b, g.floor);
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let y = Math.max(0, y0); y < Math.min(gridH, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(gridW, x1); x++) if (covers(x, y)) fn(g, y * gridW + x);
  };

  blocks.forEach((b, bi) => {
    // Smooth floor shapes trim walkways at their edge: cells whose centre is off the floor don't count.
    if (b.type === 'walkway') {
      const trim = trimsTo(b, grids.get(b.floorId)?.floor);
      paint(b, (g, i) => {
        const x = i % g.floor.gridW, y = Math.floor(i / g.floor.gridW);
        if (!trim || floorContains(g.floor, x + 0.5, y + 0.5)) g.walkable[i] = 1;
      });
    }
    if (isConnector(b.type)) paint(b, (g, i) => { g.walkable[i] = 1; g.connector[i] = bi + 1; });
  });
  blocks.forEach((b) => (b.type === 'obstacle' || b.type === 'wall') && paint(b, (g, i) => { g.walkable[i] = 0; g.connector[i] = 0; }, blockCellTouch));
  return { grids, total: offset };
}

/** Walkable cells inside a block or touching its edges (walled rooms only through their door). */
function accessCells(b: Block, g: FloorGrid, blocksOnFloor: Block[]): number[] {
  const { gridW, gridH } = g.floor;
  if (b.type === 'room' && b.walls) {
    const door = roomDoor(b, blocksOnFloor, g.floor);
    if (!door) return [];
    return door.cells
      .filter((c) => c.x >= 0 && c.y >= 0 && c.x < gridW && c.y < gridH && g.walkable[c.y * gridW + c.x])
      .map((c) => g.offset + c.y * gridW + c.x);
  }
  const out: number[] = [];
  const { x0, y0, x1, y1 } = blockCellBounds(b);
  // Shaped blocks (curved shops…): walkable cells next to the cells the outline covers, not the whole bounding box.
  if (!isPlainBox(b, g.floor)) {
    const covers = blockCellTest(b, g.floor);
    const seen = new Set<number>();
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!covers(x, y)) continue;
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
        const i = ny * gridW + nx;
        if (g.walkable[i] && !seen.has(i)) { seen.add(i); out.push(g.offset + i); }
      }
    }
    if (out.length) return out;
  }
  for (let y = y0 - 1; y <= y1; y++) {
    for (let x = x0 - 1; x <= x1; x++) {
      if (x < 0 || y < 0 || x >= gridW || y >= gridH) continue;
      const corner = (x === x0 - 1 || x === x1) && (y === y0 - 1 || y === y1);
      if (corner) continue;
      const i = y * gridW + x;
      if (g.walkable[i]) out.push(g.offset + i);
    }
  }
  return out;
}

/** Minimal binary heap keyed by f-score. */
class Heap {
  private items: number[] = [];
  private score: Float64Array;
  constructor(score: Float64Array) {
    this.score = score;
  }
  get size() { return this.items.length; }
  push(n: number) {
    const a = this.items;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.score[a[p]] <= this.score[a[i]]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): number {
    const a = this.items;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && this.score[a[l]] < this.score[a[m]]) m = l;
        if (r < a.length && this.score[a[r]] < this.score[a[m]]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** True when doorway `d` touches its floor's outer edge (or smooth outline / hole). */
function touchesFloorOutline(floor: Floor, d: Block): boolean {
  const { x0, y0, x1, y1 } = blockCellBounds(d);
  if (!floor.shape || floor.shape.kind === 'grid') {
    return x0 <= 0 || y0 <= 0 || x1 >= floor.gridW || y1 >= floor.gridH;
  }
  if (x0 <= 0 || y0 <= 0 || x1 >= floor.gridW || y1 >= floor.gridH) return true;
  const s = floor.shape;
  const e = 0.02;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (
        !shapeContains(s, x - e, y - e) ||
        !shapeContains(s, x + 1 + e, y - e) ||
        !shapeContains(s, x - e, y + 1 + e) ||
        !shapeContains(s, x + 1 + e, y + 1 + e)
      ) return true;
    }
  }
  return false;
}

/** Doorway's centre pushed outward by (half its thickness + 0.5 cell) across the nearest outline edge, in local floor cells. */
function entranceOutsidePoint(floor: Floor, d: Block): { x: number; y: number } {
  const cx = d.x + d.w / 2;
  const cy = d.y + d.h / 2;
  const { x0, y0, x1, y1 } = blockCellBounds(d);
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;

  if (!floor.shape || floor.shape.kind === 'grid') {
    const sides: [number, number, number, number][] = [
      [Math.abs(cy), 0, -1, hh],
      [Math.abs(floor.gridH - cy), 0, 1, hh],
      [Math.abs(cx), -1, 0, hw],
      [Math.abs(floor.gridW - cx), 1, 0, hw],
    ];
    let best = sides[0];
    for (let i = 1; i < sides.length; i++) if (sides[i][0] < best[0]) best = sides[i];
    const push = best[3] + 0.5;
    return { x: cx + best[1] * push, y: cy + best[2] * push };
  }

  const segs = floorOutlineSegments(floor);
  if (!segs.length) return { x: cx, y: cy };
  let bestSeg = segs[0];
  let bestPt = closestOnSegment(cx, cy, bestSeg);
  for (let i = 1; i < segs.length; i++) {
    const c = closestOnSegment(cx, cy, segs[i]);
    if (c.dist2 < bestPt.dist2) { bestPt = c; bestSeg = segs[i]; }
  }
  const dx = bestSeg[2] - bestSeg[0];
  const dy = bestSeg[3] - bestSeg[1];
  const len = Math.hypot(dx, dy) || 1;
  let nx = dy / len;
  let ny = -dx / len;
  const s = floor.shape;
  const inPos = shapeContains(s, bestPt.x + nx * 0.05, bestPt.y + ny * 0.05);
  const inNeg = shapeContains(s, bestPt.x - nx * 0.05, bestPt.y - ny * 0.05);
  if (inPos && !inNeg) { nx = -nx; ny = -ny; }
  else if (inPos === inNeg && (bestPt.x - s.cx) * nx + (bestPt.y - s.cy) * ny < 0) { nx = -nx; ny = -ny; }
  const half = Math.abs(nx) * hw + Math.abs(ny) * hh;
  const push = half + 0.5;
  return { x: cx + nx * push, y: cy + ny * push };
}

/** Finds the outside floor and site landing point for an unlinked building doorway on its floor's outline. */
function resolveEntrance(map: MapData, d: Block): { outside: Floor; sitePt: { x: number; y: number } } | null {
  if (d.type !== 'doorway' || d.linkId) return null;
  const floor = map.floors.find((f) => f.id === d.floorId);
  const bld = floor ? buildingOf(map, floor) : undefined;
  if (!floor || !bld) return null;
  if (!touchesFloorOutline(floor, d)) return null;

  const localOut = entranceOutsidePoint(floor, d);
  const sitePt = toSite(map, floor, localOut.x, localOut.y);
  const elev = floorElevation(map, floor);

  let outside: Floor | null = null;
  let bestDiff = Infinity;
  for (const f of map.floors) {
    if ((buildingOf(map, f)?.id ?? null) === bld.id) continue;
    const diff = Math.abs(floorElevation(map, f) - elev);
    if (diff > 0.5 || diff >= bestDiff) continue;
    if (!floorCoversSitePoint(map, f, sitePt.x, sitePt.y)) continue;
    bestDiff = diff;
    outside = f;
  }
  return outside ? { outside, sitePt } : null;
}

/** For an unlinked doorway on a building floor's outline, returns the same-height floor outside it (or null). */
export function entranceOutside(map: MapData, d: Block): Floor | null {
  return resolveEntrance(map, d)?.outside ?? null;
}

/**
 * Returns a new block list where unlinked open doorways on a building floor's outline are paired
 * with a phantom doorway on the same-height floor outside (never mutates `map` or `blocks`).
 */
export function withEntrances(map: MapData, blocks: Block[]): Block[] {
  const out: Block[] = [];
  const phantoms: Block[] = [];
  for (const b of blocks) {
    if (b.type === 'doorway' && !b.linkId && !b.closed) {
      const hit = resolveEntrance(map, b);
      if (hit) {
        const { outside, sitePt } = hit;
        const p = fromSite(map, outside, sitePt.x, sitePt.y);
        const px = Math.max(0, Math.min(outside.gridW - 1, Math.floor(p.x)));
        const py = Math.max(0, Math.min(outside.gridH - 1, Math.floor(p.y)));
        const linkId = `entrance:${b.id}`;
        out.push({ ...b, linkId });
        phantoms.push({
          ...b,
          id: `${b.id}:outside`,
          floorId: outside.id,
          x: px,
          y: py,
          w: 1,
          h: 1,
          rotation: undefined,
          linkId,
        });
        continue;
      }
    }
    out.push(b);
  }
  return phantoms.length ? [...out, ...phantoms] : out;
}

/** Builds vertical/cross-floor links between open connectors in each link group. */
function buildLinks(
  map: MapData,
  blocks: Block[],
  grids: Map<string, FloorGrid>,
  opts: RouteOptions,
): Map<number, VerticalLink[]> {
  const links = new Map<number, VerticalLink[]>();
  const addLink = (idx: number, link: VerticalLink) =>
    (links.get(idx) ?? links.set(idx, []).get(idx)!).push(link);
  const groups = new Map<string, Block[]>();
  blocks.forEach((b) => b.linkId && isConnector(b.type) && grids.has(b.floorId) &&
    (groups.get(b.linkId) ?? groups.set(b.linkId, []).get(b.linkId)!).push(b));
  for (const group of groups.values()) {
    group.sort((a, b) => grids.get(a.floorId)!.floor.level - grids.get(b.floorId)!.floor.level);
    // Pure elevator groups join every pair of open floors both ways (ignoring direction) and are step-free.
    if (group.every((b) => b.type === 'elevator')) {
      for (let i = 0; i < group.length; i++) {
        const lo = group[i];
        if (lo.closed) continue;
        const gLo = grids.get(lo.floorId)!;
        const idxLo = blocks.indexOf(lo);
        for (let j = i + 1; j < group.length; j++) {
          const hi = group[j];
          if (hi.closed) continue;
          const gHi = grids.get(hi.floorId)!;
          if (gLo.floor.id === gHi.floor.id) continue;
          const levels = Math.abs(gHi.floor.level - gLo.floor.level);
          const cost = ELEVATOR_WAIT + ELEVATOR_PER_LEVEL * levels;
          const idxHi = blocks.indexOf(hi);
          addLink(idxLo, { target: hi, targetGrid: gHi, up: gHi.floor.level > gLo.floor.level, cost });
          addLink(idxHi, { target: lo, targetGrid: gLo, up: gLo.floor.level > gHi.floor.level, cost });
        }
      }
      continue;
    }
    // Pure doorway groups join every pair of open doorways on different floors both ways (ignoring
    // direction) and are step-free; cost is the site distance between centres in cells (at least 1).
    if (group.every((b) => b.type === 'doorway')) {
      for (let i = 0; i < group.length; i++) {
        const a = group[i];
        if (a.closed) continue;
        const gA = grids.get(a.floorId)!;
        const idxA = blocks.indexOf(a);
        const ca = toSite(map, gA.floor, a.x + a.w / 2, a.y + a.h / 2);
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j];
          if (b.closed) continue;
          const gB = grids.get(b.floorId)!;
          if (gA.floor.id === gB.floor.id) continue;
          const cb = toSite(map, gB.floor, b.x + b.w / 2, b.y + b.h / 2);
          const cost = Math.max(1, Math.hypot(cb.x - ca.x, cb.y - ca.y));
          const idxB = blocks.indexOf(b);
          addLink(idxA, { target: b, targetGrid: gB, up: false, cost });
          addLink(idxB, { target: a, targetGrid: gA, up: false, cost });
        }
      }
      continue;
    }
    for (let i = 0; i < group.length - 1; i++) {
      const lo = group[i], hi = group[i + 1];
      const gLo = grids.get(lo.floorId)!, gHi = grids.get(hi.floorId)!;
      if (gLo.floor.id === gHi.floor.id) continue;
      if (opts.avoidStairs && (lo.type === 'stairs' || hi.type === 'stairs')) continue;
      if (lo.closed || hi.closed) continue;
      const levels = Math.abs(gHi.floor.level - gLo.floor.level);
      const cost = LEVEL_COST[lo.type === 'stairs' || hi.type === 'stairs' ? 'stairs' : 'escalator'] * levels;
      const dir = lo.direction;
      if (dir !== 'down') addLink(blocks.indexOf(lo), { target: hi, targetGrid: gHi, up: true, cost });
      if (dir !== 'up') addLink(blocks.indexOf(hi), { target: lo, targetGrid: gLo, up: false, cost });
    }
  }
  return links;
}

/** A* over every floor's grid, with links through stairs, escalators, elevators and doorways. */
export function findRoute(map: MapData, fromId: string, toId: string, opts: RouteOptions): RouteResult {
  const blocks = withEntrances(map, map.blocks);
  const from = blocks.find((b) => b.id === fromId);
  const to = blocks.find((b) => b.id === toId);
  const fail = (reason: string): RouteResult => ({
    found: false, reason, fromId, toId, points: [], steps: [], distance: 0, floorChanges: 0,
  });
  if (!from || !to) return fail('Pick a start and a destination.');
  if (fromId === toId) return fail('Start and destination are the same place.');

  const { grids, total } = buildGrids(map, blocks);
  const gFrom = grids.get(from.floorId)!;
  const gTo = grids.get(to.floorId)!;
  const starts = accessCells(from, gFrom, blocks.filter((b) => b.floorId === from.floorId));
  const goals = new Set(accessCells(to, gTo, blocks.filter((b) => b.floorId === to.floorId)));
  if (!starts.length) return fail(`“${from.label || 'Start'}” does not touch a walkway.`);
  if (!goals.size) return fail(`“${to.label || 'Destination'}” does not touch a walkway.`);

  // Vertical links between floors of each link group.
  const links = buildLinks(map, blocks, grids, opts);

  // Node id → floor grid lookup.
  const gridList = [...grids.values()].sort((a, b) => a.offset - b.offset);
  const gridOf = (n: number) => {
    for (let i = gridList.length - 1; i >= 0; i--) if (n >= gridList[i].offset) return gridList[i];
    return gridList[0];
  };

  // Admissible heuristic:
  // - Inside the destination's container (building, or the site): octile distance on the destination
  //   grid and cheapest per-level cost on other floors (unchanged for old single-container maps).
  // - On grids in another container: straight-line site distance from the cell centre to the
  //   destination's expanded site rectangle. Assumes linked stairs/lifts line up across floors.
  const minLevelCost = opts.avoidStairs
    ? Math.min(LEVEL_COST.escalator, ELEVATOR_PER_LEVEL)
    : Math.min(LEVEL_COST.escalator, LEVEL_COST.stairs, ELEVATOR_PER_LEVEL);
  const toBounds = blockCellBounds(to);
  const hx0 = toBounds.x0 - 1, hx1 = toBounds.x1, hy0 = toBounds.y0 - 1, hy1 = toBounds.y1;
  const destContainer = buildingOf(map, gTo.floor)?.id ?? null;
  const destSite = blockSiteRect(map, gTo.floor, to);
  const sx0 = destSite.x0 - 1, sx1 = destSite.x1 + 1, sy0 = destSite.y0 - 1, sy1 = destSite.y1 + 1;
  const gridMeta = new Array<{ x: number; y: number; cos: number; sin: number; sameContainer: boolean }>(gridList.length);
  for (const g of gridList) {
    const p = floorPlacement(map, g.floor);
    const { cos, sin } = rotTrig(p.rotation);
    gridMeta[g.index] = {
      x: p.x, y: p.y, cos, sin,
      sameContainer: (buildingOf(map, g.floor)?.id ?? null) === destContainer,
    };
  }
  const heuristic = (g: FloorGrid, x: number, y: number) => {
    const meta = gridMeta[g.index];
    if (meta.sameContainer) {
      if (g !== gTo) return Math.abs(g.floor.level - gTo.floor.level) * minLevelCost;
      const dx = Math.max(hx0 - x, 0, x - hx1);
      const dy = Math.max(hy0 - y, 0, y - hy1);
      return Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
    }
    const lx = x + 0.5, ly = y + 0.5;
    const sx = meta.x + lx * meta.cos - ly * meta.sin;
    const sy = meta.y + lx * meta.sin + ly * meta.cos;
    const dx = Math.max(sx0 - sx, 0, sx - sx1);
    const dy = Math.max(sy0 - sy, 0, sy - sy1);
    return Math.hypot(dx, dy);
  };

  const gScore = new Float64Array(total).fill(Infinity);
  const fScore = new Float64Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const heap = new Heap(fScore);

  for (const s of starts) {
    const g = gridOf(s);
    const local = s - g.offset;
    gScore[s] = 0;
    fScore[s] = heuristic(g, local % g.floor.gridW, Math.floor(local / g.floor.gridW));
    heap.push(s);
  }

  let goal = -1;
  while (heap.size) {
    const cur = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (goals.has(cur)) { goal = cur; break; }

    const g = gridOf(cur);
    const { gridW, gridH } = g.floor;
    const local = cur - g.offset;
    const cx = local % gridW, cy = Math.floor(local / gridW);

    const relax = (n: number, cost: number, ng: FloorGrid, nx: number, ny: number) => {
      if (closed[n]) return;
      const tentative = gScore[cur] + cost;
      if (tentative >= gScore[n]) return;
      gScore[n] = tentative;
      cameFrom[n] = cur;
      fScore[n] = tentative + heuristic(ng, nx, ny);
      heap.push(n);
    };

    // 8-way moves; diagonals may not cut corners.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
        if (!g.walkable[ny * gridW + nx]) continue;
        if (dx && dy && (!g.walkable[cy * gridW + nx] || !g.walkable[ny * gridW + cx])) continue;
        relax(g.offset + ny * gridW + nx, dx && dy ? SQRT2 : 1, g, nx, ny);
      }
    }

    // Vertical moves: map the cell's position inside the connector onto the linked connector.
    const ci = g.connector[local];
    if (ci) {
      const src = blocks[ci - 1];
      for (const link of links.get(ci - 1) ?? []) {
        const t = link.target, tg = link.targetGrid;
        const tx = t.x + Math.max(0, Math.min(cx - src.x, t.w - 1));
        const ty = t.y + Math.max(0, Math.min(cy - src.y, t.h - 1));
        if (tx < 0 || ty < 0 || tx >= tg.floor.gridW || ty >= tg.floor.gridH) continue;
        const ti = ty * tg.floor.gridW + tx;
        if (tg.walkable[ti]) relax(tg.offset + ti, link.cost, tg, tx, ty);
      }
    }
  }

  if (goal < 0) {
    const startContainer = buildingOf(map, gFrom.floor)?.id ?? null;
    if (startContainer !== destContainer) {
      const linkCounts = new Map<string, number>();
      for (const b of blocks) if (b.linkId) linkCounts.set(b.linkId, (linkCounts.get(b.linkId) ?? 0) + 1);
      const unlinked = blocks.filter((b) => b.type === 'doorway' && !b.closed && (!b.linkId || (linkCounts.get(b.linkId) ?? 0) < 2));
      if (unlinked.length) {
        const door = unlinked.find((b) => {
          const g = grids.get(b.floorId);
          if (!g) return false;
          const c = buildingOf(map, g.floor)?.id ?? null;
          return c === startContainer || c === destContainer;
        }) ?? unlinked[0];
        return fail(`${door.label.trim() || 'A doorway'} isn't connected to the other side yet. Select it and press Add the other side.`);
      }
    }
    const closed = blocks.some((b) => b.closed && isConnector(b.type));
    return fail(
      closed ? 'No route found while some stairs or escalators are closed.'
      : opts.avoidStairs
        ? 'No step-free route found. Try allowing stairs, or link an escalator.'
        : 'No route found. Check that walkways connect both places and that stairs or escalators are linked.',
    );
  }

  // Reconstruct.
  const nodes: number[] = [];
  for (let n = goal; n >= 0; n = cameFrom[n]) nodes.push(n);
  nodes.reverse();
  const points: RoutePoint[] = nodes.map((n) => {
    const g = gridOf(n);
    const local = n - g.offset;
    return { floorId: g.floor.id, x: (local % g.floor.gridW) + 0.5, y: Math.floor(local / g.floor.gridW) + 0.5 };
  });

  // Rooms: begin and end at the room centre so the line visibly leaves/enters it.
  const centre = (b: Block): RoutePoint => ({ floorId: b.floorId, x: b.x + b.w / 2, y: b.y + b.h / 2 });
  if (isStartPoint(from.type)) points.unshift(centre(from));
  if (isStartPoint(to.type)) points.push(centre(to));

  // Steps.
  const cell = map.settings.cellSize;
  const steps: RouteStep[] = [{ kind: 'start', label: from.label || 'Start', floorId: from.floorId }];
  const named = namedWalkways(map);
  // Cells walked in the current stretch, counted per named walkway it passes over.
  let seen = new Map<Block, number>();
  let cells = 0;
  const walkStep = (floorId: string, distance: number): RouteStep => {
    let best: Block | null = null, n = 0;
    for (const [b, c] of seen) if (c > n) { best = b; n = c; }
    const step: RouteStep = { kind: 'walk', floorId, distance };
    // Mention a walkway only when it is a good part of the walk and long enough to notice.
    if (best && n >= Math.max(4, cells * 0.4)) step.along = { label: best.label, blockId: best.id };
    return step;
  };
  let walk = 0;
  let distance = 0;
  let floorChanges = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (a.floorId === b.floorId) {
      walk += Math.hypot(b.x - a.x, b.y - a.y) * cell;
      cells++;
      const hit = named.get(b.floorId)?.find((w) => {
        const wb = blockCellBounds(w);
        return b.x >= wb.x0 && b.x < wb.x1 && b.y >= wb.y0 && b.y < wb.y1;
      });
      if (hit) seen.set(hit, (seen.get(hit) ?? 0) + 1);
      continue;
    }
    const ga = grids.get(a.floorId)!, gb = grids.get(b.floorId)!;
    const ci = ga.connector[Math.floor(a.y) * ga.floor.gridW + Math.floor(a.x)];
    const conn = blocks[ci - 1];
    const isDoorway = conn?.type === 'doorway';
    if (isDoorway) {
      // Count the site-space jump (e.g. a skybridge between two doorways) as walking in both the
      // current walk stretch and the total distance so the walk step numbers sum to `distance`.
      const sa = toSite(map, ga.floor, a.x, a.y);
      const sb = toSite(map, gb.floor, b.x, b.y);
      walk += Math.hypot(sb.x - sa.x, sb.y - sa.y) * cell;
    }
    if (walk > 0.01) steps.push(walkStep(a.floorId, walk));
    seen = new Map();
    cells = 0;
    distance += walk;
    walk = 0;
    if (!isDoorway) floorChanges++;
    const fallbackLabel = conn?.type === 'elevator' ? 'the lift' : isDoorway ? 'the door' : conn?.type;
    steps.push({
      kind: 'connector', type: conn?.type ?? 'stairs',
      label: conn?.label || fallbackLabel || 'Connector',
      blockId: conn?.id.replace(/:outside$/, '') ?? '', fromFloorId: a.floorId, toFloorId: b.floorId,
      up: isDoorway ? false : gb.floor.level > ga.floor.level,
      ...(conn?.notice ? { notice: conn.notice } : {}),
    });
  }
  if (walk > 0.01) steps.push(walkStep(points[points.length - 1].floorId, walk));
  distance += walk;
  steps.push({ kind: 'arrive', label: to.label || 'Destination', floorId: to.floorId });

  return { found: true, fromId, toId, points: simplify(points), steps, distance, floorChanges };
}

/** Walkways with a name that visitors can see, per floor: the ones directions mention. */
function namedWalkways(map: MapData) {
  const out = new Map<string, Block[]>();
  for (const b of map.blocks) {
    if (b.type !== 'walkway' || !b.label.trim() || visitorRole(b) !== 'info') continue;
    (out.get(b.floorId) ?? out.set(b.floorId, []).get(b.floorId)!).push(b);
  }
  return out;
}

/** Drops points that sit on a straight line between their neighbours (same floor). */
function simplify(points: RoutePoint[]): RoutePoint[] {
  if (points.length < 3) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const a = out[out.length - 1], b = points[i], c = points[i + 1];
    const sameFloor = a.floorId === b.floorId && b.floorId === c.floorId;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (!sameFloor || Math.abs(cross) > 1e-6) out.push(b);
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * Places on a floor that can't be walked to from its screens, stairs and escalators (or, with none of
 * those, from the largest walkway area). Uses the same walkable grid and moves as the route finder.
 */
export function unreachablePlaces(map: MapData, floorId: string): Block[] {
  const blocks = withEntrances(map, map.blocks);
  const { grids } = buildGrids(map, blocks);
  const g = grids.get(floorId);
  if (!g) return [];
  const { gridW, gridH } = g.floor;
  const onFloor = blocks.filter((b) => b.floorId === floorId);
  const local = (cells: number[]) => cells.map((c) => c - g.offset);

  // Flood fill with the route finder's 8-way moves (no corner cutting). Returns the area id of each cell.
  const area = new Int32Array(gridW * gridH).fill(-1);
  const sizes: number[] = [];
  for (let start = 0; start < area.length; start++) {
    if (!g.walkable[start] || area[start] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    area[start] = id;
    while (stack.length) {
      const cur = stack.pop()!;
      size++;
      const cx = cur % gridW, cy = Math.floor(cur / gridW);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
        const n = ny * gridW + nx;
        if (!g.walkable[n] || area[n] >= 0) continue;
        if (dx && dy && (!g.walkable[cy * gridW + nx] || !g.walkable[ny * gridW + cx])) continue;
        area[n] = id;
        stack.push(n);
      }
    }
    sizes.push(size);
  }

  const sources = onFloor.filter((b) => b.type === 'kiosk' || isConnector(b.type));
  const reached = new Set<number>();
  for (const s of sources) for (const c of local(accessCells(s, g, onFloor))) reached.add(area[c]);
  if (!reached.size && sizes.length) reached.add(sizes.indexOf(Math.max(...sizes)));
  return onFloor.filter((b) => visitorRole(b) === 'place' && !local(accessCells(b, g, onFloor)).some((c) => reached.has(area[c])));
}

export interface Reachability {
  /** Ids of places (`visitorRole === 'place'`) reached across the whole map. */
  reachedPlaces: Set<string>;
  /** Ids of floors where at least one walkable cell was reached. */
  reachedFloors: Set<string>;
  /** Ids of floors with at least one open link to another floor (including building entrances). */
  linkedFloors: Set<string>;
}

/** Walkable global cell indices covered by a connector block. */
function connectorCells(b: Block, g: FloorGrid): number[] {
  const { gridW, gridH } = g.floor;
  const covers = blockCellTest(b, g.floor);
  const { x0, y0, x1, y1 } = blockCellBounds(b);
  const out: number[] = [];
  for (let y = Math.max(0, y0); y < Math.min(gridH, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(gridW, x1); x++) {
      const i = y * gridW + x;
      if (covers(x, y) && g.walkable[i]) out.push(g.offset + i);
    }
  }
  return out;
}

/**
 * Flood-fills across every floor using the route finder's grids, 8-way moves (no corner cutting)
 * and open floor links (treated as two-way). Starts from every screen's access cells, or from the
 * largest connected walkable area across all floors when the map has no screens.
 */
export function reachability(map: MapData): Reachability {
  const blocks = withEntrances(map, map.blocks);
  const { grids, total } = buildGrids(map, blocks);
  const links = buildLinks(map, blocks, grids, { avoidStairs: false });

  const twoWay = new Map<number, Set<number>>();
  const addEdge = (a: number, b: number) => (twoWay.get(a) ?? twoWay.set(a, new Set()).get(a)!).add(b);
  const linkedFloors = new Set<string>();
  for (const [srcIdx, list] of links) {
    const srcFloor = blocks[srcIdx].floorId;
    for (const link of list) {
      const tgtIdx = blocks.indexOf(link.target);
      if (tgtIdx < 0) continue;
      addEdge(srcIdx, tgtIdx);
      addEdge(tgtIdx, srcIdx);
      linkedFloors.add(srcFloor);
      linkedFloors.add(link.target.floorId);
    }
  }

  const onFloor = new Map<string, Block[]>();
  for (const b of blocks) (onFloor.get(b.floorId) ?? onFloor.set(b.floorId, []).get(b.floorId)!).push(b);

  const gridList = [...grids.values()].sort((a, b) => a.offset - b.offset);
  const gridOf = (n: number) => {
    for (let i = gridList.length - 1; i >= 0; i--) if (n >= gridList[i].offset) return gridList[i];
    return gridList[0];
  };

  const area = new Int32Array(total).fill(-1);
  const flood = (seeds: number[], id: number): number => {
    const stack: number[] = [];
    for (const s of seeds) {
      if (area[s] < 0) { area[s] = id; stack.push(s); }
    }
    const followed = new Set<number>();
    let count = 0;
    while (stack.length) {
      const cur = stack.pop()!;
      count++;
      const g = gridOf(cur);
      const { gridW, gridH } = g.floor;
      const local = cur - g.offset;
      const cx = local % gridW, cy = Math.floor(local / gridW);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= gridW || ny >= gridH) continue;
          const ni = ny * gridW + nx;
          if (!g.walkable[ni]) continue;
          if (dx && dy && (!g.walkable[cy * gridW + nx] || !g.walkable[ny * gridW + cx])) continue;
          const n = g.offset + ni;
          if (area[n] < 0) { area[n] = id; stack.push(n); }
        }
      }
      const ci = g.connector[local];
      if (ci && !followed.has(ci - 1)) {
        followed.add(ci - 1);
        for (const tgtIdx of twoWay.get(ci - 1) ?? []) {
          const t = blocks[tgtIdx];
          const tg = grids.get(t.floorId);
          if (!tg) continue;
          for (const n of connectorCells(t, tg)) {
            if (area[n] < 0) { area[n] = id; stack.push(n); }
          }
        }
      }
    }
    return count;
  };

  const screens = blocks.filter((b) => b.type === 'kiosk');
  let reachedArea = -1;
  if (screens.length) {
    const seeds: number[] = [];
    for (const s of screens) {
      const g = grids.get(s.floorId);
      if (g) seeds.push(...accessCells(s, g, onFloor.get(s.floorId) ?? []));
    }
    if (seeds.length) {
      flood(seeds, 0);
      reachedArea = 0;
    }
  } else {
    let bestId = -1;
    let bestSize = 0;
    let nextId = 0;
    for (const g of gridList) {
      for (let i = 0; i < g.walkable.length; i++) {
        const n = g.offset + i;
        if (!g.walkable[i] || area[n] >= 0) continue;
        const size = flood([n], nextId);
        if (size > bestSize) { bestSize = size; bestId = nextId; }
        nextId++;
      }
    }
    reachedArea = bestId;
  }

  const reachedFloors = new Set<string>();
  const reachedPlaces = new Set<string>();
  if (reachedArea >= 0) {
    for (const g of gridList) {
      for (let i = 0; i < g.walkable.length; i++) {
        if (area[g.offset + i] === reachedArea) {
          reachedFloors.add(g.floor.id);
          break;
        }
      }
    }
    for (const b of map.blocks) {
      if (visitorRole(b) !== 'place') continue;
      const g = grids.get(b.floorId);
      if (!g) continue;
      if (accessCells(b, g, onFloor.get(b.floorId) ?? []).some((c) => area[c] === reachedArea)) {
        reachedPlaces.add(b.id);
      }
    }
  }

  return { reachedPlaces, reachedFloors, linkedFloors };
}
