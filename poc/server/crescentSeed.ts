import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Building, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';
import { blockCellBounds, blockCellFull, normalizeRotation } from '../src/core/blockShape.ts';
import { floorCoversSitePoint } from '../src/core/buildings.ts';
import { traceMask } from '../src/core/trace.ts';
import { applyTidyPlan, planTidyFloor, walkwayFromTrace } from '../src/core/walkways.ts';

/**
 * "Demo Crescent Lane" (plan 05): a curved market street with angled shops and a rotated two-floor
 * hall joined to the site through a single unlinked ground-floor doorway. Everything is made up.
 *
 * Site (60 × 44):
 *   - Crescent Lane: 108° arc (centre 30, 15; radius 17) sweeping across the south from WSW (144°)
 *     to ESE (36°), one curved walkway (a 3-wide band).
 *   - Outer shops: 9 rotated rooms (4 × 3) along the outer rim (radius 22), facing the lane.
 *   - Inner kiosks: 4 rotated stall rooms (2 × 2) along the inner rim (radius 12.5).
 *   - Lane map: on-site screen at (13, 21) near the west start of the lane.
 *   - Lantern Hall: 16 × 12 two-floor building (G, 1F; walls on) at site (20, 2), rotated 25°
 *     clockwise (axis-aligned footprint ~20 × 18, clear of the lane and kiosks). Its Main door on
 *     the south wall (6, 11, 3 × 1) faces the courtyard and links automatically to the site.
 */

const SITE_W = 60;
const SITE_H = 44;
const ARC_CX = 30;
const ARC_CY = 15;
const LANE_R = 17;
const SHOP_R = 22;
const KIOSK_R = 12.5;

const SHOP_COLORS = ['#c97b63', '#d4a84f', '#7c9d6e', '#5e8fb5', '#b86d7d', '#8c7ab8', '#59a39b', '#cc8b4b', '#9e6b8c'];

const OUTER_SHOPS: { label: string; description?: string }[] = [
  { label: 'Ink & Paper', description: 'Notebooks, fountain pens and letterpress cards.' },
  { label: 'Lemon Tree', description: 'Citrus syrups, marmalades and iced lemonade.' },
  { label: 'Little Loom', description: 'Handwoven scarves, cushions and dyed wool.' },
  { label: 'Clay & Kiln' },
  { label: 'Copper Kettle' },
  { label: 'Moss Corner' },
  { label: 'Tin Star Toys' },
  { label: 'Amber Bakery', description: 'Warm flatbreads, honey buns and fruit tarts.' },
  { label: 'Velvet & Thread' },
];

const INNER_STALLS: { label: string; color: string }[] = [
  { label: 'Flower Cart', color: '#cf7d8a' },
  { label: 'Spice Stall', color: '#d19749' },
  { label: 'Berry Cup', color: '#86a86d' },
  { label: 'Post Stand', color: '#6b93b8' },
];

/** Point on the arc around (ARC_CX, ARC_CY) at the given angle and radius. */
function arcPoint(angleDeg: number, radius: number): [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  return [ARC_CX + radius * Math.cos(rad), ARC_CY + radius * Math.sin(rad)];
}

/** Point on the arc around (ARC_CX, ARC_CY) and its tangent rotation in degrees clockwise. */
function arcPose(angleDeg: number, radius: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    cx: ARC_CX + radius * Math.cos(rad),
    cy: ARC_CY + radius * Math.sin(rad),
    rotation: normalizeRotation(angleDeg - 90),
  };
}

