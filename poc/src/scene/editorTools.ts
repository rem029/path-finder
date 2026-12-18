import { isPoint } from '../core/types.ts';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { buildingOf } from '../core/buildings.ts';
import { store } from '../core/store.ts';
import { TYPE_DEFAULTS } from '../core/types.ts';
import { toast } from '../ui/dom.ts';
import type { CameraController } from './cameraController.ts';
import type { MapView } from './mapView.ts';

const CLICK_SLOP = { mouse: 4, touch: 10 };
const COARSE = window.matchMedia('(pointer: coarse)').matches;

/**
 * Scene interaction: picking, drawing new blocks by dragging on the active
 * floor, and the Move / Scale gizmos (grid-snapped).
 */
export class EditorTools {
  readonly gizmo: TransformControls;
  /** Called in play mode when a room is clicked. */
  onPlayPick: (blockId: string) => void = () => {};

  private dom: HTMLElement;
  private cam: CameraController;
  private view: MapView;
  private ray = new THREE.Raycaster();
  private preview: THREE.Mesh;
  private down: { x: number; y: number; cell: THREE.Vector2 | null; button: number } | null = null;
  private drawing = false;
  private attachedId: string | null = null;
  /** Several blocks selected: the gizmo moves this pivot and the blocks follow it. */
  private pivot = new THREE.Object3D();
  private multi: { ids: string[]; start: THREE.Vector3; origin: Map<string, THREE.Vector3>; bounds: { x0: number; y0: number; x1: number; y1: number } } | null = null;
  /** Building (or one of its floors) selected: the gizmo moves the pivot in site space and every floor follows. */
  private building: { id: string; start: THREE.Vector3; origin: Map<string, THREE.Vector3> } | null = null;
  /** Shift held: a drag on the floor draws a selection box instead of panning. */
  private shift = false;
  private boxEl: HTMLElement;
  private box: { x: number; y: number; cell: THREE.Vector2 } | null = null;

