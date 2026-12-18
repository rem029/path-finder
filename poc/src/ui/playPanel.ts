import { findRoute, type RouteStep } from '../core/pathfinder.ts';
import { buildingOf, floorElevation, toSite } from '../core/buildings.ts';
import { formatDistance, onSettings } from '../core/settings.ts';
import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';
import { hasDetails, isDestination, isStartPoint, logoSrc, safeUrl, visitorRole, type Block } from '../core/types.ts';

/** A block visitors can start a route from: a room, marker or screen they can see. */
const isStart = (b: Block | null | undefined) => !!b && isStartPoint(b.type) && visitorRole(b) !== 'none';
import { findBySlug, slugMap } from '../core/slug.ts';
import { sheetHead } from './inspector.ts';

const WALK_SPEED = 1.3; // m/s
/** Seconds per connector step; elevator includes waiting plus the ride; doorways add no extra time beyond walking. */
const LEVEL_SECONDS: Record<string, number> = { stairs: 20, escalator: 30, elevator: 45, doorway: 0 };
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
  /** Visitors: choosing where they are (searchable list; a tap on the map also picks). */
  private pickingFrom = false;
  private fromQuery = '';
  /** The start was filled in for the visitor (nearest entrance), not chosen by them. */
  private fromGuessed = false;
  /** A link named a place this map doesn't have. */
  private linkNote: string | null = null;
  private routeKey = '';
  /** Screen readers: announces the route result (the sheet itself re-renders). */
  private live = h('div', { class: 'sr-only', 'aria-live': 'polite', role: 'status' });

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
    if (!store.readOnly) onSettings(() => store.mode === 'play' && this.render());
    document.body.append(this.live);
  }

  /** Scene click: first click sets the start, second the destination, third starts over. */
  pick(id: string) {
    // Visitors: a tap shows what the place is; the card's buttons start directions.
    if (store.readOnly) {
      if (id === this.lockedFrom) return;
      if (this.pickingFrom) {
        if (isStart(store.block(id))) this.setFrom(id);
        return;
      }
      this.infoId = id;
      this.collapsed = false;
      this.bumpIdle();
      // No camera move: the visitor keeps the view they chose.
      this.renderVisitor();
      return;
    }
    if (this.lockedFrom) {
      // Screens: every tap picks the destination.
      if (id !== this.lockedFrom && isDestination(store.block(id))) {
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
    const raw = { from: this.fromId, to: this.toId };
    this.lockedFrom = resolve(this.lockedFrom);
    this.fromId = resolve(this.fromId);
    this.toId = resolve(this.toId);
    const missing = [raw.from && !this.fromId ? raw.from : null, raw.to && !this.toId ? raw.to : null].filter(Boolean);
    if (missing.length) this.linkNote = `This link names ${missing.map((m) => `“${m}”`).join(' and ')}, which isn’t on this map. Choose from the list instead.`;
    const isRoom = (id: string | null) => !!id && isDestination(store.block(id));
    // A screen link stays valid even if the screen itself is hidden from visitors.
    if (this.lockedFrom && !isStartPoint(store.block(this.lockedFrom)?.type ?? 'walkway')) this.lockedFrom = null;
    if (!this.fromId || !isStart(store.block(this.fromId))) this.fromId = this.lockedFrom;
    if (!isRoom(this.toId)) this.toId = null;
    if (this.toId && !this.fromId && !this.lockedFrom && store.readOnly) this.guessFrom();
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
    const key = `${this.fromId}>${this.toId}`;
    if (store.readOnly && key !== this.routeKey) {
      this.routeKey = key;
      // Phones: a new route drops the sheet to its peek row so the map shows the way (links too).
      if (route.found && window.matchMedia('(max-width: 760px)').matches) this.collapsed = true;
      const to = store.block(this.toId)?.label ?? 'your destination';
      this.live.textContent = route.found
        ? `Route to ${to}: ${Math.round(route.distance)} metres, about ${this.minutes(route)} minutes, ${route.steps.length} steps.`
        : `No route to ${to}.`;
    }
    store.setRoute(route);
  }

  /** Visitors with only a destination: start at the entrance nearest to it, which they can change.
   *  Site distance in cells; height weighs heavily so an entrance on the same level wins, as before. */
  private guessFrom() {
    const map = store.map;
    const to = this.toId ? store.block(this.toId) : null;
    const toFloor = to ? store.floor(to.floorId) : null;
    if (!to || !map || !toFloor) return;
    const toPt = toSite(map, toFloor, to.x + to.w / 2, to.y + to.h / 2);
    const toElev = floorElevation(map, toFloor);
    const entrances = map.blocks.filter((b) => isStart(b) && b.id !== to.id && /entrance|entry|gate/i.test(b.label));
    const cost = (b: Block) => {
      const floor = store.floor(b.floorId);
      if (!floor) return Infinity;
      const pt = toSite(map, floor, b.x + b.w / 2, b.y + b.h / 2);
      return Math.hypot(pt.x - toPt.x, pt.y - toPt.y) + Math.abs(floorElevation(map, floor) - toElev) * 100;
    };
    const best = entrances.sort((a, b) => cost(a) - cost(b))[0];
    if (!best) return;
    this.fromId = best.id;
    this.fromGuessed = true;
  }

  private setFrom(id: string | null) {
    this.fromId = id;
    this.fromGuessed = false;
    this.pickingFrom = false;
    this.fromQuery = '';
    if (this.toId === id) this.toId = null;
    this.compute();
    this.renderVisitor();
  }

  /**
   * Visitors: a route shows only the floors it uses (a trip on floor 1 hides floor 2).
   * Without a route: only the screen's floor, or the lowest floor that isn't "show only when needed".
   * The floating floor list can still override this by hand.
   */
  private syncFloors(route: ReturnType<typeof findRoute> | null) {
    if (!store.readOnly || !store.map) return;
    const here = this.lockedFrom ? store.block(this.lockedFrom)?.floorId : null;
    let shown: Set<string>;
    if (route?.found) {
      shown = new Set(route.points.map((p) => p.floorId));
    } else if (here) {
      shown = new Set([here]);
    } else if (store.buildings().length) {
      shown = new Set(store.floorsIn(null).map((f) => f.id));
      for (const b of store.buildings()) {
        const floors = store.floorsIn(b.id);
        const pick = floors.find((f) => !f.onDemand) ?? floors[0];
        if (pick) shown.add(pick.id);
      }
    } else {
      // No route: just one floor, like a mall directory: the lowest everyday floor.
      const home = store.sortedFloors().find((f) => !f.onDemand)?.id ?? store.sortedFloors()[0]?.id;
      shown = new Set(home ? [home] : []);
    }
    const changes = store.map.floors
      .map((f) => ({ f, want: shown.has(f.id) }))
      .filter(({ f, want }) => f.visible !== want);
    if (changes.length) store.update(() => changes.forEach(({ f, want }) => (f.visible = want)));
  }

  /** Rooms grouped by floor; the start list also offers on-site screens. */
  private roomSelect(value: string | null, placeholder: string, onChange: (id: string | null) => void, withScreens = false) {
    const floors = store.floorsInOrder().reverse();
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    const sel = h('select', { class: 'input' },
      h('option', { value: '', text: placeholder }),
      ...floors.map((f) => {
        const blocks = store.blocksOn(f.id);
        const rooms = blocks.filter((b) => isDestination(b)).sort(byLabel);
        const screens = withScreens ? blocks.filter((b) => b.type === 'kiosk').sort(byLabel) : [];
        return rooms.length || screens.length
          ? h('optgroup', { label: store.floorTitle(f.id) },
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
          h('span', { class: 'muted', text: `${here.label.replace(/^You are here · /, '')} · ${store.floorTitle(here.floorId)}` })))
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
      sheetHead(store.readOnly ? 'Find your way' : 'Wayfinding', route?.found ? `${this.dist(route.distance)} · ${route.floorChanges} floor change${route.floorChanges === 1 ? '' : 's'}` : store.readOnly ? 'Where do you want to go?' : 'Pick a start and destination'),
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
    return (store.map?.blocks ?? []).filter((b) => isDestination(b));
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
      : dest && !this.fromId ? 'Tell us where you are to see the route'
      : `${this.places().length} places${hasCats ? ` in ${this.categories().length} categories` : ''}`;

    // Browsing: the heading is the search field itself, like a maps app.
    const browsing = !dest && !this.infoId && !this.pickingFrom;
    const head = h('div', { class: `where__head${browsing ? ' where__head--search' : ''}` },
      h('button', {
        class: 'where__grab', 'aria-expanded': String(!this.collapsed), 'aria-label': this.collapsed ? 'Show panel' : 'Hide panel',
        onclick: () => { this.collapsed = !this.collapsed; this.renderVisitor(); },
      }, h('span', { class: 'where__handle' })),
      browsing
        ? this.searchBox()
        : h('div', { class: 'where__title', onclick: () => this.collapsed && (this.collapsed = false, this.renderVisitor()) },
          dest ? h('span', { class: 'where__dot', style: `--c:${this.colorOf(dest)}` }) : icon('search'),
          h('div', {}, h('h2', { class: 'where__name', text: title }), h('span', { class: 'muted', text: sub }))),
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
          h('span', { class: 'muted', text: ` · ${here.label.replace(/^You are here · /, '')}, ${store.floorTitle(here.floorId)}` })))
      : dest || this.fromId ? this.fromRow(!!dest) : null;
    const note = this.linkNote
      ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: this.linkNote }),
        h('button', { class: 'btn btn--icon btn--ghost', 'aria-label': 'Dismiss', onclick: () => { this.linkNote = null; this.renderVisitor(); } }, icon('x')))
      : null;

    if (this.pickingFrom && !here) return this.el.replaceChildren(head, h('div', { class: 'where__body' }, this.fromPicker()));
    const info = this.infoId ? store.block(this.infoId) : null;
    if (info) return this.renderInfo(info);
    const body = dest ? this.visitorRoute() : this.browse(hasCats);
    const foot = browsing ? h('div', { class: 'where__foot', text: sub }) : null;
    this.el.replaceChildren(head, h('div', { class: 'where__body' }, note, start, body), ...(foot ? [foot] : []));
  }

  /** "From" line: where the route starts, with a button to change it. */
  private fromRow(needed: boolean) {
    const from = this.fromId ? store.block(this.fromId) : null;
    const open = () => { this.pickingFrom = true; this.collapsed = false; this.renderVisitor(); };
    if (!from) {
      return h('button', { class: `where__from${needed ? ' is-needed' : ''}`, onclick: open },
        h('span', { class: 'route-field__dot route-field__dot--from' }),
        h('span', { class: 'where__from-text' }, h('strong', { text: needed ? 'Where are you now?' : 'Starting point' }),
          h('span', { class: 'muted', text: needed ? 'Choose a place near you to see the route' : 'Optional: set it now or after choosing a place' })),
        icon('chevron'));
    }
    return h('button', { class: 'where__from is-set', onclick: open, 'aria-label': `Starting from ${from.label}. Change` },
      h('span', { class: 'route-field__dot route-field__dot--from' }),
      h('span', { class: 'where__from-text' },
        h('span', { class: 'muted', text: this.fromGuessed ? 'From the nearest entrance' : 'From' }),
        h('strong', { text: `${from.label} · ${store.floorTitle(from.floorId)}` })),
      h('span', { class: 'where__from-change', text: 'Change' }));
  }

  /** Searchable list of starting points: entrances and info screens first, then every place by floor. */
  private fromPicker() {
    // Screens are infrastructure ("Screen 2-1"); visitors describe where they are by places.
    const starts = (store.map?.blocks ?? []).filter((b) => isDestination(b) && b.id !== this.toId);
    const quick = starts.filter((b) => /entrance|entry|gate|info|reception|lobby/i.test(b.label));
    const search = h('input', {
      class: 'input where__search', type: 'search', placeholder: 'Search where you are', value: this.fromQuery,
      'aria-label': 'Search where you are', enterkeyhint: 'search',
    }) as HTMLInputElement;
    const list = h('div', { class: 'where__list' });
    const item = (b: Block) => h('button', { class: `place${b.id === this.fromId ? ' is-start' : ''}`, onclick: () => this.setFrom(b.id) },
      h('span', { class: 'place__swatch', style: `--c:${this.colorOf(b)}` }),
      h('span', { class: 'place__text' }, h('strong', { text: b.label || 'Place' }), h('span', { class: 'muted', text: store.floorTitle(b.floorId) })));
    const section = (title: string, items: Block[]) => items.length
      ? h('section', { class: 'where__section' }, h('h3', { class: 'where__section-title' }, h('span', { text: title }), h('span', { class: 'muted', text: String(items.length) })),
        h('div', { class: 'where__places' }, ...items.map(item)))
      : null;
    const draw = () => {
      const q = this.fromQuery.trim().toLowerCase();
      const byLabel = (a: Block, b: Block) => a.label.localeCompare(b.label);
      const match = (b: Block) => !q || b.label.toLowerCase().includes(q) || store.floorTitle(b.floorId).toLowerCase().includes(q);
      const floors = store.floorsInOrder();
      const parts = [
        !q ? section('Entrances and info points', quick.sort(byLabel)) : null,
        ...floors.map((f) => section(store.floorTitle(f.id), starts.filter((b) => b.floorId === f.id && match(b) && (q || !quick.includes(b))).sort(byLabel))),
      ].filter(Boolean) as HTMLElement[];
      list.replaceChildren(...(parts.length ? parts : [h('p', { class: 'empty-note', text: `No places match “${this.fromQuery.trim()}”.` })]));
    };
    search.addEventListener('input', () => { this.fromQuery = search.value; draw(); });
    draw();
    queueMicrotask(() => window.matchMedia('(pointer: fine)').matches && search.focus());
    return h('div', { class: 'where__browse' },
      h('div', { class: 'where__picker-head' },
        h('h3', { class: 'where__picker-title', text: 'Where are you now?' }),
        h('button', { class: 'btn btn--sm', onclick: () => { this.pickingFrom = false; this.fromQuery = ''; this.renderVisitor(); } }, 'Cancel')),
      h('p', { class: 'where__picker-hint muted' }, icon('pin', 'icon icon--sm'), 'Search, pick from the list, or tap where you are on the map.'),
      search, list);
  }

  /** The panel's heading while browsing: a search field. */
  private searchBox() {
    const search = h('input', {
      class: 'where__search-input', type: 'search', placeholder: 'Where to?', value: this.query,
      'aria-label': 'Where to? Search places', enterkeyhint: 'search', autocomplete: 'off',
    }) as HTMLInputElement;
    search.addEventListener('input', () => { this.query = search.value; this.renderList(); });
    search.addEventListener('focus', () => this.collapsed && (this.collapsed = false, this.el.classList.remove('is-collapsed')));
    return h('label', { class: 'where__searchbox' }, icon('search'), search);
  }

  private browse(hasCats: boolean) {
    const modes = [...(hasCats ? ['category'] as const : []), 'floor', ...(this.places().some((p) => p.brand) ? ['brand'] as const : [])] as const;
    const groupToggle = modes.length > 1
      ? h('div', { class: 'seg where__group', role: 'group', 'aria-label': 'Group by' },
        ...modes.map((g) => h('button', {
          class: `seg__btn${this.groupBy === g ? ' is-active' : ''}`, type: 'button', text: { category: 'Category', floor: 'Floor', brand: 'Brand' }[g],
          onclick: () => { this.groupBy = g; this.filter = null; this.renderVisitor(); },
        })))
      : null;
    const chips = h('div', { class: 'where__chips', role: 'group', 'aria-label': 'Filter places' },
      ...[{ id: null as string | null, name: 'All', color: '' }, ...this.groups().map((g) => ({ id: g.id, name: g.name, color: g.color }))]
        .map((g) => h('button', {
          class: `chip${this.filter === g.id ? ' is-active' : ''}`, 'aria-pressed': String(this.filter === g.id),
          onclick: () => { this.filter = g.id; this.renderVisitor(); },
        }, g.color ? h('span', { class: 'where__dot', style: `--c:${g.color}` }) : null, g.name)));
    this.listEl = h('div', { class: 'where__list' });
    this.renderList();
    return h('div', { class: 'where__browse' },
      h('div', { class: 'where__filters' }, groupToggle, chips), this.listEl);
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
      return store.floorsInOrder().map((f) => ({ id: f.id, name: store.floorTitle(f.id), color: '', items: places.filter((p) => p.floorId === f.id) }))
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
    const floorName = (id: string) => store.floorTitle(id);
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
    if (!this.fromId && !this.lockedFrom) this.guessFrom();
    this.compute();
    this.renderVisitor();
  }

  private clearDest() {
    this.toId = null;
    if (this.fromGuessed) { this.fromId = null; this.fromGuessed = false; }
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
    const found = !!route?.found;
    return h('div', { class: 'where__route' },
      route && !route.found ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: route.reason ?? 'No route found.' })) : null,
      found ? h('ol', { class: 'route-steps', 'aria-label': 'Directions' }, ...route!.steps.map((s) => this.step(s))) : null,
      h('div', { class: 'where__route-foot' }, avoid,
        h('button', { class: 'btn btn--sm', onclick: () => this.clearDest() }, icon('search'), 'Other destination')),
      // While routing, directions come first; the place's details follow without the photo gallery.
      this.placeCard(store.block(this.toId!), { photos: !found }));
  }

  /** Destination details: image, brand, category, floor and description. */
  /** Info card for a place tapped on the map, with "Directions to here" and "Start from here". */
  private renderInfo(b: Block) {
    this.el.classList.toggle('is-collapsed', this.collapsed);
    const cat = this.categories().find((c) => c.id === b.categoryId);
    const floorName = store.floorTitle(b.floorId);
    const close = () => { this.infoId = null; this.renderVisitor(); };
    const isHere = b.id === this.fromId;
    const directions = !isDestination(b) ? null : h('button', {
      class: 'btn btn--primary btn--lg', disabled: isHere,
      onclick: () => { this.infoId = null; this.chooseDest(b.id); },
    }, icon('flag'), isHere ? 'You are here' : 'Directions to here');
    const startHere = this.lockedFrom || !isStart(b) ? null : h('button', {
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
      this.placeCard(b, { title: false }),
      h('div', { class: 'info-actions', hidden: !directions && !startHere }, directions, startHere),
      store.route?.found && this.toId && this.toId !== b.id
        ? h('button', { class: 'linklike info-back', onclick: close }, `Back to the route to ${store.block(this.toId)?.label ?? 'your destination'}`)
        : null));
  }

  private placeCard(b: Block | null, opts: { title?: boolean; photos?: boolean } = {}) {
    const { title = true } = opts;
    if (!b || !hasDetails(b)) return null;
    const logo = logoSrc(b);
    const photos = opts.photos === false ? [] : b.photos ?? [];
    const brand = b.brand && b.brand !== b.label ? b.brand : '';
    const cat = this.categories().find((c) => c.id === b.categoryId);
    // Without a title the header above already names the place, its category and floor.
    const meta = (title ? [brand, cat?.name ?? '', store.floorTitle(b.floorId)] : [brand]).filter(Boolean).join(' · ');
    const card = logo || b.description || meta || title
      ? h('div', { class: `place-card${title ? '' : ' place-card--bare'}` },
        logo ? h('img', { class: 'place-card__img', src: logo, alt: '' }) : null,
        h('div', { class: 'place-card__text' },
          title ? h('strong', { text: b.label }) : null,
          meta ? h('span', { class: 'muted', text: meta }) : null,
          b.description ? h('p', { text: b.description }) : null))
      : null;
    const gallery = photos.length
      ? h('div', { class: 'photo-strip', role: 'list', 'aria-label': `Photos of ${b.label}` },
        ...photos.map((p, i) => h('figure', { class: 'photo-strip__item', role: 'listitem' },
          h('img', { src: p.src, alt: `${b.label}, photo ${i + 1}`, loading: 'lazy' }),
          p.credit ? h('figcaption', { text: p.credit }) : null)))
      : null;
    const notice = b.notice || (b.closed ? 'Closed' : '');
    const rows = (b.info ?? []).filter((r) => r.label || r.value);
    const url = safeUrl(b.url);
    return h('div', { class: 'place-media' },
      notice ? h('div', { class: 'card-notice', role: 'note' }, icon('alert'), h('span', { text: notice })) : null,
      gallery,
      card,
      rows.length ? h('dl', { class: 'card-info' }, ...rows.flatMap((r) => [h('dt', { text: r.label }), h('dd', { text: r.value })])) : null,
      url ? h('a', { class: 'card-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), new URL(url).hostname.replace(/^www\./, '')) : null);
  }

  private colorOf(b: Block) {
    return this.categories().find((c) => c.id === b.categoryId)?.color ?? b.color;
  }

  private minutes(route: NonNullable<typeof store.route>) {
    const seconds = route.distance / WALK_SPEED + route.steps.reduce((s, st) => s + (st.kind === 'connector' ? LEVEL_SECONDS[st.type] ?? 20 : 0), 0);
    return Math.max(1, Math.round(seconds / 60));
  }

  private dist(metres: number) {
    return store.readOnly ? `${Math.round(metres)} m` : formatDistance(metres);
  }

  private result() {
    const route = store.route!;
    const seconds = route.distance / WALK_SPEED + route.steps.reduce((s, st) => s + (st.kind === 'connector' ? LEVEL_SECONDS[st.type] ?? 20 : 0), 0);
    const minutes = Math.max(1, Math.round(seconds / 60));
    return h('div', { class: 'route-result' },
      h('div', { class: 'route-summary' },
        stat(this.dist(route.distance), 'distance'),
        stat(`~${minutes} min`, 'walking'),
        stat(String(route.floorChanges), route.floorChanges === 1 ? 'floor change' : 'floor changes')),
      h('ol', { class: 'route-steps' }, ...route.steps.map((s) => this.step(s))),
    );
  }

  private step(s: RouteStep) {
    const floorName = (id: string) => store.floorTitle(id);
    const focus = (kind: 'block' | 'floor', id: string) => () => store.focus(kind, id);
    switch (s.kind) {
      case 'start':
        return this.lockedFrom
          ? stepItem('pin', 'from', 'Start here', `${s.label.replace(/^You are here · /, '')} · ${floorName(s.floorId)}`, focus('block', store.route!.fromId))
          : stepItem('pin', 'from', `Start at ${s.label}`, floorName(s.floorId), focus('block', store.route!.fromId));
      case 'walk':
        return s.along
          ? stepItem('walk', 'walk', `Walk ${this.dist(s.distance)} along ${s.along.label}`, floorName(s.floorId), focus('block', s.along.blockId))
          : stepItem('walk', 'walk', `Walk ${this.dist(s.distance)}`, floorName(s.floorId), focus('floor', s.floorId));
      case 'connector':
        if (s.type === 'doorway') {
          const map = store.map;
          const fromFloor = store.floor(s.fromFloorId);
          const toFloor = store.floor(s.toFloorId);
          const fromB = map && fromFloor ? buildingOf(map, fromFloor) : undefined;
          const toB = map && toFloor ? buildingOf(map, toFloor) : undefined;
          let text: string;
          if (!toB && fromB) text = `Leave by ${s.label}`;
          else if (toB && !fromB) text = `Enter ${toB.name} by ${s.label}`;
          else if (toB && fromB && toB.id !== fromB.id) text = `Cross ${s.label} to ${toB.name}`;
          else text = `Go through ${s.label}`;
          return stepItem('door', 'conn', text, floorName(s.toFloorId), focus('block', s.blockId), s.notice);
        }
        if (s.type === 'elevator') {
          return stepItem('elevator', 'conn', `Take ${s.label} to ${floorName(s.toFloorId)}`, 'Elevator', focus('block', s.blockId), s.notice);
        }
        return stepItem(s.type === 'stairs' ? 'stairs' : 'escalator', 'conn',
          // Labels like "Atrium escalator (up)" already say the direction.
          /\b(up|down)\b/i.test(s.label) ? `Take ${s.label} to ${floorName(s.toFloorId)}` : `Take ${s.label} ${s.up ? 'up' : 'down'} to ${floorName(s.toFloorId)}`,
          s.type === 'stairs' ? 'Stairs' : 'Escalator', focus('block', s.blockId), s.notice);
      case 'arrive':
        return stepItem('flag', 'to', `Arrive at ${s.label}`, floorName(s.floorId), focus('block', store.route!.toId));
    }
  }
}

function stat(value: string, label: string) {
  return h('div', { class: 'stat' }, h('strong', { text: value }), h('span', { text: label }));
}

function stepItem(ic: Parameters<typeof icon>[0], kind: string, title: string, sub: string, onclick: () => void, notice?: string) {
  return h('li', {},
    h('button', { class: `route-step route-step--${kind}`, onclick, title: 'Show on the map' },
      h('span', { class: 'route-step__icon' }, icon(ic)),
      h('span', { class: 'route-step__text' }, h('strong', { text: title }), h('span', { class: 'muted', text: sub }),
        notice ? h('span', { class: 'route-step__notice' }, icon('alert'), notice) : null)));
}
