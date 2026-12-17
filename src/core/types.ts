export type BlockType = 'room' | 'walkway' | 'obstacle' | 'stairs' | 'escalator';
export type Direction = 'up' | 'down' | 'both';

export const BLOCK_TYPES: BlockType[] = ['room', 'walkway', 'obstacle', 'stairs', 'escalator'];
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
}

export interface Floor {
  id: string;
  name: string;
  level: number;
  gridW: number;
  gridH: number;
  visible: boolean;
}

export interface CameraView {
  name: string;
  position: [number, number, number];
  target: [number, number, number];
  ortho: boolean;
}

export interface MapSettings {
  floorHeight: number;
  cellSize: number;
  views: CameraView[];
}

export interface MapData {
  id: string;
  name: string;
  settings: MapSettings;
  floors: Floor[];
  blocks: Block[];
  updatedAt?: string;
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
};

export const DEFAULT_SETTINGS: MapSettings = { floorHeight: 4, cellSize: 1, views: [] };
