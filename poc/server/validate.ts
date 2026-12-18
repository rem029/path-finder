import type { Block, BlockGroup, Building, CameraView, Floor, MapData } from '../src/core/types.ts';
import { BLOCK_SHAPE_VALUES, BLOCK_TYPES, DEFAULT_SETTINGS, DOOR_SIDES, isConnector, isMediaSrc, isPoint, MAX_INFO_ROWS, safeUrl, VISITOR_CAMERAS, VISITOR_ROLES } from '../src/core/types.ts';
import { normalizeRotation } from '../src/core/blockShape.ts';
import type { InfoRow } from '../src/core/types.ts';
import type { FloorShape } from '../src/core/types.ts';
import { slugify } from '../src/core/slug.ts';
import type { MapTheme } from '../src/core/theme.ts';
import { BLOCK_STYLES, DEFAULT_THEME, isKnownFont, THEME_MODES, THEME_PRESETS } from '../src/core/theme.ts';

const MAX_BUILDINGS = 20;
const MAX_FLOORS = 50;
const MAX_BLOCKS = 5000;
const MAX_GRID = 500;

const str = (v: unknown, max = 120, fallback = '') =>
  typeof v === 'string' ? v.slice(0, max) : fallback;
const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#888888');
const vec3 = (v: unknown): [number, number, number] =>
  Array.isArray(v) && v.length === 3 ? (v.map((n) => num(n, -1e5, 1e5, 0)) as any) : [0, 0, 0];

