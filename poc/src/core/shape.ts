import type { Floor, FloorShape } from './types.ts';

/**
 * Floor shapes. A shape is centred at (cx, cy) in grid cells, w × h cells large and rotated
 * by \`rotation\` degrees (clockwise on the plan). Rectangles can have rounded corners; both kinds
 * can have a hole of the same kind, optionally offset from the centre (an atrium, a donut).
 */
export const DEFAULT_SHAPE = (f: Pick<Floor, 'gridW' | 'gridH'>): FloorShape => ({
  kind: 'oval', cx: f.gridW / 2, cy: f.gridH / 2, w: f.gridW, h: f.gridH, rotation: 0, radius: 0,
  holeW: 0, holeH: 0, holeX: 0, holeY: 0,
});

/** Local (unrotated, centred) coordinates of plan point (px, py). */
function toLocal(s: FloorShape, px: number, py: number) {
  const t = (s.rotation * Math.PI) / 180;
  const dx = px - s.cx, dy = py - s.cy;
  return { u: dx * Math.cos(t) + dy * Math.sin(t), v: -dx * Math.sin(t) + dy * Math.cos(t) };
}

export type Radii = [number, number, number, number];
/** Corner radii of the outline: top-left, top-right, bottom-right, bottom-left. */
export const shapeRadii = (s: FloorShape): Radii => s.radii ?? [s.radius, s.radius, s.radius, s.radius];
/** The hole's corners follow the outline's, scaled with its size. */
export const holeRadii = (s: FloorShape): Radii => {
  const k = Math.min(s.holeW / s.w, s.holeH / s.h) || 0;
  return shapeRadii(s).map((r) => r * k) as Radii;
};
/** Radius of the corner whose quarter (u, v) is in. */
export const cornerRadius = (r: Radii, u: number, v: number) => (u < 0 ? (v < 0 ? r[0] : r[3]) : v < 0 ? r[1] : r[2]);

/** Signed-distance-like test for one outline (outer or hole) in local coordinates; ≤ 0 is inside. */
export function outlineTest(kind: FloorShape['kind'], u: number, v: number, w: number, h: number, radii: Radii) {
  if (w <= 0 || h <= 0) return 1;
  if (kind === 'oval') return (u / (w / 2)) ** 2 + (v / (h / 2)) ** 2 - 1;
  const r = Math.max(0, Math.min(cornerRadius(radii, u, v), w / 2, h / 2));
  const qx = Math.abs(u) - (w / 2 - r), qy = Math.abs(v) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Is plan point (px, py) on the floor (inside the outline and outside the hole)? */
export function shapeContains(s: FloorShape, px: number, py: number) {
  const { u, v } = toLocal(s, px, py);
  if (outlineTest(s.kind, u, v, s.w, s.h, shapeRadii(s)) > 0) return false;
  if (s.holeW > 0 && s.holeH > 0) {
    if (outlineTest(s.kind, u - s.holeX, v - s.holeY, s.holeW, s.holeH, holeRadii(s)) < 0) return false;
  }
  return true;
}

/** Floors without a shape use their whole grid. */
export const floorContains = (f: Floor, px: number, py: number) =>
  !f.shape || f.shape.kind === 'grid' ? px >= 0 && py >= 0 && px <= f.gridW && py <= f.gridH : shapeContains(f.shape, px, py);

/** Does any part of cell (x, y) lie on the floor? (Corners and centre are sampled.) */
export const cellTouchesFloor = (f: Floor, x: number, y: number) =>
  [[0.5, 0.5], [0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]].some(([a, b]) => floorContains(f, x + a, y + b));

/** Outline points (plan coordinates) of the outer edge and the hole, for drawing. */
export function shapeOutline(s: FloorShape, segments = 160): { outer: [number, number][]; hole: [number, number][] | null } {
  const t = (s.rotation * Math.PI) / 180;
  const toPlan = (u: number, v: number): [number, number] => [s.cx + u * Math.cos(t) - v * Math.sin(t), s.cy + u * Math.sin(t) + v * Math.cos(t)];
  const loop = (w: number, h: number, r: Radii, ox: number, oy: number) => {
    const pts: [number, number][] = [];
    if (s.kind === 'oval') {
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        pts.push(toPlan(ox + (w / 2) * Math.cos(a), oy + (h / 2) * Math.sin(a)));
      }
      return pts;
    }
    const c = (k: number) => Math.max(0, Math.min(r[k], w / 2, h / 2));
    // Bottom-right, bottom-left, top-left, top-right (plan y runs down).
    const corners: [number, number, number, number][] = [
      [w / 2 - c(2), h / 2 - c(2), 0, c(2)], [-w / 2 + c(3), h / 2 - c(3), 90, c(3)],
      [-w / 2 + c(0), -h / 2 + c(0), 180, c(0)], [w / 2 - c(1), -h / 2 + c(1), 270, c(1)],
    ];
    for (const [x, y, a0, rr] of corners) {
      const steps = rr > 0 ? Math.max(6, Math.ceil(rr * 3)) : 0;
      for (let i = 0; i <= steps; i++) {
        const a = ((a0 + (90 * i) / Math.max(1, steps)) * Math.PI) / 180;
        pts.push(toPlan(ox + x + rr * Math.cos(a), oy + y + rr * Math.sin(a)));
      }
    }
    return pts;
  };
  const outer = loop(s.w, s.h, shapeRadii(s), 0, 0);
  const hole = s.holeW > 0 && s.holeH > 0
    ? loop(s.holeW, s.holeH, holeRadii(s), s.holeX, s.holeY)
    : null;
  return { outer, hole };
}
