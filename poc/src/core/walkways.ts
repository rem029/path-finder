/**
 * Tidy walkways (plan 04): find bare floor with no walkway ("gaps") and walkway hidden under other
 * blocks, kept-clear zones, or another walkway ("overlaps") on one floor, and build one traced
 * walkway block (with holes) per 4-connected walkable area.
 * Pure: no store, no DOM.
 */
import type { Block, Floor, MapData } from './types.ts';
import { isConnector, TYPE_DEFAULTS } from './types.ts';
import { cellTouchesFloor, floorContains } from './shape.ts';
import { blockCellBounds, blockCellFull, blockCellTest, blockRotation, floorTrims, pointInPolygon, radiiOf, shapeOf, trimsTo, type Pt } from './blockShape.ts';
import { buildingOf, buildingRotation, floorsIn, floorWorldRect, fromSite } from './buildings.ts';
import { roomDoor } from './walls.ts';
import { maskToRects } from './rects.ts';
import { traceMask, type TracedComponent } from './trace.ts';

type Rect = { x: number; y: number; w: number; h: number };

/** Blocks that walkway under them is wasted on. Screens and markers are pins that stand on a walkway on purpose. */
const COVERS = new Set(['room', 'obstacle', 'wall', 'stairs', 'escalator', 'elevator', 'doorway']);

export interface WalkwayCheck {
  /** gap[y][x]: bare floor cell that Tidy fills (small patches below the floor's minimum already left out). */
  gap: boolean[][];
  gaps: number;
  /** Walkways with cells under other blocks, kept-clear zones, or another walkway: the cells to cut, and what stays. */
  cuts: { id: string; cells: Rect[]; keep: Rect[] }[];
  /** Overlapping cells (under other blocks, kept-clear zones, or another walkway), summed over every walkway that Tidy can cut. */
  overlaps: number;
  /** Walkways with a drawn outline (oval, rounded, custom points, rotated) that overlap but are left alone. */
  skipped: string[];
}

export interface TidyFloorPlan {
  check: WalkwayCheck;
  /** False when the floor's plain walkways already match the target as one block per area, with no gaps or overlaps. */
  changed: boolean;
  /** Ids of plain walkways removed and replaced by traced blocks. */
  removeIds: string[];
  /** Traced walkway blocks to add (one per 4-connected area, reusing plain walkway ids where possible). */
  addBlocks: Block[];
  /** Named (or otherwise kept) walkways on whole cells, trimmed: one traced shape per remaining area, keeping the block. */
  keptCuts: { id: string; keep: TracedComponent[] }[];
  /** Stats for the toast. */
  filled: number;
  added: number;
  cut: number;
  merged: number;
  skippedIds: string[];
}

const isGridCorner = (u: number, v: number, w: number, h: number) =>
  Math.abs(u * w - Math.round(u * w)) <= 1e-3 && Math.abs(v * h - Math.round(v * h)) <= 1e-3;

/**
 * Plain walkways can be merged into traced blocks by Tidy: unnamed, ungrouped, no visitor details or
 * rotation, trimmed to the floor, and either a sharp rectangle or a custom polygon on cell corners
 * (such as one Tidy traced earlier).
 */
export function isPlainWalkway(b: Block): boolean {
  if (b.type !== 'walkway') return false;
  if (b.label?.trim() || b.slug || b.groupId || b.fit === false) return false;
  if (b.closed || b.notice || b.info?.length || b.url || b.visitor || b.description || b.brand || b.photos?.length || b.logo || b.imageId) return false;
  return onWholeCells(b);
}

/** Unturned sharp rectangle, or custom outline on cell corners: Tidy can cut it cell by cell. */
function onWholeCells(b: Block): boolean {
  if (blockRotation(b) !== 0) return false;
  const shape = shapeOf(b);
  if (shape === 'rect') return radiiOf(b).every((r) => r <= 0);
  if (shape === 'custom') {
    if (!b.points!.every(([u, v]) => isGridCorner(u, v, b.w, b.h))) return false;
    if (b.holes?.some((hole) => !hole.every(([u, v]) => isGridCorner(u, v, b.w, b.h)))) return false;
    return true;
  }
  return false;
}

