import { isStartPoint, visitorRole } from './types.ts';
import type { Block, BlockType, Floor, MapData } from './types.ts';
import { floorContains } from './shape.ts';
import { blockCellTest, isPlainBox, trimsTo } from './blockShape.ts';
import { isConnector } from './types.ts';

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
  /** Metres walked plus floors climbed (connector cost is not included). */
  distance: number;
  floorChanges: number;
}

/** Cost of moving one level, in cell units. Escalators are preferred over stairs. */
const LEVEL_COST: Record<string, number> = { escalator: 4, stairs: 7 };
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

/** Builds per-floor walkability grids: walkways and connectors are walkable, obstacles always block. */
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

  // Only cells whose centre is inside the block's drawn outline (round corners, ovals…) count.
  const paint = (b: Block, fn: (g: FloorGrid, i: number) => void) => {
    const g = grids.get(b.floorId);
    if (!g) return;
    const { gridW, gridH } = g.floor;
    const covers = blockCellTest(b, g.floor);
    for (let y = Math.max(0, b.y); y < Math.min(gridH, b.y + b.h); y++)
      for (let x = Math.max(0, b.x); x < Math.min(gridW, b.x + b.w); x++) if (covers(x, y)) fn(g, y * gridW + x);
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
  blocks.forEach((b) => b.type === 'obstacle' && paint(b, (g, i) => { g.walkable[i] = 0; g.connector[i] = 0; }));
  return { grids, total: offset };
}

/** Walkable cells inside a block or touching its edges (rooms are entered from adjacent walkways). */
function accessCells(b: Block, g: FloorGrid): number[] {
  const { gridW, gridH } = g.floor;
  const out: number[] = [];
  // Shaped blocks (curved shops…): walkable cells next to the cells the outline covers, not the whole bounding box.
  if (!isPlainBox(b, g.floor)) {
    const covers = blockCellTest(b, g.floor);
    const seen = new Set<number>();
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) {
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
  for (let y = b.y - 1; y <= b.y + b.h; y++) {
    for (let x = b.x - 1; x <= b.x + b.w; x++) {
      if (x < 0 || y < 0 || x >= gridW || y >= gridH) continue;
      const corner = (x === b.x - 1 || x === b.x + b.w) && (y === b.y - 1 || y === b.y + b.h);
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

/** A* over every floor's grid, with vertical edges through linked stairs and escalators. */
export function findRoute(map: MapData, fromId: string, toId: string, opts: RouteOptions): RouteResult {
  const blocks = map.blocks;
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
  const starts = accessCells(from, gFrom);
  const goals = new Set(accessCells(to, gTo));
  if (!starts.length) return fail(`“${from.label || 'Start'}” does not touch a walkway.`);
  if (!goals.size) return fail(`“${to.label || 'Destination'}” does not touch a walkway.`);

  // Vertical links between consecutive floors of each link group.
  const links = new Map<number, VerticalLink[]>();
  const groups = new Map<string, Block[]>();
  blocks.forEach((b) => b.linkId && isConnector(b.type) && grids.has(b.floorId) &&
    (groups.get(b.linkId) ?? groups.set(b.linkId, []).get(b.linkId)!).push(b));
  for (const group of groups.values()) {
    group.sort((a, b) => grids.get(a.floorId)!.floor.level - grids.get(b.floorId)!.floor.level);
    for (let i = 0; i < group.length - 1; i++) {
      const lo = group[i], hi = group[i + 1];
      const gLo = grids.get(lo.floorId)!, gHi = grids.get(hi.floorId)!;
      if (gLo.floor.id === gHi.floor.id) continue;
      if (opts.avoidStairs && (lo.type === 'stairs' || hi.type === 'stairs')) continue;
      if (lo.closed || hi.closed) continue;
      const levels = gHi.floor.level - gLo.floor.level;
      const cost = LEVEL_COST[lo.type === 'stairs' || hi.type === 'stairs' ? 'stairs' : 'escalator'] * levels;
      const dir = lo.direction;
      if (dir !== 'down') (links.get(blocks.indexOf(lo)) ?? links.set(blocks.indexOf(lo), []).get(blocks.indexOf(lo))!)
        .push({ target: hi, targetGrid: gHi, up: true, cost });
      if (dir !== 'up') (links.get(blocks.indexOf(hi)) ?? links.set(blocks.indexOf(hi), []).get(blocks.indexOf(hi))!)
        .push({ target: lo, targetGrid: gLo, up: false, cost });
    }
  }

  // Node id → floor grid lookup.
  const gridList = [...grids.values()].sort((a, b) => a.offset - b.offset);
  const gridOf = (n: number) => {
    for (let i = gridList.length - 1; i >= 0; i--) if (n >= gridList[i].offset) return gridList[i];
    return gridList[0];
  };

  // Admissible heuristic: octile distance to the destination's expanded rectangle + cheapest level cost.
  const minLevelCost = opts.avoidStairs ? LEVEL_COST.escalator : Math.min(LEVEL_COST.escalator, LEVEL_COST.stairs);
  const hx0 = to.x - 1, hx1 = to.x + to.w, hy0 = to.y - 1, hy1 = to.y + to.h;
  const heuristic = (g: FloorGrid, x: number, y: number) => {
    const dx = Math.max(hx0 - x, 0, x - hx1);
    const dy = Math.max(hy0 - y, 0, y - hy1);
    const oct = Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
    return g === gTo ? oct : Math.abs(g.floor.level - gTo.floor.level) * minLevelCost;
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
        const tx = t.x + Math.min(cx - src.x, t.w - 1);
        const ty = t.y + Math.min(cy - src.y, t.h - 1);
        if (tx < 0 || ty < 0 || tx >= tg.floor.gridW || ty >= tg.floor.gridH) continue;
        const ti = ty * tg.floor.gridW + tx;
        if (tg.walkable[ti]) relax(tg.offset + ti, link.cost, tg, tx, ty);
      }
    }
  }

  if (goal < 0) {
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
      const hit = named.get(b.floorId)?.find((w) => b.x >= w.x && b.x < w.x + w.w && b.y >= w.y && b.y < w.y + w.h);
      if (hit) seen.set(hit, (seen.get(hit) ?? 0) + 1);
      continue;
    }
    if (walk > 0.01) steps.push(walkStep(a.floorId, walk));
    seen = new Map();
    cells = 0;
    distance += walk;
    walk = 0;
    floorChanges++;
    const ga = grids.get(a.floorId)!, gb = grids.get(b.floorId)!;
    const ci = ga.connector[Math.floor(a.y) * ga.floor.gridW + Math.floor(a.x)];
    const conn = blocks[ci - 1];
    steps.push({
      kind: 'connector', type: conn?.type ?? 'stairs', label: conn?.label || conn?.type || 'Connector',
      blockId: conn?.id ?? '', fromFloorId: a.floorId, toFloorId: b.floorId, up: gb.floor.level > ga.floor.level,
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
  const { grids } = buildGrids(map, map.blocks);
  const g = grids.get(floorId);
  if (!g) return [];
  const { gridW, gridH } = g.floor;
  const onFloor = map.blocks.filter((b) => b.floorId === floorId);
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
  for (const s of sources) for (const c of local(accessCells(s, g))) reached.add(area[c]);
  if (!reached.size && sizes.length) reached.add(sizes.indexOf(Math.max(...sizes)));
  return onFloor.filter((b) => visitorRole(b) === 'place' && !local(accessCells(b, g)).some((c) => reached.has(area[c])));
}
