import { store } from '../core/store.ts';
import type { Block, BlockType, Direction } from '../core/types.ts';
import { TYPE_DEFAULTS, isConnector } from '../core/types.ts';
import { h, icon } from './dom.ts';
import type { Bound } from './fields.ts';
import { colorField, numberField, pairField, section, segmented, selectField, textField } from './fields.ts';

const TYPE_LABEL: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', stairs: 'Stairs', escalator: 'Escalator',
};

/** Right panel in edit mode: properties of the selected block, floor, or the map. */
export class Inspector {
  private el: HTMLElement;
  private bound: Bound[] = [];
  private shapeKey = '';

  constructor(el: HTMLElement) {
    this.el = el;
    store.on('selection', () => this.render());
    store.on('activeFloor', () => this.render());
    store.on('map', () => (this.key() === this.shapeKey ? this.bound.forEach((b) => b.refresh()) : this.render()));
  }

  /** Changes to this key need a full re-render; anything else only refreshes values. */
  private key() {
    const sel = store.selection;
    const b = store.selectedBlock();
    const floors = store.sortedFloors().map((f) => `${f.id}:${f.level}:${f.name}`).join(',');
    const links = b ? store.linkedBlocks(b).map((x) => x.id).join(',') : '';
    return [sel?.kind, sel?.id, b?.type, b?.linkId, links, floors, store.map?.blocks.length].join('|');
  }

  render() {
    if (store.mode !== 'edit') return;
    this.shapeKey = this.key();
    this.bound = [];
    const sel = store.selection;
    const block = store.selectedBlock();
    const body =
      block ? this.blockView(block)
      : sel?.kind === 'floor' && store.floor(sel.id) ? this.floorView(sel.id)
      : this.mapView();
    this.el.replaceChildren(h('div', { class: 'panel__head' }, h('h2', { class: 'panel__title', text: 'Inspector' })), body);
  }

  private bind<T extends Bound>(b: T): HTMLElement {
    this.bound.push(b);
    return b.el;
  }

  // ── Block ────────────────────────────────────────────────
  private blockView(b: Block) {
    const id = b.id;
    const get = () => store.block(id)!;
    const patch = (p: Partial<Block>, key?: string) => store.patchBlock(id, p, key);
    const floor = store.floor(b.floorId)!;

    const header = h('div', { class: 'insp-header' },
      h('span', { class: `type-dot type-dot--${b.type}`, style: `--c:${b.color}` }),
      h('div', { class: 'insp-header__text' },
        h('strong', { text: b.label || TYPE_LABEL[b.type] }),
        h('span', { class: 'muted', text: `${TYPE_LABEL[b.type]} · ${floor.name}` })),
    );

    const general = section('Block',
      this.bind(textField('Label', () => get().label, (v) => patch({ label: v }, `label:${id}`),
        b.type === 'walkway' ? 'Optional' : 'Name shown in the scene')),
      this.bind(selectField<BlockType>('Type',
        (Object.keys(TYPE_LABEL) as BlockType[]).map((t) => ({ value: t, label: TYPE_LABEL[t] })),
        () => get().type,
        (t) => patch({ type: t, height: TYPE_DEFAULTS[t].height, color: TYPE_DEFAULTS[t].color }))),
      this.bind(colorField('Colour', () => get().color, (c) => patch({ color: c }, `color:${id}`))),
    );

    const xField = numberField('X', () => get().x, (v) => patch({ x: v }, `x:${id}`), { min: 0, max: floor.gridW - 1 });
    const yField = numberField('Y', () => get().y, (v) => patch({ y: v }, `y:${id}`), { min: 0, max: floor.gridH - 1 });
    const wField = numberField('W', () => get().w, (v) => patch({ w: v }, `w:${id}`), { min: 1, max: floor.gridW });
    const hField = numberField('H', () => get().h, (v) => patch({ h: v }, `h:${id}`), { min: 1, max: floor.gridH });
    const flat = b.type === 'walkway';
    const transform = section('Transform',
      this.bind(pairField('Position', xField, yField)),
      this.bind(pairField('Size', wField, hField)),
      flat ? null : this.bind(numberField('Height', () => get().height, (v) => patch({ height: v }, `height:${id}`),
        { min: 0.1, max: 30, step: 0.1, unit: 'm' })),
    );

    const connector = isConnector(b.type) ? this.connectorSection(b) : null;

    const actions = h('div', { class: 'insp-actions' },
      h('button', { class: 'btn', onclick: () => store.focus('block', id) }, icon('focus'), 'Focus', h('kbd', { text: 'F' })),
      h('button', { class: 'btn', onclick: () => store.duplicateBlock(id) }, icon('copy'), 'Duplicate', h('kbd', { text: 'Ctrl D' })),
      h('button', { class: 'btn btn--danger', onclick: () => store.deleteBlock(id) }, icon('trash'), 'Delete', h('kbd', { text: 'Del' })),
    );

    return h('div', { class: 'panel__body' }, header, general, transform, connector, actions);
  }

