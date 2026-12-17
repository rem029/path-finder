import { isPoint } from '../core/types.ts';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { store } from '../core/store.ts';
import { TYPE_DEFAULTS } from '../core/types.ts';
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

  constructor(dom: HTMLElement, scene: THREE.Scene, cam: CameraController, view: MapView) {
    this.dom = dom;
    this.cam = cam;
    this.view = view;

    this.gizmo = new TransformControls(cam.camera, dom);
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
    scene.add(this.preview);

    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointerleave', () => {
      if (!this.drawing) this.preview.visible = false;
      this.view.setHover(null);
    });
    dom.addEventListener('dblclick', this.onDoubleClick);
    cam.touchOrbit = () => !(store.mode === 'edit' && store.tool === 'draw');
    cam.mousePan = () => !(store.mode === 'edit' && store.tool === 'draw') && !this.gizmo.axis;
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
    const b = store.selectedBlock();
    const mesh = b && this.view.blockMeshes.get(b.id);
    const usable = store.mode === 'edit' && (store.tool === 'move' || store.tool === 'scale');
    if (!mesh || !usable) {
      this.gizmo.detach();
      this.attachedId = null;
    } else {
      this.gizmo.attach(mesh);
      this.attachedId = b.id;
      this.gizmo.setMode(store.tool === 'scale' && !isPoint(b.type) ? 'scale' : 'translate');
      const tall = b.type === 'room' || b.type === 'obstacle';
      this.gizmo.showY = store.tool === 'scale' && tall;
    }
    if (store.tool !== 'draw' || store.mode !== 'edit') this.preview.visible = false;
    this.dom.dataset.tool = store.mode === 'play' ? 'play' : store.tool;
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
    let x = Math.floor(hit.x), y = Math.floor(hit.z);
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

  private showPreview(a: THREE.Vector2, b: THREE.Vector2) {
    const floor = store.activeFloor()!;
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const h = Math.min(TYPE_DEFAULTS[store.drawType].height, 1);
    this.preview.position.set(x0, store.floorElevation(floor) + 0.01, y0);
    this.preview.scale.set(Math.abs(a.x - b.x) + 1, Math.max(h, 0.06), Math.abs(a.y - b.y) + 1);
    (this.preview.material as THREE.MeshBasicMaterial).color.set(TYPE_DEFAULTS[store.drawType].color);
    this.preview.visible = true;
  }

  // ── Pointer handling ─────────────────────────────────────
  private onDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.cam.wantsPointer(e) || this.gizmo.axis) return;
    const cell = store.mode === 'edit' && store.tool === 'draw' ? this.cellAt(e) : null;
    this.down = { x: e.clientX, y: e.clientY, cell, button: e.button };
    if (cell) {
      this.drawing = true;
      this.dom.setPointerCapture(e.pointerId);
      this.showPreview(cell, cell);
    }
  };

  private onMove = (e: PointerEvent) => {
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
    if (!down) return;

    if (this.drawing && down.cell) {
      this.drawing = false;
      this.dom.releasePointerCapture(e.pointerId);
      if (e.pointerType === 'touch') this.preview.visible = false;
      const end = this.cellAt(e, true) ?? down.cell;
      const x = Math.min(down.cell.x, end.x), y = Math.min(down.cell.y, end.y);
      const w = Math.abs(down.cell.x - end.x) + 1, h = Math.abs(down.cell.y - end.y) + 1;
      if (isPoint(store.drawType)) store.addBlock(store.drawType, store.activeFloorId!, end.x, end.y, 1, 1);
      else store.addBlock(store.drawType, store.activeFloorId!, x, y, w, h);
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
    store.select(id ? { kind: 'block', id } : store.activeFloorId ? { kind: 'floor', id: store.activeFloorId } : null);
  };

  private onDoubleClick = (e: MouseEvent) => {
    if (store.mode !== 'edit' || store.tool === 'draw') return;
    const id = this.pickBlock(e);
    if (id) store.focus('block', id);
  };

  // ── Gizmo ────────────────────────────────────────────────
  private onGizmoChange = () => {
    const mesh = this.gizmo.object as THREE.Mesh | undefined;
    const b = store.block(this.attachedId);
    const floor = b && store.floor(b.floorId);
    if (!mesh || !b || !floor) return;
    const flat = !(b.type === 'room' || b.type === 'obstacle');
    mesh.scale.x = THREE.MathUtils.clamp(Math.round(mesh.scale.x), 1, floor.gridW);
    mesh.scale.z = THREE.MathUtils.clamp(Math.round(mesh.scale.z), 1, floor.gridH);
    mesh.scale.y = flat ? b.height : THREE.MathUtils.clamp(mesh.scale.y, 0.5, 30);
    mesh.position.x = THREE.MathUtils.clamp(Math.round(mesh.position.x), 0, floor.gridW - mesh.scale.x);
    mesh.position.z = THREE.MathUtils.clamp(Math.round(mesh.position.z), 0, floor.gridH - mesh.scale.z);
    mesh.position.y = b.type === 'walkway' ? 0.004 : 0;
    this.view.placeLabel(b.id);
  };

  private onGizmoCommit = () => {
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
