import { buildingLayout, floorElevation } from '../core/buildings.ts';
import { store } from '../core/store.ts';
import type { Block, BlockGroup, BlockType, Building, Floor } from '../core/types.ts';
import { h, icon, toast } from './dom.ts';
import { closeOverlays, layoutMode } from './layout.ts';

type DragPayload =
  | { kind: 'items'; ids: string[]; groupIds: string[] }
  | { kind: 'floor'; floorId: string }
  | { kind: 'building'; buildingId: string };
let dragging: DragPayload | null = null;

const TYPE_ORDER: BlockType[] = ['room', 'marker', 'kiosk', 'stairs', 'escalator', 'elevator', 'doorway', 'walkway', 'obstacle', 'wall'];
const TYPE_NAME: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', wall: 'Wall', stairs: 'Stairs', escalator: 'Escalator', elevator: 'Elevator', doorway: 'Doorway', kiosk: 'Screen', marker: 'Marker',
};

/** Left panel: floors (top floor first) with their groups and blocks, like Unity's hierarchy. */
export class Hierarchy {
  private el: HTMLElement;
  private list: HTMLElement;
  private filter = '';
  private collapsed = new Set<string>();
  /** Rows in display order, for Shift-click ranges. */
  private visible: string[] = [];
  private anchor: string | null = null;
  private dropEl: HTMLElement | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    const search = h('input', {
      class: 'input input--search', type: 'search', placeholder: 'Search blocks', 'aria-label': 'Search blocks',
    }) as HTMLInputElement;
    search.addEventListener('input', () => {
      this.filter = search.value.trim().toLowerCase();
      this.render();
    });
    this.list = h('div', { class: 'tree', role: 'tree' });
    this.el.replaceChildren(
      h('div', { class: 'panel__head' },
        h('h2', { class: 'panel__title', text: 'Hierarchy' }),
        h('div', { class: 'panel__actions' },
          h('button', {
            class: 'btn btn--sm', title: 'Add building',
            onclick: () => { const b = store.addBuilding(); if (b) toast(`Added ${b.name}`); },
          }, icon('plus'), 'Building'),
          h('button', { class: 'btn btn--sm', title: 'Add a floor on top', onclick: () => store.addFloor() }, icon('plus'), 'Floor'))),
      h('div', { class: 'panel__search' }, icon('search'), search),
      this.list,
    );
    store.on('map', () => this.render());
    store.on('selection', () => this.render());
    store.on('activeFloor', () => this.render());
    store.on('mode', () => this.render());
    store.on('view', () => this.render());
  }

  render() {
    this.visible = [];
    this.dropEl = null;
    const buildings = store.buildings();
    if (!buildings.length) {
      this.list.replaceChildren(...store.sortedFloors().reverse().map((floor) => this.floorSection(floor, false, false)));
      return;
    }

    const map = store.map!;
    const items: HTMLElement[] = [];
    for (const floor of store.floorsIn(null).reverse()) {
      const owned = buildings.filter((b) => buildingLayout(map, b)?.id === floor.id);
      const open = !this.collapsed.has(floor.id) || !!this.filter;
      const nested = open
        ? owned.map((b) => this.buildingSection(b)).filter((el): el is HTMLElement => el !== null)
        : [];
      if (this.filter && !this.floorMatches(floor) && !nested.length) continue;
      const extra = nested.length ? [h('div', { class: 'tree__layout-buildings' }, ...nested)] : [];
      items.push(this.floorSection(floor, true, false, extra));
    }
    for (const b of buildings) {
      if (buildingLayout(map, b)) continue;
      const section = this.buildingSection(b);
      if (section) items.push(section);
    }
    this.list.replaceChildren(...items);
  }

  private blockMatches(b: Block) {
    return !this.filter || (b.label || TYPE_NAME[b.type]).toLowerCase().includes(this.filter) || b.type.includes(this.filter);
  }

  private floorMatches(floor: Floor) {
    if (!this.filter) return true;
    if (floor.name.toLowerCase().includes(this.filter)) return true;
    if (store.groups(floor.id).some((g) => g.name.toLowerCase().includes(this.filter))) return true;
    return store.blocksOn(floor.id).some((b) => this.blockMatches(b));
  }

  private buildingSection(b: Building): HTMLElement | null {
    const sel = store.selection;
    const floors = store.floorsIn(b.id).reverse();
    const selfMatch = !!this.filter && b.name.toLowerCase().includes(this.filter);
    if (this.filter && !selfMatch && !floors.some((f) => this.floorMatches(f))) return null;

    const open = !this.collapsed.has(b.id) || !!this.filter;
    const selected = sel?.kind === 'building' && sel.id === b.id;
    const draggableBuilding = store.floorsIn(null).length > 1;
    const head = h('div', {
      class: `tree__building${selected ? ' is-selected' : ''}`,
      role: 'treeitem', 'aria-expanded': String(open), tabindex: '0', draggable: draggableBuilding,
      onclick: () => store.select({ kind: 'building', id: b.id }),
      ondblclick: () => store.focus('building', b.id),
      onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'building', id: b.id }),
      ondragstart: draggableBuilding ? (e: DragEvent) => {
        dragging = { kind: 'building', buildingId: b.id };
        head.classList.add('is-dragging');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); }
      } : undefined,
      ondragend: draggableBuilding ? () => {
        dragging = null;
        head.classList.remove('is-dragging');
        this.setDrop(null);
      } : undefined,
    },
      this.caret(b.id, open),
      icon('building'),
      h('span', { class: 'tree__name', text: b.name }),
      h('span', { class: 'tree__count', text: String(floors.length), title: `${floors.length} ${floors.length === 1 ? 'floor' : 'floors'}` }),
    );
    this.bindBuildingDrop(head, b);
    if (selected) queueMicrotask(() => head.scrollIntoView({ block: 'nearest' }));
    if (!open) return h('div', { class: 'tree__group' }, head);

    const shown = this.filter && !selfMatch ? floors.filter((f) => this.floorMatches(f)) : floors;
    const body = shown.length
      ? shown.map((floor) => this.floorSection(floor, true, selfMatch))
      : [h('div', { class: 'tree__empty', text: 'No floors' })];
    return h('div', { class: 'tree__group' }, head, h('div', { class: 'tree__building-floors' }, ...body));
  }

  private floorSection(floor: Floor, draggableFloor: boolean, forceShow: boolean, extra: HTMLElement[] = []) {
    const sel = store.selection;
    const selected = new Set(store.selectedIds());
    const match = (b: Block) => forceShow || this.blockMatches(b);
    const order = (a: Block, b: Block) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || (a.label || '').localeCompare(b.label || '');
    const all = store.blocksOn(floor.id);
    const open = !this.collapsed.has(floor.id) || !!this.filter;
    const active = floor.id === store.activeFloorId;
    const floorMatch = forceShow || (!!this.filter && floor.name.toLowerCase().includes(this.filter));

    const floorTarget = { floorId: floor.id, groupId: null };
    const head = h('div', {
      class: `tree__floor${active ? ' is-active' : ''}${sel?.kind === 'floor' && sel.id === floor.id ? ' is-selected' : ''}${floor.visible ? '' : ' is-hidden'}`,
      role: 'treeitem', 'aria-expanded': String(open), tabindex: '0', draggable: draggableFloor,
      onclick: () => store.select({ kind: 'floor', id: floor.id }),
      ondblclick: () => store.focus('floor', floor.id),
      onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'floor', id: floor.id }),
      ondragstart: draggableFloor ? (e: DragEvent) => {
        dragging = { kind: 'floor', floorId: floor.id };
        head.classList.add('is-dragging');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); }
      } : undefined,
      ondragend: draggableFloor ? () => {
        dragging = null;
        head.classList.remove('is-dragging');
        this.setDrop(null);
      } : undefined,
    },
      this.caret(floor.id, open),
      icon('layers'),
      h('span', { class: 'tree__name', text: floor.name }),
      h('span', { class: 'tree__count', text: String(all.length), title: `${all.length} blocks on this floor (rooms, walkways, stairs…)` }),
      h('button', {
        class: 'tree__eye', title: floor.visible ? 'Hide floor' : 'Show floor',
        'aria-label': floor.visible ? `Hide ${floor.name}` : `Show ${floor.name}`,
        onclick: (e: Event) => {
          e.stopPropagation();
          store.patchFloor(floor.id, { visible: !floor.visible });
        },
      }, icon(floor.visible ? 'eye' : 'eyeOff')),
    );
    this.bindDrop(head, floorTarget, floor.name);
    if (!floor.buildingId && store.buildings().length) this.bindLayoutDrop(head, floor);
    if (!open) return h('div', { class: 'tree__group' }, head);

    // Groups first (as nested folders), then the blocks that aren't in a group.
    const floorGroups = store.groups(floor.id);
    const floorGroupIds = new Set(floorGroups.map((g) => g.id));
    const byName = (a: BlockGroup, b: BlockGroup) => a.name.localeCompare(b.name);
    const renderGroup = (g: BlockGroup, depth: number, showSub: boolean): HTMLElement[] => {
      const total = store.groupBlocks(g.id).length;
      if (!total) return [];
      const gOpen = !this.collapsed.has(g.id) || !!this.filter;
      const selfMatch = !!this.filter && g.name.toLowerCase().includes(this.filter);
      const showAll = !this.filter || showSub || selfMatch;
      const sub: HTMLElement[] = [];
      if (gOpen) {
        const kids = store.childGroups(g.id).filter((c) => c.floorId === floor.id).sort(byName);
        for (const kid of kids) sub.push(...renderGroup(kid, depth + 1, showAll));
        const direct = all.filter((b) => b.groupId === g.id);
        const shown = (showAll ? direct : direct.filter(match)).sort(order);
        for (const b of shown) sub.push(this.blockRow(b, selected.has(b.id), depth + 1));
      }
      if (this.filter && !showAll && !sub.length) return [];
      return [this.groupRow(g, total, gOpen, sel?.kind === 'group' && sel.id === g.id, depth), ...sub];
    };

    const children: HTMLElement[] = [];
    for (const g of floorGroups.filter((g) => !g.parentId || !floorGroupIds.has(g.parentId)).sort(byName)) {
      children.push(...renderGroup(g, 0, floorMatch));
    }
    const loose = all.filter((b) => !b.groupId || !floorGroupIds.has(b.groupId)).filter((b) => floorMatch || match(b)).sort(order);
    children.push(...loose.map((b) => this.blockRow(b, selected.has(b.id), 0)));
    if (!children.length && !extra.length) {
      children.push(h('div', { class: 'tree__empty', text: this.filter ? 'No matches' : 'Empty. Draw blocks on this floor.' }));
    }
    return h('div', { class: 'tree__group' }, head, ...extra, ...children);
  }

  private canDrop(target: { floorId: string; groupId: string | null }): boolean {
    if (!dragging || dragging.kind !== 'items' || !store.floor(target.floorId)) return false;
    if (target.groupId !== null) {
      if (store.group(target.groupId)?.floorId !== target.floorId) return false;
      const path = store.groupPath(target.groupId).map((g) => g.id);
      if (dragging.groupIds.some((id) => path.includes(id))) return false;
    }
    return true;
  }

  private canDropFloor(buildingId: string): boolean {
    if (!dragging || dragging.kind !== 'floor') return false;
    const f = store.floor(dragging.floorId);
    return !!f && (f.buildingId ?? null) !== buildingId;
  }

  private canDropBuilding(floorId: string): boolean {
    if (!dragging || dragging.kind !== 'building' || !store.map) return false;
    const floor = store.floor(floorId);
    const building = store.building(dragging.buildingId);
    return !!floor && !floor.buildingId && !!building && buildingLayout(store.map, building)?.id !== floorId;
  }

  private setDrop(el: HTMLElement | null) {
    if (this.dropEl === el) return;
    this.dropEl?.classList.remove('is-drop');
    this.dropEl = el;
    el?.classList.add('is-drop');
  }

  private bindDrop(row: HTMLElement, target: { floorId: string; groupId: string | null }, targetName: string) {
    row.addEventListener('dragover', (e: DragEvent) => {
      if (!this.canDrop(target)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      this.setDrop(row);
    });
    row.addEventListener('dragleave', (e: DragEvent) => {
      if (this.dropEl === row && !row.contains(e.relatedTarget as Node | null)) this.setDrop(null);
    });
    row.addEventListener('drop', (e: DragEvent) => {
      if (!this.canDrop(target) || !dragging || dragging.kind !== 'items') return;
      e.preventDefault();
      const payload = dragging;
      dragging = null;
      this.setDrop(null);
      if (store.moveInto(payload.ids, payload.groupIds, target)) toast(`Moved to ${targetName}`);
    });
  }

  private bindBuildingDrop(row: HTMLElement, b: Building) {
    row.addEventListener('dragover', (e: DragEvent) => {
      if (!this.canDropFloor(b.id)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      this.setDrop(row);
    });
    row.addEventListener('dragleave', (e: DragEvent) => {
      if (this.dropEl === row && !row.contains(e.relatedTarget as Node | null)) this.setDrop(null);
    });
    row.addEventListener('drop', (e: DragEvent) => {
      if (!this.canDropFloor(b.id) || !dragging || dragging.kind !== 'floor') return;
      e.preventDefault();
      const { floorId } = dragging;
      dragging = null;
      this.setDrop(null);
      store.setFloorBuilding(floorId, b.id);
      toast(`Moved to ${b.name}`);
    });
  }

  private bindLayoutDrop(row: HTMLElement, floor: Floor) {
    row.addEventListener('dragover', (e: DragEvent) => {
      if (!this.canDropBuilding(floor.id)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      this.setDrop(row);
    });
    row.addEventListener('dragleave', (e: DragEvent) => {
      if (this.dropEl === row && !row.contains(e.relatedTarget as Node | null)) this.setDrop(null);
    });
    row.addEventListener('drop', (e: DragEvent) => {
      if (!this.canDropBuilding(floor.id) || !dragging || dragging.kind !== 'building') return;
      e.preventDefault();
      const { buildingId } = dragging;
      const building = store.building(buildingId);
      dragging = null;
      this.setDrop(null);
      if (!building || !store.map) return;
      store.patchBuilding(building.id, { standsOn: floor.id, elevation: floorElevation(store.map, floor) });
      toast(`Moved ${building.name} to ${floor.name}`);
    });
  }

  private caret(id: string, open: boolean) {
    return h('button', {
      class: `tree__caret${open ? ' is-open' : ''}`, 'aria-label': open ? 'Collapse' : 'Expand',
      onclick: (e: Event) => {
        e.stopPropagation();
        this.collapsed.has(id) ? this.collapsed.delete(id) : this.collapsed.add(id);
        this.render();
      },
    }, icon('chevron'));
  }

  /** A group as a folder: click selects it, Ctrl-click adds its blocks, double-click renames, drag moves. */
  private groupRow(g: BlockGroup, count: number, open: boolean, selected: boolean, depth: number) {
    const { id, name } = g;
    const hidden = !!g.hidden;
    const label = h('span', { class: 'tree__name', text: name });
    const row = h('div', {
      class: `tree__folder${depth > 0 ? ' tree__folder--nested' : ''}${selected ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}`,
      style: `--depth:${depth}`, role: 'treeitem', 'aria-expanded': String(open), tabindex: '0', draggable: true,
      onclick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || store.multiSelect) store.select(store.selectionFor([...store.selectedIds(), ...store.groupBlocks(id).map((b) => b.id)]));
        else store.select({ kind: 'group', id });
      },
      ondblclick: (e: MouseEvent) => {
        e.stopPropagation();
        row.draggable = false;
        const input = h('input', { class: 'input tree__rename', value: name, 'aria-label': 'Group name' }) as HTMLInputElement;
        const done = (save: boolean) => { if (save) store.renameGroup(id, input.value); this.render(); };
        input.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); });
        input.addEventListener('blur', () => done(true));
        input.addEventListener('click', (ev) => ev.stopPropagation());
        label.replaceWith(input);
        input.focus();
        input.select();
      },
      onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'group', id }),
      ondragstart: (e: DragEvent) => {
        if ((e.target as HTMLElement)?.tagName === 'INPUT') { e.preventDefault(); return; }
        dragging = { kind: 'items', ids: [], groupIds: [id] };
        row.classList.add('is-dragging');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); }
      },
      ondragend: () => {
        dragging = null;
        row.classList.remove('is-dragging');
        this.setDrop(null);
      },
    },
      this.caret(id, open),
      icon('folder'),
      label,
      h('span', { class: 'tree__count', text: String(count) }),
      h('button', {
        class: 'tree__eye', title: hidden ? 'Show in the editor' : 'Hide in the editor (visitors still see it)',
        'aria-label': hidden ? `Show ${name}` : `Hide ${name}`,
        onclick: (e: Event) => { e.stopPropagation(); store.setGroupHidden(id, !hidden); },
      }, icon(hidden ? 'eyeOff' : 'eye')),
    );
    this.bindDrop(row, { floorId: g.floorId, groupId: g.id }, name);
    if (selected) queueMicrotask(() => row.scrollIntoView({ block: 'nearest' }));
    return row;
  }

  private blockRow(b: Block, selected: boolean, depth: number) {
    this.visible.push(b.id);
    // Hidden by the Show filter: still listed, dimmed, so nothing seems to have disappeared.
    const filtered = store.hiddenTypes.has(b.type);
    const row = h('div', {
      class: `tree__block${depth > 0 ? ' tree__block--nested' : ''}${selected ? ' is-selected' : ''}${filtered ? ' is-filtered' : ''}`,
      style: `--depth:${depth}`, role: 'treeitem', tabindex: '0', draggable: true,
      title: filtered ? `${TYPE_NAME[b.type]}s are hidden in the scene (Show menu)` : undefined,
      'aria-selected': String(selected),
      onclick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || store.multiSelect) { store.toggleSelect(b.id); this.anchor = b.id; return; }
        if (e.shiftKey && this.anchor && this.visible.includes(this.anchor)) {
          // Shift-click: everything between the last clicked row and this one (on the same floor).
          const a = this.visible.indexOf(this.anchor), z = this.visible.indexOf(b.id);
          const range = this.visible.slice(Math.min(a, z), Math.max(a, z) + 1).filter((id) => store.block(id)?.floorId === b.floorId);
          store.select(store.selectionFor(range));
          return;
        }
        this.anchor = b.id;
        store.select({ kind: 'block', id: b.id });
        if (layoutMode() === 'phone') {
          closeOverlays();
          store.focus('block', b.id);
        }
      },
      ondblclick: () => store.focus('block', b.id),
      onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'block', id: b.id }),
      ondragstart: (e: DragEvent) => {
        const selIds = store.selectedIds();
        const ids = store.selection?.kind === 'blocks' && selIds.includes(b.id) ? selIds : [b.id];
        dragging = { kind: 'items', ids, groupIds: [] };
        row.classList.add('is-dragging');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', ''); }
      },
      ondragend: () => {
        dragging = null;
        row.classList.remove('is-dragging');
        this.setDrop(null);
      },
    },
      h('span', { class: `type-dot type-dot--${b.type}`, style: `--c:${b.color}` }),
      h('span', { class: 'tree__name', text: b.label || TYPE_NAME[b.type] }),
      b.linkId ? icon('link', 'icon icon--muted') : null,
      h('span', { class: 'tree__type', text: TYPE_NAME[b.type] }),
    );
    if (selected && store.selectedIds().length === 1) queueMicrotask(() => row.scrollIntoView({ block: 'nearest' }));
    return row;
  }
}
