import type { MapData, MapSummary } from './types.ts';

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `${method} ${url} failed (${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  listMaps: () => req<MapSummary[]>('GET', '/api/maps'),
  getMap: (id: string) => req<MapData>('GET', `/api/maps/${id}`),
  createMap: (name: string) => req<MapData>('POST', '/api/maps', { name }),
  saveMap: (map: MapData) => req<MapData>('PUT', `/api/maps/${map.id}`, map),
  deleteMap: (id: string) => req<void>('DELETE', `/api/maps/${id}`),
};
