import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { cellTouchesFloor } from '../src/core/shape.ts';
import { blockCellBounds, blockCellFull } from '../src/core/blockShape.ts';
import { maskToRects } from '../src/core/rects.ts';

/**
 * "Demo build helpers" (plan 04): a market arcade left half-finished on purpose, to try Tidy walkways
 * and the Show menu right away.
 *   - Bare floor: the walkway in front of two north shops was never drawn (they can't be reached),
 *     a few single cells between south shops, and the rounded corners of the floor.
 *   - Walkway under blocks: two kiosks and the stairs were drawn on top of the named "Lantern Arcade"
 *     walkway. Tidy trims it around them; the pieces keep its name and description.
 * Layout only; every name is made up.
 */
const W = 46, H = 26;

export function demoBuildHelpers(): MapData {
  const shape = { kind: 'rect' as const, cx: W / 2, cy: H / 2, w: W, h: H, rotation: 0, radius: 5, holeW: 0, holeH: 0, holeX: 0, holeY: 0 };
  const floors: Floor[] = [
    { id: randomUUID(), name: 'G · Arcade', level: 0, gridW: W, gridH: H, visible: true, shape },
    { id: randomUUID(), name: '1F · Gallery', level: 1, gridW: W, gridH: H, visible: true, shape },
  ];
  const [g, f1] = floors;
  const blocks: Block[] = [];
  const add = (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = { id: randomUUID(), floorId: floor.id, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra };
    blocks.push(b);
    return b;
  };
  const colors = ['#c98b6b', '#6c8ebf', '#8fae6f', '#bf6c7a', '#d1a54a', '#9a7fbf', '#5fa8a0'];
  const shop = (floor: Floor, label: string, x: number, y: number, w: number, h: number, i: number) =>
    add(floor, 'room', x, y, w, h, { label, color: colors[i % colors.length], height: 3.5 });

  // ── G: the Lantern Arcade runs east–west through the middle (a named walkway with details).
  add(g, 'walkway', 3, 10, 40, 5, {
    label: 'Lantern Arcade', description: 'The covered street through the market, lit by paper lanterns.',
  });
  // North shops, with a walkway strip in front of them… except in front of Tin Lantern and Copper Kettle.
  ['Paper Moon', 'Tin Lantern', 'Copper Kettle', 'Fig & Olive', 'Blue Loom', 'Salt House'].forEach((n, i) => shop(g, n, 5 + i * 6, 1, 6, 5, i));
  add(g, 'walkway', 3, 6, 8, 4);
  add(g, 'walkway', 23, 6, 20, 4);
  // South shops, with 1-cell bare slivers left between some of them.
  ['Amber Spice', 'Quill & Ink', 'Green Basket', 'Clay Works', 'Sweet Corner'].forEach((n, i) => shop(g, n, 5 + i * 7, 19, 6, 5, i + 2));
  add(g, 'walkway', 3, 15, 40, 4);
  add(g, 'walkway', 3, 19, 2, 4);
  add(g, 'walkway', 11, 19, 1, 3);
  add(g, 'walkway', 25, 19, 1, 3);
  // Drawn on top of the arcade walkway: two kiosks and the stairs.
  shop(g, 'Tea Cart', 14, 11, 3, 2, 4);
  shop(g, 'Flower Stall', 30, 12, 3, 2, 3);
  const stairs = randomUUID();
  add(g, 'stairs', 40, 11, 3, 3, { label: 'Arcade stairs', linkId: stairs });
  add(g, 'kiosk', 4, 12, 1, 1, { label: 'G-1' });

  // ── 1F: a small gallery, already tidy, to compare.
  add(f1, 'stairs', 40, 11, 3, 3, { label: 'Arcade stairs', linkId: stairs });
  add(f1, 'walkway', 8, 10, 32, 5, { label: 'Gallery walk' });
  ['Print Room', 'Map Room', 'Photo Wall'].forEach((n, i) => shop(f1, n, 10 + i * 10, 5, 8, 5, i));
  add(f1, 'kiosk', 9, 12, 1, 1, { label: '1F-1' });

  // Walkway on the rest of each floor, except the gaps left on purpose on G.
  const leaveBare = (fl: Floor, x: number, y: number) => fl === g && (
    (x >= 11 && x < 23 && (y === 0 || (y >= 6 && y < 10))) || // in front of (and behind) Tin Lantern and Copper Kettle
    (y >= 19 && y < 23 && [18, 32].includes(x)) || // slivers between south shops
    (y <= 2 && (x <= 2 || x >= W - 3)));          // the north corners
  for (const fl of floors) {
    const used = Array.from({ length: fl.gridH }, () => Array<boolean>(fl.gridW).fill(false));
    for (const b of blocks) {
      if (b.floorId !== fl.id) continue;
      const full = blockCellFull(b, fl);
      const { x0, y0, x1, y1 } = blockCellBounds(b);
      for (let y = Math.max(0, y0); y < Math.min(fl.gridH, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(fl.gridW, x1); x++) if (full(x, y)) used[y][x] = true;
    }
    const mask = used.map((row, y) => row.map((u, x) => !u && cellTouchesFloor(fl, x, y) && !leaveBare(fl, x, y)));
    for (const r of maskToRects(mask)) add(fl, 'walkway', r.x, r.y, r.w, r.h);
  }

  return {
    id: randomUUID(), name: 'Demo build helpers',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 5 },
    floors, blocks,
  };
}
