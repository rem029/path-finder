import { store } from '../core/store.ts';
import type { BlockType } from '../core/types.ts';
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
};

/** Bottom bar under the scene: block types to draw, active floor switcher and a contextual hint. */
export class Palette {
  private el: HTMLElement;
  private buttons = new Map<BlockType, HTMLButtonElement>();
  private toolButtons = new Map<Tool, HTMLButtonElement>();
  private floorName: HTMLElement;
  private hint: HTMLElement;

  constructor(el: HTMLElement, hint: HTMLElement) {
    this.el = el;
    this.hint = hint;
    this.floorName = h('span', { class: 'floor-switch__name' });
    const blocks = BLOCK_TYPES.map((t, i) => {
      const b = h('button', {
        class: 'block-btn', title: `${INFO[t].name} (${i + 1}): ${INFO[t].tip}`,
        onclick: () => (store.tool === 'draw' && store.drawType === t ? store.setTool('move') : store.setTool('draw', t)),
      },
        h('span', { class: `block-btn__swatch block-btn__swatch--${t}`, style: `--c:${TYPE_DEFAULTS[t].color}` }),
        h('span', { class: 'block-btn__name', text: INFO[t].name }),
        h('kbd', { text: String(i + 1) })) as HTMLButtonElement;
      b.setAttribute('aria-label', `Draw ${INFO[t].name.toLowerCase()}`);
      this.buttons.set(t, b);
      return b;
    });
    const tool = (t: Tool, ic: Parameters<typeof icon>[0], label: string) => {
      const b = h('button', { class: 'tool-btn', title: label, 'aria-label': label, onclick: () => store.setTool(t) }, icon(ic)) as HTMLButtonElement;
      this.toolButtons.set(t, b);
      return b;
    };
    this.el.replaceChildren(
      h('div', { class: 'palette__tools mobile-only', role: 'toolbar', 'aria-label': 'Transform tools' },
        tool('move', 'move', 'Move'), tool('scale', 'scale', 'Scale')),
      h('div', { class: 'palette__group', role: 'toolbar', 'aria-label': 'Blocks' },
        h('span', { class: 'palette__label', text: 'Draw' }), ...blocks),
      h('div', { class: 'floor-switch' },
        h('button', { class: 'btn btn--icon', title: 'Floor below (Page Down)', 'aria-label': 'Floor below', onclick: () => store.stepFloor(-1) }, icon('down')),
        this.floorName,
        h('button', { class: 'btn btn--icon', title: 'Floor above (Page Up)', 'aria-label': 'Floor above', onclick: () => store.stepFloor(1) }, icon('up'))),
    );
    for (const ev of ['tool', 'activeFloor', 'mode', 'map'] as const) store.on(ev, () => this.sync());
    this.sync();
  }

  private sync() {
    const drawing = store.mode === 'edit' && store.tool === 'draw';
    this.buttons.forEach((b, t) => {
      b.classList.toggle('is-active', drawing && store.drawType === t);
      b.setAttribute('aria-pressed', String(drawing && store.drawType === t));
    });
    this.toolButtons.forEach((b, t) => b.classList.toggle('is-active', store.mode === 'edit' && store.tool === t));
    const floor = store.activeFloor();
    this.floorName.textContent = floor?.name ?? '—';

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
