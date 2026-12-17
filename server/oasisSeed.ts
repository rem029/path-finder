import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Category, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { maskToRects } from '../src/core/rects.ts';
import { cellTouchesFloor, floorContains } from '../src/core/shape.ts';
import type { FloorShape } from '../src/core/types.ts';

/**
 * "Demo oasis": an oval mall wrapped around an indoor theme park.
 *   G   park fills the oval; promenade around it; outer concourse with entrances and food
 *   1F  the park's upper level: open oval with a deck along the north side
 *   2F–4F  a ring of stores around the open oval, so the park shows through the hole
 * Layout only; every name is made up.
 */
const W = 86, H = 68, CX = 43, CY = 34;
const TILT = (-25 * Math.PI) / 180; // the oval leans up to the right
const PARK = { a: 30, b: 19 };
const BALCONY = { a: 34, b: 23 };
const OUTER = { a: 42, b: 30 };
/** 1F hole: the park minus a deck along the north edge (local v < -12). */
const F1_HOLE = { holeW: 52, holeH: 31, holeX: 0, holeY: 3.5 };

/** Oval-local coordinates (u along the long axis, v across) of a cell centre. */
function local(x: number, y: number) {
  const dx = x + 0.5 - CX, dy = y + 0.5 - CY;
  return { u: dx * Math.cos(TILT) + dy * Math.sin(TILT), v: -dx * Math.sin(TILT) + dy * Math.cos(TILT) };
}
const inside = (x: number, y: number, e: { a: number; b: number }) => {
  const { u, v } = local(x, y);
  return (u / e.a) ** 2 + (v / e.b) ** 2 <= 1;
};
/** Grid point for oval-local (u, v). */
const world = (u: number, v: number) => ({ x: CX + u * Math.cos(TILT) - v * Math.sin(TILT), y: CY + u * Math.sin(TILT) + v * Math.cos(TILT) });

type Zone = (x: number, y: number) => boolean;
const zones = {
  park: ((x, y) => inside(x, y, PARK)) as Zone,
  balcony: ((x, y) => inside(x, y, BALCONY) && !inside(x, y, PARK)) as Zone,
  bread: ((x, y) => inside(x, y, OUTER) && !inside(x, y, BALCONY)) as Zone, // refined per floor below
};

const CATS = [
  { name: 'Rides', color: '#e5484d' },
  { name: 'Attractions', color: '#d65db1' },
  { name: 'Restaurants', color: '#e0a23b' },
  { name: 'Fashion', color: '#c76bd6' },
  { name: 'Shops', color: '#5b8def' },
  { name: 'Beauty', color: '#f07fa8' },
  { name: 'Services', color: '#8f7fd6' },
  { name: 'Restrooms', color: '#4fb3a9' },
];

const BLURB: Record<string, string[]> = {
  Rides: ['A crowd favourite with big drops and fast turns.', 'Gentle enough for families, thrilling enough for everyone.', 'Height limits apply; lockers are near the entrance.'],
  Attractions: ['An indoor experience with shows every half hour.', 'Interactive fun for all ages.', 'Book a time slot at the ticket office.'],
  Restaurants: ['Fresh food made to order, open 10:00–23:00.', 'Coffee, pastries and light bites all day.', 'Family dining with plenty of seating.'],
  Fashion: ['New season collections for women and men.', 'Everyday style at friendly prices.', 'Premium labels and accessories.'],
  Shops: ['Everything you need, all in one place.', 'Gifts, gadgets and more.', 'Ask the staff about this week’s offers.'],
  Beauty: ['Fragrance, skincare and make-up.', 'Walk-ins welcome; appointments recommended at weekends.'],
  Services: ['Friendly staff ready to help.', 'Open whenever the mall is open.'],
  Restrooms: ['Includes accessible toilets and baby changing.'],
};

/** [name, category, w, h, height, brand?] */
type Item = [string, string, number, number, number, string?];