const makeGrid = (W: number, H: number, fill = false) =>
  Array.from({ length: H }, () => Array<boolean>(W).fill(fill));

interface FloorAnalysis {
  check: WalkwayCheck;
  touches: boolean[][];
  blocked: boolean[][];
  keptCells: boolean[][];
  keptCuts: { id: string; keep: TracedComponent[] }[];
  plainInfos: { block: Block; cells: Set<number> }[];
  plainUnion: boolean[][];
}

/** Shared analysis of gaps, kept-clear cells, kept walkways, and plain walkways on one floor. */
function analyzeFloor(floor: Floor, blocks: Block[], map?: MapData): FloorAnalysis {
  const W = floor.gridW, H = floor.gridH;
  const touches = makeGrid(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) touches[y][x] = cellTouchesFloor(floor, x, y);

  const used = makeGrid(W, H);
  const covered = makeGrid(W, H);
  for (const b of blocks) {
    // Shaped blocks (curved shops, ovals…): only cells fully inside count, so walkway runs on under curved edges.
    const full = blockCellFull(b, floor);
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
      for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
        if (!full(x, y)) continue;
        used[y][x] = true;
        if (COVERS.has(b.type)) covered[y][x] = true;
      }
  }

  // Kept-clear cells: treated like covered cells (trimmed out of walkways, not filled as gaps).
  const baseClear = makeGrid(W, H);
  // 1. Floor edge: a 1-cell bare strip along the outer edge (and around floor holes).
  // Walled floors skip this so the walkway goes right up to the walls.
  if (!floor.walls) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!touches[y][x]) continue;
        if (
          x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
          !touches[y][x - 1] || !touches[y][x + 1] || !touches[y - 1][x] || !touches[y + 1][x]
        ) {
          baseClear[y][x] = true;
        }
      }
    }
  }

  // 2. Site floor of a map with buildings: keep every building's footprint clear.
  if (map && map.buildings?.length && !buildingOf(map, floor)) {
    for (const bld of map.buildings) {
      const axisAligned = buildingRotation(bld) % 90 === 0;
      for (const bf of floorsIn(map, bld.id)) {
        const r = floorWorldRect(map, bf);
        const sx0 = Math.max(0, Math.floor(r.x0));
        const sy0 = Math.max(0, Math.floor(r.y0));
        const sx1 = Math.min(W, Math.ceil(r.x1));
        const sy1 = Math.min(H, Math.ceil(r.y1));
        const shapedFloor = !!bf.shape && bf.shape.kind !== 'grid';
        for (let sy = sy0; sy < sy1; sy++) {
          for (let sx = sx0; sx < sx1; sx++) {
            if (axisAligned && !shapedFloor) {
              baseClear[sy][sx] = true;
            } else {
              const loc = fromSite(map, bf, sx + 0.5, sy + 0.5);
              const lx = Math.floor(loc.x), ly = Math.floor(loc.y);
              if (lx >= 0 && ly >= 0 && lx < bf.gridW && ly < bf.gridH && (!shapedFloor || cellTouchesFloor(bf, lx, ly))) {
                baseClear[sy][sx] = true;
              }
            }
          }
        }
      }
    }
  }

  // 3. Walled rooms: keep the 1-cell ring outside each walled room bare, except its door cells.
  const keptClear = baseClear.map((row) => [...row]);
  const walledRooms = blocks.filter((b) => b.type === 'room' && b.walls);
  if (walledRooms.length) {
    // Evaluate room doors against the walkable mask Tidy is about to produce (before clearing room rings).
    const baseWalkable = new Uint8Array(W * H);
    const cand = makeGrid(W, H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) cand[y][x] = touches[y][x] && !covered[y][x] && !baseClear[y][x];
    dropSmallPatches(cand, floor.walkwayMinGap ?? 0);
    const trimFloor = floorTrims(floor);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (cand[y][x] && (!trimFloor || floorContains(floor, x + 0.5, y + 0.5))) {
          baseWalkable[y * W + x] = 1;
        }
      }
    for (const b of blocks) {
      if (b.type === 'walkway' && !isPlainWalkway(b)) {
        const covers = blockCellTest(b, floor);
        const trim = trimsTo(b, floor);
        const plainRect = shapeOf(b) === 'rect' && radiiOf(b).every((r) => r <= 0) && blockRotation(b) === 0;
        const { x0, y0, x1, y1 } = blockCellBounds(b);
        for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
          for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
            if (!covers(x, y)) continue;
            if (plainRect && (covered[y][x] || baseClear[y][x])) continue;
            if (!trim || floorContains(floor, x + 0.5, y + 0.5)) baseWalkable[y * W + x] = 1;
          }
      } else if (isConnector(b.type)) {
        const covers = blockCellTest(b, floor);
        const { x0, y0, x1, y1 } = blockCellBounds(b);
        for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
          for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
            if (covers(x, y)) baseWalkable[y * W + x] = 1;
          }
      }
    }
    for (const b of blocks) {
      if (b.type !== 'obstacle' && b.type !== 'wall') continue;
      const covers = blockCellTest(b, floor);
      const { x0, y0, x1, y1 } = blockCellBounds(b);
      for (let y = Math.max(0, y0); y < Math.min(H, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) {
          if (covers(x, y)) baseWalkable[y * W + x] = 0;
        }
    }

    const ringCells = new Set<number>();
    const doorCells = new Set<number>();
    for (const rm of walledRooms) {
      const covers = blockCellTest(rm, floor);
      const { x0, y0, x1, y1 } = blockCellBounds(rm);
      const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0);
      const cx1 = Math.min(W, x1), cy1 = Math.min(H, y1);
      const inside = new Set<number>();
      for (let y = cy0; y < cy1; y++)
        for (let x = cx0; x < cx1; x++) if (covers(x, y)) inside.add(y * W + x);
      for (const idx of inside) {
        const x = idx % W, y = Math.floor(idx / W);
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (!inside.has(ni)) ringCells.add(ni);
        }
      }
      const door = roomDoor(rm, blocks, floor, baseWalkable);
      if (door) {
        for (const c of door.cells) {
          if (c.x >= 0 && c.y >= 0 && c.x < W && c.y < H) doorCells.add(c.y * W + c.x);
        }
      }
    }
    for (const idx of ringCells) {
      if (!doorCells.has(idx)) keptClear[Math.floor(idx / W)][idx % W] = true;
    }
  }

  const blocked = makeGrid(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) blocked[y][x] = covered[y][x] || keptClear[y][x];

  const gap = makeGrid(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) gap[y][x] = !used[y][x] && !blocked[y][x] && touches[y][x];
  dropSmallPatches(gap, floor.walkwayMinGap ?? 0);
  let gaps = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (gap[y][x]) gaps++;

  const cuts: WalkwayCheck['cuts'] = [];
  const keptCuts: { id: string; keep: TracedComponent[] }[] = [];
  const skipped: string[] = [];
  let overlaps = 0;

  // Non-plain walkways claim their cells first (biggest first), left as today.
  const allWalkways = blocks.filter((b) => b.type === 'walkway');
  const keptWalkways = allWalkways.filter((b) => !isPlainWalkway(b)).sort((a, b) => b.w * b.h - a.w * a.h);
  const plainWalkways = allWalkways.filter(isPlainWalkway).sort((a, b) => b.w * b.h - a.w * a.h);

  const claimed = makeGrid(W, H);
  const keptCells = makeGrid(W, H);

  for (const b of keptWalkways) {
    if (blockRotation(b) !== 0) {
      // Turned walkways are left alone like other drawn outlines, claiming their covered cells.
      const full = blockCellFull(b, floor);
      const { x0, y0, x1, y1 } = blockCellBounds(b);
      let overlap = false;
      for (let gy = Math.max(0, y0); gy < Math.min(H, y1); gy++)
        for (let gx = Math.max(0, x0); gx < Math.min(W, x1); gx++) {
          if (!full(gx, gy)) continue;
          if (blocked[gy][gx] || claimed[gy][gx]) overlap = true;
          claimed[gy][gx] = true;
          keptCells[gy][gx] = true;
        }
      if (overlap) skipped.push(b.id);
      continue;
    }
    const shaped = !onWholeCells(b);
    const full = blockCellFull(b, floor);
    // Cells of this walkway that stay (keep) or go (cut), in floor cells; cells off the grid count as cut.
    const keepMask = makeGrid(W, H);
    const cutMask = Array.from({ length: b.h }, () => Array<boolean>(b.w).fill(false));
    let n = 0;
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++) {
        const gx = b.x + x, gy = b.y + y;
        const onGrid = gx >= 0 && gy >= 0 && gx < W && gy < H;
        if (onGrid && !full(gx, gy)) continue;
        if (onGrid && !blocked[gy][gx] && !claimed[gy][gx]) keepMask[gy][gx] = true;
        else if (onGrid || !shaped) { cutMask[y][x] = true; n++; }
        if (onGrid && (shaped || keepMask[gy][gx])) { claimed[gy][gx] = true; keptCells[gy][gx] = true; }
      }
    if (!n) continue;
    if (shaped) { skipped.push(b.id); continue; }
    const off = (r: Rect) => ({ x: r.x + b.x, y: r.y + b.y, w: r.w, h: r.h });
    cuts.push({ id: b.id, cells: maskToRects(cutMask).map(off), keep: maskToRects(keepMask) });
    keptCuts.push({ id: b.id, keep: traceMask(keepMask) });
    overlaps += n;
  }

  // Plain walkways: collect exact cells, count overlaps against blocked/kept/earlier plain walkways.
  const plainUnion = makeGrid(W, H);
  const plainInfos: { block: Block; cells: Set<number> }[] = [];
  for (const b of plainWalkways) {
    const full = blockCellFull(b, floor);
    const cells = new Set<number>();
    const cutMask = Array.from({ length: b.h }, () => Array<boolean>(b.w).fill(false));
    const keepMask = Array.from({ length: b.h }, () => Array<boolean>(b.w).fill(false));
    let n = 0;
    for (let y = 0; y < b.h; y++) {
      const gy = b.y + y;
      if (gy < 0 || gy >= H) continue;
      for (let x = 0; x < b.w; x++) {
        const gx = b.x + x;
        if (gx < 0 || gx >= W) continue;
        if (!full(gx, gy)) continue;
        cells.add(gy * W + gx);
        plainUnion[gy][gx] = true;
        if (blocked[gy][gx] || !touches[gy][gx] || claimed[gy][gx]) {
          cutMask[y][x] = true;
          n++;
        } else {
          keepMask[y][x] = true;
          claimed[gy][gx] = true;
        }
      }
    }
    plainInfos.push({ block: b, cells });
    if (n > 0) {
      const off = (r: Rect) => ({ x: r.x + b.x, y: r.y + b.y, w: r.w, h: r.h });
      cuts.push({
        id: b.id,
        cells: maskToRects(cutMask).map(off),
        keep: maskToRects(keepMask).map(off),
      });
      overlaps += n;
    }
  }

  return {
    check: { gap, gaps, cuts, overlaps, skipped },
    touches,
    blocked,
    keptCells,
    keptCuts,
    plainInfos,
    plainUnion,
  };
}

