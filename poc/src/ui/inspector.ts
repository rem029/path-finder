import { FT_PER_M, getSettings, onSettings } from '../core/settings.ts';
import { store } from '../core/store.ts';
import { buildingLayout, buildingOf, buildingRotation, floorElevation } from '../core/buildings.ts';
import { entranceOutside } from '../core/pathfinder.ts';
import type { Block, BlockGroup, BlockShape, BlockType, Direction, DoorSide } from '../core/types.ts';
import { BLOCK_SHAPES, blockCellBounds, blockRotation, floorTrims, normalizeRotation, radiiOf, shapeOf } from '../core/blockShape.ts';
import { CATEGORY_PRESETS, MAX_INFO_ROWS, TYPE_DEFAULTS, hasDetails, imageUrl, isConnector, isPlace, isPoint, isStartPoint, logoSrc, safeUrl, visitorRole, visitorUrl } from '../core/types.ts';
import type { InfoRow, VisitorRole } from '../core/types.ts';
import { api } from '../core/api.ts';
import { uid } from '../core/store.ts';
import { DEFAULT_SHAPE, shapeRadii, type Radii } from '../core/shape.ts';
import type { FloorShape } from '../core/types.ts';
import { hasSlug, slugMap, slugify } from '../core/slug.ts';
import { h, icon, toast } from './dom.ts';
import type { Bound } from './fields.ts';
import { colorField, numberField, pairField, section, segmented, selectField, textField } from './fields.ts';
import { themeSection } from './themeSection.ts';
import { runTidy } from './tidyBadge.ts';

const round = (v: number) => Math.round(v * 100) / 100;

const TYPE_LABEL: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', wall: 'Wall', stairs: 'Stairs', escalator: 'Escalator', elevator: 'Elevator', doorway: 'Doorway', kiosk: 'Screen', marker: 'Marker',
};

/** Right panel in edit mode: properties of the selected block, floor, or the map. */
export class Inspector {
  private el: HTMLElement;
  private bound: Bound[] = [];
  private shapeKey = '';
  /** Floor outline: change width and height together. */
  private keepFloorRatio = false;
  /** Last-used shop ring settings (per floor size, kept while the editor is open). */
  private ring = { count: 16, depth: 0, gap: 0, start: 0, walkway: true };

  constructor(el: HTMLElement) {
    this.el = el;
    store.on('selection', () => this.render());
    store.on('activeFloor', () => this.render());
    store.on('publish', () => this.render());
    store.on('clipboard', () => store.selectedBlock() && this.render());
    store.on('view', () => this.key() !== this.shapeKey && this.render());
    store.on('map', () => (this.key() === this.shapeKey ? this.bound.forEach((b) => b.refresh()) : this.render()));
    onSettings(() => this.render());
  }

  /** Changes to this key need a full re-render; anything else only refreshes values. */
  private key() {
    const sel = store.selection;
    const b = store.selectedBlock();
    const form = b ? `${b.shape ?? 'rect'}:${b.walls ? 1 : 0}:${b.door ? b.door.side : ''}` : '';
    const bGroup = b ? store.groupPath(b.groupId).map((g) => `${g.id}:${g.name}`).join('/') : '';
    const buildings = store.buildings().map((x) => (sel?.kind === 'building' && sel.id === x.id ? x.id : `${x.id}:${x.name}`)).join(',');
    const floors = store.sortedFloors().map((f) => `${f.id}:${f.level}:${f.name}:${f.buildingId ?? ''}:${f.height !== undefined ? 1 : 0}:${f.shape?.kind ?? 'grid'}:${f.walls ? 1 : 0}`).join(',');
    const links = b ? store.linkedBlocks(b).map((x) => x.id).join(',') : '';
    const cats = (store.map?.settings.categories ?? []).map((c) => c.id).join(',');
    // Several blocks: their ids, types and shapes decide which fields show.
    const g = sel?.kind === 'group' ? store.group(sel.id) : null;
    const many = sel?.kind === 'blocks' || sel?.kind === 'group'
      ? store.selectedBlocks().map((x) => `${x.id}:${x.type}:${x.shape ?? 'rect'}:${x.groupId ?? ''}`).join(',')
        + (g ? `:${g.hidden ?? ''}:${g.parentId ?? ''}:${store.group(g.parentId)?.name ?? ''}` : '')
      : '';
    const isEntrance = b?.type === 'doorway' && !b.linkId && store.map ? (entranceOutside(store.map, b) ? 1 : 0) : '';
    const selId = sel ? (sel.kind === 'blocks' ? sel.ids.join(',') : sel.id) : '';
    return [sel?.kind, selId, b?.type, form, bGroup, b?.linkId, links, isEntrance, buildings, floors, store.map?.blocks.length, cats, many, store.rotateSnap ? 1 : 0].join('|');
  }

  render() {
    if (store.mode !== 'edit') return;
    this.shapeKey = this.key();
    this.bound = [];
    const sel = store.selection;
    const block = store.selectedBlock();
    const ids = store.selectedIds();
    const group = sel?.kind === 'group' ? store.group(sel.id) : null;
    const body =
      block ? this.blockView(block)
      : ids.length > 1 || group ? this.multiView(ids, group)
      : sel?.kind === 'building' && store.building(sel.id) ? this.buildingView(sel.id)
      : sel?.kind === 'floor' && store.floor(sel.id) ? this.floorView(sel.id)
      : this.mapView();
    const peek = block ? block.label || TYPE_LABEL[block.type] : group ? group.name : ids.length > 1 ? `${ids.length} blocks`
      : sel?.kind === 'building' ? store.building(sel.id)?.name
      : sel?.kind === 'floor' ? store.floor(sel.id)?.name : store.map?.name;
    this.el.replaceChildren(sheetHead('Inspector', peek ?? ''), body);
  }

  private bind<T extends Bound>(b: T): HTMLElement {
    this.bound.push(b);
    return b.el;
  }

  // ── Several blocks / a group ─────────────────────────────
  /**
   * Several blocks, or a group: shared fields (a mixed value shows the first block's; changing it sets
   * every block), group name and visibility, and actions that work on all of them.
   */
  private multiView(ids: string[], group: BlockGroup | null) {
    const blocks = () => ids.map((id) => store.block(id)!).filter(Boolean);
    const first = blocks()[0];
    const floor = first ? store.floor(first.floorId) : null;
    const types = [...new Set(blocks().map((b) => b.type))];
    const typeText = types.length === 1 ? `${TYPE_LABEL[types[0]]}s` : types.map((t) => TYPE_LABEL[t]).join(', ');
    const mixed = <T,>(get: (b: Block) => T) => new Set(blocks().map((b) => JSON.stringify(get(b)))).size > 1;
    const all = (patch: Partial<Block> | ((b: Block) => Partial<Block>), key?: string) => store.patchBlocks(ids, patch, key && `${key}:${ids.join(',')}`);

    const header = h('div', { class: 'insp-header' },
      h('span', { class: 'insp-header__icon' }, icon(group ? 'folder' : 'layers')),
      h('div', { class: 'insp-header__text' },
        h('strong', { text: group ? group.name : `${ids.length} blocks` }),
        h('span', { class: 'muted', text: `${group ? `Group · ${ids.length} blocks · ` : ''}${typeText} · ${floor ? store.floorTitle(floor.id) : ''}` })));

    const baseSection = group ? (() => {
      const bounds = () => {
        const bs = store.groupBlocks(group.id).map(blockCellBounds);
        if (!bs.length) return { x: 0, y: 0, w: 0, h: 0 };
        const x0 = Math.min(...bs.map((b) => b.x0));
        const y0 = Math.min(...bs.map((b) => b.y0));
        const x1 = Math.max(...bs.map((b) => b.x1));
        const y1 = Math.max(...bs.map((b) => b.y1));
        return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      };
      const init = bounds();
      const move = (axis: 'x' | 'y', v: number) => {
        const cur = bounds();
        const dx = axis === 'x' ? v - cur.x : 0;
        const dy = axis === 'y' ? v - cur.y : 0;
        if (dx || dy) store.moveBlocks(store.groupBlocks(group.id).map((x) => x.id), dx, dy, `group-${axis}:${group.id}`);
      };
      const xField = numberField('X', () => bounds().x, (v) => move('x', v), { min: 0, max: floor ? Math.max(0, floor.gridW - init.w) : undefined });
      const yField = numberField('Y', () => bounds().y, (v) => move('y', v), { min: 0, max: floor ? Math.max(0, floor.gridH - init.h) : undefined });
      const sizeText = h('span', { class: 'field__text' });
      const sizeBound: Bound = {
        el: h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Size' }), h('div', { class: 'field__control' }, sizeText)),
        refresh: () => { const r = bounds(); sizeText.textContent = `${r.w} × ${r.h} cells`; },
      };
      sizeBound.refresh();
      const parent = store.group(group.parentId);
      const parentChip = parent
        ? h('button', {
          class: 'link-chip link-chip--folder', type: 'button', title: `Select ${parent.name}`,
          onclick: () => store.select({ kind: 'group', id: parent.id }),
        }, icon('folder'), h('span', { text: `In: ${parent.name}` }))
        : null;
      return section('Base',
        this.bind(pairField('Position', xField, yField)),
        this.bind(sizeBound),
        parentChip,
      );
    })() : null;

    const groupSection = group
      ? section('Group',
        this.bind(textField('Name', () => store.group(group.id)?.name ?? '', (v) => store.renameGroup(group.id, v))),
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: !!group.hidden, onchange: (e: Event) => store.setGroupHidden(group.id, (e.target as HTMLInputElement).checked) }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Hide in the editor' })),
        h('p', { class: 'empty-note', text: 'Hiding only affects the editor, so you can work on what\'s underneath. Visitors always see every block. Click a grouped block to step through its groups down to the block.' }))
      : null;