export function demoCrescentLane(): MapData {
  // ── Building: Lantern Hall (16 × 12, turned 25° clockwise, sitting in the north courtyard).
  const hall: Building = { id: randomUUID(), name: 'Lantern Hall', x: 20, y: 2, rotation: 25, elevation: 0 };

  // ── Floors: open site plus G and 1F inside Lantern Hall.
  const site: Floor = { id: randomUUID(), name: 'Site', level: 0, gridW: SITE_W, gridH: SITE_H, visible: true };
  const hallG: Floor = { id: randomUUID(), name: 'G', level: 0, gridW: 16, gridH: 12, visible: true, buildingId: hall.id, walls: true };
  const hall1: Floor = { id: randomUUID(), name: '1F', level: 1, gridW: 16, gridH: 12, visible: true, buildingId: hall.id, walls: true };
  const floors: Floor[] = [site, hallG, hall1];
  const blocks: Block[] = [];

  const add = (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
    const b: Block = {
      id: randomUUID(), floorId: floor.id, type, x, y, w, h,
      ...TYPE_DEFAULTS[type], linkId: null, direction: 'both', ...extra,
    };
    blocks.push(b);
    return b;
  };

  /** Places a block centred on (cx, cy) before turning it around its centre. */
  const addCentered = (floor: Floor, type: BlockType, cx: number, cy: number, w: number, h: number, extra: Partial<Block> = {}) =>
    add(floor, type, Math.round(cx - w / 2), Math.round(cy - h / 2), w, h, extra);

  // ── Crescent Lane: one curved walkway, a 3-wide band along the 108° arc (plus a little past each end).
  {
    const pts: [number, number][] = [];
    const steps = 24;
    const from = 154, to = 26;
    for (let i = 0; i <= steps; i++) pts.push(arcPoint(from - ((from - to) * i) / steps, LANE_R + 1.5));
    for (let i = steps; i >= 0; i--) pts.push(arcPoint(from - ((from - to) * i) / steps, LANE_R - 1.5));
    const x0 = Math.floor(Math.min(...pts.map((p) => p[0])));
    const y0 = Math.floor(Math.min(...pts.map((p) => p[1])));
    const w = Math.ceil(Math.max(...pts.map((p) => p[0]))) - x0;
    const h = Math.ceil(Math.max(...pts.map((p) => p[1]))) - y0;
    add(site, 'walkway', x0, y0, w, h, {
      color: '#cfc5b0',
      height: 0.06,
      shape: 'custom',
      points: pts.map(([px, py]) => [(px - x0) / w, (py - y0) / h]),
      label: 'Crescent Lane',
      description: 'Curved market walkway lined with small craft shops and stalls.',
    });
  }

  // ── Outer shops (9 rotated 4 × 3 rooms along the outer arc, facing the lane).
  OUTER_SHOPS.forEach((shop, i) => {
    const angle = 146 - (i * 112) / (OUTER_SHOPS.length - 1);
    const { cx, cy, rotation } = arcPose(angle, SHOP_R);
    addCentered(site, 'room', cx, cy, 4, 3, {
      label: shop.label,
      color: SHOP_COLORS[i % SHOP_COLORS.length],
      height: 3.5,
      rotation,
      ...(shop.description ? { description: shop.description } : {}),
    });
  });

  // ── Inner kiosk-style rooms (4 small 2 × 2 stalls along the inner arc).
  INNER_STALLS.forEach((stall, i) => {
    const angle = 126 - (i * 72) / (INNER_STALLS.length - 1);
    const { cx, cy, rotation } = arcPose(angle, KIOSK_R);
    addCentered(site, 'room', cx, cy, 2, 2, {
      label: stall.label,
      color: stall.color,
      height: 2.5,
      rotation,
    });
  });

  // ── Site screen near the west start of Crescent Lane.
  add(site, 'kiosk', 13, 21, 1, 1, { label: 'Lane map' });

  // ── Lantern Hall: shared stairs and lift, ground floor entrance, rooms on G and 1F.
  const hallStairs = randomUUID();
  const hallLift = randomUUID();

  // G floor (16 × 12): full walkway, 3 rooms along north & east walls, stairs, lift, screen, and Main door.
  add(hallG, 'walkway', 0, 0, 16, 12, { label: 'Hall lobby' });
  add(hallG, 'room', 1, 0, 5, 3, { label: 'Print Studio', color: '#6c8ebf', height: 3.4 });
  add(hallG, 'room', 7, 0, 5, 3, { label: 'Tea Room', color: '#d4a84f', height: 3.4 });
  add(hallG, 'room', 12, 4, 4, 5, { label: 'Workshop', color: '#8fae6f', height: 3.4 });
  add(hallG, 'stairs', 1, 7, 2, 3, { label: 'Hall stairs', linkId: hallStairs });
  add(hallG, 'elevator', 1, 4, 2, 2, { label: 'Hall lift', linkId: hallLift });
  add(hallG, 'kiosk', 7, 9, 1, 1, { label: 'Hall screen' });
  // Single unlinked entrance doorway touching the south wall (y = 11..12); pathfinder joins it to the site.
  add(hallG, 'doorway', 6, 11, 3, 1, { label: 'Main door' });

  // 1F floor (16 × 12): full walkway, 4 rooms, stairs and lift aligned with G.
  add(hall1, 'walkway', 0, 0, 16, 12, { label: 'Upper hall' });
  add(hall1, 'room', 1, 0, 5, 3, { label: 'Gallery', color: '#9a7fbf', height: 3.4 });
  add(hall1, 'room', 7, 0, 5, 3, { label: 'Reading Room', color: '#5fa8a0', height: 3.4 });
  add(hall1, 'room', 12, 0, 4, 8, { label: 'Loom Loft', color: '#c98b6b', height: 3.4 });
  add(hall1, 'room', 6, 9, 6, 3, { label: 'Roof Terrace', color: '#bf6c7a', height: 2.2 });
  add(hall1, 'stairs', 1, 7, 2, 3, { label: 'Hall stairs', linkId: hallStairs });
  add(hall1, 'elevator', 1, 4, 2, 2, { label: 'Hall lift', linkId: hallLift });

  // ── Site walkway fill: one walkway shape per connected area of free site cells outside Lantern Hall's rotated footprint.
  const map: MapData = {
    id: randomUUID(),
    name: 'Demo Crescent Lane',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4 },
    buildings: [hall],
    floors,
    blocks,
  };

  const used = Array.from({ length: SITE_H }, () => Array<boolean>(SITE_W).fill(false));
  for (const b of blocks) {
    if (b.floorId !== site.id) continue; // the lane counts as used too, so the fill goes around it
    const full = blockCellFull(b, site);
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let y = Math.max(0, y0); y < Math.min(SITE_H, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(SITE_W, x1); x++) {
        if (full(x, y)) used[y][x] = true;
      }
    }
  }
  const fillMask = used.map((row, y) =>
    row.map((u, x) => !u && !floorCoversSitePoint(map, hallG, x + 0.5, y + 0.5)),
  );
  for (const t of traceMask(fillMask)) blocks.push(walkwayFromTrace(site.id, randomUUID(), t));

  // Tidy every floor, as the editor's Tidy walkways does: one walkway per open area, none under rooms.
  for (const f of map.floors) applyTidyPlan(map, planTidyFloor(f, map.blocks.filter((b) => b.floorId === f.id), map));

  return map;
}