/** Gaps and overlaps on one floor. `blocks` are that floor's blocks; pass `map` for building footprints on site floors. */
export function checkWalkways(floor: Floor, blocks: Block[], map?: MapData): WalkwayCheck {
  return analyzeFloor(floor, blocks, map).check;
}

/** Converts one traced component (integer cell corners) into a walkway block (rect when 4-corner solid, else custom). */
export function walkwayFromTrace(floorId: string, id: string, trace: TracedComponent): Block {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [px, py] of trace.outer) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }
  const x = minX, y = minY, w = maxX - minX, h = maxY - minY;
  const block: Block = {
    id, floorId, type: 'walkway', x, y, w, h,
    ...TYPE_DEFAULTS.walkway, label: '', linkId: null, direction: 'both',
  };
  if (trace.holes.length === 0 && trace.outer.length === 4) return block;
  const norm = (pts: Pt[]): Pt[] => pts.map(([px, py]) => [(px - x) / w, (py - y) / h]);
  block.shape = 'custom';
  block.points = norm(trace.outer);
  if (trace.holes.length) block.holes = trace.holes.map(norm);
  return block;
}

/** Traces every 4-connected area of `check.gap` into one walkway block each (for Fill floor). */
export function gapWalkways(floorId: string, check: WalkwayCheck, makeId: () => string): Block[] {
  return traceMask(check.gap).map((trace) => walkwayFromTrace(floorId, makeId(), trace));
}

