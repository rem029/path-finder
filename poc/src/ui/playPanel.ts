import { findRoute, type RouteStep } from '../core/pathfinder.ts';
import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';
import { isPlace, isStartPoint, logoSrc, type Block } from '../core/types.ts';
import { findBySlug, slugMap } from '../core/slug.ts';
import { sheetHead } from './inspector.ts';

const WALK_SPEED = 1.3; // m/s
const LEVEL_SECONDS: Record<string, number> = { stairs: 20, escalator: 30 };
/** A screen link resets to its start after this long without interaction, ready for the next visitor. */
const KIOSK_IDLE_MS = 90_000;

/** Right panel in play mode: pick two rooms and show the route with step-by-step directions. */
export class PlayPanel {
  private el: HTMLElement;
  fromId: string | null = null;
  toId: string | null = null;
  avoidStairs = false;
  /** Set by a screen link (?at=<screenId>): the start is fixed to that screen. */
  lockedFrom: string | null = null;
  private idleTimer: number | undefined;
  // Visitor "Where to?" sheet state.
  private collapsed = false;
  private query = '';
  private groupBy: 'category' | 'floor' | 'brand' = 'category';
  private filter: string | null = null;
  private listEl: HTMLElement | null = null;
  /** Visitors: a place tapped on the map, shown as an info card until they choose what to do. */
  private infoId: string | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    // Visitor links can carry a start/destination, e.g. a QR code at the entrance: ?from=<id>.
    const q = new URLSearchParams(location.search);
    // Screen links: /v/<map>/<screen>; older links use ?at=<id>. Resolved to ids in start().
    const screen = location.pathname.match(/^\/v\/[^/]+\/([^/]+)\/?$/)?.[1] ?? null;
    this.lockedFrom = screen ? decodeURIComponent(screen) : q.get('at');
    this.fromId = this.lockedFrom ?? q.get('from');
    this.toId = q.get('to');
    this.avoidStairs = q.get('stepfree') === '1';
    store.on('mode', (m) => {
      if (m === 'play') this.render();
    });
    store.on('route', () => store.mode === 'play' && this.render());
  }

  /** Scene click: first click sets the start, second the destination, third starts over. */
  pick(id: string) {
    // Visitors: a tap shows what the place is; the card's buttons start directions.
    if (store.readOnly) {
      if (id === this.lockedFrom) return;
      this.infoId = id;
      this.collapsed = false;
      this.bumpIdle();
      // No camera move: the visitor keeps the view they chose.
      this.renderVisitor();
      return;
    }
    if (this.lockedFrom) {
      // Screens: every tap picks the destination.
      if (id !== this.lockedFrom && isPlace(store.block(id)?.type)) {
        this.toId = id;
        this.compute();
      }
      return;
    }
    if (!this.fromId && this.toId && id !== this.toId) {
      this.fromId = id;
      this.compute();
    } else if (!this.fromId || (this.fromId && this.toId)) {
      this.fromId = id;
      this.toId = null;
      this.syncUrl();
      store.setRoute(null);
      this.render();
    } else if (id !== this.fromId) {
      this.toId = id;
      this.compute();
    }
  }

  /** Drops ids that are not rooms on the loaded map (stale links), then routes if both are set. */
  start() {
    // Links carry readable names ("room-201"); older ones carry ids. Both resolve to ids here.
    const resolve = (key: string | null) => (store.map && key ? findBySlug(store.map, key)?.id ?? null : null);
    this.lockedFrom = resolve(this.lockedFrom);
    this.fromId = resolve(this.fromId);
    this.toId = resolve(this.toId);
    const isRoom = (id: string | null) => !!id && isPlace(store.block(id)?.type);
    const isStart = (id: string | null) => !!id && isStartPoint(store.block(id)?.type ?? 'walkway');
    if (this.lockedFrom && !isStart(this.lockedFrom)) this.lockedFrom = null;
    if (!isStart(this.fromId)) this.fromId = this.lockedFrom;
    if (!isRoom(this.toId)) this.toId = null;
    if (this.lockedFrom) {
      // "You are here": show the screen's own position until a destination is picked.
      const keep = store.map ? slugMap(store.map) : new Map<string, string>();
      store.update((m) => {
        // Pin every link name first: relabelling the screen must not change any of them.
        m.blocks.forEach((x) => keep.has(x.id) && (x.slug = keep.get(x.id)!));
        const b = m.blocks.find((x) => x.id === this.lockedFrom)!;
        b.label = `You are here${b.label ? ` · ${b.label}` : ''}`;
      });
      for (const ev of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(ev, () => this.bumpIdle(), { passive: true });
      if (!this.toId) store.focus('block', this.lockedFrom);
    }
    this.compute();
  }

  /** Screen links: clear the destination after a quiet spell so the next visitor starts fresh. */
  private bumpIdle() {
    if (!this.lockedFrom) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (!this.toId && !this.query && !this.filter) return;
      this.toId = null;
      this.infoId = null;
      this.query = '';
      this.filter = null;
      this.collapsed = false;
      this.compute();
      store.focus('block', this.lockedFrom!);
    }, KIOSK_IDLE_MS);
  }

  private syncUrl() {
    if (!store.readOnly) return;
    const q = new URLSearchParams();
    const slugs = store.map ? slugMap(store.map) : new Map<string, string>();
    const name = (id: string) => slugs.get(id) ?? id;
    if (!this.lockedFrom && this.fromId) q.set('from', name(this.fromId));
    if (this.toId) q.set('to', name(this.toId));
    if (this.avoidStairs) q.set('stepfree', '1');
    const s = q.toString();
    history.replaceState(null, '', location.pathname + (s ? `?${s}` : ''));
  }

  private compute() {
    this.syncUrl();
    if (!store.map || !this.fromId || !this.toId) {
      this.syncFloors(null);
      store.setRoute(null);
      return this.render();
    }
    const route = findRoute(store.map, this.fromId, this.toId, { avoidStairs: this.avoidStairs });
    this.syncFloors(route);
    store.setRoute(route);
  }

  /**
   * Visitors: a route shows only the floors it uses (a trip on floor 1 hides floor 2).
   * Without a route: only the screen's floor, or the lowest floor that isn't "show only when needed".
   * The floating floor list can still override this by hand.
   */
  private syncFloors(route: ReturnType<typeof findRoute> | null) {
    if (!store.readOnly || !store.map) return;
    const here = this.lockedFrom ? store.block(this.lockedFrom)?.floorId : null;
    const used = route?.found ? new Set(route.points.map((p) => p.floorId)) : null;
    // No route: just one floor, like a mall directory: the screen's own floor, else the lowest everyday floor.
    const home = here ?? store.sortedFloors().find((f) => !f.onDemand)?.id ?? store.sortedFloors()[0]?.id;
    const changes = store.map.floors
      .map((f) => ({ f, want: used ? used.has(f.id) : f.id === home }))
      .filter(({ f, want }) => f.visible !== want);
    if (changes.length) store.update(() => changes.forEach(({ f, want }) => (f.visible = want)));
  }

  /** Rooms grouped by floor; the start list also offers on-site screens. */
  private roomSelect(value: string | null, placeholder: string, onChange: (id: string | null) => void, withScreens = false) {
    const floors = store.sortedFloors().reverse();
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    const sel = h('select', { class: 'input' },
      h('option', { value: '', text: placeholder }),
      ...floors.map((f) => {
        const blocks = store.blocksOn(f.id);
        const rooms = blocks.filter((b) => isPlace(b.type)).sort(byLabel);
        const screens = withScreens ? blocks.filter((b) => b.type === 'kiosk').sort(byLabel) : [];
        return rooms.length || screens.length
          ? h('optgroup', { label: f.name },
            ...rooms.map((r) => h('option', { value: r.id, text: r.label || 'Room' })),
            ...screens.map((r) => h('option', { value: r.id, text: `${r.label || 'Screen'} (screen)` })))
          : null;
      }),
    ) as HTMLSelectElement;
    sel.value = value ?? '';
    sel.addEventListener('change', () => onChange(sel.value || null));
    return sel;
  }

  render() {
    if (store.mode !== 'play') return;
    store.setHere(this.fromId);
    store.setHighlight(this.toId);
    if (store.readOnly) return this.renderVisitor();
    const route = store.route;
    const here = this.lockedFrom ? store.block(this.lockedFrom) : null;
    const from = here
      ? h('div', { class: 'route-here' }, icon('pin'),
        h('div', {}, h('strong', { text: 'You are here' }),
          h('span', { class: 'muted', text: `${here.label.replace(/^You are here · /, '')} · ${store.floor(here.floorId)?.name ?? ''}` })))
      : h('div', { class: 'route-field' },
        h('span', { class: 'route-field__dot route-field__dot--from' }),
        h('label', { class: 'route-field__label', text: store.readOnly ? 'I am at' : 'From' }),
        this.roomSelect(this.fromId, store.readOnly ? 'Where are you?' : 'Choose a start…', (id) => { this.fromId = id; this.compute(); }, true));
    const to = h('div', { class: 'route-field' },
      h('span', { class: 'route-field__dot route-field__dot--to' }),
      h('label', { class: 'route-field__label', text: store.readOnly ? 'Go to' : 'To' }),
      this.roomSelect(this.toId, 'Choose a destination…', (id) => { this.toId = id; this.compute(); }));

    const swap = h('button', {
      class: 'btn btn--icon route-swap', title: 'Swap start and destination', 'aria-label': 'Swap start and destination',
      onclick: () => { [this.fromId, this.toId] = [this.toId, this.fromId]; this.compute(); },
    }, icon('swap'));

    const avoid = h('label', { class: 'toggle' },
      h('input', {
        type: 'checkbox', checked: this.avoidStairs,
        onchange: (e: Event) => { this.avoidStairs = (e.target as HTMLInputElement).checked; this.compute(); },
      }),
      h('span', { class: 'toggle__track' }),
      h('span', { text: 'Step-free (avoid stairs)' }));

    this.el.replaceChildren(
      sheetHead(store.readOnly ? 'Find your way' : 'Wayfinding', route?.found ? `${Math.round(route.distance)} m · ${route.floorChanges} floor change${route.floorChanges === 1 ? '' : 's'}` : store.readOnly ? 'Where do you want to go?' : 'Pick a start and destination'),
      h('div', { class: 'panel__body' },
        h('div', { class: `route-picker${here ? ' route-picker--locked' : ''}` }, from, to, here ? null : swap),
        avoid,
        !route ? h('p', { class: 'empty-note', text: here ? 'Choose where you want to go, in the list or by tapping a room.' : this.fromId ? 'Now pick a destination, in the list or by clicking a room.' : 'Pick two rooms in the lists, or click them in the scene.' }) : null,
        route && !route.found ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: route.reason ?? 'No route found.' })) : null,
        route?.found ? this.result() : null,
        this.toId || (this.fromId && !here)
          ? h('button', { class: 'btn route-clear', onclick: () => { this.toId = null; if (!here) this.fromId = null; this.compute(); } }, icon('x'), route?.found ? 'End route' : 'Clear')
          : null,
      ),
    );
  }

  // ── Visitor sheet ────────────────────────────────────────
  /** Map-defined categories; older snapshots have none. */
  private categories() {
    return store.map?.settings.categories ?? [];
  }

  private places() {
    return (store.map?.blocks ?? []).filter((b) => isPlace(b.type));
  }

  /** Bottom overlay for visitors: browse destinations by category or floor, then follow the route. */
  private renderVisitor() {
    store.setHighlight(this.infoId ?? this.toId);
    const route = store.route;
    const dest = this.toId ? store.block(this.toId) : null;
    const hasCats = this.categories().some((c) => this.places().some((p) => p.categoryId === c.id));
    if (!hasCats) this.groupBy = 'floor';
    this.el.classList.toggle('is-collapsed', this.collapsed);

    const minutes = route?.found ? this.minutes(route) : 0;
    const title = dest ? `To ${dest.label || 'Room'}` : 'Where to?';
    const sub = route?.found
      ? `${Math.round(route.distance)} m · ~${minutes} min${route.floorChanges ? ` · ${route.floorChanges} floor change${route.floorChanges === 1 ? '' : 's'}` : ''}`
      : dest && !this.fromId ? 'Choose where you are to see the route'
      : `${this.places().length} places${hasCats ? ` in ${this.categories().length} categories` : ''}`;

    const head = h('div', { class: 'where__head' },
      h('button', {
        class: 'where__grab', 'aria-expanded': String(!this.collapsed), 'aria-label': this.collapsed ? 'Show panel' : 'Hide panel',
        onclick: () => { this.collapsed = !this.collapsed; this.renderVisitor(); },
      }, h('span', { class: 'where__handle' })),
      h('div', { class: 'where__title', onclick: () => this.collapsed && (this.collapsed = false, this.renderVisitor()) },
        dest ? h('span', { class: 'where__dot', style: `--c:${this.colorOf(dest)}` }) : icon('search'),
        h('div', {}, h('strong', { text: title }), h('span', { class: 'muted', text: sub }))),
      dest
        ? h('button', { class: 'btn btn--sm where__end', title: 'End directions', onclick: () => this.clearDest() }, icon('x'), 'End')
        : null,
      h('button', {
        class: 'btn btn--icon btn--ghost where__chev', 'aria-label': this.collapsed ? 'Show panel' : 'Hide panel',
        onclick: () => { this.collapsed = !this.collapsed; this.renderVisitor(); },
      }, icon(this.collapsed ? 'up' : 'down')));

    const here = this.lockedFrom ? store.block(this.lockedFrom) : null;
    const start = here
      ? h('div', { class: 'where__here' }, icon('pin'),
        h('span', {}, h('strong', { text: 'You are here' }),
          h('span', { class: 'muted', text: ` · ${here.label.replace(/^You are here · /, '')}, ${store.floor(here.floorId)?.name ?? ''}` })))
      : h('div', { class: `where__from${dest && !this.fromId ? ' is-needed' : ''}` },
        h('span', { class: 'route-field__dot route-field__dot--from' }),
        h('label', { text: 'I am at' }),
        this.roomSelect(this.fromId, 'Choose where you are…', (id) => { this.fromId = id; this.compute(); }, true));

    const info = this.infoId ? store.block(this.infoId) : null;
    if (info) return this.renderInfo(info);
    const body = dest ? this.visitorRoute() : this.browse(hasCats);
    this.el.replaceChildren(head, h('div', { class: 'where__body' }, start, body));
  }

  private browse(hasCats: boolean) {
    const search = h('input', {
      class: 'input where__search', type: 'search', placeholder: 'Search places', value: this.query,
      'aria-label': 'Search places', enterkeyhint: 'search',
    }) as HTMLInputElement;
    search.addEventListener('input', () => { this.query = search.value; this.renderList(); });
    search.addEventListener('focus', () => this.collapsed && (this.collapsed = false, this.el.classList.remove('is-collapsed')));
    const modes = [...(hasCats ? ['category'] as const : []), 'floor', ...(this.places().some((p) => p.brand) ? ['brand'] as const : [])] as const;
    const groupToggle = modes.length > 1
      ? h('div', { class: 'seg where__group', role: 'group', 'aria-label': 'Group by' },
        ...modes.map((g) => h('button', {
          class: `seg__btn${this.groupBy === g ? ' is-active' : ''}`, type: 'button', text: { category: 'Category', floor: 'Floor', brand: 'Brand' }[g],
          onclick: () => { this.groupBy = g; this.filter = null; this.renderVisitor(); },
        })))
      : null;
    const chips = h('div', { class: 'where__chips', role: 'tablist' },
      ...[{ id: null as string | null, name: 'All', color: '' }, ...this.groups().map((g) => ({ id: g.id, name: g.name, color: g.color }))]
        .map((g) => h('button', {
          class: `chip${this.filter === g.id ? ' is-active' : ''}`, role: 'tab', 'aria-selected': String(this.filter === g.id),
          onclick: () => { this.filter = g.id; this.renderVisitor(); },
        }, g.color ? h('span', { class: 'where__dot', style: `--c:${g.color}` }) : null, g.name)));
    this.listEl = h('div', { class: 'where__list' });
    this.renderList();
    return h('div', { class: 'where__browse' },
      h('div', { class: 'where__tools' }, search, groupToggle), chips, this.listEl);
  }

  /** Groups for the current "group by": the map's categories (+ Other), or its floors. */
  private groups() {
    const places = this.places();
    if (this.groupBy === 'brand') {
      const brands = [...new Set(places.map((p) => p.brand?.trim()).filter((b): b is string => !!b))].sort((a, b) => a.localeCompare(b));
      return [
        ...brands.map((b) => ({ id: `brand:${b}`, name: b, color: '', items: places.filter((p) => p.brand?.trim() === b) })),
        { id: '_nobrand', name: 'Other', color: '', items: places.filter((p) => !p.brand?.trim()) },
      ].filter((g) => g.items.length);
    }
    if (this.groupBy === 'floor') {
      return store.sortedFloors().map((f) => ({ id: f.id, name: f.name, color: '', items: places.filter((p) => p.floorId === f.id) }))
        .filter((g) => g.items.length);
    }
    const known = new Set(this.categories().map((c) => c.id));
    return [
      ...this.categories().map((c) => ({ id: c.id, name: c.name, color: c.color, items: places.filter((p) => p.categoryId === c.id) })),
      { id: '_other', name: 'Other', color: '#7f8794', items: places.filter((p) => !p.categoryId || !known.has(p.categoryId)) },
    ].filter((g) => g.items.length);
  }

  private renderList() {
    if (!this.listEl) return;
    const q = this.query.trim().toLowerCase();
    const floorName = (id: string) => store.floor(id)?.name ?? '';
    const catOf = (b: Block) => this.categories().find((c) => c.id === b.categoryId);
    const match = (b: Block) => !q || [b.label, floorName(b.floorId), catOf(b)?.name ?? '', b.brand ?? '', b.description ?? '']
      .some((t) => t.toLowerCase().includes(q));
    const groups = this.groups()
      .filter((g) => !this.filter || g.id === this.filter)
      .map((g) => ({ ...g, items: g.items.filter(match).sort((a, b) => a.label.localeCompare(b.label)) }))
      .filter((g) => g.items.length);
    if (!groups.length) {
      this.listEl.replaceChildren(h('p', { class: 'empty-note', text: q ? `No places match “${this.query.trim()}”.` : 'No places on this map yet.' }));
      return;
    }
    this.listEl.replaceChildren(...groups.map((g) => h('section', { class: 'where__section' },
      groups.length > 1 || !this.filter ? h('h3', { class: 'where__section-title' },
        g.color ? h('span', { class: 'where__dot', style: `--c:${g.color}` }) : icon('layers', 'icon icon--sm'),
        h('span', { text: g.name }), h('span', { class: 'muted', text: String(g.items.length) })) : null,
      h('div', { class: 'where__places' }, ...g.items.map((b) => {
        const cat = catOf(b);
        const sub = this.groupBy === 'floor' ? cat?.name ?? '' : this.groupBy === 'brand' ? [floorName(b.floorId), cat?.name].filter(Boolean).join(' · ') : floorName(b.floorId);
        return h('button', {
          class: `place${b.id === this.fromId ? ' is-start' : ''}`, disabled: b.id === this.fromId,
          onclick: () => this.chooseDest(b.id),
        },
          logoSrc(b)
            ? h('img', { class: 'place__img', src: logoSrc(b)!, alt: '', loading: 'lazy' })
            : h('span', { class: 'place__swatch', style: `--c:${b.color}` }),
          h('span', { class: 'place__text' }, h('strong', { text: b.label || 'Room' }),
            sub ? h('span', { class: 'muted', text: b.id === this.fromId ? 'You are here' : sub }) : null));
      })))));
  }

  private chooseDest(id: string) {
    this.toId = id;
    // Phones: get the sheet out of the way so the route is visible.
    if (window.matchMedia('(max-width: 760px)').matches && this.fromId) this.collapsed = true;
    this.compute();
    this.renderVisitor();
  }

  private clearDest() {
    this.toId = null;
    this.collapsed = false;
    this.compute();
    this.renderVisitor();
  }

  private visitorRoute() {
    const route = store.route;
    const avoid = h('label', { class: 'toggle' },
      h('input', {
        type: 'checkbox', checked: this.avoidStairs,
        onchange: (e: Event) => { this.avoidStairs = (e.target as HTMLInputElement).checked; this.compute(); },
      }),
      h('span', { class: 'toggle__track' }),
      h('span', { text: 'Step-free (avoid stairs)' }));
    return h('div', { class: 'where__route' },
      this.placeCard(store.block(this.toId!)),
      !this.fromId ? h('p', { class: 'empty-note', text: 'Pick where you are above, or tap it on the map.' }) : null,
      route && !route.found ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: route.reason ?? 'No route found.' })) : null,
      route?.found ? h('ol', { class: 'route-steps' }, ...route.steps.map((s) => this.step(s))) : null,
      h('div', { class: 'where__route-foot' }, avoid,
        h('button', { class: 'btn btn--sm', onclick: () => this.clearDest() }, icon('search'), 'Other destination')));
  }

  /** Destination details: image, brand, category, floor and description. */
  /** Info card for a place tapped on the map, with "Directions to here" and "Start from here". */
  private renderInfo(b: Block) {
    this.el.classList.toggle('is-collapsed', this.collapsed);
    const cat = this.categories().find((c) => c.id === b.categoryId);
    const floorName = store.floor(b.floorId)?.name ?? '';
    const close = () => { this.infoId = null; this.renderVisitor(); };
    const isHere = b.id === this.fromId;
    const directions = h('button', {
      class: 'btn btn--primary btn--lg', disabled: isHere,
      onclick: () => { this.infoId = null; this.chooseDest(b.id); },
    }, icon('flag'), isHere ? 'You are here' : 'Directions to here');
    const startHere = this.lockedFrom ? null : h('button', {
      class: 'btn btn--lg', disabled: isHere,
      onclick: () => {
        this.infoId = null;
        this.fromId = b.id;
        if (this.toId === b.id) this.toId = null;
        this.compute();
        this.renderVisitor();
      },
    }, icon('pin'), 'Start from here');
    const head = h('div', { class: 'where__head' },
      h('button', {
        class: 'where__grab', 'aria-expanded': String(!this.collapsed), 'aria-label': this.collapsed ? 'Show panel' : 'Hide panel',
        onclick: () => { this.collapsed = !this.collapsed; this.renderInfo(b); },
      }, h('span', { class: 'where__handle' })),
      h('div', { class: 'where__title', onclick: () => this.collapsed && (this.collapsed = false, this.renderInfo(b)) },
        h('span', { class: 'where__dot', style: `--c:${this.colorOf(b)}` }),
        h('div', {}, h('strong', { text: b.label.replace(/^You are here · /, '') || 'Place' }),
          h('span', { class: 'muted', text: [cat?.name, floorName].filter(Boolean).join(' · ') }))),
      h('button', { class: 'btn btn--icon btn--ghost', title: 'Close', 'aria-label': 'Close', onclick: close }, icon('down')));
    this.el.replaceChildren(head, h('div', { class: 'where__body' },
      this.placeCard(b),
      h('div', { class: 'info-actions' }, directions, startHere),
      store.route?.found && this.toId && this.toId !== b.id
        ? h('button', { class: 'linklike info-back', onclick: close }, `Back to the route to ${store.block(this.toId)?.label ?? 'your destination'}`)
        : null));
  }

  private placeCard(b: Block | null, always = false) {
    const logo = b && logoSrc(b);
    const photos = b?.photos ?? [];
    if (!b || (!always && !logo && !photos.length && !b.description && !b.brand)) return null;
    const cat = this.categories().find((c) => c.id === b.categoryId);
    const meta = [b.brand && b.brand !== b.label ? b.brand : '', cat?.name ?? '', store.floor(b.floorId)?.name ?? ''].filter(Boolean).join(' · ');
    const card = h('div', { class: 'place-card' },
      logo ? h('img', { class: 'place-card__img', src: logo, alt: '' }) : null,
      h('div', { class: 'place-card__text' },
        h('strong', { text: b.label }),
        meta ? h('span', { class: 'muted', text: meta }) : null,
        b.description ? h('p', { text: b.description }) : null));
    if (!photos.length) return card;
    const gallery = h('div', { class: 'photo-strip', role: 'list', 'aria-label': `Photos of ${b.label}` },
      ...photos.map((p, i) => h('figure', { class: 'photo-strip__item', role: 'listitem' },
        h('img', { src: p.src, alt: `${b.label}, photo ${i + 1}`, loading: 'lazy' }),
        p.credit ? h('figcaption', { text: p.credit }) : null)));
    return h('div', { class: 'place-media' }, gallery, card);
  }

  private colorOf(b: Block) {
    return this.categories().find((c) => c.id === b.categoryId)?.color ?? b.color;
  }

  private minutes(route: NonNullable<typeof store.route>) {
    const seconds = route.distance / WALK_SPEED + route.steps.reduce((s, st) => s + (st.kind === 'connector' ? LEVEL_SECONDS[st.type] ?? 20 : 0), 0);
    return Math.max(1, Math.round(seconds / 60));
  }

  private result() {
    const route = store.route!;
    const seconds = route.distance / WALK_SPEED + route.steps.reduce((s, st) => s + (st.kind === 'connector' ? LEVEL_SECONDS[st.type] ?? 20 : 0), 0);
    const minutes = Math.max(1, Math.round(seconds / 60));
    return h('div', { class: 'route-result' },
      h('div', { class: 'route-summary' },
        stat(`${Math.round(route.distance)} m`, 'distance'),
        stat(`~${minutes} min`, 'walking'),
        stat(String(route.floorChanges), route.floorChanges === 1 ? 'floor change' : 'floor changes')),
      h('ol', { class: 'route-steps' }, ...route.steps.map((s) => this.step(s))),
    );
  }

  private step(s: RouteStep) {
    const floorName = (id: string) => store.floor(id)?.name ?? '';
    const focus = (kind: 'block' | 'floor', id: string) => () => store.focus(kind, id);
    switch (s.kind) {
      case 'start':
        return this.lockedFrom
          ? stepItem('pin', 'from', 'Start here', `${s.label.replace(/^You are here · /, '')} · ${floorName(s.floorId)}`, focus('block', store.route!.fromId))
          : stepItem('pin', 'from', `Start at ${s.label}`, floorName(s.floorId), focus('block', store.route!.fromId));
      case 'walk':
        return stepItem('walk', 'walk', `Walk ${Math.round(s.distance)} m`, floorName(s.floorId), focus('floor', s.floorId));
      case 'connector':
        return stepItem(s.type === 'stairs' ? 'stairs' : 'escalator', 'conn',
          `Take ${s.label} ${s.up ? 'up' : 'down'} to ${floorName(s.toFloorId)}`,
          s.type === 'stairs' ? 'Stairs' : 'Escalator', focus('block', s.blockId));
      case 'arrive':
        return stepItem('flag', 'to', `Arrive at ${s.label}`, floorName(s.floorId), focus('block', store.route!.toId));
    }
  }
}

function stat(value: string, label: string) {
  return h('div', { class: 'stat' }, h('strong', { text: value }), h('span', { text: label }));
}

function stepItem(ic: Parameters<typeof icon>[0], kind: string, title: string, sub: string, onclick: () => void) {
  return h('li', {},
    h('button', { class: `route-step route-step--${kind}`, onclick, title: 'Show in scene' },
      h('span', { class: 'route-step__icon' }, icon(ic)),
      h('span', { class: 'route-step__text' }, h('strong', { text: title }), h('span', { class: 'muted', text: sub }))));
}
