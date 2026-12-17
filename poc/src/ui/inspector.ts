import { store } from '../core/store.ts';
import type { Block, BlockType, Direction } from '../core/types.ts';
import { CATEGORY_PRESETS, TYPE_DEFAULTS, imageUrl, isConnector, isPlace, isPoint, isStartPoint, logoSrc, visitorUrl } from '../core/types.ts';
import { api } from '../core/api.ts';
import { uid } from '../core/store.ts';
import { DEFAULT_SHAPE } from '../core/shape.ts';
import type { FloorShape } from '../core/types.ts';
import { hasSlug, slugMap, slugify } from '../core/slug.ts';
import { h, icon } from './dom.ts';
import type { Bound } from './fields.ts';
import { colorField, numberField, pairField, section, segmented, selectField, textField } from './fields.ts';
import { themeSection } from './themeSection.ts';

const TYPE_LABEL: Record<BlockType, string> = {
  room: 'Room', walkway: 'Walkway', obstacle: 'Obstacle', stairs: 'Stairs', escalator: 'Escalator', kiosk: 'Screen', marker: 'Marker',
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
    store.on('publish', () => this.render());
    store.on('map', () => (this.key() === this.shapeKey ? this.bound.forEach((b) => b.refresh()) : this.render()));
  }

  /** Changes to this key need a full re-render; anything else only refreshes values. */
  private key() {
    const sel = store.selection;
    const b = store.selectedBlock();
    const floors = store.sortedFloors().map((f) => `${f.id}:${f.level}:${f.name}:${f.shape?.kind ?? 'grid'}`).join(',');
    const links = b ? store.linkedBlocks(b).map((x) => x.id).join(',') : '';
    const cats = (store.map?.settings.categories ?? []).map((c) => c.id).join(',');
    return [sel?.kind, sel?.id, b?.type, b?.linkId, links, floors, store.map?.blocks.length, cats].join('|');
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
    const peek = block ? block.label || TYPE_LABEL[block.type] : sel?.kind === 'floor' ? store.floor(sel.id)?.name : store.map?.name;
    this.el.replaceChildren(sheetHead('Inspector', peek ?? ''), body);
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
      isPlace(b.type) ? this.bind(this.categoryField(id)) : null,
      hasSlug(b) ? this.bind(this.slugField(id)) : null,
    );

    const xField = numberField('X', () => get().x, (v) => patch({ x: v }, `x:${id}`), { min: 0, max: floor.gridW - 1 });
    const yField = numberField('Y', () => get().y, (v) => patch({ y: v }, `y:${id}`), { min: 0, max: floor.gridH - 1 });
    const wField = numberField('W', () => get().w, (v) => patch({ w: v }, `w:${id}`), { min: 1, max: floor.gridW });
    const hField = numberField('H', () => get().h, (v) => patch({ h: v }, `h:${id}`), { min: 1, max: floor.gridH });
    const flat = b.type === 'walkway';
    const transform = section('Transform',
      this.bind(pairField('Position', xField, yField)),
      isPoint(b.type) ? null : this.bind(pairField('Size', wField, hField)),
      flat ? null : this.bind(numberField('Height', () => get().height, (v) => patch({ height: v }, `height:${id}`),
        { min: 0.1, max: 30, step: 0.1, unit: 'm' })),
    );

    const connector = isConnector(b.type) ? this.connectorSection(b) : b.type === 'kiosk' ? this.screenSection(b) : null;
    const details = isStartPoint(b.type) ? this.detailsSection(id) : null;

    const actions = h('div', { class: 'insp-actions' },
      h('button', { class: 'btn', onclick: () => store.focus('block', id) }, icon('focus'), 'Focus', h('kbd', { text: 'F' })),
      h('button', { class: 'btn', onclick: () => store.duplicateBlock(id) }, icon('copy'), 'Duplicate', h('kbd', { text: 'Ctrl D' })),
      h('button', { class: 'btn btn--danger', onclick: () => store.deleteBlock(id) }, icon('trash'), 'Delete', h('kbd', { text: 'Del' })),
    );

    return h('div', { class: 'panel__body' }, header, general, details, transform, connector, actions);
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
    return section('Shape',
      h('div', { class: 'field' }, h('span', { class: 'field__label', text: 'Outline' }), h('div', { class: 'field__control' }, kinds)),
      this.bind(pairField('Size', num('W', 'w', { min: 1 }), num('H', 'h', { min: 1 }))),
      this.bind(pairField('Centre', num('X', 'cx'), num('Y', 'cy'))),
      this.bind(num('Rotation', 'rotation', { min: -180, max: 180, step: 1, unit: '°' })),
      kind === 'rect' ? this.bind(num('Corners', 'radius', { min: 0 })) : null,
      this.bind(pairField('Hole', num('W', 'holeW', { min: 0 }), num('H', 'holeH', { min: 0 }))),
      this.bind(pairField('Hole offset', num('X', 'holeX'), num('Y', 'holeY'))),
      h('div', { class: 'btn-row' },
        h('button', {
          class: 'btn btn--sm', type: 'button', title: 'Centre the shape and make it fill the grid',
          onclick: () => set({ cx: f.gridW / 2, cy: f.gridH / 2, w: f.gridW, h: f.gridH }, 'fit'),
        }, icon('focus'), 'Fit to grid'),
        h('button', {
          class: 'btn btn--sm', type: 'button', title: 'Cover every free cell inside the shape with walkway',
          onclick: () => { const n = store.fillFloorWithWalkway(id); note.textContent = n ? `Added ${n} walkway blocks.` : 'Nothing left to fill.'; },
        }, icon('plus'), 'Fill with walkway')),
      note,
      h('p', { class: 'empty-note', text: 'Sizes are in grid cells; a bigger grid gives a smoother route along curves. Walkways are trimmed exactly at the outline and the hole.' }));
  }

  /** What visitors see about a place: brand, description and an image (logo or photo). */
  private detailsSection(id: string) {
    const get = () => store.block(id)!;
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
    return section('Details',
      brand,
      h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Description' }), desc),
      h('div', { class: 'field img-field' }, h('span', { class: 'field__label', text: 'Logo' }),
        h('div', { class: 'img-field__row' }, preview,
          h('button', { class: 'btn btn--sm', type: 'button', onclick: () => file.click() }, icon('plus'), 'Upload'), remove, file),
        status),
      h('p', { class: 'empty-note', text: 'Shown on the map label and to visitors. Logos look best square.' }),
      h('div', { class: 'field field--stack' }, h('span', { class: 'field__label', text: 'Photos' }), photoList, photoFile, photoStatus),
      h('p', { class: 'empty-note', text: 'Shown to visitors on the place card, up to 8.' }));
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
      this.shapeSection(id),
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
        this.bind(numberField('Floor height', () => store.map!.settings.floorHeight,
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
