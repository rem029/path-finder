import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Building, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, DROP_SIZE, TYPE_DEFAULTS } from '../src/core/types.ts';
import { findProblems } from '../src/core/checks.ts';
import { checkFit, fitMessage } from '../src/core/placement.ts';
import { blockTargets, snapRect } from '../src/core/snap.ts';
import { applyTidyPlan, planTidyFloor } from '../src/core/walkways.ts';

/**
 * "Demo Builder Yard" (plan 06): a makers' yard built only with Place mode — edge-snapped shop
 * rows, scaled and turned plaza rooms, walled workshops with custom doors, and a two-floor hall
 * linked to the site through an unlinked ground-floor doorway. Everything is made up.
 *
 * Site (48 × 36):
 *   - North shop row: 5 rooms (4 × 3) snapped edge-to-edge along x = 4..24, y = 4..7.
 *   - South shop row: 5 rooms (4 × 3) facing them across the central lane along x = 4..24, y = 12..15.
 *   - Yard map: on-site screen (1 × 1) at (4, 9) at the west entrance to the lane.
 *   - Timber Shed: scaled (1.5× → 6 × 5) walled room at (6, 21) with a custom north door facing the yard.
 *   - South-east corner plaza: two turned rooms — Tin Kettle Pavilion (4 × 3, 15°) at (29, 23) and
 *     Glasshouse Studio (1.25× → 5 × 4, 30°) at (38, 25).
 *   - Tool Hall: 14 × 10 two-floor building (G, 1F; walls on) at site (30, 4). Its unlinked south
 *     doorway (6, 9, 2 × 1) faces the site walkway and joins automatically; linked stairs and lift
 *     stack on the west wall, with rooms on both floors including Welding Bay (walled, custom door).
 */

const SITE_W = 48;
const SITE_H = 36;
const HALL_W = 14;
const HALL_H = 10;

interface ShopSpec {
  label: string;
  color: string;
  description?: string;
}

const NORTH_SHOPS: ShopSpec[] = [
  { label: 'Rope & Rig', color: '#c97b63', description: 'Hemp cord, brass cleats and custom canvas rigging.' },
  { label: 'Saw Dust Café', color: '#d4a84f', description: 'Pour-over coffee, toasted sourdough and oat flapjacks.' },
  { label: 'Tin & Rivet', color: '#7c9d6e' },
  { label: 'Bellows Forge', color: '#5e8fb5', description: 'Hand-forged hooks, hinges and garden shears.' },
  { label: 'Cedar Bench', color: '#b86d7d' },
];

const SOUTH_SHOPS: ShopSpec[] = [
  { label: 'Kiln & Glaze', color: '#8c7ab8', description: 'Wheel-thrown stoneware mugs and salt-glazed planters.' },
  { label: 'Brass & Bolt', color: '#59a39b' },
  { label: 'Loom Works', color: '#cc8b4b', description: 'Heavy canvas aprons, tool rolls and woven straps.' },
  { label: 'Pine & Plane', color: '#9e6b8c' },
  { label: 'Tallow & Wick', color: '#6f9e7d' },
];

type PlaceOpts = Partial<Block> & { scale?: number };

