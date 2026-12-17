import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Block, Floor, MapData, MapSummary } from '../src/core/types.ts';
import { DEFAULT_SETTINGS } from '../src/core/types.ts';
import { demoMap } from './seed.ts';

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
  CREATE INDEX IF NOT EXISTS floors_map ON floors(map_id);
  CREATE INDEX IF NOT EXISTS blocks_floor ON blocks(floor_id);
`);

function tx<T>(fn: () => T): T {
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

export function listMaps(): MapSummary[] {
  return db
    .prepare('SELECT id, name, updated_at AS updatedAt FROM maps ORDER BY updated_at DESC')
    .all() as unknown as MapSummary[];
}

export function getMap(id: string): MapData | null {
  const m = db.prepare('SELECT id, name, settings, updated_at FROM maps WHERE id = ?').get(id) as
    | { id: string; name: string; settings: string; updated_at: string }
    | undefined;
  if (!m) return null;
  const floors = db
    .prepare('SELECT * FROM floors WHERE map_id = ? ORDER BY sort')
    .all(id)
    .map((r: any): Floor => ({
      id: r.id, name: r.name, level: r.level, gridW: r.grid_w, gridH: r.grid_h, visible: !!r.visible,
    }));
  const blocks = db
    .prepare(
      'SELECT b.* FROM blocks b JOIN floors f ON f.id = b.floor_id WHERE f.map_id = ? ORDER BY b.sort',
    )
    .all(id)
    .map((r: any): Block => ({
      id: r.id, floorId: r.floor_id, type: r.type, x: r.x, y: r.y, w: r.w, h: r.h,
      height: r.height, color: r.color, label: r.label, linkId: r.link_id, direction: r.direction,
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

/** Replaces the whole map (floors and blocks) in one transaction. */
export function saveMap(map: MapData): MapData {
  tx(() => {
    db.prepare(
      `INSERT INTO maps (id, name, settings) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, settings = excluded.settings,
       updated_at = datetime('now')`,
    ).run(map.id, map.name, JSON.stringify(map.settings));
    db.prepare('DELETE FROM floors WHERE map_id = ?').run(map.id);
    const insFloor = db.prepare(
      'INSERT INTO floors (id, map_id, name, level, grid_w, grid_h, visible, sort) VALUES (?,?,?,?,?,?,?,?)',
    );
    map.floors.forEach((f, i) =>
      insFloor.run(f.id, map.id, f.name, f.level, f.gridW, f.gridH, f.visible ? 1 : 0, i),
    );
    const insBlock = db.prepare(
      `INSERT INTO blocks (id, floor_id, type, x, y, w, h, height, color, label, link_id, direction, sort)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    map.blocks.forEach((b, i) =>
      insBlock.run(b.id, b.floorId, b.type, b.x, b.y, b.w, b.h, b.height, b.color, b.label,
        b.linkId, b.direction, i),
    );
  });
  return getMap(map.id)!;
}

export function createMap(name: string): MapData {
  const floorId = randomUUID();
  return saveMap({
    id: randomUUID(),
    name,
    settings: { ...DEFAULT_SETTINGS },
    floors: [{ id: floorId, name: 'Ground floor', level: 0, gridW: 40, gridH: 28, visible: true }],
    blocks: [],
  });
}

export function deleteMap(id: string): boolean {
  return db.prepare('DELETE FROM maps WHERE id = ?').run(id).changes > 0;
}

if (listMaps().length === 0) saveMap(demoMap());
