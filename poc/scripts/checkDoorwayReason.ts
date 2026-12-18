import { findRoute } from '../src/core/pathfinder.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS, type Block, type BlockType, type MapData } from '../src/core/types.ts';

const block = (id: string, floorId: string, type: BlockType, x: number, y: number, w: number, h: number, label = ''): Block => ({
  id,
  floorId,
  type,
  x,
  y,
  w,
  h,
  height: TYPE_DEFAULTS[type].height,
  color: TYPE_DEFAULTS[type].color,
  label,
  linkId: null,
  direction: 'both',
});

const map: MapData = {
  id: 'check-doorway-reason',
  name: 'Doorway reason check',
  settings: DEFAULT_SETTINGS,
  buildings: [{ id: 'b1', name: 'North Wing', x: 10, y: 2 }],
  floors: [
    { id: 'site', name: 'Site', level: 0, gridW: 20, gridH: 12, visible: true },
    { id: 'b1-g', name: 'G', level: 0, gridW: 10, gridH: 8, visible: true, buildingId: 'b1' },
  ],
  blocks: [
    // Site: room + walkway leading up to North Wing's entrance.
    block('site-room', 'site', 'room', 1, 4, 3, 3, 'Gatehouse'),
    block('site-walk', 'site', 'walkway', 4, 5, 6, 2),
    // Building G: unlinked doorway at site (10, 5, 2x2) + walkway + room.
    block('b1-door', 'b1-g', 'doorway', 0, 3, 2, 2, 'Main Entrance'),
    block('b1-walk', 'b1-g', 'walkway', 2, 3, 4, 2),
    block('b1-room', 'b1-g', 'room', 6, 2, 3, 4, 'Lobby'),
  ],
};

const before = findRoute(map, 'site-room', 'b1-room', { avoidStairs: false });
console.log('Before linking:');
console.log(`  found=${before.found}`);
console.log(`  reason=${before.reason}`);

if (before.found || !before.reason?.includes('Main Entrance')) {
  throw new Error(`Expected unlinked doorway reason naming Main Entrance, got: ${JSON.stringify(before)}`);
}

// Link the doorway to a matching doorway on the site floor at the same site cells.
const b1Door = map.blocks.find((b) => b.id === 'b1-door')!;
b1Door.linkId = 'link-entrance';
map.blocks.push({ ...block('site-door', 'site', 'doorway', 10, 5, 2, 2, 'Main Entrance'), linkId: 'link-entrance' });

const after = findRoute(map, 'site-room', 'b1-room', { avoidStairs: false });
console.log('\nAfter linking:');
console.log(`  found=${after.found}`);
console.log(`  distance=${after.distance.toFixed(1)}m`);
console.log(`  steps=${after.steps.map((s) => s.kind).join(' -> ')}`);

if (!after.found) {
  throw new Error(`Expected route to be found after linking, got: ${after.reason}`);
}
