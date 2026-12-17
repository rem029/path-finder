import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Category, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';

const SIZE = 72;
const C = SIZE / 2;
const RING_IN = 14;
const RING_OUT = 18;
const ATRIUM = 7;

/** Cell centre distance and angle from the middle of the mall. */
const polar = (x: number, y: number) => {
  const dx = x + 0.5 - C, dy = y + 0.5 - C;
  return { r: Math.hypot(dx, dy), dx, dy };
};

/** Splits a walkable mask into a few rectangles (row runs merged downwards). */
function rects(mask: boolean[][]) {
  const used = mask.map((row) => row.map(() => false));
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (!mask[y][x] || used[y][x]) continue;
      let w = 1;
      while (x + w < SIZE && mask[y][x + w] && !used[y][x + w]) w++;
      let h = 1;
      const rowFree = (yy: number) => yy < SIZE && Array.from({ length: w }, (_, i) => mask[yy][x + i] && !used[yy][x + i]).every(Boolean)
        && (x === 0 || !mask[yy][x - 1] || used[yy][x - 1]) && (x + w >= SIZE || !mask[yy][x + w] || used[yy][x + w]);
      while (rowFree(y + h)) h++;
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) used[yy][xx] = true;
      out.push({ x, y, w, h });
    }
  }
  return out;
}

type Spot = { name: string; cat: string; w: number; h: number; angle: number };

/**
 * A round, three-level mall: a circular concourse around a central atrium with up and down
 * escalators, spokes out to four entrances on the ground level, anchor stores in the corners
 * and smaller units around the ring.
 */
