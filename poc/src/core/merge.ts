import polygonClipping, { type Polygon, type Ring } from 'polygon-clipping';
import { polygonArea, rawHoles, rawOutline, type Pt } from './blockShape.ts';
import { hasDetails, type Block, type BlockType, type MapData } from './types.ts';

/** Block types that can be merged into a single shape. */
export const MERGEABLE_TYPES: BlockType[] = ['room', 'walkway', 'obstacle'];

/** Result of merging two or more blocks on the same floor. */
export type MergeResult =
  | { ok: true; block: Block; removedIds: string[]; lostDetails: string[] }
  | { ok: false; reason: string };

const roundTo = (v: number, scale: number) => Math.round(v * scale) / scale || 0;
const round9 = (v: number) => roundTo(v, 1e9);
const round6 = (v: number) => roundTo(v, 1e6);
const clamp01 = (v: number) => Math.min(1, Math.max(0, round6(v)));

function toRing(pts: Pt[]): Ring {
  return pts.map(([x, y]) => [round9(x), round9(y)]);
}

function openRing(ring: Ring): Pt[] {
  const pts = ring.map(([x, y]): Pt => [round6(x), round6(y)]);
  if (pts.length > 1) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-6) pts.pop();
  }
  return pts;
}

function isAxisAlignedRect(outer: Pt[], x0: number, y0: number, x1: number, y1: number): boolean {
  if (outer.length !== 4) return false;
  const eps = 1e-6;
  const onEdge = (v: number, a: number, b: number) => Math.abs(v - a) <= eps || Math.abs(v - b) <= eps;
  if (!outer.every(([x, y]) => onEdge(x, x0, x1) && onEdge(y, y0, y1))) return false;
  const corners = new Set(
    outer.map(([x, y]) => `${Math.abs(x - x0) <= eps ? 0 : 1},${Math.abs(y - y0) <= eps ? 0 : 1}`),
  );
  return corners.size === 4;
}

/**
 * Merges the given blocks into a single block keeping `ids[0]`'s id and metadata.
 * Does not mutate `map`. Returns `{ ok: false, reason }` when the selection cannot be merged.
 */
export function mergeBlocks(map: MapData, ids: string[]): MergeResult {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length < 2) return { ok: false, reason: 'Select two or more blocks.' };

  const byId = new Map(map.blocks.map((b) => [b.id, b]));
  const blocks: Block[] = [];
  for (const id of uniqueIds) {
    const b = byId.get(id);
    if (!b) return { ok: false, reason: 'Select two or more blocks.' };
    blocks.push(b);
  }

  if (blocks.some((b) => !MERGEABLE_TYPES.includes(b.type))) {
    return { ok: false, reason: 'Only rooms, walkways and obstacles can be merged.' };
  }
  const first = blocks[0];
  if (blocks.some((b) => b.type !== first.type)) {
    return { ok: false, reason: 'Pick blocks of one type.' };
  }
  if (blocks.some((b) => b.floorId !== first.floorId)) {
    return { ok: false, reason: 'Pick blocks on one floor.' };
  }

  const polys: Polygon[] = blocks.map((b) => [toRing(rawOutline(b)), ...rawHoles(b).map(toRing)]);
  const unioned = polygonClipping.union(polys[0], ...polys.slice(1));
  if (unioned.length !== 1) {
    return { ok: false, reason: "These blocks don't touch." };
  }

  const [outerRaw, ...holesRaw] = unioned[0];
  const outer = openRing(outerRaw);
  const holes = holesRaw.map(openRing).filter((h) => h.length >= 3);

  // Match traceMask orientation: outer > 0, holes < 0.
  if (polygonArea(outer) < 0) outer.reverse();
  for (const hole of holes) {
    if (polygonArea(hole) > 0) hole.reverse();
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of outer) {
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }

  const x = Math.max(0, Math.floor(round6(minX)));
  const y = Math.max(0, Math.floor(round6(minY)));
  const w = Math.max(1, Math.ceil(round6(maxX)) - x);
  const h = Math.max(1, Math.ceil(round6(maxY)) - y);

  const block: Block = { ...first, x, y, w, h };
  delete block.rotation;
  delete block.turn;
  delete block.radius;
  delete block.door;

  const toFrac = ([px, py]: Pt): Pt => [clamp01((px - x) / w), clamp01((py - y) / h)];
  if (holes.length === 0 && isAxisAlignedRect(outer, x, y, x + w, y + h)) {
    delete block.shape;
    delete block.points;
    delete block.holes;
  } else {
    block.shape = 'custom';
    block.points = outer.map(toFrac);
    if (holes.length) {
      block.holes = holes.map((ring) => ring.map(toFrac));
    } else {
      delete block.holes;
    }
  }

  const others = blocks.slice(1);
  const removedIds = others.map((b) => b.id);
  const lostDetails = others
    .filter((b) => hasDetails(b) || !!b.categoryId)
    .map((b) => b.label.trim() || `Unnamed ${b.type}`);

  return { ok: true, block, removedIds, lostDetails };
}
