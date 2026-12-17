/**
 * Tidy walkways (plan 04): find bare floor with no walkway ("gaps") and walkway hidden under other
 * blocks ("overlaps") on one floor, and work out what Tidy would add and cut. Pure: no store, no DOM.
 */
import type { Block, Floor } from './types.ts';
import { cellTouchesFloor } from './shape.ts';
import { blockCellFull, radiiOf, shapeOf } from './blockShape.ts';
import { maskToRects } from './rects.ts';

type Rect = { x: number; y: number; w: number; h: number };

/** Blocks that walkway under them is wasted on. Screens and markers are pins that stand on a walkway on purpose. */
const COVERS = new Set(['room', 'obstacle', 'wall', 'stairs', 'escalator', 'elevator', 'doorway']);

export interface WalkwayCheck {
  /** gap[y][x]: bare floor cell that Tidy fills (small patches below the floor's minimum already left out). */
  gap: boolean[][];
  gaps: number;
  /** Walkways with cells fully under a room, obstacle, stairs or escalator: the cells to cut, and what stays. */
  cuts: { id: string; cells: Rect[]; keep: Rect[] }[];
  /** Covered cells, summed over every walkway that Tidy can cut. */
  overlaps: number;
  /** Walkways with a drawn outline (oval, rounded, custom points) that overlap but are left alone. */
  skipped: string[];
}

/** Gaps and overlaps on one floor. `blocks` are that floor's blocks. */
export function checkWalkways(floor: Floor, blocks: Block[]): WalkwayCheck {
  const W = floor.gridW, H = floor.gridH;
  const used = Array.from({ length: H }, () => Array<boolean>(W).fill(false));
  const covered = Array.from({ length: H }, () => Array<boolean>(W).fill(false));
  for (const b of blocks) {
    // Shaped blocks (curved shops, ovals…): only cells fully inside count, so walkway runs on under curved edges.
    const full = blockCellFull(b, floor);
    for (let y = Math.max(0, b.y); y < Math.min(H, b.y + b.h); y++)
      for (let x = Math.max(0, b.x); x < Math.min(W, b.x + b.w); x++) {
        if (!full(x, y)) continue;
        used[y][x] = true;
        if (COVERS.has(b.type)) covered[y][x] = true;
      }
  }
  const gap = used.map((row, y) => row.map((u, x) => !u && cellTouchesFloor(floor, x, y)));
  dropSmallPatches(gap, floor.walkwayMinGap ?? 0);
  const gaps = gap.reduce((n, row) => n + row.filter(Boolean).length, 0);

  const cuts: WalkwayCheck['cuts'] = [];
  const skipped: string[] = [];
  let overlaps = 0;
  for (const b of blocks) {
    if (b.type !== 'walkway') continue;
    // The walkway's own cells, in its local box; cells off the grid are kept as they are.
    const keepMask = Array.from({ length: b.h }, () => Array<boolean>(b.w).fill(true));
    let n = 0;
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++) {
        const gx = b.x + x, gy = b.y + y;
        if (gx >= 0 && gy >= 0 && gx < W && gy < H && covered[gy][gx]) { keepMask[y][x] = false; n++; }
      }
    if (!n) continue;
    if (shapeOf(b) !== 'rect' || radiiOf(b).some((r) => r > 0)) { skipped.push(b.id); continue; }
    const off = (r: Rect) => ({ x: r.x + b.x, y: r.y + b.y, w: r.w, h: r.h });
    cuts.push({
      id: b.id,
      cells: maskToRects(keepMask.map((row) => row.map((k) => !k))).map(off),
      keep: maskToRects(keepMask).map(off),
    });
    overlaps += n;
  }
  return { gap, gaps, cuts, overlaps, skipped };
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

/** Gap cells as few rectangles as possible: the walkway blocks Tidy adds. */
export const gapRects = (c: WalkwayCheck) => maskToRects(c.gap);
