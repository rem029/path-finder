/**
 * Small made-up maps for the extra seed accounts (plan 09, step 6).
 * Every place name is invented; every room borders a walkway so routes reach all rooms.
 */
import { randomUUID } from 'node:crypto';
import type { Block, BlockType, Floor, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';

function makeAdder(blocks: Block[]) {
  return (floor: Floor, type: BlockType, x: number, y: number, w: number, h: number, extra: Partial<Block> = {}) => {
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
}

/** One-floor neighborhood clinic: waiting room, reception, exam rooms, lab and pharmacy along one hall. */
function willowClinic(): MapData {
  const g: Floor = { id: randomUUID(), name: 'Ground floor', level: 0, gridW: 32, gridH: 20, visible: true };
  const blocks: Block[] = [];
  const add = makeAdder(blocks);

  add(g, 'walkway', 2, 8, 28, 4, { label: 'Main corridor' });
  add(g, 'room', 2, 2, 8, 6, { label: 'Waiting Room', color: '#8fae6f', height: 3.2 });
  add(g, 'room', 11, 2, 6, 6, { label: 'Reception', color: '#d1a54a', height: 3.2 });
  add(g, 'room', 18, 2, 6, 6, { label: 'Room 1', color: '#6c8ebf', height: 3.2 });
  add(g, 'room', 25, 2, 5, 6, { label: 'Room 2', color: '#6c8ebf', height: 3.2 });
  add(g, 'room', 3, 12, 8, 6, { label: 'Lab', color: '#5fa8a0', height: 3.2 });
  add(g, 'room', 12, 12, 8, 6, { label: 'Pharmacy', color: '#c98b6b', height: 3.2 });
  add(g, 'room', 21, 12, 7, 6, { label: 'Restrooms', color: '#7f9cb3', height: 3.2 });
  add(g, 'kiosk', 3, 9, 1, 1, { label: 'G-1' });

  return { id: randomUUID(), name: 'Willow Clinic', settings: { ...DEFAULT_SETTINGS }, floors: [g], blocks };
}

/** One-floor community library with reading and study rooms off a central aisle. */
function pebbleLibrary(): MapData {
  const g: Floor = { id: randomUUID(), name: 'Ground floor', level: 0, gridW: 34, gridH: 22, visible: true };
  const blocks: Block[] = [];
  const add = makeAdder(blocks);

  add(g, 'walkway', 2, 9, 30, 4, { label: 'Central aisle' });
  add(g, 'room', 2, 3, 7, 6, { label: 'Front Desk', color: '#d1a54a', height: 3.5 });
  add(g, 'room', 10, 3, 11, 6, { label: 'Reading Room', color: '#6c8ebf', height: 3.5 });
  add(g, 'room', 22, 3, 10, 6, { label: 'Quiet Study', color: '#5fa8a0', height: 3.5 });
  add(g, 'room', 2, 13, 10, 6, { label: "Children's Corner", color: '#8fae6f', height: 3.5 });
  add(g, 'room', 13, 13, 8, 6, { label: 'Audio Booths', color: '#9a7fbf', height: 3.5 });
  add(g, 'room', 22, 13, 10, 6, { label: 'Archive', color: '#c98b6b', height: 3.5 });
  add(g, 'kiosk', 4, 10, 1, 1, { label: 'G-1' });

  return { id: randomUUID(), name: 'Pebble Library', settings: { ...DEFAULT_SETTINGS }, floors: [g], blocks };
}

/** Two-floor creative workshops linked by a shared staircase. */
function harborLaneStudios(): MapData {
  const g: Floor = { id: randomUUID(), name: 'G · Courtyard', level: 0, gridW: 34, gridH: 22, visible: true };
  const f1: Floor = { id: randomUUID(), name: '1F · Lofts', level: 1, gridW: 34, gridH: 22, visible: true };
  const blocks: Block[] = [];
  const add = makeAdder(blocks);
  const stairs = randomUUID();

  // Ground floor
  add(g, 'walkway', 2, 9, 26, 4, { label: 'Courtyard walk' });
  add(g, 'stairs', 28, 9, 4, 4, { label: 'Main stairs', linkId: stairs });
  add(g, 'room', 2, 3, 8, 6, { label: 'Entry Hall', color: '#d1a54a', height: 3.6 });
  add(g, 'room', 11, 3, 8, 6, { label: 'Clay Studio', color: '#c98b6b', height: 3.6 });
  add(g, 'room', 20, 3, 8, 6, { label: 'Print Shop', color: '#6c8ebf', height: 3.6 });
  add(g, 'room', 2, 13, 11, 6, { label: 'Wood Workshop', color: '#8fae6f', height: 3.6 });
  add(g, 'room', 14, 13, 8, 6, { label: 'Coffee Bar', color: '#bf6c7a', height: 3.6 });
  add(g, 'room', 23, 13, 5, 6, { label: 'Supply Room', color: '#7f9cb3', height: 3.6 });
  add(g, 'kiosk', 3, 10, 1, 1, { label: 'G-1' });

  // First floor
  add(f1, 'walkway', 2, 9, 26, 4, { label: 'Loft walkway' });
  add(f1, 'stairs', 28, 9, 4, 4, { label: 'Main stairs', linkId: stairs });
  add(f1, 'room', 2, 3, 11, 6, { label: 'Photo Loft', color: '#9a7fbf', height: 3.6 });
  add(f1, 'room', 14, 3, 10, 6, { label: 'Edit Suite', color: '#6c8ebf', height: 3.6 });
  add(f1, 'room', 2, 13, 10, 6, { label: 'Sound Room', color: '#5fa8a0', height: 3.6 });
  add(f1, 'room', 13, 13, 11, 6, { label: 'Gallery', color: '#c98b6b', height: 3.6 });
  add(f1, 'kiosk', 3, 10, 1, 1, { label: '1F-1' });

  return {
    id: randomUUID(),
    name: 'Harbor Lane Studios',
    settings: { ...DEFAULT_SETTINGS, floorHeight: 4.5 },
    floors: [g, f1],
    blocks,
  };
}

export function noorMaps(): MapData[] {
  return [willowClinic(), pebbleLibrary()];
}

export function theoMaps(): MapData[] {
  return [harborLaneStudios()];
}
