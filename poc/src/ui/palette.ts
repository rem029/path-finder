import { fitMessage } from '../core/placement.ts';
import { getSettings, onSettings } from '../core/settings.ts';
import { store } from '../core/store.ts';
import type { DrawPreset, PlaceMode, Tool } from '../core/store.ts';
import type { BlockType } from '../core/types.ts';
import { BLOCK_SHAPES } from '../core/blockShape.ts';
import type { PickableShape } from '../core/blockShape.ts';
import { BLOCK_TYPES, TYPE_DEFAULTS, isPoint } from '../core/types.ts';
import type { EditorTools } from '../scene/editorTools.ts';
import { h, icon, toast } from './dom.ts';

const COARSE = window.matchMedia('(pointer: coarse)').matches;
const DRAG_THRESHOLD = 6;

const INFO: Record<BlockType, { name: string; tip: string }> = {
  room: { name: 'Room', tip: 'A place people go to. Routes start and end at rooms.' },
  walkway: { name: 'Walkway', tip: 'Where people can walk. Routes only follow walkways.' },
  obstacle: { name: 'Obstacle', tip: 'Walls and pillars. Blocks walkways.' },
  stairs: { name: 'Stairs', tip: 'Walkable. Link to another floor to change floors.' },
  escalator: { name: 'Escalator', tip: 'Like stairs, preferred by routes, can be one-way.' },
  kiosk: { name: 'Screen', tip: 'An on-site screen. Its own visitor link starts routes here. Place it on a walkway.' },
  marker: { name: 'Marker', tip: 'A place with no block (ATM, meeting point, info point). Click a walkway to drop a pin.' },
  wall: { name: 'Wall', tip: 'Blocks the way, like a thin obstacle.' },
  elevator: { name: 'Elevator', tip: 'Step-free ride between many floors.' },
  doorway: { name: 'Doorway', tip: 'Links a building entrance or bridge to another floor.' },
};

const WALLED_ROOM = {
  name: 'Room with walls',
  tip: 'A room with walls and a door gap facing the walkway, on a thin floor. Good for shops and offices.',
};

interface BlockEntry { type: BlockType; preset: DrawPreset }

const BLOCK_SECTIONS: { heading: string; items: BlockEntry[] }[] = [
  { heading: 'Places', items: [{ type: 'room', preset: null }, { type: 'room', preset: 'walledRoom' }, { type: 'kiosk', preset: null }, { type: 'marker', preset: null }] },
  { heading: 'Paths', items: [{ type: 'walkway', preset: null }, { type: 'doorway', preset: null }] },
  { heading: 'Between floors', items: [{ type: 'stairs', preset: null }, { type: 'escalator', preset: null }, { type: 'elevator', preset: null }] },
  { heading: 'Barriers', items: [{ type: 'obstacle', preset: null }, { type: 'wall', preset: null }] },
];

const blockName = (type: BlockType, preset: DrawPreset = null) =>
  preset === 'walledRoom' && type === 'room' ? WALLED_ROOM.name : INFO[type].name;

const swatchClass = (type: BlockType, preset: DrawPreset = null) =>
  preset === 'walledRoom' && type === 'room'
    ? 'block-btn__swatch block-btn__swatch--room-walls'
    : `block-btn__swatch block-btn__swatch--${type}`;

const SHAPE_ICON = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;

interface PendingDrag {
  type: BlockType;
  preset: DrawPreset;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
}

/** Floating bottom bar over the scene: Mode (Draw / Drag), Blocks menu, Shape, Floor switcher, and drag-to-place. */
export class Palette {
  private el: HTMLElement;
  private hint: HTMLElement;
  private tools: EditorTools;
  private modeButtons = new Map<PlaceMode, HTMLButtonElement>();
  private snapBtn: HTMLButtonElement;
  private blockToggle: HTMLButtonElement;
  private blocksMenu: HTMLElement;
  private blockEntries: { el: HTMLButtonElement; type: BlockType; preset: DrawPreset }[] = [];
  private blockMenuItems: HTMLButtonElement[] = [];
  private shapeGroup: HTMLElement;
  private shapeToggle: HTMLButtonElement;
  private shapeMenu: HTMLElement;
  private shapeButtons = new Map<PickableShape, HTMLButtonElement>();
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  readonly floorMenu: HTMLElement;
  private floorSwitch: HTMLElement;
  private floorName: HTMLButtonElement;
  private floorLabel: HTMLElement;
  private dragPill: HTMLElement;
  private drag: PendingDrag | null = null;
  private suppressClick = false;

