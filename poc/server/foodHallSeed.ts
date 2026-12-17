import { randomUUID } from 'node:crypto';
import type { Block, BlockGroup, BlockType, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { maskToRects } from '../src/core/rects.ts';
import { cellTouchesFloor } from '../src/core/shape.ts';
import { blockCellFull } from '../src/core/blockShape.ts';

/**
 * "Demo food hall": shows block groups (plan 01). Every area of the hall is a group, so in the
 * editor you can click "Food court" once to select its stalls and tables, move the whole court with
 * the gizmo, hide it while you work under it, or copy it to the mezzanine.
 *   G    Food court (stalls + oval tables), East shops, Kids zone (hexagon play pods), Services
 *   1F   Mezzanine: Gym & studios, Lounge
 * Layout only; every name is made up.
 */
const W = 52, H = 34;

const CATS = [
  { name: 'Restaurants', color: '#e0a23b' },
  { name: 'Shops', color: '#5b8def' },
  { name: 'Kids', color: '#d65db1' },
  { name: 'Fitness', color: '#4fb3a9' },
  { name: 'Services', color: '#8f7fd6' },
];

export function demoFoodHall(): MapData {
  const cats = CATS.map((c) => ({ ...c, id: randomUUID() }));
  const cat = (n: string) => cats.find((c) => c.name === n)!.id;
  const rounded = (r: number) => ({ kind: 'rect' as const, cx: W / 2, cy: H / 2, w: W, h: H, rotation: 0, radius: r, holeW: 0, holeH: 0, holeX: 0, holeY: 0 });
  const floors: Floor[] = [
    { id: randomUUID(), name: 'G · Food hall', level: 0, gridW: W, gridH: H, visible: true, shape: rounded(6) },
    { id: randomUUID(), name: '1F · Mezzanine', level: 1, gridW: W, gridH: H, visible: true, shape: rounded(6) },
  ];
  const [g, f1] = floors;
  const blocks: Block[] = [];
  const groups: BlockGroup[] = [];
  const group = (floor: Floor, name: string) => {
    const gr: BlockGroup = { id: randomUUID(), name, floorId: floor.id };
    groups.push(gr);
    return gr.id;
  };
  const add = (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = { id: randomUUID(), floorId: floor.id, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra };
    blocks.push(b);
    return b;
  };
  const shade = (hex: string, i: number) => {
    const k = [0, 16, -14, 9, -20, 24][i % 6];
    const n = parseInt(hex.slice(1), 16);
    const ch = (s: number) => Math.max(0, Math.min(255, ((n >> s) & 255) + k)).toString(16).padStart(2, '0');
    return `#${ch(16)}${ch(8)}${ch(0)}`;
  };
  const place = (floor: Floor, groupId: string, c: string, label: string, x: number, y: number, w: number, h: number, i: number, extra: Partial<Block> = {}) =>
    add(floor, 'room', x, y, w, h, {
      label, categoryId: cat(c), groupId, color: shade(CATS.find((k) => k.name === c)!.color, i), height: 3.5,
      brand: c === 'Services' ? '' : label, ...extra,
    });

  // Escalators and stairs (not in a group: they belong to the building).
  const esc = randomUUID(), stairs = randomUUID();
  for (const fl of floors) {
    add(fl, 'escalator', 24, 15, 2, 4, { label: 'Central escalator', linkId: esc });
    add(fl, 'stairs', 3, 15, 3, 4, { label: 'West stairs', linkId: stairs });
  }

  // ── G: Food court (north): a row of stalls with oval tables in front.
  const food = group(g, 'Food court');
  ['Noodle Bar', 'Shawarma Spot', 'Pizza Forno', 'Mezze Table', 'Burger Yard', 'Sushi Wave', 'Juice Press'].forEach((n, i) =>
    place(g, food, 'Restaurants', n, 7 + i * 5, 1, 5, 4, i, { radius: i === 0 ? [2, 0, 0, 0] : i === 6 ? [0, 2, 0, 0] : undefined }));
  for (let i = 0; i < 6; i++) {
    add(g, 'obstacle', 9 + i * 5, 8, 2, 2, { label: 'Table', shape: 'oval', height: 0.8, color: '#a0896b', groupId: food });
  }

  // ── G: East shops: a column of shops on the east wall.
  const shops = group(g, 'East shops');
  ['Gadget Hub', 'Book Nook', 'Spice Route', 'Petal Florist'].forEach((n, i) =>
    place(g, shops, 'Shops', n, 45, 6 + i * 6, 6, 5, i, { radius: i === 3 ? [0, 0, 3, 0] : undefined }));

  // ── G: Kids zone (south-west): hexagon play pods.
  const kids = group(g, 'Kids zone');
  [['Climb Pod', 8, 23], ['Ball Pit', 14, 25], ['Story Corner', 20, 23]].forEach(([n, x, y], i) =>
    place(g, kids, 'Kids', n as string, x as number, y as number, 5, 5, i, { shape: 'hexagon', radius: [0.6], height: 2.5 }));

  // ── G: Services (south-east).
  const services = group(g, 'Services');
  place(g, services, 'Services', 'Restrooms', 32, 28, 5, 4, 0, { height: 3 });
  place(g, services, 'Services', 'Prayer Room', 38, 28, 5, 4, 1, { height: 3 });
  add(g, 'marker', 30, 22, 1, 1, { label: 'Info point', categoryId: cat('Services'), groupId: services, description: 'Maps, lost and found, wheelchair hire.' });

  // ── 1F: Gym & studios (north) and a lounge (south).
  const gym = group(f1, 'Gym & studios');
  [['Pulse Gym', 10, 8], ['Yoga Studio', 18, 6], ['Spin Room', 24, 6], ['Climbing Wall', 30, 6]].forEach(([n, x, w], i) =>
    place(f1, gym, 'Fitness', n as string, x as number, 1, w as number, 5, i, { height: 4 }));
  const lounge = group(f1, 'Lounge');
  place(f1, lounge, 'Restaurants', 'Café Nomad', 30, 26, 7, 6, 0, { shape: 'oval' });
  for (let i = 0; i < 4; i++) add(f1, 'obstacle', 12 + i * 4, 27, 2, 2, { label: 'Sofa', height: 0.7, color: '#8a6f5a', radius: [0.8, 0.8, 0.8, 0.8], groupId: lounge });

  // Walkway everywhere else on each floor (under the curved edges too, so no bare floor shows).
  for (const fl of floors) {
    const used = Array.from({ length: H }, () => Array<boolean>(W).fill(false));
    for (const b of blocks.filter((x) => x.floorId === fl.id)) {
      const full = blockCellFull(b, fl);
      for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (full(x, y)) used[y][x] = true;
    }
    const mask = used.map((row, y) => row.map((u, x) => !u && cellTouchesFloor(fl, x, y)));
    for (const r of maskToRects(mask)) add(fl, 'walkway', r.x, r.y, r.w, r.h, { label: 'Hall' });
  }

  return {
    id: randomUUID(), name: 'Demo food hall',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 5, categories: cats, groups },
    floors, blocks,
  };
}
