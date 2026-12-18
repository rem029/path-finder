import { store } from '../core/store.ts';
import type { BlockType } from '../core/types.ts';
import { BLOCK_SHAPES } from '../core/blockShape.ts';
import type { PickableShape } from '../core/blockShape.ts';
import { BLOCK_TYPES, TYPE_DEFAULTS, isPoint } from '../core/types.ts';
import { h, icon } from './dom.ts';
import type { Tool } from '../core/store.ts';

const COARSE = window.matchMedia('(pointer: coarse)').matches;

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

/** Bottom bar under the scene: block types to draw, active floor switcher and a contextual hint. */
export class Palette {
  private el: HTMLElement;
  private buttons = new Map<BlockType, HTMLButtonElement>();
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private shapeButtons = new Map<PickableShape, HTMLButtonElement>();
  private shapeGroup: HTMLElement;
  private shapeToggle: HTMLButtonElement;
  private shapeMenu: HTMLElement;
  private floorName: HTMLElement;
  private hint: HTMLElement;

  constructor(el: HTMLElement, hint: HTMLElement) {
    this.el = el;
    this.hint = hint;
    this.floorName = h('span', { class: 'floor-switch__name' });
    const blocks = BLOCK_TYPES.map((t, i) => {
      const key = String((i + 1) % 10);
      const b = h('button', {
        class: 'block-btn', title: `${INFO[t].name} (${key}): ${INFO[t].tip}`,
        onclick: () => (store.tool === 'draw' && store.drawType === t ? store.setTool('move') : store.setTool('draw', t)),
      },
        h('span', { class: `block-btn__swatch block-btn__swatch--${t}`, style: `--c:${TYPE_DEFAULTS[t].color}` }),
        h('span', { class: 'block-btn__name', text: INFO[t].name }),
        h('kbd', { text: key })) as HTMLButtonElement;
      b.setAttribute('aria-label', `Draw ${INFO[t].name.toLowerCase()}`);
      this.buttons.set(t, b);
      return b;
    });
    const tool = (t: Tool, ic: Parameters<typeof icon>[0], label: string) => {
      const b = h('button', { class: 'tool-btn', title: label, 'aria-label': label, onclick: () => store.setTool(t) }, icon(ic)) as HTMLButtonElement;
      this.toolButtons.set(t, b);
      return b;
    };
    const shapeIcon = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;
    // One compact button showing the shape of new blocks; it opens a small menu of shapes.
    this.shapeMenu = h('div', { class: 'shape-menu', role: 'menu', 'aria-label': 'Shape of new blocks', hidden: true },
      ...BLOCK_SHAPES.map(({ value, label }) => {
        const b = h('button', {
          class: 'shape-menu__item', type: 'button', role: 'menuitemradio',
          onclick: () => { store.setDrawShape(value); this.closeShapes(true); },
        }, icon(shapeIcon[value]), h('span', { text: label })) as HTMLButtonElement;
        this.shapeButtons.set(value, b);
        return b;
      }));
    this.shapeToggle = h('button', {
      class: 'shape-pick', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => (this.shapeMenu.hidden ? this.openShapes() : this.closeShapes()),
    }) as HTMLButtonElement;
    this.shapeGroup = h('div', { class: 'palette__shapes' }, this.shapeToggle, this.shapeMenu);
    document.addEventListener('pointerdown', (e) => { if (!this.shapeGroup.contains(e.target as Node)) this.closeShapes(); });
    this.shapeMenu.addEventListener('keydown', (e) => {
      const items = [...this.shapeButtons.values()];
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { e.stopPropagation(); this.closeShapes(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      }
    });
    this.el.replaceChildren(
      h('div', { class: 'palette__tools mobile-only', role: 'toolbar', 'aria-label': 'Transform tools' },
        tool('move', 'move', 'Move'), tool('scale', 'scale', 'Scale'), tool('rotate', 'rotate', 'Rotate')),
      h('div', { class: 'palette__group', role: 'toolbar', 'aria-label': 'Blocks' },
        h('span', { class: 'palette__label', text: 'Draw' }), ...blocks),
      this.shapeGroup,
      h('div', { class: 'floor-switch' },
        h('button', { class: 'btn btn--icon', title: 'Floor below (Page Down)', 'aria-label': 'Floor below', onclick: () => store.stepFloor(-1) }, icon('down')),
        this.floorName,
        h('button', { class: 'btn btn--icon', title: 'Floor above (Page Up)', 'aria-label': 'Floor above', onclick: () => store.stepFloor(1) }, icon('up'))),
    );
    for (const ev of ['tool', 'activeFloor', 'mode', 'map'] as const) store.on(ev, () => this.sync());
    this.sync();
  }

  private openShapes() {
    const r = this.shapeToggle.getBoundingClientRect();
    this.shapeMenu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 168))}px`;
    this.shapeMenu.style.bottom = `${innerHeight - r.top + 6}px`;
    this.shapeMenu.hidden = false;
    this.shapeToggle.setAttribute('aria-expanded', 'true');
    this.shapeButtons.get(store.drawShape)?.focus();
  }

  private closeShapes(refocus = false) {
    if (this.shapeMenu.hidden) return;
    this.shapeMenu.hidden = true;
    this.shapeToggle.setAttribute('aria-expanded', 'false');
    if (refocus) this.shapeToggle.focus();
  }

  private sync() {
    const drawing = store.mode === 'edit' && store.tool === 'draw';
    this.buttons.forEach((b, t) => {
      b.classList.toggle('is-active', drawing && store.drawType === t);
      b.setAttribute('aria-pressed', String(drawing && store.drawType === t));
    });
    this.toolButtons.forEach((b, t) => b.classList.toggle('is-active', store.mode === 'edit' && store.tool === t));
    this.shapeButtons.forEach((b, s) => {
      b.classList.toggle('is-active', store.drawShape === s);
      b.setAttribute('aria-checked', String(store.drawShape === s));
    });
    const current = BLOCK_SHAPES.find((s) => s.value === store.drawShape)!;
    const shapeIcon = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;
    this.shapeToggle.replaceChildren(icon(shapeIcon[current.value]), icon('up', 'icon shape-pick__chev'));
    this.shapeToggle.title = `New blocks: ${current.label.toLowerCase()}`;
    this.shapeToggle.setAttribute('aria-label', `Shape of new blocks: ${current.label}`);
    // Screens and markers are pins: no outline to pick.
    this.shapeGroup.hidden = drawing && isPoint(store.drawType);
    const floor = store.activeFloor();
    this.floorName.textContent = floor ? store.floorTitle(floor.id) : '—';

    const keys = (...parts: (string | [string])[]) =>
      parts.map((p) => (Array.isArray(p) ? h('kbd', { text: p[0] }) : document.createTextNode(p)));
    let content: Node[];
    if (COARSE) {
      content = keys(
        store.mode === 'play' ? 'Tap a room for the start, then the destination'
        : drawing ? (isPoint(store.drawType) ? `Tap a walkway to place a ${INFO[store.drawType].name.toLowerCase()} · tap ${INFO[store.drawType].name} again to stop` : `Drag on ${floor?.name ?? 'the floor'} to draw · tap the block again to stop`)
        : '1 finger orbit · 2 fingers pan, pinch zoom, twist rotate · tap to select');
    } else if (store.mode === 'play') {
      content = keys('Click a room to set the start, then another for the destination · ', ['Ctrl P'], ' stop');
    } else if (drawing) {
      content = isPoint(store.drawType)
        ? keys(`Click a walkway to place a ${INFO[store.drawType].name.toLowerCase()} · `, ['Esc'], ' stop')
        : keys(`Drag on ${floor?.name ?? 'the floor'} to draw a ${INFO[store.drawType].name.toLowerCase()} · `, ['Esc'], ' stop drawing');
    } else {
      content = keys(['Drag'], ' pan · ', ['Alt'], '+drag orbit · ', ['Right'], '-drag look, +', ['WASD'], ' fly · ', ['Scroll'], ' zoom · ', ['F'], ' focus');
    }
    this.hint.replaceChildren(...content);
  }
}
