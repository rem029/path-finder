import type { Block, Floor } from './types.ts';
import { shapeOutline } from './shape.ts';
import { blockCellBounds, blockCellTest, type Pt } from './blockShape.ts';

/**
 * Shop ring layout: a band along the floor's smooth outline, cut into curved shops (like a mall
 * wrapped around an atrium). Places already in the band (stairs, escalators, rooms) are kept and
 * the shops are shared out over the free stretches between them.
 */
export interface RingOptions {
  /** How many shops to make. */
  count: number;
  /** Band depth from the outer wall inwards, in cells. */
  depth: number;
  /** Open space between neighbouring shops, in cells along the ring. */
  gap: number;
  /** Where the first shop starts: degrees clockwise from the right-hand side of the floor. */
  start: number;
}

export interface RingShop {
  x: number;
  y: number;
  w: number;
  h: number;
  points: [number, number][];
}

/** Outline samples with inward normals and arc length along the band's middle line. */
function bandPath(floor: Floor, depth: number) {
  const s = floor.shape!;
  const outer = shapeOutline(s, 720).outer;
  const n = outer.length;
  const centre: Pt = [s.cx, s.cy];
  // Inward normals, averaged over both neighbouring edges so corners stay continuous.
  const normals = outer.map((p, i) => {
    const a = outer[(i + n - 1) % n], b = outer[(i + 1) % n];
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const l = Math.hypot(nx, ny) || 1;
    nx /= l; ny /= l;
    if (nx * (centre[0] - p[0]) + ny * (centre[1] - p[1]) < 0) { nx = -nx; ny = -ny; }
    return [nx, ny] as Pt;
  });
  const mid = outer.map((p, i): Pt => [p[0] + normals[i][0] * depth / 2, p[1] + normals[i][1] * depth / 2]);
  const arc = [0];
  for (let i = 1; i <= n; i++) arc.push(arc[i - 1] + Math.hypot(mid[i % n][0] - mid[i - 1][0], mid[i % n][1] - mid[i - 1][1]));
  const length = arc[n];
  /** Outline point and inward normal at arc length s (wraps around). */
  const at = (s: number) => {
    s = ((s % length) + length) % length;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arc[m] <= s) lo = m; else hi = m; }
    const f = (s - arc[lo]) / (arc[hi] - arc[lo] || 1);
    const p = outer[lo], q = outer[hi % n], np = normals[lo], nq = normals[hi % n];
    const nx = np[0] + (nq[0] - np[0]) * f, ny = np[1] + (nq[1] - np[1]) * f;
    const l = Math.hypot(nx, ny) || 1;
    return { p: [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f] as Pt, n: [nx / l, ny / l] as Pt };
  };
  /** Arc length of the sample nearest a plan point, and how far that point is from the wall. */
  const locate = (x: number, y: number) => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (outer[i][0] - x) ** 2 + (outer[i][1] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return { s: arc[best], dist: Math.sqrt(bd) };
  };
  /** Arc length where a ray from the centre at `deg` (clockwise on the plan) meets the outline. */
  const sAtAngle = (deg: number) => {
    const t = (deg * Math.PI) / 180;
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) {
      let d = Math.abs(Math.atan2(outer[i][1] - centre[1], outer[i][0] - centre[0]) - t);
      d = Math.min(d, Math.PI * 2 - d);
      if (d < bd) { bd = d; best = i; }
    }
    return arc[best];
  };
  return { at, locate, sAtAngle, length };
}

