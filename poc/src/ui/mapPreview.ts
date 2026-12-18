import { blockOutline, type Pt } from '../core/blockShape.ts';
import { floorElevation, floorPlacement, rotTrig } from '../core/buildings.ts';
import { shapeOutline } from '../core/shape.ts';
import { blockColor, mix, themeOf } from '../core/theme.ts';
import { isPoint, type Block, type Floor, type MapData } from '../core/types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const AZ = (45 * Math.PI) / 180;
const EL = (35 * Math.PI) / 180;
const SIN_A = Math.sin(AZ);
const COS_A = Math.cos(AZ);
const SIN_E = Math.sin(EL);
const COS_E = Math.cos(EL);
const SLAB_THICKNESS = 0.12;
const SHAPE_SEGMENTS = 48;

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface SideFace {
  d: string;
  depth: number;
  shade: number;
}

const fmt = (n: number) => n.toFixed(2);

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function project(x: number, y: number, z: number, bounds?: Bounds): [number, number, number] {
  const sx = x * COS_A - z * SIN_A;
  const h = x * SIN_A + z * COS_A;
  const sy = h * SIN_E - y * COS_E;
  const depth = h * COS_E + y * SIN_E;
  if (bounds) {
    if (sx < bounds.minX) bounds.minX = sx;
    if (sx > bounds.maxX) bounds.maxX = sx;
    if (sy < bounds.minY) bounds.minY = sy;
    if (sy > bounds.maxY) bounds.maxY = sy;
  }
  return [sx, sy, depth];
}

function loopPath(pts: [number, number][]): string {
  if (!pts.length) return '';
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += `L${fmt(pts[i][0])} ${fmt(pts[i][1])}`;
  return d + 'Z';
}

function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
}

/** 3-step shading for camera-facing vertical sides (+X brighter than +Z). */
function sideShade(nx: number, nz: number): number {
  const len = Math.hypot(nx, nz) || 1;
  const t = Math.max(0, Math.min(1, 0.5 + (nz - nx) / (2 * len)));
  return t < 0.34 ? 0.16 : t < 0.67 ? 0.24 : 0.32;
}

function safeHex(c: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback;
}

/** Builds the camera-facing side face path commands for an extruded polygon loop. */
function collectSideFaces(
  siteLoop: Pt[],
  y0: number,
  y1: number,
  bounds?: Bounds,
): SideFace[] {
  const n = siteLoop.length;
  if (n < 3 || y1 <= y0) return [];
  const flip = signedArea(siteLoop) < 0 ? -1 : 1;
  const faces: SideFace[] = [];

  for (let i = 0; i < n; i++) {
    const a = siteLoop[i];
    const b = siteLoop[(i + 1) % n];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    // Outward normal in site plan coords (+x right, +z down).
    const nx = flip * dz;
    const nz = flip * -dx;
    if (nx * SIN_A + nz * COS_A <= 1e-6) continue;

    const p0 = project(a[0], y0, a[1], bounds);
    const p1 = project(b[0], y0, b[1], bounds);
    const p2 = project(b[0], y1, b[1], bounds);
    const p3 = project(a[0], y1, a[1], bounds);
    faces.push({
      d: `M${fmt(p0[0])} ${fmt(p0[1])}L${fmt(p1[0])} ${fmt(p1[1])}L${fmt(p2[0])} ${fmt(p2[1])}L${fmt(p3[0])} ${fmt(p3[1])}Z`,
      depth: (p0[2] + p1[2] + p2[2] + p3[2]) * 0.25,
      shade: sideShade(nx, nz),
    });
  }
  faces.sort((u, v) => u.depth - v.depth);
  return faces;
}

/** Emits `<path>` elements for side faces, merging consecutive runs with the same shade. */
function appendSidePaths(parent: SVGElement, faces: SideFace[], baseColor: string) {
  let i = 0;
  while (i < faces.length) {
    const shade = faces[i].shade;
    let d = faces[i].d;
    i++;
    while (i < faces.length && faces[i].shade === shade) {
      d += faces[i].d;
      i++;
    }
    const fill = mix(baseColor, '#000000', shade);
    parent.append(svgEl('path', {
      d,
      fill,
      stroke: fill,
      'stroke-width': '0.5',
      'vector-effect': 'non-scaling-stroke',
    }));
  }
}

function emptyPlaceholder(bg: string, line: string): SVGSVGElement {
  const svg = svgEl('svg', {
    viewBox: '0 0 160 120',
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
  });
  svg.style.background = bg;
  svg.append(svgEl('rect', {
    x: '36',
    y: '28',
    width: '88',
    height: '64',
    rx: '8',
    fill: 'none',
    stroke: line,
    'stroke-width': '1.5',
    'stroke-dasharray': '5 5',
  }));
  return svg;
}

