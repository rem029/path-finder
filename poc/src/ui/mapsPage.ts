import { api } from '../core/api.ts';
import { AccountMenu } from './accountMenu.ts';
import { store } from '../core/store.ts';
import type { MapSummary } from '../core/types.ts';
import { h, icon, toast } from './dom.ts';
import { confirmButton } from './inspector.ts';
import { mapPreview } from './mapPreview.ts';

type Tab = 'active' | 'archived';
type SortMode = 'recent' | 'name';

const ARCHIVE_DAYS = 30;
const DAY_MS = 86_400_000;

/** Module-level preview cache keyed by `${id}\0${updatedAt}`. */
const previewCache = new Map<string, SVGSVGElement>();
const cacheKey = (m: MapSummary) => `${m.id}\0${m.updatedAt}`;

function parseSqliteTime(sqlite: string): number {
  const t = new Date(sqlite.replace(' ', 'T') + 'Z').getTime();
  return Number.isFinite(t) ? t : 0;
}

function relativeEdited(sqlite: string): string {
  const ts = parseSqliteTime(sqlite);
  if (!ts) return 'Edited recently';
  const diffSec = (Date.now() - ts) / 1000;
  if (diffSec < 60) return 'Edited just now';
  if (diffSec < 3600) {
    const m = Math.max(1, Math.round(diffSec / 60));
    return `Edited ${m} min ago`;
  }
  if (diffSec < 86_400) {
    const hr = Math.max(1, Math.round(diffSec / 3600));
    return `Edited ${hr} h ago`;
  }
  const days = Math.round(diffSec / 86_400);
  if (days < 30) return `Edited ${days} ${days === 1 ? 'day' : 'days'} ago`;
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const formatted = d.toLocaleDateString(undefined, sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
  return `Edited ${formatted}`;
}

function daysUntilDelete(archivedAt: string): string {
  const expires = new Date(archivedAt).getTime() + ARCHIVE_DAYS * DAY_MS;
  const days = Math.max(0, Math.ceil((expires - Date.now()) / DAY_MS));
  return `Deleted in ${days} ${days === 1 ? 'day' : 'days'}`;
}

/** Full-screen maps browser over the editor. */
export class MapsPage {
  private el: HTMLElement;
  private backBtn!: HTMLButtonElement;
  private newBtn!: HTMLButtonElement;
  private tabsEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private sortSelect!: HTMLSelectElement;
  private bodyEl!: HTMLElement;
  private loadMap: (id: string) => Promise<void>;

  private maps: MapSummary[] = [];
  private loaded = false;
  private loading = false;
  private error = '';
  private tab: Tab = 'active';
  private query = '';
  private sort: SortMode = 'recent';
  private observer: IntersectionObserver | null = null;
  private openMenu: HTMLElement | null = null;
  private renderToken = 0;

  constructor(loadMap: (id: string) => Promise<void>) {
    this.loadMap = loadMap;
    this.el = h('div', {
      class: 'maps-page',
      hidden: true,
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Maps',
    });
    this.build();
    document.body.append(this.el);

    document.addEventListener('pointerdown', (e) => {
      if (this.openMenu && !this.openMenu.parentElement?.contains(e.target as Node)) {
        this.closeCardMenu();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (!this.isOpen || e.key !== 'Escape') return;
      if (this.openMenu) {
        e.preventDefault();
        this.closeCardMenu();
        return;
      }
      if (this.canClose()) {
        e.preventDefault();
        this.close();
      }
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  private canClose(): boolean {
    const currentId = store.map?.id;
    if (!currentId) return false;
    if (!this.loaded) return true;
    const match = this.maps.find((m) => m.id === currentId);
    return !!match && match.archivedAt === null;
  }

  private build() {
    this.backBtn = h('button', {
      class: 'btn',
      type: 'button',
      onclick: () => this.canClose() && this.close(),
    }, icon('chevron', 'icon maps-page__back-icon'), h('span', { text: 'Back to map' })) as HTMLButtonElement;

    this.newBtn = h('button', {
      class: 'btn btn--primary',
      type: 'button',
      onclick: () => this.createAndOpen(),
    }, icon('plus'), h('span', { text: 'New map' })) as HTMLButtonElement;

    this.tabsEl = h('div', { class: 'maps-page__tabs', role: 'tablist', 'aria-label': 'Map views' });

    this.searchInput = h('input', {
      class: 'input input--search maps-page__search',
      type: 'search',
      placeholder: 'Search maps',
      'aria-label': 'Search maps',
      oninput: () => {
        this.query = this.searchInput.value;
        this.renderGrid();
      },
    }) as HTMLInputElement;

    this.sortSelect = h('select', {
      class: 'input maps-page__sort',
      'aria-label': 'Sort maps',
      onchange: () => {
        this.sort = this.sortSelect.value === 'name' ? 'name' : 'recent';
        this.renderGrid();
      },
    },
      h('option', { value: 'recent', text: 'Recent' }),
      h('option', { value: 'name', text: 'A–Z' }),
    ) as HTMLSelectElement;

    this.bodyEl = h('div', { class: 'maps-page__body' });

    this.el.append(
      h('header', { class: 'maps-page__head' },
        h('div', { class: 'maps-page__head-left' },
          h('h1', { class: 'maps-page__title', text: 'Maps' }),
          this.backBtn,
        ),
        h('div', { class: 'maps-page__head-right' }, this.newBtn, new AccountMenu().el),
      ),
      h('div', { class: 'maps-page__controls' },
        this.tabsEl,
        h('div', { class: 'maps-page__filters' },
          h('div', { class: 'maps-page__search-wrap' }, icon('search'), this.searchInput),
          this.sortSelect,
        ),
      ),
      this.bodyEl,
    );
  }

  async open() {
    this.el.hidden = false;
    this.closeCardMenu();
    this.el.scrollTop = 0;
    this.syncHeader();
    await this.refresh();
  }

  close() {
    this.closeCardMenu();
    this.disconnectObserver();
    this.el.hidden = true;
  }

  private closeCardMenu() {
    if (!this.openMenu) return;
    this.openMenu.hidden = true;
    this.openMenu = null;
  }

  private disconnectObserver() {
    this.observer?.disconnect();
    this.observer = null;
  }

  private syncHeader() {
    this.backBtn.hidden = !this.canClose();
  }

  private async refresh() {
    this.loading = true;
    this.error = '';
    if (!this.loaded) {
      this.bodyEl.replaceChildren(h('p', { class: 'maps-page__empty', text: 'Loading maps…' }));
    }
    try {
      this.maps = await api.listMaps();
      this.loaded = true;
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.loading = false;
    }
    this.render();
  }

  private async createAndOpen() {
    this.newBtn.disabled = true;
    try {
      const map = await api.createMap('Untitled map');
      await this.loadMap(map.id);
      this.close();
    } catch (err) {
      toast((err as Error).message, 2600);
    } finally {
      this.newBtn.disabled = false;
    }
  }

  private async openMap(id: string) {
    try {
      await this.loadMap(id);
      this.close();
    } catch (err) {
      toast((err as Error).message, 2600);
    }
  }

  private render() {
    this.syncHeader();
    const archivedCount = this.maps.filter((m) => m.archivedAt !== null).length;
    if (archivedCount === 0) this.tab = 'active';

    const tabs: HTMLElement[] = [
      h('button', {
        class: `maps-page__tab${this.tab === 'active' ? ' is-active' : ''}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(this.tab === 'active'),
        text: 'Maps',
        onclick: () => { this.tab = 'active'; this.render(); },
      }),
    ];
    if (archivedCount > 0 || this.tab === 'archived') {
      tabs.push(h('button', {
        class: `maps-page__tab${this.tab === 'archived' ? ' is-active' : ''}`,
        type: 'button',
        role: 'tab',
        'aria-selected': String(this.tab === 'archived'),
        text: `Archived (${archivedCount})`,
        onclick: () => { this.tab = 'archived'; this.render(); },
      }));
    }
    this.tabsEl.replaceChildren(...tabs);
    this.renderGrid();
  }

  private filteredMaps(): MapSummary[] {
    const q = this.query.trim().toLowerCase();
    const wantArchived = this.tab === 'archived';
    const list = this.maps.filter((m) => (m.archivedAt !== null) === wantArchived && (!q || m.name.toLowerCase().includes(q)));
    if (this.sort === 'name') {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => parseSqliteTime(b.updatedAt) - parseSqliteTime(a.updatedAt));
    }
    return list;
  }

  private renderGrid() {
    this.closeCardMenu();
    this.disconnectObserver();
    const token = ++this.renderToken;

    if (this.loading && !this.loaded) return;
    if (this.error) {
      this.bodyEl.replaceChildren(
        h('div', { class: 'maps-page__empty' },
          h('p', { text: `Could not load maps: ${this.error}` }),
          h('button', { class: 'btn', type: 'button', onclick: () => this.refresh(), text: 'Try again' }),
        ),
      );
      return;
    }

    const items = this.filteredMaps();
    const isArchived = this.tab === 'archived';
    const totalInTab = this.maps.filter((m) => (m.archivedAt !== null) === isArchived).length;
    const nodes: HTMLElement[] = [];

    if (isArchived && totalInTab > 0) {
      nodes.push(h('div', { class: 'maps-page__archive-bar' },
        confirmButton('Delete all now', 'Delete all archived maps for good?', async () => {
          try {
            await api.deleteArchived();
            await this.refresh();
          } catch (err) {
            toast((err as Error).message, 2600);
          }
        }),
      ));
    }

    if (!items.length) {
      const msg = this.query.trim()
        ? 'No maps match your search.'
        : isArchived ? 'No archived maps.' : 'No maps yet.';
      nodes.push(h('p', { class: 'maps-page__empty', text: msg }));
      this.bodyEl.replaceChildren(...nodes);
      return;
    }

    const toObserve: { el: HTMLElement; summary: MapSummary }[] = [];
    const cards = items.map((m) => {
      const { card, preview } = isArchived ? this.renderArchivedCard(m) : this.renderActiveCard(m);
      const cached = previewCache.get(cacheKey(m));
      if (cached) {
        preview.replaceChildren(cached.cloneNode(true));
        preview.classList.remove('is-loading');
      } else {
        toObserve.push({ el: preview, summary: m });
      }
      return card;
    });

    nodes.push(h('div', { class: 'maps-grid' }, ...cards));
    this.bodyEl.replaceChildren(...nodes);

    if (toObserve.length) this.observePreviews(toObserve, token);
  }

  private renderActiveCard(m: MapSummary) {
    const isCurrent = m.id === store.map?.id;
    const preview = h('div', { class: 'map-card__preview is-loading' });

    const menu = h('div', { class: 'menu menu--right map-card__menu', hidden: true, role: 'menu' },
      h('button', {
        class: 'menu__item',
        type: 'button',
        role: 'menuitem',
        onclick: async (e: Event) => {
          e.stopPropagation();
          this.closeCardMenu();
          try {
            await api.archiveMap(m.id);
            toast('Archived. Deleted for good in 30 days.', 2600);
            await this.refresh();
          } catch (err) {
            toast((err as Error).message, 2600);
          }
        },
      }, icon('archive'), h('span', { text: 'Archive' })),
    );

    const moreBtn = h('button', {
      class: 'btn btn--icon btn--ghost map-card__more',
      type: 'button',
      title: 'More actions',
      'aria-label': `More actions for ${m.name}`,
      'aria-haspopup': 'menu',
      onclick: (e: Event) => {
        e.stopPropagation();
        const wasOpen = !menu.hidden;
        this.closeCardMenu();
        if (!wasOpen) {
          menu.hidden = false;
          this.openMenu = menu;
        }
      },
    }, icon('more'));

    const card = h('article', {
      class: `map-card${isCurrent ? ' is-current' : ''}`,
      tabindex: 0,
      role: 'button',
      'aria-label': `Open ${m.name}`,
      onclick: () => this.openMap(m.id),
      onkeydown: (e: KeyboardEvent) => {
        if (e.target !== card) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.openMap(m.id);
        }
      },
    },
      preview,
      isCurrent ? h('span', { class: 'map-card__badge', text: 'Open' }) : null,
      h('div', { class: 'map-card__foot' },
        h('div', { class: 'map-card__meta' },
          h('div', { class: 'map-card__name', text: m.name }),
          h('div', { class: 'map-card__sub', text: relativeEdited(m.updatedAt) }),
        ),
        h('div', { class: 'menu-anchor map-card__menu-anchor' }, moreBtn, menu),
      ),
    );

    return { card, preview };
  }

  private renderArchivedCard(m: MapSummary) {
    const preview = h('div', { class: 'map-card__preview is-loading' });
    const restoreBtn = h('button', {
      class: 'btn btn--sm',
      type: 'button',
      text: 'Restore',
      onclick: async () => {
        try {
          await api.restoreMap(m.id);
          await this.refresh();
        } catch (err) {
          toast((err as Error).message, 2600);
        }
      },
    });
    const deleteBtn = confirmButton('Delete now', 'Delete this map for good?', async () => {
      try {
        await api.deleteMap(m.id);
        await this.refresh();
      } catch (err) {
        toast((err as Error).message, 2600);
      }
    });
    deleteBtn.classList.add('btn--sm');

    const card = h('article', { class: 'map-card map-card--archived' },
      preview,
      h('div', { class: 'map-card__meta map-card__meta--pad' },
        h('div', { class: 'map-card__name', text: m.name }),
        h('div', { class: 'map-card__sub', text: m.archivedAt ? daysUntilDelete(m.archivedAt) : '' }),
      ),
      h('div', { class: 'map-card__actions' }, restoreBtn, deleteBtn),
    );

    return { card, preview };
  }

  private observePreviews(targets: { el: HTMLElement; summary: MapSummary }[], token: number) {
    const byEl = new Map<Element, MapSummary>();
    for (const t of targets) byEl.set(t.el, t.summary);

    this.observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const summary = byEl.get(entry.target);
        if (!summary) continue;
        this.observer?.unobserve(entry.target);
        this.loadPreview(entry.target as HTMLElement, summary, token);
      }
    }, { root: this.el, rootMargin: '120px' });

    for (const t of targets) this.observer.observe(t.el);
  }

  private async loadPreview(el: HTMLElement, summary: MapSummary, token: number) {
    const key = cacheKey(summary);
    const cached = previewCache.get(key);
    if (cached) {
      el.replaceChildren(cached.cloneNode(true));
      el.classList.remove('is-loading');
      return;
    }
    try {
      const map = await api.getMap(summary.id);
      const svg = mapPreview(map);
      previewCache.set(key, svg);
      if (token !== this.renderToken || !el.isConnected) return;
      el.replaceChildren(svg.cloneNode(true));
      el.classList.remove('is-loading');
    } catch {
      if (token !== this.renderToken || !el.isConnected) return;
      el.classList.remove('is-loading');
      el.classList.add('is-error');
    }
  }
}
