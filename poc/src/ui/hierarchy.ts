import { store } from '../core/store.ts';
import type { Block, BlockType } from '../core/types.ts';
import { h, icon } from './dom.ts';
import { closeOverlays, layoutMode } from './layout.ts';

const TYPE_ORDER: BlockType[] = ['room', 'marker', 'kiosk', 'stairs', 'escalator', 'walkway', 'obstacle'];
const TYPE_NAME: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', stairs: 'Stairs', escalator: 'Escalator', kiosk: 'Screen', marker: 'Marker',
};

/** Left panel: floors (top floor first) with their blocks, like Unity's hierarchy. */
export class Hierarchy {
  private el: HTMLElement;
  private list: HTMLElement;
  private filter = '';
  private collapsed = new Set<string>();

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
  }

  render() {
    const floors = store.sortedFloors().reverse();
    const sel = store.selection;
    this.list.replaceChildren(...floors.map((floor) => {
      const blocks = store.blocksOn(floor.id)
        .filter((b) => !this.filter || (b.label || TYPE_NAME[b.type]).toLowerCase().includes(this.filter) || b.type.includes(this.filter))
        .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || (a.label || '').localeCompare(b.label || ''));
      const open = !this.collapsed.has(floor.id) || !!this.filter;
      const active = floor.id === store.activeFloorId;

      const head = h('div', {
        class: `tree__floor${active ? ' is-active' : ''}${sel?.kind === 'floor' && sel.id === floor.id ? ' is-selected' : ''}${floor.visible ? '' : ' is-hidden'}`,
        role: 'treeitem', 'aria-expanded': String(open), tabindex: '0',
        onclick: () => store.select({ kind: 'floor', id: floor.id }),
        ondblclick: () => store.focus('floor', floor.id),
        onkeydown: (e: KeyboardEvent) => e.key === 'Enter' && store.select({ kind: 'floor', id: floor.id }),
      },
        h('button', {
          class: `tree__caret${open ? ' is-open' : ''}`, 'aria-label': open ? 'Collapse' : 'Expand',
          onclick: (e: Event) => {
            e.stopPropagation();
            this.collapsed.has(floor.id) ? this.collapsed.delete(floor.id) : this.collapsed.add(floor.id);
            this.render();
          },
        }, icon('chevron')),
        icon('layers'),
        h('span', { class: 'tree__name', text: floor.name }),
        h('span', { class: 'tree__count', text: String(store.blocksOn(floor.id).length), title: `${store.blocksOn(floor.id).length} blocks on this floor (rooms, walkways, stairs…)` }),
        h('button', {
          class: 'tree__eye', title: floor.visible ? 'Hide floor' : 'Show floor',
          'aria-label': floor.visible ? `Hide ${floor.name}` : `Show ${floor.name}`,
          onclick: (e: Event) => {
            e.stopPropagation();
            store.patchFloor(floor.id, { visible: !floor.visible });
          },
        }, icon(floor.visible ? 'eye' : 'eyeOff')),
      );

      const children = open
        ? blocks.map((b) => this.blockRow(b, sel?.kind === 'block' && sel.id === b.id))
        : [];
      if (open && !blocks.length) {
        children.push(h('div', { class: 'tree__empty', text: this.filter ? 'No matches' : 'Empty. Draw blocks on this floor.' }));
      }
      return h('div', { class: 'tree__group' }, head, ...children);
    }));
  }

  private blockRow(b: Block, selected: boolean) {
    const row = h('div', {
      class: `tree__block${selected ? ' is-selected' : ''}`, role: 'treeitem', tabindex: '0',
      onclick: () => {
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
    if (selected) queueMicrotask(() => row.scrollIntoView({ block: 'nearest' }));
    return row;
  }
}
