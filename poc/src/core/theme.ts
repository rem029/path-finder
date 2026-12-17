/**
 * Per-map themes: one set of brand choices that styles the visitor page (panel,
 * buttons, type, corners) and the 3D scene (background, floors, walkways, blocks, route).
 */

export type ThemeMode = 'dark' | 'light';
/** A font from FONT_LIBRARY by key, or an uploaded one as "file:<id>". */
export type ThemeFont = string;
/** 'same' = the body font. */
export type ThemeHeadings = string;
/** A font file uploaded for this map (served at /api/images/<id>). */
export interface UploadedFont { id: string; name: string }
/** own: each block's colour · soft: colours softened toward the floor · brand: rooms in the brand colour. */
export type BlockStyle = 'own' | 'soft' | 'brand';

export interface MapTheme {
  preset: string;
  mode: ThemeMode;
  /** Buttons, selection, links. */
  primary: string;
  /** Text and icons on a primary fill. */
  onPrimary: string;
  /** Highlights: "you are here", active chips. */
  secondary: string;
  /** Panels. */
  surface: string;
  /** Cards, inputs, list rows. */
  card: string;
  text: string;
  /** Scene background. */
  ground: string;
  /** Floor slabs. */
  floor: string;
  /** Walkway colour; null keeps each walkway's own colour. */
  walkway: string | null;
  route: string;
  /** Corner radius in px. */
  radius: number;
  font: ThemeFont;
  headings: ThemeHeadings;
  blocks: BlockStyle;
  /** The map's own font files. */
  fonts?: UploadedFont[];
}

export const THEME_MODES: ThemeMode[] = ['dark', 'light'];
export const BLOCK_STYLES: BlockStyle[] = ['own', 'soft', 'brand'];

/** The editor's own look; maps without a theme use it. */
export const DEFAULT_THEME: MapTheme = {
  preset: 'studio', mode: 'dark',
  primary: '#4c9bff', onPrimary: '#ffffff', secondary: '#3fbf7f',
  surface: '#1f2024', card: '#26282d', text: '#dcdee3',
  ground: '#202226', floor: '#2e3136', walkway: null, route: '#ffb02e',
  radius: 6, font: 'system', headings: 'same', blocks: 'own',
};

export const THEME_PRESETS: { id: string; name: string; theme: MapTheme }[] = [
  { id: 'studio', name: 'Studio', theme: DEFAULT_THEME },
  {
    id: 'oasis', name: 'Oasis', theme: {
      preset: 'oasis', mode: 'light',
      primary: '#072c1b', onPrimary: '#eae7dc', secondary: '#c8b46e',
      surface: '#faf7f2', card: '#f5ede0', text: '#252120',
      ground: '#e9e0d1', floor: '#f7f1e8', walkway: '#fffdf8', route: '#1f7a4d',
      radius: 12, font: 'poppins', headings: 'libre-baskerville', blocks: 'soft',
    },
  },
  {
    id: 'oasis-night', name: 'Oasis night', theme: {
      preset: 'oasis-night', mode: 'dark',
      primary: '#c8b46e', onPrimary: '#072c1b', secondary: '#c8b46e',
      surface: '#121214', card: '#1b1b1e', text: '#eae7dc',
      ground: '#0d0d0d', floor: '#1d1b18', walkway: '#2c2821', route: '#c8b46e',
      radius: 12, font: 'poppins', headings: 'libre-baskerville', blocks: 'soft',
    },
  },
  {
    id: 'daylight', name: 'Daylight', theme: {
      preset: 'daylight', mode: 'light',
      primary: '#2563eb', onPrimary: '#ffffff', secondary: '#16a34a',
      surface: '#ffffff', card: '#f2f4f7', text: '#1d2430',
      ground: '#e6ebf1', floor: '#f8fafc', walkway: '#ffffff', route: '#f08c00',
      radius: 10, font: 'geist', headings: 'same', blocks: 'own',
    },
  },
  {
    id: 'mono', name: 'Mono', theme: {
      preset: 'mono', mode: 'light',
      primary: '#18181b', onPrimary: '#fafafa', secondary: '#e11d48',
      surface: '#fafafa', card: '#f0f0f1', text: '#18181b',
      ground: '#dedee2', floor: '#f4f4f5', walkway: '#ffffff', route: '#e11d48',
      radius: 4, font: 'geist', headings: 'same', blocks: 'brand',
    },
  },
];

export const themeOf = (t: MapTheme | undefined | null): MapTheme => t ?? DEFAULT_THEME;

