import type { Pt } from './blockShape.ts';

export interface TracedComponent {
  outer: Pt[];
  holes: Pt[][];
}

// Directions on the plan grid (+x right, +y down): 0=E, 1=S, 2=W, 3=N.
const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];

/** Signed area (plan coords: > 0 for CW outer loops, < 0 for CCW hole loops). */
function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/**
 * Traces a boolean cell mask (mask[y][x]) into one polygon (with holes) per 4-connected component.
 * Vertices lie on integer cell corners with collinear points removed. At corner pinches (two cells
 * touching only diagonally), turning left keeps every outer and hole loop simple.
 */
export function traceMask(mask: boolean[][]): TracedComponent[] {
  const H = mask.length;
  const W = H ? mask[0].length : 0;
  if (!W || !H) return [];

  const compId = new Int32Array(W * H).fill(-1);
  const components: TracedComponent[] = [];
  let nextId = 0;

  for (let sy = 0; sy < H; sy++) {
    for (let sx = 0; sx < W; sx++) {
      if (!mask[sy][sx] || compId[sy * W + sx] >= 0) continue;
      const cid = nextId++;
      const cells: [number, number][] = [];
      const stack: [number, number][] = [[sx, sy]];
      compId[sy * W + sx] = cid;
      let minX = sx, maxX = sx, minY = sy, maxY = sy;

      while (stack.length) {
        const [cx, cy] = stack.pop()!;
        cells.push([cx, cy]);
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let d = 0; d < 4; d++) {
          const nx = cx + DX[d], ny = cy + DY[d];
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const ni = ny * W + nx;
          if (!mask[ny][nx] || compId[ni] >= 0) continue;
          compId[ni] = cid;
          stack.push([nx, ny]);
        }
      }

      // Directed boundary edges around this 4-connected component (component interior on the right).
      const vw = maxX - minX + 2;
      const vh = maxY - minY + 2;
      const out = new Uint8Array(vw * vh);
      const inC = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && compId[y * W + x] === cid;
      for (const [x, y] of cells) {
        const lx = x - minX, ly = y - minY;
        if (!inC(x, y - 1)) out[ly * vw + lx] |= 1;
        if (!inC(x + 1, y)) out[ly * vw + (lx + 1)] |= 2;
        if (!inC(x, y + 1)) out[(ly + 1) * vw + (lx + 1)] |= 4;
        if (!inC(x - 1, y)) out[(ly + 1) * vw + lx] |= 8;
      }

      let outer: Pt[] | null = null;
      const holes: Pt[][] = [];

      for (let k = 0; k < out.length; k++) {
        while (out[k]) {
          let d0 = 0;
          while (!(out[k] & (1 << d0))) d0++;
          const startX = k % vw, startY = Math.floor(k / vw);
          out[k] &= ~(1 << d0);

          let lx = startX + DX[d0], ly = startY + DY[d0];
          let dir = d0;
          const loop: Pt[] = [];

          for (;;) {
            const vk = ly * vw + lx;
            const atStart = lx === startX && ly === startY;
            // Priority: turn left (hugs empty space, cleanly splitting corner pinches), straight, turn right.
            const order = [(dir + 3) & 3, dir, (dir + 1) & 3];
            let closed = false;
            let moved = false;
            for (const cand of order) {
              if (atStart && cand === d0) {
                if (dir !== d0) loop.push([startX + minX, startY + minY]);
                closed = true;
                break;
              }
              if (out[vk] & (1 << cand)) {
                out[vk] &= ~(1 << cand);
                if (cand !== dir) loop.push([lx + minX, ly + minY]);
                dir = cand;
                lx += DX[dir];
                ly += DY[dir];
                moved = true;
                break;
              }
            }
            if (closed || !moved) break;
          }

          if (loop.length >= 3) {
            if (signedArea(loop) > 0) outer = loop;
            else holes.push(loop);
          }
        }
      }

      if (outer) components.push({ outer, holes });
    }
  }

  return components;
}
