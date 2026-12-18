import * as THREE from 'three';
import { BLOCK_SHAPES } from '../core/blockShape.ts';
import { buildingOf } from '../core/buildings.ts';
import { PLACE_SCALES, store, type Tool } from '../core/store.ts';
import { isConnector, isPoint } from '../core/types.ts';
import type { Viewport } from '../scene/viewport.ts';
import { h, icon, toast } from './dom.ts';
import { isMergeArmed, runMerge } from './mergeAction.ts';

const GAP = 12;
const MARGIN = 8;
const SHAPE_ICON = { rect: 'shapeRect', oval: 'shapeOval', triangle: 'shapeTriangle', hexagon: 'shapeHexagon' } as const;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

/** Floating quick-action bar hovering over the selected block(s) or building (editor only). */
export class QuickBar {
  readonly el: HTMLElement;
  private viewport: Viewport;
  private active = false;
  private raf = 0;
  private lastTransform = '';
  private corner = new THREE.Vector3();

  constructor(viewport: Viewport) {
    this.viewport = viewport;
    this.el = h('div', {
      class: 'quick-bar',
      role: 'toolbar',
      'aria-label': 'Selection actions',
      hidden: true,
    });
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());

    for (const ev of ['selection', 'tool', 'mode', 'map', 'view'] as const) {
      store.on(ev, () => this.rebuild());
    }
    this.viewport.tools.onPlaceState(() => {
      if (store.tool === 'place') this.rebuild();
    });
    this.rebuild();
  }

  private selectedBuilding() {
    const sel = store.selection;
    if (!sel || !store.map) return null;
    if (sel.kind === 'building') return store.building(sel.id);
    if (sel.kind === 'floor') {
      const f = store.floor(sel.id);
      return f ? (buildingOf(store.map, f) ?? null) : null;
    }
    return null;
  }

  private rebuild() {
    if (store.readOnly || store.mode !== 'edit' || store.tool === 'draw' || !store.map) {
      this.deactivate();
      return;
    }

    const btn = (
      ic: Parameters<typeof icon>[0],
      label: string,
      onclick: () => void,
      opts: { active?: boolean; pressed?: boolean; danger?: boolean; disabled?: boolean; title?: string } = {},
    ) => h('button', {
      class: `quick-bar__btn${opts.active ? ' is-active' : ''}${opts.danger ? ' quick-bar__btn--danger' : ''}`,
      type: 'button',
      title: opts.title ?? label,
      'aria-label': label,
      disabled: opts.disabled,
      ...(opts.pressed !== undefined ? { 'aria-pressed': opts.pressed ? 'true' : 'false' } : {}),
      onclick,
    }, icon(ic));

    const groups: HTMLElement[][] = [];

    if (store.tool === 'place') {
      this.el.setAttribute('aria-label', 'Place block');
      this.el.classList.add('quick-bar--place');

      if (this.viewport.tools.isTouchMode) {
        const ok = !!this.viewport.tools.currentTouchGhost?.fit.ok;
        groups.push([h('button', {
          class: `quick-bar__btn quick-bar__btn--place${ok ? '' : ' is-disabled'}`,
          type: 'button',
          title: 'Place',
          'aria-label': 'Place',
          'aria-disabled': String(!ok),
          onclick: () => this.viewport.tools.placeTouchGhost(),
        }, icon('check'), h('span', { text: 'Place' }))]);
      }

      const canTransform = !isPoint(store.drawType) && store.drawType !== 'doorway';
      if (canTransform) {
        const curShapeIdx = Math.max(0, BLOCK_SHAPES.findIndex((s) => s.value === store.drawShape));
        const curShape = BLOCK_SHAPES[curShapeIdx];
        groups.push([
          btn('rotate', 'Turn', () => store.turnPlace(), { title: 'Turn (R)' }),
          btn('minus', 'Smaller', () => store.scalePlace(-1), {
            title: 'Smaller (-)',
            disabled: store.placeScale <= PLACE_SCALES[0],
          }),
          btn('plus', 'Bigger', () => store.scalePlace(1), {
            title: 'Bigger (=)',
            disabled: store.placeScale >= PLACE_SCALES[PLACE_SCALES.length - 1],
          }),
          btn(SHAPE_ICON[curShape.value], `Shape: ${curShape.label}`, () => {
            const next = BLOCK_SHAPES[(curShapeIdx + 1) % BLOCK_SHAPES.length];
            store.setDrawShape(next.value);
            toast(`Shape: ${next.label}`);
          }),
        ]);
      }

      groups.push([
        btn('x', 'Stop placing', () => store.setTool('move'), { title: 'Stop placing (Esc)' }),
      ]);

      this.mountGroups(groups);
      return;
    }

    const sel = store.selection;
    if (!sel) {
      this.deactivate();
      return;
    }

    this.el.setAttribute('aria-label', 'Selection actions');
    this.el.classList.remove('quick-bar--place');

    const toolBtn = (tool: Tool, ic: Parameters<typeof icon>[0], label: string) =>
      btn(ic, label, () => store.setTool(tool), { active: store.tool === tool, pressed: store.tool === tool });

    const snapBtn = () => btn('check', 'Snap to 15°', () => store.setRotateSnap(!store.rotateSnap), {
      active: store.rotateSnap,
      pressed: store.rotateSnap,
    });

    if (sel.kind === 'block' || sel.kind === 'blocks' || sel.kind === 'group') {
      const ids = store.selectedIds();
      if (!ids.length) { this.deactivate(); return; }
      const single = sel.kind === 'block' ? store.block(sel.id) : null;

      // Tools: Move, Scale and Rotate (a single point block, like a marker, only moves;
      // a single doorway on a building floor hugs its wall and cannot be freely rotated).
      const point = !!single && isPoint(single.type);
      const singleFloor = single ? store.floor(single.floorId) : null;
      const buildingDoor = !!single && single.type === 'doorway' && !!singleFloor && !!buildingOf(store.map, singleFloor);
      const canRotate = !point && !buildingDoor;
      const tools: HTMLElement[] = [toolBtn('move', 'move', 'Move')];
      if (single && !point) tools.push(toolBtn('scale', 'scale', 'Scale'));
      if (canRotate) tools.push(toolBtn('rotate', 'rotate', 'Rotate'));
      groups.push(tools);
      if (store.tool === 'rotate' && canRotate) groups.push([snapBtn()]);

      // Duplicate / Group / Ungroup.
      const editBtns: HTMLElement[] = [
        btn('copy', 'Duplicate', () => store.duplicateBlocks(ids)),
      ];
      if (sel.kind === 'blocks' && ids.length >= 2) {
        editBtns.push(btn('folder', 'Group', () => {
          const g = store.groupSelection(ids);
          if (g) toast(`Grouped as “${g.name}”`);
        }));
      } else if (sel.kind === 'group') {
        const group = store.group(sel.id);
        if (group) {
          editBtns.push(btn('ungroup', 'Ungroup', () => {
            store.ungroup(group.id);
            toast(`Ungrouped ${group.name}`);
          }));
        }
      }
      if (ids.length >= 2) {
        const check = store.mergeCheck(ids);
        const mergeBtn = btn('merge', 'Merge', () => runMerge(ids, 'Click Merge again.'), {
          disabled: !check.ok,
          title: check.ok ? 'Merge (Ctrl+M)' : check.reason,
        });
        mergeBtn.dataset.merge = '';
        if (isMergeArmed(ids)) mergeBtn.classList.add('is-armed');
        editBtns.push(mergeBtn);
      }
      groups.push(editBtns);

      // Connector floor links (stairs / escalator / elevator, not doorway).
      if (single && isConnector(single.type) && single.type !== 'doorway') {
        const blockFloor = store.floor(single.floorId);
        const containerId = blockFloor ? (buildingOf(store.map, blockFloor)?.id ?? null) : null;
        const floors = store.floorsIn(containerId);
        const idx = floors.findIndex((f) => f.id === single.floorId);
        const linkedFloors = new Set(store.linkedBlocks(single).map((x) => x.floorId));
        const above = floors[idx + 1];
        const below = floors[idx - 1];
        const connBtns: HTMLElement[] = [];
        if (above && !linkedFloors.has(above.id)) {
          connBtns.push(btn('up', `Add on ${above.name}`, () => store.addLinkedConnector(single.id, 1)));
        }
        if (below && !linkedFloors.has(below.id)) {
          connBtns.push(btn('down', `Add on ${below.name}`, () => store.addLinkedConnector(single.id, -1)));
        }
        if (connBtns.length) groups.push(connBtns);
      }

      // Delete.
      groups.push([
        btn('trash', 'Delete', () => store.deleteBlocks(ids), { danger: true }),
      ]);
    } else if (sel.kind === 'building' || sel.kind === 'floor') {
      const bld = this.selectedBuilding();
      if (!bld) { this.deactivate(); return; }
      groups.push([
        toolBtn('move', 'move', 'Move'),
        toolBtn('rotate', 'rotate', 'Rotate'),
      ]);
      if (store.tool === 'rotate') groups.push([snapBtn()]);
      groups.push([
        btn('plus', 'Add floor', () => {
          store.select({ kind: 'building', id: bld.id });
          store.addFloor();
        }),
      ]);
    } else {
      this.deactivate();
      return;
    }

    this.mountGroups(groups);
  }

  private mountGroups(groups: HTMLElement[][]) {
    const children: HTMLElement[] = [];
    groups.forEach((g, i) => {
      if (i > 0) children.push(h('span', { class: 'quick-bar__sep', 'aria-hidden': 'true' }));
      children.push(...g);
    });
    this.el.replaceChildren(...children);
    this.active = true;
    this.position();
    if (!this.raf) this.raf = requestAnimationFrame(this.tick);
  }

  private deactivate() {
    this.active = false;
    this.el.hidden = true;
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private tick = () => {
    this.raf = 0;
    if (!this.active) return;
    this.position();
    this.raf = requestAnimationFrame(this.tick);
  };

  private selectionBox(): THREE.Box3 | null {
    const sel = store.selection;
    if (!sel || !store.map) return null;
    if (sel.kind === 'block' || sel.kind === 'blocks' || sel.kind === 'group') {
      const box = new THREE.Box3();
      for (const id of store.selectedIds()) {
        const b = this.viewport.mapView.blockBox(id);
        if (b) box.union(b);
      }
      return box.isEmpty() ? null : box;
    }
    if (sel.kind === 'building' || sel.kind === 'floor') {
      const bld = this.selectedBuilding();
      if (!bld) return null;
      const box = this.viewport.mapView.buildingBox(bld.id);
      return box.isEmpty() ? null : box;
    }
    return null;
  }

  private position() {
    if (
      !this.active
      || store.readOnly
      || store.mode !== 'edit'
      || store.tool === 'draw'
      || this.viewport.tools.busy
      || document.body.classList.contains('is-dragging-block')
    ) {
      this.el.hidden = true;
      return;
    }

    const host = this.el.parentElement;
    const w = host?.clientWidth ?? 0;
    const h = host?.clientHeight ?? 0;
    if (!host || !w || !h) { this.el.hidden = true; return; }

    if (store.tool === 'place') {
      if (this.el.hidden) this.el.hidden = false;
      const barW = this.el.offsetWidth;
      const barH = this.el.offsetHeight;
      if (!barW || !barH) return;
      const hr = host.getBoundingClientRect();
      const stack = host.querySelector<HTMLElement>('.viewport__stack');
      const palette = host.querySelector<HTMLElement>('.palette');
      const sr = stack?.getBoundingClientRect();
      const pr = palette?.getBoundingClientRect();
      const topEdge = sr && sr.height > 0 ? sr.top : pr && pr.height > 0 ? pr.top : hr.bottom;
      const x = Math.round(clamp((w - barW) / 2, MARGIN, Math.max(MARGIN, w - barW - MARGIN)));
      const y = Math.round(clamp(topEdge - hr.top - GAP - barH, MARGIN, Math.max(MARGIN, h - barH - MARGIN)));
      const tf = `translate(${x}px, ${y}px)`;
      if (tf !== this.lastTransform) {
        this.lastTransform = tf;
        this.el.style.transform = tf;
      }
      return;
    }

    const box = this.selectionBox();
    if (!box) { this.el.hidden = true; return; }

    // Outline of the selection on screen: project the box's eight corners.
    const cam = this.viewport.cam.camera;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const cx of [box.min.x, box.max.x]) for (const cy of [box.min.y, box.max.y]) for (const cz of [box.min.z, box.max.z]) {
      const v = this.corner.set(cx, cy, cz).project(cam);
      // Corners behind the camera (zoomed in close to a big building) don't count.
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || v.z < -1 || v.z > 1) continue;
      const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    // Nothing in front of the camera, or off-screen: hide.
    if (x0 === Infinity || x1 < 0 || x0 > w || y1 < 0 || y0 > h) { this.el.hidden = true; return; }

    if (this.el.hidden) this.el.hidden = false;
    const barW = this.el.offsetWidth;
    const barH = this.el.offsetHeight;
    if (!barW || !barH) return;

    // Above the outline; below it when there is no room above; at the top when it fills the scene.
    let y = y0 - GAP - barH;
    if (y < MARGIN) y = y1 + GAP + barH <= h - MARGIN ? y1 + GAP : MARGIN;

    let x = Math.round(clamp((x0 + x1) / 2 - barW / 2, MARGIN, Math.max(MARGIN, w - barW - MARGIN)));
    let clampedY = Math.round(clamp(y, MARGIN, Math.max(MARGIN, h - barH - MARGIN)));

    // Keep clear of the view cube (top-right of the scene).
    const cubeEl = host.querySelector<HTMLElement>('.view-cube');
    if (cubeEl) {
      const cr = cubeEl.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        const hr = host.getBoundingClientRect();
        const left = cr.left - hr.left;
        const top = cr.top - hr.top;
        const right = cr.right - hr.left;
        const bottom = cr.bottom - hr.top;
        if (x < right + GAP && x + barW > left - GAP && clampedY < bottom + GAP && clampedY + barH > top - GAP) {
          const leftX = Math.round(left - GAP - barW);
          if (leftX >= MARGIN) x = leftX;
          else clampedY = Math.round(clamp(bottom + GAP, MARGIN, Math.max(MARGIN, h - barH - MARGIN)));
        }
      }
    }

    const tf = `translate(${x}px, ${clampedY}px)`;
    if (tf !== this.lastTransform) {
      this.lastTransform = tf;
      this.el.style.transform = tf;
    }
  }
}
