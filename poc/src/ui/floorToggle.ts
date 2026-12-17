import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';

/**
 * Floating floor list on the right of the scene: one row per floor (top floor first)
 * with an eye to show or hide it. Editors save the change; visitors only change their own view.
 */
export class FloorToggle {
  private el: HTMLElement;

  constructor(host: HTMLElement) {
    this.el = h('nav', { class: 'floor-toggle', 'aria-label': 'Floors' });
    host.append(this.el);
    store.on('map', () => this.render());
    store.on('activeFloor', () => this.render());
    store.on('mode', () => this.render());
    store.on('route', () => this.render());
    store.on('here', () => this.render());
    this.render();
  }

  private render() {
    const floors = store.map ? store.sortedFloors().slice().reverse() : [];
    this.el.hidden = floors.length < 2;
    if (this.el.hidden) return;
    const editing = store.mode === 'edit';
    const routeFloors = new Set(store.route?.found ? store.route.points.map((p) => p.floorId) : []);
    const hereFloor = store.mode === 'play' && store.hereId ? store.block(store.hereId)?.floorId ?? null : null;
    const allShown = floors.every((f) => f.visible);
    this.el.replaceChildren(
      ...floors.map((f) => h('div', {
        class: `floor-toggle__row${f.visible ? '' : ' is-hidden'}${f.id === store.activeFloorId && (editing || floors.filter((x) => x.visible).length > 1) ? ' is-active' : ''}${routeFloors.has(f.id) ? ' is-route' : ''}${f.id === hereFloor ? ' is-here' : ''}`,
      },
        h('button', {
          class: 'floor-toggle__name', title: editing ? `Edit ${f.name}` : f.id === hereFloor ? `You are on ${f.name}` : `Show ${f.name}`,
          'aria-label': f.id === hereFloor ? `${f.name}, you are here` : undefined,
          onclick: () => {
            if (!f.visible) this.setVisible(f.id, true);
            // Visitors too: the chosen floor becomes the "current floor" for labels.
            store.setActiveFloor(f.id);
            store.focus('floor', f.id);
          },
        }, h('span', { class: 'floor-toggle__label', text: f.name }), f.id === hereFloor ? h('span', { class: 'floor-toggle__here', 'aria-hidden': 'true' }, icon('pin')) : null),
        h('button', {
          class: 'floor-toggle__eye', 'aria-pressed': String(f.visible),
          title: f.visible ? `Hide ${f.name}` : `Show ${f.name}`, 'aria-label': f.visible ? `Hide ${f.name}` : `Show ${f.name}`,
          onclick: () => this.setVisible(f.id, !f.visible),
        }, icon(f.visible ? 'eye' : 'eyeOff')))),
      h('button', {
        class: 'floor-toggle__all', text: allShown ? 'Route floors' : 'Show all',
        hidden: allShown && (!routeFloors.size || routeFloors.size >= floors.length),
        onclick: () => {
          const want = (id: string) => !allShown || !routeFloors.size || routeFloors.has(id);
          this.setMany(floors.map((f) => [f.id, want(f.id)]));
        },
      }),
    );
  }

  private setVisible(id: string, visible: boolean) {
    this.setMany([[id, visible]]);
  }

  private setMany(changes: [string, boolean][]) {
    const todo = changes.filter(([id, v]) => store.floor(id)?.visible !== v);
    if (!todo.length) return;
    // Editors: saved with the map (undoable). Visitors: read-only store, so this stays on their screen.
    store.update((m) => todo.forEach(([id, v]) => (m.floors.find((f) => f.id === id)!.visible = v)));
  }
}
