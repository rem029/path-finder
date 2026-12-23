import type { EditorSettings } from './settings.ts';
import type { MapData, MapSummary, PublishInfo, User } from './types.ts';

export type ApiError = Error & { body?: Record<string, unknown>; status?: number };

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401 && url.startsWith('/api/maps')) {
      location.assign('/signin');
    }
    const err = new Error(typeof data.error === 'string' ? data.error : `${method} ${url} failed (${res.status})`) as ApiError;
    err.body = data;
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  // ── Accounts ─────────────────────────────────────────────
  me: () => req<{ user: User | null }>('GET', '/api/auth/me'),
  signup: (body: { name: string; email: string; password: string }) => req<{ ok: true }>('POST', '/api/auth/signup', body),
  verify: (token: string) => req<{ ok: true }>('POST', '/api/auth/verify', { token }),
  resend: (email: string) => req<{ ok: true }>('POST', '/api/auth/resend', { email }),
  login: (body: { email: string; password: string }) => req<{ user: User }>('POST', '/api/auth/login', body),
  logout: () => req<void>('POST', '/api/auth/logout'),
  forgot: (email: string) => req<{ ok: true }>('POST', '/api/auth/forgot', { email }),
  reset: (body: { token: string; password: string }) => req<{ ok: true }>('POST', '/api/auth/reset', body),
  updateMe: (body: { name?: string; email?: string; password?: string; currentPassword: string }) =>
    req<{ user: User }>('PUT', '/api/me', body),
  getMySettings: () => req<{ settings: EditorSettings; saved: boolean }>('GET', '/api/me/settings'),
  saveMySettings: (s: EditorSettings) => req<EditorSettings>('PUT', '/api/me/settings', s),

  // ── Maps ─────────────────────────────────────────────────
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
    if (res.status === 401) location.assign('/signin');
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!res.ok) throw new Error(body.error ?? 'Upload failed');
    return body.id as string;
  },
  uploadFont: async (mapId: string, file: File) => {
    const res = await fetch(`/api/maps/${mapId}/fonts`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
    if (res.status === 401) location.assign('/signin');
    const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
    if (!res.ok) throw new Error(body.error ?? 'Upload failed');
    return body.id as string;
  },
  publish: (id: string, slug?: string) => req<PublishInfo>('POST', `/api/maps/${id}/publish`, slug ? { slug } : undefined),
  unpublish: (id: string) => req<void>('DELETE', `/api/maps/${id}/publish`),
  getPublic: (publishId: string) => req<MapData>('GET', `/api/public/${encodeURIComponent(publishId)}`),
};
