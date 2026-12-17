/**
 * `kiosk` is an on-site screen: a fixed starting point with its own visitor link.
 * `marker` is a place without a block (an ATM, a meeting point…): a pin on a walkway.
 */
export type BlockType = 'room' | 'walkway' | 'obstacle' | 'stairs' | 'escalator' | 'kiosk' | 'marker';
export type Direction = 'up' | 'down' | 'both';

export const BLOCK_TYPES: BlockType[] = ['room', 'walkway', 'obstacle', 'stairs', 'escalator', 'kiosk', 'marker'];
export const CONNECTOR_TYPES: BlockType[] = ['stairs', 'escalator'];
export const isConnector = (t: BlockType) => t === 'stairs' || t === 'escalator';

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
  color: string;
  label: string;
  /** Connectors sharing a linkId are joined between adjacent floors. */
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

export interface Floor {
  id: string;
  name: string;
  level: number;
  gridW: number;
  gridH: number;
  visible: boolean;
  /** Visitors only see this floor when their screen is on it or their route uses it (e.g. a small upper deck). */
  onDemand?: boolean;
  /** Floor surface: the whole grid (default) or only the cells under blocks (round buildings, atrium holes). */
  surface?: 'grid' | 'blocks';
  /** Smooth floor outline (see shape.ts). Absent or 'grid' = the whole grid rectangle. */
  shape?: FloorShape | null;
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
  /** Rectangles: corner radius in cells. */
  radius: number;
  /** Optional hole of the same kind (0 = none), offset from the centre along the shape's own axes. */
  holeW: number;
  holeH: number;
  holeX: number;
  holeY: number;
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

export interface MapSettings {
  floorHeight: number;
  cellSize: number;
  views: CameraView[];
  categories: Category[];
  visitor?: VisitorSettings;
  /** Look of the visitor page and the scene; absent = the editor's own look. */
  theme?: MapTheme;
}

export interface MapData {
  id: string;
  name: string;
  settings: MapSettings;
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
}

export const TYPE_DEFAULTS: Record<BlockType, { color: string; height: number; label: string }> = {
  room: { color: '#6c8ebf', height: 1, label: 'Room' },
  walkway: { color: '#d9d4c7', height: 0.04, label: 'Walkway' },
  obstacle: { color: '#4a4f57', height: 2, label: 'Obstacle' },
  stairs: { color: '#c9822b', height: 0.3, label: 'Stairs' },
  escalator: { color: '#2f9e8f', height: 0.3, label: 'Escalator' },
  kiosk: { color: '#d65db1', height: 1.8, label: 'Screen' },
  marker: { color: '#e5534b', height: 1, label: 'Marker' },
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
