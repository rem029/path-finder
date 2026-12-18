import { api } from '../core/api.ts';
import { findProblems } from '../core/checks.ts';
import { store, type Tool } from '../core/store.ts';
import type { MapSummary, PublishInfo, VisitorCamera, VisitorSettings } from '../core/types.ts';
import { visitorUrl } from '../core/types.ts';
import { slugMap, slugify } from '../core/slug.ts';
import type { Viewport } from '../scene/viewport.ts';
import { h, icon } from './dom.ts';
import { confirmButton } from './inspector.ts';
import { panelToggle } from './layout.ts';
import { SettingsPanel } from './settingsPanel.ts';

/** Top bar: map picker, transform tools, Play, camera views, undo/redo and save status. */
/** "3 min ago" from an SQLite UTC timestamp. */
function ago(sqlite: string) {
  const s = (Date.now() - new Date(sqlite.replace(' ', 'T') + 'Z').getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export class Toolbar {
  private el: HTMLElement;
  private vp: Viewport;
  private loadMap: (id: string) => Promise<void>;
  private onShowProblems?: () => void;
  private maps: MapSummary[] = [];
  private toolBtns = new Map<Tool, HTMLButtonElement>();
  private snapBtn!: HTMLButtonElement;
  private playBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private redoBtn!: HTMLButtonElement;
  private status!: HTMLElement;
  private mapBtn!: HTMLButtonElement;
  private mapMenu!: HTMLElement;
  private viewMenu!: HTMLElement;
  private publishMenu!: HTMLElement;
  private publishBtn!: HTMLButtonElement;
  private settingsPanel?: SettingsPanel;
  private publishInfo: PublishInfo | null = null;
  private publishError = '';
  /** Visitor view settings changed since the last publish (the server only sees it after the autosave). */
  private viewsChanged = false;

  constructor(el: HTMLElement, vp: Viewport, loadMap: (id: string) => Promise<void>, onShowProblems?: () => void) {
    this.el = el;
    this.vp = vp;
    this.loadMap = loadMap;
    this.onShowProblems = onShowProblems;
    if (store.readOnly) {
      this.buildVisitor();
      return;
    }
    this.build();
    store.on('tool', () => this.syncTools());
    store.on('mode', () => this.syncTools());
    store.on('view', () => this.syncTools());
    store.on('history', () => this.syncHistory());
    store.on('save', () => this.syncStatus());
    store.on('map', () => (this.mapBtn.querySelector('.map-btn__name')!.textContent = store.map?.name || 'Untitled map'));
    document.addEventListener('pointerdown', (e) => {
      for (const menu of [this.mapMenu, this.viewMenu, this.publishMenu]) {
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

    this.snapBtn = h('button', {
      class: 'tool-btn tool-btn--snap',
      type: 'button',
      title: 'Snap to 15° (hold Shift to switch while turning)',
      'aria-label': 'Snap to 15°',
      text: '15°',
      onclick: () => store.setRotateSnap(!store.rotateSnap),
    }) as HTMLButtonElement;

    this.playBtn = h('button', {
      class: 'play-btn', title: 'Play: test wayfinding (Ctrl+P)',
      onclick: () => store.setMode(store.mode === 'play' ? 'edit' : 'play'),
    }) as HTMLButtonElement;

    this.undoBtn = h('button', { class: 'btn btn--icon', title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', onclick: () => store.undo() }, icon('undo')) as HTMLButtonElement;
    this.redoBtn = h('button', { class: 'btn btn--icon', title: 'Redo (Ctrl+Shift+Z)', 'aria-label': 'Redo', onclick: () => store.redo() }, icon('redo')) as HTMLButtonElement;

    this.viewMenu = h('div', { class: 'menu menu--right', hidden: true, role: 'menu' });
    const viewBtn = h('button', { class: 'btn', 'aria-haspopup': 'menu', onclick: () => this.toggleViewMenu() },
      icon('camera'), h('span', { class: 'hide-sm', text: 'Views' }), icon('down', 'icon icon--sm hide-sm'));
    viewBtn.setAttribute('aria-label', 'Camera views');

    this.status = h('div', { class: 'save-status', role: 'status', 'aria-live': 'polite' });

    this.publishMenu = h('div', { class: 'menu menu--right menu--publish', hidden: true, role: 'dialog', 'aria-label': 'Publish' });
    this.publishBtn = h('button', {
      class: 'btn publish-btn', 'aria-haspopup': 'dialog', 'aria-label': 'Publish for visitors',
      onclick: () => this.togglePublishMenu(),
    }, icon('globe'), h('span', { class: 'hide-sm', text: 'Publish' })) as HTMLButtonElement;

    this.settingsPanel = new SettingsPanel(this.vp);

    this.el.replaceChildren(
      h('div', { class: 'topbar__left' },
        panelToggle('left', 'Hierarchy'),
        h('div', { class: 'brand' }, h('span', { class: 'brand__mark' }), h('span', { text: 'Wayfinder' })),
        h('div', { class: 'menu-anchor' }, this.mapBtn, this.mapMenu),
        h('div', { class: 'tool-group', role: 'toolbar', 'aria-label': 'Transform tools' },
          tool('hand', 'hand', 'Hand: pan the view', 'Q'),
          tool('move', 'move', 'Move', 'W'),
          tool('scale', 'scale', 'Scale', 'R'),
          tool('rotate', 'rotate', 'Rotate', 'E')),
        this.snapBtn,
      ),
      h('div', { class: 'topbar__center' }, this.playBtn),
      h('div', { class: 'topbar__right' },
        h('div', { class: 'menu-anchor views-anchor' }, viewBtn, this.viewMenu),
        h('div', { class: 'menu-anchor' }, this.publishBtn, this.publishMenu),
        this.settingsPanel.el,
        h('div', { class: 'btn-pair' }, this.undoBtn, this.redoBtn),
        this.status,
        panelToggle('right', 'Inspector')),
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

  // ── Publish ──────────────────────────────────────────────
  /** Called after a map loads, to show whether it is live. */
  async refreshPublish() {
    if (!store.map) return;
    this.publishInfo = await api.publishInfo(store.map.id).catch(() => null);
    this.publishBtn.classList.toggle('is-live', !!this.publishInfo?.publishId);
    store.setPublishId(this.publishInfo?.publishId ?? null);
    if (!this.publishMenu.hidden) this.renderPublishMenu();
  }

  private async togglePublishMenu() {
    if (!this.publishMenu.hidden) return void (this.publishMenu.hidden = true);
    this.publishMenu.replaceChildren(h('p', { class: 'menu__empty', text: 'Checking…' }));
    this.publishMenu.hidden = false;
    if (store.saveStatus !== 'saved') await store.save();
    await this.refreshPublish();
    this.renderPublishMenu();
  }

  private async runPublish(fn: () => Promise<unknown>) {
    this.publishMenu.querySelectorAll('button').forEach((b) => (b.disabled = true));
    this.publishError = '';
    try {
      if (store.saveStatus !== 'saved') await store.save();
      await fn();
      this.viewsChanged = false;
    } catch (err) {
      this.publishError = (err as Error).message;
    } finally {
      await this.refreshPublish();
      this.renderPublishMenu();
    }
  }

  private problemsCallout(count: number) {
    if (!count) return null;
    const text = `${count} ${count === 1 ? 'problem' : 'problems'}: visitors can't reach some places.`;
    return h('div', { class: 'callout callout--warn' },
      icon('alert'),
      h('p', { text }),
      this.onShowProblems ? h('button', {
        class: 'btn btn--sm btn--ghost', type: 'button', text: 'Show',
        onclick: () => { this.publishMenu.hidden = true; this.onShowProblems?.(); },
      }) : null,
    );
  }

  private renderPublishMenu() {
    const map = store.map;
    const info = this.publishInfo;
    if (!map || !info) {
      this.publishMenu.replaceChildren(h('p', { class: 'menu__empty', text: 'Could not check the publish status.' }));
      return;
    }
    const problemCount = findProblems(map).length;
    if (!info.publishId) {
      this.publishMenu.replaceChildren(
        h('div', { class: 'publish' },
          h('h3', { class: 'publish__title', text: 'Publish for visitors' }),
          h('p', { class: 'publish__text', text: 'Creates a link to a read-only copy of this map. Visitors pick where they are and where they want to go; they cannot edit anything.' }),
          this.visitorViews(),
          this.problemsCallout(problemCount),
          h('button', { class: 'btn btn--primary', onclick: () => this.runPublish(() => api.publish(map.id)) }, icon('globe'), problemCount ? 'Publish anyway' : 'Publish map')),
      );
      return;
    }
    const url = visitorUrl(location.origin, info.publishId);
    const stale = this.viewsChanged || (!!info.publishedAt && info.mapUpdatedAt > info.publishedAt);
    // The link name is editable; renaming breaks the old link, so it needs an explicit click.
    const field = h('input', {
      class: 'input publish__slug', value: info.publishId, 'aria-label': 'Link name', spellcheck: false,
    }) as HTMLInputElement;
    const rename = h('button', {
      class: 'btn btn--primary', hidden: true,
      onclick: () => this.runPublish(() => api.publish(map.id, slugify(field.value))),
    }, 'Rename link') as HTMLButtonElement;
    const renameNote = h('p', { class: 'publish__text', hidden: true, text: 'The old link keeps working too.' });
    field.addEventListener('input', () => {
      const changed = slugify(field.value) !== info.publishId && !!slugify(field.value);
      rename.hidden = renameNote.hidden = !changed;
    });
    field.addEventListener('blur', () => (field.value = slugify(field.value) || info.publishId!));
    field.addEventListener('keydown', (e) => e.key === 'Enter' && !rename.hidden && rename.click());
    const copy = h('button', {
      class: 'btn', onclick: async () => {
        await navigator.clipboard?.writeText(url).catch(() => field.select());
        copy.replaceChildren(icon('check'), 'Copied');
        setTimeout(() => copy.replaceChildren(icon('copy'), 'Copy'), 1500);
      },
    }, icon('copy'), 'Copy') as HTMLButtonElement;
    this.publishMenu.replaceChildren(
      h('div', { class: 'publish' },
        h('div', { class: 'publish__live' }, h('span', { class: 'live-dot' }), h('strong', { text: 'Live for visitors' }),
          h('span', { class: 'muted', text: `· published ${ago(info.publishedAt!)}` })),
        h('label', { class: 'publish__label', text: 'Visitor link' }),
        h('div', { class: 'publish__row' },
          h('div', { class: 'slug-input' }, h('span', { class: 'slug-input__prefix', text: `${location.host}/v/` }), field),
          copy,
          h('a', { class: 'btn btn--icon', href: url, target: '_blank', rel: 'noopener', title: 'Open visitor view', 'aria-label': 'Open visitor view' }, icon('external'))),
        h('div', { class: 'publish__rename' }, rename, renameNote),
        this.publishError ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: this.publishError })) : null,
        stale
          ? h('div', { class: 'publish__stale' }, icon('alert'), h('span', { text: 'You changed the map after publishing. Visitors still see the old version.' }))
          : h('p', { class: 'publish__text', text: 'Visitors see this map as it was when you published it. Keep editing freely, then update the link.' }),
        this.visitorViews(),
        this.screenLinks(info.publishId),
        this.problemsCallout(problemCount),
        h('div', { class: 'publish__actions' },
          h('button', { class: `btn ${stale ? 'btn--primary' : ''}`, onclick: () => this.runPublish(() => api.publish(map.id)) }, icon('cloud'), problemCount ? 'Update anyway' : 'Update visitor link'),
          confirmButton('Unpublish', 'The visitor link will stop working.', () => this.runPublish(() => api.unpublish(map.id))))),
    );
  }

  /** What visitors can do with the camera, which saved views they get as buttons, and where they start. */
  private visitorViews() {
    const map = store.map!;
    const vs: VisitorSettings = map.settings.visitor ?? { camera: 'free', start: null };
    const set = (fn: (s: VisitorSettings, m: typeof map) => void) => {
      store.update((m) => {
        m.settings.visitor = { ...(m.settings.visitor ?? { camera: 'free', start: null }) };
        fn(m.settings.visitor, m);
        const st = m.settings.visitor.start;
        if (st !== null && !m.settings.views[st]?.visitor) m.settings.visitor.start = null;
      });
      this.viewsChanged = true;
      this.renderPublishMenu();
    };
    const cams: [VisitorCamera, string, string][] = [
      ['free', '3D', 'Visitors can turn and tilt the map.'],
      ['angle', 'Fixed angle', 'Visitors can move and zoom; the angle stays as you set it.'],
      ['top', '2D plan', 'A flat top-down map. Visitors can move and zoom.'],
    ];
    const views = map.settings.views;
    const startOptions = [h('option', { value: '', text: 'Whole building', selected: vs.start === null }),
      ...views.map((v, i) => v.visitor ? h('option', { value: String(i), text: v.name, selected: vs.start === i }) : null)];
    const start = h('select', {
      class: 'input', 'aria-label': 'Visitors open at',
      onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; set((s) => (s.start = v === '' ? null : Number(v))); },
    }, ...startOptions);
    return h('div', { class: 'publish-views' },
      h('div', { class: 'menu__label', text: 'Visitor camera' }),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Visitor camera' },
        ...cams.map(([id, label]) => h('button', {
          class: `seg__btn${vs.camera === id ? ' is-active' : ''}`, role: 'radio', 'aria-checked': String(vs.camera === id), text: label,
          onclick: () => set((s) => (s.camera = id)),
        }))),
      h('p', { class: 'publish__text', text: cams.find((c) => c[0] === vs.camera)![2] }),
      h('div', { class: 'menu__label', text: 'View buttons for visitors' }),
      views.length
        ? h('div', { class: 'publish-views__list' }, ...views.map((v, i) => h('label', { class: 'publish-views__item' },
          h('input', { type: 'checkbox', checked: !!v.visitor, onchange: (e: Event) => set((_, m) => (m.settings.views[i].visitor = (e.target as HTMLInputElement).checked)) }),
          h('span', { text: v.name }))))
        : h('p', { class: 'publish__text', text: 'No saved views yet. Set up the camera, then use View ▸ Save current view; each one can become a button for visitors.' }),
      h('label', { class: 'publish-views__start' }, h('span', { text: 'Opens at' }), start));
  }

  /** One link per on-site screen; each opens the visitor view with that screen as the fixed start. */
  private screenLinks(publishId: string) {
    const screens = (store.map?.blocks ?? []).filter((b) => b.type === 'kiosk')
      .sort((a, b) => (store.floor(b.floorId)?.level ?? 0) - (store.floor(a.floorId)?.level ?? 0) || a.label.localeCompare(b.label));
    const slugs = slugMap(store.map!);
    if (!screens.length) {
      return h('p', { class: 'publish__text', text: 'Tip: place Screen blocks (key 6) for on-site displays. Each one gets its own link that starts routes at that screen.' });
    }
    return h('div', { class: 'screen-links' },
      h('div', { class: 'menu__label', text: `Screen links (${screens.length})` }),
      ...screens.map((s) => {
        const url = visitorUrl(location.origin, publishId, slugs.get(s.id));
        const copy = h('button', {
          class: 'btn btn--icon', title: 'Copy link', 'aria-label': `Copy link for ${s.label}`,
          onclick: async () => {
            await navigator.clipboard?.writeText(url).catch(() => {});
            copy.replaceChildren(icon('check'));
            setTimeout(() => copy.replaceChildren(icon('copy')), 1400);
          },
        }, icon('copy'));
        return h('div', { class: 'screen-link' },
          h('span', { class: 'type-dot type-dot--kiosk', style: `--c:${s.color}` }),
          h('span', { class: 'screen-link__name' }, h('span', { text: s.label || 'Screen' }),
            h('code', { text: `/${slugs.get(s.id)}` })),
          h('span', { class: 'muted', text: store.floorTitle(s.floorId) }),
          copy,
          h('a', { class: 'btn btn--icon', href: url, target: '_blank', rel: 'noopener', title: 'Open', 'aria-label': `Open link for ${s.label}` }, icon('external')));
      }));
  }

  /** Visitors: map name and camera help only, nothing that edits. */
  private buildVisitor() {
    // Floating over the map like a maps app: the map's name in a chip, and one camera shortcut.
    this.el.replaceChildren(
      h('div', { class: 'topbar__left' },
        h('h1', { class: 'map-chip' }, h('span', { class: 'brand__mark', 'aria-hidden': 'true' }),
          h('span', { class: 'visitor-title', text: store.map?.name ?? '' }))),
      h('div', { class: 'topbar__right' },
        h('button', { class: 'map-chip map-chip--btn', onclick: () => this.vp.frameAll(true), 'aria-label': 'Show whole building' },
          icon('focus'), h('span', { class: 'hide-sm', text: 'Whole building' }))),
    );
    store.on('map', () => {
      const t = this.el.querySelector('.visitor-title');
      if (t) t.textContent = store.map?.name ?? '';
    });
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
    this.snapBtn.hidden = play || store.tool !== 'rotate';
    this.snapBtn.classList.toggle('is-active', store.rotateSnap);
    this.snapBtn.setAttribute('aria-pressed', String(store.rotateSnap));
    this.playBtn.classList.toggle('is-playing', play);
    this.playBtn.replaceChildren(icon(play ? 'stop' : 'play'), h('span', { class: 'play-btn__label', text: play ? 'Stop' : 'Play' }));
    this.playBtn.setAttribute('aria-label', play ? 'Stop wayfinding' : 'Play: test wayfinding');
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
    this.status.replaceChildren(icon(s === 'error' ? 'alert' : s === 'saved' ? 'check' : 'cloud'), h('span', { class: 'save-status__text', text }));
    this.status.setAttribute('aria-label', text);
    this.status.onclick = s === 'error' ? () => store.save() : null;
  }
}
