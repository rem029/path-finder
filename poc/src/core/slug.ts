import type { Block, MapData } from './types.ts';

/** "Screen G-1 (Lobby)" → "screen-g-1-lobby". */
export function slugify(text: string, max = 60): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

/** Rooms and screens are addressable in visitor links. */
export const hasSlug = (b: Block) => b.type === 'room' || b.type === 'marker' || b.type === 'kiosk';

/**
 * Link names for every room and screen of a map. A block's custom `slug` wins;
 * otherwise it follows the label. Clashes get "-2", "-3"… in block order, so
 * the result is the same on every device and in the published snapshot.
 */
export function slugMap(map: Pick<MapData, 'blocks'>): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const take = (b: Block, base: string) => {
    let s = base;
    for (let n = 2; used.has(s); n++) s = `${base}-${n}`;
    used.add(s);
    out.set(b.id, s);
  };
  const blocks = map.blocks.filter(hasSlug);
  // Custom names first, so an auto name never steals one.
  for (const b of blocks) if (b.slug && SLUG_RE.test(b.slug)) take(b, b.slug);
  for (const b of blocks) if (!out.has(b.id)) take(b, slugify(b.label) || b.type);
  return out;
}

/** Finds a room or screen by link name, or by id (older links). */
export function findBySlug(map: Pick<MapData, 'blocks'>, key: string | null): Block | null {
  if (!key) return null;
  const byId = map.blocks.find((b) => b.id === key);
  if (byId) return byId;
  for (const [id, slug] of slugMap(map)) if (slug === key) return map.blocks.find((b) => b.id === id) ?? null;
  return null;
}
