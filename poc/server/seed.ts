import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Category, MapData } from '../src/core/types.ts';
import { CATEGORY_PRESETS, DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { demoMall as roundMall } from './mallSeed.ts';
import { floorContains } from '../src/core/shape.ts';
import { findRoute } from '../src/core/pathfinder.ts';
import { demoOasis as oasisLayout } from './oasisSeed.ts';
import { demoFoodHall as foodHallLayout } from './foodHallSeed.ts';
import { demoSouq } from './souqSeed.ts';
import { demoBuildHelpers } from './buildHelpersSeed.ts';
import { demoRiversideCampus } from './riversideSeed.ts';
import { demoCrescentLane } from './crescentSeed.ts';
import { demoBuilderYard } from './builderSeed.ts';
import { demoLanternQuay } from './lanternSeed.ts';
import { demoCopperleafStudios } from './mergeSeed.ts';
import { applyMedia } from './media.ts';
import { blockCellTest } from '../src/core/blockShape.ts';

/** Small builder shared by the demos. */
function builder() {
  const blocks: Block[] = [];
  const add = (
    floorId: string, type: BlockType, x: number, y: number, w: number, h: number,
    extra: Partial<Block> = {},
  ) => {
    const b: Block = {
      id: randomUUID(), floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type],
      linkId: null, direction: 'both', ...extra,
    };
    blocks.push(b);
    return b;
  };
  return { blocks, add };
}

/** Categories from a preset (or a custom list), plus a lookup by name. */
function categories(list: { name: string; color: string }[]) {
  const cats: Category[] = list.map((c) => ({ ...c, id: randomUUID() }));
  const cat = (name: string) => cats.find((c) => c.name === name)!.id;
  return { cats, cat };
}

/** Every demo: an office, a mall, a theme park, the oasis, the food hall, the souq, the build helpers arcade, Riverside Campus, Crescent Lane, Builder Yard, Lantern Quay and Copperleaf Studios. */
export const demoMaps = () => [demoOffice(), demoMall(), demoThemePark(), demoOasis(), demoFoodHall(), demoSouq(), demoBuildHelpers(), demoRiversideCampus(), demoCrescentLane(), demoBuilderYard(), demoLanternQuay(), demoCopperleafStudios()].map(applyMedia);
export { demoSouq, demoBuildHelpers, demoRiversideCampus, demoCrescentLane, demoBuilderYard, demoLanternQuay, demoCopperleafStudios };

/** A food hall whose areas are block groups (plan 01), with a screen on each floor. */
export function demoFoodHall(): MapData {
  const map = foodHallLayout();
  addRandomKiosks(map, 1, (f) => f.name.split(" ")[0]);
  return map;
}

/** Oval mall around an indoor theme park, with a 5F garden and a hotel beside it (layout only; names are made up). Screens on the mall floors only: G-1, 1F-1, … 5F-1. */
export function demoOasis(): MapData {
  const map = oasisLayout();
  // The hotel lobby is only a sample entrance: no screens there.
  addRandomKiosks(map, 2, (f) => f.name.split(' ')[0], (f) => !f.buildingId);
  return map;
}