/**
 * Pure planner for Tidy walkways on one floor: merges plain walkways and gap cells (minus covered,
 * kept-clear and kept walkways) into one traced walkway block per 4-connected component, reusing
 * existing plain walkway ids where possible. Returns `changed: false` when already tidy.
 */
export function planTidyFloor(
  floor: Floor,
  blocks: Block[],
  map?: MapData,
  makeId: () => string = () => crypto.randomUUID(),
): TidyFloorPlan {
  const { check, touches, blocked, keptCells, keptCuts, plainInfos, plainUnion } = analyzeFloor(floor, blocks, map);
  const W = floor.gridW, H = floor.gridH;

  const target = makeGrid(W, H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      target[y][x] = (plainUnion[y][x] || check.gap[y][x]) && !blocked[y][x] && !keptCells[y][x] && touches[y][x];
    }

  const traced = traceMask(target);
  const compInfos = traced.map((trace) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [px, py] of trace.outer) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const cells = new Set<number>();
    for (let y = minY; y < maxY; y++)
      for (let x = minX; x < maxX; x++) {
        if (!target[y][x]) continue;
        if (pointInPolygon(trace.outer, x + 0.5, y + 0.5) && !trace.holes.some((h) => pointInPolygon(h, x + 0.5, y + 0.5))) {
          cells.add(y * W + x);
        }
      }
    return { trace, x: minX, y: minY, w: maxX - minX, h: maxY - minY, cells };
  });

  // Already tidy: no gaps, no overlaps, and plain walkways match the target 1-to-1 with tight boxes.
  let alreadyTidy = check.gaps === 0 && check.overlaps === 0 && keptCuts.length === 0 && plainInfos.length === compInfos.length;
  if (alreadyTidy) {
    const matched = new Set<string>();
    for (const comp of compInfos) {
      const match = plainInfos.find((p) =>
        !matched.has(p.block.id) &&
        p.block.x === comp.x && p.block.y === comp.y && p.block.w === comp.w && p.block.h === comp.h &&
        p.cells.size === comp.cells.size &&
        [...comp.cells].every((ci) => p.cells.has(ci)),
      );
      if (!match) { alreadyTidy = false; break; }
      matched.add(match.block.id);
    }
  }

  if (alreadyTidy) {
    return {
      check,
      changed: false,
      removeIds: [],
      addBlocks: [],
      keptCuts: [],
      filled: 0,
      added: 0,
      cut: 0,
      merged: 0,
      skippedIds: check.skipped,
    };
  }

  // Largest component gets first pick when a plain walkway was split, keeping ids stable.
  const sortedComps = [...compInfos].sort((a, b) => b.cells.size - a.cells.size);
  const usedIds = new Set<string>();
  const addBlocks: Block[] = [];
  for (const comp of sortedComps) {
    let best: { block: Block; cells: Set<number> } | null = null;
    for (const p of plainInfos) {
      if (usedIds.has(p.block.id)) continue;
      let overlapsComp = false;
      for (const ci of comp.cells) { if (p.cells.has(ci)) { overlapsComp = true; break; } }
      if (!overlapsComp) continue;
      if (!best || p.cells.size > best.cells.size || (p.cells.size === best.cells.size && p.block.w * p.block.h > best.block.w * best.block.h)) {
        best = p;
      }
    }
    const id = best ? best.block.id : makeId();
    if (best) usedIds.add(id);
    addBlocks.push(walkwayFromTrace(floor.id, id, comp.trace));
  }

  const plainCount = plainInfos.length;
  const tracedCount = addBlocks.length;
  const merged = tracedCount > 0 && (
    plainCount > tracedCount ||
    (plainCount > 0 && check.gaps > 0) ||
    (check.gaps === 0 && check.cuts.length === 0)
  ) ? tracedCount : 0;

  return {
    check,
    changed: true,
    removeIds: plainInfos.map((p) => p.block.id),
    addBlocks,
    keptCuts,
    filled: check.gaps,
    added: tracedCount,
    cut: check.cuts.length,
    merged,
    skippedIds: check.skipped,
  };
}

