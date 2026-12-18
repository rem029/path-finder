/**
 * Pure placement fit check for the editor (plan 06, step 1):
 * decides whether a block fits on its floor without sticking out or overlapping another block.
 * No DOM, no three.js, no store.
 */
import type { Block, Floor, MapData } from './types.ts';
import { isPoint, TYPE_DEFAULTS } from './types.ts';
import { blockCellBounds, blockCellTest, fitsFloor, trimsTo } from './blockShape.ts';
import { cellTouchesFloor, floorContains } from './shape.ts';

export interface GridCell {
  x: number;
  y: number;
}

export type FitResult =
  | { ok: true }
  | { ok: false; reason: 'outside' | 'overlap'; cells: GridCell[]; withId?: string };

/** Integer cell bounds of `b` (point blocks do not rotate). */
function boundsOf(b: Block) {
  return isPoint(b.type)
    ? { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h }
    : blockCellBounds(b);
}

/** Cells covered by `b`: centre inside the outline, or the box itself for point blocks. */
function coveredCells(b: Block, floor: Floor | null): GridCell[] {
  const cells: GridCell[] = [];
  if (isPoint(b.type)) {
    for (let y = b.y; y < b.y + b.h; y++)
      for (let x = b.x; x < b.x + b.w; x++) cells.push({ x, y });
    return cells;
  }
  const { x0, y0, x1, y1 } = blockCellBounds(b);
  const test = blockCellTest(b, floor);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) if (test(x, y)) cells.push({ x, y });
  return cells;
}

const inGrid = (floor: Floor, x: number, y: number) =>
  x >= 0 && y >= 0 && x < floor.gridW && y < floor.gridH;

/**
 * True when cell `(x, y)` is on `floor` for `b`:
 * - Always requires the cell to lie inside the floor grid `0..gridW × 0..gridH`.
 * - For walkways trimmed to a shaped floor (`trimsTo`), any cell touching the floor outline
 *   (`cellTouchesFloor`) counts: the renderer and route grid clip walkways smoothly at the curve,
 *   and Tidy walkways fills out to those cells so curved edges leave no bare slivers.
 * - For every other block, the cell centre must be inside the floor outline (`floorContains`).
 */
function cellOnFloor(floor: Floor, b: Block, x: number, y: number): boolean {
  if (!inGrid(floor, x, y)) return false;
  if (b.type === 'walkway' && trimsTo(b, floor)) return cellTouchesFloor(floor, x, y);
  return floorContains(floor, x + 0.5, y + 0.5);
}

/**
 * Whether two blocks on the same floor may share a covered cell:
 * - Walkways may overlap anything, and anything may overlap a walkway (Tidy trims walkways later).
 * - Points (screens, markers) may stand on walkways only; overlapping a non-walkway or another
 *   point is rejected.
 * - Rooms, obstacles, walls, stairs, escalators, elevators and doorways may not overlap each other.
 *   Doorways snap onto the floor outline (`floor.walls`) or sit on walkways and never share cells
 *   with rooms or `wall` blocks (a `wall` block would erase the doorway in the route grid).
 * - Touching edge to edge never shares a cell and is always allowed.
 */
function mayOverlap(a: Block, b: Block): boolean {
  return a.type === 'walkway' || b.type === 'walkway';
}

/**
 * Whether `block` fits on its floor where it is: every cell it covers is on the floor, and none is
 * covered by another block it may not overlap. `ignoreIds` = blocks to skip (e.g. the block itself
 * while moving, or the other members of a group being moved together).
 */
export function checkFit(map: MapData, block: Block, ignoreIds?: ReadonlySet<string>): FitResult {
  const floor = map.floors.find((f) => f.id === block.floorId);
  if (!floor) return { ok: false, reason: 'outside', cells: [] };

  let cells: GridCell[];
  if (!isPoint(block.type) && fitsFloor(block, floor)) {
    // Trimmed blocks on shaped floors have outside vertices pulled onto the curve by `blockOutline`,
    // so check raw cells against the grid first and reject blocks trimmed down to zero cell centres.
    const rawCells = coveredCells(block, null);
    const offGrid = rawCells.filter((c) => !inGrid(floor, c.x, c.y));
    if (offGrid.length) return { ok: false, reason: 'outside', cells: offGrid };

    cells = coveredCells(block, floor);
    if (!cells.length) {
      return {
        ok: false,
        reason: 'outside',
        cells: rawCells.length ? rawCells : [{ x: block.x, y: block.y }],
      };
    }
  } else {
    cells = coveredCells(block, floor);
  }

  const outside = cells.filter((c) => !cellOnFloor(floor, block, c.x, c.y));
  if (outside.length) return { ok: false, reason: 'outside', cells: outside };

  if (!cells.length || block.type === 'walkway') return { ok: true };

  const bounds = boundsOf(block);
  const key = (x: number, y: number) => y * floor.gridW + x;
  const occupied = new Map<number, string>();

  for (const other of map.blocks) {
    if (other.floorId !== block.floorId) continue;
    if (other === block || (block.id && other.id === block.id)) continue;
    if (ignoreIds?.has(other.id)) continue;
    if (mayOverlap(block, other)) continue;

    const ob = boundsOf(other);
    if (ob.x1 <= bounds.x0 || ob.x0 >= bounds.x1 || ob.y1 <= bounds.y0 || ob.y0 >= bounds.y1) continue;

    for (const c of coveredCells(other, floor)) {
      if (!inGrid(floor, c.x, c.y)) continue;
      const k = key(c.x, c.y);
      if (!occupied.has(k)) occupied.set(k, other.id);
    }
  }

  const bad: GridCell[] = [];
  let withId: string | undefined;
  for (const c of cells) {
    const hit = occupied.get(key(c.x, c.y));
    if (hit !== undefined) {
      bad.push(c);
      if (withId === undefined) withId = hit;
    }
  }

  if (bad.length) return { ok: false, reason: 'overlap', cells: bad, withId };
  return { ok: true };
}

/** Short plain text for a failed fit, for a tooltip: "Sticks out of the floor" / "Overlaps Kitchen". */
export function fitMessage(map: MapData, r: FitResult): string {
  if (r.ok) return '';
  if (r.reason === 'outside') return 'Sticks out of the floor';
  const other = r.withId ? map.blocks.find((b) => b.id === r.withId) : undefined;
  const name = other ? (other.label.trim() || TYPE_DEFAULTS[other.type].label) : 'another block';
  return `Overlaps ${name}`;
}
