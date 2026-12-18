import { store } from '../core/store.ts';
import type { Floor } from '../core/types.ts';
import { h, icon } from './dom.ts';

/** Ground floor of a group (sorted bottom → top): level 0 if present, else closest to 0. */
function groundFloor(floors: Floor[]): Floor {
  let best = floors[0];
  for (const f of floors) {
    const d = Math.abs(f.level);
    const bestD = Math.abs(best.level);
    if (d < bestD || (d === bestD && f.level > best.level)) best = f;
  }
  return best;
}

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
    const visibleCount = floors.filter((x) => x.visible).length;
    const focusedStep = inMenu && this.el.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.step
      : undefined;

    const renderRow = (f: Floor, shortLabel: boolean) => {
      const fullLabel = store.floorTitle(f.id);
      const label = shortLabel ? f.name : fullLabel;
      return h('div', {
        class: `floor-toggle__row${f.visible ? '' : ' is-hidden'}${(editing ? f.id === store.activeFloorId : f.id === store.focusFloorId && visibleCount > 1) ? ' is-active' : ''}${routeFloors.has(f.id) ? ' is-route' : ''}${f.id === hereFloor ? ' is-here' : ''}`,
      },
        h('button', {
          class: 'floor-toggle__name',
          title: editing ? `Edit ${fullLabel}` : f.id === store.focusFloorId ? `Show all floors equally` : `Focus on ${fullLabel}`,
          'aria-label': f.id === hereFloor ? `${fullLabel}, you are here` : undefined,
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
            this.activateEditFloor(f);
          },
        }, h('span', { class: 'floor-toggle__label', text: label }), f.id === hereFloor ? h('span', { class: 'floor-toggle__here', 'aria-hidden': 'true' }, icon('pin')) : null),
        h('button', {
          class: 'floor-toggle__eye', 'aria-pressed': String(f.visible),
          title: f.visible ? `Hide ${fullLabel}` : `Show ${fullLabel}`, 'aria-label': f.visible ? `Hide ${fullLabel}` : `Show ${fullLabel}`,
          onclick: () => this.setVisible(f.id, !f.visible),
        }, icon(f.visible ? 'eye' : 'eyeOff')));
    };

    if (inMenu) {
      const groups: { key: string; name: string; ic: 'layers' | 'building'; floors: Floor[] }[] = [];
      const siteFloors = store.floorsIn(null);
      if (siteFloors.length) groups.push({ key: 'site', name: 'Site', ic: 'layers', floors: siteFloors });
      for (const b of store.buildings()) {
        const bf = store.floorsIn(b.id);
        if (bf.length) groups.push({ key: `b:${b.id}`, name: b.name, ic: 'building', floors: bf });
      }
      const items: HTMLElement[] = [];
      for (const g of groups) {
        const activeIdx = g.floors.findIndex((f) => f.id === store.activeFloorId);
        const isCurrent = activeIdx !== -1;
        const canStep = g.floors.length > 1;
        items.push(
          h('div', { class: `floor-toggle__group${isCurrent ? ' is-current' : ''}` },
            icon(g.ic),
            h('span', { class: 'floor-toggle__group-name', text: g.name }),
            canStep && h('button', {
              class: 'floor-toggle__step', type: 'button',
              title: 'Floor below', 'aria-label': `${g.name}: floor below`,
              dataset: { step: `${g.key}:down` },
              disabled: isCurrent && activeIdx === 0,
              onclick: () => this.stepGroup(g.floors, -1),
            }, icon('down')),
            canStep && h('button', {
              class: 'floor-toggle__step', type: 'button',
              title: 'Floor above', 'aria-label': `${g.name}: floor above`,
              dataset: { step: `${g.key}:up` },
              disabled: isCurrent && activeIdx === g.floors.length - 1,
              onclick: () => this.stepGroup(g.floors, 1),
            }, icon('up'))),
          ...g.floors.slice().reverse().map((f) => renderRow(f, true)),
        );
      }
      this.list.replaceChildren(...items);
    } else {
      this.list.replaceChildren(...floors.map((f) => renderRow(f, false)));
    }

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
    if (focusedStep) {
      const btn = this.list.querySelector<HTMLButtonElement>(`button[data-step="${CSS.escape(focusedStep)}"]`);
      if (btn && !btn.disabled) btn.focus();
    }
  }

  private activateEditFloor(f: Floor, select = false) {
    if (!f.visible) this.setVisible(f.id, true);
    if (select) store.select({ kind: 'floor', id: f.id });
    else store.setActiveFloor(f.id);
    store.focus('floor', f.id);
  }

  private stepGroup(floors: Floor[], dir: -1 | 1) {
    const idx = floors.findIndex((f) => f.id === store.activeFloorId);
    const target = idx === -1 ? groundFloor(floors) : floors[idx + dir];
    if (!target) return;
    if (this.editHost) this.editHost.dataset.keepOpen = '1';
    try {
      this.activateEditFloor(target, true);
    } finally {
      if (this.editHost) delete this.editHost.dataset.keepOpen;
    }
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