/** A two-floor office: corridors, rooms, linked stairs and an escalator. */
export function demoOffice(): MapData {
  const g = randomUUID();
  const f2 = randomUUID();
  const escLink = randomUUID();
  const stairLink = randomUUID();
  const blocks: Block[] = [];
  const add = (
    floorId: string, type: BlockType, x: number, y: number, w: number, h: number,
    extra: Partial<Block> = {},
  ) => blocks.push({
    id: randomUUID(), floorId, type, x, y, w, h, ...TYPE_DEFAULTS[type],
    linkId: null, direction: 'both', ...extra,
  });

  for (const f of [g, f2]) {
    add(f, 'walkway', 2, 12, 36, 4, { label: 'Main corridor' });
    add(f, 'walkway', 18, 4, 4, 8, { label: 'North hall' });
    add(f, 'walkway', 18, 16, 4, 8, { label: 'South hall' });
    add(f, 'escalator', 38, 12, 2, 4, { label: 'East escalator', linkId: escLink });
    add(f, 'stairs', 18, 1, 4, 3, { label: 'North stairs', linkId: stairLink });
  }

  const { cats, cat } = categories(CATEGORY_PRESETS.Office);
  add(g, 'room', 2, 16, 10, 8, { label: 'Lobby', color: '#c98b6b', categoryId: cat('Facilities') });
  add(g, 'room', 10, 6, 7, 6, { label: 'Restrooms', color: '#7f9cb3', categoryId: cat('Facilities') });
  add(g, 'room', 24, 5, 10, 7, { label: 'Shop', color: '#8fae6f', categoryId: cat('Facilities') });
  add(g, 'room', 24, 16, 10, 7, { label: 'Cafe', color: '#d1a54a', categoryId: cat('Pantry') });
  add(g, 'obstacle', 8, 13, 1, 1, { label: 'Pillar' });
  add(g, 'obstacle', 30, 14, 1, 1, { label: 'Pillar' });

  add(f2, 'room', 2, 4, 10, 8, { label: 'Room 201', color: '#6c8ebf', categoryId: cat('Offices') });
  add(f2, 'room', 24, 5, 10, 7, { label: 'Room 202', color: '#9a7fbf', categoryId: cat('Management') });
  add(f2, 'room', 4, 16, 12, 8, { label: 'Conference', color: '#bf6c7a', categoryId: cat('Meeting rooms') });
  add(f2, 'room', 24, 16, 12, 6, { label: 'Lounge', color: '#5fa8a0', categoryId: cat('Pantry') });

  const map: MapData = {
    id: randomUUID(),
    name: 'Demo office',
    settings: { ...DEFAULT_SETTINGS, categories: cats },
    floors: [
      { id: g, name: 'Ground floor', level: 0, gridW: 40, gridH: 28, visible: true },
      { id: f2, name: 'Floor 2', level: 1, gridW: 40, gridH: 28, visible: true },
    ],
    blocks,
  };
  addRandomKiosks(map, 2);
  return map;
}

/**
 * Adds `perFloor` screens at random walkway cells on every floor (never on stairs,
 * escalators or obstacles, and never two in the same spot). Returns the new blocks.
 */
export function addRandomKiosks(
  map: MapData, perFloor = 2, codeOf?: (floor: MapData['floors'][number]) => string,
  onFloor: (floor: MapData['floors'][number]) => boolean = () => true,
): Block[] {
  const added: Block[] = [];
  for (const floor of map.floors.filter(onFloor)) {
    const blocks = map.blocks.filter((b) => b.floorId === floor.id);
    const tests = new Map(blocks.map((b) => [b, blockCellTest(b, floor)]));
    const covers = (b: Block, x: number, y: number) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h && tests.get(b)!(x, y);
    const cells: [number, number][] = [];
    for (const b of blocks.filter((b) => b.type === 'walkway')) {
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) {
          if (!blocks.some((o) => o.type !== 'walkway' && covers(o, x, y)) && floorContains(floor, x + 0.5, y + 0.5)) cells.push([x, y]);
        }
      }
    }
    const code = codeOf ? codeOf(floor) : floor.level === 0 ? 'G' : String(floor.level + 1);
    const existing = blocks.filter((b) => b.type === 'kiosk').length;
    for (let i = 0; i < perFloor && cells.length; i++) {
      const [x, y] = cells.splice(Math.floor(Math.random() * cells.length), 1)[0];
      // Skip pockets cut off from the rest (e.g. behind a row of stores): the screen must reach a place.
      const probe: Block = { id: randomUUID(), floorId: floor.id, type: 'kiosk', x, y, w: 1, h: 1, ...TYPE_DEFAULTS.kiosk, linkId: null, direction: 'both' };
      const target = map.blocks.find((b) => b.type === 'room');
      if (target && !findRoute({ ...map, blocks: [...map.blocks, probe] }, probe.id, target.id, { avoidStairs: false }).found) { i--; continue; }
      // Keep screens apart: drop nearby candidates.
      for (let j = cells.length - 1; j >= 0; j--) if (Math.abs(cells[j][0] - x) + Math.abs(cells[j][1] - y) < 6) cells.splice(j, 1);
      const block: Block = {
        id: randomUUID(), floorId: floor.id, type: 'kiosk', x, y, w: 1, h: 1,
        ...TYPE_DEFAULTS.kiosk, label: `Screen ${code}-${existing + i + 1}`, linkId: null, direction: 'both',
      };
      map.blocks.push(block);
      added.push(block);
    }
  }
  return added;
}

/** A big round mall on three levels (see mallSeed.ts), with three screens per level. */
export function demoMall(): MapData {
  const map = roundMall();
  addRandomKiosks(map, 3);
  return map;
}

