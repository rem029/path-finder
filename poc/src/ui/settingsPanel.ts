import { DEFAULT_EDITOR_SETTINGS, getSettings, onSettings, resetSettings, setSettings, type EditorSettings, type LabelMode } from '../core/settings.ts';
import { store, type PlaceMode } from '../core/store.ts';
import { applyTheme, DEFAULT_THEME, THEME_PRESETS, uiVars, type MapTheme } from '../core/theme.ts';
import { LABEL_MODES } from '../scene/mapView.ts';
import type { Viewport } from '../scene/viewport.ts';
import { h, icon } from './dom.ts';
import { segmented, selectField, type Bound } from './fields.ts';

const DAYLIGHT = THEME_PRESETS.find((p) => p.id === 'daylight')!.theme;
const LIGHT_EDITOR_THEME: MapTheme = {
  ...DEFAULT_THEME,
  ...DAYLIGHT,
  mode: 'light',
  font: DEFAULT_THEME.font,
  headings: DEFAULT_THEME.headings,
  radius: DEFAULT_THEME.radius,
};
const UI_VAR_KEYS = Object.keys(uiVars(LIGHT_EDITOR_THEME));

/** Applies the editor's dark or light colours (never runs on the visitor page). */
export function applyEditorLook(look: EditorSettings['look']) {
  if (store.readOnly) return;
  if (look === 'light') {
    applyTheme(LIGHT_EDITOR_THEME, { ui: true, target: document.body });
  } else {
    for (const k of UI_VAR_KEYS) document.body.style.removeProperty(k);
    delete document.body.dataset.themeMode;
    document.documentElement.style.colorScheme = '';
  }
}

/** Gear button and Settings popover in the top bar (editor only). */
export class SettingsPanel {
  readonly el: HTMLElement;
  private vp: Viewport;
  private btn: HTMLButtonElement;
  private menu: HTMLElement;
  private bound: Bound[] = [];

  constructor(vp: Viewport) {
    this.vp = vp;
    this.btn = h('button', {
      class: 'btn btn--icon settings-btn',
      type: 'button',
      title: 'Settings',
      'aria-label': 'Settings',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      onclick: () => (this.menu.hidden ? this.open() : this.close()),
    }, icon('settings')) as HTMLButtonElement;

    this.menu = h('div', {
      class: 'menu menu--right menu--settings',
      hidden: true,
      role: 'dialog',
      'aria-label': 'Settings',
    });

    this.buildContent();
    this.el = h('div', { class: 'menu-anchor' }, this.btn, this.menu);

    document.addEventListener('pointerdown', (e) => {
      if (!this.menu.hidden && !this.el.contains(e.target as Node)) this.close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.menu.hidden) {
        e.stopPropagation();
        this.close(true);
      }
    });

    onSettings(() => this.refresh());
    store.on('tool', () => this.refresh());
    store.on('view', () => this.refresh());
  }

  private bind(control: Bound): HTMLElement {
    this.bound.push(control);
    return control.el;
  }

  private buildContent() {
    const group = (title: string, ...children: HTMLElement[]) =>
      h('div', { class: 'settings__group' }, h('div', { class: 'menu__label', text: title }), ...children);

    const lookGroup = group(
      'Look',
      this.bind(segmented<'dark' | 'light'>(
        'Colours',
        [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
        () => getSettings().look,
        (look) => setSettings({ look }),
      )),
      this.bind(selectField<LabelMode>(
        'Labels',
        LABEL_MODES.map((m) => ({ value: m.value, label: m.label })),
        () => this.vp.mapView.labelMode,
        (mode) => this.vp.setLabelMode(mode),
      )),
      this.bind(segmented<'on' | 'off'>(
        'Hints',
        [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }],
        () => (getSettings().hints ? 'on' : 'off'),
        (v) => setSettings({ hints: v === 'on' }),
      )),
    );

    const buildingGroup = group(
      'Building',
      this.bind(segmented<'on' | 'off'>(
        'Snap',
        [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }],
        () => (store.snap ? 'on' : 'off'),
        (v) => store.setSnap(v === 'on'),
      )),
      this.bind(segmented<'on' | 'off'>(
        'Turn in 15° steps',
        [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }],
        () => (store.rotateSnap ? 'on' : 'off'),
        (v) => store.setRotateSnap(v === 'on'),
      )),
      this.bind(selectField<'1' | '2' | '5'>(
        'Arrow keys move',
        [
          { value: '1', label: '1 cell' },
          { value: '2', label: '2 cells' },
          { value: '5', label: '5 cells' },
        ],
        () => String(getSettings().nudge) as '1' | '2' | '5',
        (v) => setSettings({ nudge: Number(v) as 1 | 2 | 5 }),
      )),
      this.bind(segmented<PlaceMode>(
        'Add blocks by',
        [{ value: 'drag', label: 'Place' }, { value: 'draw', label: 'Draw' }],
        () => store.placeMode,
        (mode) => store.setPlaceMode(mode),
      )),
    );

    const controlsGroup = group(
      'Controls',
      this.bind(segmented<'pan' | 'orbit'>(
        'Left drag',
        [{ value: 'pan', label: 'Pan' }, { value: 'orbit', label: 'Orbit' }],
        () => getSettings().leftDrag,
        (leftDrag) => setSettings({ leftDrag }),
      )),
      this.bind(selectField<'look' | 'orbit' | 'pan'>(
        'Right drag',
        [
          { value: 'look', label: 'Look around' },
          { value: 'orbit', label: 'Orbit' },
          { value: 'pan', label: 'Pan' },
        ],
        () => getSettings().rightDrag,
        (rightDrag) => setSettings({ rightDrag }),
      )),
      h('p', { class: 'settings__note', text: 'Middle drag always pans. Hold Alt to swap.' }),
    );

    const unitsGroup = group(
      'Units',
      this.bind(segmented<'m' | 'ft'>(
        'Lengths',
        [{ value: 'm', label: 'Metres' }, { value: 'ft', label: 'Feet' }],
        () => getSettings().units,
        (units) => setSettings({ units }),
      )),
    );

    const foot = h(
      'div',
      { class: 'settings__foot' },
      h('button', { class: 'btn btn--sm', type: 'button', text: 'Reset to defaults', onclick: () => this.reset() }),
      h('p', { class: 'settings__foot-note', text: 'Saved in this browser.' }),
    );

    this.menu.replaceChildren(
      h('div', { class: 'settings' },
        h('h3', { class: 'settings__title', text: 'Settings' }),
        lookGroup,
        buildingGroup,
        controlsGroup,
        unitsGroup,
        foot),
    );
  }

  private reset() {
    this.vp.setLabelMode(DEFAULT_EDITOR_SETTINGS.labels);
    store.setSnap(DEFAULT_EDITOR_SETTINGS.snap);
    store.setRotateSnap(DEFAULT_EDITOR_SETTINGS.rotateSnap);
    store.setPlaceMode(DEFAULT_EDITOR_SETTINGS.placeMode);
    resetSettings();
    this.refresh();
  }

  private open() {
    this.refresh();
    this.menu.hidden = false;
    this.btn.setAttribute('aria-expanded', 'true');
  }

  private close(refocus = false) {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.btn.setAttribute('aria-expanded', 'false');
    if (refocus) this.btn.focus();
  }

  refresh() {
    this.bound.forEach((b) => b.refresh());
  }
}
