import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Category, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { findProblems } from '../src/core/checks.ts';
import { mergeBlocks } from '../src/core/merge.ts';
import { applyTidyPlan, planTidyFloor } from '../src/core/walkways.ts';

/**
 * "Demo Copperleaf Studios" (plan 08): a single-floor arts centre where every non-rectangular
 * room, walkway and planter is built with `mergeBlocks` before Tidy runs. Everything is made up.
 *
 * Ground floor (48 × 32, usable interior x = 1..47, y = 1..31 inside the 1-cell bare border):
 *   - Long Gallery    [1, 13) × [1, 11)   L-shaped walled room (12×4 + 4×6 leg); flanked by the
 *                                         floor edge, Frame Shop (east) and Clay Studio (south) so
 *                                         walkways touch only its inner corner.
 *   - Print Workshop  [22, 34) × [1, 9)   T-shaped walled room (12×4 bar + 4×4 stem), door at the
 *                                         foot of the stem.
 *   - Twin Dome Café  [29, 39) × [17, 23) Figure-8 room from two 6×6 ovals overlapping by 2 cells.
 *   - Courtyard Garden [14, 24) × [18, 28) Ring of four room rects around a 4×4 hole holding the Lily pond.
 *   - Ticket Desk     [2, 9) × [21, 26)   Plain rect merged with a rect turned 30°.
 *   - Gallery path    [5, 19) × [5, 17)   Merged L-shaped named walkway in Long Gallery's corner.
 *   - Fern bed        [22, 28) × [12, 16) Merged L-shaped planter obstacle.
 *   - Ordinary rooms: Frame Shop (13, 1, 6×4), Clay Studio (1, 11, 4×6), Reading Room (38, 1, 9×6),
 *                     Supply Shop (42, 11, 5×5) and Toilets (41, 26, 6×5).
 *   - Screen:         Studios map at (8, 28).
 */

const GROUND_W = 48;
const GROUND_H = 32;

const CATEGORY_LIST = [
  { name: 'Galleries', color: '#7c8db5' },
  { name: 'Studios', color: '#c97b63' },
  { name: 'Food & Drink', color: '#d49a52' },
  { name: 'Shops', color: '#8f7fd6' },
  { name: 'Restrooms', color: '#4fb3a9' },
];

