import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Building, Category, Floor, FloorShape, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { blockSiteRect } from '../src/core/buildings.ts';
import { maskToRects } from '../src/core/rects.ts';
import { blockCellFull } from '../src/core/blockShape.ts';
import { cellTouchesFloor, floorContains } from '../src/core/shape.ts';

/**
 * "Demo oasis": an oval mall wrapped around an indoor theme park, with a rooftop garden and an adjacent hotel.
 * Two buildings, no layout level: Oasis mall (G–5F) and Palm Court Hotel beside it.
 *   G              the theme park fills the middle (two thick drop towers rise through the open middle into the 5F garden);
 *                  promenade around it; entrances, food and hotel doorway in the outer ring
 *   1F–4F          a ring of curved shops around the open middle, so the park shows through the hole
 *   5F             full oval: tall private residences around the ring, with a public Central garden in the middle
 *                  reached from East lift and West stairs via Garden path corridors
 *   Palm Court Hotel  separate building beside the upper-left edge of the oval (G (lobby) with tall Hotel tower,
 *                  Hotel reception and a linked Hotel entrance doorway into mall G)
 * Layout only; every name is made up.
 */
const W = 86, H = 68, CX = 43, CY = 34;
const TILT = (-25 * Math.PI) / 180; // the oval leans up to the right
const PARK = { a: 30, b: 19 };
const BALCONY = { a: 34, b: 23 };
const OUTER = { a: 42, b: 30 };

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
/** Rides at least this tall reach up into the 5F garden. */
const TOWER_HEIGHT = 30;

