/**
 * The map as a block tree (plan 03, "everything is a block"), nested like frames in Figma:
 *
 *   Layout (the map) → Building → Floor → blocks, with groups anywhere below a floor.
 *
 * Every item is a `TreeBlock` with a `parentId` (null = on the layout) and a `kind`. Positions are in
 * the parent's cells, so moving a group moves everything in it. In step 1 the tree is only the storage
 * format: `upgradeMap` turns today's flat `MapData` into a `MapDoc` and `flattenDoc` turns it back,
 * losslessly, so the editor, scene, pathfinder and visitor page keep working on `MapData`.
 */
import type { Block, BlockGroup, BlockType, Direction, Floor, FloorShape, MapData, MapSettings } from './types.ts';
import { BLOCK_TYPES } from './types.ts';

/** What a block does. Containers: building, floor, group. Everything else sits on a floor or in a group. */
export type BlockKind =
  | 'building' | 'floor' | 'group'
  | 'walkway' | 'room' | 'wall' | 'obstacle'
  | 'stairs' | 'escalator' | 'elevator' | 'doorway'
  | 'kiosk' | 'marker';

/** Any item of the map: today's `Block` base (minus floorId, type, groupId) plus its place in the tree. */
export interface TreeBlock extends Omit<Block, 'floorId' | 'type' | 'groupId'> {
  /** Parent block; null = on the layout. x/y/w/h are in the parent's cells. For a floor, `height` is its storey height in metres. */
  parentId: string | null;
  /** What the block does (see NESTING for where each kind may sit). */
  kind: BlockKind;
  /** Floor: level number (0 = ground). */
  level?: number;
  /** Floor: shown in the editor. */
  visible?: boolean;
  /** Floor: visitors only see it when their screen is on it or their route uses it. */
  onDemand?: boolean;
  /** Floor: the whole grid, or only the cells under blocks. */
  surface?: 'grid' | 'blocks';
  /** Floor: smooth outline (see shape.ts); absent or null = the whole rectangle. */
  floorShape?: FloorShape | null;
  /** Floor: Tidy walkways leaves bare patches smaller than this many cells alone. */
  walkwayMinGap?: number;
  /** Group: hidden in the editor while working on what's under it. */
  hidden?: boolean;
  /** Building: ground level on the site, in metres. */
  elevation?: number;
}

/** The stored map: settings plus one flat list of tree blocks (parents linked by `parentId`). */
export interface MapDoc {
  version: 1;
  id: string;
  name: string;
  settings: Omit<MapSettings, 'groups'>;
  blocks: TreeBlock[];
  updatedAt?: string;
}

const ON_FLOOR: (BlockKind | 'layout')[] = ['floor', 'group'];

/** Allowed parent kinds for each kind ('layout' = parentId null). */
export const NESTING: Record<BlockKind, (BlockKind | 'layout')[]> = {
  building: ['layout'],
  floor: ['layout', 'building'],
  group: ON_FLOOR,
  walkway: ON_FLOOR,
  room: ON_FLOOR,
  wall: ON_FLOOR,
  obstacle: ON_FLOOR,
  stairs: ON_FLOOR,
  escalator: ON_FLOOR,
  elevator: ON_FLOOR,
  doorway: ON_FLOOR,
  kiosk: ON_FLOOR,
  marker: ON_FLOOR,
};

const BUILDING_ID = 'building-1';
const WHITE = '#ffffff';
const BOTH: Direction = 'both';

/** Flat map → tree: one building holding every floor; plan 01 groups become group blocks. */
export function upgradeMap(map: MapData): MapDoc {
  const { groups = [], ...settings } = map.settings;

  const building: TreeBlock = {
    id: BUILDING_ID, parentId: null, kind: 'building', label: 'Building',
    x: 0, y: 0,
    w: Math.max(1, ...map.floors.map((f) => f.gridW)),
    h: Math.max(1, ...map.floors.map((f) => f.gridH)),
    height: 0, color: WHITE, linkId: null, direction: BOTH,
  };

  const floors = map.floors.map((f): TreeBlock => {
    const b: TreeBlock = {
      id: f.id, parentId: BUILDING_ID, kind: 'floor', label: f.name,
      x: 0, y: 0, w: f.gridW, h: f.gridH,
      height: map.settings.floorHeight, color: WHITE, linkId: null, direction: BOTH,
      level: f.level, visible: f.visible,
    };
    if (f.onDemand !== undefined) b.onDemand = f.onDemand;
    if (f.surface !== undefined) b.surface = f.surface;
    if (f.shape !== undefined) b.floorShape = f.shape;
    if (f.walkwayMinGap !== undefined) b.walkwayMinGap = f.walkwayMinGap;
    return b;
  });

  // A block joins its group only when the group exists and sits on the block's floor.
  const groupOf = (b: Block) => groups.find((g) => g.id === b.groupId && g.floorId === b.floorId);

  const groupBlocks = groups.map((g): TreeBlock => {
    const members = map.blocks.filter((b) => groupOf(b) === g);
    const x = members.length ? Math.min(...members.map((b) => b.x)) : 0;
    const y = members.length ? Math.min(...members.map((b) => b.y)) : 0;
    const w = members.length ? Math.max(...members.map((b) => b.x + b.w)) - x : 1;
    const h = members.length ? Math.max(...members.map((b) => b.y + b.h)) - y : 1;
    const b: TreeBlock = {
      id: g.id, parentId: g.floorId, kind: 'group', label: g.name,
      x, y, w, h, height: 0, color: WHITE, linkId: null, direction: BOTH,
    };
    if (g.hidden !== undefined) b.hidden = g.hidden;
    return b;
  });

  const blocks = map.blocks.map((b): TreeBlock => {
    const { floorId, type, groupId: _groupId, ...rest } = b;
    const g = groupOf(b);
    const gb = g ? groupBlocks.find((x) => x.id === g.id)! : null;
    return {
      ...rest,
      parentId: g ? g.id : floorId,
      kind: type,
      x: gb ? b.x - gb.x : b.x,
      y: gb ? b.y - gb.y : b.y,
    };
  });

  const doc: MapDoc = { version: 1, id: map.id, name: map.name, settings, blocks: [building, ...floors, ...groupBlocks, ...blocks] };
  if (map.updatedAt !== undefined) doc.updatedAt = map.updatedAt;
  return doc;
}

