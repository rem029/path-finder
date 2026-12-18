import type { Block, Building, Floor, MapData } from './types.ts';
import { blockCellBounds, normalizeRotation } from './blockShape.ts';

/** Where a floor sits on the site: building position & clockwise rotation in degrees (0 on site) and base elevation in metres. */
export interface FloorPlacement {
  x: number;
  y: number;
  rotation: number;
  elevation: number;
}

/** Axis-aligned footprint of a floor on the site, in site cells. */
export interface WorldRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Building's clockwise rotation in degrees in (−180, 180]; reads `turn × 90` on old maps without `rotation`. */
export function buildingRotation(b: Building): number {
  return b.rotation !== undefined ? normalizeRotation(b.rotation) : normalizeRotation((b.turn ?? 0) * 90);
}

/**
 * Layout floor (a floor with no building) this building stands on, for the editor tree.
 * Uses `b.standsOn` when it names a layout floor, else the layout floor at `b.elevation`
 * (within 0.01 m), else the lowest layout floor.
 */
export function buildingLayout(map: MapData, b: Building): Floor | undefined {
  const layouts = floorsIn(map, null);
  if (!layouts.length) return undefined;
  if (b.standsOn) {
    const named = layouts.find((f) => f.id === b.standsOn);
    if (named) return named;
  }
  const elev = b.elevation ?? 0;
  return layouts.find((f) => Math.abs(floorElevation(map, f) - elev) <= 0.01) ?? layouts[0];
}

/** Snaps near-exact 0 / ±1 trig values so quarter turns stay exact integers without float noise. */
const snapTrig = (v: number) =>
  Math.abs(v) < 1e-9 ? 0 : Math.abs(v - 1) < 1e-9 ? 1 : Math.abs(v + 1) < 1e-9 ? -1 : v;

export function rotTrig(deg: number): { cos: number; sin: number } {
  const rad = (deg * Math.PI) / 180;
  return { cos: snapTrig(Math.cos(rad)), sin: snapTrig(Math.sin(rad)) };
}

/** Min x/y of the [0, w] × [0, h] box after rotating its 4 corners clockwise by `deg` degrees. */
function rotatedBoxMin(w: number, h: number, deg: number): { minX: number; minY: number; cos: number; sin: number } {
  const { cos, sin } = rotTrig(deg);
  const c0x = 0, c0y = 0;
  const c1x = w * cos, c1y = w * sin;
  const c2x = w * cos - h * sin, c2y = w * sin + h * cos;
  const c3x = -h * sin, c3y = h * cos;
  return {
    minX: Math.min(c0x, c1x, c2x, c3x) + 0,
    minY: Math.min(c0y, c1y, c2y, c3y) + 0,
    cos,
    sin,
  };
}

/** Storey height of a floor in metres: its own height when set, else the map default. */
export function storeyHeight(map: MapData, floor: Floor): number {
  return floor.height ?? map.settings.floorHeight;
}

/** The building a floor sits in, or undefined when the floor is on the site (or names an unknown building). */
export function buildingOf(map: MapData, floor: Floor): Building | undefined {
  if (!floor.buildingId || !map.buildings?.length) return undefined;
  return map.buildings.find((b) => b.id === floor.buildingId);
}

/** Floor display name: `"<building> · <floor>"` inside a building, or the floor's own name on the site. */
export function floorTitle(map: MapData, floor: Floor): string {
  const b = buildingOf(map, floor);
  return b ? `${b.name} · ${floor.name}` : floor.name;
}

/**
 * Floors belonging to one container, sorted bottom → top by level.
 * `buildingId = null` returns site floors (buildingId absent, null, or unknown).
 */
export function floorsIn(map: MapData, buildingId: string | null): Floor[] {
  return map.floors
    .filter((f) => (buildingOf(map, f)?.id ?? null) === buildingId)
    .sort((a, b) => a.level - b.level);
}

/**
 * Base elevation of a floor in metres: its building's ground elevation (0 on the site) plus the
 * stacked storey heights between level 0 and its own level, among floors of the same container.
 * A missing level counts as `settings.floorHeight`; when two floors share a level, the first wins.
 */
export function floorElevation(map: MapData, floor: Floor): number {
  const b = buildingOf(map, floor);
  const siblings = floorsIn(map, b?.id ?? null);
  const heightByLevel = new Map<number, number>();
  for (const f of siblings) {
    if (!heightByLevel.has(f.level)) heightByLevel.set(f.level, storeyHeight(map, f));
  }
  const heightOf = (lv: number) => heightByLevel.get(lv) ?? map.settings.floorHeight;

  let offset = 0;
  if (floor.level >= 0) {
    for (let lv = 0; lv < floor.level; lv++) offset += heightOf(lv);
  } else {
    for (let lv = floor.level; lv < 0; lv++) offset -= heightOf(lv);
  }
  return (b?.elevation ?? 0) + offset;
}