export function demoCopperleafStudios(): MapData {
  const cats: Category[] = CATEGORY_LIST.map((c) => ({ ...c, id: randomUUID() }));
  const cat = (name: string) => cats.find((c) => c.name === name)!.id;

  const ground: Floor = { id: randomUUID(), name: 'Ground', level: 0, gridW: GROUND_W, gridH: GROUND_H, visible: true };
  const map: MapData = {
    id: randomUUID(),
    name: 'Demo Copperleaf Studios',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4, categories: cats },
    floors: [ground],
    blocks: [],
  };

  const add = (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = {
      id: randomUUID(),
      floorId: floor.id,
      type,
      x,
      y,
      w,
      h,
      ...TYPE_DEFAULTS[type],
      linkId: null,
      direction: 'both',
      ...extra,
    };
    map.blocks.push(b);
    return b;
  };

  const room = (
    floor: Floor, x: number, y: number, w: number, h: number,
    label: string, color: string, height = 3.2, description?: string, extra: Partial<Block> = {},
  ) => add(floor, 'room', x, y, w, h, {
    label,
    color,
    height,
    ...(description ? { description } : {}),
    ...extra,
  });

  const merge = (ids: string[]) => {
    const res = mergeBlocks(map, ids);
    if (!res.ok) throw new Error(`Demo Copperleaf Studios merge failed: ${res.reason}`);
    const removed = new Set(res.removedIds);
    const idx = map.blocks.findIndex((b) => b.id === res.block.id);
    if (idx !== -1) map.blocks[idx] = res.block;
    else map.blocks.push(res.block);
    map.blocks = map.blocks.filter((b) => !removed.has(b.id));
    return res.block;
  };

  // ── Walkways: merged L-shaped Gallery path plus connecting plain corridors (Tidy fills the rest).
  const gpTop = add(ground, 'walkway', 5, 5, 14, 3, { label: 'Gallery path', color: '#dfd6c3' });
  const gpLeg = add(ground, 'walkway', 5, 8, 3, 9, { color: '#dfd6c3' });
  merge([gpTop.id, gpLeg.id]);

  add(ground, 'walkway', 19, 5, 3, 7, { label: '' });
  add(ground, 'walkway', 22, 9, 17, 3, { label: '' });
  add(ground, 'walkway', 34, 7, 5, 2, { label: '' });
  add(ground, 'walkway', 9, 8, 4, 20, { label: '' });
  add(ground, 'walkway', 13, 16, 16, 2, { label: '' });
  add(ground, 'walkway', 24, 18, 5, 10, { label: '' });
  add(ground, 'walkway', 39, 7, 2, 21, { label: '' });
  add(ground, 'walkway', 41, 11, 1, 5, { label: '' });
  add(ground, 'walkway', 2, 28, 39, 3, { label: '' });

  // Entrance screen on the south promenade.
  add(ground, 'kiosk', 8, 28, 1, 1, { label: 'Studios map' });

  // ── Long Gallery: L-shaped walled room touched by walkways only along its inner corner.
  const lgBar = room(
    ground, 1, 1, 12, 4,
    'Long Gallery', '#7c8db5', 3.4,
    'Rotating painting and sculpture exhibitions along the north wing.',
    { walls: true, categoryId: cat('Galleries') },
  );
  const lgLeg = room(ground, 1, 5, 4, 6, '', '#7c8db5', 3.4);
  merge([lgBar.id, lgLeg.id]);

  // ── Print Workshop: T-shaped walled room; door lands at the foot of the stem.
  const pwBar = room(
    ground, 22, 1, 12, 4,
    'Print Workshop', '#c97b63', 3.4,
    'Etching presses, silkscreen tables and ink-drying racks.',
    { walls: true, categoryId: cat('Studios') },
  );
  const pwStem = room(ground, 26, 5, 4, 4, '', '#c97b63', 3.4);
  merge([pwBar.id, pwStem.id]);

  // ── Twin Dome Café: figure-8 room from two overlapping 6×6 ovals (no walls).
  const tdWest = room(
    ground, 29, 17, 6, 6,
    'Twin Dome Café', '#d49a52', 3.0,
    'Espresso bar serving warm pastries and loose-leaf teas beneath twin domes.',
    { shape: 'oval', categoryId: cat('Food & Drink') },
  );
  const tdEast = room(ground, 33, 17, 6, 6, '', '#d49a52', 3.0, undefined, { shape: 'oval' });
  merge([tdWest.id, tdEast.id]);

  // ── Courtyard Garden: ring of four room rects around a 4×4 open centre hole.
  const cgTop = room(
    ground, 14, 18, 10, 3,
    'Courtyard Garden', '#6f9e7d', 0.8,
    'Open-air cloister benches wrapped around a quiet planted square.',
    { categoryId: cat('Galleries') },
  );
  const cgBot = room(ground, 14, 25, 10, 3, '', '#6f9e7d', 0.8);
  const cgLeft = room(ground, 14, 21, 3, 4, '', '#6f9e7d', 0.8);
  const cgRight = room(ground, 21, 21, 3, 4, '', '#6f9e7d', 0.8);
  merge([cgTop.id, cgBot.id, cgLeft.id, cgRight.id]);
  // The open centre holds a pond, so Tidy doesn't fill it with a walkway nobody can reach.
  add(ground, 'obstacle', 17, 21, 4, 4, { label: 'Lily pond', color: '#6fa8c9', height: 0.3, shape: 'oval' });

  // ── Ticket Desk: plain rect merged with a rect turned 30°.
  const tdBase = room(
    ground, 2, 22, 4, 3,
    'Ticket Desk', '#c9a46a', 1.4,
    'Timed gallery entry, workshop bookings and printed floor guides.',
    { categoryId: cat('Shops') },
  );
  const tdTurned = room(ground, 4, 22, 4, 3, '', '#c9a46a', 1.4, undefined, { rotation: 30 });
  merge([tdBase.id, tdTurned.id]);

  // ── Fern bed: merged L-shaped planter obstacle.
  const fbBar = add(ground, 'obstacle', 22, 12, 6, 2, {
    label: 'Fern bed',
    color: '#4f7d58',
    height: 0.6,
    description: 'Raised cedar planter with shade ferns and creeping thyme.',
  });
  const fbLeg = add(ground, 'obstacle', 26, 14, 2, 2, { color: '#4f7d58', height: 0.6 });
  merge([fbBar.id, fbLeg.id]);

  // ── Ordinary rectangular rooms.
  room(
    ground, 13, 1, 6, 4,
    'Frame Shop', '#8f7fd6', 3.2,
    'Custom hardwood moulding, museum glass and print mounting.',
    { categoryId: cat('Shops') },
  );
  room(
    ground, 1, 11, 4, 6,
    'Clay Studio', '#b86d7d', 3.2,
    'Throwing wheels, glaze buckets and shared electric kilns.',
    { categoryId: cat('Studios') },
  );
  room(
    ground, 38, 1, 9, 6,
    'Reading Room', '#5e8fb5', 3.2,
    'Art monographs, zines and sunlit study tables.',
    { categoryId: cat('Galleries') },
  );
  room(
    ground, 42, 11, 5, 5,
    'Supply Shop', '#a8845a', 3.0,
    'Brushes, cotton rag paper, pigments and sketchbooks.',
    { categoryId: cat('Shops') },
  );
  room(
    ground, 41, 26, 6, 5,
    'Toilets', '#4fb3a9', 3.0,
    'Step-free washrooms and bottle-refill station.',
    { categoryId: cat('Restrooms') },
  );

  // Tidy every floor after merging, as the editor's Tidy walkways does.
  for (const f of map.floors) {
    applyTidyPlan(map, planTidyFloor(f, map.blocks.filter((b) => b.floorId === f.id), map));
  }

  const problems = findProblems(map);
  if (problems.length) {
    throw new Error(`Demo Copperleaf Studios has problems: ${problems.map((p) => p.text).join('; ')}`);
  }

  return map;
}
