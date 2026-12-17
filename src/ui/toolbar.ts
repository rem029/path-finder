import { api } from '../core/api.ts';
import { store, type Tool } from '../core/store.ts';
import type { MapSummary } from '../core/types.ts';
import type { Viewport } from '../scene/viewport.ts';
import { h, icon } from './dom.ts';
import { confirmButton } from './inspector.ts';

/** Top bar: map picker, transform tools, Play, camera views, undo/redo and save status. */
export class Toolbar {
  private el: HTMLElement;
  private vp: Viewport;
  private loadMap: (id: string) => Promise<void>;
  private maps: MapSummary[] = [];
  private toolBtns = new Map<Tool, HTMLButtonElement>();
  private playBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private status!: HTMLElement;
  private mapBtn!: HTMLButtonElement;
  private mapMenu!: HTMLElement;
  private viewMenu!: HTMLElement;

  constructor(el: HTMLElement, vp: Viewport, loadMap: (id: string) => Promise<void>) {
    this.el = el;
    this.vp = vp;
    this.loadMap = loadMap;
    this.build();
    store.on('tool', () => this.syncTools());
    store.on('mode', () => this.syncTools());
    store.on('history', () => this.syncHistory());
    store.on('save', () => this.syncStatus());
    store.on('map', () => (this.mapBtn.querySelector('.map-btn__name')!.textContent = store.map?.name || 'Untitled map'));
    document.addEventListener('pointerdown', (e) => {
      for (const menu of [this.mapMenu, this.viewMenu]) {
        if (!menu.hidden && !menu.parentElement!.contains(e.target as Node)) menu.hidden = true;
      }
    });
  }

  private build() {
    this.mapMenu = h('div', { class: 'menu', hidden: true, role: 'menu' });
    this.mapBtn = h('button', {
      class: 'map-btn', 'aria-haspopup': 'menu',
      onclick: () => this.toggleMapMenu(),
    }, icon('map'), h('span', { class: 'map-btn__name', text: 'Loading…' }), icon('down', 'icon icon--sm')) as HTMLButtonElement;

    const tool = (t: Tool, ic: Parameters<typeof icon>[0], label: string, key: string) => {
      const b = h('button', {
        class: 'tool-btn', title: `${label} (${key})`, 'aria-label': label,
        onclick: () => store.setTool(t),
      }, icon(ic), h('kbd', { class: 'tool-btn__key', text: key })) as HTMLButtonElement;
      this.toolBtns.set(t, b);
      return b;
    };

    this.playBtn = h('button', {
      class: 'play-btn', title: 'Play: test wayfinding (Ctrl+P)',
      onclick: () => store.setMode(store.mode === 'play' ? 'edit' : 'play'),
    }) as HTMLButtonElement;

    this.undoBtn = h('button', { class: 'btn btn--icon', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => store.undo() }, icon('undo')) as HTMLButtonElement;
    this.redoBtn = h('button', { class: 'btn btn--icon', title: 'Redo (Ctrl+Shift+Z)', 'aria-label': 'Redo', onclick: () => store.redo() }, icon('redo')) as HTMLButtonElement;

    this.viewMenu = h('div', { class: 'menu menu--right', hidden: true, role: 'menu' });
    const viewBtn = h('button', { class: 'btn', 'aria-haspopup': 'menu', onclick: () => this.toggleViewMenu() },
      icon('camera'), 'Views', icon('down', 'icon icon--sm'));

    this.status = h('div', { class: 'save-status', role: 'status', 'aria-live': 'polite' });

    this.el.replaceChildren(
      h('div', { class: 'topbar__left' },
        h('div', { class: 'brand' }, h('span', { class: 'brand__mark' }), h('span', { text: 'Wayfinder' })),
        h('div', { class: 'menu-anchor' }, this.mapBtn, this.mapMenu),
        h('div', { class: 'tool-group', role: 'toolbar', 'aria-label': 'Transform tools' },
          tool('hand', 'hand', 'Hand: pan the view', 'Q'),
          tool('move', 'move', 'Move', 'W'),
          tool('scale', 'scale', 'Scale', 'R')),
      ),
      h('div', { class: 'topbar__center' }, this.playBtn),
      h('div', { class: 'topbar__right' },
        h('div', { class: 'menu-anchor' }, viewBtn, this.viewMenu),
        h('div', { class: 'btn-pair' }, this.undoBtn, this.redoBtn),
        this.status),
    );
    this.syncTools();
    this.syncHistory();
    this.syncStatus();
  }

  // ── Map menu ─────────────────────────────────────────────
  private async toggleMapMenu() {
    if (!this.mapMenu.hidden) return void (this.mapMenu.hidden = true);
    this.maps = await api.listMaps().catch(() => []);
    this.renderMapMenu();
    this.mapMenu.hidden = false;
  }