/** Site placement of a floor: (x, y, rotation) from its building (0 on the site) and base elevation. */
export function floorPlacement(map: MapData, floor: Floor): FloorPlacement {
  const elevation = floorElevation(map, floor);
  const b = buildingOf(map, floor);
  if (!b) return { x: 0, y: 0, rotation: 0, elevation };
  const rotation = buildingRotation(b);
  const { w, h } = buildingSize(map, b.id);
  // The building's w × h box turns so its axis-aligned top-left stays at (b.x, b.y).
  const { minX, minY } = rotatedBoxMin(w, h, rotation);
  return { x: b.x - minX + 0, y: b.y - minY + 0, rotation, elevation };
}

/**
 * A building's size before turning, in cells: its largest floor's width and depth. Turned, its
 * footprint keeps its top-left corner at the building's x, y.
 */
export function buildingSize(map: MapData, buildingId: string): { w: number; h: number } {
  const floors = floorsIn(map, buildingId);
  return { w: Math.max(1, ...floors.map((f) => f.gridW)), h: Math.max(1, ...floors.map((f) => f.gridH)) };
}

/**
 * Axis-aligned footprint of a floor on the site: the bounds of its 4 corners after `toSite`
 * (plan axes: +x right, +y down).
 */
export function floorWorldRect(map: MapData, floor: Floor): WorldRect {
  const w = floor.gridW;
  const h = floor.gridH;
  const corners = [
    toSite(map, floor, 0, 0),
    toSite(map, floor, w, 0),
    toSite(map, floor, w, h),
    toSite(map, floor, 0, h),
  ];
  return {
    x0: Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x) + 0,
    y0: Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y) + 0,
    x1: Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x) + 0,
    y1: Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y) + 0,
  };
}

/**
 * Turns floor-cell coordinates into site-cell coordinates using the floor's placement (clockwise
 * rotation about the placement origin, matching `floorWorldRect`). Works for fractional coordinates.
 */
export function toSite(map: MapData, floor: Floor, x: number, y: number): { x: number; y: number } {
  const { x: px, y: py, rotation } = floorPlacement(map, floor);
  const { cos, sin } = rotTrig(rotation);
  return {
    x: px + x * cos - y * sin + 0,
    y: py + x * sin + y * cos + 0,
  };
}

/** Exact inverse of `toSite`: turns site-cell coordinates into floor-cell coordinates. */
export function fromSite(map: MapData, floor: Floor, sx: number, sy: number): { x: number; y: number } {
  const { x: px, y: py, rotation } = floorPlacement(map, floor);
  const { cos, sin } = rotTrig(rotation);
  const dx = sx - px;
  const dy = sy - py;
  return {
    x: dx * cos + dy * sin + 0,
    y: -dx * sin + dy * cos + 0,
  };
}

/** Axis-aligned footprint of a block's box on the site, in site cells. */
export function blockSiteRect(map: MapData, floor: Floor, b: Pick<Block, 'x' | 'y' | 'w' | 'h' | 'rotation'>): WorldRect {
  const { x0, y0, x1, y1 } = blockCellBounds(b);
  const corners = [
    toSite(map, floor, x0, y0),
    toSite(map, floor, x1, y0),
    toSite(map, floor, x1, y1),
    toSite(map, floor, x0, y1),
  ];
  return {
    x0: Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x) + 0,
    y0: Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y) + 0,
    x1: Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x) + 0,
    y1: Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y) + 0,
  };
}

/** True when the site point (sx, sy) falls inside the floor's rotated grid rectangle [0, gridW] × [0, gridH]. */
export function floorCoversSitePoint(map: MapData, floor: Floor, sx: number, sy: number): boolean {
  const p = fromSite(map, floor, sx, sy);
  return p.x >= 0 && p.x <= floor.gridW && p.y >= 0 && p.y <= floor.gridH;
}

/** Site point of a building's box centre (w/2, h/2). */
export function buildingCentre(map: MapData, b: Building): { x: number; y: number } {
  const { w, h } = buildingSize(map, b.id);
  const { minX, minY, cos, sin } = rotatedBoxMin(w, h, buildingRotation(b));
  const px = b.x - minX;
  const py = b.y - minY;
  const cx = w / 2, cy = h / 2;
  return {
    x: px + cx * cos - cy * sin + 0,
    y: py + cx * sin + cy * cos + 0,
  };
}

/**
 * Integer building x, y (clamped to −2000..2000) that places the box centre at `centre` with the new rotation.
 * A half-cell tie rounds up when the turned footprint is on its side and down otherwise, so turning by 90°
 * four times brings the building back to where it started instead of drifting.
 */
export function placeAroundCentre(
  map: MapData,
  b: Building,
  rotation: number,
  centre: { x: number; y: number },
): { x: number; y: number } {
  const { w, h } = buildingSize(map, b.id);
  const { minX, minY, cos, sin } = rotatedBoxMin(w, h, normalizeRotation(rotation));
  const cx = w / 2, cy = h / 2;
  const rawX = centre.x + minX - (cx * cos - cy * sin);
  const rawY = centre.y + minY - (cx * sin + cy * cos);
  const onSide = Math.abs(sin) > Math.abs(cos);
  const round = (v: number) => (Math.abs(v - Math.floor(v) - 0.5) < 1e-6 ? (onSide ? Math.ceil(v) : Math.floor(v)) : Math.round(v));
  const clamp = (v: number) => Math.max(-2000, Math.min(2000, round(v))) || 0;
  return { x: clamp(rawX), y: clamp(rawY) };
}
