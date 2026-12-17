import { store } from '../core/store.ts';
import type { Block, BlockType } from '../core/types.ts';
import { h, icon } from './dom.ts';
import { closeOverlays, layoutMode } from './layout.ts';

const TYPE_ORDER: BlockType[] = ['room', 'marker', 'kiosk', 'stairs', 'escalator', 'walkway', 'obstacle'];
const TYPE_NAME: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', stairs: 'Stairs', escalator: 'Escalator', kiosk: 'Screen', marker: 'Marker',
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
        h('button', { class: 'btn btn--sm', title: 'Add a floor on top', onclick: () => store.addFloor() }, icon('plus'), 'Floor')),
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
    const floors = store.sortedFloors().reverse();
    const sel = store.selection;
    const selected = new Set(store.selectedIds());
    const match = (b: Block) => !this.filter || (b.label || TYPE_NAME[b.type]).toLowerCase().includes(this.filter) || b.type.includes(this.filter);
    const order = (a: Block, b: Block) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || (a.label || '').localeCompare(b.label || '');
    this.visible = [];
    this.list.replaceChildren(...floors.map((floor) => {
      const all = store.blocksOn(floor.id);
      const open = !this.collapsed.has(floor.id) || !!this.filter;
      const active = floor.id === store.activeFloorId;

      const head = h('div', {
        class: `tree__floor${active ? ' is-active' : ''}${sel?.kind === 'floor' && sel.id === floor.id ? ' is-selected' : ''}${floor.visible ? '' : ' is-hidden'}`,
        role: 'treeitem', 'aria-expanded': String(open), tabindex: '0',
        onclick: () => store.select({ kind: 'floor', id: floor.id }),
        ondblclick: () => store.focus('floor', floor.id),
        onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'floor', id: floor.id }),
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
      if (!open) return h('div', { class: 'tree__group' }, head);

      // Groups first (as folders), then the blocks that aren't in a group.
      const children: HTMLElement[] = [];
      for (const g of [...store.groups(floor.id)].sort((a, b) => a.name.localeCompare(b.name))) {
        const members = all.filter((b) => b.groupId === g.id);
        const shown = this.filter && g.name.toLowerCase().includes(this.filter) ? members : members.filter(match);
        if (!members.length || (this.filter && !shown.length)) continue;
        const gOpen = !this.collapsed.has(g.id) || !!this.filter;
        children.push(this.groupRow(g.id, g.name, members.length, !!g.hidden, gOpen, sel?.kind === 'group' && sel.id === g.id));
        if (gOpen) children.push(...shown.sort(order).map((b) => this.blockRow(b, selected.has(b.id), true)));
      }
      const loose = all.filter((b) => !b.groupId || !store.group(b.groupId)).filter(match).sort(order);
      children.push(...loose.map((b) => this.blockRow(b, selected.has(b.id), false)));
      if (!children.length) {
        children.push(h('div', { class: 'tree__empty', text: this.filter ? 'No matches' : 'Empty. Draw blocks on this floor.' }));
      }
      return h('div', { class: 'tree__group' }, head, ...children);
    }));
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

  /** A group as a folder: click selects it, Ctrl-click adds its blocks, double-click renames. */
  private groupRow(id: string, name: string, count: number, hidden: boolean, open: boolean, selected: boolean) {
    const label = h('span', { class: 'tree__name', text: name });
    const row = h('div', {
      class: `tree__folder${selected ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}`, role: 'treeitem', 'aria-expanded': String(open), tabindex: '0',
      onclick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) store.select(store.selectionFor([...store.selectedIds(), ...store.groupBlocks(id).map((b) => b.id)]));
        else store.select({ kind: 'group', id });
      },
      ondblclick: (e: MouseEvent) => {
        e.stopPropagation();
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
    if (selected) queueMicrotask(() => row.scrollIntoView({ block: 'nearest' }));
    return row;
  }

  private blockRow(b: Block, selected: boolean, nested: boolean) {
    this.visible.push(b.id);
    // Hidden by the Show filter: still listed, dimmed, so nothing seems to have disappeared.
    const filtered = store.hiddenTypes.has(b.type);
    const row = h('div', {
      class: `tree__block${nested ? ' tree__block--nested' : ''}${selected ? ' is-selected' : ''}${filtered ? ' is-filtered' : ''}`, role: 'treeitem', tabindex: '0',
      title: filtered ? `${TYPE_NAME[b.type]}s are hidden in the scene (Show menu)` : undefined,
      'aria-selected': String(selected),
      onclick: (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey) { store.toggleSelect(b.id); this.anchor = b.id; return; }
        if (e.shiftKey && this.anchor && this.visible.includes(this.anchor)) {
          // Shift-click: everything between the last clicked row and this one (on the same floor).
          const a = this.visible.indexOf(this.anchor), z = this.visible.indexOf(b.id);
          const range = this.visible.slice(Math.min(a, z), Math.max(a, z) + 1).filter((id) => store.block(id)?.floorId === b.floorId);
          store.select(store.selectionFor(range));
          return;
        }
        this.anchor = b.id;
        store.select({ kind: 'block', id: b.id });
        if (layoutMode() !== 'wide') {
          closeOverlays();
          store.focus('block', b.id);
        }
      },
      ondblclick: () => store.focus('block', b.id),
      onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'block', id: b.id }),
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