// Park on G: target positions in oval-local units, so the layout follows the oval.
const G_PARK: [Item, number, number][] = [
  // Two thick drop towers rise through the open middle of every ring floor up into the 5F garden.
  [['Sky Tower', 'Rides', 6, 6, 36], 10, 0],
  [['Desert Drop', 'Rides', 6, 6, 36], -10, 0],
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
/** 1F: family fun around the open middle (w = frontage along the ring). */
const F1_ITEMS: Item[] = [
  ['Bowling Alley', 'Attractions', 12, 6, 4.5], ['Snack Deck', 'Restaurants', 5, 3, 3], ['Arcade', 'Attractions', 10, 6, 4.5],
  ['Restrooms', 'Restrooms', 5, 4, 3], ['Ropes Course', 'Attractions', 10, 4, 4], ['Party Rooms', 'Services', 7, 5, 4],
  ['VR Arena', 'Attractions', 9, 4, 4], ['Baby Care', 'Services', 5, 4, 3], ['Kids Zone', 'Attractions', 9, 4, 3.5],
  ['Food Hall', 'Restaurants', 12, 6, 4.5],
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

/** Every floor from 1F to 4F: shops in a ring; `gap` is open concourse between neighbours (in frontage units). */
const RING_FLOORS = [{ name: '1F · Family fun', items: F1_ITEMS, gap: 4 }, ...STORE_FLOORS.map((f) => ({ ...f, gap: 0 }))];

// 5F rooftop garden destinations and features in oval-local (u, v) units.
const F5_ROOMS: { item: Item; u: number; v: number; color?: string; description: string }[] = [
  {
    item: ['Garden lawn', 'Attractions', 8, 6, 0.3, ''],
    u: 0, v: -6, color: '#6fa85b',
    description: 'Open rooftop lawn with shaded benches overlooking the central garden.',
  },
  {
    item: ['Garden kiosk', 'Restaurants', 5, 4, 3.2, ''],
    u: 0, v: 7,
    description: 'Coffee, cold drinks and light bites in the rooftop garden.',
  },
];
const F5_OBSTACLES: { label: string; w: number; h: number; height: number; color: string; u: number; v: number }[] = [
  { label: 'West planter', w: 6, h: 4, height: 0.8, color: '#4f8a4b', u: -18, v: -5 },
  { label: 'East planter', w: 6, h: 4, height: 0.8, color: '#4f8a4b', u: 18, v: 5 },
  { label: 'North planter', w: 7, h: 3, height: 0.7, color: '#5c9452', u: 12, v: -9 },
  { label: 'South planter', w: 7, h: 3, height: 0.7, color: '#5c9452', u: -12, v: 9 },
  { label: 'Central bed', w: 5, h: 3, height: 0.6, color: '#689e5a', u: 0, v: 0 },
];

export function demoOasis(): MapData {
  const cats: Category[] = CATS.map((c) => ({ ...c, id: randomUUID() }));
  const catOf = (n: string) => cats.find((c) => c.name === n)!;
  const blocks: Block[] = [];
  // Smooth outlines: the oval building; 1F–4F a donut hole over the park; 5F a full oval again.
  const oval = (hole?: Partial<FloorShape>): FloorShape => ({
    kind: 'oval', cx: CX, cy: CY, w: OUTER.a * 2, h: OUTER.b * 2, rotation: (TILT * 180) / Math.PI, radius: 0,
    holeW: 0, holeH: 0, holeX: 0, holeY: 0, ...hole,
  });
  const mallShapes = [oval(), ...RING_FLOORS.map(() => oval({ holeW: PARK.a * 2, holeH: PARK.b * 2 })), oval()];
  const mall: Building = { id: randomUUID(), name: 'Oasis mall', x: 0, y: 0 };
  const mallFloors: Floor[] = ['G · Theme park', ...RING_FLOORS.map((f) => f.name), '5F · Residences & garden']
    .map((name, level) => ({ id: randomUUID(), name, level, gridW: W, gridH: H, visible: true, buildingId: mall.id, shape: mallShapes[level] }));

  // Palm Court Hotel: stands beside the upper-left edge of the oval; only its east doorway cells kiss the oval.
  const hotel: Building = { id: randomUUID(), name: 'Palm Court Hotel', x: -1, y: 14, turn: 0, elevation: 0 };
  const hotelG: Floor = {
    id: randomUUID(), name: 'G', level: 0, gridW: 12, gridH: 10,
    visible: true, buildingId: hotel.id, walls: true,
  };
  const floors: Floor[] = [...mallFloors, hotelG];
  const map: MapData = {
    id: randomUUID(), name: 'Demo oasis',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 5, categories: cats },
    buildings: [mall, hotel],
    floors, blocks,
  };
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

  // ── The ring ─────────────────────────────────────────────
  // Shops fill the band between the promenade (BALCONY) and the outer wall (OUTER). Positions along the
  // ring are arc lengths on the band's middle line, so every shop gets its fair share of frontage.
  const MID = { a: (BALCONY.a + OUTER.a) / 2, b: (BALCONY.b + OUTER.b) / 2 };
  const SAMPLES = 2048;
  const arc: number[] = [0];
  for (let i = 1; i <= SAMPLES; i++) {
    const t0 = ((i - 1) / SAMPLES) * Math.PI * 2, t1 = (i / SAMPLES) * Math.PI * 2;
    arc.push(arc[i - 1] + Math.hypot(MID.a * (Math.cos(t1) - Math.cos(t0)), MID.b * (Math.sin(t1) - Math.sin(t0))));
  }
  const RING = arc[SAMPLES];
  const sAtDeg = (deg: number) => arc[Math.round((((deg % 360) + 360) % 360) / 360 * SAMPLES)];
  const tAtS = (s: number) => {
    s = ((s % RING) + RING) % RING;
    let lo = 0, hi = SAMPLES;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arc[m] <= s) lo = m; else hi = m; }
    const f = (s - arc[lo]) / (arc[hi] - arc[lo] || 1);
    return ((lo + f) / SAMPLES) * Math.PI * 2;
  };
  const onEllipse = (e: { a: number; b: number }, t: number, k = 1) => world(e.a * k * Math.cos(t), e.b * k * Math.sin(t));

  /** A curved ring block between `innerE` (promenade or park edge) and the outer wall, from arc length s0 to s1. */
  const sector = (s0: number, s1: number, innerE = BALCONY) => {
    const n = Math.max(2, Math.ceil((s1 - s0) / 0.8));
    const inner = Array.from({ length: n + 1 }, (_, i) => onEllipse(innerE, tAtS(s0 + ((s1 - s0) * i) / n)));
    // A touch past the wall: the block is trimmed exactly to the floor outline.
    const outer = Array.from({ length: n + 1 }, (_, i) => onEllipse(OUTER, tAtS(s1 - ((s1 - s0) * i) / n), 1.03));
    const pts = [...inner, ...outer];
    const x0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.x)))), y0 = Math.max(0, Math.floor(Math.min(...pts.map((p) => p.y))));
    const x1 = Math.min(W, Math.ceil(Math.max(...pts.map((p) => p.x)))), y1 = Math.min(H, Math.ceil(Math.max(...pts.map((p) => p.y))));
    const w = x1 - x0, h = y1 - y0;
    return {
      x: x0, y: y0, w, h,
      extra: { shape: 'custom' as const, points: pts.map((p) => [Math.min(1, Math.max(0, (p.x - x0) / w)), Math.min(1, Math.max(0, (p.y - y0) / h))] as [number, number]) },
    };
  };

  // Connectors cut into the ring at fixed places; only East lift and West stairs continue up to 5F.
  const links = [
    { label: 'North escalator (up)', type: 'escalator' as const, span: 3, deg: 262, direction: 'up' as const, toTop: false },
    { label: 'North escalator (down)', type: 'escalator' as const, span: 3, deg: 271, direction: 'down' as const, toTop: false },
    { label: 'South escalator (up)', type: 'escalator' as const, span: 3, deg: 82, direction: 'up' as const, toTop: false },
    { label: 'South escalator (down)', type: 'escalator' as const, span: 3, deg: 91, direction: 'down' as const, toTop: false },
    { label: 'East lift', type: 'elevator' as const, span: 3.5, deg: 335, direction: 'both' as const, color: '#3fa7a0', toTop: true },
    { label: 'West stairs', type: 'stairs' as const, span: 3.5, deg: 165, direction: 'both' as const, toTop: true },
  ].map((c) => ({ ...c, s: sAtDeg(c.deg), linkId: randomUUID() }));
  /** Free stretches of ring between connectors, as [start, end] arc lengths (end may pass RING). */
  const arcsBetween = (list: typeof links, pad = 0) => {
    const slots = list.map((c) => [c.s - c.span / 2 - pad, c.s + c.span / 2 + pad]).sort((p, q) => p[0] - q[0]);
    return slots.map((sl, i) => {
      const next = slots[(i + 1) % slots.length];
      return [sl[1], next[0] + (i === slots.length - 1 ? RING : 0)] as [number, number];
    });
  };
  const freeArcs = arcsBetween(links);
  const topLinks = links.filter((c) => c.toTop);
  const TOP_CORRIDOR_PAD = 1.5; // extra arc width on each side so both 5F Garden path corridors stay wide
  const topArcs = arcsBetween(topLinks, TOP_CORRIDOR_PAD);

  // Palm Court Hotel G (lobby): tall tower in back, reception desk, lobby walkways and east entrance doorway.
  const hotelDoorLink = randomUUID();
  add(hotelG.id, 'obstacle', 0, 0, 7, 5, { label: 'Hotel tower', height: 45, color: '#7d8a99' });
  add(hotelG.id, 'room', 7, 0, 5, 5, {
    label: 'Hotel reception', categoryId: catOf('Services').id, color: catOf('Services').color, height: 3.5,
    brand: '', description: 'Palm Court Hotel front desk, guest check-in and concierge.',
  });
  add(hotelG.id, 'walkway', 0, 5, 12, 3, { label: 'Hotel lobby' });
  add(hotelG.id, 'walkway', 0, 8, 11, 2, { label: 'Hotel lobby' });
  const hotelDoor = add(hotelG.id, 'doorway', 11, 8, 1, 2, { label: 'Hotel entrance', linkId: hotelDoorLink });
  const hotelDoorSite = blockSiteRect(map, hotelG, hotelDoor);

  const room = (floorId: string, [name, c, , , height, brand]: Item, x: number, y: number, w: number, h: number, i: number, extra: Partial<Block> = {}) => {
    const cat = catOf(c);
    const lines = BLURB[c] ?? [''];
    return add(floorId, 'room', x, y, w, h, {
      label: name, categoryId: cat.id, color: shade(cat.color, i), height,
      brand: brand ?? (['Restrooms', 'Services'].includes(c) || /entrance|restroom/i.test(name) ? '' : name),
      description: lines[blurbN++ % lines.length], ...extra,
    });
  };

  const topIndex = mallFloors.length - 1;
  /** G rides tall enough to reach the 5F garden (5 storeys of 5 m, plus a top above the garden). */
  const towers: Block[] = [];
  mallFloors.forEach((floor, fi) => {
    // Walkways reach every cell that touches the floor (trimmed smoothly at the outline).
    const onFloor = (x: number, y: number) => [[0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]].every(([a, b]) => floorContains(floor, x + a, y + b));
    const walkZone: Zone = (x, y) => cellTouchesFloor(floor, x, y);
    const p = placer(walkZone);
    /** Marks the cells a shaped block covers completely as taken (walkway runs on under its curved edge). */
    const claim = (b: Block) => {
      const covers = blockCellFull(b, floor);
      for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (covers(x, y)) p.taken[y][x] = true;
    };
    const floorLinks = fi === topIndex ? topLinks : links;
    for (const c of floorLinks) {
      const sc = sector(c.s - c.span / 2, c.s + c.span / 2);
      claim(add(floor.id, c.type, sc.x, sc.y, sc.w, sc.h, { label: c.label, linkId: c.linkId, direction: c.direction, ...sc.extra, ...(c.color ? { color: c.color } : {}) }));
    }
    const shop = (it: Item, s0: number, s1: number, i: number) => {
      const sc = sector(s0, s1);
      claim(room(floor.id, it, sc.x, sc.y, sc.w, sc.h, i, sc.extra));
    };

    if (fi === 0) {
      // G: the theme park fills the middle; entrances, food and the hotel doorway stand in the ring.
      G_PARK.forEach(([it, u, v], i) => {
        const t = world(u, v);
        const [, , w, h, height] = it;
        const spot = p.find(w, h, (x, y) => zones.park(x, y) && onFloor(x, y), t.x, t.y);
        if (!spot) return;
        const tall = height >= TOWER_HEIGHT;
        const b = room(floor.id, it, spot[0], spot[1], w, h, i, tall ? { shape: 'oval' } : {});
        if (tall) towers.push(b);
        p.mark(spot[0], spot[1], w, h);
      });
      G_OUTER.forEach(([it, deg], i) => { const s = sAtDeg(deg), span = it[2] * 1.5; shop(it, s - span / 2, s + span / 2, i); });
      // Linked doorway to Palm Court Hotel, covering the exact same site cells as the hotel's east doorway.
      const dw = hotelDoorSite.x1 - hotelDoorSite.x0, dh = hotelDoorSite.y1 - hotelDoorSite.y0;
      add(floor.id, 'doorway', hotelDoorSite.x0, hotelDoorSite.y0, dw, dh, { label: 'Hotel entrance', linkId: hotelDoorLink });
      p.mark(hotelDoorSite.x0, hotelDoorSite.y0, dw, dh);
    } else if (fi === topIndex) {
      // 5F: private residences ring from the park edge to the outer wall, split into curved blocks around the two corridors.
      const PARTS = 3;
      for (const [a, b] of topArcs) {
        for (let k = 0; k < PARTS; k++) {
          const sc = sector(a + ((b - a) * k) / PARTS, a + ((b - a) * (k + 1)) / PARTS, PARK);
          claim(add(floor.id, 'obstacle', sc.x, sc.y, sc.w, sc.h, {
            label: 'Residences (private)', height: 6, color: '#9c968d', ...sc.extra,
          }));
        }
      }
      // Central garden inside the park ellipse: destination rooms, planted beds, and the tops of the two drop towers from G.
      F5_ROOMS.forEach(({ item, u, v, color, description }, i) => {
        const t = world(u, v);
        const [, , w, h] = item;
        const spot = p.find(w, h, (x, y) => zones.park(x, y) && onFloor(x, y), t.x, t.y);
        if (!spot) return;
        room(floor.id, item, spot[0], spot[1], w, h, i, { description, ...(color ? { color } : {}) });
        p.mark(spot[0], spot[1], w, h);
      });
      // The two drop towers come up from the park on G: keep their footprint free of garden paths.
      for (const t of towers) {
        claim(add(floor.id, 'obstacle', t.x, t.y, t.w, t.h, { label: '', height: 0.05, color: t.color, shape: 'oval' }));
      }
      for (const ob of F5_OBSTACLES) {
        const t = world(ob.u, ob.v);
        const spot = p.find(ob.w, ob.h, (x, y) => zones.park(x, y) && onFloor(x, y), t.x, t.y);
        if (!spot) continue;
        // Claim full cells only so Central garden walkways tuck neatly under the curved oval edges.
        claim(add(floor.id, 'obstacle', spot[0], spot[1], ob.w, ob.h, {
          label: ob.label, height: ob.height, color: ob.color, shape: 'oval',
        }));
      }
    } else {
      // 1F–4F: a continuous ring of shops around the open middle (the park shows through it).
      const { items, gap } = RING_FLOORS[fi - 1];
      const total = items.reduce((n, it) => n + it[2] + gap, 0);
      const free = freeArcs.reduce((n, [a, b]) => n + (b - a), 0);
      // Each shop goes to the free stretch holding its share of the ring, then each stretch is shared out exactly.
      const groups: Item[][] = freeArcs.map(() => []);
      let acc = 0;
      items.forEach((it) => {
        const mid = ((acc + (it[2] + gap) / 2) / total) * free;
        acc += it[2] + gap;
        let run = 0, k = 0;
        while (k < freeArcs.length - 1 && run + (freeArcs[k][1] - freeArcs[k][0]) < mid) { run += freeArcs[k][1] - freeArcs[k][0]; k++; }
        groups[k].push(it);
      });
      let n = 0;
      freeArcs.forEach(([a, b], k) => {
        const group = groups[k];
        if (!group.length) return;
        const weight = group.reduce((m, it) => m + it[2] + gap, 0);
        const unit = (b - a) / weight;
        let s = a + (gap * unit) / 2;
        for (const it of group) {
          const len = it[2] * unit;
          shop(it, s, s + len, n++);
          s += len + gap * unit;
        }
      });
    }
    // Walkways: every walkable cell not taken, merged into rectangles.
    if (fi === topIndex) {
      // On 5F, keep Central garden (inside PARK) and Garden path (the two lift/stairs corridors) separate and
      // skip outer-rim slivers behind the private residences ring.
      const inGarden = (x: number, y: number) => {
        const { u, v } = local(x, y);
        return (u / (PARK.a + 0.8)) ** 2 + (v / (PARK.b + 0.8)) ** 2 <= 1;
      };
      const linkAngles = topLinks.map((c) => Math.atan2(Math.sin(tAtS(c.s)), Math.cos(tAtS(c.s))));
      const inCorridor = (x: number, y: number) => {
        const { u, v } = local(x, y);
        const t = Math.atan2(v / MID.b, u / MID.a);
        return linkAngles.some((ct) => {
          const d = Math.abs(t - ct);
          return Math.min(d, 2 * Math.PI - d) < 0.25;
        });
      };
      const gardenMask = Array.from({ length: H }, (_, y) =>
        Array.from({ length: W }, (_, x) => walkZone(x, y) && !p.taken[y][x] && inGarden(x, y)));
      const corridorMask = Array.from({ length: H }, (_, y) =>
        Array.from({ length: W }, (_, x) => walkZone(x, y) && !p.taken[y][x] && !gardenMask[y][x] && inCorridor(x, y)));
      for (const r of maskToRects(gardenMask)) add(floor.id, 'walkway', r.x, r.y, r.w, r.h, { label: 'Central garden' });
      for (const r of maskToRects(corridorMask)) add(floor.id, 'walkway', r.x, r.y, r.w, r.h, { label: 'Garden path' });
    } else {
      const mask = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => walkZone(x, y) && !p.taken[y][x]));
      for (const r of maskToRects(mask)) {
        const { u, v } = local(r.x + r.w / 2 - 0.5, r.y + r.h / 2 - 0.5);
        const label = (u / PARK.a) ** 2 + (v / PARK.b) ** 2 <= 1 ? 'Park plaza'
          : (u / BALCONY.a) ** 2 + (v / BALCONY.b) ** 2 <= 1 ? 'Promenade' : 'Outer concourse';
        add(floor.id, 'walkway', r.x, r.y, r.w, r.h, { label });
      }
    }
  });

  return map;
}
