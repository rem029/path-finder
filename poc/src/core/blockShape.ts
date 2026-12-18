import type { Block, BlockShape, Floor, FloorShape } from './types.ts';
import { holeRadii, outlineTest, shapeOutline, shapeRadii, type Radii } from './shape.ts';

/**
 * Block outlines. A block still owns whole grid cells (x, y, w, h) for routing, but its visible
 * outline can be a rectangle with rounded corners, an oval, a triangle or a hexagon, and it can be
 * trimmed to its floor's smooth outline (and hole) so shops line up with an oval or round building.
 */
export type Pt = [number, number];

/** Shapes offered in the editor (custom outlines come from templates such as the demos). */
export type PickableShape = Exclude<BlockShape, 'custom'>;
export const BLOCK_SHAPES: { value: PickableShape; label: string }[] = [
  { value: 'rect', label: 'Rectangle' },
  { value: 'oval', label: 'Oval' },
  { value: 'triangle', label: 'Triangle' },
  { value: 'hexagon', label: 'Hexagon' },
];

export const shapeOf = (b: Pick<Block, 'shape' | 'points'>): BlockShape =>
  b.shape === 'custom' && !((b.points?.length ?? 0) >= 3) ? 'rect' : b.shape ?? 'rect';
export const radiiOf = (b: Pick<Block, 'radius'>): [number, number, number, number] => {
  const r = b.radius ?? [];
  return [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 0];
};
/** Normalises a clockwise angle in degrees: wraps into (−180, 180] and rounds to 0.5° (0 when absent/invalid). */
export function normalizeRotation(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  let a = ((n % 360) + 360) % 360;
  a = Math.round(a * 2) / 2;
  if (a >= 360) a -= 360;
  if (a > 180) a -= 360;
  return a || 0;
}
/** Normalised clockwise rotation in degrees in (−180, 180], or 0 when absent. */
export const blockRotation = (b: Pick<Block, 'rotation'>): number =>
  b.rotation ? normalizeRotation(b.rotation) : 0;
/**
 * Trimming to the floor outline is on unless switched off for the floor or the block.
 * Walkways are always trimmed, exactly, by the renderer and the route grid.
 */
export const floorTrims = (floor?: Floor | null) => !!floor?.shape && floor.shape.kind !== 'grid' && floor.shape.trim !== false;
/** Is this block trimmed to its floor's outline? (Every block can opt out, walkways included: a bridge across the hole.) */
export const trimsTo = (b: Pick<Block, 'fit'>, floor?: Floor | null) => b.fit !== false && floorTrims(floor);
/** Trimmed by cutting its geometry (walkways are cut exactly by the renderer and the route grid instead). */
export const fitsFloor = (b: Pick<Block, 'fit' | 'type'>, floor?: Floor | null) => b.type !== 'walkway' && trimsTo(b, floor);
/** Plain grid box: no custom outline work needed. */
export const isPlainBox = (b: Block, floor?: Floor | null) =>
  shapeOf(b) === 'rect' && radiiOf(b).every((r) => r <= 0) && blockRotation(b) === 0 && !fitsFloor(b, floor);

/** Corner points (before rounding) in block-local cells, 0..w × 0..h, clockwise on the plan. */
function corners(shape: BlockShape, w: number, h: number, turn: number): Pt[] {
  const t = ((turn % 4) + 4) % 4;
  let unit: Pt[];
  if (shape === 'triangle') {
    unit = [[[0.5, 0], [1, 1], [0, 1]], [[1, 0.5], [0, 1], [0, 0]], [[0.5, 1], [0, 0], [1, 0]], [[0, 0.5], [1, 0], [1, 1]]][t] as Pt[];
  } else if (shape === 'hexagon') {
    unit = t % 2 === 0
      ? [[0, 0.5], [0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1]]
      : [[0.5, 0], [1, 0.25], [1, 0.75], [0.5, 1], [0, 0.75], [0, 0.25]];
  } else {
    unit = [[0, 0], [1, 0], [1, 1], [0, 1]];
  }
  return unit.map(([u, v]) => [u * w, v * h]);
}