    // Shared look: colour, height, outline, corners, trimming, category.
    const solid = blocks().filter((b) => !isPoint(b.type));
    const tall = blocks().filter((b) => b.type !== 'walkway' && !isPoint(b.type));
    const places = blocks().filter((b) => isPlace(b.type));
    const shapeIcon = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;
    const firstShape = solid[0] ? shapeOf(solid[0]) : 'rect';
    const shapeMixed = new Set(solid.map((b) => shapeOf(b))).size > 1;
    const kinds = solid.length ? h('div', { class: 'seg seg--icons', role: 'group', 'aria-label': 'Outline' }, ...BLOCK_SHAPES.map((s) => h('button', {
      class: `seg__btn${!shapeMixed && firstShape === s.value ? ' is-active' : ''}`, type: 'button', title: s.label, 'aria-label': s.label,
      'aria-pressed': String(!shapeMixed && firstShape === s.value),
      onclick: () => store.patchBlocks(solid.map((b) => b.id), { shape: s.value as BlockShape }),
    }, icon(shapeIcon[s.value])))) : null;
    const cats = store.map?.settings.categories ?? [];
    const catMixed = new Set(places.map((b) => b.categoryId ?? '')).size > 1;
    const catSelect = places.length && cats.length ? (() => {
      const select = h('select', { class: 'input' },
        h('option', { value: '', text: catMixed ? 'Mixed' : 'None' }),
        ...cats.map((c) => h('option', { value: c.id, text: c.name }))) as HTMLSelectElement;
      select.value = catMixed ? '' : places[0].categoryId ?? '';
      select.addEventListener('change', () => store.patchBlocks(places.map((b) => b.id), { categoryId: select.value || null }));
      return h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Category' }), h('div', { class: 'field__control' }, select));
    })() : null;
    const canTrim = floorTrims(floor);
    const look = section(group ? 'Blocks' : 'Selected blocks',
      this.bind(colorField('Colour', () => first?.color ?? '#888888', (c) => all({ color: c }, 'color'))),
      tall.length ? this.bind(numberField('Height', () => tall[0] ? store.block(tall[0].id)?.height ?? 1 : 1,
        (v) => store.patchBlocks(tall.map((b) => b.id), { height: v }, `height:${ids.join(',')}`), { min: 0.1, max: 30, step: 0.1, unit: 'm' })) : null,
      kinds ? h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Outline' }), h('div', { class: 'field__control' }, kinds)) : null,
      solid.length ? this.bind(numberField('Corners', () => Math.max(...radiiOf(store.block(solid[0].id) ?? solid[0])),
        (v) => store.patchBlocks(solid.map((b) => b.id), { radius: [v, v, v, v] }, `radius:${ids.join(',')}`), { min: 0, max: 20, step: 0.25 })) : null,
      canTrim && solid.length ? h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: solid.every((b) => b.fit !== false), onchange: (e: Event) => store.patchBlocks(solid.map((b) => b.id), { fit: (e.target as HTMLInputElement).checked }) }),
        h('span', { class: 'toggle__track' }),
        h('span', { text: 'Trim to the floor outline' })) : null,
      catSelect,
      mixed((b) => [b.color, b.height, b.shape]) ? h('p', { class: 'empty-note', text: 'Values differ between these blocks: fields show the first one, and a change applies to all of them.' }) : null,
    );

    // Details shared by every selected block: how visitors see them, and a notice.
    const allPlaces = blocks().every((b) => isPlace(b.type));
    const roleMixed = new Set(blocks().map((b) => visitorRole(b))).size > 1;
    const roleSel = h('select', { class: 'input' },
      roleMixed ? h('option', { value: '', text: 'Mixed' }) : null,
      allPlaces ? h('option', { value: 'place', text: 'Place' }) : null,
      h('option', { value: 'info', text: 'Info only' }),
      h('option', { value: 'none', text: 'Hidden' })) as HTMLSelectElement;
    roleSel.value = roleMixed ? '' : visitorRole(first);
    roleSel.addEventListener('change', () => roleSel.value && all((b) => {
      const v = roleSel.value as VisitorRole;
      return { visitor: v === defaultRole(b) ? undefined : v };
    }));
    const noticeMixed = mixed((b) => b.notice ?? '');
    const details = section('Details',
      h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Visitors' }), h('div', { class: 'field__control' }, roleSel)),
      this.bind(textField('Notice', () => (noticeMixed ? '' : store.block(ids[0])?.notice ?? ''), (v) => all({ notice: v.slice(0, 120) || undefined }, 'notice'),
        noticeMixed ? 'Mixed: typing sets it on all' : 'e.g. Closed until 20 Dec')),
      h('p', { class: 'empty-note', text: 'For descriptions, photos and extra details on many blocks at once, use Copy with details on one block, then Paste properties here.' }));

    const clip = store.propsClip;
    const btn = (ic: Parameters<typeof icon>[0], label: string, key: string, onclick: () => void, extra: Record<string, unknown> = {}) =>
      h('button', { class: 'btn', onclick, ...extra }, icon(ic), label, h('kbd', { text: key }));
    const actions = h('div', { class: 'insp-actions' },
      btn('focus', 'Focus', 'F', () => store.focusBlocks(ids)),
      group
        ? btn('ungroup', 'Ungroup', 'Ctrl ⇧ G', () => { store.ungroup(group.id); toast(`Ungrouped ${group.name}`); })
        : btn('folder', 'Group', 'Ctrl G', () => { const g = store.groupSelection(ids); if (g) toast(`Grouped as “${g.name}”: rename it here`); }),
      btn('copy', 'Duplicate', 'Ctrl D', () => store.duplicateBlocks(ids)),
      btn('copy', group ? 'Copy group' : 'Copy blocks', 'Ctrl C', () => { store.copyBlocks(ids); toast(`Copied ${group ? group.name : `${ids.length} blocks`}: Ctrl V pastes on the current floor`); }),
      btn('paste', 'Paste properties', 'Ctrl ⇧ V', () => { const n = store.pasteProps(ids); toast(n ? `Pasted properties onto ${n} blocks` : 'Already the same'); },
        { disabled: !clip, title: clip ? `${clipWhat(clip)} from ${clip.from}` : 'Copy properties from a block first' }),
      h('button', { class: 'btn btn--danger', onclick: () => store.deleteBlocks(ids) }, icon('trash'), group ? 'Delete group and blocks' : `Delete ${ids.length} blocks`, h('kbd', { text: 'Del' })),
    );
    return h('div', { class: 'panel__body' }, header, baseSection, groupSection, look, details,
      h('p', { class: 'empty-note insp-tip', text: 'Move them with the gizmo or the arrow keys (Shift: 5 cells). Shift- or Ctrl-click adds or removes blocks; Shift-drag on the floor selects with a box.' }),
      actions);
  }

  /** Custom or automatic door placement for a room with walls. */
  private doorRow(b: Block) {
    const sideLabel: Record<DoorSide, string> = { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' };
    return h('div', { class: 'field' },
      h('span', { class: 'field__label', text: 'Door' }),
      h('div', { class: 'field__control btn-row' },
        h('span', { class: 'field__text', text: b.door ? sideLabel[b.door.side] : 'Auto' }),
        b.door ? h('button', {
          class: 'btn btn--sm btn--ghost', type: 'button',
          title: 'Put the door back on the busiest side',
          onclick: () => store.patchBlock(b.id, { door: undefined }),
        }, 'Auto') : null));
  }

  /** Which group a block is in (full path, clicking any part selects that group), or a button to start one. */
  private groupRow(b: Block) {
    const path = store.groupPath(b.groupId);
    const crumbs: HTMLElement[] = [];
    path.forEach((g, i) => {
      if (i > 0) crumbs.push(h('span', { class: 'group-path__sep', 'aria-hidden': 'true', text: '›' }));
      crumbs.push(h('button', {
        class: 'group-path__part', type: 'button', title: `Select ${g.name}`,
        onclick: () => store.select({ kind: 'group', id: g.id }),
      }, i === 0 ? icon('folder') : null, h('span', { text: g.name })));
    });
    const outTitle = path.length > 1 ? `Move this block up to ${path[path.length - 2].name}` : 'Take this block out of the group';
    return h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Group' }),
      h('div', { class: 'field__control btn-row group-row' }, path.length
        ? [
          h('div', { class: 'group-path', role: 'group', 'aria-label': 'Group path' }, ...crumbs),
          h('button', { class: 'btn btn--sm btn--ghost', type: 'button', title: outTitle, onclick: () => store.removeFromGroup([b.id]) }, 'Remove'),
        ]
        : [h('button', { class: 'btn btn--sm btn--ghost', type: 'button', title: 'Start a group with this block (Ctrl G). Shift-click more blocks first to group them together.', onclick: () => store.groupSelection([b.id]) }, icon('folder'), 'New group')]));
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
        h('span', { class: 'muted', text: `${TYPE_LABEL[b.type]} · ${store.floorTitle(b.floorId)}` })),
    );

    const xField = numberField('X', () => get().x, (v) => patch({ x: v }, `x:${id}`), { min: 0, max: floor.gridW - 1 });
    const yField = numberField('Y', () => get().y, (v) => patch({ y: v }, `y:${id}`), { min: 0, max: floor.gridH - 1 });
    const wField = numberField('W', () => get().w, (v) => patch({ w: v }, `w:${id}`), { min: 1, max: floor.gridW });
    const hField = numberField('H', () => get().h, (v) => patch({ h: v }, `h:${id}`), { min: 1, max: floor.gridH });
    const onBuilding = !!store.map && !!buildingOf(store.map, floor);
    const noRotate = isPoint(b.type) || (b.type === 'doorway' && onBuilding);
    const rotField = noRotate ? null : this.bind(numberField(
      'Rotation',
      () => blockRotation(get()),
      (v) => {
        const next = normalizeRotation(store.rotateSnap ? Math.round(v / 15) * 15 : v);
        if (next !== blockRotation(get())) patch({ rotation: next || undefined }, `rot:${id}`);
      },
      { min: -180, max: 180, step: store.rotateSnap ? 15 : 0.5, unit: '°' },
    ));
    const rotControls = noRotate ? null : h('div', { class: 'field' },
      h('span', { class: 'field__label' }),
      h('div', { class: 'field__control btn-row' },
        h('button', {
          class: 'btn btn--sm', type: 'button', title: 'Turn 90° clockwise',
          onclick: () => {
            const next = normalizeRotation(blockRotation(get()) + 90);
            store.patchBlock(id, { rotation: next || undefined });
          },
        }, icon('rotate'), 'Turn 90°'),
        h('label', { class: 'toggle toggle--inline', title: 'Snap to 15° steps' },
          h('input', {
            type: 'checkbox', checked: store.rotateSnap,
            onchange: (e: Event) => store.setRotateSnap((e.target as HTMLInputElement).checked),
          }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Snap' }))));
    const flat = b.type === 'walkway';
    const base = section('Base',
      this.bind(pairField('Position', xField, yField)),
      isPoint(b.type) ? null : this.bind(pairField('Size', wField, hField)),
      rotField,
      rotControls,
      flat ? null : this.bind(numberField('Height', () => get().height, (v) => patch({ height: v }, `height:${id}`),
        { min: 0.1, max: 50, step: 0.1, unit: 'm' })),
    );

    const general = section('Block',
      this.bind(textField('Label', () => get().label, (v) => patch({ label: v }, `label:${id}`),
        b.type === 'walkway' || b.type === 'wall' ? 'Optional' : 'Name shown in the scene')),
      this.bind(selectField<BlockType>('Type',
        (Object.keys(TYPE_LABEL) as BlockType[]).map((t) => ({ value: t, label: TYPE_LABEL[t] })),
        () => get().type,
        (t) => patch({ type: t, height: TYPE_DEFAULTS[t].height, color: TYPE_DEFAULTS[t].color }))),
      this.bind(colorField('Colour', () => get().color, (c) => patch({ color: c }, `color:${id}`))),
      isPlace(b.type) ? this.bind(this.categoryField(id)) : null,
      hasSlug(b) ? this.bind(this.slugField(id)) : null,
      this.groupRow(b),
      b.type === 'room' ? h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: !!b.walls, onchange: (e: Event) => store.patchBlock(id, { walls: (e.target as HTMLInputElement).checked }) }),
        h('span', { class: 'toggle__track' }),
        h('span', { text: 'Walls' })) : null,
      b.type === 'room' && b.walls ? this.doorRow(b) : null,
      b.type === 'room' ? h('p', { class: 'empty-note', text: b.walls ? 'Drag the door handle to move the door.' : 'Walls with a door on the busiest side.' }) : null,
    );

    const outline = isPoint(b.type) ? null : this.blockShapeSection(b);
    const connector = isConnector(b.type) ? this.connectorSection(b) : b.type === 'kiosk' ? this.screenSection(b) : null;
    const details = b.type === 'wall' ? null : this.detailsSection(id);

    const clip = store.propsClip;
    const pasteProps = h('button', {
      class: 'btn', disabled: !clip, title: clip ? `${clipWhat(clip)} from ${clip.from}` : 'Copy properties from another block first',
      onclick: () => { const n = store.pasteProps(id); toast(n ? 'Properties pasted' : 'Already the same'); },
    }, icon('paste'), 'Paste properties', h('kbd', { text: 'Ctrl ⇧ V' })) as HTMLButtonElement;
    const actions = h('div', { class: 'insp-actions' },
      h('button', { class: 'btn', onclick: () => store.focus('block', id) }, icon('focus'), 'Focus', h('kbd', { text: 'F' })),
      h('button', { class: 'btn', onclick: () => store.duplicateBlock(id) }, icon('copy'), 'Duplicate', h('kbd', { text: 'Ctrl D' })),
      h('button', { class: 'btn', title: 'Copy this block to paste it on any floor or map', onclick: () => { store.copyBlock(id); toast(`Copied ${get().label || 'block'}: Ctrl V pastes it on the current floor`); } },
        icon('copy'), 'Copy block', h('kbd', { text: 'Ctrl C' })),
      h('button', { class: 'btn', title: 'Copy colour, height, shape and category to paste onto other blocks', onclick: () => { store.copyProps(id); toast('Properties copied: select another block and paste them'); } },
        icon('brush'), 'Copy properties', h('kbd', { text: 'Ctrl ⇧ C' })),
      h('button', { class: 'btn', title: 'Copy the look plus what visitors read (description, photos, extra details, link, notice), e.g. to give ten kiosks the same opening hours', onclick: () => { store.copyProps(id, true); toast('Properties and details copied: select other blocks and paste them'); } },
        icon('brush'), 'Copy with details'),
      pasteProps,
      h('button', { class: 'btn btn--danger', onclick: () => store.deleteBlock(id) }, icon('trash'), 'Delete', h('kbd', { text: 'Del' })),
    );


    return h('div', { class: 'panel__body' }, header, base, general, details, outline, connector, actions);
  }

  private connectorSection(b: Block) {
    const isDoorway = b.type === 'doorway';
    const blockFloor = store.floor(b.floorId);
    const containerId = blockFloor && store.map ? (buildingOf(store.map, blockFloor)?.id ?? null) : null;
    const isEntrance = isDoorway && !b.linkId && !!store.map && !!entranceOutside(store.map, b);
    const floors = store.floorsIn(containerId);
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
            icon('link'), h('span', { text: store.floorTitle(x.floorId) }), h('span', { class: 'muted', text: x.label })))))
      : h('p', {
        class: 'empty-note',
        text: isDoorway
          ? isEntrance
            ? 'Entrance: routes go through it to the outside.'
            : containerId
              ? 'Not linked yet: link it to a doorway on the next building.'
              : 'Not linked yet. Add the other side so routes can pass through here.'
          : 'Not linked yet. Link it to a floor above or below so routes can change floors here.',
      });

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
          ...candidates.map((x) => h('option', { value: x.id, text: `${store.floorTitle(x.floorId)} · ${x.label || x.type}` }))) as HTMLSelectElement;
        sel.addEventListener('change', () => sel.value && store.linkConnectors(b.id, sel.value));
        return sel;
      })()
      : null;

    const addAllBtn = b.type === 'elevator'
      ? h('button', {
        class: 'btn btn--accent', type: 'button',
        onclick: () => {
          const n = store.addElevatorOnEveryFloor(b.id);
          toast(n ? `Added to ${n} ${n === 1 ? 'floor' : 'floors'}` : 'Already on every floor');
        },
      }, icon('elevator'), 'Add on every floor')
      : null;

    const addOtherSideBtn = isDoorway && !isEntrance
      ? h('button', {
        class: 'btn btn--accent', type: 'button',
        onclick: () => {
          const id = store.addDoorwayOtherSide(b.id);
          toast(id ? `Added on ${store.floorTitle(id)}` : 'No floor there to link to');
        },
      }, icon('door'), 'Add the other side')
      : null;

    return section('Floor link',
      list,
      addAllBtn,
      addOtherSideBtn,
      isDoorway ? null : h('div', { class: 'btn-row' }, addBtn(1), addBtn(-1)),
      existing,
      b.type === 'escalator'
        ? this.bind(segmented<Direction>('Direction', [
          { value: 'up', label: 'Up', title: 'Only from the lower floor to the upper floor' },
          { value: 'both', label: 'Both' },
          { value: 'down', label: 'Down', title: 'Only from the upper floor to the lower floor' },
        ], () => store.block(b.id)!.direction, (d) => store.patchBlock(b.id, { direction: d })))
        : null,
      b.linkId ? h('button', { class: 'btn btn--ghost', onclick: () => store.unlink(b.id) }, icon('unlink'), 'Unlink this connector') : null,
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: !!b.closed, onchange: (e: Event) => store.patchBlock(b.id, { closed: (e.target as HTMLInputElement).checked || undefined }) }),
        h('span', { class: 'toggle__track' }),
        h('span', { text: 'Closed: routes go around it' })),
      b.closed ? h('p', { class: 'empty-note', text: 'Add a notice under Details to tell visitors why, e.g. “Closed for maintenance until 20 Dec”.' }) : null,
    );
  }

  /** Block outline: shape, rounded corners, quarter turns and trimming to the floor's own outline. */
  private blockShapeSection(b: Block) {
    const id = b.id;
    const get = () => store.block(id)!;
    const shape = shapeOf(b);
    const floor = store.floor(b.floorId);
    const radii = () => radiiOf(get());
    const maxR = Math.min(b.w, b.h) / 2;
    const setCorner = (i: number | 'all', v: number) => {
      const r = radii();
      store.patchBlock(id, { radius: i === 'all' ? [v, v, v, v] : r.map((x, k) => (k === i ? v : x)) }, `radius-${i}:${id}`);
    };
    const cornerField = (label: string, i: number | 'all') =>
      numberField(label, () => (i === 'all' ? Math.max(...radii()) : radii()[i]), (v) => setCorner(i, v), { min: 0, max: Math.max(maxR, 0.5), step: 0.25 });
    const corners = shape === 'rect'
      ? [
        this.bind(cornerField('Corners', 'all')),
        h('div', { class: 'corner-grid', role: 'group', 'aria-label': 'Each corner' },
          ...(['↖', '↗', '↙', '↘'] as const).map((arrow) => {
            // Grid reads top-left, top-right, bottom-left, bottom-right; radii run clockwise.
            const i = { '↖': 0, '↗': 1, '↘': 2, '↙': 3 }[arrow];
            return this.bind(cornerField(arrow, i));
          })),
      ]
      : shape === 'oval' || shape === 'custom' ? [] : [this.bind(cornerField('Corners', 0))];
    // Every outline can be trimmed; the switch only has an effect on floors with a smooth outline and trimming on.
    const smooth = !!floor?.shape && floor.shape.kind !== 'grid';
    const canTrim = floorTrims(floor);
    const fit = h('label', { class: `toggle${canTrim ? '' : ' is-disabled'}` },
      h('input', { type: 'checkbox', checked: b.fit !== false, disabled: !canTrim, onchange: (e: Event) => store.patchBlock(id, { fit: (e.target as HTMLInputElement).checked }) }),
      h('span', { class: 'toggle__track' }),
      h('span', { text: 'Trim to the floor outline' }));
    const fitNote = !smooth ? 'This floor has no smooth outline: pick Rectangle or Oval in the floor\'s Shape to trim to it.'
      : !canTrim ? 'Trimming is off for this floor (floor → Shape → Trim blocks to the outline).'
      : b.type === 'walkway' ? 'Turn off for a walkway that crosses the hole, like a bridge over the atrium.'
      : 'Edges that reach past the floor\'s curve or into its hole are cut along it, so shops line up with round and oval buildings.';
    const shapeIcon = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;
    const kinds = h('div', { class: 'seg seg--icons', role: 'group', 'aria-label': 'Outline' }, ...BLOCK_SHAPES.map((s) => h('button', {
      class: `seg__btn${shape === s.value ? ' is-active' : ''}`, type: 'button', title: s.label, 'aria-label': s.label,
      'aria-pressed': String(shape === s.value), onclick: () => store.patchBlock(id, { shape: s.value as BlockShape }),
    }, icon(shapeIcon[s.value]))));
    const customNote = shape === 'custom'
      ? h('p', { class: 'empty-note', text: 'Custom outline from the map template (it stretches when you resize). Pick a shape above to replace it.' })
      : null;
    return section('Shape',
      h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Outline' }), h('div', { class: 'field__control' }, kinds)),
      customNote,
      ...corners,
      fit,
      h('p', { class: 'empty-note', text: fitNote }),
    );
  }

  /** Floor outline: the whole grid, a (rounded) rectangle or an oval, with an optional hole. */
  private shapeSection(id: string) {
    const f = store.floor(id)!;
    const kind = f.shape?.kind ?? 'grid';
    const shape = () => store.floor(id)!.shape!;
    const set = (patch: Partial<FloorShape>, key: string) => store.patchFloor(id, { shape: { ...shape(), ...patch } }, `shape-${key}:${id}`);
    const num = (label: string, k: keyof FloorShape, opts: { min?: number; max?: number; step?: number; unit?: string } = {}) =>
      numberField(label, () => Number(shape()[k]), (v) => set({ [k]: v } as Partial<FloorShape>, k), { step: 0.5, ...opts });
    const kinds = h('div', { class: 'seg' }, ...(['grid', 'rect', 'oval'] as const).map((k) => h('button', {
      class: `seg__btn${kind === k ? ' is-active' : ''}`, type: 'button', text: { grid: 'Grid', rect: 'Rectangle', oval: 'Oval' }[k],
      onclick: () => store.patchFloor(id, { shape: k === 'grid' ? null : { ...(f.shape ?? DEFAULT_SHAPE(f)), kind: k } }),
    })));
    if (kind === 'grid') {
      return section('Shape', h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Outline' }), h('div', { class: 'field__control' }, kinds)),
        h('p', { class: 'empty-note', text: 'Pick Rectangle or Oval for a smooth outline (round, oval or donut buildings). Sizes are in grid cells.' }));
    }
    const note = h('p', { class: 'field__hint' });
    /** New size; the hole and the corners keep their proportions. */
    const setSize = (w: number, hh: number) => {
      const s = shape();
      const k = Math.min(w / s.w, hh / s.h);
      set({ w: round(w), h: round(hh), ...(s.radii ? { radii: s.radii.map((r) => round(r * k)) as Radii } : {}), radius: round(s.radius * k) }, 'size');
    };
    const scale = (k: number) => {
      const s = shape();
      store.patchFloor(id, { shape: {
        ...s, w: round(s.w * k), h: round(s.h * k), radius: round(s.radius * k),
        ...(s.radii ? { radii: s.radii.map((r) => round(r * k)) as Radii } : {}),
        holeW: round(s.holeW * k), holeH: round(s.holeH * k), holeX: round(s.holeX * k), holeY: round(s.holeY * k),
      } });
      const g = store.floor(id)!;
      const { w, h: hh } = store.floor(id)!.shape!;
      note.textContent = w > g.gridW || hh > g.gridH ? 'The outline is now bigger than the grid: blocks can only go on the grid. Raise the grid size to use all of it.' : '';
    };
    /** Corner radius: all corners at once, or each one (laid out like the corners themselves). */
    const floorCorners = () => {
      const radii = () => shapeRadii(shape());
      const setCorner = (i: number | 'all', v: number) => {
        const r = radii();
        set(i === 'all' ? { radius: v, radii: undefined } : { radii: r.map((x, k) => (k === i ? v : x)) as Radii }, `radius-${i}`);
      };
      const field = (label: string, i: number | 'all') =>
        numberField(label, () => (i === 'all' ? Math.max(...radii()) : radii()[i]), (v) => setCorner(i, v), { min: 0, max: Math.max(1, Math.min(shape().w, shape().h) / 2), step: 0.5 });
      return [
        this.bind(field('Corners', 'all')),
        h('div', { class: 'corner-grid', role: 'group', 'aria-label': 'Each corner' },
          this.bind(field('↖', 0)), this.bind(field('↗', 1)), this.bind(field('↙', 3)), this.bind(field('↘', 2))),
      ];
    };
    return section('Shape',
      h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Outline' }), h('div', { class: 'field__control' }, kinds)),
      this.bind(pairField('Size',
        numberField('W', () => shape().w, (v) => setSize(v, this.keepFloorRatio ? (shape().h * v) / shape().w : shape().h), { min: 1, step: 0.5 }),
        numberField('H', () => shape().h, (v) => setSize(this.keepFloorRatio ? (shape().w * v) / shape().h : shape().w, v), { min: 1, step: 0.5 }))),
      h('div', { class: 'field' }, h('span', { class: 'field__label' }), h('div', { class: 'field__control btn-row' },
        h('button', {
          class: `btn btn--sm${this.keepFloorRatio ? ' is-on' : ''}`, type: 'button', 'aria-pressed': String(this.keepFloorRatio),
          title: 'Change width and height together, keeping the proportions',
          onclick: (e: Event) => {
            this.keepFloorRatio = !this.keepFloorRatio;
            const b = e.currentTarget as HTMLElement;
            b.classList.toggle('is-on', this.keepFloorRatio);
            b.setAttribute('aria-pressed', String(this.keepFloorRatio));
          },
        }, icon('link'), 'Keep proportions'),
        h('button', { class: 'btn btn--sm', type: 'button', title: 'Shrink the outline, hole and corners by 10%', onclick: () => scale(1 / 1.1) }, '−10%'),
        h('button', { class: 'btn btn--sm', type: 'button', title: 'Grow the outline, hole and corners by 10%', onclick: () => scale(1.1) }, '+10%'))),
      this.bind(pairField('Centre', num('X', 'cx'), num('Y', 'cy'))),
      this.bind(num('Rotation', 'rotation', { min: -180, max: 180, step: 1, unit: '°' })),
      ...(kind === 'rect' ? floorCorners() : []),
      this.bind(pairField('Hole', num('W', 'holeW', { min: 0 }), num('H', 'holeH', { min: 0 }))),
      this.bind(pairField('Hole offset', num('X', 'holeX'), num('Y', 'holeY'))),
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn btn--sm', type: 'button', title: 'Centre the shape and make it fill the grid',
          onclick: () => set({ cx: f.gridW / 2, cy: f.gridH / 2, w: f.gridW, h: f.gridH }, 'fit'),
        }, icon('focus'), 'Fit to grid')),
      note,
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: f.shape?.trim !== false, onchange: (e: Event) => set({ trim: (e.target as HTMLInputElement).checked }, 'trim') }),
        h('span', { class: 'toggle__track' }),
        h('span', { text: 'Trim blocks to the outline' })),
      h('p', { class: 'empty-note', text: 'Sizes are in grid cells; a bigger grid gives a smoother route along curves. The switch trims every block, walkways included, at the outline and the hole; each block can opt out (a walkway bridge across the hole, for example).' }));
  }

  /** Layout tool: a ring of curved shops along the floor's outline. */
  private ringSection(id: string) {
    const f = store.floor(id)!;
    const s = f.shape!;
    const r = this.ring;
    // Default depth: about an eighth of the building's short side.
    if (!r.depth) r.depth = Math.max(3, Math.round(Math.min(s.w, s.h) / 8));
    const maxDepth = Math.max(2, Math.floor(Math.min(s.w, s.h) / 2) - 1);
    const note = h('p', { class: 'empty-note', role: 'status' });
    const field = (label: string, k: 'count' | 'depth' | 'gap' | 'start', opts: { min: number; max: number; step?: number; unit?: string }) =>
      this.bind(numberField(label, () => r[k], (v) => (r[k] = v), opts));
    return section('Shop ring',
      h('p', { class: 'empty-note', text: 'Lines the outline with curved shops, like a mall around an atrium. Stairs, escalators and rooms already in the ring keep their place.' }),
      field('Shops', 'count', { min: 1, max: 120 }),
      field('Depth', 'depth', { min: 1, max: maxDepth, step: 0.5 }),
      field('Gap', 'gap', { min: 0, max: 20, step: 0.5 }),
      field('Start', 'start', { min: -180, max: 180, step: 5, unit: '°' }),
      h('label', { class: 'toggle' },
        h('input', { type: 'checkbox', checked: r.walkway, onchange: (e: Event) => (r.walkway = (e.target as HTMLInputElement).checked) }),
        h('span', { class: 'toggle__track' }),
        h('span', { text: 'Fill the rest with walkway' })),
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn btn--accent', type: 'button',
          onclick: () => {
            const n = store.addShopRing(id, { count: r.count, depth: r.depth, gap: r.gap, start: r.start });
            const w = n && r.walkway ? store.fillFloorWithWalkway(id) : 0;
            note.textContent = n
              ? `Added ${n} shops${w ? ` and ${w} walkway${w === 1 ? '' : 's'}` : ''}. Undo (Ctrl Z) to try other settings.`
              : 'No room left in the ring: lower the depth or clear some blocks.';
          },
        }, icon('plus'), 'Add shop ring')),
      note);
  }

  /**
   * What visitors read about a block: how it shows (place, info or hidden), brand, description, notice,
   * logo, photos, extra details and a link. Folded for blocks that are usually plain (walkways, obstacles…).
   */
  private detailsSection(id: string) {
    const get = () => store.block(id)!;
    const b0 = get();
    const startPoint = isStartPoint(b0.type);
    const brand = this.bind(textField('Brand', () => get().brand ?? '', (v) => store.patchBlock(id, { brand: v }, `brand:${id}`), 'e.g. Café Nomad'));
    const desc = h('textarea', { class: 'input textarea', rows: 3, maxLength: 600, placeholder: 'Opening hours, what it offers…', 'aria-label': 'Description' }) as HTMLTextAreaElement;
    desc.value = get().description ?? '';
    desc.addEventListener('input', () => store.patchBlock(id, { description: desc.value }, `desc:${id}`));

    const preview = h('div', { class: 'img-field__preview' });
    const status = h('span', { class: 'field__hint' });
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true }) as HTMLInputElement;
    const showPreview = () => {
      const img = logoSrc(get());
      preview.replaceChildren(img ? h('img', { src: img, alt: '' }) : icon('camera'));
      remove.hidden = !img;
    };
    const remove = h('button', { class: 'btn btn--sm btn--ghost', type: 'button', onclick: () => { store.patchBlock(id, { imageId: null, logo: null }); showPreview(); } }, icon('trash'), 'Remove');

    // Photos: a small gallery shown on the visitor's place card.
    const photoList = h('div', { class: 'photo-field' });
    const photoStatus = h('span', { class: 'field__hint' });
    const photoFile = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true }) as HTMLInputElement;
    const showPhotos = () => {
      const photos = get().photos ?? [];
      photoList.replaceChildren(
        ...photos.map((p, i) => h('div', { class: 'photo-field__item' },
          h('img', { src: p.src, alt: '', title: p.credit ?? '' }),
          h('button', {
            class: 'photo-field__remove', type: 'button', 'aria-label': `Remove photo ${i + 1}`,
            onclick: () => { store.patchBlock(id, { photos: photos.filter((_, j) => j !== i) }); showPhotos(); },
          }, icon('x')))),
        photos.length < 8
          ? h('button', { class: 'photo-field__add', type: 'button', 'aria-label': 'Add photo', onclick: () => photoFile.click() }, icon('plus'))
          : '');
    };
    photoFile.addEventListener('change', async () => {
      const f = photoFile.files?.[0];
      photoFile.value = '';
      if (!f || !store.map) return;
      photoStatus.textContent = 'Uploading…';
      try {
        const blob = await downscale(f, 960);
        const imgId = await api.uploadImage(store.map.id, blob);
        store.patchBlock(id, { photos: [...(get().photos ?? []), { src: imageUrl(imgId) }] });
        photoStatus.textContent = '';
        showPhotos();
      } catch (err) {
        photoStatus.textContent = (err as Error).message;
      }
    });
    showPhotos();
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f || !store.map) return;
      status.textContent = 'Uploading…';
      try {
        const blob = await downscale(f, 320);
        const imageId = await api.uploadImage(store.map.id, blob);
        store.patchBlock(id, { imageId });
        status.textContent = '';
        showPreview();
      } catch (err) {
        status.textContent = (err as Error).message;
      }
    });
    showPreview();
    const role = this.visitorRoleField(id);
    const notice = this.bind(textField('Notice', () => get().notice ?? '', (v) => store.patchBlock(id, { notice: v.slice(0, 120) || undefined }, `notice:${id}`),
      isConnector(b0.type) ? 'e.g. Closed until 20 Dec' : 'e.g. Opens 22 Dec'));
    const link = this.linkField(id);
    const children = [
      role,
      startPoint ? brand : null,
      h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Description' }), desc),
      h('div', { class: 'field img-field' }, h('span', { class: 'field__label', text: 'Logo' }),
        h('div', { class: 'img-field__row' }, preview,
          h('button', { class: 'btn btn--sm', type: 'button', onclick: () => file.click() }, icon('plus'), 'Upload'), remove, file),
        status),
      h('p', { class: 'empty-note', text: 'Shown on the map label and to visitors. Logos look best square.' }),
      h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Photos' }), photoList, photoFile, photoStatus),
      h('p', { class: 'empty-note', text: 'Shown to visitors on the card, up to 8.' }),
      this.infoRowsField(id),
      link,
      notice,
    ];
    if (startPoint) return section('Details', ...children);
    // Plain blocks: folded until they have details, so the inspector stays short.
    return h('details', { class: 'insp-section insp-fold', open: hasDetails(b0) || b0.visitor === 'info' },
      h('summary', { class: 'insp-section__title' }, icon('chevron'), 'Details', h('span', { class: 'insp-fold__hint', text: hasDetails(b0) ? '' : 'Name it and add details visitors can tap' })),
      ...children);
  }

  /** "Shown to visitors as": Place, Info only or Hidden, with a line saying what that means. */
  private visitorRoleField(id: string) {
    const b = store.block(id)!;
    const opts: { value: VisitorRole; label: string; title: string }[] = [
      ...(isPlace(b.type) ? [{ value: 'place' as const, label: 'Place', title: 'A destination: listed, searchable, with directions' }] : []),
      { value: 'info', label: 'Info only', title: 'Visitors can tap it for its details, but it is not a destination' },
      { value: 'none', label: 'Hidden', title: 'Not tappable for visitors' },
    ];
    const hint = h('p', { class: 'field__hint' });
    const explain: Record<VisitorRole, string> = {
      place: 'Listed and searchable; visitors get directions here.',
      info: b.type === 'walkway' ? 'Tap for details. Directions name it when a route walks along it.' : 'Visitors can tap it for details, but it is not a destination.',
      none: 'Visitors can\'t tap it.',
    };
    const field = segmented<VisitorRole>('Visitors', opts, () => visitorRole(store.block(id)!),
      (v) => store.patchBlock(id, { visitor: v === defaultRole(store.block(id)!) ? undefined : v }));
    const refresh = () => { field.refresh(); hint.textContent = explain[visitorRole(store.block(id)!)]; };
    refresh();
    this.bound.push({ el: field.el, refresh });
    return h('div', { class: 'field--group' }, field.el, hint);
  }

  /** Extra details as label → value rows, e.g. "Opening hours" → "10:00–22:00". */
  private infoRowsField(id: string) {
    const get = () => store.block(id)!.info ?? [];
    const set = (rows: InfoRow[], key?: string) => store.patchBlock(id, { info: rows.length ? rows : undefined }, key);
    const list = h('div', { class: 'info-rows' });
    const draw = () => {
      const rows = get();
      list.replaceChildren(...rows.map((r, i) => {
        const input = (field: keyof InfoRow, placeholder: string, max: number) => {
          const el = h('input', { class: 'input', type: 'text', placeholder, maxLength: max, value: r[field], 'aria-label': `${placeholder}, row ${i + 1}` }) as HTMLInputElement;
          el.addEventListener('input', () => set(get().map((x, j) => (j === i ? { ...x, [field]: el.value } : x)), `info:${id}:${i}:${field}`));
          return el;
        };
        const move = (d: -1 | 1) => { const next = [...get()]; [next[i], next[i + d]] = [next[i + d], next[i]]; set(next); draw(); };
        return h('div', { class: 'info-row' },
          input('label', 'Label', 40), input('value', 'Value', 200),
          h('div', { class: 'info-row__tools' },
            h('button', { class: 'btn btn--icon btn--ghost btn--xs', type: 'button', disabled: i === 0, 'aria-label': 'Move up', title: 'Move up', onclick: () => move(-1) }, icon('up')),
            h('button', { class: 'btn btn--icon btn--ghost btn--xs', type: 'button', disabled: i === rows.length - 1, 'aria-label': 'Move down', title: 'Move down', onclick: () => move(1) }, icon('down')),
            h('button', { class: 'btn btn--icon btn--ghost btn--xs', type: 'button', 'aria-label': 'Remove row', title: 'Remove', onclick: () => { set(get().filter((_, j) => j !== i)); draw(); } }, icon('x'))));
      }),
      rows.length < MAX_INFO_ROWS
        ? h('button', { class: 'btn btn--sm btn--ghost', type: 'button', onclick: () => { set([...get(), { label: '', value: '' }]); draw(); (list.querySelector('.info-row:last-of-type input') as HTMLInputElement | null)?.focus(); } },
          icon('plus'), rows.length ? 'Add row' : 'Add a detail (opening hours, phone…)')
        : '');
    };
    draw();
    return h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Extra details' }), list);
  }

  /** Website or menu link: kept only when it is a valid http(s) address. */
  private linkField(id: string) {
    const input = h('input', { class: 'input', type: 'url', placeholder: 'https://…', spellcheck: false, value: store.block(id)!.url ?? '' }) as HTMLInputElement;
    const hint = h('p', { class: 'field__hint' });
    const check = () => {
      const v = input.value.trim();
      const ok = !v || !!safeUrl(v);
      input.classList.toggle('is-invalid', !ok);
      hint.textContent = ok ? '' : 'Use a full web address starting with https://';
      return ok;
    };
    input.addEventListener('input', check);
    input.addEventListener('change', () => { if (check()) store.patchBlock(id, { url: safeUrl(input.value) }); });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
    return h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Link' }), input, hint);
  }

  /** Which of the map's categories a room belongs to (used to group destinations for visitors). */
  private categoryField(id: string): Bound {
    const cats = store.map?.settings.categories ?? [];
    if (!cats.length) {
      const el = h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Category' }),
        h('div', { class: 'field__control' },
          h('button', { class: 'btn btn--sm btn--ghost', onclick: () => store.select(null) }, icon('plus'), 'Set up categories')),
        h('p', { class: 'field__hint', text: 'Group places for visitors, e.g. Restaurants or Pantry.' }));
      return { el, refresh: () => {} };
    }
    const select = h('select', { class: 'input' },
      h('option', { value: '', text: 'None' }),
      ...cats.map((c) => h('option', { value: c.id, text: c.name }))) as HTMLSelectElement;
    const dot = h('span', { class: 'cat-dot' });
    select.addEventListener('change', () => store.patchBlock(id, { categoryId: select.value || null }));
    const refresh = () => {
      const cid = store.block(id)?.categoryId ?? '';
      select.value = cats.some((c) => c.id === cid) ? cid : '';
      dot.style.setProperty('--c', cats.find((c) => c.id === cid)?.color ?? 'transparent');
    };
    refresh();
    const el = h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Category' }),
      h('div', { class: 'field__control cat-select' }, dot, select));
    return { el, refresh };
  }

  /** The map's categories: rename, recolour, delete, or start from a preset. */
  private categoriesSection() {
    const cats = store.map!.settings.categories ?? [];
    const used = (cid: string) => store.map!.blocks.filter((b) => b.categoryId === cid).length;
    const setCats = (fn: (c: typeof cats) => void, coalesce?: string) =>
      store.update((m) => {
        m.settings.categories ??= [];
        fn(m.settings.categories);
      }, { coalesce });
    const rows = cats.map((c, i) => {
      const name = h('input', { class: 'input', value: c.name, 'aria-label': 'Category name', spellcheck: false }) as HTMLInputElement;
      name.addEventListener('input', () => setCats((l) => (l[i].name = name.value), `cat:${c.id}`));
      const col = h('input', { class: 'color-input', type: 'color', value: c.color, 'aria-label': `Colour of ${c.name}` }) as HTMLInputElement;
      col.addEventListener('input', () => setCats((l) => (l[i].color = col.value), `catc:${c.id}`));
      return h('div', { class: 'cat-row' }, col, name,
        h('span', { class: 'cat-row__count', text: String(used(c.id)), title: 'Places in this category' }),
        h('button', {
          class: 'btn btn--icon btn--ghost', title: `Delete ${c.name}`, 'aria-label': `Delete ${c.name}`,
          onclick: () => store.update((m) => {
            m.settings.categories = m.settings.categories.filter((x) => x.id !== c.id);
            m.blocks.forEach((b) => b.categoryId === c.id && (b.categoryId = null));
          }),
        }, icon('trash')));
    });
    const add = h('button', {
      class: 'btn btn--sm', onclick: () => setCats((l) => l.push({ id: uid(), name: 'New category', color: '#7f9cb3' })),
    }, icon('plus'), 'Add category');
    const presets = !cats.length
      ? h('div', { class: 'btn-row' }, h('span', { class: 'muted', text: 'Start from:' }),
        ...Object.entries(CATEGORY_PRESETS).map(([name, list]) => h('button', {
          class: 'btn btn--sm', onclick: () => setCats((l) => l.push(...list.map((c) => ({ ...c, id: uid() })))),
        }, name)))
      : null;
    return section('Categories',
      h('p', { class: 'empty-note', text: 'Visitors browse destinations by category or by floor. Use whatever fits: restaurants and shops in a mall, management and pantry in an office.' }),
      ...rows, presets, add);
  }

  /**
   * Link name used in visitor URLs. Empty = follow the label; typing one fixes it,
   * so a printed QR code keeps working if the label changes later.
   */
  private slugField(id: string): Bound {
    const input = h('input', { class: 'input input--mono', type: 'text', spellcheck: false, 'aria-label': 'Link name' }) as HTMLInputElement;
    const hint = h('p', { class: 'field__hint' });
    const reset = h('button', { class: 'linklike', type: 'button', text: 'Follow label', onclick: () => store.patchBlock(id, { slug: null }) });
    input.addEventListener('input', () => {
      const s = slugify(input.value);
      store.patchBlock(id, { slug: s || null }, `slug:${id}`);
    });
    input.addEventListener('blur', () => refresh());
    const refresh = () => {
      const b = store.block(id);
      if (!b || !store.map) return;
      const effective = slugMap(store.map).get(id) ?? '';
      if (document.activeElement !== input) input.value = b.slug ? effective : '';
      input.placeholder = effective;
      hint.replaceChildren(
        b.slug ? 'Fixed link name. ' : 'Follows the label. Type to fix it. ',
        b.slug ? reset : '',
      );
    };
    refresh();
    const el = h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Link name' }), h('div', { class: 'field__control' }, input), hint);
    return { el, refresh };
  }

  /** A screen's own visitor link: routes start here and visitors only choose a destination. */
  private screenSection(b: Block) {
    if (!store.publishId) {
      return section('Screen link',
        h('p', { class: 'empty-note', text: 'Publish the map (top right) to get this screen\'s link. Open it on the display at this spot: routes will start here.' }));
    }
    const url = visitorUrl(location.origin, store.publishId, slugMap(store.map!).get(b.id));
    const field = h('input', { class: 'input publish__url', readOnly: true, value: url, 'aria-label': 'Screen link', onfocus: (e: Event) => (e.target as HTMLInputElement).select() });
    const copy = h('button', {
      class: 'btn', onclick: async () => {
        await navigator.clipboard?.writeText(url).catch(() => {});
        copy.replaceChildren(icon('check'), 'Copied');
        setTimeout(() => copy.replaceChildren(icon('copy'), 'Copy'), 1400);
      },
    }, icon('copy'), 'Copy');
    return section('Screen link',
      field,
      h('div', { class: 'btn-row' }, copy,
        h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, icon('external'), 'Open')),
      h('p', { class: 'empty-note', text: 'Shows “You are here” at this screen. A newly placed screen needs Update visitor link before its link works.' }));
  }

  // ── Building ─────────────────────────────────────────────
  private buildingView(id: string) {
    const get = () => store.building(id)!;
    const b = get();
    const floors = store.floorsIn(id);
    const layoutFloors = store.floorsIn(null);
    const floorText = `${floors.length} ${floors.length === 1 ? 'floor' : 'floors'}`;
    const titleEl = h('strong', { text: b.name });
    this.bound.push({ el: titleEl, refresh: () => { const cur = store.building(id); if (cur) titleEl.textContent = cur.name; } });

    const rotField = this.bind(numberField(
      'Rotation',
      () => buildingRotation(get()),
      (v) => {
        const next = normalizeRotation(store.rotateSnap ? Math.round(v / 15) * 15 : v);
        if (next !== buildingRotation(get())) store.rotateBuilding(id, next, `brot:${id}`);
      },
      { min: -180, max: 180, step: store.rotateSnap ? 15 : 0.5, unit: '°' },
    ));
    const rotControls = h('div', { class: 'field' },
      h('span', { class: 'field__label' }),
      h('div', { class: 'field__control btn-row' },
        h('button', {
          class: 'btn btn--sm', type: 'button', title: 'Turn 90° clockwise',
          onclick: () => store.rotateBuilding(id, buildingRotation(get()) + 90),
        }, icon('rotate'), 'Turn 90°'),
        h('label', { class: 'toggle toggle--inline', title: 'Snap to 15° steps' },
          h('input', {
            type: 'checkbox', checked: store.rotateSnap,
            onchange: (e: Event) => store.setRotateSnap((e.target as HTMLInputElement).checked),
          }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Snap' }))));

    return h('div', { class: 'panel__body' },
      h('div', { class: 'insp-header' }, icon('building', 'icon icon--lg'),
        h('div', { class: 'insp-header__text' }, titleEl, h('span', { class: 'muted', text: `Building · ${floorText}` }))),
      section('Building',
        this.bind(textField('Name', () => get().name, (v) => store.patchBuilding(id, { name: v }, `bname:${id}`))),
      ),
      section('Base',
        this.bind(pairField('Position',
          numberField('X', () => get().x, (v) => store.patchBuilding(id, { x: v }, `bx:${id}`), { min: -2000, max: 2000 }),
          numberField('Y', () => get().y, (v) => store.patchBuilding(id, { y: v }, `by:${id}`), { min: -2000, max: 2000 }))),
        rotField,
        rotControls,
        layoutFloors.length
          ? this.bind(selectField<string>(
            'Stands on',
            layoutFloors.map((f) => ({ value: f.id, label: f.name })),
            () => buildingLayout(store.map!, get())?.id ?? '',
            (v) => {
              const floor = store.floor(v);
              if (!floor) return;
              store.patchBuilding(id, { standsOn: v, elevation: floorElevation(store.map!, floor) });
            },
          ))
          : null,
        this.bind(numberField('Elevation', () => get().elevation ?? 0,
          (v) => store.patchBuilding(id, { elevation: v }, `belev:${id}`), { min: -50, max: 500, step: 0.5, unit: 'm' })),
        h('div', { class: 'field' },
          h('span', { class: 'field__label', text: 'Floors' }),
          h('div', { class: 'field__control' }, h('span', { class: 'field__text', text: floorText }))),
      ),
      h('div', { class: 'insp-actions' },
        h('button', { class: 'btn', onclick: () => store.focus('building', id) }, icon('focus'), 'Focus', h('kbd', { text: 'F' })),
        h('button', { class: 'btn', onclick: () => { store.select({ kind: 'building', id }); store.addFloor(); } }, icon('plus'), 'Add floor'),
        confirmButton('Delete building', `Delete ${b.name} and its ${floorText}?`, () => {
          if (!store.deleteBuilding(id)) toast('A map needs at least one floor');
        }),
      ),
    );
  }

  // ── Floor ────────────────────────────────────────────────
  private floorView(id: string) {
    const get = () => store.floor(id)!;
    const f = get();
    const count = store.blocksOn(id).length;
    const defaultH = store.map!.settings.floorHeight;
    const defaultHText = getSettings().units === 'ft' ? `${Math.round(defaultH * FT_PER_M * 10) / 10} ft` : `${defaultH} m`;
    const buildings = store.buildings();
    return h('div', { class: 'panel__body' },
      h('div', { class: 'insp-header' }, icon('layers', 'icon icon--lg'),
        h('div', { class: 'insp-header__text' }, h('strong', { text: f.name }), h('span', { class: 'muted', text: `Floor · ${count} blocks` }))),
      section('Floor',
        this.bind(textField('Name', () => get().name, (v) => store.patchFloor(id, { name: v }, `fname:${id}`))),
        buildings.length
          ? this.bind(selectField<string>(
            'Building',
            [{ value: '', label: 'Layout' }, ...buildings.map((b) => ({ value: b.id, label: b.name }))],
            () => get().buildingId ?? '',
            (v) => store.setFloorBuilding(id, v || null),
          ))
          : null,
        this.bind(numberField('Level', () => get().level, (v) => store.patchFloor(id, { level: v }, `flevel:${id}`),
          { min: -20, max: 200 })),
        this.bind(numberField('Storey height', () => get().height ?? store.map!.settings.floorHeight,
          (v) => store.patchFloor(id, { height: v }, `fheight:${id}`), { min: 1, max: 50, step: 0.5, unit: 'm' })),
        f.height !== undefined
          ? h('div', { class: 'field' }, h('span', { class: 'field__label' }),
            h('div', { class: 'field__control' },
              h('button', {
                class: 'btn btn--sm btn--ghost', type: 'button',
                onclick: () => store.patchFloor(id, { height: undefined }),
              }, `Use map default (${defaultHText})`)))
          : h('p', { class: 'empty-note', text: `Using map default (${defaultHText}).` }),
        this.bind(pairField('Grid size',
          numberField('W', () => get().gridW, (v) => store.patchFloor(id, { gridW: v }, `fw:${id}`), { min: 4, max: 500 }),
          numberField('H', () => get().gridH, (v) => store.patchFloor(id, { gridH: v }, `fh:${id}`), { min: 4, max: 500 }))),
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: !!f.walls, onchange: (e: Event) => store.patchFloor(id, { walls: (e.target as HTMLInputElement).checked }) }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Walls' })),
        h('p', { class: 'empty-note', text: 'Walls along the floor outline.' }),
      ),
      this.shapeSection(id),
      section('Walkways',
        h('div', { class: 'btn-row' },
          h('button', {
            class: 'btn btn--sm', type: 'button', title: 'Fill bare floor with walkway and trim walkway hidden under rooms, obstacles, stairs and escalators (T)',
            onclick: () => runTidy(id),
          }, icon('walk'), 'Tidy walkways', h('kbd', { text: 'T' }))),
        this.bind(numberField('Skip gaps under', () => get().walkwayMinGap ?? 0,
          (v) => store.patchFloor(id, { walkwayMinGap: Math.max(0, Math.round(v)) || undefined }, `fgap:${id}`),
          { min: 0, max: 400, unit: 'cells' })),
        h('p', { class: 'empty-note', text: 'Bare patches smaller than this stay bare, such as a planter or a void. 0 fills every gap.' })),
      f.shape && f.shape.kind !== 'grid' ? this.ringSection(id) : null,
      f.shape && f.shape.kind !== 'grid' ? null : section('Surface',
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: f.surface === 'blocks', onchange: (e: Event) => store.patchFloor(id, { surface: (e.target as HTMLInputElement).checked ? 'blocks' : 'grid' }) }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Only under blocks' })),
        h('p', { class: 'empty-note', text: 'Draw the floor only where there are blocks: round buildings, open atriums and holes over a lower level.' })),
      section('Visitors',
        h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: !!f.onDemand, onchange: (e: Event) => store.patchFloor(id, { onDemand: (e.target as HTMLInputElement).checked }) }),
          h('span', { class: 'toggle__track' }),
          h('span', { text: 'Show only when needed' })),
        h('p', { class: 'empty-note', text: 'Hidden in the visitor view unless the screen is on this floor or the route goes through it. Good for small upper decks that would otherwise crowd the view.' })),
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
    const rooms = map.blocks.filter((b) => isPlace(b.type)).length;
    const links = new Set(map.blocks.map((b) => b.linkId).filter(Boolean)).size;
    return h('div', { class: 'panel__body' },
      h('div', { class: 'insp-header' }, icon('map', 'icon icon--lg'),
        h('div', { class: 'insp-header__text' }, h('strong', { text: map.name }),
          h('span', { class: 'muted', text: `${map.floors.length} floors · ${rooms} rooms · ${links} floor links` }))),
      section('Map',
        this.bind(textField('Name', () => store.map!.name, (v) => store.update((m) => (m.name = v), { coalesce: 'mapname', structural: false }))),
        this.bind(numberField('Default storey height', () => store.map!.settings.floorHeight,
          (v) => store.update((m) => (m.settings.floorHeight = v), { coalesce: 'fh' }), { min: 1, max: 50, step: 0.5, unit: 'm' })),
        this.bind(numberField('Cell size', () => store.map!.settings.cellSize,
          (v) => store.update((m) => (m.settings.cellSize = v), { coalesce: 'cs' }), { min: 0.1, max: 100, step: 0.1, unit: 'm' })),
      ),
      themeSection((b) => this.bind(b)),
      this.categoriesSection(),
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

/** Panel header; on phones it doubles as the bottom sheet's handle. */
export function sheetHead(title: string, peek: string) {
  return h('div', { class: 'panel__head' },
    h('span', { class: 'sheet-grip', 'aria-hidden': 'true' }),
    h('h2', { class: 'panel__title', text: title }),
    h('span', { class: 'panel__peek', text: peek }),
    h('button', { class: 'sheet-toggle btn btn--icon', 'aria-label': 'Expand or collapse panel', dataset: { sheetToggle: '' } }, icon('up')));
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

/** Shrinks an image to at most `max` px on its longest side (WebP, or PNG where WebP is unavailable). */
async function downscale(file: File, max: number): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * k));
  canvas.height = Math.max(1, Math.round(bmp.height * k));
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.86));
  if (blob && blob.type === 'image/webp') return blob;
  return new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not read image'))), 'image/png'));
}

/** The role a block has when nothing is chosen (so picking it again clears the override). */
function defaultRole(b: Block): VisitorRole {
  return visitorRole({ ...b, visitor: undefined });
}

/** What a properties clipboard holds, for button titles. */
function clipWhat(clip: { details?: boolean }) {
  return clip.details ? 'Look and details' : 'Colour, height, shape and category';
}
