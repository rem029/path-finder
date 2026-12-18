import { store } from '../core/store.ts';
import { h, icon } from './dom.ts';

/**
 * Floating floor list on the right of the scene: one row per floor (top floor first)
 * with an eye to show or hide it. Editors save the change; visitors only change their own view.
 */
export class FloorToggle {
  private host: HTMLElement;
  private editHost?: HTMLElement;
  private el: HTMLElement;
  private list: HTMLElement;
  /** Under the floors: "Show all" (and, for visitors, the labels control). */
  readonly foot: HTMLElement;
  private allBtn: HTMLButtonElement;

  constructor(host: HTMLElement, editHost?: HTMLElement) {
    this.host = host;
    this.editHost = editHost;
    this.list = h('div', { class: 'floor-toggle__floors' });
    this.allBtn = h('button', { class: 'floor-toggle__all' }) as HTMLButtonElement;
    this.foot = h('div', { class: 'floor-toggle__foot' }, this.allBtn);
    this.el = h('nav', { class: 'floor-toggle', 'aria-label': 'Floors' }, this.list, this.foot);
    host.append(this.el);
    store.on('map', () => this.render());
    store.on('activeFloor', () => this.render());
    store.on('mode', () => this.render());
    store.on('route', () => this.render());
    store.on('here', () => this.render());
    store.on('focusFloor', () => this.render());
    this.render();
  }

  private render() {
    const inMenu = !!this.editHost && store.mode === 'edit' && !store.readOnly;
    const parent = inMenu ? this.editHost! : this.host;
    if (this.el.parentElement !== parent) parent.append(this.el);
    this.el.classList.toggle('floor-toggle--menu', inMenu);
    // Visitors read floors left to right as a row, lowest first; the editor's list is top floor first.
    const floors = store.map ? (store.readOnly ? store.floorsInOrder() : store.floorsInOrder().slice().reverse()) : [];
    this.el.hidden = floors.length < 2;
    if (this.el.hidden) return;
    const editing = store.mode === 'edit';
    const routeFloors = new Set(store.route?.found ? store.route.points.map((p) => p.floorId) : []);
    const hereFloor = store.mode === 'play' && store.hereId ? store.block(store.hereId)?.floorId ?? null : null;
    const allShown = floors.every((f) => f.visible);
    this.list.replaceChildren(
      ...floors.map((f) => {
        const label = store.floorTitle(f.id);
        return h('div', {
          class: `floor-toggle__row${f.visible ? '' : ' is-hidden'}${(editing ? f.id === store.activeFloorId : f.id === store.focusFloorId && floors.filter((x) => x.visible).length > 1) ? ' is-active' : ''}${routeFloors.has(f.id) ? ' is-route' : ''}${f.id === hereFloor ? ' is-here' : ''}`,
        },
          h('button', {
            class: 'floor-toggle__name',
            title: editing ? `Edit ${label}` : f.id === store.focusFloorId ? `Show all floors equally` : `Focus on ${label}`,
            'aria-label': f.id === hereFloor ? `${label}, you are here` : undefined,
            'aria-pressed': editing ? undefined : String(f.id === store.focusFloorId),
            onclick: () => {
              // Play: tap a floor to bring it forward (others fade); tap it again to even them out.
              if (!editing) {
                const again = f.id === store.focusFloorId && f.visible;
                if (!f.visible) this.setVisible(f.id, true);
                store.setFocusFloor(again ? null : f.id);
                store.setActiveFloor(f.id);
                if (!again) store.focus('floor', f.id);
                return;
              }
              if (!f.visible) this.setVisible(f.id, true);
              // Visitors too: the chosen floor becomes the "current floor" for labels.
              store.setActiveFloor(f.id);
              store.focus('floor', f.id);
            },
          }, h('span', { class: 'floor-toggle__label', text: label }), f.id === hereFloor ? h('span', { class: 'floor-toggle__here', 'aria-hidden': 'true' }, icon('pin')) : null),
          h('button', {
            class: 'floor-toggle__eye', 'aria-pressed': String(f.visible),
            title: f.visible ? `Hide ${label}` : `Show ${label}`, 'aria-label': f.visible ? `Hide ${label}` : `Show ${label}`,
            onclick: () => this.setVisible(f.id, !f.visible),
          }, icon(f.visible ? 'eye' : 'eyeOff')));
      }));
    this.allBtn.textContent = allShown ? 'Route floors' : 'Show all';
    this.allBtn.hidden = allShown && (!routeFloors.size || routeFloors.size >= floors.length);
    this.allBtn.onclick = () => {
      const want = (id: string) => !allShown || !routeFloors.size || routeFloors.has(id);
      store.setFocusFloor(null);
      this.setMany(floors.map((f) => [f.id, want(f.id)]));
    };
    this.foot.hidden = this.allBtn.hidden && this.foot.childElementCount === 1;
    // Keep the active floor in view when the row scrolls sideways.
    const active = this.list.querySelector<HTMLElement>('.is-active');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    else this.list.scrollLeft = 0;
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
