import { store } from '../core/store.ts';
import type { MapTheme } from '../core/theme.ts';
import { contrast, DEFAULT_THEME, FONT_LIBRARY, loadFontFile, loadThemeFonts, THEME_PRESETS, themeOf, uiVars } from '../core/theme.ts';
import { api } from '../core/api.ts';
import { h, icon } from './dom.ts';
import type { Bound } from './fields.ts';
import { numberField, row, section, segmented } from './fields.ts';

const theme = () => themeOf(store.map?.settings.theme);

/** Any manual change turns the map's theme into a custom one, starting from the current look. */
const setTheme = (patch: Partial<MapTheme>, key: string) =>
  store.update((m) => {
    m.settings.theme = { ...themeOf(m.settings.theme), ...patch, preset: 'custom' };
  }, { coalesce: `theme-${key}` });

/** Colour picker with its hex value beside it. */
function colorPick(label: string, key: keyof MapTheme, hint?: string): Bound {
  const input = h('input', { class: 'color-input', type: 'color', 'aria-label': label }) as HTMLInputElement;
  const code = h('span', { class: 'theme-hex' });
  input.addEventListener('input', () => setTheme({ [key]: input.value } as Partial<MapTheme>, key));
  const refresh = () => {
    const v = (theme()[key] as string | null) ?? '';
    if (document.activeElement !== input && v) input.value = v;
    code.textContent = v || 'each walkway’s own';
  };
  refresh();
  return { el: row(label, h('div', { class: 'theme-color' }, input, code), hint), refresh };
}

/** Font picker: the built-in library by group, plus the map's uploaded fonts. */
function fontSelect(label: string, key: 'font' | 'headings', hint?: string): Bound {
  const select = h('select', { class: 'input', 'aria-label': label }) as HTMLSelectElement;
  select.addEventListener('change', () => setTheme({ [key]: select.value }, key));
  let sig = '';
  const refresh = () => {
    const t = theme();
    const uploads = t.fonts ?? [];
    const next = uploads.map((u) => u.id + u.name).join();
    if (next !== sig || !select.options.length) {
      sig = next;
      const groups = [...new Set(FONT_LIBRARY.map((f) => f.group))];
      select.replaceChildren(...([
        key === 'headings' ? h('option', { value: 'same', text: 'Same as body' }) : null,
        uploads.length ? h('optgroup', { label: 'Uploaded' }, ...uploads.map((u) => h('option', { value: `file:${u.id}`, text: u.name }))) : null,
        ...groups.map((g) => h('optgroup', { label: g }, ...FONT_LIBRARY.filter((f) => f.group === g).map((f) => h('option', { value: f.key, text: f.name })))),
      ] as (HTMLElement | null)[]).filter((x): x is HTMLElement => !!x));
    }
    select.value = t[key];
  };
  refresh();
  return { el: row(label, select, hint), refresh };
}

/** The map's own font files: upload (WOFF2, WOFF, TTF, OTF) and remove. */
function fontUploads(): Bound {
  const list = h('div', { class: 'font-list' });
  const status = h('p', { class: 'field__hint', role: 'status' });
  const file = h('input', { type: 'file', accept: '.woff2,.woff,.ttf,.otf', hidden: true }) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || !store.map) return;
    status.textContent = `Uploading ${f.name}…`;
    try {
      const id = await api.uploadFont(store.map.id, f);
      const name = f.name.replace(/\.(woff2?|ttf|otf)$/i, '').replace(/[-_]+/g, ' ').slice(0, 60) || 'Font';
      // A new upload becomes the body font right away (headings follow unless set separately).
      setTheme({ fonts: [...(theme().fonts ?? []), { id, name }], font: `file:${id}` }, `font-up-${id}`);
      status.textContent = `${name} added and set as the body font.`;
    } catch (e) {
      status.textContent = (e as Error).message;
    }
  });
  const remove = (id: string) => {
    const t = theme();
    const ref = `file:${id}`;
    setTheme({
      fonts: (t.fonts ?? []).filter((u) => u.id !== id),
      font: t.font === ref ? 'system' : t.font,
      headings: t.headings === ref ? 'same' : t.headings,
    }, `font-rm-${id}`);
  };
  const refresh = () => {
    const fonts = theme().fonts ?? [];
    list.replaceChildren(...fonts.map((u) => h('div', { class: 'font-row' },
      h('span', { class: 'font-row__name', text: u.name, style: `font-family:'wf-${u.id}', var(--font)` }),
      h('button', { class: 'btn btn--icon btn--ghost', title: `Remove ${u.name}`, 'aria-label': `Remove ${u.name}`, onclick: () => remove(u.id) }, icon('trash')))));
    fonts.forEach((u) => loadFontFile(u.id));
  };
  refresh();
  const el = h('div', { class: 'field field--stack' },
    h('span', { class: 'field__label', text: 'Your fonts' }),
    list,
    h('button', { class: 'btn btn--sm', type: 'button', onclick: () => file.click() }, icon('plus'), 'Upload font'),
    file, status,
    h('p', { class: 'field__hint', text: 'WOFF2, WOFF, TTF or OTF, up to 1.5 MB. Upload only fonts your licence allows on the web.' }));
  return { el, refresh };
}