export function demoMall(): MapData {
  const cats: Category[] = [
    { name: 'Restaurants', color: '#e07b53' },
    { name: 'Fashion', color: '#c76bd6' },
    { name: 'Shops', color: '#5b8def' },
    { name: 'Services', color: '#8f7fd6' },
    { name: 'Entertainment', color: '#d65db1' },
    { name: 'Restrooms', color: '#4fb3a9' },
  ].map((c) => ({ ...c, id: randomUUID() }));
  const cat = (n: string) => cats.find((c) => c.name === n)!;
  const shade = (hex: string, i: number) => {
    const k = [0, 18, -14, 10, -22, 26][i % 6];
    const n = parseInt(hex.slice(1), 16);
    const ch = (s: number) => Math.max(0, Math.min(255, ((n >> s) & 255) + k)).toString(16).padStart(2, '0');
    return `#${ch(16)}${ch(8)}${ch(0)}`;
  };

  const levels = [
    { name: 'Ground level', anchors: [['Supermarket', 'Shops'], ['Department Store', 'Shops'], ['Home & Living', 'Shops'], ['Electronics', 'Shops']],
      units: [['Pharmacy', 'Services'], ['Bank', 'Services'], ['Phone Shop', 'Shops'], ['Optician', 'Services'], ['Bookshop', 'Shops'], ['Florist', 'Shops'],
        ['Shoe Store', 'Fashion'], ['Sports Store', 'Shops'], ['Toy Store', 'Shops'], ['Jewellery', 'Fashion'], ['Pet Shop', 'Shops'], ['Bakery', 'Restaurants'],
        ['Coffee Corner', 'Restaurants'], ['Post Office', 'Services'], ['Travel Agent', 'Services'], ['Dry Cleaner', 'Services']],
      inner: [['Info Desk', 'Services'], ['Restrooms', 'Restrooms']] },
    { name: 'Level 1', anchors: [['Fashion Hub', 'Fashion'], ['Kids & Baby', 'Fashion'], ['Sports Arena', 'Shops'], ['Beauty World', 'Fashion']],
      units: [['Denim Co', 'Fashion'], ['Urban Wear', 'Fashion'], ['Kids Shoes', 'Fashion'], ['Watches', 'Fashion'], ['Bags & Co', 'Fashion'], ['Perfumery', 'Fashion'],
        ['Tailor', 'Services'], ['Eyewear', 'Fashion'], ['Hat Shop', 'Fashion'], ['Menswear', 'Fashion'], ['Womenswear', 'Fashion'], ['Hair Salon', 'Services'],
        ['Nail Bar', 'Services'], ['Barber', 'Services'], ['Phone Repair', 'Services'], ['Tea House', 'Restaurants']],
      inner: [['Baby Care Room', 'Services'], ['Restrooms', 'Restrooms']] },
    { name: 'Level 2', anchors: [['Cinema', 'Entertainment'], ['Bowling', 'Entertainment'], ['Arcade', 'Entertainment'], ['Food Court', 'Restaurants']],
      units: [['Noodle House', 'Restaurants'], ['Burger Bar', 'Restaurants'], ['Pizza Place', 'Restaurants'], ['Sushi Bar', 'Restaurants'], ['Taco Stand', 'Restaurants'],
        ['Curry House', 'Restaurants'], ['Dessert Bar', 'Restaurants'], ['Juice Bar', 'Restaurants'], ['Steakhouse', 'Restaurants'], ['Dim Sum', 'Restaurants'],
        ['Kebab House', 'Restaurants'], ['Salad Bar', 'Restaurants'], ['Bubble Tea', 'Restaurants'], ['Crêperie', 'Restaurants'], ['Karaoke', 'Entertainment'], ['Kids Play', 'Entertainment']],
      inner: [['Prayer Room', 'Services'], ['Restrooms', 'Restrooms']] },
  ];

  const floors = levels.map((l, i) => ({ id: randomUUID(), name: l.name, level: i, gridW: SIZE, gridH: SIZE, visible: true }));
  const blocks: Block[] = [];
  const add = (floorId: string, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = { id: randomUUID(), floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra };
    blocks.push(b);
    return b;
  };

  // Connectors, identical on every level: escalators in the atrium, stairs and a lift between atrium and ring.
  const escUp = randomUUID(), escDown = randomUUID(), stairs = randomUUID(), lift = randomUUID();
  const connectors = [
    { type: 'escalator' as const, x: C - 3, y: C - 2, w: 2, h: 4, label: 'Atrium escalator (up)', linkId: escUp, direction: 'up' as const },
    { type: 'escalator' as const, x: C + 1, y: C - 2, w: 2, h: 4, label: 'Atrium escalator (down)', linkId: escDown, direction: 'down' as const },
    { type: 'stairs' as const, x: C - 11, y: C + 7, w: 3, h: 3, label: 'South-west stairs', linkId: stairs, direction: 'both' as const },
    { type: 'escalator' as const, x: C + 8, y: C - 10, w: 3, h: 3, label: 'Lift', linkId: lift, direction: 'both' as const, color: '#3fa7a0' },
  ];

  floors.forEach((floor, fi) => {
    const L = levels[fi];
    const ground = fi === 0;
    const taken = Array.from({ length: SIZE }, () => Array(SIZE).fill(false));
    const mark = (x: number, y: number, w: number, h: number) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) taken[j][i] = true; };
    for (const c of connectors) { add(floor.id, c.type, c.x, c.y, c.w, c.h, { label: c.label, linkId: c.linkId, direction: c.direction, ...(c.color ? { color: c.color } : {}) }); mark(c.x, c.y, c.w, c.h); }

    // Walkable mask: atrium, ring, four inner spokes, and (ground) four entrance spokes.
    const mask = Array.from({ length: SIZE }, (_, y) => Array.from({ length: SIZE }, (_, x) => {
      if (taken[y][x]) return false;
      const { r, dx, dy } = polar(x, y);
      const onAxis = Math.abs(dx) < 2 || Math.abs(dy) < 2;
      if (r <= ATRIUM) return true;
      if (r >= RING_IN && r <= RING_OUT) return true;
      if (onAxis && r < RING_IN) return true;
      if (onAxis && r > RING_OUT && r < C - 3) return true;
      return false;
    }));
    for (const rc of rects(mask)) add(floor.id, 'walkway', rc.x, rc.y, rc.w, rc.h, { label: r2label(rc) });
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (mask[y][x]) taken[y][x] = true;

    const touchesWalk = (x: number, y: number, w: number, h: number) => {
      for (let j = y - 1; j <= y + h; j++) for (let i = x - 1; i <= x + w; i++) {
        if (i < 0 || j < 0 || i >= SIZE || j >= SIZE) continue;
        const inside = i >= x && i < x + w && j >= y && j < y + h;
        const corner = (i === x - 1 || i === x + w) && (j === y - 1 || j === y + h);
        if (!inside && !corner && mask[j][i]) return true;
      }
      return false;
    };
    const free = (x: number, y: number, w: number, h: number) => {
      if (x < 0 || y < 0 || x + w > SIZE || y + h > SIZE) return false;
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (taken[j][i]) return false;
      return true;
    };
    /** Best free spot that touches a walkway: near the unit's angle, as close to the centre as allowed. */
    const place = (s: Spot, minR: number, maxR: number, height: number, i: number) => {
      let best: [number, number] | null = null;
      let bestCost = Infinity;
      for (let y = 0; y + s.h <= SIZE; y++) for (let x = 0; x + s.w <= SIZE; x++) {
        const cx = x + s.w / 2 - C, cy = y + s.h / 2 - C;
        const r = Math.hypot(cx, cy);
        if (r < minR || r > maxR) continue;
        let da = Math.abs(Math.atan2(cy, cx) - s.angle) % (2 * Math.PI);
        if (da > Math.PI) da = 2 * Math.PI - da;
        const cost = r + da * 40;
        if (cost >= bestCost || !free(x, y, s.w, s.h) || !touchesWalk(x, y, s.w, s.h)) continue;
        best = [x, y];
        bestCost = cost;
      }
      if (!best) throw new Error(`${floor.name}: no spot for ${s.name}`);
      const c = cat(s.cat);
      add(floor.id, 'room', best[0], best[1], s.w, s.h, { label: s.name, categoryId: c.id, color: shade(c.color, i), height });
      mark(best[0], best[1], s.w, s.h);
    };

    // Anchors on the diagonals, units either side of each spoke.
    const deg = (d: number) => (d * Math.PI) / 180;
    L.anchors.forEach(([name, c], i) => place({ name, cat: c, w: 12, h: 12, angle: deg(45 + i * 90) }, RING_OUT, 60, 4.5, i));
    const unitAngles = [12, 31, 59, 78].flatMap((a) => [0, 90, 180, 270].map((q) => a + q)).sort((a, b) => a - b);
    L.units.forEach(([name, c], i) => place({ name, cat: c, w: 6, h: 6, angle: deg(unitAngles[i]) }, RING_OUT, 60, 3.2, i));
    // Inner ring: small units in two of the quadrants between atrium and ring (the others hold stairs and the lift).
    L.inner.forEach(([name, c], i) => place({ name, cat: c, w: 4, h: 4, angle: deg([225, 135][i]) }, ATRIUM, RING_IN, 2.6, i));
    if (ground) {
      // Entrances at the end of each spoke.
      for (const [name, x, y, w, h] of [['North entrance', C - 2, 0, 4, 3], ['South entrance', C - 2, SIZE - 3, 4, 3], ['West entrance', 0, C - 2, 3, 4], ['East entrance', SIZE - 3, C - 2, 3, 4]] as const) {
        add(floor.id, 'room', x, y, w, h, { label: name, categoryId: cat('Services').id, color: '#b0a3e6', height: 4 });
      }
    }
  });

  const map: MapData = { id: randomUUID(), name: 'Demo mall', settings: { ...DEFAULT_SETTINGS, categories: cats }, floors, blocks };
  return map;
}

function r2label(rc: { x: number; y: number; w: number; h: number }) {
  const { r } = polar(rc.x + rc.w / 2 - 0.5, rc.y + rc.h / 2 - 0.5);
  return r <= ATRIUM + 0.5 ? 'Atrium' : r >= RING_IN - 1 && r <= RING_OUT + 1 ? 'Ring concourse' : r < RING_IN ? 'Atrium bridge' : 'Entrance mall';
}

/** ASCII plan of one floor, for checking the layout. */
export function asciiFloor(map: MapData, floorIndex: number) {
  const f = map.floors[floorIndex];
  const g = Array.from({ length: f.gridH }, () => Array(f.gridW).fill(' '));
  const ch: Record<string, string> = { walkway: '.', escalator: 'E', stairs: 'S', obstacle: '#', kiosk: 'K' };
  let n = 0;
  for (const b of map.blocks.filter((b) => b.floorId === f.id)) {
    const c = b.type === 'room' ? String.fromCharCode(65 + (n++ % 26)) : ch[b.type];
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) g[y][x] = g[y][x] === ' ' ? c : '!';
  }
  return g.map((r) => r.join('')).join('\n');
}