  constructor(el: HTMLElement, hint: HTMLElement, tools: EditorTools) {
    this.el = el;
    this.hint = hint;
    this.tools = tools;
    this.floorMenu = h('div', { class: 'floor-switch__menu', hidden: true });
    this.floorLabel = h('span', { class: 'floor-switch__label' });
    this.floorName = h('button', {
      class: 'btn floor-switch__name',
      type: 'button',
      title: 'Floors',
      'aria-haspopup': 'true',
      'aria-expanded': 'false',
      onclick: () => (this.floorMenu.hidden ? this.openFloors() : this.closeFloors()),
    }, this.floorLabel) as HTMLButtonElement;

    // 1. Mode: Draw | Place segmented switch (keeps stored 'drag' value).
    const modeBtn = (mode: PlaceMode, label: string, tip: string) => {
      const b = h('button', {
        class: 'seg__btn', type: 'button', text: label, title: tip, 'aria-pressed': 'false',
        onclick: () => store.setPlaceMode(mode),
      }) as HTMLButtonElement;
      this.modeButtons.set(mode, b);
      return b;
    };
    const modeGroup = h('div', { class: 'seg palette__mode', role: 'group', 'aria-label': 'Placement mode' },
      modeBtn('draw', 'Draw', 'Pick a block, then drag on the floor to draw it'),
      modeBtn('drag', 'Place', 'Pick a block, then click the floor to place it'));

    this.snapBtn = h('button', {
      class: 'btn palette__snap',
      type: 'button',
      text: 'Snap',
      title: 'Snap to centres and edges (hold Alt to skip)',
      'aria-pressed': String(store.snap),
      onclick: () => store.setSnap(!store.snap),
    }) as HTMLButtonElement;

    // 2. Blocks: one button + sectioned menu above it.
    this.blocksMenu = h('div', { class: 'block-menu', role: 'menu', 'aria-label': 'Blocks', hidden: true },
      ...BLOCK_SECTIONS.map((sec) =>
        h('div', { class: 'block-menu__section', role: 'group', 'aria-label': sec.heading },
          h('div', { class: 'block-menu__heading', text: sec.heading }),
          ...sec.items.map(({ type: t, preset }) => {
            const isWalled = preset === 'walledRoom';
            const key = isWalled ? null : String((BLOCK_TYPES.indexOf(t) + 1) % 10);
            const item = h('button', {
              class: 'block-menu__item', type: 'button', role: 'menuitemradio',
              title: isWalled ? WALLED_ROOM.tip : INFO[t].tip,
              onclick: () => {
                if (this.suppressClick) return;
                this.pickBlockType(t, preset);
              },
              onpointerdown: (e: PointerEvent) => this.onDragStart(t, preset, e),
            },
              h('span', { class: 'block-menu__swatch' },
                h('span', { class: swatchClass(t, preset), style: `--c:${TYPE_DEFAULTS[t].color}` })),
              h('span', { class: 'block-menu__name', text: blockName(t, preset) }),
              ...(key ? [h('kbd', { text: key })] : [])) as HTMLButtonElement;
            this.blockEntries.push({ el: item, type: t, preset });
            this.blockMenuItems.push(item);
            return item;
          }))));
    this.blockToggle = h('button', {
      class: 'block-pick', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => {
        if (this.suppressClick) return;
        this.blocksMenu.hidden ? this.openBlocks() : this.closeBlocks();
      },
      onpointerdown: (e: PointerEvent) => this.onDragStart(store.drawType, store.drawPreset, e),
    }) as HTMLButtonElement;

    // 3. Shape: today's shape picker, hidden for point types.
    this.shapeMenu = h('div', { class: 'shape-menu', role: 'menu', 'aria-label': 'Shape of new blocks', hidden: true },
      ...BLOCK_SHAPES.map(({ value, label }) => {
        const b = h('button', {
          class: 'shape-menu__item', type: 'button', role: 'menuitemradio',
          onclick: () => { store.setDrawShape(value); this.closeShapes(true); },
        }, icon(SHAPE_ICON[value]), h('span', { text: label })) as HTMLButtonElement;
        this.shapeButtons.set(value, b);
        return b;
      }));
    this.shapeToggle = h('button', {
      class: 'shape-pick', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => (this.shapeMenu.hidden ? this.openShapes() : this.closeShapes()),
    }) as HTMLButtonElement;
    this.shapeGroup = h('div', { class: 'palette__shapes' }, this.shapeToggle);

    // Floating menus and drag chip live on body so backdrop-filter / overflow-x on the pill bar never clip or shift fixed coordinates.
    this.dragPill = h('div', { class: 'drag-pill', hidden: true });
    document.body.append(this.blocksMenu, this.shapeMenu, this.floorMenu, this.dragPill);

    document.addEventListener('pointerdown', (e) => {
      const target = e.target as Node;
      if (!this.blocksMenu.hidden && !this.blockToggle.contains(target) && !this.blocksMenu.contains(target)) this.closeBlocks();
      if (!this.shapeMenu.hidden && !this.shapeToggle.contains(target) && !this.shapeMenu.contains(target)) this.closeShapes();
      if (!this.floorMenu.hidden && !this.floorName.contains(target) && !this.floorMenu.contains(target)) this.closeFloors();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.floorMenu.hidden) {
        e.stopPropagation();
        this.closeFloors(true);
      }
    });

