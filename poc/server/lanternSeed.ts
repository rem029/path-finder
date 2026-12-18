import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Building, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { blockSiteRect } from '../src/core/buildings.ts';
import { findProblems } from '../src/core/checks.ts';
import { applyTidyPlan, planTidyFloor } from '../src/core/walkways.ts';

/**
 * "Demo Lantern Quay" (plan 07): a harbour quarter with two layout levels — Quay (level 0, 60 × 36)
 * and an underground Concourse (level -1, 60 × 20, elevation -4) — showing the layout tree where
 * buildings sit on the layout floor named by `standsOn` and hold their own floor stacks.
 * Everything is made up.
 *
 * Buildings on Quay (`standsOn = Quay`, elevation 0):
 *   - Harbour Market at (4, 4), 16 × 12  → footprint [4, 20) × [4, 16)  (B1, G, 1F; G→Quay, B1→Concourse)
 *   - Lantern Hotel  at (24, 4), 14 × 12 → footprint [24, 38) × [4, 16) (G, 1F, 2F)
 *   - Ferry House    at (42, 4), 14 × 10 → footprint [42, 56) × [4, 14) (G)
 * Building on Concourse (`standsOn = Concourse`, elevation -4):
 *   - Station Hall   at (30, 2), 16 × 10 → footprint [30, 46) × [2, 12) (G)
 */

const QUAY_W = 60;
const QUAY_H = 36;
const CONCOURSE_W = 60;
const CONCOURSE_H = 20;