// Park on G: target positions in oval-local units, so the layout follows the oval.
const G_PARK: [Item, number, number][] = [
  [['Sky Tower', 'Rides', 10, 10, 28], 0, -1],
  [['Sandstorm Coaster', 'Rides', 12, 11, 12], -20, 1],
  [['Falcon Launch', 'Rides', 4, 13, 7], -11, 3],
  [['Star Dome', 'Attractions', 6, 6, 4.5], -15, -10],
  [['Splash Lagoon', 'Rides', 7, 5, 2], -5, -14],
  [['Tea Garden', 'Restaurants', 5, 4, 3], 5, -15],
  [['Oasis Garden', 'Attractions', 7, 6, 2.5], 14, -11],
  [['Dune Racer', 'Rides', 9, 8, 5], 21, -2],
  [['Carpet Carousel', 'Rides', 7, 7, 6], 4, 12],
  [['Falcon Swing', 'Rides', 5, 5, 10], -6, 11],
  [['Fort Explorer', 'Attractions', 6, 5, 4], -13, 12],
  [['Spice Bazaar', 'Restaurants', 6, 5, 3.5], -5, 5],
  [['Date Bakery', 'Restaurants', 4, 4, 3.5], 7, 5],
  [['Robot Battle', 'Attractions', 8, 6, 7], 15, 8],
  [['Hero Arena', 'Attractions', 11, 5, 8], -1, 16],
];
const G_OUTER: [Item, number][] = [
  [['Main entrance', 'Services', 5, 6, 6], 0],
  [['Ticket office', 'Services', 5, 4, 4], 14],
  [['Lockers', 'Services', 4, 4, 3], -14],
  [['Fast-food court', 'Restaurants', 8, 6, 4.5], 50],
  [['North restrooms', 'Restrooms', 5, 4, 3], 95],
  [['Family restaurant', 'Restaurants', 9, 6, 4.5], 250],
  [['South restrooms', 'Restrooms', 5, 4, 3], 275],
  [['Park gift shop', 'Shops', 6, 5, 4], 320],
  [['West entrance', 'Services', 5, 5, 5], 180],
];
const F1_DECK: [Item, number, number][] = [
  [['Ropes Course', 'Attractions', 8, 4, 4], -10, -16],
  [['VR Arena', 'Attractions', 6, 4, 4], 0, -17],
  [['Kids Zone', 'Attractions', 6, 4, 3.5], 9, -16],
  [['Snack Deck', 'Restaurants', 4, 3, 3], 17, -12],
];
const F1_OUTER: [Item, number][] = [
  [['Bowling Alley', 'Attractions', 10, 6, 4.5], 120],
  [['Arcade', 'Attractions', 8, 6, 4.5], 160],
  [['Party Rooms', 'Services', 6, 5, 4], 200],
  [['Food Hall', 'Restaurants', 10, 6, 4.5], 300],
  [['Restrooms', 'Restrooms', 5, 4, 3], 60],
  [['Baby Care', 'Services', 4, 4, 3], 240],
];
const STORE_FLOORS: { name: string; items: Item[] }[] = [
  { name: '2F · Fashion', items: [
    ['Maison Rue', 'Fashion', 7, 6, 4.5], ['Denim District', 'Fashion', 6, 6, 4], ['North Thread', 'Fashion', 6, 6, 4], ['Little Steps', 'Fashion', 6, 6, 4],
    ['Sole Society', 'Fashion', 6, 6, 4], ['Urban Kit', 'Fashion', 6, 6, 4], ['Pearl & Co', 'Fashion', 5, 6, 4], ['Silk Road', 'Fashion', 6, 6, 4],
    ['Tailor Made', 'Services', 5, 5, 4], ['Café Nomad', 'Restaurants', 5, 5, 4], ['Bag Theory', 'Fashion', 5, 6, 4], ['Lumen Eyewear', 'Fashion', 5, 5, 4],
    ['Atlas Sport', 'Fashion', 7, 6, 4.5], ['Kids Corner', 'Fashion', 6, 6, 4], ['Restrooms', 'Restrooms', 4, 4, 3], ['Velvet Lane', 'Fashion', 6, 6, 4],
    ['Linen House', 'Fashion', 6, 6, 4], ['Mode Atelier', 'Fashion', 6, 6, 4], ['Stride', 'Fashion', 5, 6, 4], ['Abaya Gallery', 'Fashion', 6, 6, 4],
  ] },
  { name: '3F · Shops & beauty', items: [
    ['Gadget Hub', 'Shops', 7, 6, 4.5], ['Pixel Store', 'Shops', 6, 6, 4], ['Book Nook', 'Shops', 6, 6, 4], ['Toy Planet', 'Shops', 6, 6, 4],
    ['Oud & Amber', 'Beauty', 5, 6, 4], ['Glow Lab', 'Beauty', 6, 6, 4], ['Pearl & Co', 'Shops', 5, 6, 4], ['Home Haven', 'Shops', 7, 6, 4.5],
    ['Pharmacy Plus', 'Services', 6, 6, 4], ['Exchange Bureau', 'Services', 5, 5, 4], ['Restrooms', 'Restrooms', 4, 4, 3], ['Phone Fix', 'Services', 5, 5, 4],
    ['Spice Route', 'Shops', 6, 6, 4], ['Petal Florist', 'Shops', 5, 5, 4], ['Nail Studio', 'Beauty', 5, 5, 4], ['Barber Lounge', 'Beauty', 5, 5, 4],
    ['Game Vault', 'Shops', 6, 6, 4], ['Optics One', 'Services', 5, 5, 4], ['Sweet Tooth', 'Shops', 5, 5, 4], ['Travel Desk', 'Services', 5, 5, 4],
  ] },
  { name: '4F · Dining & fun', items: [
    ['Cinema 8', 'Attractions', 10, 7, 4.5], ['Café Nomad', 'Restaurants', 5, 5, 4], ['Noodle Bar', 'Restaurants', 6, 6, 4], ['Grill House', 'Restaurants', 7, 6, 4],
    ['Mezze Table', 'Restaurants', 6, 6, 4], ['Sushi Wave', 'Restaurants', 6, 6, 4], ['Pizza Forno', 'Restaurants', 6, 6, 4], ['Burger Yard', 'Restaurants', 6, 6, 4],
    ['Karak Corner', 'Restaurants', 4, 4, 4], ['Gelato Lab', 'Restaurants', 4, 5, 4], ['Escape Rooms', 'Attractions', 7, 6, 4.5], ['Karaoke Box', 'Attractions', 6, 6, 4],
    ['Restrooms', 'Restrooms', 4, 4, 3], ['Prayer Room', 'Services', 5, 5, 3], ['Juice Press', 'Restaurants', 4, 4, 4], ['Curry Leaf', 'Restaurants', 6, 6, 4],
    ['Dim Sum Garden', 'Restaurants', 6, 6, 4], ['Steak & Co', 'Restaurants', 6, 6, 4], ['Waffle Works', 'Restaurants', 5, 5, 4], ['Mini Golf', 'Attractions', 7, 6, 4],
  ] },
];