/** Draws the whole map as a flat-shaded orthographic SVG preview, matching the 3D scene proportions (1 cell = 1 m). */
export function mapPreview(map: MapData): SVGSVGElement {
  const theme = themeOf(map.settings.theme);
  const bg = safeHex(theme.ground, '#202226');
  const floorColor = safeHex(theme.floor, '#2e3136');
  const floorEdge = mix(floorColor, safeHex(theme.text, '#dcdee3'), 0.22);

  if (!map.floors.length) return emptyPlaceholder(bg, floorEdge);

  const bounds: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const svg = svgEl('svg', {
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
  });
  svg.style.background = bg;

  const blocksByFloor = new Map<string, Block[]>();
  for (const b of map.blocks) {
    if (isPoint(b.type)) continue;
    let list = blocksByFloor.get(b.floorId);
    if (!list) {
      list = [];
      blocksByFloor.set(b.floorId, list);
    }
    list.push(b);
  }

  const floors = [...map.floors].sort((a, b) => floorElevation(map, a) - floorElevation(map, b));

  for (const floor of floors) {
    const g = svgEl('g');
    const placement = floorPlacement(map, floor);
    const { cos, sin } = rotTrig(placement.rotation);
    const elev = placement.elevation;
    const place = (x: number, y: number): Pt => [
      placement.x + x * cos - y * sin,
      placement.y + x * sin + y * cos,
    ];

    // Floor slab.
    drawFloorSlab(g, floor, place, elev, floorColor, floorEdge, bounds);

    // Prepare blocks for this floor; draw walkways right on the slab, then taller blocks back-to-front.
    const floorBlocks = blocksByFloor.get(floor.id);
    if (floorBlocks?.length) {
      const walkways: { site: Pt[]; top: [number, number][]; color: string; depth: number }[] = [];
      const solids: { site: Pt[]; top: [number, number][]; color: string; height: number; depth: number }[] = [];

      for (const b of floorBlocks) {
        const outline = blockOutline(b, floor).outer;
        if (outline.length < 3) continue;
        const site = outline.map(([x, y]) => place(x, y));
        const height = Math.max(0, b.height);
        const yTop = elev + (b.type === 'walkway' ? Math.max(height, 0.01) : height);
        const top: [number, number][] = [];
        let depthSum = 0;
        for (const [sx, sz] of site) {
          const p = project(sx, yTop, sz, bounds);
          top.push([p[0], p[1]]);
          depthSum += p[2];
        }
        const depth = depthSum / site.length;
        const color = safeHex(blockColor(theme, b.type, b.color), '#6c8ebf');
        if (b.type === 'walkway' || height <= 0.05) {
          walkways.push({ site, top, color, depth });
        } else {
          solids.push({ site, top, color, height, depth });
        }
      }

      walkways.sort((a, b) => a.depth - b.depth);
      for (const w of walkways) {
        g.append(svgEl('path', { d: loopPath(w.top), fill: w.color }));
      }

      solids.sort((a, b) => a.depth - b.depth);
      for (const s of solids) {
        const faces = collectSideFaces(s.site, elev, elev + s.height, bounds);
        appendSidePaths(g, faces, s.color);
        g.append(svgEl('path', {
          d: loopPath(s.top),
          fill: s.color,
          stroke: mix(s.color, '#000000', 0.12),
          'stroke-width': '0.35',
          'vector-effect': 'non-scaling-stroke',
        }));
      }
    }

    svg.append(g);
  }

  if (!Number.isFinite(bounds.minX)) return emptyPlaceholder(bg, floorEdge);

  const w = Math.max(1, bounds.maxX - bounds.minX);
  const h = Math.max(1, bounds.maxY - bounds.minY);
  const pad = Math.max(w, h) * 0.08;
  svg.setAttribute('viewBox', `${fmt(bounds.minX - pad)} ${fmt(bounds.minY - pad)} ${fmt(w + pad * 2)} ${fmt(h + pad * 2)}`);
  return svg;
}

function drawFloorSlab(
  parent: SVGElement,
  floor: Floor,
  place: (x: number, y: number) => Pt,
  elev: number,
  fill: string,
  edge: string,
  bounds: Bounds,
) {
  let outerLocal: Pt[];
  let holeLocal: Pt[] | null = null;

  if (floor.shape && floor.shape.kind !== 'grid') {
    const o = shapeOutline(floor.shape, SHAPE_SEGMENTS);
    outerLocal = o.outer;
    holeLocal = o.hole;
  } else {
    outerLocal = [
      [0, 0],
      [floor.gridW, 0],
      [floor.gridW, floor.gridH],
      [0, floor.gridH],
    ];
  }

  const outerSite = outerLocal.map(([x, y]) => place(x, y));
  if (outerSite.length < 3) return;

  const faces = collectSideFaces(outerSite, elev - SLAB_THICKNESS, elev, bounds);
  appendSidePaths(parent, faces, fill);

  const outerProj = outerSite.map(([sx, sz]): [number, number] => {
    const p = project(sx, elev, sz, bounds);
    return [p[0], p[1]];
  });

  let d = loopPath(outerProj);
  const attrs: Record<string, string> = {
    d,
    fill,
    stroke: edge,
    'stroke-width': '0.75',
    'vector-effect': 'non-scaling-stroke',
  };

  if (holeLocal && holeLocal.length >= 3) {
    const holeSite = holeLocal.map(([x, y]) => place(x, y));
    const holeProj = holeSite.map(([sx, sz]): [number, number] => {
      const p = project(sx, elev, sz, bounds);
      return [p[0], p[1]];
    });
    d += loopPath(holeProj);
    attrs.d = d;
    attrs['fill-rule'] = 'evenodd';
  }

  parent.append(svgEl('path', attrs));
}
