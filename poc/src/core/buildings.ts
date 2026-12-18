import type { Block, Building, Floor, MapData } from './types.ts';
import { blockCellBounds } from './blockShape.ts';

/** Where a floor sits on the site: building position & quarter turns (0 on site) and base elevation in metres. */
export interface FloorPlacement {
  x: number;
  y: number;
  turn: number;
  elevation: number;
}

/** Axis-aligned footprint of a floor on the site, in site cells. */
export interface WorldRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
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

/** Site placement of a floor: (x, y, turn) from its building (0 on the site) and base elevation. */
export function floorPlacement(map: MapData, floor: Floor): FloorPlacement {
  const elevation = floorElevation(map, floor);
  const b = buildingOf(map, floor);
  if (!b) return { x: 0, y: 0, turn: 0, elevation };
  const turn = (((b.turn ?? 0) % 4) + 4) % 4;
  const { w, h } = buildingSize(map, b.id);
  // The building's w × h box turns in place: this is where the floor's (0, 0) corner ends up.
  const corner = [[0, 0], [h, 0], [w, h], [0, w]][turn];
  return { x: b.x + corner[0], y: b.y + corner[1], turn, elevation };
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
 * Axis-aligned footprint of a floor on the site: its (0, 0) corner at the placement's x, y, turned
 * clockwise by quarter turns about that corner (plan axes: +x right, +y down).
 */
export function floorWorldRect(map: MapData, floor: Floor): WorldRect {
  const { x, y, turn } = floorPlacement(map, floor);
  const w = floor.gridW;
  const h = floor.gridH;
  const t = ((turn % 4) + 4) % 4;
  if (t === 1) return { x0: x - h, y0: y, x1: x, y1: y + w };
  if (t === 2) return { x0: x - w, y0: y - h, x1: x, y1: y };
  if (t === 3) return { x0: x, y0: y - w, x1: x + h, y1: y };
  return { x0: x, y0: y, x1: x + w, y1: y + h };
}

/**
 * Turns floor-cell coordinates into site-cell coordinates using the floor's placement (quarter turns
 * clockwise about the placement corner, matching `floorWorldRect`). Works for fractional coordinates.
 */
export function toSite(map: MapData, floor: Floor, x: number, y: number): { x: number; y: number } {
  const { x: px, y: py, turn } = floorPlacement(map, floor);
  const t = ((turn % 4) + 4) % 4;
  if (t === 1) return { x: px - y + 0, y: py + x + 0 };
  if (t === 2) return { x: px - x + 0, y: py - y + 0 };
  if (t === 3) return { x: px + y + 0, y: py - x + 0 };
  return { x: px + x + 0, y: py + y + 0 };
}

/** Exact inverse of `toSite`: turns site-cell coordinates into floor-cell coordinates. */
export function fromSite(map: MapData, floor: Floor, sx: number, sy: number): { x: number; y: number } {
  const { x: px, y: py, turn } = floorPlacement(map, floor);
  const dx = sx - px;
  const dy = sy - py;
  const t = ((turn % 4) + 4) % 4;
  if (t === 1) return { x: dy + 0, y: -dx + 0 };
  if (t === 2) return { x: -dx + 0, y: -dy + 0 };
  if (t === 3) return { x: -dy + 0, y: dx + 0 };
  return { x: dx + 0, y: dy + 0 };
}

/** Axis-aligned footprint of a block's box on the site, in site cells. */
export function blockSiteRect(map: MapData, floor: Floor, b: Pick<Block, 'x' | 'y' | 'w' | 'h' | 'rotation'>): WorldRect {
  const { x0, y0, x1, y1 } = blockCellBounds(b);
  const a = toSite(map, floor, x0, y0);
  const c = toSite(map, floor, x1, y1);
  return {
    x0: Math.min(a.x, c.x),
    y0: Math.min(a.y, c.y),
    x1: Math.max(a.x, c.x),
    y1: Math.max(a.y, c.y),
  };
}