/** Replaces each corner with an arc of radius r[i] (clamped so neighbouring arcs never overlap). */
function roundCorners(pts: Pt[], radii: number[]): Pt[] {
  const n = pts.length;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const V = pts[i], P = pts[(i + n - 1) % n], N = pts[(i + 1) % n];
    const r0 = radii[i] ?? 0;
    if (r0 <= 0) { out.push(V); continue; }
    const lp = Math.hypot(P[0] - V[0], P[1] - V[1]), ln = Math.hypot(N[0] - V[0], N[1] - V[1]);
    const u: Pt = [(P[0] - V[0]) / lp, (P[1] - V[1]) / lp], v: Pt = [(N[0] - V[0]) / ln, (N[1] - V[1]) / ln];
    const half = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1]))) / 2;
    if (half < 1e-3 || half > Math.PI / 2 - 1e-3) { out.push(V); continue; }
    const t = Math.min(r0 / Math.tan(half), lp / 2, ln / 2);
    const r = t * Math.tan(half);
    const bis: Pt = [u[0] + v[0], u[1] + v[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const d = r / Math.sin(half);
    const C: Pt = [V[0] + (bis[0] / bl) * d, V[1] + (bis[1] / bl) * d];
    const A: Pt = [V[0] + u[0] * t, V[1] + u[1] * t], B: Pt = [V[0] + v[0] * t, V[1] + v[1] * t];
    let a0 = Math.atan2(A[1] - C[1], A[0] - C[0]), a1 = Math.atan2(B[1] - C[1], B[0] - C[0]);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const steps = Math.max(4, Math.ceil((Math.abs(da) * r) / 0.15));
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (da * s) / steps;
      out.push([C[0] + r * Math.cos(a), C[1] + r * Math.sin(a)]);
    }
  }
  return out;
}

/** Places block-local points (0..w × 0..h) into plan cells, applying the block's rotation around its centre. */
function placeLocal(b: Block, local: Pt[]): Pt[] {
  const deg = blockRotation(b);
  if (!deg) return local.map(([x, y]) => [b.x + x, b.y + y]);
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const t = (deg * Math.PI) / 180;
  const cos = Math.cos(t), sin = Math.sin(t);
  return local.map(([x, y]) => {
    const dx = x - b.w / 2, dy = y - b.h / 2;
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
  });
}

/** The block's own holes (for custom shapes) in plan cells. */
export function rawHoles(b: Block): Pt[][] {
  if (shapeOf(b) !== 'custom' || !b.holes?.length) return [];
  return b.holes
    .filter((h) => h.length >= 3)
    .map((h) => placeLocal(b, h.map(([u, v]) => [u * b.w, v * b.h])));
}

/** The block's own outline (no trimming) in plan cells. */
export function rawOutline(b: Block): Pt[] {
  const shape = shapeOf(b);
  let local: Pt[];
  if (shape === 'custom') {
    local = b.points!.map(([u, v]) => [u * b.w, v * b.h]);
  } else if (shape === 'oval') {
    const n = Math.max(32, Math.ceil(Math.PI * (b.w + b.h) / 0.3));
    local = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      local.push([b.w / 2 + (b.w / 2) * Math.cos(a), b.h / 2 + (b.h / 2) * Math.sin(a)]);
    }
  } else {
    const pts = corners(shape, b.w, b.h, b.turn ?? 0);
    const r = radiiOf(b);
    local = roundCorners(pts, shape === 'rect' ? r : pts.map(() => r[0]));
  }
  return placeLocal(b, local);
}

// ── Trimming to the floor outline ─────────────────────────────

