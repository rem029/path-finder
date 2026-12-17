import { findRoute, type RouteStep } from '../core/pathfinder.ts';
import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';

const WALK_SPEED = 1.3; // m/s
const LEVEL_SECONDS: Record<string, number> = { stairs: 20, escalator: 30 };

/** Right panel in play mode: pick two rooms and show the route with step-by-step directions. */
export class PlayPanel {
  private el: HTMLElement;
  fromId: string | null = null;
  toId: string | null = null;
  avoidStairs = false;

  constructor(el: HTMLElement) {
    this.el = el;
    store.on('mode', (m) => {
      if (m === 'play') this.render();
    });
    store.on('route', () => store.mode === 'play' && this.render());
  }

  /** Scene click: first click sets the start, second the destination, third starts over. */
  pick(id: string) {
    if (!this.fromId || (this.fromId && this.toId)) {
      this.fromId = id;
      this.toId = null;
      store.setRoute(null);
      this.render();
    } else if (id !== this.fromId) {
      this.toId = id;
      this.compute();
    }
  }

  private compute() {
    if (!store.map || !this.fromId || !this.toId) {
      store.setRoute(null);
      return this.render();
    }
    store.setRoute(findRoute(store.map, this.fromId, this.toId, { avoidStairs: this.avoidStairs }));
  }

  private roomSelect(value: string | null, placeholder: string, onChange: (id: string | null) => void) {
    const floors = store.sortedFloors().reverse();
    const sel = h('select', { class: 'input' },
      h('option', { value: '', text: placeholder }),
      ...floors.map((f) => {
        const rooms = store.blocksOn(f.id).filter((b) => b.type === 'room').sort((a, b) => a.label.localeCompare(b.label));
        return rooms.length
          ? h('optgroup', { label: f.name }, ...rooms.map((r) => h('option', { value: r.id, text: r.label || 'Room' })))
          : null;
      }),
    ) as HTMLSelectElement;
    sel.value = value ?? '';
    sel.addEventListener('change', () => onChange(sel.value || null));
    return sel;
  }

  render() {
    if (store.mode !== 'play') return;
    const route = store.route;
    const from = h('div', { class: 'route-field' },
      h('span', { class: 'route-field__dot route-field__dot--from' }),
      h('label', { class: 'route-field__label', text: 'From' }),
      this.roomSelect(this.fromId, 'Choose a start…', (id) => { this.fromId = id; this.compute(); }));
    const to = h('div', { class: 'route-field' },
      h('span', { class: 'route-field__dot route-field__dot--to' }),
      h('label', { class: 'route-field__label', text: 'To' }),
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
      h('div', { class: 'panel__head' }, h('h2', { class: 'panel__title', text: 'Wayfinding' })),
      h('div', { class: 'panel__body' },
        h('div', { class: 'route-picker' }, from, to, swap),
        avoid,
        !route ? h('p', { class: 'empty-note', text: this.fromId ? 'Now pick a destination, in the list or by clicking a room.' : 'Pick two rooms in the lists, or click them in the scene.' }) : null,
        route && !route.found ? h('div', { class: 'callout callout--warn' }, icon('alert'), h('p', { text: route.reason ?? 'No route found.' })) : null,
        route?.found ? this.result() : null,
      ),
    );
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
        return stepItem('pin', 'from', `Start at ${s.label}`, floorName(s.floorId), focus('block', store.route!.fromId));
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