  private connectorSection(b: Block) {
    const floors = store.sortedFloors();
    const idx = floors.findIndex((f) => f.id === b.floorId);
    const linked = store.linkedBlocks(b);
    const linkedFloors = new Set(linked.map((x) => x.floorId));
    const above = floors[idx + 1];
    const below = floors[idx - 1];

    const list = linked.length
      ? h('ul', { class: 'link-list' }, ...linked
        .sort((a, c) => store.floor(c.floorId)!.level - store.floor(a.floorId)!.level)
        .map((x) => h('li', {},
          h('button', { class: 'link-chip', onclick: () => store.select({ kind: 'block', id: x.id }), title: 'Select linked connector' },
            icon('link'), h('span', { text: store.floor(x.floorId)!.name }), h('span', { class: 'muted', text: x.label })))))
      : h('p', { class: 'empty-note', text: 'Not linked yet. Link it to a floor above or below so routes can change floors here.' });

    const addBtn = (dir: 1 | -1, floor = dir === 1 ? above : below) =>
      floor && !linkedFloors.has(floor.id)
        ? h('button', { class: 'btn btn--accent', onclick: () => store.addLinkedConnector(b.id, dir) },
          icon(dir === 1 ? 'up' : 'down'), `Add on ${floor.name}`)
        : null;

    // Unlinked connectors on other floors can be joined to this one.
    const candidates = (store.map?.blocks ?? []).filter((x) =>
      x.id !== b.id && isConnector(x.type) && x.floorId !== b.floorId && !linkedFloors.has(x.floorId) &&
      (!b.linkId || x.linkId !== b.linkId));
    const existing = candidates.length
      ? (() => {
        const sel = h('select', { class: 'input' },
          h('option', { value: '', text: 'Link to existing…' }),
          ...candidates.map((x) => h('option', { value: x.id, text: `${store.floor(x.floorId)!.name} · ${x.label || x.type}` }))) as HTMLSelectElement;
        sel.addEventListener('change', () => sel.value && store.linkConnectors(b.id, sel.value));
        return sel;
      })()
      : null;

    return section('Floor link',
      list,
      h('div', { class: 'btn-row' }, addBtn(1), addBtn(-1)),
      existing,
      b.type === 'escalator'
        ? this.bind(segmented<Direction>('Direction', [
          { value: 'up', label: 'Up', title: 'Only from the lower floor to the upper floor' },
          { value: 'both', label: 'Both' },
          { value: 'down', label: 'Down', title: 'Only from the upper floor to the lower floor' },
        ], () => store.block(b.id)!.direction, (d) => store.patchBlock(b.id, { direction: d })))
        : null,
      b.linkId ? h('button', { class: 'btn btn--ghost', onclick: () => store.unlink(b.id) }, icon('unlink'), 'Unlink this connector') : null,
    );
  }