export function demoOasis(): MapData {
  const cats: Category[] = CATS.map((c) => ({ ...c, id: randomUUID() }));
  const catOf = (n: string) => cats.find((c) => c.name === n)!;
  const blocks: Block[] = [];
  // Smooth outlines: the oval building; 1F has an off-centre hole (leaving a deck on the north side); 2F–4F a donut hole over the park.
  const oval = (hole?: Partial<FloorShape>): FloorShape => ({
    kind: 'oval', cx: CX, cy: CY, w: OUTER.a * 2, h: OUTER.b * 2, rotation: (TILT * 180) / Math.PI, radius: 0,
    holeW: 0, holeH: 0, holeX: 0, holeY: 0, ...hole,
  });
  const shapes = [oval(), oval(F1_HOLE), ...STORE_FLOORS.map(() => oval({ holeW: PARK.a * 2, holeH: PARK.b * 2 }))];
  const floors: Floor[] = ['G · Theme park', '1F · Theme park', ...STORE_FLOORS.map((f) => f.name)]
    .map((name, level) => ({ id: randomUUID(), name, level, gridW: W, gridH: H, visible: true, shape: shapes[level] }));
  let blurbN = 0;
  const add = (floorId: string, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = { id: randomUUID(), floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra };
    blocks.push(b);
    return b;
  };
  const shade = (hex: string, i: number) => {
    const k = [0, 16, -14, 9, -20, 24][i % 6];
    const n = parseInt(hex.slice(1), 16);
    const ch = (s: number) => Math.max(0, Math.min(255, ((n >> s) & 255) + k)).toString(16).padStart(2, '0');
    return `#${ch(16)}${ch(8)}${ch(0)}`;
  };

  /** Per-floor occupancy and placement: the free spot in \`zone\` closest to a target that touches \`walk\`. */
  const placer = (walkZone: Zone) => {
    const taken = Array.from({ length: H }, () => Array<boolean>(W).fill(false));
    const fits = (x: number, y: number, w: number, h: number, zone: Zone) => {
      if (x < 0 || y < 0 || x + w > W || y + h > H) return false;
      for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (taken[j][i] || !zone(i, j)) return false;
      return true;
    };
    const touches = (x: number, y: number, w: number, h: number) => {
      for (let i = x; i < x + w; i++) for (const j of [y - 1, y + h]) if (j >= 0 && j < H && walkZone(i, j) && !taken[j][i]) return true;
      for (let j = y; j < y + h; j++) for (const i of [x - 1, x + w]) if (i >= 0 && i < W && walkZone(i, j) && !taken[j][i]) return true;
      return false;
    };
    const find = (w: number, h: number, zone: Zone, tx: number, ty: number) => {
      let best: [number, number] | null = null, bestD = Infinity;
      for (let y = 0; y + h <= H; y++) for (let x = 0; x + w <= W; x++) {
        const d = Math.hypot(x + w / 2 - tx, y + h / 2 - ty);
        if (d < bestD && fits(x, y, w, h, zone) && touches(x, y, w, h)) { best = [x, y]; bestD = d; }
      }
      return best;
    };
    const mark = (x: number, y: number, w: number, h: number) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) taken[j][i] = true; };
    return { taken, find, mark };
  };

  // Connectors, identical on every floor: they sit in the outer ring, against the promenade.
  const balconyWalk: Zone = (x, y) => zones.balcony(x, y);
  const conn = placer(balconyWalk);
  const onRim = (deg: number, out = 1.12) => {
    const t = (deg * Math.PI) / 180;
    return world(BALCONY.a * out * Math.cos(t), BALCONY.b * out * Math.sin(t));
  };
  const links = [
    { label: 'North escalator (up)', type: 'escalator' as const, w: 2, h: 3, deg: 262, direction: 'up' as const },
    { label: 'North escalator (down)', type: 'escalator' as const, w: 2, h: 3, deg: 270, direction: 'down' as const },
    { label: 'South escalator (up)', type: 'escalator' as const, w: 2, h: 3, deg: 82, direction: 'up' as const },
    { label: 'South escalator (down)', type: 'escalator' as const, w: 2, h: 3, deg: 90, direction: 'down' as const },
    { label: 'East lift', type: 'escalator' as const, w: 3, h: 3, deg: 335, direction: 'both' as const, color: '#3fa7a0' },
    { label: 'West stairs', type: 'stairs' as const, w: 3, h: 3, deg: 165, direction: 'both' as const },
  ].map((c) => {
    const p = onRim(c.deg);
    const spot = conn.find(c.w, c.h, zones.bread, p.x, p.y);
    if (!spot) throw new Error(`No spot for ${c.label}`);
    conn.mark(spot[0], spot[1], c.w, c.h);
    return { ...c, x: spot[0], y: spot[1], linkId: randomUUID() };
  });

  const room = (floorId: string, [name, c, , , height, brand]: Item, x: number, y: number, w: number, h: number, i: number) => {
    const cat = catOf(c);
    const lines = BLURB[c] ?? [''];
    add(floorId, 'room', x, y, w, h, {
      label: name, categoryId: cat.id, color: shade(cat.color, i), height,
      brand: brand ?? (['Restrooms', 'Services'].includes(c) || /entrance|restroom/i.test(name) ? '' : name),
      description: lines[blurbN++ % lines.length],
    });
  };

  floors.forEach((floor, fi) => {
    // Walkways reach every cell that touches the floor (trimmed smoothly at the outline); rooms sit fully on it.
    const onFloor = (x: number, y: number) => [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]].every(([a, b]) => floorContains(floor, x + a, y + b));
    const touches: Zone = (x, y) => cellTouchesFloor(floor, x, y);
    const deck: Zone = (x, y) => zones.park(x, y) && onFloor(x, y);
    // Every floor: the whole shape is walkable except where places stand, so edges stay smooth.
    const walkZone: Zone = touches;
    zones.bread = (x, y) => inside(x, y, OUTER) && !inside(x, y, BALCONY) && onFloor(x, y);
    const p = placer(walkZone);
    for (const c of links) {
      add(floor.id, c.type, c.x, c.y, c.w, c.h, { label: c.label, linkId: c.linkId, direction: c.direction, ...(c.color ? { color: c.color } : {}) });
      p.mark(c.x, c.y, c.w, c.h);
    }
    const put = (it: Item, zone: Zone, tx: number, ty: number, i: number) => {
      const [, , w, h] = it;
      const spot = p.find(w, h, zone, tx, ty) ?? p.find(h, w, zone, tx, ty) ?? p.find(Math.max(3, w - 1), Math.max(3, h - 1), zone, tx, ty);
      if (!spot) return false;
      const [sw, sh] = p.find(w, h, zone, tx, ty) ? [w, h] : p.find(h, w, zone, tx, ty) ? [h, w] : [Math.max(3, w - 1), Math.max(3, h - 1)];
      room(floor.id, it, spot[0], spot[1], sw, sh, i);
      p.mark(spot[0], spot[1], sw, sh);
      return true;
    };
    const rimTarget = (deg: number) => onRim(deg, 1.2);
    if (fi === 0) {
      G_PARK.forEach(([it, u, v], i) => { const t = world(u, v); put(it, zones.park, t.x, t.y, i); });
      G_OUTER.forEach(([it, deg], i) => { const t = onRim(deg, 1.3); put(it, zones.bread, t.x, t.y, i); });
    } else if (fi === 1) {
      F1_DECK.forEach(([it, u, v], i) => { const t = world(u, v); put(it, deck, t.x, t.y, i); });
      F1_OUTER.forEach(([it, deg], i) => { const t = onRim(deg, 1.3); put(it, zones.bread, t.x, t.y, i); });
    } else {
      const items = STORE_FLOORS[fi - 2].items;
      items.forEach((it, i) => { const t = rimTarget((i * 360) / items.length + 9); put(it, zones.bread, t.x, t.y, i); });
    }
    // Walkways: every walkable cell not taken, merged into rectangles.
    const mask = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => walkZone(x, y) && !p.taken[y][x]));
    for (const r of maskToRects(mask)) {
      const { u, v } = local(r.x + r.w / 2 - 0.5, r.y + r.h / 2 - 0.5);
      const label = (u / PARK.a) ** 2 + (v / PARK.b) ** 2 <= 1 ? (fi === 0 ? 'Park plaza' : 'Park deck')
        : (u / BALCONY.a) ** 2 + (v / BALCONY.b) ** 2 <= 1 ? 'Promenade' : 'Outer concourse';
      add(floor.id, 'walkway', r.x, r.y, r.w, r.h, { label });
    }
  });

  return {
    id: randomUUID(), name: 'Demo oasis',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 5, categories: cats },
    floors, blocks,
  };
}
