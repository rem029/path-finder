import { DROP_SIZE, TYPE_DEFAULTS, isPoint, type Block, type BlockDoor, type BlockType, type DoorSide, type Floor } from '../core/types.ts';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { blockCellBounds, blockRotation, normalizeRotation, type PickableShape } from '../core/blockShape.ts';
import { buildingCentre, buildingOf, buildingRotation } from '../core/buildings.ts';
import { checkFit, fitMessage, type FitResult } from '../core/placement.ts';
import { blockTargets, buildingFootprint, buildingTargets, snapRect, type Rect, type SnapGuide } from '../core/snap.ts';
import { store } from '../core/store.ts';
import { roomDoor, type RoomDoor } from '../core/walls.ts';
import { h, toast } from '../ui/dom.ts';
import type { CameraController } from './cameraController.ts';
import type { MapView } from './mapView.ts';

const CLICK_SLOP = { mouse: 4, touch: 10 };
const COARSE = window.matchMedia('(pointer: coarse)').matches;
const GHOST_OK = '#30a46c';
const GHOST_BAD = '#e5484d';

const HANDLE_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const HANDLE_BORDER_MAT = new THREE.MeshBasicMaterial({ color: 0x1f242d, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const HANDLE_FILL_MAT = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const HANDLE_ACTIVE_MAT = new THREE.MeshBasicMaterial({ color: 0x4c9bff, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const HANDLE_BAD_MAT = new THREE.MeshBasicMaterial({ color: 0xe5484d, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const DOOR_HANDLE_GEO = new THREE.CircleGeometry(0.5, 24).rotateX(-Math.PI / 2);
const DOOR_RING_MAT = new THREE.MeshBasicMaterial({ color: 0x1f242d, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const DOOR_FILL_MAT = new THREE.MeshBasicMaterial({ color: 0xf5a524, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const DOOR_ACTIVE_MAT = new THREE.MeshBasicMaterial({ color: 0xffc04d, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
const HANDLES: readonly { sx: -1 | 0 | 1; sy: -1 | 0 | 1 }[] = [
  { sx: -1, sy: -1 },
  { sx: 0, sy: -1 },
  { sx: 1, sy: -1 },
  { sx: 1, sy: 0 },
  { sx: 1, sy: 1 },
  { sx: 0, sy: 1 },
  { sx: -1, sy: 1 },
  { sx: -1, sy: 0 },
];

interface HandleItem {
  outer: THREE.Mesh;
  inner: THREE.Mesh;
  sx: -1 | 0 | 1;
  sy: -1 | 0 | 1;
  index: number;
}

interface SavedMat {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
}

interface BlockDrag {
  kind: 'move' | 'stretch';
  pointerId: number;
  blockId: string;
  floorId: string;
  active: boolean;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  handleIndex: number;
  sx: -1 | 0 | 1;
  sy: -1 | 0 | 1;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fit: FitResult;
  savedMat: SavedMat | null;
}

interface DoorDrag {
  pointerId: number;
  blockId: string;
  floorId: string;
  startX: number;
  startY: number;
  moved: boolean;
  candidate: BlockDoor | null;
  lastResolvedKey: string;
}

function doorHandlePos(door: RoomDoor): { x: number; y: number } {
  let sx = 0, sy = 0;
  for (const c of door.cells) {
    sx += c.x + 0.5;
    sy += c.y + 0.5;
  }
  return { x: sx / door.cells.length, y: sy / door.cells.length };
}

function doorResolvedKey(door: RoomDoor | null): string {
  return door ? `${door.side}:${door.cells.map((c) => `${c.x},${c.y}`).join(';')}` : '';
}

/** Projects a floor-local point into the room's unturned local frame and picks the nearest side and 0..1 position. */
function pointerToRoomDoor(b: Block, pt: { x: number; y: number }): BlockDoor {
  const rad = (blockRotation(b) * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = pt.x - (b.x + b.w / 2);
  const dy = pt.y - (b.y + b.h / 2);
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;
  const hw = b.w / 2;
  const hh = b.h / 2;

  // Outward signed distance past each edge: maximum picks the nearest edge inside and switches across 45° corner diagonals outside.
  const outs: [DoorSide, number][] = [
    ['top', -hh - v],
    ['right', u - hw],
    ['bottom', v - hh],
    ['left', -hw - u],
  ];
  let side: DoorSide = outs[0][0];
  let best = outs[0][1];
  for (let i = 1; i < outs.length; i++) {
    if (outs[i][1] > best) {
      best = outs[i][1];
      side = outs[i][0];
    }
  }
  const raw = side === 'top' || side === 'bottom' ? (u + hw) / b.w : (v + hh) / b.h;
  const at = Math.round(THREE.MathUtils.clamp(raw, 0, 1) * 1000) / 1000 || 0;
  return { side, at };
}

const extrudeUnit = (pts: [number, number][]) =>
  new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))), {
    depth: 1, bevelEnabled: false, curveSegments: 1,
  }).rotateX(Math.PI / 2).translate(0, 1, 0);

/** Unit preview geometries centred on X/Z ([-0.5, 0.5] × [0, 1] × [-0.5, 0.5]) so rotation turns about the block centre. */
const PREVIEW_GEOS: Record<PickableShape, THREE.BufferGeometry> = {
  rect: new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
  oval: new THREE.CylinderGeometry(0.5, 0.5, 1, 32).translate(0, 0.5, 0),
  triangle: extrudeUnit([[0, -0.5], [0.5, 0.5], [-0.5, 0.5]]),
  hexagon: extrudeUnit([[-0.5, 0], [-0.25, -0.5], [0.25, -0.5], [0.5, 0], [0.25, 0.5], [-0.25, 0.5]]),
};

const ghostIgnoresTransform = (type: BlockType) => isPoint(type) || type === 'doorway';

export interface GhostSpot {
  floorId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  fit: FitResult;
}

type ClientPoint = { clientX: number; clientY: number };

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
  private guides: THREE.LineSegments;
  private handleGroup = new THREE.Group();
  private handles: HandleItem[] = [];
  private hoveredHandle = -1;
  private doorHandleGroup = new THREE.Group();
  private doorHandleOuter: THREE.Mesh;
  private doorHandleInner: THREE.Mesh;
  private hoveredDoor = false;
  private doorDrag: DoorDrag | null = null;
  private blockDrag: BlockDrag | null = null;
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
  /** Alt held: skips position snapping for the current move. */
  private alt = false;
  private boxEl: HTMLElement;
  private box: { x: number; y: number; cell: THREE.Vector2 } | null = null;
  private angleEl: HTMLElement;
  private placeTip: HTMLElement;
  private placeTipName: HTMLElement;
  private placeTipReason: HTMLElement;
  private pointer = { x: 0, y: 0 };
  private hovering = false;
  private lastPointerType: string = COARSE ? 'touch' : 'mouse';
  private touchGhost: GhostSpot | null = null;
  private draggingGhost: { pointerId: number; offsetX: number; offsetY: number } | null = null;
  private rightDown: { x: number; y: number } | null = null;
  private lastActiveFloorId: string | null = null;
  private placeListeners = new Set<() => void>();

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
    this.gizmo.addEventListener('dragging-changed', () => {
      if (this.gizmo.dragging) {
        this.handleGroup.visible = false;
        this.doorHandleGroup.visible = false;
        this.setHoveredHandle(-1);
        this.setHoveredDoor(false);
        if (this.blockDrag && !this.blockDrag.active) this.blockDrag = null;
        if (this.doorDrag && !this.doorDrag.moved) this.doorDrag = null;
      } else {
        this.syncHandles();
      }
    });

    this.handleGroup.visible = false;
    this.handles = HANDLES.map((hDef, index) => {
      const outer = new THREE.Mesh(HANDLE_GEO, HANDLE_BORDER_MAT);
      outer.renderOrder = 25;
      const inner = new THREE.Mesh(HANDLE_GEO, HANDLE_FILL_MAT);
      inner.renderOrder = 26;
      inner.scale.set(0.72, 1, 0.72);
      outer.add(inner);
      this.handleGroup.add(outer);
      return { outer, inner, sx: hDef.sx, sy: hDef.sy, index };
    });

    this.doorHandleGroup.visible = false;
    this.doorHandleOuter = new THREE.Mesh(DOOR_HANDLE_GEO, DOOR_RING_MAT);
    this.doorHandleOuter.renderOrder = 27;
    this.doorHandleInner = new THREE.Mesh(DOOR_HANDLE_GEO, DOOR_FILL_MAT);
    this.doorHandleInner.renderOrder = 28;
    this.doorHandleInner.scale.set(0.74, 1, 0.74);
    this.doorHandleOuter.add(this.doorHandleInner);
    this.doorHandleGroup.add(this.doorHandleOuter);

    this.preview = new THREE.Mesh(
      PREVIEW_GEOS.rect,
      new THREE.MeshBasicMaterial({ color: 0x4c9bff, transparent: true, opacity: 0.4, depthWrite: false }),
    );
    this.preview.renderOrder = 5;
    this.preview.visible = false;

    this.guides = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf5a524, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }),
    );
    this.guides.renderOrder = 20;
    this.guides.frustumCulled = false;
    this.guides.visible = false;

    this.placeTipName = h('span', { class: 'place-tip__name' });
    this.placeTipReason = h('span', { class: 'place-tip__reason', hidden: true });
    this.placeTip = h('div', { class: 'place-tip', hidden: true }, this.placeTipName, this.placeTipReason);
    document.body.append(this.placeTip);

    dom.addEventListener('pointerdown', this.onDown);
    dom.addEventListener('pointermove', this.onMove);
    dom.addEventListener('pointerup', this.onUp);
    dom.addEventListener('pointercancel', this.onCancelPointer);
    dom.addEventListener('pointerleave', () => {
      this.hovering = false;
      if (!this.drawing && !this.touchGhost) this.hidePreview();
      this.view.setHover(null);
      this.setHoveredHandle(-1);
      this.setHoveredDoor(false);
      if (!this.blockDrag?.active && !this.doorDrag) this.dom.style.cursor = '';
    });
    dom.addEventListener('contextmenu', (e) => {
      if (store.mode === 'edit' && store.tool === 'place') {
        e.preventDefault();
        const dragged = !!this.rightDown && Math.hypot(e.clientX - this.rightDown.x, e.clientY - this.rightDown.y) > CLICK_SLOP.mouse;
        this.rightDown = null;
        if (!dragged) store.setTool('move');
      } else {
        this.rightDown = null;
      }
    });
    dom.addEventListener('dblclick', this.onDoubleClick);
    cam.touchOrbit = (e) => {
      if (store.mode !== 'edit') return true;
      if (store.tool === 'draw') return false;
      if (store.tool === 'place' && e && this.isOnTouchGhost(e)) return false;
      if (e && !this.gizmo.axis && !store.multiSelect && this.isOnDraggable(e)) return false;
      return true;
    };
    cam.mousePan = (e) =>
      !(store.mode === 'edit' && store.tool === 'draw')
      && !this.gizmo.axis
      && !(store.mode === 'edit' && this.shift)
      && !(e && !e.shiftKey && !e.ctrlKey && !e.metaKey && !store.multiSelect && this.isOnDraggable(e));
    const keys = (e: KeyboardEvent) => { this.shift = e.shiftKey; this.alt = e.altKey; };
    window.addEventListener('keydown', keys);
    window.addEventListener('keyup', keys);
    window.addEventListener('blur', () => {
      this.shift = false;
      this.alt = false;
      this.hovering = false;
      this.cancelDrag();
      if (store.tool === 'place' && !this.touchGhost) this.hidePreview();
    });
    // Track touch vs mouse input across the whole window so tapping a block in the bar enters touch place mode.
    window.addEventListener('pointerdown', (e) => {
      if (!e.pointerType) return;
      const wasTouch = this.isTouchMode;
      this.lastPointerType = e.pointerType;
      if (wasTouch !== this.isTouchMode) {
        if (!this.isTouchMode) this.touchGhost = null;
        this.notifyPlace();
      }
    }, true);
    // Also read Shift/Alt from the pointer (capture runs before the gizmo's own listener), so a key held
    // before the window had focus still takes effect.
    const pointerMods = (e: PointerEvent) => { this.shift = e.shiftKey; this.alt = e.altKey; };
    dom.addEventListener('pointerdown', pointerMods, true);
    dom.addEventListener('pointermove', pointerMods, true);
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

  /** True on coarse-pointer devices or after a touch event on a hybrid screen. */
  get isTouchMode() {
    return COARSE || this.lastPointerType === 'touch';
  }

  /** Current touch placement ghost (null when not placing on touch). */
  get currentTouchGhost(): GhostSpot | null {
    return this.touchGhost;
  }

  /** Subscribe to touch mode or touch ghost changes (for the quick bar and hint strip). */
  onPlaceState(fn: () => void) {
    this.placeListeners.add(fn);
    return () => this.placeListeners.delete(fn);
  }

  private notifyPlace() {
    this.placeListeners.forEach((fn) => fn());
  }

  private get snapOn() {
    return store.snap && !this.alt;
  }

  /** World units (grid cells) per screen pixel at `at` (or camera pivot). */
  private worldPerPx(at?: THREE.Vector3): number {
    const h = Math.max(1, this.dom.clientHeight);
    const cam = this.cam.camera;
    if (cam instanceof THREE.OrthographicCamera) {
      return (cam.top - cam.bottom) / (cam.zoom * h);
    } else if (cam instanceof THREE.PerspectiveCamera) {
      const dist = at ? cam.position.distanceTo(at) : this.cam.distance;
      return (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / (cam.zoom * h);
    }
    return 0.1;
  }

  /** Snap range in grid cells: about 10 screen pixels at `at` (or camera pivot), clamped to [1, 6]. */
  private snapThreshold(at?: THREE.Vector3): number {
    return THREE.MathUtils.clamp(this.worldPerPx(at) * 10, 1, 6);
  }

  private showGuides(parent: THREE.Object3D, guides: SnapGuide[], y: number) {
    if (!guides.length) {
      this.hideGuides();
      return;
    }
    const pts: number[] = [];
    for (const g of guides) {
      if (g.axis === 'x') pts.push(g.at, y, g.from, g.at, y, g.to);
      else pts.push(g.from, y, g.at, g.to, y, g.at);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.guides.geometry.dispose();
    this.guides.geometry = geom;
    if (this.guides.parent !== parent) parent.add(this.guides);
    this.guides.visible = true;
  }

  private hideGuides() {
    this.guides.visible = false;
  }

  private snapFloorRect(floor: Floor, rect: Rect, ignoreIds: string[]): { x: number; y: number } {
    const floorObj = this.view.floors.get(floor.id);
    if (!this.snapOn || !store.map) {
      this.hideGuides();
      return { x: rect.x, y: rect.y };
    }
    const at = floorObj ? floorObj.group.localToWorld(new THREE.Vector3(rect.x + rect.w / 2, 0, rect.y + rect.h / 2)) : undefined;
    const res = snapRect(rect, blockTargets(store.map, floor, ignoreIds), this.snapThreshold(at));
    if (floorObj) this.showGuides(floorObj.group, res.guides, 0.03);
    else this.hideGuides();
    return { x: res.x, y: res.y };
  }

  private hidePreview() {
    this.preview.visible = false;
    this.placeTip.hidden = true;
    this.hideGuides();
  }

  /** Abandons an active door drag or direct block move/stretch drag and snaps back without saving. */
  cancelDrag(): boolean {
    if (this.doorDrag) {
      const drag = this.doorDrag;
      this.doorDrag = null;
      try {
        if (this.dom.hasPointerCapture(drag.pointerId)) this.dom.releasePointerCapture(drag.pointerId);
      } catch { /* ignore */ }
      this.dom.style.cursor = '';
      this.setHoveredDoor(false);
      if (drag.moved) this.view.previewRoomDoor(drag.blockId, null);
      this.syncHandles();
      return true;
    }
    const drag = this.blockDrag;
    if (!drag) return false;
    this.blockDrag = null;
    if (!drag.active) return false;
    try {
      if (this.dom.hasPointerCapture(drag.pointerId)) this.dom.releasePointerCapture(drag.pointerId);
    } catch { /* ignore */ }
    this.restoreDragTint(drag);
    this.hideGuides();
    this.dom.style.cursor = '';
    const b = store.block(drag.blockId);
    if (b) this.view.setBlockTransform(b, b.x, b.y, b.w, b.h);
    this.sync();
    return true;
  }

  /** Abandons a pending tap, drawing stroke, block drag or ghost drag (e.g. a second finger turned it into a pinch). */
  cancel() {
    this.down = null;
    this.drawing = false;
    this.draggingGhost = null;
    this.cancelDrag();
    if (!this.touchGhost) this.hidePreview();
    this.angleEl.hidden = true;
  }

  get busy() {
    return this.gizmo.dragging || this.drawing || !!this.draggingGhost || !!this.blockDrag?.active || !!this.doorDrag;
  }

  /** Re-attaches the gizmo after selection, tool, mode or map changes. */
  sync() {
    if (this.doorDrag) {
      const d = this.doorDrag;
      this.doorDrag = null;
      if (d.moved) this.view.previewRoomDoor(d.blockId, null);
    }
    if (this.blockDrag) {
      if (this.blockDrag.active) this.restoreDragTint(this.blockDrag);
      this.blockDrag = null;
    }
    this.hoveredHandle = -1;
    this.hoveredDoor = false;
    this.dom.style.cursor = '';
    this.gizmo.camera = this.cam.camera;
    this.multi = null;
    this.building = null;
    this.buildingTurn = null;
    this.turn = null;
    this.angleEl.hidden = true;
    this.hideGuides();
    this.guides.removeFromParent();
    this.handleGroup.removeFromParent();
    this.handleGroup.visible = false;
    this.doorHandleGroup.removeFromParent();
    this.doorHandleGroup.visible = false;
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
    const floorChanged = this.lastActiveFloorId !== store.activeFloorId;
    this.lastActiveFloorId = store.activeFloorId;
    if (store.mode !== 'edit' || (store.tool !== 'draw' && store.tool !== 'place')) {
      this.hidePreview();
      this.preview.removeFromParent();
      if (this.touchGhost || this.draggingGhost) {
        this.touchGhost = null;
        this.draggingGhost = null;
        this.notifyPlace();
      }
    } else if (store.tool === 'draw') {
      this.placeTip.hidden = true;
      if (this.touchGhost || this.draggingGhost) {
        this.touchGhost = null;
        this.draggingGhost = null;
        this.notifyPlace();
      }
    } else if (store.tool === 'place') {
      if (this.isTouchMode) {
        if (floorChanged && this.touchGhost && this.touchGhost.floorId !== store.activeFloorId) {
          this.touchGhost = null;
        }
        this.syncTouchGhost();
      } else if (this.hovering) {
        this.ghostAt(store.drawType, { clientX: this.pointer.x, clientY: this.pointer.y });
      } else {
        this.hidePreview();
      }
    }
    this.dom.dataset.tool = store.mode === 'play' ? 'play' : store.tool;
    this.syncHandles();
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
  private ndc(e: ClientPoint) {
    const r = this.dom.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Unclamped fractional floor-local point under the cursor on a floor's elevation plane, or null if missed. */
  private planePointAt(e: ClientPoint, floor: Floor): { x: number; y: number } | null {
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -store.floorElevation(floor));
    const hit = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    return this.view.toFloor(floor.id, hit);
  }

  /** Unclamped grid cell under the cursor on a floor's elevation plane, or null if the ray misses it. */
  private planeCellAt(e: ClientPoint, floor: Floor): THREE.Vector2 | null {
    const local = this.planePointAt(e, floor);
    return local ? new THREE.Vector2(Math.floor(local.x), Math.floor(local.y)) : null;
  }

  // ── Direct block drag & stretch handles ──────────────────
  /** The single selected block eligible for direct move/stretch, or null. */
  private draggableBlock(): Block | null {
    if (store.mode !== 'edit') return null;
    if (store.tool !== 'move' && store.tool !== 'scale') return null;
    const b = store.selectedBlock();
    if (!b || store.isHiddenInEditor(b)) return null;
    const floor = store.floor(b.floorId);
    const mesh = this.view.blockMeshes.get(b.id);
    if (!floor?.visible || !mesh?.visible) return null;
    return b;
  }

  private canStretch(b: Block): boolean {
    return !isPoint(b.type) && b.type !== 'doorway';
  }

  /** Places or hides the 8 edge/corner stretch handles and (for walled rooms) the amber door handle. */
  private syncHandles(override?: { x: number; y: number; w: number; h: number }) {
    const b = this.draggableBlock();
    const floorObj = b ? this.view.floors.get(b.floorId) : null;
    if (!b || !floorObj || !this.canStretch(b) || this.gizmo.dragging) {
      this.handleGroup.visible = false;
      this.handleGroup.removeFromParent();
    } else {
      const r = override ?? (this.blockDrag?.active && this.blockDrag.blockId === b.id
        ? { x: this.blockDrag.x, y: this.blockDrag.y, w: this.blockDrag.w, h: this.blockDrag.h }
        : b);
      const deg = blockRotation(b);
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      if (this.handleGroup.parent !== floorObj.group) floorObj.group.add(this.handleGroup);
      for (const hItem of this.handles) {
        const lx = hItem.sx * (r.w / 2);
        const ly = hItem.sy * (r.h / 2);
        hItem.outer.position.set(cx + lx * cos - ly * sin, 0.04, cy + lx * sin + ly * cos);
        hItem.outer.rotation.set(0, -rad, 0);
      }
      this.handleGroup.visible = true;
      this.updateHandleColors();
    }
    this.syncDoorHandle();
    this.updateHandles();
  }

  /** Places or hides the amber door handle for a single selected room with walls. */
  private syncDoorHandle() {
    const b = this.draggableBlock();
    const floor = b ? store.floor(b.floorId) : null;
    const floorObj = b ? this.view.floors.get(b.floorId) : null;
    if (
      !b || !floor || !floorObj || !store.map ||
      b.type !== 'room' || !b.walls || store.hiddenTypes.has('wall') ||
      this.gizmo.dragging || this.blockDrag?.active
    ) {
      this.doorHandleGroup.visible = false;
      this.doorHandleGroup.removeFromParent();
      return;
    }
    const blocksOnFloor = store.blocksOn(floor.id);
    const candidate = this.doorDrag?.moved && this.doorDrag.blockId === b.id && this.doorDrag.candidate
      ? { ...b, door: this.doorDrag.candidate }
      : b;
    let resolved = roomDoor(candidate, blocksOnFloor, floor);
    if (!resolved || !resolved.cells.length) {
      // No walkway touches this room yet: show the handle at the default door spot (unturned bottom, middle;
      // falling back to another side if bottom sits on the floor edge) without drawing a gap until dragged.
      for (const side of ['bottom', 'right', 'top', 'left'] as const) {
        resolved = roomDoor({ ...b, door: { side, at: 0.5 } }, blocksOnFloor, floor);
        if (resolved && resolved.cells.length) break;
      }
    }
    if (!resolved || !resolved.cells.length) {
      this.doorHandleGroup.visible = false;
      this.doorHandleGroup.removeFromParent();
      return;
    }
    const pos = doorHandlePos(resolved);
    if (this.doorHandleGroup.parent !== floorObj.group) floorObj.group.add(this.doorHandleGroup);
    this.doorHandleOuter.position.set(pos.x, 0.05, pos.y);
    this.doorHandleGroup.visible = true;
    this.updateDoorHandleColor();
  }

  /** Keeps stretch handles (~12/24 px) and the door handle (~14/26 px) constant on screen as the camera moves or zooms. */
  updateHandles() {
    if (!this.handleGroup.visible && !this.doorHandleGroup.visible) return;
    const b = this.draggableBlock();
    if (!b) {
      this.handleGroup.visible = false;
      this.doorHandleGroup.visible = false;
      return;
    }
    const tmp = new THREE.Vector3();
    if (this.handleGroup.visible) {
      const w = this.blockDrag?.active && this.blockDrag.blockId === b.id ? this.blockDrag.w : b.w;
      const h = this.blockDrag?.active && this.blockDrag.blockId === b.id ? this.blockDrag.h : b.h;
      this.handleGroup.updateWorldMatrix(true, false);
      const px = this.isTouchMode ? 24 : 12;
      const maxCell = Math.max(0.35, Math.min(w, h) * 0.45);
      for (const hItem of this.handles) {
        hItem.outer.getWorldPosition(tmp);
        const s = THREE.MathUtils.clamp(this.worldPerPx(tmp) * px, 0.08, maxCell);
        hItem.outer.scale.set(s, 1, s);
      }
    }
    if (this.doorHandleGroup.visible) {
      this.doorHandleGroup.updateWorldMatrix(true, false);
      const doorPx = this.isTouchMode ? 26 : 14;
      this.doorHandleOuter.getWorldPosition(tmp);
      const ds = THREE.MathUtils.clamp(this.worldPerPx(tmp) * doorPx, 0.12, 1.6);
      this.doorHandleOuter.scale.set(ds, 1, ds);
    }
  }

  private updateDoorHandleColor() {
    this.doorHandleInner.material = this.doorDrag || this.hoveredDoor ? DOOR_ACTIVE_MAT : DOOR_FILL_MAT;
  }

  private setHoveredDoor(over: boolean) {
    if (this.hoveredDoor === over) return;
    this.hoveredDoor = over;
    this.updateDoorHandleColor();
  }

  /** Screen-space hit test for the door handle (wins over stretch handles when both are in range). */
  private pickDoorHandle(e: ClientPoint & { pointerType?: string }): boolean {
    if (!this.doorHandleGroup.visible) return false;
    this.doorHandleGroup.updateWorldMatrix(true, true);
    const rect = this.dom.getBoundingClientRect();
    const hitRadius = e.pointerType === 'touch' || this.isTouchMode ? 20 : 12;
    const p = new THREE.Vector3();
    this.doorHandleOuter.getWorldPosition(p);
    p.project(this.cam.camera);
    if (p.z < -1 || p.z > 1) return false;
    const sx = rect.left + ((p.x + 1) / 2) * rect.width;
    const sy = rect.top + ((1 - p.y) / 2) * rect.height;
    return Math.hypot(e.clientX - sx, e.clientY - sy) <= hitRadius;
  }

  private updateHandleColors() {
    const drag = this.blockDrag;
    const activeIdx = drag?.active && drag.kind === 'stretch' ? drag.handleIndex : -1;
    const bad = !!drag?.active && !drag.fit.ok;
    for (const hItem of this.handles) {
      if (hItem.index === activeIdx) hItem.inner.material = bad ? HANDLE_BAD_MAT : HANDLE_ACTIVE_MAT;
      else if (hItem.index === this.hoveredHandle) hItem.inner.material = HANDLE_ACTIVE_MAT;
      else hItem.inner.material = HANDLE_FILL_MAT;
    }
  }

  private setHoveredHandle(index: number) {
    if (this.hoveredHandle === index) return;
    this.hoveredHandle = index;
    this.updateHandleColors();
  }

  /** Screen-space hit test for the 8 stretch handles (works cleanly at any camera angle). */
  private pickHandle(e: PointerEvent): HandleItem | null {
    if (!this.handleGroup.visible) return null;
    this.handleGroup.updateWorldMatrix(true, true);
    const rect = this.dom.getBoundingClientRect();
    const hitRadius = e.pointerType === 'touch' || this.isTouchMode ? 18 : 10;
    const cam = this.cam.camera;
    const p = new THREE.Vector3();
    let best: HandleItem | null = null;
    let bestDist = hitRadius;
    for (const hItem of this.handles) {
      hItem.outer.getWorldPosition(p);
      p.project(cam);
      if (p.z < -1 || p.z > 1) continue;
      const sx = rect.left + ((p.x + 1) / 2) * rect.width;
      const sy = rect.top + ((1 - p.y) / 2) * rect.height;
      const d = Math.hypot(e.clientX - sx, e.clientY - sy);
      if (d <= bestDist) {
        bestDist = d;
        best = hItem;
      }
    }
    return best;
  }

  /** Resize cursor matching the handle's outward direction on screen (accounts for block turn and camera yaw). */
  private handleCursor(hItem: HandleItem): string {
    const b = this.draggableBlock();
    if (!b) return '';
    const r = this.blockDrag?.active && this.blockDrag.blockId === b.id ? this.blockDrag : b;
    const center = this.view.toWorld(b.floorId, r.x + r.w / 2, r.y + r.h / 2, 0.04);
    const pos = hItem.outer.getWorldPosition(new THREE.Vector3());
    const cam = this.cam.camera;
    center.project(cam);
    pos.project(cam);
    const rect = this.dom.getBoundingClientRect();
    const dx = (pos.x - center.x) * rect.width;
    const dy = -(pos.y - center.y) * rect.height;
    const deg = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180;
    if (deg < 22.5 || deg >= 157.5) return 'ew-resize';
    if (deg < 67.5) return 'nwse-resize';
    if (deg < 112.5) return 'ns-resize';
    return 'nesw-resize';
  }

  private isOnDraggable(e: PointerEvent): boolean {
    const b = this.draggableBlock();
    if (!b) return false;
    if (this.pickDoorHandle(e)) return true;
    if (this.pickHandle(e)) return true;
    return this.pickBlock(e) === b.id;
  }

  private updateDoorDrag(e: PointerEvent, drag: DoorDrag) {
    const b = store.block(drag.blockId);
    const floor = b ? store.floor(b.floorId) : null;
    if (!b || !floor || !store.map) return;
    const pt = this.planePointAt(e, floor);
    if (!pt || Math.abs(pt.x) > floor.gridW + 200 || Math.abs(pt.y) > floor.gridH + 200) return;

    const candidate = pointerToRoomDoor(b, pt);
    drag.candidate = candidate;

    const resolved = roomDoor({ ...b, door: candidate }, store.blocksOn(floor.id), floor);
    const key = doorResolvedKey(resolved);
    if (key !== drag.lastResolvedKey) {
      drag.lastResolvedKey = key;
      this.view.previewRoomDoor(b.id, candidate);
      if (resolved && resolved.cells.length) {
        const pos = doorHandlePos(resolved);
        this.doorHandleOuter.position.set(pos.x, 0.05, pos.y);
        this.doorHandleGroup.visible = true;
        this.updateHandles();
      }
    }
  }

  private checkCandidateFit(b: Block, x: number, y: number, w: number, h: number): FitResult {
    if (!store.map) return { ok: false, reason: 'outside', cells: [] };
    if (x < 0 || y < 0) return { ok: false, reason: 'outside', cells: [{ x, y }] };
    return checkFit(store.map, { ...b, x, y, w, h }, new Set([b.id]));
  }

  private captureDragTint(drag: BlockDrag) {
    if (drag.savedMat) return;
    const mesh = this.view.blockMeshes.get(drag.blockId);
    if (!mesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    drag.savedMat = {
      color: mat.color.clone(),
      emissive: mat.emissive.clone(),
      emissiveIntensity: mat.emissiveIntensity,
    };
  }

  private applyDragTint(drag: BlockDrag, bad: boolean) {
    const mesh = this.view.blockMeshes.get(drag.blockId);
    const saved = drag.savedMat;
    if (!mesh || !saved) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (bad) {
      mat.color.set(GHOST_BAD);
      mat.emissive.set(GHOST_BAD);
      mat.emissiveIntensity = 0.35;
    } else {
      mat.color.copy(saved.color);
      mat.emissive.copy(saved.emissive);
      mat.emissiveIntensity = saved.emissiveIntensity;
    }
  }

  private restoreDragTint(drag: BlockDrag) {
    this.applyDragTint(drag, false);
  }

  private updateBodyDrag(e: PointerEvent, drag: BlockDrag) {
    const b = store.block(drag.blockId);
    const floor = b ? store.floor(b.floorId) : null;
    if (!b || !floor || !store.map) return;
    const raw = this.planeCellAt(e, floor);
    if (!raw || Math.abs(raw.x) > floor.gridW + 200 || Math.abs(raw.y) > floor.gridH + 200) return;

    let x = raw.x - drag.offsetX;
    let y = raw.y - drag.offsetY;
    const r = blockCellBounds({ x, y, w: b.w, h: b.h, rotation: b.rotation });
    const pos = this.snapFloorRect(floor, { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }, [b.id]);
    x += pos.x - r.x0;
    y += pos.y - r.y0;
    x = THREE.MathUtils.clamp(x, 0, Math.max(0, floor.gridW - b.w));
    y = THREE.MathUtils.clamp(y, 0, Math.max(0, floor.gridH - b.h));

    drag.x = x;
    drag.y = y;
    drag.w = b.w;
    drag.h = b.h;
    drag.fit = this.checkCandidateFit(b, x, y, b.w, b.h);
    this.view.setBlockTransform(b, x, y, b.w, b.h);
    this.applyDragTint(drag, !drag.fit.ok);
    this.syncHandles({ x, y, w: b.w, h: b.h });
  }

  private updateStretchDrag(e: PointerEvent, drag: BlockDrag) {
    const b = store.block(drag.blockId);
    const floor = b ? store.floor(b.floorId) : null;
    const floorObj = floor ? this.view.floors.get(floor.id) : null;
    if (!b || !floor || !floorObj || !store.map) return;
    const pt = this.planePointAt(e, floor);
    if (!pt || Math.abs(pt.x) > floor.gridW + 200 || Math.abs(pt.y) > floor.gridH + 200) return;

    const deg = blockRotation(b);
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const cx0 = drag.origX + drag.origW / 2;
    const cy0 = drag.origY + drag.origH / 2;

    // Unrotate pointer into the block's local frame centred at (cx0, cy0).
    const dx = pt.x - cx0;
    const dy = pt.y - cy0;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;

    const uMin0 = -drag.origW / 2, uMax0 = drag.origW / 2;
    const vMin0 = -drag.origH / 2, vMax0 = drag.origH / 2;
    let uMin = uMin0, uMax = uMax0;
    let vMin = vMin0, vMax = vMax0;
    let w = drag.origW;
    let h = drag.origH;

    if (drag.sx > 0) {
      w = THREE.MathUtils.clamp(Math.round(u - uMin0), 1, floor.gridW);
      uMax = uMin0 + w;
    } else if (drag.sx < 0) {
      w = THREE.MathUtils.clamp(Math.round(uMax0 - u), 1, floor.gridW);
      uMin = uMax0 - w;
    }
    if (drag.sy > 0) {
      h = THREE.MathUtils.clamp(Math.round(v - vMin0), 1, floor.gridH);
      vMax = vMin0 + h;
    } else if (drag.sy < 0) {
      h = THREE.MathUtils.clamp(Math.round(vMax0 - v), 1, floor.gridH);
      vMin = vMax0 - h;
    }

    const um = (uMin + uMax) / 2;
    const vm = (vMin + vMax) / 2;
    let cx = cx0 + um * cos - vm * sin;
    let cy = cy0 + um * sin + vm * cos;
    let x = Math.round(cx - w / 2);
    let y = Math.round(cy - h / 2);

    // With Snap on and a multiple-of-90° turn, snap the moving edge(s) against floor and block targets.
    if (this.snapOn && deg % 90 === 0) {
      const fx = Math.round(drag.sx * cos - drag.sy * sin);
      const fy = Math.round(drag.sx * sin + drag.sy * cos);
      const targets = blockTargets(store.map, floor, [b.id]);
      const guides: SnapGuide[] = [];
      if (deg === 0 || deg === 180) {
        let x0 = x, x1 = x + w, y0 = y, y1 = y + h;
        const edgeX = fx > 0 ? x1 : fx < 0 ? x0 : x0;
        const edgeY = fy > 0 ? y1 : fy < 0 ? y0 : y0;
        const at = floorObj.group.localToWorld(new THREE.Vector3(fx !== 0 ? edgeX : (x0 + x1) / 2, 0, fy !== 0 ? edgeY : (y0 + y1) / 2));
        const res = snapRect(
          { x: edgeX, y: edgeY, w: fx === 0 ? x1 - x0 : 0, h: fy === 0 ? y1 - y0 : 0 },
          targets,
          this.snapThreshold(at),
        );
        const gx = fx !== 0 ? res.guides.find((g) => g.axis === 'x') : undefined;
        const gy = fy !== 0 ? res.guides.find((g) => g.axis === 'y') : undefined;
        let keptGx: SnapGuide | undefined;
        let keptGy: SnapGuide | undefined;
        if (gx) {
          if (fx > 0 && res.x - x0 >= 1 && res.x - x0 <= floor.gridW) { x1 = res.x; keptGx = gx; }
          else if (fx < 0 && x1 - res.x >= 1 && x1 - res.x <= floor.gridW) { x0 = res.x; keptGx = gx; }
        }
        if (gy) {
          if (fy > 0 && res.y - y0 >= 1 && res.y - y0 <= floor.gridH) { y1 = res.y; keptGy = gy; }
          else if (fy < 0 && y1 - res.y >= 1 && y1 - res.y <= floor.gridH) { y0 = res.y; keptGy = gy; }
        }
        x = x0; y = y0; w = x1 - x0; h = y1 - y0;
        if (keptGx) guides.push({ ...keptGx, from: Math.min(keptGx.from, y0), to: Math.max(keptGx.to, y1) });
        if (keptGy) guides.push({ ...keptGy, from: Math.min(keptGy.from, x0), to: Math.max(keptGy.to, x1) });
      } else {
        // 90° or -90°: floor X extent is h, floor Y extent is w.
        let bx0 = cx - h / 2, bx1 = cx + h / 2;
        let by0 = cy - w / 2, by1 = cy + w / 2;
        const edgeX = fx > 0 ? bx1 : fx < 0 ? bx0 : bx0;
        const edgeY = fy > 0 ? by1 : fy < 0 ? by0 : by0;
        const at = floorObj.group.localToWorld(new THREE.Vector3(fx !== 0 ? edgeX : cx, 0, fy !== 0 ? edgeY : cy));
        const res = snapRect(
          { x: edgeX, y: edgeY, w: fx === 0 ? bx1 - bx0 : 0, h: fy === 0 ? by1 - by0 : 0 },
          targets,
          this.snapThreshold(at),
        );
        const gx = fx !== 0 ? res.guides.find((g) => g.axis === 'x') : undefined;
        const gy = fy !== 0 ? res.guides.find((g) => g.axis === 'y') : undefined;
        let keptGx: SnapGuide | undefined;
        let keptGy: SnapGuide | undefined;
        if (gx) {
          if (fx > 0) {
            const nextH = Math.round(res.x - bx0);
            if (nextH >= 1 && nextH <= floor.gridH) { h = nextH; bx1 = bx0 + h; cx = (bx0 + bx1) / 2; keptGx = gx; }
          } else if (fx < 0) {
            const nextH = Math.round(bx1 - res.x);
            if (nextH >= 1 && nextH <= floor.gridH) { h = nextH; bx0 = bx1 - h; cx = (bx0 + bx1) / 2; keptGx = gx; }
          }
        }
        if (gy) {
          if (fy > 0) {
            const nextW = Math.round(res.y - by0);
            if (nextW >= 1 && nextW <= floor.gridW) { w = nextW; by1 = by0 + w; cy = (by0 + by1) / 2; keptGy = gy; }
          } else if (fy < 0) {
            const nextW = Math.round(by1 - res.y);
            if (nextW >= 1 && nextW <= floor.gridW) { w = nextW; by0 = by1 - w; cy = (by0 + by1) / 2; keptGy = gy; }
          }
        }
        x = Math.round(cx - w / 2);
        y = Math.round(cy - h / 2);
        if (keptGx) guides.push({ ...keptGx, from: Math.min(keptGx.from, by0), to: Math.max(keptGx.to, by1) });
        if (keptGy) guides.push({ ...keptGy, from: Math.min(keptGy.from, bx0), to: Math.max(keptGy.to, bx1) });
      }
      this.showGuides(floorObj.group, guides, 0.03);
    } else {
      this.hideGuides();
    }

    drag.x = x;
    drag.y = y;
    drag.w = w;
    drag.h = h;
    drag.fit = this.checkCandidateFit(b, x, y, w, h);
    this.view.setBlockTransform(b, x, y, w, h);
    this.applyDragTint(drag, !drag.fit.ok);
    this.syncHandles({ x, y, w, h });
  }

  /** Grid cell under the cursor on `floor` (defaults to the active floor), or null when off the floor. */
  private cellAt(e: ClientPoint, clamp = false, floor = store.activeFloor()): THREE.Vector2 | null {
    if (!floor) return null;
    const cell = this.planeCellAt(e, floor);
    if (!cell) return null;
    if (clamp) {
      cell.x = THREE.MathUtils.clamp(cell.x, 0, floor.gridW - 1);
      cell.y = THREE.MathUtils.clamp(cell.y, 0, floor.gridH - 1);
    } else if (cell.x < 0 || cell.y < 0 || cell.x >= floor.gridW || cell.y >= floor.gridH) return null;
    return cell;
  }

  private placeBlockName(type: BlockType) {
    return store.drawPreset === 'walledRoom' && type === 'room' ? 'Room with walls' : TYPE_DEFAULTS[type].label;
  }

  private ghostSize(type: BlockType, floor: Floor): { w: number; h: number } {
    const size = DROP_SIZE[type];
    const scale = ghostIgnoresTransform(type) ? 1 : store.placeScale;
    return {
      w: Math.min(floor.gridW, Math.max(1, Math.round(size.w * scale))),
      h: Math.min(floor.gridH, Math.max(1, Math.round(size.h * scale))),
    };
  }

  private ghostRotation(type: BlockType): number {
    return ghostIgnoresTransform(type) ? 0 : store.placeRotation;
  }

  /** Snaps the ghost by its turned outline and shifts x, y by the same amount. */
  private snapGhostCell(floor: Floor, x: number, y: number, w: number, h: number, rotation: number): { x: number; y: number } {
    const r = blockCellBounds({ x, y, w, h, rotation });
    const pos = this.snapFloorRect(floor, { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }, []);
    return { x: x + (pos.x - r.x0), y: y + (pos.y - r.y0) };
  }

  /** Checks fit for a ghost at `(x, y)` on `floor` and updates the preview mesh colour and transform. */
  private showGhostAtCell(type: BlockType, floor: Floor, x: number, y: number): GhostSpot | null {
    const floorObj = this.view.floors.get(floor.id);
    if (!floorObj || !store.map) return null;
    const { w, h } = this.ghostSize(type, floor);
    const rotation = this.ghostRotation(type);
    const d = TYPE_DEFAULTS[type];
    const walledRoom = type === 'room' && store.drawPreset === 'walledRoom';
    const height = Math.max(Math.min(walledRoom ? 0.1 : d.height, 1), 0.06);
    const shape: PickableShape = isPoint(type) ? 'rect' : store.drawShape;

    const ghost: Block = {
      id: '__ghost',
      floorId: floor.id,
      type,
      x,
      y,
      w,
      h,
      height: walledRoom ? 0.1 : d.height,
      color: d.color,
      label: '',
      linkId: null,
      direction: 'both',
      rotation,
      ...(walledRoom ? { walls: true } : {}),
      ...(shape !== 'rect' ? { shape } : {}),
    };
    const fit = checkFit(store.map, ghost);

    if (this.preview.parent !== floorObj.group) floorObj.group.add(this.preview);
    this.preview.geometry = PREVIEW_GEOS[shape];
    this.preview.position.set(x + w / 2, 0.01, y + h / 2);
    this.preview.rotation.set(0, (-rotation * Math.PI) / 180, 0);
    this.preview.scale.set(w, height, h);
    (this.preview.material as THREE.MeshBasicMaterial).color.set(fit.ok ? GHOST_OK : GHOST_BAD);
    this.preview.visible = true;
    return { floorId: floor.id, x, y, w, h, rotation, fit };
  }

  private updatePlaceTip(type: BlockType, fit: FitResult, clientX: number, clientY: number) {
    this.placeTipName.textContent = this.placeBlockName(type);
    const msg = !fit.ok && store.map ? fitMessage(store.map, fit) : '';
    this.placeTipReason.textContent = msg;
    this.placeTipReason.hidden = !msg;
    this.placeTip.classList.toggle('is-ok', fit.ok);
    this.placeTip.classList.toggle('is-bad', !fit.ok);
    this.placeTip.style.top = `${Math.max(44, clientY)}px`;
    this.placeTip.hidden = false;
    // Keep the tip on screen (it is centred on the pointer).
    const half = this.placeTip.offsetWidth / 2;
    this.placeTip.style.left = `${Math.max(half + 8, Math.min(clientX, innerWidth - half - 8))}px`;
  }

  /**
   * Shows a placement ghost at the cell under `e` (preferring any visible floor slab under the
   * pointer, falling back to the active floor plane) and checks whether it fits.
   * Pass `e = null` to hide the ghost and floating label.
   */
  ghostAt(type: BlockType, e: ClientPoint | null, showTip = true): GhostSpot | null {
    if (!e || !store.map) {
      this.hidePreview();
      return null;
    }
    if ('altKey' in e) this.alt = !!(e as PointerEvent).altKey;
    const rect = this.dom.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      this.hidePreview();
      return null;
    }
    const over = document.elementFromPoint(e.clientX, e.clientY);
    if (over && over !== this.dom && over.closest('.palette, .panel, .topbar, .block-menu, .shape-menu, .quick-bar, .view-cube, .labels-menu, .tidy-badge, .show-map-chip')) {
      this.hidePreview();
      return null;
    }

    const hitFloorId = this.pickFloor(e);
    const floor = (hitFloorId ? store.floor(hitFloorId) : null) ?? store.activeFloor();
    if (!floor) {
      this.hidePreview();
      return null;
    }

    const raw = this.planeCellAt(e, floor);
    if (!raw || Math.abs(raw.x) > floor.gridW + 200 || Math.abs(raw.y) > floor.gridH + 200) {
      this.hidePreview();
      return null;
    }

    const { w, h } = this.ghostSize(type, floor);
    const rotation = this.ghostRotation(type);
    const x = raw.x - Math.floor(w / 2);
    const y = raw.y - Math.floor(h / 2);
    const pos = this.snapGhostCell(floor, x, y, w, h, rotation);
    const spot = this.showGhostAtCell(type, floor, pos.x, pos.y);
    if (!spot) {
      this.hidePreview();
      return null;
    }

    if (showTip) this.updatePlaceTip(type, spot.fit, e.clientX, e.clientY);
    else this.placeTip.hidden = true;
    return spot;
  }

  /** Puts the touch ghost in the middle of the current view on `floor` (or the floor centre). */
  private initTouchGhost(floor = store.activeFloor()) {
    if (!floor || !store.map) {
      this.touchGhost = null;
      this.hidePreview();
      this.notifyPlace();
      return;
    }
    const { w, h } = this.ghostSize(store.drawType, floor);
    const rotation = this.ghostRotation(store.drawType);
    let cx = Math.floor(floor.gridW / 2);
    let cy = Math.floor(floor.gridH / 2);
    this.ray.setFromCamera(new THREE.Vector2(0, 0), this.cam.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -store.floorElevation(floor));
    const hit = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (hit) {
      const local = this.view.toFloor(floor.id, hit);
      const lx = Math.floor(local.x);
      const ly = Math.floor(local.y);
      if (lx >= 0 && ly >= 0 && lx < floor.gridW && ly < floor.gridH) {
        cx = lx;
        cy = ly;
      }
    }
    const x = Math.max(0, Math.min(floor.gridW - w, cx - Math.floor(w / 2)));
    const y = Math.max(0, Math.min(floor.gridH - h, cy - Math.floor(h / 2)));
    const pos = this.snapGhostCell(floor, x, y, w, h, rotation);
    this.touchGhost = this.showGhostAtCell(store.drawType, floor, pos.x, pos.y);
    this.placeTip.hidden = true;
    this.notifyPlace();
  }

  private syncTouchGhost() {
    const active = store.activeFloor();
    if (!active || !store.map) {
      this.touchGhost = null;
      this.hidePreview();
      this.notifyPlace();
      return;
    }
    const cur = this.touchGhost;
    const curFloor = cur ? store.floor(cur.floorId) : null;
    if (!cur || !curFloor) {
      this.initTouchGhost(active);
      return;
    }
    const { w, h } = this.ghostSize(store.drawType, curFloor);
    const rotation = this.ghostRotation(store.drawType);
    const x = cur.w === w ? cur.x : Math.round(cur.x + (cur.w - w) / 2);
    const y = cur.h === h ? cur.y : Math.round(cur.y + (cur.h - h) / 2);
    const pos = this.snapGhostCell(curFloor, x, y, w, h, rotation);
    this.touchGhost = this.showGhostAtCell(store.drawType, curFloor, pos.x, pos.y);
    this.placeTip.hidden = true;
    this.notifyPlace();
  }

  private isOnTouchGhost(e: ClientPoint): boolean {
    const g = this.touchGhost;
    if (!g || !this.preview.visible) return false;
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    if (this.ray.intersectObject(this.preview, false).length > 0) return true;
    const floor = store.floor(g.floorId);
    if (!floor) return false;
    const cell = this.planeCellAt(e, floor);
    const b = blockCellBounds(g);
    return !!cell && cell.x >= b.x0 && cell.x < b.x1 && cell.y >= b.y0 && cell.y < b.y1;
  }

  private commitPlace(type: BlockType, spot: GhostSpot) {
    if (spot.floorId !== store.activeFloorId) store.setActiveFloor(spot.floorId);
    const block = store.addBlock(type, spot.floorId, spot.x, spot.y, spot.w, spot.h, spot.rotation);
    if (block.type === 'doorway') {
      const partner = store.linkedBlocks(block)[0];
      if (partner) toast(`Linked to ${store.floorTitle(partner.floorId)}`);
    }
  }

  /** Touch "Place" button: drops the touch ghost if it fits, else toasts why it can't go there. */
  placeTouchGhost() {
    if (store.mode !== 'edit' || store.tool !== 'place' || !store.map) return;
    const g = this.touchGhost;
    if (!g) return;
    const floor = store.floor(g.floorId);
    if (!floor) return;
    const fresh = this.showGhostAtCell(store.drawType, floor, g.x, g.y);
    this.touchGhost = fresh;
    if (!fresh) { this.notifyPlace(); return; }
    if (!fresh.fit.ok) {
      toast(fitMessage(store.map, fresh.fit));
      this.notifyPlace();
      return;
    }
    this.commitPlace(store.drawType, fresh);
  }

  private pickBlock(e: ClientPoint): string | null {
    this.ray.setFromCamera(this.ndc(e), this.cam.camera);
    const hit = this.ray.intersectObjects(this.view.pickables(), false)[0];
    return hit ? (hit.object.userData.blockId as string) : null;
  }

  /** Raycasts visible floor slabs; prefers a building floor when it shares elevation with a site slab. */
  private pickFloor(e: ClientPoint): string | null {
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
    const w = Math.abs(a.x - b.x) + 1, d = Math.abs(a.y - b.y) + 1;
    const h = Math.min(TYPE_DEFAULTS[store.drawType].height, 1);
    this.preview.geometry = PREVIEW_GEOS.rect;
    this.preview.position.set(x0 + w / 2, 0.01, y0 + d / 2);
    this.preview.rotation.set(0, 0, 0);
    this.preview.scale.set(w, Math.max(h, 0.06), d);
    (this.preview.material as THREE.MeshBasicMaterial).color.set(TYPE_DEFAULTS[store.drawType].color);
    this.preview.visible = true;
  }

  // ── Pointer handling ─────────────────────────────────────
  private onDown = (e: PointerEvent) => {
    this.pointer.x = e.clientX;
    this.pointer.y = e.clientY;
    if (e.button === 2) {
      this.rightDown = { x: e.clientX, y: e.clientY };
      return;
    }
    this.rightDown = null;
    if (e.button !== 0 || this.cam.wantsPointer(e) || this.gizmo.axis) return;
    if (store.mode === 'edit' && store.tool === 'place' && e.pointerType === 'touch' && this.touchGhost && this.isOnTouchGhost(e)) {
      const g = this.touchGhost;
      const floor = store.floor(g.floorId);
      const cell = floor ? this.planeCellAt(e, floor) : null;
      const b = blockCellBounds(g);
      const offsetX = cell
        ? THREE.MathUtils.clamp(cell.x - g.x, b.x0 - g.x, b.x1 - 1 - g.x)
        : Math.floor(g.w / 2);
      const offsetY = cell
        ? THREE.MathUtils.clamp(cell.y - g.y, b.y0 - g.y, b.y1 - 1 - g.y)
        : Math.floor(g.h / 2);
      this.draggingGhost = { pointerId: e.pointerId, offsetX, offsetY };
      try { this.dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      return;
    }
    const dragBlock = !e.shiftKey && !e.ctrlKey && !e.metaKey && !store.multiSelect ? this.draggableBlock() : null;
    if (dragBlock) {
      if (this.pickDoorHandle(e)) {
        const floor = store.floor(dragBlock.floorId);
        const initial = floor ? roomDoor(dragBlock, store.blocksOn(floor.id), floor) : null;
        this.view.setHover(null);
        this.setHoveredHandle(-1);
        this.doorDrag = {
          pointerId: e.pointerId,
          blockId: dragBlock.id,
          floorId: dragBlock.floorId,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          candidate: null,
          lastResolvedKey: doorResolvedKey(initial),
        };
        this.updateDoorHandleColor();
        if (e.pointerType !== 'touch') this.dom.style.cursor = 'grabbing';
        try { this.dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        return;
      }
      const handle = this.pickHandle(e);
      if (handle) {
        this.view.setHover(null);
        this.blockDrag = {
          kind: 'stretch',
          pointerId: e.pointerId,
          blockId: dragBlock.id,
          floorId: dragBlock.floorId,
          active: true,
          startX: e.clientX,
          startY: e.clientY,
          offsetX: 0,
          offsetY: 0,
          handleIndex: handle.index,
          sx: handle.sx,
          sy: handle.sy,
          origX: dragBlock.x,
          origY: dragBlock.y,
          origW: dragBlock.w,
          origH: dragBlock.h,
          x: dragBlock.x,
          y: dragBlock.y,
          w: dragBlock.w,
          h: dragBlock.h,
          fit: { ok: true },
          savedMat: null,
        };
        this.captureDragTint(this.blockDrag);
        this.updateHandleColors();
        if (e.pointerType !== 'touch') this.dom.style.cursor = this.handleCursor(handle);
        try { this.dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        return;
      }
      if (this.pickBlock(e) === dragBlock.id) {
        const floor = store.floor(dragBlock.floorId);
        const cell = floor ? this.planeCellAt(e, floor) : null;
        const validCell = cell && floor
          && Math.abs(cell.x - dragBlock.x) <= floor.gridW + 200
          && Math.abs(cell.y - dragBlock.y) <= floor.gridH + 200;
        const offsetX = validCell ? cell.x - dragBlock.x : Math.floor(dragBlock.w / 2);
        const offsetY = validCell ? cell.y - dragBlock.y : Math.floor(dragBlock.h / 2);
        this.blockDrag = {
          kind: 'move',
          pointerId: e.pointerId,
          blockId: dragBlock.id,
          floorId: dragBlock.floorId,
          active: false,
          startX: e.clientX,
          startY: e.clientY,
          offsetX,
          offsetY,
          handleIndex: -1,
          sx: 0,
          sy: 0,
          origX: dragBlock.x,
          origY: dragBlock.y,
          origW: dragBlock.w,
          origH: dragBlock.h,
          x: dragBlock.x,
          y: dragBlock.y,
          w: dragBlock.w,
          h: dragBlock.h,
          fit: { ok: true },
          savedMat: null,
        };
        this.down = { x: e.clientX, y: e.clientY, cell: null, button: e.button };
        return;
      }
    }
    const cell = store.mode === 'edit' && store.tool === 'draw' ? this.cellAt(e) : null;
    this.down = { x: e.clientX, y: e.clientY, cell, button: e.button };
    // Shift-drag on the floor: box select.
    if (store.mode === 'edit' && store.tool !== 'draw' && store.tool !== 'place' && e.shiftKey && e.pointerType !== 'touch') {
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
    if (e.pointerType !== 'touch') this.hovering = true;
    if (this.draggingGhost && e.pointerId === this.draggingGhost.pointerId) {
      const hitFloorId = this.pickFloor(e);
      const floor = (hitFloorId ? store.floor(hitFloorId) : null)
        ?? (this.touchGhost ? store.floor(this.touchGhost.floorId) : null)
        ?? store.activeFloor();
      if (floor) {
        const raw = this.planeCellAt(e, floor);
        if (raw && Math.abs(raw.x) <= floor.gridW + 200 && Math.abs(raw.y) <= floor.gridH + 200) {
          const { w, h } = this.ghostSize(store.drawType, floor);
          const rotation = this.ghostRotation(store.drawType);
          const pos = this.snapGhostCell(floor, raw.x - this.draggingGhost.offsetX, raw.y - this.draggingGhost.offsetY, w, h, rotation);
          this.touchGhost = this.showGhostAtCell(store.drawType, floor, pos.x, pos.y);
          this.placeTip.hidden = true;
          this.notifyPlace();
        }
      }
      return;
    }
    if (this.doorDrag && e.pointerId === this.doorDrag.pointerId) {
      const drag = this.doorDrag;
      if (!drag.moved) {
        if (e.pointerType !== 'touch' && !(e.buttons & 1)) {
          this.cancelDrag();
          return;
        }
        const slop = e.pointerType === 'touch' ? CLICK_SLOP.touch : CLICK_SLOP.mouse;
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= slop) return;
        drag.moved = true;
      }
      this.updateDoorDrag(e, drag);
      return;
    }
    if (this.blockDrag && e.pointerId === this.blockDrag.pointerId) {
      const drag = this.blockDrag;
      if (!drag.active) {
        if (e.pointerType !== 'touch' && !(e.buttons & 1)) {
          this.blockDrag = null;
        } else {
          const slop = e.pointerType === 'touch' ? CLICK_SLOP.touch : CLICK_SLOP.mouse;
          if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > slop) {
            drag.active = true;
            this.down = null;
            this.view.setHover(null);
            this.captureDragTint(drag);
            if (e.pointerType !== 'touch') this.dom.style.cursor = 'grabbing';
            try { this.dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
            this.updateBodyDrag(e, drag);
          }
          return;
        }
      } else {
        if (drag.kind === 'move') this.updateBodyDrag(e, drag);
        else this.updateStretchDrag(e, drag);
        return;
      }
    }
    if (this.box) {
      const r = this.dom.getBoundingClientRect();
      const x = Math.min(this.box.x, e.clientX) - r.left, y = Math.min(this.box.y, e.clientY) - r.top;
      Object.assign(this.boxEl.style, { left: `${x + this.dom.offsetLeft}px`, top: `${y + this.dom.offsetTop}px`, width: `${Math.abs(e.clientX - this.box.x)}px`, height: `${Math.abs(e.clientY - this.box.y)}px` });
      this.boxEl.hidden = Math.hypot(e.clientX - this.box.x, e.clientY - this.box.y) < 4;
      return;
    }
    if (this.cam.dragging || this.gizmo.dragging) {
      if (store.tool === 'place' && !this.touchGhost) this.placeTip.hidden = true;
      return;
    }
    if (this.drawing && this.down?.cell) {
      const cell = this.cellAt(e, true);
      if (cell) this.showPreview(this.down.cell, cell);
      return;
    }
    // Touch has no hover.
    if (e.pointerType === 'touch') return;
    if (!COARSE && this.lastPointerType === 'touch') {
      this.lastPointerType = e.pointerType || 'mouse';
      this.touchGhost = null;
      this.notifyPlace();
    }
    if (store.mode === 'edit' && store.tool === 'place') {
      this.hovering = true;
      if (e.buttons === 0) this.ghostAt(store.drawType, e, true);
      else this.placeTip.hidden = true;
      return;
    }
    if (store.mode === 'edit' && store.tool === 'draw') {
      const cell = this.cellAt(e);
      if (cell) this.showPreview(cell, cell);
      else this.preview.visible = false;
      return;
    }
    if (this.gizmo.axis) {
      this.setHoveredHandle(-1);
      this.setHoveredDoor(false);
      this.dom.style.cursor = '';
      return;
    }
    if (this.pickDoorHandle(e)) {
      this.setHoveredDoor(true);
      this.setHoveredHandle(-1);
      this.view.setHover(null);
      this.dom.style.cursor = 'grab';
      return;
    }
    this.setHoveredDoor(false);
    const handle = this.pickHandle(e);
    if (handle) {
      this.setHoveredHandle(handle.index);
      this.view.setHover(null);
      this.dom.style.cursor = this.handleCursor(handle);
      return;
    }
    this.setHoveredHandle(-1);
    const hit = this.pickBlock(e);
    this.view.setHover(hit);
    // Play mode: places are clickable, so say so.
    this.dom.style.cursor = store.mode === 'play' ? (hit ? 'pointer' : '') : '';
  };

  private onCancelPointer = (e: PointerEvent) => {
    if (this.draggingGhost && e.pointerId === this.draggingGhost.pointerId) {
      this.draggingGhost = null;
      try {
        if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
      } catch { /* ignore */ }
    }
    if (this.doorDrag && e.pointerId === this.doorDrag.pointerId) {
      this.cancelDrag();
    }
    if (this.blockDrag && e.pointerId === this.blockDrag.pointerId) {
      this.down = null;
      this.cancelDrag();
    }
  };

  private onUp = (e: PointerEvent) => {
    if (this.draggingGhost && e.pointerId === this.draggingGhost.pointerId) {
      this.draggingGhost = null;
      try {
        if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
      } catch { /* ignore */ }
      return;
    }
    if (this.doorDrag && e.pointerId === this.doorDrag.pointerId) {
      const drag = this.doorDrag;
      this.doorDrag = null;
      try {
        if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
      } catch { /* ignore */ }
      this.dom.style.cursor = e.pointerType !== 'touch' && this.pickDoorHandle(e) ? 'grab' : '';
      this.updateDoorHandleColor();
      const b = store.block(drag.blockId);
      if (drag.moved && drag.candidate && b) {
        const cur = b.door;
        const changed = !cur || cur.side !== drag.candidate.side || cur.at !== drag.candidate.at;
        if (changed) {
          store.patchBlock(b.id, { door: drag.candidate });
          return;
        }
      }
      if (drag.moved) this.view.previewRoomDoor(drag.blockId, null);
      this.syncHandles();
      return;
    }
    if (this.blockDrag && e.pointerId === this.blockDrag.pointerId) {
      const drag = this.blockDrag;
      this.blockDrag = null;
      if (drag.active) {
        try {
          if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
        } catch { /* ignore */ }
        this.hideGuides();
        this.restoreDragTint(drag);
        this.dom.style.cursor = '';
        const b = store.block(drag.blockId);
        if (!b || !store.map) {
          this.sync();
          return;
        }
        const changed = drag.x !== b.x || drag.y !== b.y || drag.w !== b.w || drag.h !== b.h;
        if (!changed) {
          this.view.setBlockTransform(b, b.x, b.y, b.w, b.h);
          this.syncHandles();
          return;
        }
        const fit = this.checkCandidateFit(b, drag.x, drag.y, drag.w, drag.h);
        if (fit.ok) {
          store.patchBlock(b.id, { x: drag.x, y: drag.y, w: drag.w, h: drag.h });
        } else {
          this.view.setBlockTransform(b, b.x, b.y, b.w, b.h);
          this.sync();
          toast(fitMessage(store.map, fit));
        }
        return;
      }
    }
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
    if (moved || this.gizmo.dragging) {
      if (store.mode === 'edit' && store.tool === 'place' && e.pointerType !== 'touch' && !this.gizmo.dragging) {
        this.ghostAt(store.drawType, e, true);
      }
      return;
    }
    if (store.mode === 'edit' && store.tool === 'place') {
      if (e.pointerType === 'touch') {
        const spot = this.ghostAt(store.drawType, e, false);
        if (spot) {
          this.touchGhost = spot;
          this.notifyPlace();
        }
        return;
      }
      const spot = this.ghostAt(store.drawType, e, true);
      if (!spot || !store.map) return;
      if (!spot.fit.ok) {
        toast(fitMessage(store.map, spot.fit));
        return;
      }
      this.commitPlace(store.drawType, spot);
      this.ghostAt(store.drawType, e, true);
      return;
    }
    const id = this.pickBlock(e);
    if (store.mode === 'play') {
      if (id) this.onPlayPick(id);
      return;
    }
    if (store.tool === 'draw') return;
    // Shift or Ctrl click (or "Select several" mode) adds or removes; a plain click on a grouped
    // block walks down its group path like Figma (outermost first, then each inner group, then the
    // block; Alt-click picks the block).
    if (store.multiSelect) {
      if (id) store.toggleSelect(id);
      return;
    }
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
    if (store.mode !== 'edit' || store.tool === 'draw' || store.tool === 'place') return;
    if (this.pickDoorHandle(e)) {
      const b = this.draggableBlock();
      if (b?.type === 'room' && b.walls && b.door) store.patchBlock(b.id, { door: undefined });
      return;
    }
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
      let x = Math.round(this.pivot.position.x);
      let y = Math.round(this.pivot.position.z);
      if (this.snapOn && store.map) {
        const fp = buildingFootprint(store.map, b.id);
        const moved = { x: fp.x + (x - b.start.x), y: fp.y + (y - b.start.z), w: fp.w, h: fp.h };
        const at = this.view.root.localToWorld(new THREE.Vector3(moved.x + moved.w / 2, b.start.y, moved.y + moved.h / 2));
        const res = snapRect(moved, buildingTargets(store.map, b.id), this.snapThreshold(at));
        x = Math.round(x + (res.x - moved.x));
        y = Math.round(y + (res.y - moved.y));
        this.showGuides(this.view.root, res.guides, b.start.y + 0.03);
      } else {
        this.hideGuides();
      }
      x = THREE.MathUtils.clamp(x, -2000, 2000) || 0;
      y = THREE.MathUtils.clamp(y, -2000, 2000) || 0;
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
      const rawDx = Math.round(this.pivot.position.x - m.start.x);
      const rawDz = Math.round(this.pivot.position.z - m.start.z);
      const pos = this.snapFloorRect(
        floor,
        { x: m.bounds.x0 + rawDx, y: m.bounds.y0 + rawDz, w: m.bounds.x1 - m.bounds.x0, h: m.bounds.y1 - m.bounds.y0 },
        m.ids,
      );
      const dx = THREE.MathUtils.clamp(pos.x - m.bounds.x0, -m.bounds.x0, floor.gridW - m.bounds.x1);
      const dz = THREE.MathUtils.clamp(pos.y - m.bounds.y0, -m.bounds.y0, floor.gridH - m.bounds.y1);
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
    let x = Math.round(mesh.position.x);
    let z = Math.round(mesh.position.z);
    if (this.gizmo.getMode() === 'translate') {
      // Snap the turned outline, then move the block by the same amount.
      const r = blockCellBounds({ x, y: z, w: b.w, h: b.h, rotation: b.rotation });
      const pos = this.snapFloorRect(floor, { x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }, [b.id]);
      x += pos.x - r.x0;
      z += pos.y - r.y0;
    } else {
      this.hideGuides();
    }
    mesh.position.x = THREE.MathUtils.clamp(x, 0, floor.gridW - mesh.scale.x);
    mesh.position.z = THREE.MathUtils.clamp(z, 0, floor.gridH - mesh.scale.z);
    mesh.position.y = b.type === 'walkway' ? 0.004 : 0;
    this.view.placeLabel(b.id);
  };

  private onGizmoCommit = () => {
    this.hideGuides();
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