// ── Colour maths (sRGB, good enough for UI ramps) ─────────────
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => '#' + rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
/** Blends a toward b by t (0 = a, 1 = b). */
export const mix = (a: string, b: string, t: number) => {
  const x = hex(a), y = hex(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
};
export const alpha = (c: string, a: number) => `rgba(${hex(c).join(', ')}, ${a})`;
const lum = (c: string) => {
  const [r, g, b] = hex(c).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** Colour a block is drawn in under the theme. */
export function blockColor(t: MapTheme, type: string, own: string) {
  if (type === 'walkway') return t.walkway ?? own;
  if (type === 'marker' || type === 'kiosk' || t.blocks === 'own') return own;
  if (t.blocks === 'brand' && type === 'room') return mix(t.primary, t.floor, t.mode === 'light' ? 0.35 : 0.15);
  return mix(own, t.floor, t.mode === 'light' ? 0.42 : 0.3);
}

export type FontGroup = 'Sans' | 'Serif' | 'Display' | 'Arabic' | 'Mono';
/** Built-in fonts: the system stack plus open-licence Google Fonts (family name, weights offered). */
export const FONT_LIBRARY: { key: string; name: string; group: FontGroup; weights: number[]; fallback: string }[] = [
  { key: 'system', name: 'System (Inter)', group: 'Sans', weights: [], fallback: 'sans-serif' },
  ...([
    ['poppins', 'Poppins', 'Sans', [400, 500, 600, 700]],
    ['geist', 'Geist', 'Sans', [400, 500, 600, 700]],
    ['dm-sans', 'DM Sans', 'Sans', [400, 500, 600, 700]],
    ['manrope', 'Manrope', 'Sans', [400, 500, 600, 700]],
    ['montserrat', 'Montserrat', 'Sans', [400, 500, 600, 700]],
    ['nunito', 'Nunito', 'Sans', [400, 600, 700]],
    ['lato', 'Lato', 'Sans', [400, 700]],
    ['work-sans', 'Work Sans', 'Sans', [400, 500, 600, 700]],
    ['outfit', 'Outfit', 'Sans', [400, 500, 600, 700]],
    ['libre-baskerville', 'Libre Baskerville', 'Serif', [400, 700]],
    ['playfair-display', 'Playfair Display', 'Serif', [400, 600, 700]],
    ['lora', 'Lora', 'Serif', [400, 600, 700]],
    ['fraunces', 'Fraunces', 'Serif', [400, 600, 700]],
    ['dm-serif-display', 'DM Serif Display', 'Display', [400]],
    ['bebas-neue', 'Bebas Neue', 'Display', [400]],
    ['ibm-plex-sans-arabic', 'IBM Plex Sans Arabic', 'Arabic', [400, 500, 600, 700]],
    ['noto-kufi-arabic', 'Noto Kufi Arabic', 'Arabic', [400, 500, 600, 700]],
    ['tajawal', 'Tajawal', 'Arabic', [400, 500, 700]],
    ['geist-mono', 'Geist Mono', 'Mono', [400, 500, 600]],
    ['jetbrains-mono', 'JetBrains Mono', 'Mono', [400, 500, 600]],
  ] as const).map(([key, name, group, weights]) => ({
    key, name, group: group as FontGroup, weights: [...weights],
    fallback: group === 'Serif' || group === 'Display' ? 'Georgia, serif' : group === 'Mono' ? 'ui-monospace, monospace' : 'ui-sans-serif, system-ui, sans-serif',
  })),
];
const SYSTEM_STACK = "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const fileId = (f: string) => (f.startsWith('file:') ? f.slice(5) : null);
export const isKnownFont = (f: unknown, fonts: UploadedFont[] = []) =>
  typeof f === 'string' && (FONT_LIBRARY.some((x) => x.key === f) || fonts.some((u) => `file:${u.id}` === f));

/** CSS font-family stack for a font choice. */
export function fontStack(t: MapTheme, f: string): string {
  const id = fileId(f);
  if (id) return t.fonts?.some((u) => u.id === id) ? `'wf-${id}', ${SYSTEM_STACK}` : SYSTEM_STACK;
  const lib = FONT_LIBRARY.find((x) => x.key === f);
  return !lib || lib.key === 'system' ? SYSTEM_STACK : `'${lib.name}', ${lib.fallback}`;
}
export const headingFont = (t: MapTheme) => (t.headings === 'same' ? t.font : t.headings);

/** Declares an uploaded font file once, as font-family 'wf-<id>'. */
export function loadFontFile(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || document.getElementById(`wf-${id}`)) return;
  const style = Object.assign(document.createElement('style'), { id: `wf-${id}` });
  style.textContent = `@font-face { font-family: 'wf-${id}'; src: url('/api/images/${id}'); font-display: swap; }`;
  document.head.append(style);
}

/** Loads the fonts the theme uses, once each: Google Fonts (nothing about the visitor is sent) or the map's uploads. */
export function loadThemeFonts(t: MapTheme) {
  for (const f of new Set([t.font, headingFont(t)])) {
    const id = fileId(f);
    if (id) {
      if (t.fonts?.some((u) => u.id === id)) loadFontFile(id);
      continue;
    }
    const lib = FONT_LIBRARY.find((x) => x.key === f);
    if (!lib || !lib.weights.length) continue;
    const href = `https://fonts.googleapis.com/css2?family=${lib.name.replace(/ /g, '+')}:wght@${lib.weights.join(';')}&display=swap`;
    if (document.querySelector(`link[href="${href}"]`)) continue;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
  }
}

/** Labels in the 3D scene: shown in the editor too, so they match the themed scene. */
export function sceneVars(t: MapTheme): Record<string, string> {
  const light = t.mode === 'light';
  return {
    '--scene-bg': t.ground,
    '--tag-bg': light ? alpha(t.surface, 0.92) : alpha(mix(t.surface, '#000000', 0.25), 0.84),
    '--tag-text': light ? t.text : mix(t.text, '#ffffff', 0.4),
    '--tag-line': light ? alpha(t.text, 0.12) : 'transparent',
    '--tag-stairs': light ? '#8a5a12' : '#ffd9a0',
    '--tag-escalator': light ? '#1d6f64' : '#9ee8dc',
    '--tag-elevator': light ? '#265380' : '#a8d0f8',
    '--tag-doorway': light ? '#7d5b28' : '#e6cfa3',
    '--route': t.route,
  };
}

/** CSS variables for the whole visitor page. */
export function uiVars(t: MapTheme): Record<string, string> {
  const light = t.mode === 'light';
  const ink = light ? '#ffffff' : '#000000';
  // Brand colour for text and icons on panels: the primary, unless it is too faint there.
  const accentText = contrast(t.primary, t.surface) >= 3 ? t.primary : t.secondary;
  return {
    ...sceneVars(t),
    '--bg-0': light ? mix(t.surface, ink, 0.6) : mix(t.surface, ink, 0.22),
    '--bg-1': t.surface,
    '--bg-2': t.card,
    '--bg-3': mix(t.card, t.text, light ? 0.07 : 0.08),
    '--bg-4': mix(t.card, t.text, light ? 0.14 : 0.16),
    '--line': mix(t.card, t.text, light ? 0.12 : 0.14),
    '--line-strong': mix(t.card, t.text, light ? 0.22 : 0.24),
    '--text': t.text,
    '--text-2': mix(t.text, t.surface, 0.3),
    '--text-3': mix(t.text, t.surface, 0.4),
    '--accent': t.primary,
    '--accent-soft': alpha(accentText, light ? 0.1 : 0.16),
    '--accent-text': accentText,
    '--on-accent': t.onPrimary,
    '--accent-hover': mix(t.primary, light ? '#000000' : '#ffffff', 0.12),
    '--here': t.secondary,
    '--route-soft': alpha(t.route, 0.14),
    '--on-route': contrast(t.route, '#ffffff') >= 3 ? '#ffffff' : '#1d1405',
    '--glass': alpha(t.surface, light ? 0.86 : 0.8),
    '--brand-mark': `linear-gradient(135deg, ${t.primary}, ${t.secondary})`,
    '--radius': `${t.radius}px`,
    '--radius-sm': `${Math.max(2, Math.round(t.radius * 0.66))}px`,
    '--font': fontStack(t, t.font),
    '--font-display': fontStack(t, headingFont(t)),
  };
}

/** Applies a theme: the whole page for visitors, the scene labels only in the editor. */
export function applyTheme(t: MapTheme, opts: { ui: boolean; target: HTMLElement }) {
  const vars = opts.ui ? uiVars(t) : sceneVars(t);
  for (const [k, v] of Object.entries(vars)) opts.target.style.setProperty(k, v);
  if (opts.ui) {
    document.body.dataset.themeMode = t.mode;
    document.documentElement.style.colorScheme = t.mode;
    loadThemeFonts(t);
  }
}