export function demoBuilderYard(): MapData {
  // Build the map first with empty arrays so `place()` can snap against and fit-check live blocks.
  const map: MapData = {
    id: randomUUID(),
    name: 'Demo Builder Yard',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4 },
    buildings: [],
    floors: [],
    blocks: [],
  };

  // ── Building: Tool Hall (14 × 10, sitting in the north-east corner of the site).
  const toolHall: Building = { id: randomUUID(), name: 'Tool Hall', x: 30, y: 4, rotation: 0, elevation: 0 };
  map.buildings!.push(toolHall);

  // ── Floors: open site plus G and 1F inside Tool Hall.
  const site: Floor = { id: randomUUID(), name: 'Site', level: 0, gridW: SITE_W, gridH: SITE_H, visible: true };
  const hallG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: HALL_W, gridH: HALL_H, visible: true, buildingId: toolHall.id, walls: true };
  const hall1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: HALL_W, gridH: HALL_H, visible: true, buildingId: toolHall.id, walls: true };
  map.floors.push(site, hallG, hall1);

  /** Draws a plain block directly (used for walkways, which are drawn rather than placed). */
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

  /**
   * Mimics Place mode: scales the type default size (0.5–3×, rounded to whole cells, min 1) unless
   * w/h are given, snaps position to floor/block edges within 1 cell, and verifies fit before adding.
   */
  const place = (floor: Floor, type: BlockType, x: number, y: number, opts: PlaceOpts = {}) => {
    const { scale, w: optW, h: optH, ...rest } = opts;
    const clampedScale = scale === undefined ? 1 : Math.max(0.5, Math.min(3, scale));
    const base = DROP_SIZE[type];
    const w = optW ?? Math.max(1, Math.round(base.w * clampedScale));
    const h = optH ?? Math.max(1, Math.round(base.h * clampedScale));
    const snapped = snapRect({ x, y, w, h }, blockTargets(map, floor, []), 1);
    const block: Block = {
      id: randomUUID(),
      floorId: floor.id,
      type,
      x: snapped.x,
      y: snapped.y,
      w,
      h,
      ...TYPE_DEFAULTS[type],
      linkId: null,
      direction: 'both',
      ...rest,
    };
    const fit = checkFit(map, block);
    if (!fit.ok) {
      const name = block.label || TYPE_DEFAULTS[type].label;
      throw new Error(`Demo Builder Yard: "${name}" does not fit on ${floor.name}: ${fitMessage(map, fit)}`);
    }
    map.blocks.push(block);
    return block;
  };

  // ── Walkways: one main plain walkway per floor drawn before rooms (Tidy trims them at the end).
  add(site, 'walkway', 0, 0, SITE_W, SITE_H, { label: '' });
  add(hallG, 'walkway', 0, 0, HALL_W, HALL_H, { label: '' });
  add(hall1, 'walkway', 0, 0, HALL_W, HALL_H, { label: '' });

  // ── Site: two facing rows of 5 shops snapped edge-to-edge along the central lane.
  NORTH_SHOPS.forEach((shop, i) => {
    place(site, 'room', 4 + i * 4, 4, {
      label: shop.label,
      color: shop.color,
      height: 3.4,
      ...(shop.description ? { description: shop.description } : {}),
    });
  });

  SOUTH_SHOPS.forEach((shop, i) => {
    place(site, 'room', 4 + i * 4, 12, {
      label: shop.label,
      color: shop.color,
      height: 3.4,
      ...(shop.description ? { description: shop.description } : {}),
    });
  });

  // On-site screen at the west end of the makers' lane.
  place(site, 'kiosk', 4, 9, { label: 'Yard map' });

  // Walled workshop room (1.5× scale → 6 × 5) with a custom door on the north side facing the yard.
  place(site, 'room', 6, 21, {
    scale: 1.5,
    label: 'Timber Shed',
    color: '#a8845a',
    height: 0.1,
    walls: true,
    door: { side: 'top', at: 0.7 },
    description: 'Shared band saws, planers and bench space for timber framing.',
  });

  // Corner plaza (south-east): two rooms turned 15° and 30°.
  place(site, 'room', 29, 23, {
    label: 'Tin Kettle Pavilion',
    color: '#d98c5f',
    height: 3.0,
    rotation: 15,
    description: 'Open-air tea bar and shaded benches in the south plaza.',
  });

  place(site, 'room', 38, 25, {
    scale: 1.25,
    label: 'Glasshouse Studio',
    color: '#6ea8b8',
    height: 3.2,
    rotation: 30,
    description: 'Stained-glass lamps and kiln-fired sun catchers.',
  });

  // ── Tool Hall: shared stairs and lift, ground-floor entrance, and rooms on G and 1F.
  const hallStairs = randomUUID();
  const hallLift = randomUUID();

  // G floor (14 × 10): lift and stairs on the west wall, north rooms, walled Welding Bay, south entrance.
  place(hallG, 'elevator', 0, 4, { label: 'Hall lift', linkId: hallLift });
  place(hallG, 'stairs', 0, 6, { label: 'Hall stairs', linkId: hallStairs });
  place(hallG, 'room', 0, 0, {
    label: 'Tool Library',
    color: '#5e8fb5',
    height: 3.2,
    description: 'Borrowable drills, clamps, levels and hand planes.',
  });
  place(hallG, 'room', 4, 0, { label: 'Bench Annex', color: '#8c7ab8', height: 3.2 });
  place(hallG, 'room', 9, 3, {
    scale: 1.25,
    label: 'Welding Bay',
    color: '#c97b63',
    height: 0.1,
    walls: true,
    door: { side: 'left', at: 0.25 },
    description: 'Enclosed welding booths with fume hoods and steel stock.',
  });
  // Unlinked entrance doorway on the south wall (y = 9..10); the pathfinder joins it to the site.
  place(hallG, 'doorway', 6, 9, { label: 'Hall entrance' });

  // 1F floor (14 × 10): aligned lift and stairs, plus four upstairs rooms.
  place(hall1, 'elevator', 0, 4, { label: 'Hall lift', linkId: hallLift });
  place(hall1, 'stairs', 0, 6, { label: 'Hall stairs', linkId: hallStairs });
  place(hall1, 'room', 0, 0, {
    label: 'Drafting Loft',
    color: '#59a39b',
    height: 3.2,
    description: 'Drawing boards, plotters and light tables.',
  });
  place(hall1, 'room', 4, 0, { label: 'Print Lab', color: '#d4a84f', height: 3.2 });
  place(hall1, 'room', 9, 0, { scale: 1.25, label: 'Pattern Room', color: '#9e6b8c', height: 3.2 });
  place(hall1, 'room', 9, 6, {
    scale: 1.25,
    label: 'Parts Vault',
    color: '#7c9d6e',
    height: 3.2,
    description: 'Sorted fasteners, bearings, belts and spare blades.',
  });

  // Tidy every floor, as the editor's Tidy walkways does: one walkway per open area, none under rooms.
  for (const f of map.floors) {
    applyTidyPlan(map, planTidyFloor(f, map.blocks.filter((b) => b.floorId === f.id), map));
  }

  const problems = findProblems(map);
  if (problems.length) {
    throw new Error(`Demo Builder Yard has problems: ${problems.map((p) => p.text).join('; ')}`);
  }

  return map;
}
