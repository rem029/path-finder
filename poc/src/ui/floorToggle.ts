import { buildingLayout } from '../core/buildings.ts';
import { store } from '../core/store.ts';
import type { Building, Floor } from '../core/types.ts';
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
  private pop: HTMLElement;
  private openId: string | null = null;
  /** Under the floors: "Show all" (and, for visitors, the labels control). */
  readonly foot: HTMLElement;
  private allBtn: HTMLButtonElement;

  constructor(host: HTMLElement, editHost?: HTMLElement) {
    this.host = host;
    this.editHost = editHost;
    this.list = h('div', { class: 'floor-toggle__floors' });
    this.pop = h('div', { class: 'floor-toggle__pop', role: 'group', hidden: true });
    this.allBtn = h('button', { class: 'floor-toggle__all' }) as HTMLButtonElement;
    this.foot = h('div', { class: 'floor-toggle__foot' }, this.allBtn);
    this.el = h('nav', { class: 'floor-toggle', 'aria-label': 'Floors' }, this.list, this.foot, this.pop);
    host.append(this.el);
    window.addEventListener('resize', () => { if (this.openId) this.positionPop(); });
    this.list.addEventListener('scroll', () => { if (this.openId) this.positionPop(); }, { passive: true });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.openId) {
        e.preventDefault();
        e.stopPropagation();
        this.closePop(true);
      }
    }, true);
    document.addEventListener('pointerdown', (e) => {
      if (this.openId && !this.el.contains(e.target as Node)) this.closePop();
    }, true);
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
    // Row (play / visitor): lowest floor first left to right; edit menu: top floor first.
    const floors = store.map ? (store.readOnly || store.mode === 'play' ? store.floorsInOrder() : store.floorsInOrder().slice().reverse()) : [];
    this.el.hidden = floors.length < 2;
    if (this.el.hidden) {
      this.openId = null;
      this.pop.hidden = true;
      return;
    }
    const editing = store.mode === 'edit';
    const routeFloors = new Set(store.route?.found ? store.route.points.map((p) => p.floorId) : []);
    const hereFloor = store.mode === 'play' && store.hereId ? store.block(store.hereId)?.floorId ?? null : null;
    const allShown = floors.every((f) => f.visible);
    const visibleCount = floors.filter((x) => x.visible).length;
    const focusedStep = inMenu && this.el.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.step
      : undefined;

    const renderRow = (f: Floor, shortLabel: boolean, labelOverride?: string, onPick?: () => void) => {
      const fullLabel = store.floorTitle(f.id);
      const label = labelOverride ?? (shortLabel ? f.name : fullLabel);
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
              onPick?.();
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

    let wasOpen = false;
    if (inMenu) {
      this.openId = null;
      this.pop.hidden = true;
      delete this.pop.dataset.group;
      const map = store.map!;
      const buildings = store.buildings();
      const siteFloors = store.floorsIn(null);
      const groupHeader = (key: string, name: string, ic: 'layers' | 'building', gFloors: Floor[]) => {
        const activeIdx = gFloors.findIndex((f) => f.id === store.activeFloorId);
        const isCurrent = activeIdx !== -1;
        const canStep = gFloors.length > 1;
        return h('div', { class: `floor-toggle__group${isCurrent ? ' is-current' : ''}` },
          icon(ic),
          h('span', { class: 'floor-toggle__group-name', text: name }),
          canStep && h('button', {
            class: 'floor-toggle__step', type: 'button',
            title: 'Floor below', 'aria-label': `${name}: floor below`,
            dataset: { step: `${key}:down` },
            disabled: isCurrent && activeIdx === 0,
            onclick: () => this.stepGroup(gFloors, -1),
          }, icon('down')),
          canStep && h('button', {
            class: 'floor-toggle__step', type: 'button',
            title: 'Floor above', 'aria-label': `${name}: floor above`,
            dataset: { step: `${key}:up` },
            disabled: isCurrent && activeIdx === gFloors.length - 1,
            onclick: () => this.stepGroup(gFloors, 1),
          }, icon('up')));
      };
      const groupEl = (key: string, name: string, ic: 'layers' | 'building', gFloors: Floor[]): HTMLElement[] => [
        groupHeader(key, name, ic, gFloors),
        ...gFloors.slice().reverse().map((f) => renderRow(f, true)),
      ];
      const items: HTMLElement[] = [];
      if (siteFloors.length) {
        items.push(groupHeader('site', 'Layout', 'layers', siteFloors));
        for (const f of siteFloors.slice().reverse()) {
          items.push(renderRow(f, true));
          for (const b of buildings) {
            if (buildingLayout(map, b)?.id !== f.id) continue;
            const bf = store.floorsIn(b.id);
            if (bf.length) {
              items.push(h('div', { class: 'floor-toggle__nested' }, ...groupEl(`b:${b.id}`, b.name, 'building', bf)));
            }
          }
        }
      }
      for (const b of buildings) {
        if (buildingLayout(map, b)) continue;
        const bf = store.floorsIn(b.id);
        if (bf.length) items.push(...groupEl(`b:${b.id}`, b.name, 'building', bf));
      }
      this.list.replaceChildren(...items);
    } else {
      const map = store.map!;
      const buildings = store.buildings();
      const siteFloors = store.floorsIn(null);
      if (this.openId) {
        const b = buildings.find((x) => x.id === this.openId);
        if (!b || store.floorsIn(b.id).length < 2) this.openId = null;
      }
      const currentId = visibleCount > 1 ? store.focusFloorId : null;
      const seen = new Set<string>();
      const items: HTMLElement[] = [];

      const renderGroup = (b: Building, bf: Floor[]) => {
        const currentFloor = bf.find((f) => f.id === currentId);
        const label = currentFloor ? `${b.name} · ${currentFloor.name}` : b.name;
        const isActive = visibleCount > 1 && bf.some((f) => f.id === store.focusFloorId);
        const isRoute = bf.some((f) => routeFloors.has(f.id));
        const isHere = hereFloor !== null && bf.some((f) => f.id === hereFloor);
        const isOpen = this.openId === b.id;
        return h('div', {
          class: `floor-toggle__row floor-toggle__row--group${isActive ? ' is-active' : ''}${isRoute ? ' is-route' : ''}${isHere ? ' is-here' : ''}`,
        },
          h('button', {
            type: 'button',
            class: 'floor-toggle__name',
            title: `Floors of ${b.name}`,
            'aria-haspopup': 'true',
            'aria-expanded': String(isOpen),
            dataset: { group: b.id },
            onclick: () => {
              this.openId = this.openId === b.id ? null : b.id;
              this.render();
              if (this.openId) this.list.querySelector(`button[data-group="${CSS.escape(b.id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              this.positionPop();
            },
          },
            h('span', { class: 'floor-toggle__label', text: label }),
            isHere ? h('span', { class: 'floor-toggle__here', 'aria-hidden': 'true' }, icon('pin')) : null,
            h('span', { class: 'floor-toggle__caret', 'aria-hidden': 'true' }, icon('up'))));
      };

      const pushBuilding = (b: Building) => {
        const bf = store.floorsIn(b.id);
        if (!bf.length) return;
        for (const f of bf) seen.add(f.id);
        if (bf.length === 1) items.push(renderRow(bf[0], false, b.name));
        else items.push(renderGroup(b, bf));
      };

      for (const f of siteFloors) {
        seen.add(f.id);
        items.push(renderRow(f, false));
        for (const b of buildings) {
          if (buildingLayout(map, b)?.id === f.id) pushBuilding(b);
        }
      }
      for (const b of buildings) {
        if (!buildingLayout(map, b)) pushBuilding(b);
      }
      for (const f of floors) {
        if (!seen.has(f.id)) items.push(renderRow(f, false));
      }
      this.list.replaceChildren(...items);

      const openBuilding = this.openId ? buildings.find((b) => b.id === this.openId) : undefined;
      wasOpen = !this.pop.hidden && !!openBuilding && this.pop.dataset.group === openBuilding.id;
      if (openBuilding) {
        const bf = store.floorsIn(openBuilding.id);
        this.pop.dataset.group = openBuilding.id;
        this.pop.setAttribute('aria-label', openBuilding.name);
        this.pop.replaceChildren(
          h('div', { class: 'floor-toggle__pop-title', text: openBuilding.name }),
          ...bf.slice().reverse().map((f) => renderRow(f, true, undefined, () => this.closePop())),
        );
        this.pop.hidden = false;
      } else {
        this.pop.hidden = true;
        delete this.pop.dataset.group;
        this.pop.replaceChildren();
      }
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
    if (!inMenu && !this.pop.hidden) {
      this.positionPop();
      if (!wasOpen) this.pop.querySelector<HTMLElement>('.is-active')?.scrollIntoView({ block: 'nearest' });
    }
    if (focusedStep) {
      const btn = this.list.querySelector<HTMLButtonElement>(`button[data-step="${CSS.escape(focusedStep)}"]`);
      if (btn && !btn.disabled) btn.focus();
    }
  }

  private positionPop() {
    if (!this.openId || this.pop.hidden) return;
    const btn = this.list.querySelector<HTMLButtonElement>(`button[data-group="${CSS.escape(this.openId)}"]`);
    if (!btn) return;
    const pill = btn.closest<HTMLElement>('.floor-toggle__row') ?? btn;
    const navRect = this.el.getBoundingClientRect();
    const rowRect = this.list.getBoundingClientRect();
    const hostRect = this.host.getBoundingClientRect();

    // Stay below the top bar (about 64px) and take at most half the map.
    const maxH = Math.max(120, Math.floor(Math.min(hostRect.height * 0.5, rowRect.top - hostRect.top - 72)));
    this.pop.style.top = 'auto';
    this.pop.style.bottom = `${Math.round(navRect.bottom - rowRect.top + 8)}px`;
    this.pop.style.maxHeight = `${maxH}px`;

    const popW = this.pop.offsetWidth;
    const minLeft = hostRect.left + 8;
    const maxLeft = Math.max(minLeft, hostRect.right - 8 - popW);
    const clampedLeft = Math.max(minLeft, Math.min(maxLeft, pill.getBoundingClientRect().left));
    this.pop.style.right = 'auto';
    this.pop.style.left = `${Math.round(clampedLeft - navRect.left)}px`;
  }

  private closePop(returnFocus = false) {
    if (!this.openId) return;
    const id = this.openId;
    this.openId = null;
    this.pop.hidden = true;
    delete this.pop.dataset.group;
    const btn = this.list.querySelector<HTMLButtonElement>(`button[data-group="${CSS.escape(id)}"]`);
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (returnFocus) btn.focus();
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
