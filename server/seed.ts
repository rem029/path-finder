import { randomUUID } from 'node:crypto';
import type { Block, BlockType, MapData } from '../src/core/types.ts';
import { DEFAULT_SETTINGS, TYPE_DEFAULTS } from '../src/core/types.ts';

/** A two-floor demo building: corridors, rooms, linked stairs and an escalator. */
export function demoMap(): MapData {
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

  add(g, 'room', 2, 16, 10, 8, { label: 'Lobby', color: '#c98b6b' });
  add(g, 'room', 10, 6, 7, 6, { label: 'Restrooms', color: '#7f9cb3' });
  add(g, 'room', 24, 5, 10, 7, { label: 'Shop', color: '#8fae6f' });
  add(g, 'room', 24, 16, 10, 7, { label: 'Cafe', color: '#d1a54a' });
  add(g, 'obstacle', 8, 13, 1, 1, { label: 'Pillar' });
  add(g, 'obstacle', 30, 14, 1, 1, { label: 'Pillar' });

  add(f2, 'room', 2, 4, 10, 8, { label: 'Room 201', color: '#6c8ebf' });
  add(f2, 'room', 24, 5, 10, 7, { label: 'Room 202', color: '#9a7fbf' });
  add(f2, 'room', 4, 16, 12, 8, { label: 'Conference', color: '#bf6c7a' });
  add(f2, 'room', 24, 16, 12, 6, { label: 'Lounge', color: '#5fa8a0' });

  return {
    id: randomUUID(),
    name: 'Demo building',
    settings: { ...DEFAULT_SETTINGS },
    floors: [
      { id: g, name: 'Ground floor', level: 0, gridW: 40, gridH: 28, visible: true },
      { id: f2, name: 'Floor 2', level: 1, gridW: 40, gridH: 28, visible: true },
    ],
    blocks,
  };
}
