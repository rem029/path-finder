/**
 * `kiosk` is an on-site screen: a fixed starting point with its own visitor link.
 * `marker` is a place without a block (an ATM, a meeting point…): a pin on a walkway.
 */
export type BlockType = 'room' | 'walkway' | 'obstacle' | 'stairs' | 'escalator' | 'kiosk' | 'marker' | 'wall' | 'elevator' | 'doorway';
export type Direction = 'up' | 'down' | 'both';
export type DoorSide = 'top' | 'right' | 'bottom' | 'left';
export const DOOR_SIDES: DoorSide[] = ['top', 'right', 'bottom', 'left'];
export interface BlockDoor {
  side: DoorSide;
  at: number;
}
/** Visible outline of a block inside its cells (see blockShape.ts). */
export type BlockShape = 'rect' | 'oval' | 'triangle' | 'hexagon' | 'custom';
export const BLOCK_SHAPE_VALUES: BlockShape[] = ['rect', 'oval', 'triangle', 'hexagon', 'custom'];

export const BLOCK_TYPES: BlockType[] = ['room', 'walkway', 'obstacle', 'stairs', 'escalator', 'kiosk', 'marker', 'wall', 'elevator', 'doorway'];
export const CONNECTOR_TYPES: BlockType[] = ['stairs', 'escalator', 'elevator', 'doorway'];
export const isConnector = (t: BlockType) => t === 'stairs' || t === 'escalator' || t === 'elevator' || t === 'doorway';

export interface Block {
  id: string;
  floorId: string;
  type: BlockType;
  /** Grid cell of the block's min corner; x runs along world X, y along world Z. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Extrusion height in metres (visual only). */
  height: number;
  /** Outline inside the block's cells; absent = rectangle. */
  shape?: BlockShape;
  /** Corner radii in cells: top-left, top-right, bottom-right, bottom-left (plan view). Triangles and hexagons use the first. */
  radius?: number[];
  /** Custom outline: points as fractions (0–1) of the block's width and height, so resizing stretches it. */
  points?: [number, number][];
  /** Holes in a custom outline, in the same 0..1 box fractions as `points`; walkways traced by Tidy use them for rooms and buildings inside. */
  holes?: [number, number][][];
  /** Quarter turns for triangles and hexagons (0–3). */
  turn?: number;
  /** Degrees clockwise on the plan, in (−180, 180]; turns the block's outline around its centre (x + w/2, y + h/2). Absent = 0. */
  rotation?: number;
  /** Trim to the floor's smooth outline and hole (default true). */
  fit?: boolean;
  /** Editor group this block belongs to (see BlockGroup). */
  groupId?: string | null;
  color: string;
  label: string;
  /** Connectors sharing a linkId are joined between floors or across grids. */
  linkId: string | null;
  direction: Direction;
  /** Custom link name for rooms and screens; null = follow the label (see slug.ts). */
  slug?: string | null;
  /** Rooms: one of the map's categories (Restaurants, Pantry…); null = uncategorised. */
  categoryId?: string | null;
  /** Rooms and screens: brand or operator, e.g. "Nike" (visitors can browse by brand). */
  brand?: string;
  /** Rooms and screens: short text shown to visitors. */
  description?: string;
  /** Rooms and screens: uploaded logo (served at /api/images/<id>). Wins over `logo`. */
  imageId?: string | null;
  /** Rooms and screens: logo file from the media folder, e.g. /media/logos/x.svg. */
  logo?: string | null;
  /** Rooms and screens: photos shown on the place card. */
  photos?: Photo[];
  /** Extra details shown in order, e.g. "Opening hours" → "10:00–22:00". */
  info?: InfoRow[];
  /** Website or menu (http/https only). */
  url?: string | null;
  /** How visitors see the block; absent = the type's default (see visitorRole). */
  visitor?: VisitorRole;
  /** Short notice shown as a warning, e.g. "Closed for maintenance until 20 Dec". */
  notice?: string;
  /** Connectors (stairs, escalators, elevators, doorways): out of use, so routes go around them. */
  closed?: boolean;
  /** Rooms: thin walls along the outline with a door opening. Absent = no walls. */
  walls?: boolean;
  /**
   * Rooms with walls only: custom door position; `side` is in the room's own (unturned) frame so
   * it turns with the room, and `at` is 0..1 along that side (left→right for top/bottom,
   * top→bottom for left/right, in the unturned frame). Absent = automatic door.
   */
  door?: BlockDoor;
}

export interface InfoRow {
  label: string;
  value: string;
}

/**
 * 'place': a destination visitors can search for and get directions to (rooms and markers only).
 * 'info': tappable for its details, but not a destination. 'none': not tappable.
 */
export type VisitorRole = 'place' | 'info' | 'none';
export const VISITOR_ROLES: VisitorRole[] = ['place', 'info', 'none'];
export const MAX_INFO_ROWS = 12;

/** True when a block carries anything worth showing on a card. */
export const hasDetails = (b: Block) =>
  !!(b.description || b.brand || logoSrc(b) || b.photos?.length || b.info?.length || b.url || b.notice);