function toLocal(s: FloorShape, p: Pt): Pt {
  const t = (s.rotation * Math.PI) / 180;
  const dx = p[0] - s.cx, dy = p[1] - s.cy;
  return [dx * Math.cos(t) + dy * Math.sin(t), -dx * Math.sin(t) + dy * Math.cos(t)];
}
function toPlan(s: FloorShape, q: Pt): Pt {
  const t = (s.rotation * Math.PI) / 180;
  return [s.cx + q[0] * Math.cos(t) - q[1] * Math.sin(t), s.cy + q[0] * Math.sin(t) + q[1] * Math.cos(t)];
}
/** ≤ 0 inside one outline (oval or rounded rectangle) centred at the origin. */
const inside = (kind: FloorShape['kind'], q: Pt, w: number, h: number, radius: Radii) => outlineTest(kind, q[0], q[1], w, h, radius);
/** Point on the outline along the ray from the centre through q (outlines are convex). */
function toEdge(kind: FloorShape['kind'], q: Pt, w: number, h: number, radius: Radii): Pt {
  let lo = 0, hi = 1;
  while (inside(kind, [q[0] * hi, q[1] * hi], w, h, radius) <= 0) hi *= 2;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if (inside(kind, [q[0] * m, q[1] * m], w, h, radius) <= 0) lo = m; else hi = m;
  }
  return [q[0] * lo, q[1] * lo];
}

/** Splits every edge so no segment is longer than `step` cells. */
function densify(pts: Pt[], step = 0.1): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-3) out.push(p);
  }
  while (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-3) out.pop();
  // Drop points in the middle of straight runs.
  return out.filter((p, i) => {
    const a = out[(i + out.length - 1) % out.length], c = out[(i + 1) % out.length];
    return Math.abs((p[0] - a[0]) * (c[1] - a[1]) - (p[1] - a[1]) * (c[0] - a[0])) > 1e-5;
  });
}

export const polygonArea = (pts: Pt[]) =>
  pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

