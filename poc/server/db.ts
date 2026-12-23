import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Block, Floor, MapData, MapSummary, PublishInfo } from '../src/core/types.ts';
import { DEFAULT_SETTINGS } from '../src/core/types.ts';
import { demoMaps } from './seed.ts';
import { SLUG_RE, slugify } from '../src/core/slug.ts';
import { flattenDoc, upgradeMap } from '../src/core/tree.ts';
import type { MapDoc } from '../src/core/tree.ts';

const DB_PATH = resolve(process.env.DB_PATH ?? 'data/map.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS maps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    settings TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS floors (
    id TEXT PRIMARY KEY,
    map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    level INTEGER NOT NULL,
    grid_w INTEGER NOT NULL,
    grid_h INTEGER NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    floor_id TEXT NOT NULL REFERENCES floors(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    x INTEGER NOT NULL, y INTEGER NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
    height REAL NOT NULL,
    color TEXT NOT NULL,
    label TEXT NOT NULL,
    link_id TEXT,
    direction TEXT NOT NULL DEFAULT 'both',
    sort INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS published (
    id TEXT PRIMARY KEY,
    map_id TEXT NOT NULL UNIQUE REFERENCES maps(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    published_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS floors_map ON floors(map_id);
  CREATE UNIQUE INDEX IF NOT EXISTS published_id ON published(id);
  -- Old link names of renamed maps keep working.
  CREATE TABLE IF NOT EXISTS publish_aliases (
    alias TEXT PRIMARY KEY,
    map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS blocks_floor ON blocks(floor_id);
`);

// Migration: custom link names for rooms and screens.
if (!(db.prepare('PRAGMA table_info(blocks)').all() as { name: string }[]).some((c) => c.name === 'slug')) {
  db.exec('ALTER TABLE blocks ADD COLUMN slug TEXT');
}
// Migrations: place details, floor surface, uploaded images.
for (const [table, col, def] of [
  ['blocks', 'brand', "TEXT NOT NULL DEFAULT ''"],
  ['blocks', 'description', "TEXT NOT NULL DEFAULT ''"],
  ['blocks', 'image_id', 'TEXT'],
  ['blocks', 'logo', 'TEXT'],
  ['blocks', 'photos', 'TEXT'],
  ['blocks', 'form', 'TEXT'],
  ['floors', 'surface', "TEXT NOT NULL DEFAULT 'grid'"],
  ['floors', 'shape', 'TEXT'],
  ['floors', 'walkway_min_gap', 'INTEGER NOT NULL DEFAULT 0'],
] as const) {
  if (!(db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// Migration: floors shown to visitors only when needed.
if (!(db.prepare('PRAGMA table_info(floors)').all() as { name: string }[]).some((c) => c.name === 'on_demand')) {
  db.exec('ALTER TABLE floors ADD COLUMN on_demand INTEGER NOT NULL DEFAULT 0');
}
// Migration: room categories.
if (!(db.prepare('PRAGMA table_info(blocks)').all() as { name: string }[]).some((c) => c.name === 'category_id')) {
  db.exec('ALTER TABLE blocks ADD COLUMN category_id TEXT');
}
// Migration: the whole map as one block tree (plan 03). Maps saved before keep their floors/blocks rows.
if (!(db.prepare('PRAGMA table_info(maps)').all() as { name: string }[]).some((c) => c.name === 'doc')) {
  db.exec('ALTER TABLE maps ADD COLUMN doc TEXT');
}
// Migration: archived maps (kept 30 days before permanent deletion).
if (!(db.prepare('PRAGMA table_info(maps)').all() as { name: string }[]).some((c) => c.name === 'archived_at')) {
  db.exec('ALTER TABLE maps ADD COLUMN archived_at TEXT');
}
// User accounts (plan 09): users, their settings, sessions and one-time tokens.
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE, -- always lower-cased and trimmed
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    email_verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    look TEXT NOT NULL DEFAULT 'dark',
    labels TEXT NOT NULL DEFAULT 'floor',
    hints INTEGER NOT NULL DEFAULT 1,
    snap INTEGER NOT NULL DEFAULT 1,
    rotate_snap INTEGER NOT NULL DEFAULT 1,
    nudge INTEGER NOT NULL DEFAULT 1,
    place_mode TEXT NOT NULL DEFAULT 'draw',
    left_drag TEXT NOT NULL DEFAULT 'pan',
    right_drag TEXT NOT NULL DEFAULT 'look',
    units TEXT NOT NULL DEFAULT 'm',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, -- sha256 hex of the cookie token
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS email_verifications (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
`);
// Migration: map owners (plan 09). Filled in by the seed step later.
if (!(db.prepare('PRAGMA table_info(maps)').all() as { name: string }[]).some((c) => c.name === 'owner_id')) {
  db.exec('ALTER TABLE maps ADD COLUMN owner_id TEXT');
}

export { db };

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function listMaps(ownerId: string): MapSummary[] {
  purgeArchived();
  return db
    .prepare(
      'SELECT id, name, updated_at AS updatedAt, archived_at AS archivedAt FROM maps WHERE owner_id = ? ORDER BY updated_at DESC',
    )
    .all(ownerId) as unknown as MapSummary[];
}

export function mapOwner(id: string): string | null {
  const row = db.prepare('SELECT owner_id FROM maps WHERE id = ?').get(id) as { owner_id: string | null } | undefined;
  return row?.owner_id ?? null;
}

export function setMapOwner(id: string, ownerId: string): void {
  db.prepare('UPDATE maps SET owner_id = ? WHERE id = ?').run(ownerId, id);
}

export function getMap(id: string): MapData | null {
  const m = db.prepare('SELECT id, name, settings, doc, updated_at FROM maps WHERE id = ?').get(id) as
    | { id: string; name: string; settings: string; doc: string | null; updated_at: string }
    | undefined;
  if (!m) return null;
  if (m.doc) {
    const flat = flattenDoc(JSON.parse(m.doc) as MapDoc);
    return {
      id: m.id,
      name: m.name,
      settings: { ...DEFAULT_SETTINGS, ...flat.settings },
      ...(flat.buildings?.length ? { buildings: flat.buildings } : {}),
      floors: flat.floors.map(storedFloor),
      blocks: flat.blocks.map(storedBlock),
      updatedAt: m.updated_at,
    };
  }
  const floors = db
    .prepare('SELECT * FROM floors WHERE map_id = ? ORDER BY sort')
    .all(id)
    .map((r: any): Floor => ({
      id: r.id, name: r.name, level: r.level, gridW: r.grid_w, gridH: r.grid_h, visible: !!r.visible, onDemand: !!r.on_demand, surface: r.surface === 'blocks' ? 'blocks' : 'grid', shape: r.shape ? JSON.parse(r.shape) : null,
      ...(r.walkway_min_gap ? { walkwayMinGap: r.walkway_min_gap } : {}),
    }));
  const blocks = db
    .prepare(
      'SELECT b.* FROM blocks b JOIN floors f ON f.id = b.floor_id WHERE f.map_id = ? ORDER BY b.sort',
    )
    .all(id)
    .map((r: any): Block => ({
      id: r.id, floorId: r.floor_id, type: r.type, x: r.x, y: r.y, w: r.w, h: r.h,
      height: r.height, color: r.color, label: r.label, linkId: r.link_id, direction: r.direction,
      slug: r.slug ?? null,
      categoryId: r.category_id ?? null,
      brand: r.brand ?? '',
      description: r.description ?? '',
      imageId: r.image_id ?? null,
      logo: r.logo ?? null,
      photos: r.photos ? JSON.parse(r.photos) : [],
      ...(r.form ? JSON.parse(r.form) : {}),
    }));
  return {
    id: m.id,
    name: m.name,
    settings: { ...DEFAULT_SETTINGS, ...JSON.parse(m.settings) },
    floors,
    blocks,
    updatedAt: m.updated_at,
  };
}

/** A floor shaped exactly as the floors table gives it back, so the client sees the same either way. */
function storedFloor(f: Floor): Floor {
  return {
    id: f.id, name: f.name, level: f.level, gridW: f.gridW, gridH: f.gridH, visible: !!f.visible, onDemand: !!f.onDemand,
    surface: f.surface === 'blocks' ? 'blocks' : 'grid', shape: f.shape ? f.shape : null,
    ...(f.walkwayMinGap ? { walkwayMinGap: f.walkwayMinGap } : {}),
    ...(f.buildingId ? { buildingId: f.buildingId } : {}),
    ...(f.height !== undefined ? { height: f.height } : {}),
    ...(f.walls ? { walls: true } : {}),
  };
}

/** A block shaped exactly as the blocks table gives it back (defaults filled in, form fields only when set). */
function storedBlock(b: Block): Block {
  const form = formJson(b);
  return {
    id: b.id, floorId: b.floorId, type: b.type, x: b.x, y: b.y, w: b.w, h: b.h,
    height: b.height, color: b.color, label: b.label, linkId: b.linkId ?? null, direction: b.direction,
    slug: b.slug ?? null,
    categoryId: b.categoryId ?? null,
    brand: b.brand ?? '',
    description: b.description ?? '',
    imageId: b.imageId ?? null,
    logo: b.logo ?? null,
    photos: b.photos?.length ? b.photos : [],
    ...(form ? JSON.parse(form) : {}),
  };
}

/** Block outline settings, stored only when they differ from a plain trimmed rectangle. */
function formJson(b: Block) {
  const f: Partial<Block> = {};
  if (b.shape && b.shape !== 'rect') f.shape = b.shape;
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  if (b.shape === 'custom' && b.points?.length) {
    f.points = b.points.map(([u, v]) => [round6(u), round6(v)]);
    if (b.holes?.length) f.holes = b.holes.map((h) => h.map(([u, v]) => [round6(u), round6(v)]));
  }
  if (b.radius?.some((r) => r > 0)) f.radius = b.radius;
  if (b.turn) f.turn = b.turn;
  if (b.rotation) f.rotation = b.rotation;
  if (b.fit === false) f.fit = false;
  if (b.groupId) f.groupId = b.groupId;
  if (b.info?.length) f.info = b.info;
  if (b.url) f.url = b.url;
  if (b.visitor) f.visitor = b.visitor;
  if (b.notice) f.notice = b.notice;
  if (b.closed) f.closed = true;
  if (b.walls) f.walls = true;
  if (b.door) f.door = b.door;
  return Object.keys(f).length ? JSON.stringify(f) : null;
}

/**
 * Replaces the whole map in one transaction: the block tree goes into maps.doc. Old floors/blocks
 * rows are left as they are (only read for maps without a doc).
 */
export function saveMap(map: MapData): MapData {
  tx(() => {
    db.prepare(
      `INSERT INTO maps (id, name, settings, doc) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, settings = excluded.settings, doc = excluded.doc,
       updated_at = datetime('now')`,
    ).run(map.id, map.name, JSON.stringify(map.settings), JSON.stringify(upgradeMap(map)));
  });
  return getMap(map.id)!;
}

export function createMap(name: string, ownerId: string): MapData {
  const floorId = randomUUID();
  const map: MapData = {
    id: randomUUID(),
    name,
    settings: { ...DEFAULT_SETTINGS },
    floors: [{ id: floorId, name: 'Ground floor', level: 0, gridW: 40, gridH: 28, visible: true }],
    blocks: [],
  };
  tx(() => {
    db.prepare('INSERT INTO maps (id, name, settings, doc, owner_id) VALUES (?, ?, ?, ?, ?)').run(
      map.id,
      map.name,
      JSON.stringify(map.settings),
      JSON.stringify(upgradeMap(map)),
      ownerId,
    );
  });
  return getMap(map.id)!;
}

export function deleteMap(id: string): boolean {
  return db.prepare('DELETE FROM maps WHERE id = ?').run(id).changes > 0;
}

export function archiveMap(id: string, archived: boolean): boolean {
  return (
    db
      .prepare('UPDATE maps SET archived_at = ? WHERE id = ?')
      .run(archived ? new Date().toISOString() : null, id).changes > 0
  );
}

/** Deletes maps archived more than 30 days ago, using deleteMap so related rows cascade. */
export function purgeArchived(): number {
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  return tx(() => {
    const ids = db
      .prepare('SELECT id FROM maps WHERE archived_at IS NOT NULL AND archived_at < ?')
      .all(cutoff) as { id: string }[];
    return ids.filter((r) => deleteMap(r.id)).length;
  });
}

/** Deletes every archived map for one owner now, using deleteMap so related rows cascade. */
export function deleteArchived(ownerId: string): number {
  return tx(() => {
    const ids = db
      .prepare('SELECT id FROM maps WHERE archived_at IS NOT NULL AND owner_id = ?')
      .all(ownerId) as { id: string }[];
    return ids.filter((r) => deleteMap(r.id)).length;
  });
}

// ── Publishing ─────────────────────────────────────────────
/** Error with an HTTP status, for the API layer. */
export class HttpError extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 429;
  constructor(status: 400 | 401 | 403 | 404 | 409 | 429, message: string) {
    super(message);
    this.status = status;
  }
}

const slugTaken = (slug: string, mapId: string) =>
  !!db.prepare('SELECT 1 FROM published WHERE id = ? AND map_id <> ?').get(slug, mapId) ||
  !!db.prepare('SELECT 1 FROM publish_aliases WHERE alias = ? AND map_id <> ?').get(slug, mapId);

/** A free link name based on the map name: "demo-building", then "demo-building-2"… */
function freeSlug(name: string, mapId: string) {
  const base = slugify(name) || `map-${randomBytes(3).toString('hex')}`;
  let s = base;
  for (let n = 2; slugTaken(s, mapId); n++) s = `${base}-${n}`;
  return s;
}

export function getPublishInfo(mapId: string): PublishInfo | null {
  const m = db.prepare('SELECT updated_at FROM maps WHERE id = ?').get(mapId) as { updated_at: string } | undefined;
  if (!m) return null;
  const p = db.prepare('SELECT id, published_at FROM published WHERE map_id = ?').get(mapId) as
    | { id: string; published_at: string }
    | undefined;
  return { publishId: p?.id ?? null, publishedAt: p?.published_at ?? null, mapUpdatedAt: m.updated_at };
}

/**
 * Publishes (or refreshes) the visitor snapshot. The link name stays the same across
 * updates unless `slug` asks to rename it (which breaks the old link).
 */
export function publishMap(mapId: string, slug?: string): PublishInfo | null {
  const map = getMap(mapId);
  if (!map) return null;
  const current = getPublishInfo(mapId)?.publishId ?? null;
  let id = current ?? freeSlug(map.name, mapId);
  if (slug !== undefined && slug !== current) {
    if (!SLUG_RE.test(slug)) throw new HttpError(400, 'Use 1–60 lowercase letters, numbers and dashes.');
    if (slugTaken(slug, mapId)) throw new HttpError(409, `“${slug}” is already used by another map.`);
    if (current) {
      db.prepare('UPDATE published SET id = ? WHERE map_id = ?').run(slug, mapId);
      db.prepare('INSERT OR IGNORE INTO publish_aliases (alias, map_id) VALUES (?, ?)').run(current, mapId);
      db.prepare('DELETE FROM publish_aliases WHERE alias = ?').run(slug);
    }
    id = slug;
  }
  // Visitors never learn the editable map's id.
  const snapshot: MapData = { ...map, id, updatedAt: undefined };
  db.prepare(
    `INSERT INTO published (id, map_id, data) VALUES (?, ?, ?)
     ON CONFLICT(map_id) DO UPDATE SET data = excluded.data, published_at = datetime('now')`,
  ).run(id, mapId, JSON.stringify(snapshot));
  return getPublishInfo(mapId);
}

export function unpublishMap(mapId: string): boolean {
  db.prepare('DELETE FROM publish_aliases WHERE map_id = ?').run(mapId);
  return db.prepare('DELETE FROM published WHERE map_id = ?').run(mapId).changes > 0;
}

export function getPublished(publishId: string): MapData | null {
  const row = db.prepare(
    `SELECT data, published_at FROM published WHERE id = ?
     UNION ALL
     SELECT p.data, p.published_at FROM publish_aliases a JOIN published p ON p.map_id = a.map_id WHERE a.alias = ?
     LIMIT 1`,
  ).get(publishId, publishId) as
    | { data: string; published_at: string }
    | undefined;
  return row ? { ...JSON.parse(row.data), updatedAt: row.published_at } : null;
}

purgeArchived();
if ((db.prepare('SELECT COUNT(*) AS n FROM maps').get() as { n: number }).n === 0) {
  demoMaps().forEach((m) => saveMap(m));
}

// ── Images ─────────────────────────────────────────────────
export const MAX_IMAGE_BYTES = 600 * 1024;

/** Detects PNG, JPEG, WebP and GIF by their magic bytes; anything else is refused. */
export function sniffImage(buf: Uint8Array): string | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => buf[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  return null;
}

export function saveImage(mapId: string, data: Uint8Array): string {
  if (!getMap(mapId)) throw new HttpError(404, 'Map not found');
  if (data.byteLength > MAX_IMAGE_BYTES) throw new HttpError(400, 'Image too large (max 600 KB).');
  const mime = sniffImage(data);
  if (!mime) throw new HttpError(400, 'Use a PNG, JPEG, WebP or GIF image.');
  const id = randomUUID();
  db.prepare('INSERT INTO images (id, map_id, mime, data) VALUES (?, ?, ?, ?)').run(id, mapId, mime, data);
  return id;
}

// ── Fonts (stored with the images; served the same way) ────
export const MAX_FONT_BYTES = 1536 * 1024;

/** Detects WOFF2, WOFF, TrueType and OpenType fonts by their signature. */
export function sniffFont(buf: Uint8Array): string | null {
  const tag = String.fromCharCode(...buf.slice(0, 4));
  if (tag === 'wOF2') return 'font/woff2';
  if (tag === 'wOFF') return 'font/woff';
  if (tag === 'OTTO') return 'font/otf';
  if (tag === 'true' || (buf[0] === 0 && buf[1] === 1 && buf[2] === 0 && buf[3] === 0)) return 'font/ttf';
  return null;
}

export function saveFont(mapId: string, data: Uint8Array): string {
  if (!getMap(mapId)) throw new HttpError(404, 'Map not found');
  if (data.byteLength > MAX_FONT_BYTES) throw new HttpError(400, 'Font too large (max 1.5 MB). WOFF2 files are smallest.');
  const mime = sniffFont(data);
  if (!mime) throw new HttpError(400, 'Use a WOFF2, WOFF, TTF or OTF font file.');
  const id = randomUUID();
  db.prepare('INSERT INTO images (id, map_id, mime, data) VALUES (?, ?, ?, ?)').run(id, mapId, mime, data);
  return id;
}

export function getImage(id: string): { mime: string; data: Uint8Array } | null {
  return (db.prepare('SELECT mime, data FROM images WHERE id = ?').get(id) as { mime: string; data: Uint8Array } | undefined) ?? null;
}
