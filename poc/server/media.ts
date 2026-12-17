import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MapData, Photo } from '../src/core/types.ts';

/**
 * Demo media (logos and photos) lives in public/media, which is not in git.
 * public/media/manifest.json maps "<map name>::<place label>" to its files; when it is
 * present, freshly seeded demo maps pick their media up from it.
 */
type Manifest = { places: Record<string, { logo?: string; photos?: Photo[] }> };

export function applyMedia(map: MapData): MapData {
  const file = resolve('public/media/manifest.json');
  if (!existsSync(file)) return map;
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  for (const b of map.blocks) {
    const m = manifest.places[`${map.name}::${b.label}`];
    if (!m) continue;
    if (m.logo && !b.imageId) b.logo = m.logo;
    if (m.photos?.length) b.photos = m.photos;
  }
  return map;
}