  constructor(dom: HTMLElement, scene: THREE.Scene, cam: CameraController, view: MapView) {
    this.dom = dom;
    this.cam = cam;
    this.view = view;

    this.gizmo = new TransformControls(cam.camera, dom);
    this.gizmo.setSpace('local');
    this.gizmo.setTranslationSnap(1);
    this.gizmo.setScaleSnap(1);
    this.gizmo.setSize(COARSE ? 1.5 : 0.9);
    scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('objectChange', this.onGizmoChange);
    this.gizmo.addEventListener('mouseUp', this.onGizmoCommit);

    this.preview = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5),
      new THREE.MeshBasicMaterial({ color: 0x4c9bff, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    this.preview.renderOrder = 5;
    this.preview.visible = false;

    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointerleave', () => {
      if (!this.drawing) this.preview.visible = false;
      this.view.setHover(null);
    });
    dom.addEventListener('dblclick', this.onDoubleClick);
    cam.touchOrbit = () => !(store.mode === 'edit' && store.tool === 'draw');
    cam.mousePan = () => !(store.mode === 'edit' && store.tool === 'draw') && !this.gizmo.axis && !(store.mode === 'edit' && this.shift);
    const keys = (e: KeyboardEvent) => (this.shift = e.shiftKey);
    window.addEventListener('keydown', keys);
    window.addEventListener('keyup', keys);
    window.addEventListener('blur', () => (this.shift = false));
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'select-box';
    this.boxEl.hidden = true;
    dom.parentElement?.append(this.boxEl);
    cam.onMultiTouch = () => this.cancel();
  }

  /** Abandons a pending tap or drawing stroke (e.g. a second finger turned it into a pinch). */
  cancel() {
    this.down = null;
    this.drawing = false;
    this.preview.visible = false;
  }

  get busy() {
    return this.gizmo.dragging || this.drawing;
  }

  /** Re-attaches the gizmo after selection, tool, mode or map changes. */
  sync() {
    this.gizmo.camera = this.cam.camera;
    this.multi = null;
    this.building = null;
    this.pivot.removeFromParent();
    const usable = store.mode === 'edit' && (store.tool === 'move' || store.tool === 'scale');
    const ids = store.selectedIds();
    if (ids.length > 1) {
      const blocks = ids.map((id) => store.block(id)!).filter(Boolean);
      const floor = this.view.floors.get(blocks[0]?.floorId ?? '');
      if (!usable || !floor) { this.gizmo.detach(); this.attachedId = null; }
      else {
        // Pivot at the middle of the selection, on the floor; moving it moves every block.
        const x0 = Math.min(...blocks.map((b) => b.x)), y0 = Math.min(...blocks.map((b) => b.y));
        const x1 = Math.max(...blocks.map((b) => b.x + b.w)), y1 = Math.max(...blocks.map((b) => b.y + b.h));
        this.pivot.position.set(Math.round((x0 + x1) / 2), 0, Math.round((y0 + y1) / 2));
        floor.group.add(this.pivot);
        this.pivot.updateWorldMatrix(true, false);
        this.multi = {
          ids, start: this.pivot.position.clone(), bounds: { x0, y0, x1, y1 },
          origin: new Map(ids.map((id) => [id, this.view.blockMeshes.get(id)?.position.clone() ?? new THREE.Vector3()])),
        };
        this.gizmo.attach(this.pivot);
        this.attachedId = null;
        this.gizmo.setMode('translate');
        this.gizmo.showY = false;
      }
    } else {
      const b = store.selectedBlock();
      const mesh = b && this.view.blockMeshes.get(b.id);
      const bld = !b ? this.selectedBuilding() : null;
      if (mesh && usable) {
        mesh.updateWorldMatrix(true, false);
        this.gizmo.attach(mesh);
        this.attachedId = b.id;
        this.gizmo.setMode(store.tool === 'scale' && !isPoint(b.type) ? 'scale' : 'translate');
        const tall = b.type === 'room' || b.type === 'obstacle' || b.type === 'wall';
        this.gizmo.showY = store.tool === 'scale' && tall;
      } else if (bld && usable) {
        // Pivot at the building's placement origin in mapView.root (site space, same parent as floor groups).
        this.pivot.position.set(bld.x, bld.elevation ?? 0, bld.y);
        this.view.root.add(this.pivot);
        this.pivot.updateWorldMatrix(true, false);
        const origin = new Map<string, THREE.Vector3>();
        for (const f of store.floorsIn(bld.id)) {
          const obj = this.view.floors.get(f.id);
          if (obj) origin.set(f.id, obj.group.position.clone());
        }
        this.building = { id: bld.id, start: this.pivot.position.clone(), origin };
        this.gizmo.attach(this.pivot);
        this.attachedId = null;
        this.gizmo.setMode('translate');
        this.gizmo.showY = false;
      } else {
        this.gizmo.detach();
        this.attachedId = null;
      }
    }
    if (store.tool !== 'draw' || store.mode !== 'edit') { this.preview.visible = false; this.preview.removeFromParent(); }
    this.dom.dataset.tool = store.mode === 'play' ? 'play' : store.tool;
  }

  /** The selected building, or the building owning the selected floor (null for site floors). */
  private selectedBuilding() {
    const sel = store.selection;
    if (!sel || !store.map) return null;
    if (sel.kind === 'building') return store.building(sel.id);
    if (sel.kind === 'floor') {
      const f = store.floor(sel.id);
      return f ? buildingOf(store.map, f) ?? null : null;
    }
    return null;
  }

  // ── Helpers ──────────────────────────────────────────────
  private ndc(e: PointerEvent | MouseEvent) {
    const r = this.dom.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Grid cell under the cursor on the active floor, or null when off the floor. */
  private cellAt(e: PointerEvent | MouseEvent, clamp = false): THREE.Vector2 | null {
    const floor = store.activeFloor();
    if (!floor) return null;
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -store.floorElevation(floor));
    const hit = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    const local = this.view.toFloor(floor.id, hit);
    let x = Math.floor(local.x), y = Math.floor(local.y);
    if (clamp) {
      x = THREE.MathUtils.clamp(x, 0, floor.gridW - 1);
      y = THREE.MathUtils.clamp(y, 0, floor.gridH - 1);
    } else if (x < 0 || y < 0 || x >= floor.gridW || y >= floor.gridH) return null;
    return new THREE.Vector2(x, y);
  }

  private pickBlock(e: PointerEvent | MouseEvent): string | null {
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const hit = this.ray.intersectObjects(this.view.pickables(), false)[0];
    return hit ? (hit.object.userData.blockId as string) : null;
  }

  /** Raycasts visible floor slabs; prefers a building floor when it shares elevation with a site slab. */
  private pickFloor(e: PointerEvent | MouseEvent): string | null {
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const slabs: THREE.Object3D[] = [];
    for (const [id, f] of this.view.floors) {
      if (store.floor(id)?.visible) slabs.push(f.slab);
    }
    const hits = this.ray.intersectObjects(slabs, false);
    if (!hits.length) return null;
    const near = hits[0].distance + 1e-3;
    const hit = hits.find((h) => h.distance <= near && !!store.building(store.floor(h.object.userData.floorId)?.buildingId)) ?? hits[0];
    return hit.object.userData.floorId as string;
  }

  private showPreview(a: THREE.Vector2, b: THREE.Vector2) {
    const floor = store.activeFloor();
    const floorObj = floor && this.view.floors.get(floor.id);
    if (!floor || !floorObj) return;
    if (this.preview.parent !== floorObj.group) floorObj.group.add(this.preview);
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const h = Math.min(TYPE_DEFAULTS[store.drawType].height, 1);
    this.preview.position.set(x0, 0.01, y0);
    this.preview.scale.set(Math.abs(a.x - b.x) + 1, Math.max(h, 0.06), Math.abs(a.y - b.y) + 1);
    (this.preview.material as THREE.MeshBasicMaterial).color.set(TYPE_DEFAULTS[store.drawType].color);
    this.preview.visible = true;
  }

  // ── Pointer handling ─────────────────────────────────────
  private onDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.cam.wantsPointer(e) || this.gizmo.axis) return;
    const cell = store.mode === 'edit' && store.tool === 'draw' ? this.cellAt(e) : null;
    this.down = { x: e.clientX, y: e.clientY, cell, button: e.button };
    // Shift-drag on the floor: box select.
    if (store.mode === 'edit' && store.tool !== 'draw' && e.shiftKey && e.pointerType !== 'touch') {
      const start = this.cellAt(e, true);
      if (start) {
        this.box = { x: e.clientX, y: e.clientY, cell: start };
        this.dom.setPointerCapture(e.pointerId);
      }
    }
    if (cell) {
      this.drawing = true;
      this.dom.setPointerCapture(e.pointerId);
      this.showPreview(cell, cell);
    }
  };

  private onMove = (e: PointerEvent) => {
    if (this.box) {
      const r = this.dom.getBoundingClientRect();
      const x = Math.min(this.box.x, e.clientX) - r.left, y = Math.min(this.box.y, e.clientY) - r.top;
      Object.assign(this.boxEl.style, { left: `${x + this.dom.offsetLeft}px`, top: `${y + this.dom.offsetTop}px`, width: `${Math.abs(e.clientX - this.box.x)}px`, height: `${Math.abs(e.clientY - this.box.y)}px` });
      this.boxEl.hidden = Math.hypot(e.clientX - this.box.x, e.clientY - this.box.y) < 4;
      return;
    }
    if (this.cam.dragging || this.gizmo.dragging) return;
    if (this.drawing && this.down?.cell) {
      const cell = this.cellAt(e, true);
      if (cell) this.showPreview(this.down.cell, cell);
      return;
    }
    // Touch has no hover.
    if (e.pointerType === 'touch') return;
    if (store.mode === 'edit' && store.tool === 'draw') {
      const cell = this.cellAt(e);
      if (cell) this.showPreview(cell, cell);
      else this.preview.visible = false;
      return;
    }
    if (this.gizmo.axis) return;
    const hit = this.pickBlock(e);
    this.view.setHover(hit);
    // Play mode: places are clickable, so say so.
    if (store.mode === 'play') this.dom.style.cursor = hit ? 'pointer' : '';
  };

  private onUp = (e: PointerEvent) => {
    const down = this.down;
    this.down = null;
    if (this.box) {
      const box = this.box;
      this.box = null;
      this.boxEl.hidden = true;
      this.dom.releasePointerCapture(e.pointerId);
      if (Math.hypot(e.clientX - box.x, e.clientY - box.y) >= 4) {
        // Every block on the active floor that the cell box touches is added to the selection.
        const end = this.cellAt(e, true) ?? box.cell;
        const x0 = Math.min(box.cell.x, end.x), y0 = Math.min(box.cell.y, end.y), x1 = Math.max(box.cell.x, end.x) + 1, y1 = Math.max(box.cell.y, end.y) + 1;
        const hits = store.blocksOn(store.activeFloorId!)
          .filter((b) => !store.isHiddenInEditor(b) && b.type !== 'walkway' && b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0)
          .map((b) => b.id);
        store.select(store.selectionFor([...store.selectedIds(), ...hits]));
        return;
      }
    }
    if (!down) return;

    if (this.drawing && down.cell) {
      this.drawing = false;
      this.dom.releasePointerCapture(e.pointerId);
      if (e.pointerType === 'touch') this.preview.visible = false;
      const end = this.cellAt(e, true) ?? down.cell;
      const x = Math.min(down.cell.x, end.x), y = Math.min(down.cell.y, end.y);
      const w = Math.abs(down.cell.x - end.x) + 1, h = Math.abs(down.cell.y - end.y) + 1;
      const block = isPoint(store.drawType)
        ? store.addBlock(store.drawType, store.activeFloorId!, end.x, end.y, 1, 1)
        : store.addBlock(store.drawType, store.activeFloorId!, x, y, w, h);
      if (block.type === 'doorway') {
        const partner = store.linkedBlocks(block)[0];
        if (partner) toast(`Linked to ${store.floorTitle(partner.floorId)}`);
      }
      if (e.pointerType !== 'touch') this.showPreview(end, end);
      return;
    }

    const slop = e.pointerType === 'touch' ? CLICK_SLOP.touch : CLICK_SLOP.mouse;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y) > slop;
    if (moved || this.gizmo.dragging) return;
    const id = this.pickBlock(e);
    if (store.mode === 'play') {
      if (id) this.onPlayPick(id);
      return;
    }
    if (store.tool === 'draw') return;
    // Shift or Ctrl click adds or removes; a plain click on a grouped block walks down its group
    // path like Figma (outermost first, then each inner group, then the block; Alt-click picks the block).
    if (id && (e.shiftKey || e.ctrlKey || e.metaKey)) return store.toggleSelect(id);
    const b = id ? store.block(id) : null;
    const path = b?.groupId ? store.groupPath(b.groupId) : [];
    const sel = store.selection;
    if (b && path.length && !e.altKey && !(sel?.kind === 'block' && sel.id === b.id)) {
      const idx = sel?.kind === 'group' ? path.findIndex((g) => g.id === sel.id) : -1;
      if (idx === -1) return store.select({ kind: 'group', id: path[0].id });
      if (idx < path.length - 1) return store.select({ kind: 'group', id: path[idx + 1].id });
    }
    if (id) return store.select({ kind: 'block', id });
    const floorId = this.pickFloor(e) ?? store.activeFloorId;
    store.select(floorId ? { kind: 'floor', id: floorId } : null);
  };

  private onDoubleClick = (e: MouseEvent) => {
    if (store.mode !== 'edit' || store.tool === 'draw') return;
    const id = this.pickBlock(e);
    if (id) store.focus('block', id);
  };

  // ── Gizmo ────────────────────────────────────────────────
  private onGizmoChange = () => {
    if (this.building) {
      const b = this.building;
      const x = THREE.MathUtils.clamp(Math.round(this.pivot.position.x), -2000, 2000) || 0;
      const y = THREE.MathUtils.clamp(Math.round(this.pivot.position.z), -2000, 2000) || 0;
      this.pivot.position.set(x, b.start.y, y);
      const dx = x - b.start.x, dz = y - b.start.z;
      for (const [id, o] of b.origin) {
        const floor = this.view.floors.get(id);
        if (!floor) continue;
        floor.group.position.set(o.x + dx, o.y, o.z + dz);
        floor.group.updateWorldMatrix(true, false);
        floor.inv.copy(floor.group.matrixWorld).invert();
      }
      return;
    }
    if (this.multi) {
      const m = this.multi;
      const floor = store.floor(store.block(m.ids[0])?.floorId ?? null);
      if (!floor) return;
      const dx = THREE.MathUtils.clamp(Math.round(this.pivot.position.x - m.start.x), -m.bounds.x0, floor.gridW - m.bounds.x1);
      const dz = THREE.MathUtils.clamp(Math.round(this.pivot.position.z - m.start.z), -m.bounds.y0, floor.gridH - m.bounds.y1);
      this.pivot.position.set(m.start.x + dx, 0, m.start.z + dz);
      for (const id of m.ids) {
        const mesh = this.view.blockMeshes.get(id), o = m.origin.get(id);
        if (mesh && o) { mesh.position.set(o.x + dx, o.y, o.z + dz); this.view.placeLabel(id); }
      }
      return;
    }
    const mesh = this.gizmo.object as THREE.Mesh | undefined;
    const b = store.block(this.attachedId);
    const floor = b && store.floor(b.floorId);
    if (!mesh || !b || !floor) return;
    const flat = !(b.type === 'room' || b.type === 'obstacle' || b.type === 'wall');
    mesh.scale.x = THREE.MathUtils.clamp(Math.round(mesh.scale.x), 1, floor.gridW);
    mesh.scale.z = THREE.MathUtils.clamp(Math.round(mesh.scale.z), 1, floor.gridH);
    mesh.scale.y = flat ? b.height : THREE.MathUtils.clamp(mesh.scale.y, 0.5, 50);
    mesh.position.x = THREE.MathUtils.clamp(Math.round(mesh.position.x), 0, floor.gridW - mesh.scale.x);
    mesh.position.z = THREE.MathUtils.clamp(Math.round(mesh.position.z), 0, floor.gridH - mesh.scale.z);
    mesh.position.y = b.type === 'walkway' ? 0.004 : 0;
    this.view.placeLabel(b.id);
  };

  private onGizmoCommit = () => {
    if (this.building) {
      const b = this.building;
      const x = THREE.MathUtils.clamp(Math.round(this.pivot.position.x), -2000, 2000) || 0;
      const y = THREE.MathUtils.clamp(Math.round(this.pivot.position.z), -2000, 2000) || 0;
      const dx = x - b.start.x, dy = y - b.start.z;
      if (dx || dy) store.patchBuilding(b.id, { x: b.start.x + dx, y: b.start.z + dy });
      return;
    }
    if (this.multi) {
      const m = this.multi;
      const dx = Math.round(this.pivot.position.x - m.start.x), dz = Math.round(this.pivot.position.z - m.start.z);
      if (dx || dz) store.moveBlocks(m.ids, dx, dz);
      return;
    }
    const mesh = this.gizmo.object as THREE.Mesh | undefined;
    const b = store.block(this.attachedId);
    if (!mesh || !b) return;
    const next = {
      x: Math.round(mesh.position.x), y: Math.round(mesh.position.z),
      w: Math.round(mesh.scale.x), h: Math.round(mesh.scale.z),
      height: Math.round(mesh.scale.y * 100) / 100,
    };
    if (next.x !== b.x || next.y !== b.y || next.w !== b.w || next.h !== b.h || next.height !== b.height) {
      store.patchBlock(b.id, next);
    }
  };
}