export function demoLanternQuay(): MapData {
  const map: MapData = {
    id: randomUUID(),
    name: 'Demo Lantern Quay',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4 },
    buildings: [],
    floors: [],
    blocks: [],
  };

  // ── Layout floors (no buildingId): street-level Quay and underground Concourse.
  const quay: Floor = { id: randomUUID(), name: 'Quay', level: 0, gridW: QUAY_W, gridH: QUAY_H, visible: true };
  const concourse: Floor = { id: randomUUID(), name: 'Concourse', level: -1, gridW: CONCOURSE_W, gridH: CONCOURSE_H, visible: true };
  map.floors.push(quay, concourse);

  // ── Buildings: three standing on Quay (elevation 0), one standing on Concourse (elevation -4).
  const harbourMarket: Building = { id: randomUUID(), name: 'Harbour Market', x: 4, y: 4, rotation: 0, elevation: 0, standsOn: quay.id };
  const lanternHotel: Building = { id: randomUUID(), name: 'Lantern Hotel', x: 24, y: 4, rotation: 0, elevation: 0, standsOn: quay.id };
  const ferryHouse: Building = { id: randomUUID(), name: 'Ferry House', x: 42, y: 4, rotation: 0, elevation: 0, standsOn: quay.id };
  const stationHall: Building = { id: randomUUID(), name: 'Station Hall', x: 30, y: 2, rotation: 0, elevation: -4, standsOn: concourse.id };
  map.buildings!.push(harbourMarket, lanternHotel, ferryHouse, stationHall);

  // ── Building floors.
  const hmB1: Floor = { id: randomUUID(), name: 'B1', level: -1, gridW: 16, gridH: 12, visible: true, buildingId: harbourMarket.id, walls: true };
  const hmG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 16, gridH: 12, visible: true, buildingId: harbourMarket.id, walls: true };
  const hm1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 16, gridH: 12, visible: true, buildingId: harbourMarket.id, walls: true };

  const lhG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 14, gridH: 12, visible: true, buildingId: lanternHotel.id, walls: true };
  const lh1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 14, gridH: 12, visible: true, buildingId: lanternHotel.id, walls: true };
  const lh2: Floor = { id: randomUUID(), name: '2F', level: 2, gridW: 14, gridH: 12, visible: true, buildingId: lanternHotel.id, walls: true };

  const fhG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 14, gridH: 10, visible: true, buildingId: ferryHouse.id, walls: true };
  const shG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 16, gridH: 10, visible: true, buildingId: stationHall.id, walls: true };

  map.floors.push(hmB1, hmG, hm1, lhG, lh1, lh2, fhG, shG);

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
    label: string, color: string, height = 3, description?: string,
  ) => add(floor, 'room', x, y, w, h, {
    label,
    color,
    height,
    ...(description ? { description } : {}),
  });

  /** Pairs a doorway on a building floor's edge with one on the outside layout floor at the same site rect. */
  const entrance = (inside: Floor, outside: Floor, label: string, x: number, y: number, w: number, h: number) => {
    const linkId = randomUUID();
    const d = add(inside, 'doorway', x, y, w, h, { label, linkId });
    const r = blockSiteRect(map, inside, d);
    add(outside, 'doorway', r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, { label, linkId });
    return r;
  };

  // ── Shared vertical links between Quay and Concourse (same site position, outside all footprints).
  const concourseEsc = randomUUID();
  const concourseStairs = randomUUID();

  // ── Quay (level 0, 60 × 36).
  add(quay, 'walkway', 1, 22, 58, 3, { label: 'Quay promenade', color: '#dfd6c3' });
  add(quay, 'kiosk', 20, 23, 1, 1, { label: 'Quay map' });

  room(quay, 8, 26, 5, 4, 'Lantern Kiosk', '#d98c5f', 2.8, 'Paper lanterns, harbour postcards and rainy-day ponchos.');
  room(quay, 24, 26, 7, 5, 'Boat Hire', '#4a90a4', 2.8, 'Wooden rowing skiffs and electric launches by the hour.');
  room(quay, 40, 26, 8, 5, 'Fish Steps Café', '#cc8b4b', 3.0, 'Fried whitebait, hot tea and harbour-wall seating.');

  add(quay, 'escalator', 48, 15, 2, 3, { label: 'Concourse escalator', linkId: concourseEsc });
  add(quay, 'stairs', 51, 15, 2, 3, { label: 'Concourse stairs', linkId: concourseStairs });
  add(quay, 'walkway', 48, 18, 5, 4, { label: 'Escalator plaza', color: '#dfd6c3' });

  // ── Concourse (level -1, 60 × 20, elevation -4).
  add(concourse, 'walkway', 8, 16, 46, 3, { label: 'Concourse', color: '#cfd4d8' });
  add(concourse, 'kiosk', 26, 17, 1, 1, { label: 'Concourse map' });

  room(concourse, 2, 16, 6, 3, 'Night Noodles', '#e07b53', 3.0, 'Steaming broth bowls served until the last ferry.');
  room(concourse, 54, 16, 4, 3, 'Umbrella Stand', '#5b8def', 2.8, 'Compact umbrellas, dry bags and rain capes.');
  room(concourse, 20, 2, 4, 4, 'Harbour News', '#7c9d6e', 3.0, 'Morning papers, tide tables and commuter snacks.');
  add(concourse, 'walkway', 20, 6, 4, 10, { label: 'News passage', color: '#cfd4d8' });

  add(concourse, 'escalator', 48, 15, 2, 3, { label: 'Concourse escalator', linkId: concourseEsc });
  add(concourse, 'stairs', 51, 15, 2, 3, { label: 'Concourse stairs', linkId: concourseStairs });

  // ── Harbour Market (16 × 12 at site 4, 4; B1, G, 1F). Reached from both Quay (G) and Concourse (B1).
  const hmLift = randomUUID();
  const hmStairs = randomUUID();
  for (const f of [hmB1, hmG, hm1]) {
    add(f, 'elevator', 1, 4, 2, 2, { label: 'Market lift', linkId: hmLift });
    add(f, 'stairs', 1, 6, 2, 3, { label: 'Market stairs', linkId: hmStairs });
  }

  const hmGEnt = entrance(hmG, quay, 'Market entrance', 7, 11, 2, 1);
  add(quay, 'walkway', hmGEnt.x0, hmGEnt.y1, hmGEnt.x1 - hmGEnt.x0, 22 - hmGEnt.y1, { label: 'Market path', color: '#dfd6c3' });

  // B1 south doorway opens directly onto the Concourse walkway (y = 16).
  entrance(hmB1, concourse, 'Market concourse door', 7, 11, 2, 1);

  room(hmB1, 4, 1, 5, 4, 'Cold Store Bar', '#5e8fb5', 3.0, 'Low-lit cellar bar serving harbour ales and small plates.');
  room(hmB1, 10, 1, 5, 4, 'Tide Clock Shop', '#c9a46a', 3.0, 'Mechanical tide dials, brass compasses and chart prints.');

  room(hmG, 4, 1, 4, 4, 'Fish Counter', '#4a90a4', 3.0, 'Day-boat catch packed on ice each morning.');
  room(hmG, 8, 1, 4, 4, 'Bread & Brine', '#d4a84f', 3.0, 'Sea-salt sourdough, smoked butter and pickled samphire.');
  room(hmG, 12, 1, 3, 4, 'Salt Cellar Deli', '#c97b63', 3.0, 'Tinned seafood, olives and picnic jars for the quay.');
  room(hmG, 11, 8, 4, 3, 'Spice Stall', '#b86d7d', 2.8);

  room(hm1, 4, 1, 6, 4, 'Net Loft Café', '#e08b44', 3.0, 'Upper-floor coffee bar overlooking the harbour basin.');
  room(hm1, 10, 1, 5, 4, 'Chart Room', '#7c9d6e', 3.0, 'Quiet reading room with historic coastal maps.');
  room(hm1, 10, 8, 5, 3, 'Rope Gallery', '#8c7ab8', 3.0);

  // ── Lantern Hotel (14 × 12 at site 24, 4; G, 1F, 2F).
  const lhLift = randomUUID();
  const lhStairs = randomUUID();
  for (const f of [lhG, lh1, lh2]) {
    add(f, 'elevator', 1, 4, 2, 2, { label: 'Hotel lift', linkId: lhLift });
    add(f, 'stairs', 1, 6, 2, 3, { label: 'Hotel stairs', linkId: lhStairs });
  }

  const lhEnt = entrance(lhG, quay, 'Hotel entrance', 6, 11, 2, 1);
  add(quay, 'walkway', lhEnt.x0, lhEnt.y1, lhEnt.x1 - lhEnt.x0, 22 - lhEnt.y1, { label: 'Hotel path', color: '#dfd6c3' });

  room(lhG, 4, 1, 5, 4, 'Reception', '#5b8def', 3.2, 'Check-in desk, luggage hold and harbour ferry timetables.');
  room(lhG, 9, 1, 4, 4, 'Harbour Bar', '#b86d7d', 3.2, 'Lantern-lit lounge serving coastal gin and warm chowder.');
  room(lhG, 9, 8, 4, 3, 'Reading Nook', '#c9a46a', 3.0);

  room(lh1, 4, 1, 9, 4, 'Lantern Rooms', '#8f7fd6', 3.2, 'Guest suites with shuttered windows facing the water.');
  room(lh1, 9, 8, 4, 3, 'Linen Lounge', '#59a39b', 3.0);

  room(lh2, 4, 1, 9, 5, 'Roof Terrace', '#7eb36a', 1.4, 'Open-air top deck with string lights and quay views.');
  room(lh2, 9, 8, 4, 3, 'Beacon Suite', '#d4a84f', 3.0);

  // ── Ferry House (14 × 10 at site 42, 4; G).
  // Placed west of the Concourse escalator (site x = 48..50) so the spur runs straight down to the promenade.
  const fhEnt = entrance(fhG, quay, 'Ferry entrance', 4, 9, 2, 1);
  add(quay, 'walkway', fhEnt.x0, fhEnt.y1, fhEnt.x1 - fhEnt.x0, 22 - fhEnt.y1, { label: 'Ferry path', color: '#dfd6c3' });

  room(fhG, 1, 1, 6, 4, 'Ticket Hall', '#4a78a8', 3.2, 'Single, return and island-hopper ferry passes.');
  room(fhG, 7, 1, 6, 4, 'Waiting Room', '#59a39b', 3.2, 'Heated benches with live departure boards.');

  // ── Station Hall (16 × 10 at site 30, 2 on Concourse, elevation -4; G).
  // Doorway at site x = 39..41 sits cleanly in the gap between Lantern Hotel (x1 = 38) and Ferry House (x0 = 42).
  const shEnt = entrance(shG, concourse, 'Station entrance', 9, 9, 2, 1);
  add(concourse, 'walkway', shEnt.x0, shEnt.y1, shEnt.x1 - shEnt.x0, 16 - shEnt.y1, { label: 'Station path', color: '#cfd4d8' });

  room(shG, 1, 1, 8, 4, 'Platforms', '#c9822b', 3.2, 'Underground coastal rail platforms 1 and 2.');
  room(shG, 9, 1, 6, 4, 'Ticket Office', '#5b8def', 3.2, 'Staffed rail window and smart-card top-ups.');

  // Tidy every floor, as the editor's Tidy walkways does: fill open space, trim under rooms and footprints.
  for (const f of map.floors) {
    applyTidyPlan(map, planTidyFloor(f, map.blocks.filter((b) => b.floorId === f.id), map));
  }

  const problems = findProblems(map);
  if (problems.length) {
    throw new Error(`Demo Lantern Quay has problems: ${problems.map((p) => p.text).join('; ')}`);
  }

  return map;
}