/**
 * A theme park: one big ground level and a small Sky deck reached by the tower stairs or lift.
 * The deck is "show only when needed", so visitors see just the park unless they are up there
 * or heading there.
 */
export function demoThemePark(): MapData {
  const park = randomUUID();
  const deck = randomUUID();
  const towerStairs = randomUUID();
  const towerLift = randomUUID();
  const { blocks, add } = builder();
  const { cats, cat } = categories([
    { name: 'Rides', color: '#e5484d' },
    { name: 'Shows', color: '#d65db1' },
    { name: 'Food', color: '#e0a23b' },
    { name: 'Shops', color: '#5b8def' },
    { name: 'Services', color: '#4fb3a9' },
  ]);
  const place = (f: string, x: number, y: number, w: number, h: number, label: string, c: string, color: string, height = 3) =>
    add(f, 'room', x, y, w, h, { label, color, categoryId: cat(c), height });

  // Paths: an outer loop, a central avenue and a middle cross path.
  add(park, 'walkway', 6, 6, 48, 3, { label: 'North path' });
  add(park, 'walkway', 6, 9, 3, 22, { label: 'West path' });
  add(park, 'walkway', 51, 9, 3, 22, { label: 'East path' });
  add(park, 'walkway', 6, 28, 22, 3, { label: 'South path west' });
  add(park, 'walkway', 32, 28, 22, 3, { label: 'South path east' });
  add(park, 'walkway', 28, 9, 4, 23, { label: 'Main avenue' });
  add(park, 'walkway', 9, 18, 19, 3, { label: 'Middle path west' });
  add(park, 'walkway', 32, 18, 19, 3, { label: 'Middle path east' });
  add(park, 'walkway', 26, 32, 8, 5, { label: 'Entrance plaza' });
  add(park, 'obstacle', 21, 10, 7, 7, { label: 'Lake', color: '#3b6f8f', height: 0.3 });

  place(park, 9, 9, 12, 9, 'Roller Coaster', 'Rides', '#e5484d', 3.5);
  place(park, 32, 9, 11, 9, 'Ferris Wheel', 'Rides', '#f06a6e', 8);
  place(park, 43, 9, 8, 9, 'Log Flume', 'Rides', '#d13b40', 4);
  place(park, 9, 21, 10, 7, 'Haunted House', 'Shows', '#b04496', 4);
  place(park, 19, 21, 9, 7, 'Carousel', 'Rides', '#f28b8e', 3);
  place(park, 32, 21, 10, 7, 'Stunt Show', 'Shows', '#d65db1', 3);
  place(park, 42, 21, 9, 7, 'Food Court', 'Food', '#e0a23b', 3);
  place(park, 16, 31, 10, 6, 'Gift Shop', 'Shops', '#5b8def', 3);
  place(park, 34, 31, 8, 5, 'First Aid', 'Services', '#4fb3a9', 2.5);
  place(park, 42, 31, 8, 5, 'Restrooms', 'Services', '#6cc3ba', 2.5);
  place(park, 26, 37, 8, 3, 'Main gate', 'Services', '#7fd0c7', 4);
  place(park, 3, 9, 3, 6, 'Ice Cream', 'Food', '#f0b95a', 2.5);

  // Observation tower in the north-west corner: stairs and a step-free lift up to the deck.
  for (const f of [park, deck]) {
    add(f, 'stairs', 3, 16, 3, 3, { label: 'Tower stairs', linkId: towerStairs });
    add(f, 'escalator', 3, 19, 3, 2, { label: 'Tower lift', linkId: towerLift, color: '#3fa7a0' });
  }
  add(deck, 'walkway', 6, 14, 8, 8, { label: 'Sky deck' });
  place(deck, 6, 10, 8, 4, 'Observation Deck', 'Rides', '#e5484d', 1.2);
  place(deck, 6, 22, 8, 2, 'Sky Cafe', 'Food', '#e0a23b', 1.5);

  const map: MapData = {
    id: randomUUID(),
    name: 'Demo theme park',
    settings: { ...DEFAULT_SETTINGS, categories: cats },
    floors: [
      { id: park, name: 'Park', level: 0, gridW: 58, gridH: 40, visible: true },
      { id: deck, name: 'Sky deck', level: 1, gridW: 20, gridH: 24, visible: true, onDemand: true },
    ],
    blocks,
  };
  addRandomKiosks(map, 3);
  return map;
}