/** Where a block lands on the flat map: its floor, nearest group, and position in the floor's cells. */
interface Placement {
  floorId: string;
  groupId: string | null;
  x: number;
  y: number;
}

/**
 * Walks up from a block through its groups to the floor, adding each group's offset.
 * Null when there is no floor ancestor (or the parents loop).
 */
function placeOnFloor(b: TreeBlock, byId: Map<string, TreeBlock>): Placement | null {
  let x = b.x;
  let y = b.y;
  let groupId: string | null = null;
  let p = b.parentId === null ? undefined : byId.get(b.parentId);
  for (let steps = 0; p && p.kind === 'group' && steps <= byId.size; steps++) {
    groupId ??= p.id;
    x += p.x;
    y += p.y;
    p = p.parentId === null ? undefined : byId.get(p.parentId);
  }
  return p && p.kind === 'floor' ? { floorId: p.id, groupId, x, y } : null;
}

/** Tree → flat map: the exact reverse of `upgradeMap`. */
export function flattenDoc(doc: MapDoc): MapData {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));

  const floors = doc.blocks.filter((b) => b.kind === 'floor').map((b): Floor => {
    const f: Floor = { id: b.id, name: b.label, level: b.level ?? 0, gridW: b.w, gridH: b.h, visible: b.visible ?? true };
    if (b.onDemand !== undefined) f.onDemand = b.onDemand;
    if (b.surface !== undefined) f.surface = b.surface;
    if (b.floorShape !== undefined) f.shape = b.floorShape;
    if (b.walkwayMinGap !== undefined) f.walkwayMinGap = b.walkwayMinGap;
    return f;
  });

  const groups: BlockGroup[] = [];
  for (const b of doc.blocks) {
    if (b.kind !== 'group') continue;
    const at = placeOnFloor(b, byId);
    if (!at) continue;
    const g: BlockGroup = { id: b.id, name: b.label, floorId: at.floorId };
    if (b.hidden !== undefined) g.hidden = b.hidden;
    groups.push(g);
  }

  // Only kinds the flat map knows; walls, elevators and doorways come in later steps.
  const blocks: Block[] = [];
  for (const tb of doc.blocks) {
    if (!BLOCK_TYPES.includes(tb.kind as BlockType)) continue;
    const at = placeOnFloor(tb, byId);
    if (!at) continue;
    const {
      parentId: _p, kind, level: _l, visible: _v, onDemand: _o, surface: _s, floorShape: _fs,
      walkwayMinGap: _w, hidden: _h, elevation: _e, ...rest
    } = tb;
    const b: Block = { ...rest, floorId: at.floorId, type: kind as BlockType, x: at.x, y: at.y };
    if (at.groupId !== null) b.groupId = at.groupId;
    blocks.push(b);
  }

  const settings: MapSettings = { ...doc.settings };
  if (groups.length) settings.groups = groups;
  const map: MapData = { id: doc.id, name: doc.name, settings, floors, blocks };
  if (doc.updatedAt !== undefined) map.updatedAt = doc.updatedAt;
  return map;
}

/** Readable problems with a tree: duplicate ids, unknown parents, cycles, kinds in the wrong place. */
export function checkTree(doc: MapDoc): string[] {
  const problems: string[] = [];
  const byId = new Map<string, TreeBlock>();
  const name = (b: TreeBlock) => `${b.kind} "${b.label}" (${b.id})`;

  for (const b of doc.blocks) {
    if (byId.has(b.id)) problems.push(`Duplicate id: ${name(b)}`);
    else byId.set(b.id, b);
  }

  for (const b of doc.blocks) {
    if (b.parentId !== null && !byId.has(b.parentId)) {
      problems.push(`${name(b)} has an unknown parent ${b.parentId}`);
      continue;
    }
    const parentKind = b.parentId === null ? 'layout' : byId.get(b.parentId)!.kind;
    if (!NESTING[b.kind].includes(parentKind)) problems.push(`${name(b)} may not sit in a ${parentKind}`);

    // Cycle: walking up from b comes back to b.
    const seen = new Set<string>();
    let p = b.parentId === null ? undefined : byId.get(b.parentId);
    while (p && !seen.has(p.id)) {
      if (p.id === b.id) {
        problems.push(`${name(b)} is inside itself (cycle)`);
        break;
      }
      seen.add(p.id);
      p = p.parentId === null ? undefined : byId.get(p.parentId);
    }
  }
  return problems;
}