/** Map → Theme: presets, a live preview of the visitor panel, and every value to fine-tune. */
export function themeSection(bind: (b: Bound) => HTMLElement) {
  const presets: Bound = (() => {
    const btns = THEME_PRESETS.map((p) => h('button', {
      class: 'theme-preset', type: 'button', title: `Use the ${p.name} theme`,
      onclick: () => store.update((m) => {
        // Studio is the editor's own look: store nothing, so the map keeps following it.
        m.settings.theme = p.id === DEFAULT_THEME.preset ? undefined : { ...p.theme };
      }),
    },
    h('span', { class: 'theme-preset__swatch' },
      h('span', { style: `background:${p.theme.surface}` }),
      h('span', { style: `background:${p.theme.primary}` }),
      h('span', { style: `background:${p.theme.secondary}` })),
    p.name));
    const refresh = () => btns.forEach((b, i) => b.classList.toggle('is-active', THEME_PRESETS[i].id === theme().preset));
    refresh();
    return { el: h('div', { class: 'theme-presets' }, ...btns), refresh };
  })();

  const preview: Bound = (() => {
    const warn = h('p', { class: 'theme-warn', role: 'status' });
    const el = h('div', { class: 'theme-preview', 'aria-label': 'Preview of the visitor panel' },
      h('div', { class: 'theme-preview__panel' },
        h('div', { class: 'theme-preview__title', text: 'Where to?' }),
        h('div', { class: 'theme-preview__row' }, h('i'), 'Coffee Corner · Level 1'),
        h('div', { class: 'theme-preview__btns' },
          h('span', { class: 'theme-preview__btn', text: 'Directions' }),
          h('span', { class: 'theme-preview__chip', text: 'Shops' }))),
      warn);
    const refresh = () => {
      const t = theme();
      const v = uiVars(t);
      const set: Record<string, string> = {
        '--t-ground': t.ground, '--t-surface': t.surface, '--t-card': t.card, '--t-text': t.text,
        '--t-primary': t.primary, '--t-on-primary': t.onPrimary, '--t-secondary': t.secondary, '--t-route': t.route,
        '--t-radius': `${t.radius}px`, '--t-font': v['--font'], '--t-display': v['--font-display'],
      };
      for (const [k, val] of Object.entries(set)) el.style.setProperty(k, val);
      loadThemeFonts(t);
      const issues = [
        contrast(t.text, t.surface) < 4.5 && 'text on panels',
        contrast(t.text, t.card) < 4.5 && 'text on cards',
        contrast(t.onPrimary, t.primary) < 3 && 'button text',
      ].filter(Boolean);
      warn.textContent = issues.length ? `Hard to read: ${issues.join(', ')}. Pick colours with more contrast.` : '';
      warn.hidden = !issues.length;
    };
    refresh();
    return { el, refresh };
  })();

  const custom = h('details', { class: 'theme-custom' },
    h('summary', { text: 'Customise' }),
    bind(segmented('Mode', [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], () => theme().mode, (v) => setTheme({ mode: v }, 'mode'))),
    bind(colorPick('Brand', 'primary', 'Buttons, selection and links.')),
    bind(colorPick('On brand', 'onPrimary', 'Text on brand-coloured buttons.')),
    bind(colorPick('Highlight', 'secondary', '“You are here” and accents.')),
    bind(colorPick('Panel', 'surface')),
    bind(colorPick('Card', 'card')),
    bind(colorPick('Text', 'text')),
    bind(colorPick('Background', 'ground', 'Behind the building.')),
    bind(colorPick('Floor', 'floor')),
    bind(colorPick('Walkways', 'walkway')),
    bind(colorPick('Route', 'route')),
    bind(segmented('Blocks', [
      { value: 'own', label: 'Own', title: 'Each block keeps its own colour' },
      { value: 'soft', label: 'Soft', title: 'Block colours softened toward the floor' },
      { value: 'brand', label: 'Brand', title: 'All rooms in the brand colour' },
    ], () => theme().blocks, (v) => setTheme({ blocks: v }, 'blocks'))),
    bind(numberField('Corners', () => theme().radius, (v) => setTheme({ radius: v }, 'radius'), { min: 0, max: 24, step: 1, unit: 'px' })),
    bind(fontSelect('Body font', 'font')),
    bind(fontSelect('Headings', 'headings', 'Panel titles and place names.')),
    bind(fontUploads()),
  );

  return section('Theme',
    h('p', { class: 'empty-note', text: 'Colours, type and corners for the visitor page, plus the floor, walkway and block colours in the scene.' }),
    bind(presets), bind(preview), custom);
}