  // ── Floor ────────────────────────────────────────────────
  private floorView(id: string) {
    const get = () => store.floor(id)!;
    const f = get();
    const count = store.blocksOn(id).length;
    return h('div', { class: 'panel__body' },
      h('div', { class: 'insp-header' }, icon('layers', 'icon icon--lg'),
        h('div', { class: 'insp-header__text' }, h('strong', { text: f.name }), h('span', { class: 'muted', text: `Floor · ${count} blocks` }))),
      section('Floor',
        this.bind(textField('Name', () => get().name, (v) => store.patchFloor(id, { name: v }, `fname:${id}`))),
        this.bind(numberField('Level', () => get().level, (v) => store.patchFloor(id, { level: v }, `flevel:${id}`),
          { min: -20, max: 200 })),
        this.bind(pairField('Grid size',
          numberField('W', () => get().gridW, (v) => store.patchFloor(id, { gridW: v }, `fw:${id}`), { min: 4, max: 500 }),
          numberField('H', () => get().gridH, (v) => store.patchFloor(id, { gridH: v }, `fh:${id}`), { min: 4, max: 500 }))),
      ),
      h('div', { class: 'insp-actions' },
        h('button', { class: 'btn', onclick: () => store.focus('floor', id) }, icon('focus'), 'Focus', h('kbd', { text: 'F' })),
        h('button', { class: 'btn', onclick: () => store.duplicateFloor(id) }, icon('copy'), 'Duplicate floor'),
        (store.map?.floors.length ?? 0) > 1
          ? confirmButton('Delete floor', `Delete ${f.name} and its ${count} blocks?`, () => store.deleteFloor(id))
          : null,
      ),
    );
  }

  // ── Map ──────────────────────────────────────────────────
  private mapView() {
    const map = store.map;
    if (!map) return h('div', { class: 'panel__body' });
    const rooms = map.blocks.filter((b) => b.type === 'room').length;
    const links = new Set(map.blocks.map((b) => b.linkId).filter(Boolean)).size;
    return h('div', { class: 'panel__body' },
      h('div', { class: 'insp-header' }, icon('map', 'icon icon--lg'),
        h('div', { class: 'insp-header__text' }, h('strong', { text: map.name }),
          h('span', { class: 'muted', text: `${map.floors.length} floors · ${rooms} rooms · ${links} floor links` }))),
      section('Map',
        this.bind(textField('Name', () => store.map!.name, (v) => store.update((m) => (m.name = v), { coalesce: 'mapname', structural: false }))),
        this.bind(numberField('Floor height', () => store.map!.settings.floorHeight,
          (v) => store.update((m) => (m.settings.floorHeight = v), { coalesce: 'fh' }), { min: 1, max: 50, step: 0.5, unit: 'm' })),
        this.bind(numberField('Cell size', () => store.map!.settings.cellSize,
          (v) => store.update((m) => (m.settings.cellSize = v), { coalesce: 'cs' }), { min: 0.1, max: 100, step: 0.1, unit: 'm' })),
      ),
      section('Getting started',
        h('ol', { class: 'steps-help' },
          h('li', {}, 'Pick a block below the scene (keys ', h('kbd', { text: '1' }), '–', h('kbd', { text: '5' }), ') and drag on the floor to draw it.'),
          h('li', {}, 'Draw ', h('b', { text: 'walkways' }), ' that touch each room. Routes only follow walkways.'),
          h('li', {}, 'Add a floor, place ', h('b', { text: 'stairs or an escalator' }), ', then use ', h('b', { text: 'Add on Floor…' }), ' to link it.'),
          h('li', {}, 'Press ', h('b', { text: 'Play' }), ' and pick two rooms to find a route.'),
        )),
    );
  }
}

/** A delete button that asks for a second click instead of a browser dialog. */
export function confirmButton(label: string, question: string, onConfirm: () => void) {
  const btn = h('button', { class: 'btn btn--danger' }, icon('trash'), label) as HTMLButtonElement;
  let armed = false;
  let timer: number | undefined;
  btn.addEventListener('click', () => {
    if (armed) return onConfirm();
    armed = true;
    btn.classList.add('is-armed');
    btn.replaceChildren(icon('alert'), 'Click again to confirm');
    btn.title = question;
    timer = window.setTimeout(() => {
      armed = false;
      btn.classList.remove('is-armed');
      btn.replaceChildren(icon('trash'), label);
    }, 3000);
  });
  btn.addEventListener('blur', () => timer && btn.dispatchEvent(new Event('mouseleave')));
  return btn;
}