    this.blocksMenu.addEventListener('keydown', (e) => {
      const items = this.blockMenuItems;
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { e.stopPropagation(); this.closeBlocks(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      } else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1]?.focus(); }
    });

    this.shapeMenu.addEventListener('keydown', (e) => {
      const items = [...this.shapeButtons.values()];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { e.stopPropagation(); this.closeShapes(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    });

    // 4. Floor switcher.
    this.floorSwitch = h('div', { class: 'floor-switch' },
      h('button', { class: 'btn btn--icon', type: 'button', title: 'Floor below (Page Down)', 'aria-label': 'Floor below', onclick: () => store.stepFloor(-1) }, icon('down')),
      this.floorName,
      h('button', { class: 'btn btn--icon', type: 'button', title: 'Floor above (Page Up)', 'aria-label': 'Floor above', onclick: () => store.stepFloor(1) }, icon('up')));

    // 5. Phones: Move / Scale / Rotate tool buttons stay in the bar.
    const tool = (t: Tool, ic: Parameters<typeof icon>[0], label: string) => {
      const b = h('button', { class: 'tool-btn', type: 'button', title: label, 'aria-label': label, onclick: () => store.setTool(t) }, icon(ic)) as HTMLButtonElement;
      this.toolButtons.set(t, b);
      return b;
    };
    const mobileTools = h('div', { class: 'palette__tools mobile-only', role: 'toolbar', 'aria-label': 'Transform tools' },
      tool('move', 'move', 'Move'), tool('scale', 'scale', 'Scale'), tool('rotate', 'rotate', 'Rotate'));

    this.el.replaceChildren(
      modeGroup,
      this.snapBtn,
      h('span', { class: 'palette__sep', 'aria-hidden': 'true' }),
      this.blockToggle,
      this.shapeGroup,
      h('span', { class: 'palette__sep', 'aria-hidden': 'true' }),
      this.floorSwitch,
      mobileTools,
    );

    store.on('activeFloor', () => {
      if (!this.floorMenu.dataset.keepOpen) this.closeFloors();
    });
    for (const ev of ['tool', 'activeFloor', 'mode', 'map', 'view'] as const) store.on(ev, () => this.sync());
    onSettings(() => this.sync());
    this.tools.onPlaceState(() => this.sync());
    this.sync();
  }

  private pickBlockType(t: BlockType, preset: DrawPreset = null) {
    const nextPreset = t === 'room' ? preset : null;
    const activeBuild = store.tool === 'draw' || store.tool === 'place';
    if (activeBuild && store.drawType === t && store.drawPreset === nextPreset) {
      store.setTool('move');
    } else {
      store.pickBlock(t, preset);
    }
    this.closeBlocks(true);
  }

  private placeMenuAbove(menu: HTMLElement, anchor: HTMLElement, align: 'left' | 'right' = 'left') {
    const r = anchor.getBoundingClientRect();
    const top = Math.min(r.top, this.el.getBoundingClientRect().top);
    menu.style.bottom = `${innerHeight - top + 8}px`;
    menu.style.maxHeight = `${Math.max(160, top - 16)}px`;
    menu.style.left = '';
    menu.hidden = false;
    const width = menu.offsetWidth || 200;
    const left = align === 'right' ? r.right - width : r.left;
    menu.style.left = `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`;
  }

  private openBlocks() {
    this.closeShapes();
    this.closeFloors();
    this.placeMenuAbove(this.blocksMenu, this.blockToggle);
    this.blockToggle.setAttribute('aria-expanded', 'true');
    this.blockEntries.find((x) => x.type === store.drawType && x.preset === store.drawPreset)?.el.focus();
  }

  private closeBlocks(refocus = false) {
    if (this.blocksMenu.hidden) return;
    this.blocksMenu.hidden = true;
    this.blockToggle.setAttribute('aria-expanded', 'false');
    if (refocus) this.blockToggle.focus();
  }

  private openShapes() {
    this.closeBlocks();
    this.closeFloors();
    this.placeMenuAbove(this.shapeMenu, this.shapeToggle);
    this.shapeToggle.setAttribute('aria-expanded', 'true');
    this.shapeButtons.get(store.drawShape)?.focus();
  }

  private closeShapes(refocus = false) {
    if (this.shapeMenu.hidden) return;
    this.shapeMenu.hidden = true;
    this.shapeToggle.setAttribute('aria-expanded', 'false');
    if (refocus) this.shapeToggle.focus();
  }

  private openFloors() {
    if (this.floorName.disabled) return;
    this.closeBlocks();
    this.closeShapes();
    this.placeMenuAbove(this.floorMenu, this.floorSwitch, 'right');
    this.floorName.setAttribute('aria-expanded', 'true');
    (this.floorMenu.querySelector<HTMLElement>('.is-active .floor-toggle__name')
      ?? this.floorMenu.querySelector<HTMLElement>('button'))?.focus();
  }

  private closeFloors(refocus = false) {
    if (this.floorMenu.hidden) return;
    this.floorMenu.hidden = true;
    this.floorName.setAttribute('aria-expanded', 'false');
    if (refocus) this.floorName.focus();
  }

  // ── Drag to place (Drag mode) ────────────────────────────
  private onDragStart(type: BlockType, preset: DrawPreset, e: PointerEvent) {
    if (store.mode !== 'edit' || store.placeMode !== 'drag') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.cancelDrag();
    this.drag = { type, preset, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false };
    window.addEventListener('pointermove', this.onDragMove);
    window.addEventListener('pointerup', this.onDragUp);
    window.addEventListener('pointercancel', this.onDragCancel);
    window.addEventListener('keydown', this.onDragKeyDown, true);
  }

  private onDragMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) <= DRAG_THRESHOLD) return;
      d.active = true;
      this.suppressClick = true;
      this.syncMode();
      this.closeBlocks();
      this.closeShapes();
      this.closeFloors();
      store.setDrawType(d.type, d.preset);
      // Capture on the always-visible Blocks button so hiding the menu never drops capture.
      try { this.blockToggle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      document.body.classList.add('is-dragging-block');
      this.dragPill.replaceChildren(
        h('span', { class: swatchClass(d.type, d.preset), style: `--c:${TYPE_DEFAULTS[d.type].color}` }),
        h('span', { text: blockName(d.type, d.preset) }),
      );
      this.dragPill.hidden = false;
    }
    this.dragPill.style.left = `${e.clientX}px`;
    this.dragPill.style.top = `${e.clientY}px`;
    const spot = this.tools.ghostAt(d.type, e, false);
    this.dragPill.classList.toggle('is-ok', !!spot?.fit.ok);
    this.dragPill.classList.toggle('is-bad', !!spot && !spot.fit.ok);
    const reason = spot && !spot.fit.ok && store.map ? fitMessage(store.map, spot.fit) : '';
    this.dragPill.replaceChildren(
      h('span', { class: swatchClass(d.type, d.preset), style: `--c:${TYPE_DEFAULTS[d.type].color}` }),
      h('span', { text: blockName(d.type, d.preset) }),
      ...(reason ? [h('span', { class: 'drag-pill__reason', text: reason })] : []),
    );
  };

  private onDragUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const wasActive = d.active;
    const { type, preset } = d;
    const spot = wasActive ? this.tools.ghostAt(type, e, false) : null;
    this.cleanupDrag(d.pointerId);
    if (!wasActive) return;
    window.setTimeout(() => { this.suppressClick = false; }, 0);
    if (!spot || !store.map) return;
    if (!spot.fit.ok) {
      toast(fitMessage(store.map, spot.fit));
      if (store.tool === 'place' && e.pointerType !== 'touch') this.tools.ghostAt(store.drawType, e, true);
      return;
    }
    if (spot.floorId !== store.activeFloorId) store.setActiveFloor(spot.floorId);
    const block = store.addBlock(type, spot.floorId, spot.x, spot.y, spot.w, spot.h, spot.rotation);
    if (block.type === 'doorway') {
      const partner = store.linkedBlocks(block)[0];
      if (partner) toast(`Linked to ${store.floorTitle(partner.floorId)}`);
    }
    store.setTool('place', type, preset);
    if (e.pointerType !== 'touch') this.tools.ghostAt(type, e, true);
  };

  private onDragCancel = (e: PointerEvent) => {
    if (this.drag && e.pointerId === this.drag.pointerId) this.cancelDrag();
  };

  private onDragKeyDown = (e: KeyboardEvent) => {
    if (!this.drag?.active || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.cancelDrag();
  };

  private cancelDrag() {
    if (!this.drag) return;
    const wasActive = this.drag.active;
    this.cleanupDrag(this.drag.pointerId);
    if (wasActive) window.setTimeout(() => { this.suppressClick = false; }, 0);
  }

  private cleanupDrag(pointerId: number) {
    const type = this.drag?.type ?? store.drawType;
    this.drag = null;
    this.syncMode();
    this.tools.ghostAt(type, null);
    this.dragPill.hidden = true;
    this.dragPill.classList.remove('is-ok', 'is-bad');
    document.body.classList.remove('is-dragging-block');
    try {
      if (this.blockToggle.hasPointerCapture(pointerId)) this.blockToggle.releasePointerCapture(pointerId);
    } catch { /* ignore */ }
    window.removeEventListener('pointermove', this.onDragMove);
    window.removeEventListener('pointerup', this.onDragUp);
    window.removeEventListener('pointercancel', this.onDragCancel);
    window.removeEventListener('keydown', this.onDragKeyDown, true);
  }

  private syncMode() {
    const placing = (store.mode === 'edit' && (store.tool === 'draw' || store.tool === 'place')) || !!this.drag?.active;
    this.modeButtons.forEach((b, m) => {
      const chosen = store.placeMode === m;
      b.classList.toggle('is-active', chosen && placing);
      b.classList.toggle('is-chosen', chosen && !placing);
      b.setAttribute('aria-pressed', String(chosen));
    });
  }

  private sync() {
    if (store.mode !== 'edit') {
      this.closeBlocks();
      this.closeShapes();
      this.closeFloors();
      this.cancelDrag();
    }
    const drawing = store.mode === 'edit' && store.tool === 'draw';
    const placing = store.mode === 'edit' && store.tool === 'place';
    const building = drawing || placing;
    const dragMode = store.placeMode === 'drag';

    this.syncMode();
    this.snapBtn.classList.toggle('is-active', store.snap);
    this.snapBtn.setAttribute('aria-pressed', String(store.snap));

    const curType = store.drawType;
    const curPreset = store.drawPreset;
    const curName = blockName(curType, curPreset);
    this.blockToggle.replaceChildren(
      h('span', { class: 'block-pick__swatch' },
        h('span', { class: swatchClass(curType, curPreset), style: `--c:${TYPE_DEFAULTS[curType].color}` })),
      h('span', { class: 'block-pick__name', text: curName }),
      icon('up', 'icon block-pick__chev'),
    );
    this.blockToggle.classList.toggle('is-active', building);
    this.blockToggle.classList.toggle('is-draggable', dragMode);
    this.blockToggle.title = dragMode
      ? `${curName}: click to pick a block, or drag onto the floor`
      : `${curName}: click to choose a block type`;
    this.blockToggle.setAttribute('aria-label', `Block: ${curName}`);

    this.blocksMenu.classList.toggle('is-draggable', dragMode);
    for (const { el, type, preset } of this.blockEntries) {
      const active = store.drawType === type && store.drawPreset === preset;
      el.classList.toggle('is-active', active);
      el.classList.toggle('is-drawing', building && active);
      el.setAttribute('aria-checked', String(active));
    }

    this.toolButtons.forEach((b, t) => b.classList.toggle('is-active', store.mode === 'edit' && store.tool === t));

    this.shapeButtons.forEach((b, s) => {
      b.classList.toggle('is-active', store.drawShape === s);
      b.setAttribute('aria-checked', String(store.drawShape === s));
    });
    const currentShape = BLOCK_SHAPES.find((s) => s.value === store.drawShape)!;
    this.shapeToggle.replaceChildren(icon(SHAPE_ICON[currentShape.value]), icon('up', 'icon shape-pick__chev'));
    this.shapeToggle.title = `New blocks: ${currentShape.label.toLowerCase()}`;
    this.shapeToggle.setAttribute('aria-label', `Shape of new blocks: ${currentShape.label}`);
    // Screens and markers are pins: no outline to pick.
    const hideShape = isPoint(curType);
    this.shapeGroup.hidden = hideShape;
    if (hideShape) this.closeShapes();

    const floor = store.activeFloor();
    const hasManyFloors = (store.map?.floors.length ?? 0) >= 2;
    this.floorLabel.textContent = floor ? store.floorTitle(floor.id) : '—';
    this.floorName.disabled = !hasManyFloors;
    if (!hasManyFloors) this.closeFloors();

    const keys = (...parts: (string | [string])[]) =>
      parts.map((p) => (Array.isArray(p) ? h('kbd', { text: p[0] }) : document.createTextNode(p)));
    const placeModeIdle = store.mode === 'edit' && dragMode && !building;
    const touch = COARSE || this.tools.isTouchMode;
    let content: Node[];
    if (touch) {
      content = keys(
        store.mode === 'play' ? 'Tap a room for the start, then the destination'
        : drawing ? (isPoint(curType) ? `Tap a walkway to place a ${INFO[curType].name.toLowerCase()} · tap ${INFO[curType].name} again to stop` : `Drag on ${floor?.name ?? 'the floor'} to draw · tap the block again to stop`)
        : placing ? `Tap to move the ${curName.toLowerCase()} · Place to drop it`
        : placeModeIdle ? 'Pick a block to place it'
        : '1 finger orbit · 2 fingers pan, pinch zoom, twist rotate · tap to select');
    } else if (store.mode === 'play') {
      content = keys('Click a room to set the start, then another for the destination · ', ['Ctrl P'], ' stop');
    } else if (drawing) {
      content = isPoint(curType)
        ? keys(`Click a walkway to place a ${curName.toLowerCase()} · `, ['Esc'], ' stop')
        : keys(`Drag on ${floor?.name ?? 'the floor'} to draw a ${curName.toLowerCase()} · `, ['Esc'], ' stop drawing');
    } else if (placing) {
      content = keys(`Click to place a ${curName.toLowerCase()} · `, ['Esc'], ' stop');
    } else if (placeModeIdle) {
      content = keys('Pick a block to place it');
    } else {
      const { leftDrag, rightDrag } = getSettings();
      const other = leftDrag === 'pan' ? 'orbit' : 'pan';
      const right: (string | [string])[] = rightDrag === 'look' ? [['Right'], '-drag look, +', ['WASD'], ' fly · '] : [['Right'], `-drag ${rightDrag} · `];
      content = keys(['Drag'], ` ${leftDrag} · `, ['Alt'], `+drag ${other} · `, ...right, ['Scroll'], ' zoom · ', ['F'], ' focus');
    }
    this.hint.replaceChildren(...content);
  }
}
