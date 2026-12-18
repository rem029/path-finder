/**
 * The map as a block tree (plan 03, "everything is a block"), nested like frames in Figma:
 *
 *   Layout (the map) → Building → Floor → blocks, with groups anywhere below a floor.
 *   Floors may also sit directly on the layout (the site, parentId = null).
 *
 * Every item is a `TreeBlock` with a `parentId` (null = on the layout) and a `kind`. Positions are in
 * the parent's cells, so moving a group or building moves everything in it. The tree is the storage
 * format: `upgradeMap` turns flat `MapData` into a version-2 `MapDoc` (explicit building blocks,
 * site floors at the root, per-floor storey heights) and `flattenDoc` turns it back losslessly.
 * Version-1 docs (saved before buildings existed) have their implicit `building-1` dropped so their
 * floors land on the site unchanged.
 */
import type { Block, BlockGroup, BlockType, Building, Direction, Floor, FloorShape, MapData, MapSettings } from './types.ts';
import { BLOCK_TYPES } from './types.ts';
import { storeyHeight } from './buildings.ts';
import { blockCellBounds } from './blockShape.ts';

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
  /** Floor: true when the floor has its own storey height (absent = uses settings.floorHeight). */
  ownHeight?: boolean;
  /** Floor or room: thin walls along the outline (rooms get a door opening). */
  walls?: boolean;
  /** Group: hidden in the editor while working on what's under it. */
  hidden?: boolean;
  /** Building: ground level on the site, in metres. */
  elevation?: number;
  /** Building: layout floor it stands on (see Building.standsOn). */
  standsOn?: string;
}

