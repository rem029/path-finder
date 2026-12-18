import type { Floor, MapData } from './types.ts';
import { blockCellBounds } from './blockShape.ts';
import { floorsIn, floorWorldRect, type WorldRect } from './buildings.ts';

/** Axis-aligned rectangle in grid cells (x/y = top-left corner, w/h = width and depth). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Alignment guide line produced when snapping.
 * `axis: 'x'` is a vertical line at `x = at` running from `y = from` to `y = to`;
 * `axis: 'y'` is a horizontal line at `y = at` running from `x = from` to `x = to`.
 */
export interface SnapGuide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

/** Snapped integer top-left position and the guide lines for any snapped axes. */
export interface SnapResult {
  x: number;
  y: number;
  guides: SnapGuide[];
}

/**
 * Line-pair order within a single target (0 = min edge, 1 = centre, 2 = max edge).
 * On equal distance within the same target, centre-to-centre and edge-to-edge alignments win over mixed pairs.
 */
const PAIRS: readonly [number, number][] = [
  [1, 1],
  [0, 0],
  [2, 2],
  [0, 2],
  [2, 0],
  [0, 1],
  [2, 1],
  [1, 0],
  [1, 2],
];

interface AxisMatch {
  pos: number;
  at: number;
  target: Rect;
}

function snapAxis(
  pos: number,
  size: number,
  targets: Rect[],
  axis: 'x' | 'y',
  threshold: number,
): AxisMatch | null {
  const mOffs = [0, size / 2, size];
  const mVals = [pos, pos + size / 2, pos + size];
  let bestDist = Infinity;
  let best: AxisMatch | null = null;

  for (const t of targets) {
    const tPos = axis === 'x' ? t.x : t.y;
    const tSize = axis === 'x' ? t.w : t.h;
    const tVals = [tPos, tPos + tSize / 2, tPos + tSize];
    for (const [mi, ti] of PAIRS) {
      const dist = Math.abs(tVals[ti] - mVals[mi]);
      if (dist <= threshold + 1e-9 && dist < bestDist - 1e-9) {
        bestDist = dist;
        best = {
          pos: Math.round(tVals[ti] - mOffs[mi]) || 0,
          at: tVals[ti],
          target: t,
        };
      }
    }
  }
  return best;
}

/**
 * Snaps `rect` independently on x and y against the edges and centres of `targets` within `threshold` cells.
 * Returns integer coordinates and one guide per snapped axis (ties go to the first target in `targets`).
 */
export function snapRect(rect: Rect, targets: Rect[], threshold: number): SnapResult {
  const mx = snapAxis(rect.x, rect.w, targets, 'x', threshold);
  const my = snapAxis(rect.y, rect.h, targets, 'y', threshold);
  const x = mx ? mx.pos : rect.x;
  const y = my ? my.pos : rect.y;
  const guides: SnapGuide[] = [];
  if (mx) {
    guides.push({
      axis: 'x',
      at: mx.at,
      from: Math.min(y, mx.target.y),
      to: Math.max(y + rect.h, mx.target.y + mx.target.h),
    });
  }
  if (my) {
    guides.push({
      axis: 'y',
      at: my.at,
      from: Math.min(x, my.target.x),
      to: Math.max(x + rect.w, my.target.x + my.target.w),
    });
  }
  return { x, y, guides };
}

/** Snap targets in floor cell space: the floor itself first, then every other block on that floor. */
export function blockTargets(map: MapData, floor: Floor, ignoreIds: string[]): Rect[] {
  const ignore = new Set(ignoreIds);
  ignore.add('__ghost');
  const out: Rect[] = [{ x: 0, y: 0, w: floor.gridW, h: floor.gridH }];
  for (const b of map.blocks) {
    if (b.floorId !== floor.id || ignore.has(b.id)) continue;
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  return out;
}

function unionWorldRects(rects: WorldRect[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    if (r.x0 < x0) x0 = r.x0;
    if (r.y0 < y0) y0 = r.y0;
    if (r.x1 > x1) x1 = r.x1;
    if (r.y1 > y1) y1 = r.y1;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Axis-aligned footprint of a building on the site (union of its floors' world rects), in site cells. */
export function buildingFootprint(map: MapData, buildingId: string): Rect {
  const floors = floorsIn(map, buildingId);
  if (!floors.length) {
    const b = map.buildings?.find((x) => x.id === buildingId);
    return { x: b?.x ?? 0, y: b?.y ?? 0, w: 0, h: 0 };
  }
  return unionWorldRects(floors.map((f) => floorWorldRect(map, f)));
}

/** Snap targets in site cell space: the site floors union first (if any), then every other building's footprint. */
export function buildingTargets(map: MapData, buildingId: string): Rect[] {
  const out: Rect[] = [];
  const siteFloors = floorsIn(map, null);
  if (siteFloors.length) {
    out.push(unionWorldRects(siteFloors.map((f) => floorWorldRect(map, f))));
  }
  for (const b of map.buildings ?? []) {
    if (b.id === buildingId) continue;
    if (!floorsIn(map, b.id).length) continue;
    out.push(buildingFootprint(map, b.id));
  }
  return out;
}
