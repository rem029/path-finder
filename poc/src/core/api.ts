import type { MapData, MapSummary, PublishInfo } from './types.ts';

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
  archiveMap: (id: string) => req<void>('POST', `/api/maps/${id}/archive`),
  restoreMap: (id: string) => req<void>('DELETE', `/api/maps/${id}/archive`),
  deleteArchived: () => req<{ deleted: number }>('DELETE', '/api/maps/archived'),
  publishInfo: (id: string) => req<PublishInfo>('GET', `/api/maps/${id}/publish`),
  uploadImage: async (mapId: string, blob: Blob) => {
    const res = await fetch(`/api/maps/${mapId}/images`, { method: 'POST', body: blob, headers: { 'Content-Type': blob.type } });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? 'Upload failed');
    return body.id as string;
  },
  uploadFont: async (mapId: string, file: File) => {
    const res = await fetch(`/api/maps/${mapId}/fonts`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? 'Upload failed');
    return body.id as string;
  },
  publish: (id: string, slug?: string) => req<PublishInfo>('POST', `/api/maps/${id}/publish`, slug ? { slug } : undefined),
  unpublish: (id: string) => req<void>('DELETE', `/api/maps/${id}/publish`),
  getPublic: (publishId: string) => req<MapData>('GET', `/api/public/${encodeURIComponent(publishId)}`),
};