  private renderMapMenu() {
    const current = store.map?.id;
    this.mapMenu.replaceChildren(
      h('div', { class: 'menu__label', text: 'Maps' }),
      ...this.maps.map((m) => h('button', {
        class: `menu__item${m.id === current ? ' is-current' : ''}`, role: 'menuitem',
        onclick: async () => { this.mapMenu.hidden = true; if (m.id !== current) await this.loadMap(m.id); },
      }, m.id === current ? icon('check') : h('span', { class: 'icon' }), h('span', { text: m.name }))),
      h('div', { class: 'menu__sep' }),
      h('button', {
        class: 'menu__item', role: 'menuitem',
        onclick: async () => {
          this.mapMenu.hidden = true;
          const map = await api.createMap('Untitled map');
          await this.loadMap(map.id);
        },
      }, icon('plus'), 'New map'),
      ...(this.maps.length > 1 && current
        ? [h('div', { class: 'menu__danger' }, confirmButton('Delete this map', 'Delete this map for good?', async () => {
          this.mapMenu.hidden = true;
          await api.deleteMap(current);
          const rest = await api.listMaps();
          await this.loadMap(rest[0].id);
        }))]
        : []),
    );
  }

  // ── Views menu ───────────────────────────────────────────
  private toggleViewMenu() {
    if (!this.viewMenu.hidden) return void (this.viewMenu.hidden = true);
    this.renderViewMenu();
    this.viewMenu.hidden = false;
  }

  private renderViewMenu() {
    const views = store.map?.settings.views ?? [];
    const item = (label: string, ic: Parameters<typeof icon>[0], fn: () => void, kbd?: string) =>
      h('button', { class: 'menu__item', role: 'menuitem', onclick: () => { fn(); this.viewMenu.hidden = true; } },
        icon(ic), h('span', { text: label }), kbd ? h('kbd', { text: kbd }) : null);
    this.viewMenu.replaceChildren(
      item('Frame whole building', 'focus', () => this.vp.frameAll(true), 'Shift F'),
      item(this.vp.cam.isOrtho ? 'Switch to perspective' : 'Switch to orthographic', 'camera', () => {
        this.vp.cam.setOrtho(!this.vp.cam.isOrtho);
        this.vp.cube.syncLabel();
      }),
      h('div', { class: 'menu__sep' }),
      h('div', { class: 'menu__label', text: 'Saved views' }),
      ...(views.length ? views.map((v, i) => h('div', { class: 'menu__row' },
        h('button', { class: 'menu__item', role: 'menuitem', onclick: () => { this.vp.cam.setView(v); this.vp.cube.syncLabel(); this.viewMenu.hidden = true; } },
          icon('camera'), h('span', { text: v.name }), h('kbd', { text: i < 9 ? `Alt ${i + 1}` : '' })),
        h('button', {
          class: 'menu__x', title: `Delete ${v.name}`, 'aria-label': `Delete ${v.name}`,
          onclick: () => { store.update((m) => m.settings.views.splice(i, 1)); this.renderViewMenu(); },
        }, icon('trash')),
      )) : [h('p', { class: 'menu__empty', text: 'No saved views yet.' })]),
      h('div', { class: 'menu__sep' }),
      item('Save current view', 'plus', () => this.saveView()),
    );
  }

  saveView() {
    const n = (store.map?.settings.views.length ?? 0) + 1;
    const v = this.vp.cam.getView();
    store.update((m) => m.settings.views.push({
      name: `View ${n}`,
      position: v.position as [number, number, number],
      target: v.target as [number, number, number],
      ortho: v.ortho,
    }));
  }

  // ── Sync ─────────────────────────────────────────────────
  private syncTools() {
    const play = store.mode === 'play';
    this.toolBtns.forEach((b, t) => {
      b.classList.toggle('is-active', !play && store.tool === t);
      b.disabled = play;
    });
    this.playBtn.classList.toggle('is-playing', play);
    this.playBtn.replaceChildren(icon(play ? 'stop' : 'play'), h('span', { text: play ? 'Stop' : 'Play' }));
    this.playBtn.setAttribute('aria-pressed', String(play));
  }

  private syncHistory() {
    this.undoBtn.disabled = !store.canUndo();
    this.redoBtn.disabled = !store.canRedo();
  }

  private syncStatus() {
    const s = store.saveStatus;
    const text = { saved: 'Saved', dirty: 'Unsaved changes', saving: 'Saving…', error: 'Save failed' }[s];
    this.status.className = `save-status save-status--${s}`;
    this.status.title = s === 'error' ? `${store.saveError}. Click to retry.` : 'Changes save automatically';
    this.status.replaceChildren(icon(s === 'error' ? 'alert' : s === 'saved' ? 'check' : 'cloud'), h('span', { text }));
    this.status.onclick = s === 'error' ? () => store.save() : null;
  }
}
