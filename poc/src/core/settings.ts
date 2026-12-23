/**
 * Editor-only preferences, saved with the user's account and cached locally in `localStorage`
 * (`wayfinder:settings`) so the editor starts without waiting for the server.
 * The visitor page never reads these settings, and this module stays safe to import on the server.
 */

/** all: every visible floor · floor: the current floor only · off: only route, selection and "you are here". */
export type LabelMode = 'all' | 'floor' | 'off';

export interface EditorSettings {
  look: 'dark' | 'light';
  labels: LabelMode;
  hints: boolean;
  snap: boolean;
  rotateSnap: boolean;
  nudge: 1 | 2 | 5;
  placeMode: 'draw' | 'drag';
  leftDrag: 'pan' | 'orbit';
  rightDrag: 'look' | 'orbit' | 'pan';
  units: 'm' | 'ft';
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  look: 'dark',
  labels: 'floor',
  hints: true,
  snap: true,
  rotateSnap: true,
  nudge: 1,
  placeMode: 'draw',
  leftDrag: 'pan',
  rightDrag: 'look',
  units: 'm',
};

export const FT_PER_M = 3.28084;

const STORAGE_KEY = 'wayfinder:settings';
const OLD_LABELS = 'wayfinder:labels';
const OLD_SNAP = 'wayfinder:snap';
const OLD_ROTATE_SNAP = 'wayfinder:rotateSnap';
const OLD_PLACE_MODE = 'wayfinder:placeMode';

let cache: EditorSettings | null = null;
const listeners = new Set<(s: EditorSettings) => void>();
let remoteSave: ((s: EditorSettings) => Promise<unknown>) | null = null;
let remoteTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRemoteSave(s: EditorSettings): void {
  if (!remoteSave) return;
  if (remoteTimer !== null) clearTimeout(remoteTimer);
  const snapshot = { ...s };
  remoteTimer = setTimeout(() => {
    remoteTimer = null;
    remoteSave?.(snapshot).catch(() => {
      /* Ignore failed server saves; localStorage still holds the value. */
    });
  }, 400);
}

/**
 * Syncs editor settings with the signed-in account once after boot.
 * First sign in copies the browser's settings up; otherwise the account's settings replace the cache.
 */
export async function syncSettingsWithAccount(): Promise<void> {
  const { api } = await import('./api.ts');
  const { settings, saved } = await api.getMySettings();
  const prev = load();
  if (!saved) {
    await api.saveMySettings(prev).catch(() => {});
  } else {
    const next = sanitize(settings);
    const changed = (Object.keys(DEFAULT_EDITOR_SETTINGS) as (keyof EditorSettings)[]).some((k) => prev[k] !== next[k]);
    cache = next;
    save(next);
    if (changed) notify(next);
  }
  remoteSave = (s) => api.saveMySettings(s);
}

function oneOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function sanitize(raw: unknown, base: EditorSettings = DEFAULT_EDITOR_SETTINGS): EditorSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    look: oneOf(o.look, ['dark', 'light'] as const, base.look),
    labels: oneOf(o.labels, ['floor', 'all', 'off'] as const, base.labels),
    hints: bool(o.hints, base.hints),
    snap: bool(o.snap, base.snap),
    rotateSnap: bool(o.rotateSnap, base.rotateSnap),
    nudge: oneOf(o.nudge, [1, 2, 5] as const, base.nudge),
    placeMode: oneOf(o.placeMode, ['draw', 'drag'] as const, base.placeMode),
    leftDrag: oneOf(o.leftDrag, ['pan', 'orbit'] as const, base.leftDrag),
    rightDrag: oneOf(o.rightDrag, ['look', 'orbit', 'pan'] as const, base.rightDrag),
    units: oneOf(o.units, ['m', 'ft'] as const, base.units),
  };
}

function readJsonBool(key: string): boolean | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'boolean' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readOldPlaceMode(): 'draw' | 'drag' | undefined {
  try {
    const v = localStorage.getItem(OLD_PLACE_MODE);
    if (v === 'drag' || v === '"drag"') return 'drag';
    if (v === 'draw' || v === '"draw"') return 'draw';
    return undefined;
  } catch {
    return undefined;
  }
}

function save(s: EditorSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

function load(): EditorSettings {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      cache = sanitize(JSON.parse(raw));
      return cache;
    }
    // Migrate once from older individual keys, leaving them untouched.
    const migrated = sanitize({
      labels: localStorage.getItem(OLD_LABELS),
      snap: readJsonBool(OLD_SNAP),
      rotateSnap: readJsonBool(OLD_ROTATE_SNAP),
      placeMode: readOldPlaceMode(),
    });
    cache = migrated;
    save(migrated);
    return migrated;
  } catch {
    cache = { ...DEFAULT_EDITOR_SETTINGS };
    return cache;
  }
}

function notify(s: EditorSettings) {
  const snapshot = { ...s };
  listeners.forEach((fn) => fn(snapshot));
}

export function getSettings(): EditorSettings {
  return { ...load() };
}

export function setSettings(patch: Partial<EditorSettings>): void {
  const prev = load();
  const next = sanitize(patch, prev);
  const changed = (Object.keys(DEFAULT_EDITOR_SETTINGS) as (keyof EditorSettings)[]).some((k) => prev[k] !== next[k]);
  if (!changed) return;
  cache = next;
  save(next);
  notify(next);
  scheduleRemoteSave(next);
}

export function onSettings(fn: (s: EditorSettings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function resetSettings(): void {
  const prev = load();
  const next: EditorSettings = { ...DEFAULT_EDITOR_SETTINGS };
  const changed = (Object.keys(DEFAULT_EDITOR_SETTINGS) as (keyof EditorSettings)[]).some((k) => prev[k] !== next[k]);
  cache = next;
  save(next);
  if (changed) {
    notify(next);
    scheduleRemoteSave(next);
  }
}

export function formatDistance(metres: number): string {
  if (getSettings().units === 'ft') return `${Math.round(metres * FT_PER_M)} ft`;
  return `${Math.round(metres)} m`;
}