/** Coerces an untrusted request body into a well-formed MapData, or throws. */
export function parseMap(id: string, body: any): MapData {
  if (!body || typeof body !== 'object') throw new Error('Body must be a map object');
  if (!Array.isArray(body.floors) || !Array.isArray(body.blocks)) throw new Error('floors and blocks are required');
  if (body.floors.length > MAX_FLOORS) throw new Error(`At most ${MAX_FLOORS} floors`);
  if (body.blocks.length > MAX_BLOCKS) throw new Error(`At most ${MAX_BLOCKS} blocks`);

  const s = body.settings ?? {};
  const views: CameraView[] = (Array.isArray(s.views) ? s.views : []).slice(0, 20).map((v: any) => ({
    name: str(v?.name, 40, 'View'),
    position: vec3(v?.position),
    target: vec3(v?.target),
    ortho: !!v?.ortho,
    visitor: !!v?.visitor,
  }));
  const vs = s.visitor ?? {};
  const startIdx = Number.isInteger(vs.start) && vs.start >= 0 && vs.start < views.length && views[vs.start].visitor ? vs.start : null;
  const visitor = { camera: VISITOR_CAMERAS.includes(vs.camera) ? vs.camera : 'free', start: startIdx } as const;

  const theme = parseTheme(s.theme);

  const categories = (Array.isArray(s.categories) ? s.categories : []).slice(0, 40)
    .map((c: any) => ({ id: str(c?.id, 64), name: str(c?.name, 40, 'Category').trim() || 'Category', color: color(c?.color) }))
    .filter((c: { id: string }, i: number, all: { id: string }[]) => c.id && all.findIndex((o) => o.id === c.id) === i);
  const categoryIds = new Set(categories.map((c: { id: string }) => c.id));

  const buildingIds = new Set<string>();
  const buildings: Building[] = (Array.isArray(body.buildings) ? body.buildings : []).slice(0, MAX_BUILDINGS)
    .map((b: any): Building => {
      const turn = int(b?.turn, 0, 3, 0);
      const rotation = typeof b?.rotation === 'number' || typeof b?.rotation === 'string' ? normalizeRotation(b.rotation) : 0;
      const elevation = num(b?.elevation, -50, 500, 0);
      const standsOn = str(b?.standsOn, 64);
      return {
        id: str(b?.id, 64),
        name: str(b?.name, 60).trim() || 'Building',
        x: int(b?.x, -2000, 2000, 0) || 0,
        y: int(b?.y, -2000, 2000, 0) || 0,
        ...(turn ? { turn } : {}),
        ...(rotation ? { rotation } : {}),
        ...(elevation ? { elevation } : {}),
        ...(standsOn ? { standsOn } : {}),
      };
    })
    .filter((b: Building) => b.id && !buildingIds.has(b.id) && buildingIds.add(b.id));

  const floors: Floor[] = body.floors.map((f: any) => ({
    id: str(f.id, 64),
    name: str(f.name, 60, 'Floor'),
    level: int(f.level, -20, 200, 0),
    gridW: int(f.gridW, 4, MAX_GRID, 40),
    gridH: int(f.gridH, 4, MAX_GRID, 28),
    visible: f.visible !== false,
    ...(typeof f.buildingId === 'string' && buildingIds.has(f.buildingId) ? { buildingId: f.buildingId } : {}),
    ...(typeof f.height === 'number' && Number.isFinite(f.height) ? { height: Math.min(50, Math.max(1, f.height)) } : {}),
    onDemand: f.onDemand === true,
    surface: f.surface === 'blocks' ? 'blocks' : 'grid',
    shape: parseShape(f.shape),
    ...(int(f.walkwayMinGap, 0, 400, 0) ? { walkwayMinGap: int(f.walkwayMinGap, 0, 400, 0) } : {}),
    ...(f.walls === true ? { walls: true } : {}),
  }));
  const floorIds = new Set(floors.map((f) => f.id));
  if (floors.some((f) => !f.id) || floorIds.size !== floors.length) throw new Error('Floor ids must be unique');
  const layoutFloorIds = new Set(floors.filter((f) => !f.buildingId).map((f) => f.id));
  for (const b of buildings) {
    if (b.standsOn && !layoutFloorIds.has(b.standsOn)) delete b.standsOn;
  }

  const blockIds = new Set<string>();
  const blocks: Block[] = body.blocks.map((b: any) => {
    const hasCustom = b.shape === 'custom' && Array.isArray(b.points) && b.points.length >= 3;
    const holes = hasCustom && Array.isArray(b.holes)
      ? b.holes
          .filter((h: any) => Array.isArray(h) && h.length >= 3)
          .slice(0, 200)
          .map((h: any) => h.slice(0, 2000).map((p: any) => [num(p?.[0], 0, 1, 0), num(p?.[1], 0, 1, 0)] as [number, number]))
      : [];
    const block: Block = {
      id: str(b.id, 64),
      floorId: str(b.floorId, 64),
      type: BLOCK_TYPES.includes(b.type) ? b.type : 'room',
      x: int(b.x, 0, MAX_GRID, 0),
      y: int(b.y, 0, MAX_GRID, 0),
      w: int(b.w, 1, MAX_GRID, 1),
      h: int(b.h, 1, MAX_GRID, 1),
      height: num(b.height, 0.01, 50, 1),
      shape: BLOCK_SHAPE_VALUES.includes(b.shape) && (b.shape !== 'custom' || hasCustom) ? b.shape : 'rect',
      radius: Array.isArray(b.radius) ? [0, 1, 2, 3].map((i) => num(b.radius[i], 0, MAX_GRID, 0)) : [0, 0, 0, 0],
      turn: int(b.turn, 0, 3, 0),
      ...(hasCustom
        ? { points: b.points.slice(0, 2000).map((p: any) => [num(p?.[0], 0, 1, 0), num(p?.[1], 0, 1, 0)] as [number, number]) }
        : {}),
      ...(holes.length ? { holes } : {}),
      fit: b.fit !== false,
      color: color(b.color),
      label: str(b.label, 80),
      linkId: b.linkId ? str(b.linkId, 64) : null,
      direction: ['up', 'down', 'both'].includes(b.direction) ? b.direction : 'both',
      slug: typeof b.slug === 'string' && slugify(b.slug) ? slugify(b.slug) : null,
      categoryId: typeof b.categoryId === 'string' && categoryIds.has(b.categoryId) ? b.categoryId : null,
      brand: str(b.brand, 60).trim(),
      description: str(b.description, 600).trim(),
      imageId: typeof b.imageId === 'string' && /^[0-9a-f-]{36}$/.test(b.imageId) ? b.imageId : null,
      logo: isMediaSrc(b.logo) ? b.logo : null,
      photos: (Array.isArray(b.photos) ? b.photos : [])
        .filter((p: any) => p && isMediaSrc(p.src))
        .slice(0, 8)
        .map((p: any) => ({ src: p.src, ...(typeof p.credit === 'string' && p.credit.trim() ? { credit: str(p.credit, 200).trim() } : {}) })),
    };
    if (typeof b.groupId === 'string' && b.groupId) block.groupId = str(b.groupId, 64);
    // Details any block can carry (plan 02); stored only when set.
    const info = (Array.isArray(b.info) ? b.info : []).slice(0, MAX_INFO_ROWS)
      .map((r: any) => ({ label: str(r?.label, 40).trim(), value: str(r?.value, 200).trim() }))
      .filter((r: InfoRow) => r.label || r.value);
    if (info.length) block.info = info;
    const url = safeUrl(b.url);
    if (url) block.url = url;
    if (VISITOR_ROLES.includes(b.visitor)) block.visitor = b.visitor;
    const notice = str(b.notice, 120).trim();
    if (notice) block.notice = notice;
    if (b.closed === true && isConnector(block.type)) block.closed = true;
    if (b.walls === true && block.type === 'room') block.walls = true;
    if (
      block.type === 'room' &&
      b.door && typeof b.door === 'object' &&
      DOOR_SIDES.includes(b.door.side) &&
      typeof b.door.at === 'number' && Number.isFinite(b.door.at)
    ) {
      const at = Math.round(Math.min(1, Math.max(0, b.door.at)) * 1000) / 1000 || 0;
      block.door = { side: b.door.side, at };
    }
    const rotation = typeof b.rotation === 'number' || typeof b.rotation === 'string' ? normalizeRotation(b.rotation) : 0;
    if (rotation && !isPoint(block.type)) block.rotation = rotation;
    if (!block.id || blockIds.has(block.id)) throw new Error('Block ids must be unique');
    if (!floorIds.has(block.floorId)) throw new Error(`Block ${block.id} references an unknown floor`);
    blockIds.add(block.id);
    return block;
  });

  // Groups: on a known floor, unique, and only kept while they hold blocks on that same floor
  // (directly or through groups inside them).
  const groupIds = new Set<string>();
  const groups: BlockGroup[] = (Array.isArray(s.groups) ? s.groups : []).slice(0, 1000)
    .map((g: any) => ({
      id: str(g?.id, 64), name: str(g?.name, 60).trim() || 'Group', floorId: str(g?.floorId, 64),
      ...(g?.hidden === true ? { hidden: true } : {}),
      ...(typeof g?.parentId === 'string' && g.parentId ? { parentId: str(g.parentId, 64) } : {}),
    }))
    .filter((g: BlockGroup) => g.id && floorIds.has(g.floorId) && !groupIds.has(g.id) && groupIds.add(g.id));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  // Parent: another known group on the same floor.
  for (const g of groups) {
    if (g.parentId && (g.parentId === g.id || groupById.get(g.parentId)?.floorId !== g.floorId)) delete g.parentId;
  }
  // No cycles: a group whose parents lead back to itself goes onto the floor. Groups are fixed one at
  // a time, so each cycle loses one link and groups hanging below a cycle keep their parent.
  for (const g of groups) {
    const seen = new Set<string>();
    for (let p = groupById.get(g.parentId ?? ''); p && !seen.has(p.id); p = groupById.get(p.parentId ?? '')) {
      if (p.id === g.id) { delete g.parentId; break; }
      seen.add(p.id);
    }
  }
  for (const b of blocks) if (b.groupId && groupById.get(b.groupId)?.floorId !== b.floorId) delete b.groupId;
  // A group is used when a block sits in it or in any group below it.
  const used = new Set<string>();
  for (const b of blocks) {
    for (let g = groupById.get(b.groupId ?? ''); g && !used.has(g.id); g = groupById.get(g.parentId ?? '')) used.add(g.id);
  }
  const liveGroups = groups.filter((g) => used.has(g.id));
  for (const g of liveGroups) if (g.parentId && !used.has(g.parentId)) delete g.parentId;

  return {
    id,
    name: str(body.name, 80, 'Untitled map') || 'Untitled map',
    settings: {
      floorHeight: num(s.floorHeight, 1, 50, DEFAULT_SETTINGS.floorHeight),
      cellSize: num(s.cellSize, 0.1, 100, DEFAULT_SETTINGS.cellSize),
      views,
      categories,
      visitor,
      ...(theme ? { theme } : {}),
      ...(liveGroups.length ? { groups: liveGroups } : {}),
    },
    ...(buildings.length ? { buildings } : {}),
    floors,
    blocks,
  };
}