/** Curved shop outline between arc lengths s0 and s1, as a block (bounding cells + outline as fractions). */
function sector(path: ReturnType<typeof bandPath>, floor: Floor, s0: number, s1: number, depth: number): RingShop | null {
  const steps = Math.max(2, Math.ceil((s1 - s0) / 0.6));
  const outer: Pt[] = [], inner: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const { p, n } = path.at(s0 + ((s1 - s0) * i) / steps);
    // A little past the wall, so trimming lands exactly on the outline.
    outer.push([p[0] - n[0] * 0.4, p[1] - n[1] * 0.4]);
    inner.push([p[0] + n[0] * depth, p[1] + n[1] * depth]);
  }
  const pts = [...outer, ...inner.reverse()];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.max(0, Math.floor(Math.min(...xs))), y = Math.max(0, Math.floor(Math.min(...ys)));
  const x1 = Math.min(floor.gridW, Math.ceil(Math.max(...xs))), y1 = Math.min(floor.gridH, Math.ceil(Math.max(...ys)));
  const w = x1 - x, h = y1 - y;
  if (w < 1 || h < 1) return null;
  const clamp = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1e4) / 1e4));
  return { x, y, w, h, points: pts.map(([px, py]) => [clamp((px - x) / w), clamp((py - y) / h)]) };
}

/**
 * Curved shops for a ring along the floor's outline. `existing` are the floor's other blocks:
 * anything solid already standing in the band keeps its place and the shops go around it.
 */
export function ringShops(floor: Floor, existing: Block[], opts: RingOptions): RingShop[] {
  if (!floor.shape || floor.shape.kind === 'grid') return [];
  const depth = Math.max(1, opts.depth);
  const path = bandPath(floor, depth);
  const L = path.length;
  const start = path.sAtAngle(opts.start);

  // Stretches of the band already taken, as arc ranges measured from `start`.
  const taken: [number, number][] = [];
  for (const b of existing) {
    if (b.type === 'walkway' || b.type === 'kiosk' || b.type === 'marker') continue;
    const covers = blockCellTest(b, floor);
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    const ss: number[] = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!covers(x, y)) continue;
      const { s, dist } = path.locate(x + 0.5, y + 0.5);
      if (dist <= depth + 0.5) ss.push((((s - start) % L) + L) % L);
    }
    if (!ss.length) continue;
    ss.sort((a, c) => a - c);
    // A block straddling the start: split at the biggest jump between its cells.
    let cut = 0, jump = ss[0] + L - ss[ss.length - 1];
    for (let i = 1; i < ss.length; i++) if (ss[i] - ss[i - 1] > jump) { jump = ss[i] - ss[i - 1]; cut = i; }
    const lo = ss[cut], hi = ss[(cut + ss.length - 1) % ss.length];
    if (lo <= hi) taken.push([lo - 0.6, hi + 0.6]);
    else { taken.push([lo - 0.6, L]); taken.push([0, hi + 0.6]); }
  }
  taken.sort((a, c) => a[0] - c[0]);
  const free: [number, number][] = [];
  let cursor = 0;
  for (const [a, c] of taken) {
    if (a > cursor) free.push([cursor, a]);
    cursor = Math.max(cursor, c);
  }
  if (cursor < L) free.push([cursor, L]);
  const usable = free.filter(([a, c]) => c - a >= 1.5);
  const total = usable.reduce((n, [a, c]) => n + (c - a), 0);
  if (!total || opts.count < 1) return [];

  // Share the shops out over the free stretches by length (largest remainder), then cut each stretch evenly.
  const share = usable.map(([a, c]) => ((c - a) / total) * opts.count);
  const counts = share.map(Math.floor);
  let left = opts.count - counts.reduce((n, k) => n + k, 0);
  share.map((v, i) => [v - Math.floor(v), i] as const).sort((p, q) => q[0] - p[0]).forEach(([, i]) => { if (left > 0) { counts[i]++; left--; } });

  const out: RingShop[] = [];
  usable.forEach(([a, c], i) => {
    const k = counts[i];
    if (!k) return;
    const gap = Math.min(opts.gap, ((c - a) / k) * 0.6);
    const len = (c - a - gap * k) / k;
    if (len < 1) return;
    for (let j = 0; j < k; j++) {
      const s0 = start + a + gap / 2 + j * (len + gap);
      const shop = sector(path, floor, s0, s0 + len, depth);
      if (shop) out.push(shop);
    }
  });
  return out;
}