/** Applies a TidyFloorPlan to `map.blocks` in place (called inside `store.update`). */
export function applyTidyPlan(map: MapData, plan: TidyFloorPlan, makeId: () => string = () => crypto.randomUUID()) {
  if (!plan.changed) return;
  const remove = new Set(plan.removeIds);
  if (remove.size) map.blocks = map.blocks.filter((b) => !remove.has(b.id));
  for (const cut of plan.keptCuts) {
    const i = map.blocks.findIndex((b) => b.id === cut.id);
    if (i < 0) continue;
    const src = map.blocks[i];
    // The first piece keeps the block (its id and link name); the rest are copies.
    const pieces = cut.keep.map((trace, k) => {
      const geo = walkwayFromTrace(src.floorId, src.id, trace);
      const shape = { x: geo.x, y: geo.y, w: geo.w, h: geo.h, shape: geo.shape ?? 'rect', points: geo.points, holes: geo.holes };
      const piece = k === 0 ? Object.assign(src, shape) : { ...structuredClone(src), ...shape, id: makeId(), slug: null };
      if (!piece.points) delete piece.points;
      if (!piece.holes) delete piece.holes;
      return piece;
    });
    map.blocks.splice(i, 1, ...pieces);
  }
  map.blocks.push(...plan.addBlocks);
}

/** Clears connected patches (4-way) of fewer than `min` cells. */
function dropSmallPatches(mask: boolean[][], min: number) {
  if (min <= 1) return;
  const H = mask.length, W = H ? mask[0].length : 0;
  const seen = mask.map((row) => row.map(() => false));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!mask[y][x] || seen[y][x]) continue;
      const patch: [number, number][] = [];
      const stack: [number, number][] = [[x, y]];
      seen[y][x] = true;
      while (stack.length) {
        const [cx, cy] = stack.pop()!;
        patch.push([cx, cy]);
        for (const [nx, ny] of [[cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]]) {
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[ny][nx] || !mask[ny][nx]) continue;
          seen[ny][nx] = true;
          stack.push([nx, ny]);
        }
      }
      if (patch.length < min) patch.forEach(([px, py]) => (mask[py][px] = false));
    }
}

/** Gap cells as few rectangles as possible (used by the Tidy preview overlay). */
export const gapRects = (c: WalkwayCheck) => maskToRects(c.gap);