export function pointInPolygon(pts: Pt[], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

export interface BlockOutline {
  outer: Pt[];
  /** Custom block holes and any floor holes that sit wholly inside the block (cut out of it). */
  holes: Pt[][];
}

/**
 * The outline as drawn: the block's own shape, trimmed to the floor outline and its hole when the
 * floor has a smooth shape. Parts outside the floor are pulled onto the floor's edge, so a block's
 * outer wall follows the curve exactly.
 */
export function blockOutline(b: Block, floor?: Floor | null): BlockOutline {
  const raw = rawOutline(b);
  const ownHoles = rawHoles(b);
  const s = floor?.shape;
  if (!s || !fitsFloor(b, floor)) return { outer: raw, holes: ownHoles };
  const holeR = holeRadii(s);
  const outR = shapeRadii(s);
  let hasHole = s.holeW > 0 && s.holeH > 0;
  if (hasHole) {
    // Only look at the hole when the block comes near it (a circle around the hole bounds it at any rotation).
    const [hx, hy] = toPlan(s, [s.holeX, s.holeY]);
    const reach = Math.hypot(s.holeW, s.holeH) / 2;
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    hasHole = hx + reach > x0 && hx - reach < x1 && hy + reach > y0 && hy - reach < y1;
  }
  // The outer outline is convex: if every corner of the block is on the floor, so is the block.
  if (!hasHole && raw.every((p) => inside(s.kind, toLocal(s, p), s.w, s.h, outR) <= 0)) return { outer: raw, holes: ownHoles };
  let moved = false;
  const pts = densify(raw).map((p) => {
    let q = toLocal(s, p);
    if (inside(s.kind, q, s.w, s.h, outR) > 0) { q = toEdge(s.kind, q, s.w, s.h, outR); moved = true; }
    if (hasHole) {
      const hq: Pt = [q[0] - s.holeX, q[1] - s.holeY];
      if (inside(s.kind, hq, s.holeW, s.holeH, holeR) < 0 && (hq[0] || hq[1])) {
        const e = toEdge(s.kind, hq, s.holeW, s.holeH, holeR);
        q = [e[0] + s.holeX, e[1] + s.holeY];
        moved = true;
      }
    }
    return toPlan(s, q);
  });
  const holes: Pt[][] = [...ownHoles];
  if (hasHole) {
    const hole = shapeOutline(s, 96).hole;
    if (hole && hole.every(([x, y]) => pointInPolygon(raw, x, y))) holes.push(hole);
  }
  if (!moved) return { outer: raw, holes };
  const outer = simplify(pts);
  // Entirely off the floor: keep the plain shape rather than a sliver.
  if (outer.length < 3 || Math.abs(polygonArea(outer)) < 0.05) return { outer: raw, holes };
  return { outer, holes };
}

/**
 * Box of grid cells the block's outline can touch: x0,y0 inclusive, x1,y1 exclusive.
 * Unturned blocks return their own box; turned blocks return the integer box enclosing the 4
 * rotated corners around the centre (which may extend past 0..gridW × 0..gridH).
 */
export function blockCellBounds(b: Pick<Block, 'x' | 'y' | 'w' | 'h' | 'rotation'>): { x0: number; y0: number; x1: number; y1: number } {
  const deg = blockRotation(b);
  if (!deg) return { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h };
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const t = (deg * Math.PI) / 180;
  const hw = b.w / 2, hh = b.h / 2;
  const rx = hw * Math.abs(Math.cos(t)) + hh * Math.abs(Math.sin(t));
  const ry = hw * Math.abs(Math.sin(t)) + hh * Math.abs(Math.cos(t));
  // Tiny epsilon prevents float noise (e.g. cos(90°)) from expanding a 90°/180°-turned box by 1 cell.
  const eps = 1e-9;
  return {
    x0: Math.floor(cx - rx + eps),
    y0: Math.floor(cy - ry + eps),
    x1: Math.ceil(cx + rx - eps),
    y1: Math.ceil(cy + ry - eps),
  };
}

/**
 * Cells the block covers completely (all four corners inside its outline). Walkway fills skip only
 * these, so the walkway's stepped edge hides under curved walls instead of leaving bare floor.
 */
export function blockCellFull(b: Block, floor?: Floor | null): (x: number, y: number) => boolean {
  if (isPlainBox(b, floor)) return () => true;
  const { outer, holes } = blockOutline(b, floor);
  const inside = (px: number, py: number) => pointInPolygon(outer, px, py) && !holes.some((hh) => pointInPolygon(hh, px, py));
  return (x, y) => inside(x + 0.02, y + 0.02) && inside(x + 0.98, y + 0.02) && inside(x + 0.02, y + 0.98) && inside(x + 0.98, y + 0.98);
}

/**
 * Cells of the block that count for routing: those whose centre is inside the drawn outline.
 * A plain box covers every cell.
 */
export function blockCellTest(b: Block, floor?: Floor | null): (x: number, y: number) => boolean {
  if (isPlainBox(b, floor)) return () => true;
  const { outer, holes } = blockOutline(b, floor);
  return (x, y) => pointInPolygon(outer, x + 0.5, y + 0.5) && !holes.some((hh) => pointInPolygon(hh, x + 0.5, y + 0.5));
}

/** True when the segment a–b meets the axis-aligned box [x0, x1] × [y0, y1] (Liang–Barsky). */
function segHitsRect(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): boolean {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay) && t0 <= t1;
}

/**
 * Cells the block touches at all (any overlap with its outline). Obstacles and walls block these
 * for routing, so routes keep clear of their tips and curves.
 */
export function blockCellTouch(b: Block, floor?: Floor | null): (x: number, y: number) => boolean {
  if (isPlainBox(b, floor)) return () => true;
  const { outer, holes } = blockOutline(b, floor);
  if (outer.length < 3) return () => false;
  const eps = 1e-6;
  return (x, y) => {
    const x0 = x + eps, y0 = y + eps, x1 = x + 1 - eps, y1 = y + 1 - eps;
    const hit =
      pointInPolygon(outer, x0, y0) ||
      pointInPolygon(outer, x1, y0) ||
      pointInPolygon(outer, x0, y1) ||
      pointInPolygon(outer, x1, y1) ||
      outer.some(([px, py]) => px > x0 && px < x1 && py > y0 && py < y1) ||
      outer.some((a, i) => {
        const c = outer[(i + 1) % outer.length];
        return segHitsRect(a[0], a[1], c[0], c[1], x0, y0, x1, y1);
      });
    if (!hit) return false;
    return !holes.some((hh) =>
      pointInPolygon(hh, x0, y0) && pointInPolygon(hh, x1, y0) &&
      pointInPolygon(hh, x0, y1) && pointInPolygon(hh, x1, y1),
    );
  };
}