/** Unknown fields are dropped and bad values fall back to the editor's own look. */
function parseTheme(t: any): MapTheme | undefined {
  if (!t || typeof t !== 'object') return undefined;
  const d = DEFAULT_THEME;
  const c = (v: unknown, fb: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fb);
  const pick = <T,>(list: readonly T[], v: unknown, fb: T) => (list.includes(v as T) ? (v as T) : fb);
  const fonts = (Array.isArray(t.fonts) ? t.fonts : []).slice(0, 8)
    .filter((f: any) => typeof f?.id === 'string' && /^[0-9a-f-]{36}$/.test(f.id))
    .map((f: any) => ({ id: f.id as string, name: str(f.name, 60, 'Font').trim() || 'Font' }));
  // 'serif' was the only heading choice before the font library.
  const headings = t.headings === 'serif' ? 'libre-baskerville' : t.headings;
  return {
    preset: THEME_PRESETS.some((p) => p.id === t.preset) ? t.preset : 'custom',
    mode: pick(THEME_MODES, t.mode, d.mode),
    primary: c(t.primary, d.primary),
    onPrimary: c(t.onPrimary, d.onPrimary),
    secondary: c(t.secondary, d.secondary),
    surface: c(t.surface, d.surface),
    card: c(t.card, d.card),
    text: c(t.text, d.text),
    ground: c(t.ground, d.ground),
    floor: c(t.floor, d.floor),
    walkway: t.walkway === null ? null : c(t.walkway, '#d9d4c7'),
    route: c(t.route, d.route),
    radius: int(t.radius, 0, 24, d.radius),
    font: isKnownFont(t.font, fonts) ? t.font : d.font,
    headings: headings === 'same' || isKnownFont(headings, fonts) ? headings : d.headings,
    blocks: pick(BLOCK_STYLES, t.blocks, d.blocks),
    ...(fonts.length ? { fonts } : {}),
  };
}

function parseShape(s: any): FloorShape | null {
  if (!s || typeof s !== 'object' || !['rect', 'oval'].includes(s.kind)) return null;
  const n = (x: unknown, min: number, max: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : d);
  return {
    kind: s.kind, cx: n(s.cx, -MAX_GRID, MAX_GRID * 2, 0), cy: n(s.cy, -MAX_GRID, MAX_GRID * 2, 0),
    w: n(s.w, 1, MAX_GRID * 2, 10), h: n(s.h, 1, MAX_GRID * 2, 10), rotation: n(s.rotation, -360, 360, 0), radius: n(s.radius, 0, MAX_GRID, 0),
    holeW: n(s.holeW, 0, MAX_GRID * 2, 0), holeH: n(s.holeH, 0, MAX_GRID * 2, 0), holeX: n(s.holeX, -MAX_GRID, MAX_GRID, 0), holeY: n(s.holeY, -MAX_GRID, MAX_GRID, 0),
    ...(s.trim === false ? { trim: false } : {}),
    ...(Array.isArray(s.radii) && s.radii.length === 4 ? { radii: s.radii.map((r: unknown) => n(r, 0, MAX_GRID, 0)) as [number, number, number, number] } : {}),
  };
}
