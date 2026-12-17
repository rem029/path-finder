import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Building, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { blockSiteRect } from '../src/core/buildings.ts';

/**
 * "Riverside Campus" (plan 03, step 6): a multi-building demo with a site floor, three buildings
 * (one turned by 90°), floor & room walls, ground entrances, a 1F skybridge, lifts, stairs and
 * escalators. Everything is made up.
 *
 * Site (70 × 40):
 *   - North Tower (turn 0, 20 × 16) at site (6, 4)  → footprint [6, 26) × [4, 20)   (G, 1F, 2F)
 *   - South Tower (turn 1, 16 × 14) at site (30, 8) → footprint [30, 44) × [8, 24)  (G, 1F)
 *   - The Arcade  (turn 0, 20 × 22) at site (48, 5) → footprint [48, 68) × [5, 27)  (G, 1F)
 *   - Skybridge links North Tower 1F east edge [25, 26) × [11, 14) to South Tower 1F west edge [30, 31) × [11, 14).
 */

const SITE_W = 70;
const SITE_H = 40;

const CATS = [
  { name: 'Offices', color: '#5b8def' },
  { name: 'Meeting rooms', color: '#8f7fd6' },
  { name: 'Shops', color: '#d65db1' },
  { name: 'Food', color: '#e08b44' },
  { name: 'Services', color: '#4fb3a9' },
];