/**
 * What a block is for visitors. Rooms and markers are places; screens are info; walls are always
 * hidden ('none'); walkways, obstacles, stairs, escalators, elevators and doorways are hidden until
 * they get details, then info. An explicit choice wins, except that walls are always 'none' and only
 * rooms and markers can be places.
 */
export function visitorRole(b: Block): VisitorRole {
  if (b.type === 'wall') return 'none';
  const v = b.visitor;
  if (v === 'none' || v === 'info') return v;
  if (isPlace(b.type)) return 'place';
  if (v === 'place' || b.type === 'kiosk') return 'info';
  return hasDetails(b) ? 'info' : 'none';
}
/** A destination visitors can look up and route to. */
export const isDestination = (b: Block | null | undefined) => !!b && visitorRole(b) === 'place';
/** Only http(s) links are kept; anything else is dropped. */
export function safeUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim() || v.length > 300) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

export interface Photo {
  /** /api/images/<id> (uploaded) or /media/... (media folder). */
  src: string;
  /** Author and licence, shown under the photo. */
  credit?: string;
}

export const imageUrl = (id: string) => `/api/images/${id}`;
/** The place's logo: an uploaded image, else a media-folder logo. */
export const logoSrc = (b: { imageId?: string | null; logo?: string | null }) =>
  b.imageId ? imageUrl(b.imageId) : b.logo || null;
/** Only our own image URLs are accepted: uploads and the media folder. */
export const isMediaSrc = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 200 && !s.includes('..') &&
  (/^\/api\/images\/[0-9a-f-]{36}$/.test(s) || /^\/media\/[\w\-/.]+\.(svg|jpe?g|png|webp)$/i.test(s));

/** A map-defined way to group destinations, e.g. "Restaurants" in a mall or "Pantry" in an office. */
export interface Category {
  id: string;
  name: string;
  color: string;
}

/** Starter category sets offered in the editor; any map can define its own instead. */
export const CATEGORY_PRESETS: Record<string, { name: string; color: string }[]> = {
  Mall: [
    { name: 'Restaurants', color: '#e07b53' },
    { name: 'Shops', color: '#5b8def' },
    { name: 'Services', color: '#8f7fd6' },
    { name: 'Entertainment', color: '#d65db1' },
    { name: 'Restrooms', color: '#4fb3a9' },
  ],
  Office: [
    { name: 'Offices', color: '#5b8def' },
    { name: 'Meeting rooms', color: '#8f7fd6' },
    { name: 'Management', color: '#c9822b' },
    { name: 'Pantry', color: '#e07b53' },
    { name: 'Facilities', color: '#4fb3a9' },
  ],
};

/**
 * A building on the site holding a stack of floors. Absent buildings mean every floor sits on the
 * layout (the site).
 */
export interface Building {
  id: string;
  name: string;
  /** Top-left corner of the building's footprint on the site (after turning), in site cells. */
  x: number;
  y: number;
  /** Old form: quarter turns clockwise (0–3). Still read when `rotation` is absent; new saves write `rotation`. */
  turn?: number;
  /** Degrees clockwise on the plan, in (−180, 180]; the footprint turns and x, y stays the top-left of its axis-aligned footprint. Absent = turn × 90 (old maps), else 0. */
  rotation?: number;
  /** Ground level on the site in metres; absent = 0. */
  elevation?: number;
  /** Layout floor (a floor with no building) this building stands on, for the editor tree. Absent or unknown = the layout floor at the building's elevation, else the lowest one (see buildingLayout). */
  standsOn?: string;
}

export interface Floor {
  id: string;
  name: string;
  level: number;
  gridW: number;
  gridH: number;
  visible: boolean;
  /** Building this floor belongs to; absent or null = on the layout (the site). */
  buildingId?: string | null;
  /** Storey height in metres; absent = `settings.floorHeight`. */
  height?: number;
  /** Visitors only see this floor when their screen is on it or their route uses it (e.g. a small upper deck). */
  onDemand?: boolean;
  /** Floor surface: the whole grid (default) or only the cells under blocks (round buildings, atrium holes). */
  surface?: 'grid' | 'blocks';
  /** Smooth floor outline (see shape.ts). Absent or 'grid' = the whole grid rectangle. */
  shape?: FloorShape | null;
  /** Tidy walkways leaves bare patches smaller than this many cells alone (a void, a planter). Absent = 0, every gap counts. */
  walkwayMinGap?: number;
  /** Thin walls along the floor outline (rectangle or smooth shape). Absent = no walls. */
  walls?: boolean;
}

export interface FloorShape {
  kind: 'grid' | 'rect' | 'oval';
  /** Centre, in grid cells. */
  cx: number;
  cy: number;
  /** Size, in grid cells. */
  w: number;
  h: number;
  /** Degrees, clockwise on the plan. */
  rotation: number;
  /** Rectangles: corner radius in cells (all corners, unless `radii` sets each one). */
  radius: number;
  /** Rectangles: radius of each corner in cells: top-left, top-right, bottom-right, bottom-left (before rotation). */
  radii?: [number, number, number, number];
  /** Optional hole of the same kind (0 = none), offset from the centre along the shape's own axes. */
  holeW: number;
  holeH: number;
  holeX: number;
  holeY: number;
  /** Trim blocks that reach past the outline or into the hole (default true; each block can opt out too). */
  trim?: boolean;
}