/** The stored map: settings plus one flat list of tree blocks (parents linked by `parentId`). */
export interface MapDoc {
  version: 1 | 2;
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

const WHITE = '#ffffff';
const BOTH: Direction = 'both';

/**
 * Flat map → version-2 tree: one building block per entry in `map.buildings`, floors under their
 * building (or directly on the layout when on the site), groups on their floor or inside their parent
 * group at the bounding box of every block under them. Order: buildings, floors, groups (parents
 * before children), then the other blocks in their original order.
 */
export function upgradeMap(map: MapData): MapDoc {
  const { groups = [], ...settings } = map.settings;
  const buildingList = map.buildings ?? [];
  const buildingIds = new Set(buildingList.map((b) => b.id));

  const buildingBlocks = buildingList.map((b): TreeBlock => {
    const own = map.floors.filter((f) => f.buildingId === b.id);
    const tb: TreeBlock = {
      id: b.id, parentId: null, kind: 'building', label: b.name,
      x: b.x, y: b.y,
      w: Math.max(1, ...own.map((f) => f.gridW)),
      h: Math.max(1, ...own.map((f) => f.gridH)),
      height: 0, color: WHITE, linkId: null, direction: BOTH,
    };
    if (b.turn !== undefined) tb.turn = b.turn;
    if (b.rotation !== undefined) tb.rotation = b.rotation;
    if (b.elevation !== undefined) tb.elevation = b.elevation;
    if (b.standsOn !== undefined) tb.standsOn = b.standsOn;
    return tb;
  });

  const floors = map.floors.map((f): TreeBlock => {
    const b: TreeBlock = {
      id: f.id,
      parentId: f.buildingId && buildingIds.has(f.buildingId) ? f.buildingId : null,
      kind: 'floor', label: f.name,
      x: 0, y: 0, w: f.gridW, h: f.gridH,
      height: storeyHeight(map, f), color: WHITE, linkId: null, direction: BOTH,
      level: f.level, visible: f.visible,
    };
    if (f.height !== undefined) b.ownHeight = true;
    if (f.onDemand !== undefined) b.onDemand = f.onDemand;
    if (f.surface !== undefined) b.surface = f.surface;
    if (f.shape !== undefined) b.floorShape = f.shape;
    if (f.walkwayMinGap !== undefined) b.walkwayMinGap = f.walkwayMinGap;
    if (f.walls !== undefined) b.walls = f.walls;
    return b;
  });

  // A block joins its group only when the group exists and sits on the block's floor; a group sits in
  // its parent group the same way.
  const groupOf = (b: Block) => groups.find((g) => g.id === b.groupId && g.floorId === b.floorId);
  const parentOf = (g: BlockGroup) => groups.find((p) => p !== g && p.id === g.parentId && p.floorId === g.floorId);
  /** The group and every group above it, nearest first (stops if parents loop). */
  const chain = (g: BlockGroup | undefined) => {
    const out: BlockGroup[] = [];
    for (let p = g; p && !out.includes(p); p = parentOf(p)) out.push(p);
    return out;
  };

  // Parents before children, otherwise the original order (so flattenDoc gives the same order back).
  const ordered: BlockGroup[] = [];
  for (const g of groups) for (const p of chain(g).reverse()) if (!ordered.includes(p)) ordered.push(p);

  // Each group's bounding box in floor cells: every block under it, nested groups included.
  const box = new Map<BlockGroup, { x: number; y: number; w: number; h: number }>();
  for (const b of map.blocks) {
    const bb = blockCellBounds(b);
    for (const g of chain(groupOf(b))) {
      const r = box.get(g);
      if (!r) { box.set(g, { x: bb.x0, y: bb.y0, w: bb.x1 - bb.x0, h: bb.y1 - bb.y0 }); continue; }
      const x1 = Math.max(r.x + r.w, bb.x1), y1 = Math.max(r.y + r.h, bb.y1);
      r.x = Math.min(r.x, bb.x0);
      r.y = Math.min(r.y, bb.y0);
      r.w = x1 - r.x;
      r.h = y1 - r.y;
    }
  }
  // A group with no blocks (only in unchecked input) is 1 × 1 at its parent's corner.
  for (const g of ordered) {
    if (box.has(g)) continue;
    const p = parentOf(g);
    const at = p ? box.get(p) : undefined;
    box.set(g, { x: at?.x ?? 0, y: at?.y ?? 0, w: 1, h: 1 });
  }

  // Group blocks are placed relative to their parent: the floor, or the parent group's box.
  const groupBlocks = ordered.map((g): TreeBlock => {
    const parent = parentOf(g);
    const at = box.get(g)!;
    const origin = parent ? box.get(parent)! : { x: 0, y: 0 };
    const b: TreeBlock = {
      id: g.id, parentId: parent ? parent.id : g.floorId, kind: 'group', label: g.name,
      x: at.x - origin.x, y: at.y - origin.y, w: at.w, h: at.h,
      height: 0, color: WHITE, linkId: null, direction: BOTH,
    };
    if (g.hidden !== undefined) b.hidden = g.hidden;
    return b;
  });

  const blocks = map.blocks.map((b): TreeBlock => {
    const { floorId, type, groupId: _groupId, ...rest } = b;
    const g = groupOf(b);
    const at = g ? box.get(g)! : null;
    return {
      ...rest,
      parentId: g ? g.id : floorId,
      kind: type,
      x: at ? b.x - at.x : b.x,
      y: at ? b.y - at.y : b.y,
    };
  });

  const doc: MapDoc = { version: 2, id: map.id, name: map.name, settings, blocks: [...buildingBlocks, ...floors, ...groupBlocks, ...blocks] };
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

/** Tree → flat map: the exact reverse of `upgradeMap` (version-1 building blocks are dropped). */
export function flattenDoc(doc: MapDoc): MapData {
  const byId = new Map(doc.blocks.map((b) => [b.id, b]));

  // Version-1 docs held an implicit `building-1` over every floor; drop it so those maps stay on the site.
  const buildings: Building[] = doc.version === 2
    ? doc.blocks.filter((b) => b.kind === 'building').map((b): Building => {
      const out: Building = { id: b.id, name: b.label, x: b.x, y: b.y };
      if (b.turn !== undefined) out.turn = b.turn;
      if (b.rotation !== undefined) out.rotation = b.rotation;
      if (b.elevation !== undefined) out.elevation = b.elevation;
      if (b.standsOn !== undefined) out.standsOn = b.standsOn;
      return out;
    })
    : [];
  const buildingIds = new Set(buildings.map((b) => b.id));

  const floors = doc.blocks.filter((b) => b.kind === 'floor').map((b): Floor => {
    const f: Floor = { id: b.id, name: b.label, level: b.level ?? 0, gridW: b.w, gridH: b.h, visible: b.visible ?? true };
    if (b.parentId !== null && buildingIds.has(b.parentId)) f.buildingId = b.parentId;
    if (b.ownHeight) f.height = b.height;
    if (b.onDemand !== undefined) f.onDemand = b.onDemand;
    if (b.surface !== undefined) f.surface = b.surface;
    if (b.floorShape !== undefined) f.shape = b.floorShape;
    if (b.walkwayMinGap !== undefined) f.walkwayMinGap = b.walkwayMinGap;
    if (b.walls !== undefined) f.walls = b.walls;
    return f;
  });

  const groups: BlockGroup[] = [];
  for (const b of doc.blocks) {
    if (b.kind !== 'group') continue;
    const at = placeOnFloor(b, byId);
    if (!at) continue;
    const g: BlockGroup = { id: b.id, name: b.label, floorId: at.floorId };
    if (b.hidden !== undefined) g.hidden = b.hidden;
    // The nearest group above it; the group's own w/h are not part of the flat model.
    if (at.groupId !== null) g.parentId = at.groupId;
    groups.push(g);
  }

  // Only kinds the flat map knows (containers — building, floor, group — were handled above).
  const blocks: Block[] = [];
  for (const tb of doc.blocks) {
    if (!BLOCK_TYPES.includes(tb.kind as BlockType)) continue;
    const at = placeOnFloor(tb, byId);
    if (!at) continue;
    const {
      parentId: _p, kind, level: _l, visible: _v, onDemand: _o, surface: _s, floorShape: _fs,
      walkwayMinGap: _w, hidden: _h, elevation: _e, standsOn: _so, ownHeight: _oh, ...rest
    } = tb;
    const b: Block = { ...rest, floorId: at.floorId, type: kind as BlockType, x: at.x, y: at.y };
    if (at.groupId !== null) b.groupId = at.groupId;
    blocks.push(b);
  }

  const settings: MapSettings = { ...doc.settings };
  if (groups.length) settings.groups = groups;
  const map: MapData = {
    id: doc.id, name: doc.name, settings,
    ...(buildings.length ? { buildings } : {}),
    floors, blocks,
  };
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