export function demoRiversideCampus(): MapData {
  const cats = CATS.map((c) => ({ ...c, id: randomUUID() }));
  const cat = (name: string) => cats.find((c) => c.name === name)!.id;
  const catColor = (name: string) => cats.find((c) => c.name === name)!.color;

  // ── Buildings (footprints do not overlap in site space).
  const northTower: Building = { id: randomUUID(), name: 'North Tower', x: 6, y: 4, turn: 0, elevation: 0 };
  const southTower: Building = { id: randomUUID(), name: 'South Tower', x: 30, y: 8, turn: 1, elevation: 0 };
  const arcade: Building = { id: randomUUID(), name: 'The Arcade', x: 48, y: 5, turn: 0, elevation: 0 };
  const buildings: Building[] = [northTower, southTower, arcade];

  // ── Floors.
  const site: Floor = { id: randomUUID(), name: 'Site', level: 0, gridW: SITE_W, gridH: SITE_H, visible: true, buildingId: null };

  const ntG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 20, gridH: 16, visible: true, buildingId: northTower.id, walls: true };
  const nt1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 20, gridH: 16, visible: true, buildingId: northTower.id, walls: true };
  const nt2: Floor = { id: randomUUID(), name: '2F', level: 2, gridW: 20, gridH: 16, visible: true, buildingId: northTower.id, walls: true };

  const stG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 16, gridH: 14, visible: true, buildingId: southTower.id, walls: true };
  const st1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 16, gridH: 14, visible: true, buildingId: southTower.id, walls: true };

  const arG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 20, gridH: 22, visible: true, buildingId: arcade.id, walls: true };
  const ar1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 20, gridH: 22, visible: true, buildingId: arcade.id, walls: true };

  const floors: Floor[] = [site, ntG, nt1, nt2, stG, st1, arG, ar1];
  const blocks: Block[] = [];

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
    blocks.push(b);
    return b;
  };

  const room = (
    floor: Floor, category: string, label: string, description: string,
    x: number, y: number, w: number, h: number, extra: Partial<Block> = {},
  ) => add(floor, 'room', x, y, w, h, {
    label,
    description,
    categoryId: cat(category),
    color: catColor(category),
    height: 3.2,
    ...extra,
  });

  // Temporary map reference used for toSite / blockSiteRect when pairing ground entrances.
  const map: MapData = {
    id: randomUUID(),
    name: 'Riverside Campus',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4, categories: cats },
    buildings,
    floors,
    blocks,
  };

  /** Adds a doorway on a building's ground floor and a matching site doorway on the exact same site cells. */
  const addEntrance = (floor: Floor, label: string, x: number, y: number, w: number, h: number) => {
    const linkId = randomUUID();
    const inside = add(floor, 'doorway', x, y, w, h, { label, linkId });
    const rect = blockSiteRect(map, floor, inside);
    add(site, 'doorway', rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0, { label, linkId });
    return rect;
  };

  // ── Site floor: River walk, outdoor places, spurs to each building, pond and planters.
  add(site, 'walkway', 2, 32, 66, 3, {
    label: 'River walk',
    color: '#dfd6c3',
    description: 'Tree-lined garden path running along the south riverbank, linking the gate to all three buildings.',
  });

  room(site, 'Services', 'Main gate', 'Campus main entrance, bike racks and visitor information desk.', 32, 35, 6, 4, { height: 2.6 });
  room(site, 'Food', 'Boathouse café', 'Espresso, baked goods and riverside deck seating.', 6, 35, 8, 4, { height: 2.8, walls: true });
  room(site, 'Services', 'Picnic lawn', 'Shaded grassy lawn with benches overlooking the river.', 50, 35, 12, 4, { color: '#7eb36a', height: 0.25 });

  // Outdoor obstacles: a lily pond and landscaped planters.
  add(site, 'obstacle', 22, 24, 9, 6, {
    label: 'Lily pond',
    shape: 'oval',
    color: '#5c9ec4',
    height: 0.3,
    description: 'Shallow ornamental pond framed by reeds and stepping stones.',
  });
  add(site, 'obstacle', 6, 27, 5, 3, { label: 'West planter', color: '#5d8a55', height: 0.8 });
  add(site, 'obstacle', 43, 28, 5, 3, { label: 'Courtyard planter', color: '#5d8a55', height: 0.8 });
  add(site, 'obstacle', 22, 36, 5, 2, { label: 'Gate planter', color: '#5d8a55', height: 0.7 });

  // ── North Tower (turn 0, 20 × 16, G / 1F / 2F).
  const ntLift = randomUUID();
  const ntStairs = randomUUID();
  const skybridge = randomUUID();

  // Ground floor entrance at local (8, 15, 4, 1) → site (14, 19, 4, 1), spur runs y = 20..31 to River walk.
  const ntEnt = addEntrance(ntG, 'North Tower entrance', 8, 15, 4, 1);
  add(site, 'walkway', ntEnt.x0, ntEnt.y1, ntEnt.x1 - ntEnt.x0, 32 - ntEnt.y1, { label: 'North Tower path', color: '#dfd6c3' });

  for (const fl of [ntG, nt1, nt2]) {
    add(fl, 'elevator', 1, 5, 3, 3, { label: 'North lift', linkId: ntLift });
    add(fl, 'stairs', 1, 8, 3, 3, { label: 'North stairs', linkId: ntStairs });
  }

  // North Tower G: lobby, reception, mailroom and coffee counter.
  add(ntG, 'walkway', 4, 6, 15, 4, { label: 'North lobby', description: 'Double-height main lobby of North Tower.' });
  add(ntG, 'walkway', 8, 10, 4, 5, { label: 'North lobby' });
  room(ntG, 'Services', 'North Reception', 'Front desk, visitor passes and building directory.', 4, 1, 7, 5);
  room(ntG, 'Services', 'Security & Badges', 'Contractor sign-in and access card issue.', 11, 1, 8, 5, { walls: true });
  room(ntG, 'Services', 'Mail & Print', 'Parcel lockers, copying and binding station.', 1, 11, 7, 4, { walls: true });
  room(ntG, 'Food', 'Lobby Coffee', 'Quick filter coffee and morning pastries.', 12, 10, 7, 5);

  // North Tower 1F: meeting rooms, offices and the east skybridge to South Tower 1F.
  add(nt1, 'walkway', 4, 6, 15, 4, { label: 'North 1F corridor' });
  add(nt1, 'doorway', 19, 7, 1, 3, { label: 'Skybridge', linkId: skybridge });
  room(nt1, 'Meeting rooms', 'Kestrel Room', 'Eight-seat meeting room with whiteboard wall.', 4, 1, 7, 5, { walls: true });
  room(nt1, 'Offices', 'Studio 1A', 'Open workspace for the planning and mapping team.', 11, 1, 8, 5, { walls: true });
  room(nt1, 'Meeting rooms', 'Heron Room', 'Quiet four-seat room for calls and interviews.', 4, 10, 7, 5, { walls: true });
  room(nt1, 'Offices', 'Product Desk', 'Shared desks and prototyping benches.', 11, 10, 8, 5);

  // North Tower 2F: upper offices and boardroom.
  add(nt2, 'walkway', 4, 6, 15, 4, { label: 'North 2F corridor' });
  room(nt2, 'Offices', 'Studio 2B', 'Bright corner office for design and architecture.', 4, 1, 7, 5, { walls: true });
  room(nt2, 'Meeting rooms', 'Osprey Boardroom', 'Large sixteen-seat boardroom overlooking the river.', 11, 1, 8, 5, { walls: true });
  room(nt2, 'Offices', 'Alder Suite', 'Quiet project office with acoustic booths.', 4, 10, 7, 5);
  room(nt2, 'Offices', 'Research Desk', 'Library tables and reference archives.', 11, 10, 8, 5, { walls: true });

  // ── South Tower (turn 1, 16 × 14, G / 1F).
  // Under turn 1 at (30, 8): local (x, y) → site (44 - y, 8 + x).
  // Local east edge (x = 15..16) faces SOUTH on site; local south edge (y = 13..14) faces WEST toward North Tower.
  const stLift = randomUUID();
  const stStairs = randomUUID();

  // Ground floor entrance at local (15, 5, 1, 4) → site (35, 23, 4, 1), spur runs y = 24..31 to River walk.
  const stEnt = addEntrance(stG, 'South Tower entrance', 15, 5, 1, 4);
  add(site, 'walkway', stEnt.x0, stEnt.y1, stEnt.x1 - stEnt.x0, 32 - stEnt.y1, { label: 'South Tower path', color: '#dfd6c3' });

  for (const fl of [stG, st1]) {
    add(fl, 'elevator', 1, 4, 2, 3, { label: 'South lift', linkId: stLift });
    add(fl, 'stairs', 1, 7, 2, 3, { label: 'South stairs', linkId: stStairs });
  }

  // South Tower G: lobby, reception, lounge and espresso bar.
  add(stG, 'walkway', 3, 5, 12, 4, { label: 'South lobby', description: 'Sunlit ground lobby linking the courtyard to the lift and stairs.' });
  room(stG, 'Services', 'South Reception', 'Welcome desk and meeting check-in for South Tower.', 9, 1, 6, 4);
  room(stG, 'Services', 'Visitor Lounge', 'Soft seating and charging tables for guests.', 3, 1, 6, 4, { walls: true });
  room(stG, 'Food', 'Espresso Bar', 'Freshly roasted coffee and light snacks.', 3, 9, 6, 4);
  room(stG, 'Services', 'Locker Room', 'Day lockers, showers and cycle gear storage.', 9, 9, 6, 4, { walls: true });

  // South Tower 1F: offices, meeting rooms and skybridge doorway at local (3, 13, 3, 1) → site (30, 11, 1, 3).
  add(st1, 'walkway', 3, 5, 12, 4, { label: 'South 1F corridor' });
  add(st1, 'walkway', 3, 9, 3, 4, { label: 'Skybridge approach' });
  add(st1, 'doorway', 3, 13, 3, 1, { label: 'Skybridge', linkId: skybridge });
  room(st1, 'Offices', 'Wren Studio', 'Team workspace facing the central courtyard.', 3, 1, 6, 4, { walls: true });
  room(st1, 'Meeting rooms', 'Finch Room', 'Six-seat seminar room with video screen.', 9, 1, 6, 4, { walls: true });
  room(st1, 'Offices', 'Riverview Office', 'Shared desks with views down the river walk.', 6, 9, 5, 4);
  room(st1, 'Meeting rooms', 'Cedar Room', 'Compact huddle room near the south lobby.', 11, 9, 4, 4);

  // ── The Arcade (turn 0, 20 × 22, G / 1F): small two-floor mall with 8 shops and a food corner.
  const arEscUp = randomUUID();
  const arEscDown = randomUUID();
  const arLift = randomUUID();

  // Ground floor entrance at local (8, 21, 4, 1) → site (56, 26, 4, 1), spur runs y = 27..31 to River walk.
  const arEnt = addEntrance(arG, 'Arcade entrance', 8, 21, 4, 1);
  add(site, 'walkway', arEnt.x0, arEnt.y1, arEnt.x1 - arEnt.x0, 32 - arEnt.y1, { label: 'Arcade path', color: '#dfd6c3' });

  for (const fl of [arG, ar1]) {
    add(fl, 'walkway', 1, 5, 18, 3, { label: fl === arG ? 'Food corner walk' : 'Upper gallery walk' });
    add(fl, 'walkway', 4, 17, 3, 3, { label: 'Arcade lift lobby' });
    add(fl, 'elevator', 1, 17, 3, 3, { label: 'Arcade lift', linkId: arLift });
    add(fl, 'escalator', 9, 10, 2, 3, { label: 'Arcade escalator (up)', linkId: arEscUp, direction: 'up' });
    add(fl, 'escalator', 9, 14, 2, 3, { label: 'Arcade escalator (down)', linkId: arEscDown, direction: 'down' });
  }
  add(arG, 'walkway', 7, 8, 6, 13, { label: 'Arcade concourse', description: 'Glass-roofed shopping street leading to the food corner.' });
  add(ar1, 'walkway', 7, 8, 6, 12, { label: 'Upper concourse', description: 'Open balcony overlooking the Arcade concourse.' });

  // The Arcade G: food corner along the north end, four shops and restrooms.
  room(arG, 'Food', 'Bramble Bakery', 'Sourdough loaves, tarts and cinnamon buns.', 1, 1, 6, 4);
  room(arG, 'Food', 'Harbour Kitchen', 'Hot bowls, grilled flatbreads and seasonal soups.', 7, 1, 6, 4);
  room(arG, 'Food', 'Citrus Juice Bar', 'Cold-pressed juices, smoothies and iced teas.', 13, 1, 6, 4);
  room(arG, 'Shops', 'Linden Books', 'Independent bookshop with maps, fiction and stationery.', 1, 8, 6, 5, { walls: true });
  room(arG, 'Shops', 'Moss & Clay', 'Handmade stoneware, planters and dried florals.', 1, 13, 6, 4);
  room(arG, 'Shops', 'Northstar Goods', 'Everyday backpacks, flasks and outdoor basics.', 13, 8, 6, 5, { walls: true });
  room(arG, 'Shops', 'Salt & Linen', 'Woven table linens, towels and apothecary soaps.', 13, 13, 6, 4);
  room(arG, 'Services', 'Arcade Restrooms', 'Accessible restrooms and baby changing room.', 13, 17, 6, 4, { walls: true });

  // The Arcade 1F: four upper shops, a lounge and a gallery café.
  room(ar1, 'Shops', 'Thread & Loom', 'Small-batch knitwear, scarves and studio textiles.', 1, 1, 9, 4, { walls: true });
  room(ar1, 'Shops', 'Pebble Homeware', 'Minimalist lamps, rugs and kitchen tools.', 10, 1, 9, 4);
  room(ar1, 'Shops', 'Paper & Ink', 'Fountain pens, notebooks and risograph prints.', 1, 8, 6, 5, { walls: true });
  room(ar1, 'Shops', 'Sunlit Optics', 'Independent eyewear frames and lens fittings.', 1, 13, 6, 4);
  room(ar1, 'Services', 'Gallery Lounge', 'Quiet seating alcove overlooking the concourse.', 13, 8, 6, 5);
  room(ar1, 'Services', 'Parcel Point', 'Click-and-collect desk and gift wrapping.', 13, 13, 6, 4, { walls: true });
  room(ar1, 'Food', 'Terrace Café', 'Specialty teas, cakes and balcony tables.', 13, 17, 6, 4);

  return map;
}