export interface CameraView {
  name: string;
  position: [number, number, number];
  target: [number, number, number];
  ortho: boolean;
  /** Offered to visitors as a view button on the published map. */
  visitor?: boolean;
}

/** How visitors may move the camera: freely in 3D, pan and zoom at a fixed angle, or a flat top-down plan. */
export type VisitorCamera = 'free' | 'angle' | 'top';
export const VISITOR_CAMERAS: VisitorCamera[] = ['free', 'angle', 'top'];

export interface VisitorSettings {
  camera: VisitorCamera;
  /** Index into views of the view visitors open at; null frames the whole building. */
  start: number | null;
}

import type { MapTheme } from './theme.ts';

/**
 * A named set of blocks on one floor ("Food court", "North wing shops"), moved, copied and selected
 * together in the editor. A group may sit inside another group on the same floor ("Food court ›
 * Stalls"); its blocks are then also the outer group's blocks. Visitors never see groups.
 */
export interface BlockGroup {
  id: string;
  name: string;
  floorId: string;
  /** The group it sits in, on the same floor. Absent or null = directly on the floor. */
  parentId?: string | null;
  /** Editor only: hidden while working on what's under it (visitors always see every block). */
  hidden?: boolean;
}

export interface MapSettings {
  floorHeight: number;
  cellSize: number;
  views: CameraView[];
  categories: Category[];
  visitor?: VisitorSettings;
  /** Look of the visitor page and the scene; absent = the editor's own look. */
  theme?: MapTheme;
  /** Editor groups of blocks. */
  groups?: BlockGroup[];
}

export interface MapData {
  id: string;
  name: string;
  settings: MapSettings;
  /** Buildings on the site; absent or empty = no buildings, every floor sits on the site. */
  buildings?: Building[];
  floors: Floor[];
  blocks: Block[];
  updatedAt?: string;
}

/** A published, read-only snapshot of a map, served to visitors at /v/<publishId>. */
export interface PublishInfo {
  publishId: string | null;
  publishedAt: string | null;
  /** When the editable map last changed, to tell whether the snapshot is out of date. */
  mapUpdatedAt: string;
}

export interface MapSummary {
  id: string;
  name: string;
  updatedAt: string;
  /** When the map was archived; deleted for good 30 days later. null = not archived. */
  archivedAt: string | null;
}

/** A signed-in editor account (never includes password data). */
export interface User {
  id: string;
  email: string;
  name: string;
  emailVerifiedAt: string | null;
  createdAt: string;
}

export const TYPE_DEFAULTS: Record<BlockType, { color: string; height: number; label: string }> = {
  room: { color: '#6c8ebf', height: 1, label: 'Room' },
  walkway: { color: '#d9d4c7', height: 0.04, label: 'Walkway' },
  obstacle: { color: '#4a4f57', height: 2, label: 'Obstacle' },
  stairs: { color: '#c9822b', height: 0.3, label: 'Stairs' },
  escalator: { color: '#2f9e8f', height: 0.3, label: 'Escalator' },
  kiosk: { color: '#d65db1', height: 1.8, label: 'Screen' },
  marker: { color: '#e5534b', height: 1, label: 'Marker' },
  wall: { color: '#5c6370', height: 3, label: 'Wall' },
  elevator: { color: '#4a78a8', height: 0.3, label: 'Elevator' },
  doorway: { color: '#c9a46a', height: 0.1, label: 'Doorway' },
};

/** Default footprint (width × depth in grid cells) when a block is dragged from the bottom bar onto a floor. */
export const DROP_SIZE: Record<BlockType, { w: number; h: number }> = {
  room: { w: 4, h: 3 },
  walkway: { w: 6, h: 2 },
  obstacle: { w: 2, h: 2 },
  stairs: { w: 2, h: 3 },
  escalator: { w: 2, h: 4 },
  kiosk: { w: 1, h: 1 },
  marker: { w: 1, h: 1 },
  wall: { w: 4, h: 1 },
  elevator: { w: 2, h: 2 },
  doorway: { w: 2, h: 1 },
};

/** Places people can start a route from: rooms, markers and on-site screens. */
export const isStartPoint = (t: BlockType) => t === 'room' || t === 'marker' || t === 'kiosk';
/** Destinations visitors can look up: rooms and markers. */
export const isPlace = (t: BlockType | undefined) => t === 'room' || t === 'marker';
/** Single-cell point blocks, placed with one click on a walkway. */
export const isPoint = (t: BlockType) => t === 'kiosk' || t === 'marker';

/** Visitor link for a published map, optionally pinned to a screen as the fixed start. */
export const visitorUrl = (origin: string, publishSlug: string, screenSlug?: string) =>
  `${origin}/v/${publishSlug}${screenSlug ? `/${screenSlug}` : ''}`;

export const DEFAULT_SETTINGS: MapSettings = { floorHeight: 4, cellSize: 1, views: [], categories: [] };
