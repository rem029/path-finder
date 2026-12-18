import { store } from '../core/store.ts';
import type { PlaceMode, Tool } from '../core/store.ts';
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

const BLOCK_SECTIONS: { heading: string; types: BlockType[] }[] = [
  { heading: 'Places', types: ['room', 'kiosk', 'marker'] },
  { heading: 'Paths', types: ['walkway', 'doorway'] },
  { heading: 'Between floors', types: ['stairs', 'escalator', 'elevator'] },
  { heading: 'Barriers', types: ['obstacle', 'wall'] },
];

const SHAPE_ICON = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;

interface PendingDrag {
  type: BlockType;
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
  private blockToggle: HTMLButtonElement;
  private blocksMenu: HTMLElement;
  private blockButtons = new Map<BlockType, HTMLButtonElement>();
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

    // 1. Mode: Draw | Drag segmented switch.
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
      modeBtn('drag', 'Drag', 'Drag a block from the bar onto the floor'));

    // 2. Blocks: one button + sectioned menu above it.
    this.blocksMenu = h('div', { class: 'block-menu', role: 'menu', 'aria-label': 'Blocks', hidden: true },
      ...BLOCK_SECTIONS.map((sec) =>
        h('div', { class: 'block-menu__section', role: 'group', 'aria-label': sec.heading },
          h('div', { class: 'block-menu__heading', text: sec.heading }),
          ...sec.types.map((t) => {
            const key = String((BLOCK_TYPES.indexOf(t) + 1) % 10);
            const item = h('button', {
              class: 'block-menu__item', type: 'button', role: 'menuitemradio', title: INFO[t].tip,
              onclick: () => {
                if (this.suppressClick) return;
                this.pickBlockType(t);
              },
              onpointerdown: (e: PointerEvent) => this.onDragStart(t, e),
            },
              h('span', { class: 'block-menu__swatch' },
                h('span', { class: `block-btn__swatch block-btn__swatch--${t}`, style: `--c:${TYPE_DEFAULTS[t].color}` })),
              h('span', { class: 'block-menu__name', text: INFO[t].name }),
              h('kbd', { text: key })) as HTMLButtonElement;
            this.blockButtons.set(t, item);
            this.blockMenuItems.push(item);
            return item;
          }))));
    this.blockToggle = h('button', {
      class: 'block-pick', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => {
        if (this.suppressClick) return;
        this.blocksMenu.hidden ? this.openBlocks() : this.closeBlocks();
      },
      onpointerdown: (e: PointerEvent) => this.onDragStart(store.drawType, e),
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
    for (const ev of ['tool', 'activeFloor', 'mode', 'map'] as const) store.on(ev, () => this.sync());
    this.sync();
  }

  private pickBlockType(t: BlockType) {
    if (store.placeMode === 'drag') {
      store.setDrawType(t);
    } else if (store.tool === 'draw' && store.drawType === t) {
      store.setTool('move');
    } else {
      store.setTool('draw', t);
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
    this.blockButtons.get(store.drawType)?.focus();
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
  private onDragStart(type: BlockType, e: PointerEvent) {
    if (store.mode !== 'edit' || store.placeMode !== 'drag') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.cancelDrag();
    this.drag = { type, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false };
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
      store.setDrawType(d.type);
      // Capture on the always-visible Blocks button so hiding the menu never drops capture.
      try { this.blockToggle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      document.body.classList.add('is-dragging-block');
      this.dragPill.replaceChildren(
        h('span', { class: `block-btn__swatch block-btn__swatch--${d.type}`, style: `--c:${TYPE_DEFAULTS[d.type].color}` }),
        h('span', { text: INFO[d.type].name }),
      );
      this.dragPill.hidden = false;
    }
    this.dragPill.style.left = `${e.clientX}px`;
    this.dragPill.style.top = `${e.clientY}px`;
    this.tools.dragGhost(d.type, e);
  };

  private onDragUp = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const wasActive = d.active;
    const type = d.type;
    const spot = wasActive ? this.tools.dragGhost(type, e) : null;
    this.cleanupDrag(d.pointerId);
    if (!wasActive) return;
    window.setTimeout(() => { this.suppressClick = false; }, 0);
    if (!spot || !store.activeFloorId) return;
    const block = store.addBlock(type, store.activeFloorId, spot.x, spot.y, spot.w, spot.h);
    if (block.type === 'doorway') {
      const partner = store.linkedBlocks(block)[0];
      if (partner) toast(`Linked to ${store.floorTitle(partner.floorId)}`);
    }
    if (store.tool !== 'move') store.setTool('move');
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
    this.tools.dragGhost(type, null);
    this.dragPill.hidden = true;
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
    const placing = (store.mode === 'edit' && store.tool === 'draw') || !!this.drag?.active;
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
    const dragMode = store.placeMode === 'drag';

    this.syncMode();

    const curType = store.drawType;
    this.blockToggle.replaceChildren(
      h('span', { class: 'block-pick__swatch' },
        h('span', { class: `block-btn__swatch block-btn__swatch--${curType}`, style: `--c:${TYPE_DEFAULTS[curType].color}` })),
      h('span', { class: 'block-pick__name', text: INFO[curType].name }),
      icon('up', 'icon block-pick__chev'),
    );
    this.blockToggle.classList.toggle('is-active', drawing);
    this.blockToggle.classList.toggle('is-draggable', dragMode);
    this.blockToggle.title = dragMode
      ? `${INFO[curType].name}: drag onto the floor, or click to pick another block`
      : `${INFO[curType].name}: click to choose a block type`;
    this.blockToggle.setAttribute('aria-label', `Block: ${INFO[curType].name}`);

    this.blocksMenu.classList.toggle('is-draggable', dragMode);
    this.blockButtons.forEach((b, t) => {
      const active = store.drawType === t;
      b.classList.toggle('is-active', active);
      b.classList.toggle('is-drawing', drawing && active);
      b.setAttribute('aria-checked', String(active));
    });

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
    const draggingHint = store.mode === 'edit' && dragMode && !drawing;
    let content: Node[];
    if (COARSE) {
      content = keys(
        store.mode === 'play' ? 'Tap a room for the start, then the destination'
        : drawing ? (isPoint(curType) ? `Tap a walkway to place a ${INFO[curType].name.toLowerCase()} · tap ${INFO[curType].name} again to stop` : `Drag on ${floor?.name ?? 'the floor'} to draw · tap the block again to stop`)
        : draggingHint ? 'Drag a block from the bar onto the floor'
        : '1 finger orbit · 2 fingers pan, pinch zoom, twist rotate · tap to select');
    } else if (store.mode === 'play') {
      content = keys('Click a room to set the start, then another for the destination · ', ['Ctrl P'], ' stop');
    } else if (drawing) {
      content = isPoint(curType)
        ? keys(`Click a walkway to place a ${INFO[curType].name.toLowerCase()} · `, ['Esc'], ' stop')
        : keys(`Drag on ${floor?.name ?? 'the floor'} to draw a ${INFO[curType].name.toLowerCase()} · `, ['Esc'], ' stop drawing');
    } else if (draggingHint) {
      content = keys(`Drag a block from the bar onto ${floor?.name ?? 'the floor'}`);
    } else {
      content = keys(['Drag'], ' pan · ', ['Alt'], '+drag orbit · ', ['Right'], '-drag look, +', ['WASD'], ' fly · ', ['Scroll'], ' zoom · ', ['F'], ' focus');
    }
    this.hint.replaceChildren(...content);
  }
}
