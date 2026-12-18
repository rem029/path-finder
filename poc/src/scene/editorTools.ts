import { DROP_SIZE, TYPE_DEFAULTS, isPoint, type Block, type BlockType, type Floor } from '../core/types.ts';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { blockCellBounds, blockRotation, normalizeRotation } from '../core/blockShape.ts';
import { buildingCentre, buildingOf, buildingRotation } from '../core/buildings.ts';
import { store } from '../core/store.ts';
import { toast } from '../ui/dom.ts';
import type { CameraController } from './cameraController.ts';
import type { MapView } from './mapView.ts';

const CLICK_SLOP = { mouse: 4, touch: 10 };
const COARSE = window.matchMedia('(pointer: coarse)').matches;

/**
 * Scene interaction: picking, drawing new blocks by dragging on the active
 * floor, and the Move / Scale / Rotate gizmos.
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
  /** Rotate mode: one or more blocks turning around `pivot` (centre cx, cz in floor cells). */
  private turn: { ids: string[]; cx: number; cz: number; origin: Map<string, THREE.Vector3>; angle: number } | null = null;
  /** Building (or one of its floors) selected: the gizmo moves the pivot in site space and every floor follows. */
  private building: { id: string; start: THREE.Vector3; origin: Map<string, THREE.Vector3> } | null = null;
  /** Rotate mode with a building (or one of its floors) selected: turns every floor around its site centre. */
  private buildingTurn: {
    id: string;
    cx: number;
    cz: number;
    start: number;
    angle: number;
    origin: Map<string, { pos: THREE.Vector3; rotY: number }>;
  } | null = null;
  /** Shift held: a drag on the floor draws a selection box instead of panning, or flips rotate snap. */
  private shift = false;
  private boxEl: HTMLElement;
  private box: { x: number; y: number; cell: THREE.Vector2 } | null = null;
  private angleEl: HTMLElement;
  private pointer = { x: 0, y: 0 };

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
    // Also read Shift from the pointer (capture runs before the gizmo's own listener), so a Shift held
    // before the window had focus still flips rotate snapping.
    const pointerShift = (e: PointerEvent) => (this.shift = e.shiftKey);
    dom.addEventListener('pointerdown', pointerShift, true);
    dom.addEventListener('pointermove', pointerShift, true);
    this.pivot.rotation.order = 'YXZ';
    this.boxEl = document.createElement('div');
    this.boxEl.className = 'select-box';
    this.boxEl.hidden = true;
    this.angleEl = document.createElement('div');
    this.angleEl.className = 'gizmo-angle';
    this.angleEl.hidden = true;
    dom.parentElement?.append(this.boxEl, this.angleEl);
    cam.onMultiTouch = () => this.cancel();
  }

  /** Abandons a pending tap or drawing stroke (e.g. a second finger turned it into a pinch). */
  cancel() {
    this.down = null;
    this.drawing = false;
    this.preview.visible = false;
    this.angleEl.hidden = true;
  }

  get busy() {
    return this.gizmo.dragging || this.drawing;
  }

  /** Re-attaches the gizmo after selection, tool, mode or map changes. */
  sync() {
    this.gizmo.camera = this.cam.camera;
    this.multi = null;
    this.building = null;
    this.buildingTurn = null;
    this.turn = null;
    this.angleEl.hidden = true;
    this.pivot.removeFromParent();
    this.pivot.rotation.set(0, 0, 0);
    this.gizmo.showX = true;
    this.gizmo.showZ = true;
    const usable = store.mode === 'edit' && (store.tool === 'move' || store.tool === 'scale' || store.tool === 'rotate');
    const ids = store.selectedIds();
    if (usable && store.tool === 'rotate') {
      const blocks = ids.map((id) => store.block(id)).filter((b): b is Block => !!b);
      const floor = blocks.length ? this.view.floors.get(blocks[0].floorId) : null;
      const sameFloor = blocks.every((b) => b.floorId === blocks[0].floorId);
      const blockFloor = blocks.length ? store.floor(blocks[0].floorId) : null;
      const onBuilding = !!(blockFloor && store.map && buildingOf(store.map, blockFloor));
      const noTurn = (b: Block) => isPoint(b.type) || (b.type === 'doorway' && onBuilding);
      const canTurn = blocks.length > 0 && sameFloor && !!floor && (blocks.length > 1 || !noTurn(blocks[0]));
      const bld = !blocks.length ? this.selectedBuilding() : null;
      if (canTurn) {
        let cx: number, cz: number;
        if (blocks.length === 1) {
          cx = blocks[0].x + blocks[0].w / 2;
          cz = blocks[0].y + blocks[0].h / 2;
        } else {
          const bs = blocks.map(blockCellBounds);
          const x0 = Math.min(...bs.map((r) => r.x0)), y0 = Math.min(...bs.map((r) => r.y0));
          const x1 = Math.max(...bs.map((r) => r.x1)), y1 = Math.max(...bs.map((r) => r.y1));
          cx = (x0 + x1) / 2;
          cz = (y0 + y1) / 2;
        }
        this.pivot.position.set(cx, 0, cz);
        floor.group.add(this.pivot);
        this.pivot.updateWorldMatrix(true, false);
        const turnIds = blocks.map((b) => b.id);
        this.turn = {
          ids: turnIds, cx, cz, angle: 0,
          origin: new Map(turnIds.map((id) => [id, this.view.blockMeshes.get(id)?.position.clone() ?? new THREE.Vector3()])),
        };
        this.gizmo.attach(this.pivot);
        this.attachedId = null;
        this.gizmo.setMode('rotate');
        this.gizmo.showX = false;
        this.gizmo.showZ = false;
        this.gizmo.showY = true;
      } else if (bld && store.map) {
        const centre = buildingCentre(store.map, bld);
        const cx = centre.x, cz = centre.y;
        this.pivot.position.set(cx, bld.elevation ?? 0, cz);
        this.view.root.add(this.pivot);
        this.pivot.updateWorldMatrix(true, false);
        const origin = new Map<string, { pos: THREE.Vector3; rotY: number }>();
        for (const f of store.floorsIn(bld.id)) {
          const obj = this.view.floors.get(f.id);
          if (obj) origin.set(f.id, { pos: obj.group.position.clone(), rotY: obj.group.rotation.y });
        }
        this.buildingTurn = { id: bld.id, cx, cz, start: buildingRotation(bld), angle: 0, origin };
        this.gizmo.attach(this.pivot);
        this.attachedId = null;
        this.gizmo.setMode('rotate');
        this.gizmo.showX = false;
        this.gizmo.showZ = false;
        this.gizmo.showY = true;
      } else {
        this.gizmo.detach();
        this.attachedId = null;
      }
    } else if (ids.length > 1) {
      const blocks = ids.map((id) => store.block(id)!).filter(Boolean);
      const floor = this.view.floors.get(blocks[0]?.floorId ?? '');
      if (!usable || !floor) { this.gizmo.detach(); this.attachedId = null; }
      else {
        // Pivot at the middle of the selection, on the floor; moving it moves every block.
        const bs = blocks.map(blockCellBounds);
        const x0 = Math.min(...bs.map((r) => r.x0)), y0 = Math.min(...bs.map((r) => r.y0));
        const x1 = Math.max(...bs.map((r) => r.x1)), y1 = Math.max(...bs.map((r) => r.y1));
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

  /** Unclamped grid cell under the cursor on a floor's elevation plane, or null if the ray misses it. */
  private planeCellAt(e: PointerEvent | MouseEvent, floor: Floor): THREE.Vector2 | null {
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -store.floorElevation(floor));
    const hit = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    const local = this.view.toFloor(floor.id, hit);
    return new THREE.Vector2(Math.floor(local.x), Math.floor(local.y));
  }

  /** Grid cell under the cursor on the active floor, or null when off the floor. */
  private cellAt(e: PointerEvent | MouseEvent, clamp = false): THREE.Vector2 | null {
    const floor = store.activeFloor();
    if (!floor) return null;
    const cell = this.planeCellAt(e, floor);
    if (!cell) return null;
    if (clamp) {
      cell.x = THREE.MathUtils.clamp(cell.x, 0, floor.gridW - 1);
      cell.y = THREE.MathUtils.clamp(cell.y, 0, floor.gridH - 1);
    } else if (cell.x < 0 || cell.y < 0 || cell.x >= floor.gridW || cell.y >= floor.gridH) return null;
    return cell;
  }

  /**
   * Shows a placement ghost on the active floor while dragging a block from the bottom bar.
   * Returns the clamped grid rect when the pointer is over the floor, or null when off the floor
   * or outside the scene (pass null to hide the ghost).
   */
  dragGhost(type: BlockType, e: PointerEvent | null): { x: number; y: number; w: number; h: number } | null {
    if (!e) {
      this.preview.visible = false;
      return null;
    }
    const floor = store.activeFloor();
    const floorObj = floor && this.view.floors.get(floor.id);
    if (!floor || !floorObj) {
      this.preview.visible = false;
      return null;
    }
    const rect = this.dom.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      this.preview.visible = false;
      return null;
    }
    const over = document.elementFromPoint(e.clientX, e.clientY);
    if (over && over !== this.dom && over.closest('.palette, .panel, .topbar, .block-menu, .shape-menu')) {
      this.preview.visible = false;
      return null;
    }

    const size = DROP_SIZE[type];
    const w = Math.min(size.w, floor.gridW);
    const h = Math.min(size.h, floor.gridH);
    const height = Math.max(Math.min(TYPE_DEFAULTS[type].height, 1), 0.06);

    const cell = this.cellAt(e, false);
    if (cell) {
      const x = Math.max(0, Math.min(floor.gridW - w, cell.x - Math.floor(w / 2)));
      const y = Math.max(0, Math.min(floor.gridH - h, cell.y - Math.floor(h / 2)));
      if (this.preview.parent !== floorObj.group) floorObj.group.add(this.preview);
      this.preview.position.set(x, 0.01, y);
      this.preview.scale.set(w, height, h);
      (this.preview.material as THREE.MeshBasicMaterial).color.set(TYPE_DEFAULTS[type].color);
      this.preview.visible = true;
      return { x, y, w, h };
    }

    // Off the floor grid: show a red ghost on the floor's elevation plane so the user sees it can't drop here.
    const raw = this.planeCellAt(e, floor);
    if (!raw || Math.abs(raw.x) > floor.gridW + 200 || Math.abs(raw.y) > floor.gridH + 200) {
      this.preview.visible = false;
      return null;
    }
    if (this.preview.parent !== floorObj.group) floorObj.group.add(this.preview);
    this.preview.position.set(raw.x - Math.floor(w / 2), 0.01, raw.y - Math.floor(h / 2));
    this.preview.scale.set(w, height, h);
    (this.preview.material as THREE.MeshBasicMaterial).color.set('#e5484d');
    this.preview.visible = true;
    return null;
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
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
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
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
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
          .filter((b) => {
            if (store.isHiddenInEditor(b) || b.type === 'walkway') return false;
            const bb = blockCellBounds(b);
            return bb.x0 < x1 && bb.x1 > x0 && bb.y0 < y1 && bb.y1 > y0;
          })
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
    if (this.turn) {
      const t = this.turn;
      const raw = (-this.pivot.rotation.y * 180) / Math.PI;
      const snap = store.rotateSnap !== this.shift;
      let theta = snap ? Math.round(raw / 15) * 15 : Math.round(raw * 2) / 2;
      if (theta === 0) theta = 0;
      const phi = (-theta * Math.PI) / 180;
      this.pivot.rotation.set(0, phi, 0);
      t.angle = theta;

      const cos = Math.cos(phi), sin = Math.sin(phi);
      for (const id of t.ids) {
        const mesh = this.view.blockMeshes.get(id), o = t.origin.get(id);
        if (!mesh || !o) continue;
        const dx = o.x - t.cx, dz = o.z - t.cz;
        mesh.position.set(t.cx + dx * cos + dz * sin, o.y, t.cz - dx * sin + dz * cos);
        mesh.rotation.set(0, phi, 0);
        this.view.placeLabel(id);
      }

      const r = this.dom.getBoundingClientRect();
      const sign = theta > 0 ? '+' : theta < 0 ? '−' : '';
      this.angleEl.textContent = `${sign}${Math.abs(theta)}°`;
      this.angleEl.style.left = `${this.pointer.x - r.left + this.dom.offsetLeft + 14}px`;
      this.angleEl.style.top = `${this.pointer.y - r.top + this.dom.offsetTop - 28}px`;
      this.angleEl.hidden = false;
      return;
    }
    if (this.buildingTurn) {
      const t = this.buildingTurn;
      const raw = (-this.pivot.rotation.y * 180) / Math.PI;
      const snap = store.rotateSnap !== this.shift;
      let theta = snap ? Math.round(raw / 15) * 15 : Math.round(raw * 2) / 2;
      if (theta === 0) theta = 0;
      const phi = (-theta * Math.PI) / 180;
      this.pivot.rotation.set(0, phi, 0);
      t.angle = theta;

      const cos = Math.cos(phi), sin = Math.sin(phi);
      for (const [id, o] of t.origin) {
        const floor = this.view.floors.get(id);
        if (!floor) continue;
        const dx = o.pos.x - t.cx, dz = o.pos.z - t.cz;
        floor.group.position.set(t.cx + dx * cos + dz * sin, o.pos.y, t.cz - dx * sin + dz * cos);
        floor.group.rotation.y = o.rotY + phi;
        floor.group.updateWorldMatrix(true, false);
        floor.inv.copy(floor.group.matrixWorld).invert();
      }

      const r = this.dom.getBoundingClientRect();
      const sign = theta > 0 ? '+' : theta < 0 ? '−' : '';
      this.angleEl.textContent = `${sign}${Math.abs(theta)}°`;
      this.angleEl.style.left = `${this.pointer.x - r.left + this.dom.offsetLeft + 14}px`;
      this.angleEl.style.top = `${this.pointer.y - r.top + this.dom.offsetTop - 28}px`;
      this.angleEl.hidden = false;
      return;
    }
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
    if (this.turn) {
      const t = this.turn;
      this.angleEl.hidden = true;
      const resetPreview = () => {
        for (const id of t.ids) {
          const mesh = this.view.blockMeshes.get(id), o = t.origin.get(id);
          if (mesh && o) { mesh.position.copy(o); mesh.rotation.set(0, 0, 0); this.view.placeLabel(id); }
        }
        this.pivot.rotation.set(0, 0, 0);
      };
      if (!t.angle) { resetPreview(); return; }
      const blocks = t.ids.map((id) => store.block(id)).filter((b): b is Block => !!b);
      const floor = blocks.length ? store.floor(blocks[0].floorId) : null;
      if (!blocks.length || !floor) { resetPreview(); return; }

      const rad = (t.angle * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const single = blocks.length === 1;
      const onBuilding = !!(store.map && buildingOf(store.map, floor));
      const noTurn = (b: Block) => isPoint(b.type) || (b.type === 'doorway' && onBuilding);
      const next = new Map<string, Partial<Block>>();
      for (const b of blocks) {
        let x = b.x, y = b.y;
        if (!single) {
          const dx = b.x + b.w / 2 - t.cx;
          const dy = b.y + b.h / 2 - t.cz;
          x = Math.round(t.cx + dx * cos - dy * sin - b.w / 2);
          y = Math.round(t.cz + dx * sin + dy * cos - b.h / 2);
        }
        if (noTurn(b)) next.set(b.id, { x, y });
        else {
          const rot = normalizeRotation(blockRotation(b) + t.angle);
          next.set(b.id, { x, y, rotation: rot || undefined });
        }
      }

      const bs = blocks.map((b) => {
        const p = next.get(b.id)!;
        return blockCellBounds({ x: p.x!, y: p.y!, w: b.w, h: b.h, rotation: p.rotation });
      });
      const x0 = Math.min(...bs.map((r) => r.x0)), y0 = Math.min(...bs.map((r) => r.y0));
      const x1 = Math.max(...bs.map((r) => r.x1)), y1 = Math.max(...bs.map((r) => r.y1));
      const shiftX = x1 - x0 <= floor.gridW ? (x0 < 0 ? -x0 : x1 > floor.gridW ? floor.gridW - x1 : 0) : 0;
      const shiftY = y1 - y0 <= floor.gridH ? (y0 < 0 ? -y0 : y1 > floor.gridH ? floor.gridH - y1 : 0) : 0;
      if (shiftX || shiftY) {
        for (const p of next.values()) { p.x! += shiftX; p.y! += shiftY; }
      }

      const changed = blocks.some((b) => {
        const p = next.get(b.id)!;
        return p.x !== b.x || p.y !== b.y || (!noTurn(b) && (p.rotation ?? 0) !== blockRotation(b));
      });
      if (!changed) { resetPreview(); return; }
      store.patchBlocks(blocks.map((b) => b.id), (b) => next.get(b.id)!);
      return;
    }
    if (this.buildingTurn) {
      const t = this.buildingTurn;
      this.angleEl.hidden = true;
      const resetPreview = () => {
        for (const [id, o] of t.origin) {
          const floor = this.view.floors.get(id);
          if (!floor) continue;
          floor.group.position.copy(o.pos);
          floor.group.rotation.y = o.rotY;
          floor.group.updateWorldMatrix(true, false);
          floor.inv.copy(floor.group.matrixWorld).invert();
        }
        this.pivot.rotation.set(0, 0, 0);
      };
      if (!t.angle) { resetPreview(); return; }
      const next = normalizeRotation(t.start + t.angle);
      if (next === t.start) { resetPreview(); return; }
      store.rotateBuilding(t.id, t.start + t.angle);
      return;
    }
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
