import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { maskToRects } from '../core/rects.ts';
import { holeRadii, shapeOutline, shapeRadii } from '../core/shape.ts';
import { blockCellBounds, blockOutline, blockRotation, isPlainBox, pointInPolygon, polygonArea, trimsTo } from '../core/blockShape.ts';
import type { FloorShape } from '../core/types.ts';
import { store } from '../core/store.ts';
import { getSettings, setSettings, type LabelMode } from '../core/settings.ts';
import { buildingLayout, buildingOf, floorPlacement, floorsIn, storeyHeight } from '../core/buildings.ts';
import { gapRects, type WalkwayCheck } from '../core/walkways.ts';
import { floorWallSegments, roomDoor, roomWallSegments, type RoomDoor, type WallSegment } from '../core/walls.ts';
import type { Block, BlockDoor, BlockType, Floor } from '../core/types.ts';
import { TYPE_DEFAULTS, isConnector, isPoint, isStartPoint, logoSrc, visitorRole } from '../core/types.ts';
import { blockColor, contrast, mix, themeOf } from '../core/theme.ts';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

export type { LabelMode };
export const LABEL_MODES: { value: LabelMode; label: string; hint: string }[] = [
  { value: 'floor', label: 'Current floor', hint: 'Labels on the floor you are looking at' },
  { value: 'all', label: 'All floors', hint: 'Labels on every floor shown' },
  { value: 'off', label: 'Off', hint: 'Only the route and the selected place' },
];

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.5);
const UNIT_EDGES = new THREE.EdgesGeometry(UNIT_BOX);
const KIOSK_BOX = new THREE.BoxGeometry(0.42, 1, 0.42).translate(0.5, 0.5, 0.5);
/** Marker: a map pin over a disc on the floor (no block). Unit cell, height 1. */
const MARKER_PIN = mergeGeometries([
  new THREE.CylinderGeometry(0.34, 0.34, 0.03, 32).translate(0.5, 0.015, 0.5),
  new THREE.ConeGeometry(0.2, 0.55, 24).rotateX(Math.PI).translate(0.5, 0.45, 0.5),
  new THREE.SphereGeometry(0.22, 24, 16).translate(0.5, 0.78, 0.5),
])!;
const SLAB_THICKNESS = 0.12;
const WALL_THICKNESS = 0.15;
/** Max height of walls (blocks and thin outline walls) in Play and visitor modes so rooms stay visible from above. */
const WALL_CUTAWAY_HEIGHT = 1;

/** Repeating surface patterns so connectors read differently from rooms at a glance. */
function patternTexture(type: BlockType) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = 'rgba(0,0,0,0.28)';
  if (type === 'stairs') {
    for (let y = 0; y < 64; y += 16) g.fillRect(0, y, 64, 5);
  } else if (type === 'elevator') {
    // Framed cab with up/down arrows.
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.strokeRect(8, 8, 48, 48);
    g.beginPath();
    g.moveTo(32, 16); g.lineTo(42, 28); g.lineTo(22, 28); g.closePath();
    g.moveTo(32, 48); g.lineTo(42, 36); g.lineTo(22, 36); g.closePath();
    g.fill();
  } else if (type === 'doorway') {
    // Threshold bars with opposing chevrons.
    g.fillRect(0, 4, 64, 6);
    g.fillRect(0, 54, 64, 6);
    g.lineWidth = 4;
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.beginPath();
    g.moveTo(22, 26); g.lineTo(32, 17); g.lineTo(42, 26);
    g.moveTo(22, 38); g.lineTo(32, 47); g.lineTo(42, 38);
    g.stroke();
  } else {
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(0,0,0,0.28)';
    g.beginPath();
    g.moveTo(14, 44); g.lineTo(32, 22); g.lineTo(50, 44);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const PATTERNS: Partial<Record<BlockType, THREE.Texture>> = {};
const pattern = (type: BlockType) => (PATTERNS[type] ??= patternTexture(type));

/** Grid lines for a floor, one line per cell boundary. */
function gridLines(w: number, h: number) {
  const pts: number[] = [];
  for (let x = 0; x <= w; x++) pts.push(x, 0, 0, x, 0, h);
  for (let z = 0; z <= h; z++) pts.push(0, 0, z, w, 0, z);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

interface FloorObjects {
  group: THREE.Group;
  slab: THREE.Mesh;
  grid: THREE.LineSegments;
  outline: THREE.LineSegments;
  tag: CSS2DObject;
  /** Thin room and floor outline walls (non-pickable; scaled in applyStyles for cutaway). */
  walls: THREE.Mesh[];
  /** World → floor-local matrix, shared by clip shaders on this floor. */
  inv: THREE.Matrix4;
}

/** Renders the map from the store: one group per floor, one mesh per block. */
export class MapView {
  readonly root = new THREE.Group();
  readonly blockMeshes = new Map<string, THREE.Mesh>();
  readonly floors = new Map<string, FloorObjects>();
  private labels = new Map<string, CSS2DObject>();
  private links = new THREE.Group();
  private hoverId: string | null = null;
  private selectionEdges: THREE.LineSegments;
  private extraEdges: THREE.LineSegments[] = [];
  private selectedIds = new Set<string>();
  /** Floor outline colour under the map's theme (the active floor is highlighted in the editor). */
  private outlineColor = '#5a5f6a';
  /** Tint and outline for walkways while editing: the editor's own blue, the same in every theme. */
  private readonly walkwayAccent = '#4c9bff';
  /** In play mode, floors not on the route are dimmed. */
  routeFloors: Set<string> | null = null;
  /** In play mode with a route, only these blocks keep their labels. */
  routeLabels: Set<string> | null = null;
  /** Which labels show (saved per browser in the editor). Route, selection and highlight labels always stay. */
  labelMode: LabelMode = store.readOnly ? 'floor' : getSettings().labels;
  get showLabels() { return this.labelMode !== 'off'; }

  setLabelMode(mode: LabelMode) {
    this.labelMode = mode;
    if (!store.readOnly) setSettings({ labels: mode });
    this.applyStyles();
  }

  /** Play mode: the place being looked at, drawn with a thick pulsing outline. */
  private highlightId: string | null = null;
  private highlightMat = new LineMaterial({ color: 0x4c9bff, linewidth: 3.5, depthTest: false, transparent: true });
  private unitHighlightGeo = new LineSegmentsGeometry().fromEdgesGeometry(UNIT_EDGES);
  private highlightEdges = new LineSegments2(this.unitHighlightGeo, this.highlightMat);

  setResolution(w: number, h: number) {
    this.highlightMat.resolution.set(w, h);
  }

  setHighlight(id: string | null) {
    const prev = this.highlightId && this.blockMeshes.get(this.highlightId);
    if (prev) this.resetEmissive(this.highlightId!);
    this.highlightId = id;
    this.highlightEdges.removeFromParent();
    this.labels.forEach((l, bid) => l.element.classList.toggle('is-highlight', bid === id));
    const mesh = id ? this.blockMeshes.get(id) : null;
    if (this.highlightEdges.geometry !== this.unitHighlightGeo) this.highlightEdges.geometry.dispose();
    const edges = mesh?.userData.edges as THREE.EdgesGeometry | undefined;
    this.highlightEdges.geometry = edges ? new LineSegmentsGeometry().fromEdgesGeometry(edges) : this.unitHighlightGeo;
    if (mesh) mesh.add(this.highlightEdges);
    this.applyStyles();
  }

  /** Called every frame: the highlighted place gently brightens and dims. */
  /** Play: true for another visible floor in the same building (or site) as the focused floor. */
  private isUnfocused(floorId: string) {
    const focus = store.focusFloorId;
    if (store.mode !== 'play' || !focus || floorId === focus || !store.map) return false;
    const focused = store.floor(focus);
    const target = store.floor(floorId);
    if (!focused?.visible || !target) return false;
    const focusContainer = buildingOf(store.map, focused)?.id ?? null;
    const targetContainer = buildingOf(store.map, target)?.id ?? null;
    if (focusContainer !== targetContainer) return false;
    return floorsIn(store.map, focusContainer).filter((f) => f.visible).length > 1;
  }

  /**
   * Edit mode fade kind when a layout floor is active: 'active' for the active floor,
   * 'near' for buildings standing on it, 'far' for other layout floors and buildings on
   * them, or 'dim' for the normal edit fade.
   */
  private editFade(floorId: string): 'active' | 'near' | 'far' | 'dim' {
    const map = store.map;
    if (store.mode !== 'edit' || store.readOnly || !map) return 'dim';
    const activeId = store.activeFloorId;
    if (floorId === activeId) return 'active';
    const active = activeId ? store.floor(activeId) : undefined;
    if (!active || buildingOf(map, active)) return 'dim';
    const target = store.floor(floorId);
    if (!target) return 'dim';
    const targetBuilding = buildingOf(map, target);
    if (!targetBuilding) return 'far';
    return buildingLayout(map, targetBuilding)?.id === activeId ? 'near' : 'far';
  }

  /** Materials easing towards a new opacity, advanced in tick(). */
  private fading = new Map<THREE.Material, number>();
  private lastTick = 0;

  /**
   * Sets a material's opacity, easing from its current value when it was styled before.
   * Fresh materials (after a rebuild) and reduced-motion users get the value at once.
   */
  private fade(mat: THREE.Material, target: number, solidAtOne = true) {
    const instant = !mat.userData.styled || REDUCED_MOTION.matches;
    mat.userData.styled = true;
    mat.userData.solidAtOne = solidAtOne;
    if (instant) {
      this.fading.delete(mat);
      if (solidAtOne) setOpacity(mat, target);
      else mat.opacity = target;
      return;
    }
    if (Math.abs(mat.opacity - target) < 0.005) this.fading.delete(mat);
    else {
      // Fading from solid: switch to transparent now so the first frames already blend.
      if (mat.opacity >= 1 && solidAtOne) setOpacity(mat, 0.999);
      this.fading.set(mat, target);
    }
  }

  tick(time: number) {
    const dt = Math.min(time - this.lastTick, 0.1);
    this.lastTick = time;
    if (this.fading.size) {
      const k = 1 - Math.exp(-dt / 0.09); // ~0.3 s ease-out
      for (const [mat, target] of this.fading) {
        let o = mat.opacity + (target - mat.opacity) * k;
        if (Math.abs(target - o) < 0.005) { o = target; this.fading.delete(mat); }
        if (mat.userData.solidAtOne) setOpacity(mat, o);
        else mat.opacity = o;
      }
    }
    const mesh = this.highlightId ? this.blockMeshes.get(this.highlightId) : null;
    if (!mesh) return;
    const k = 0.14 + 0.1 * Math.sin(time * 3.2);
    (mesh.material as THREE.MeshStandardMaterial).emissive.setRGB(k, k, k);
    this.highlightMat.opacity = 0.75 + 0.25 * Math.sin(time * 3.2);
  }

  private resetEmissive(id: string) {
    const mesh = this.blockMeshes.get(id);
    const b = store.block(id);
    if (mesh) (mesh.material as THREE.MeshStandardMaterial).emissive.set(b && isPoint(b.type) ? b.color : 0x000000);
  }

  constructor() {
    this.root.add(this.links);
    this.selectionEdges = new THREE.LineSegments(
      UNIT_EDGES,
      new THREE.LineBasicMaterial({ color: 0x4c9bff, depthTest: false, transparent: true }),
    );
    this.selectionEdges.renderOrder = 10;
  }

  /** Tidy walkways preview: bare cells in the accent colour, walkway under blocks in red, drawn on top. */
  private walkwayPreview = new THREE.Group();
  showWalkwayPreview(floorId: string | null, check: WalkwayCheck | null) {
    this.walkwayPreview.children.forEach((m) => (m as THREE.Mesh).geometry.dispose());
    this.walkwayPreview.clear();
    this.walkwayPreview.removeFromParent();
    const f = floorId ? this.floors.get(floorId) : null;
    if (!f || !check) return;
    const layer = (rects: { x: number; y: number; w: number; h: number }[], color: number) => {
      if (!rects.length) return;
      const geo = mergeGeometries(rects.map((r) => new THREE.PlaneGeometry(r.w, r.h).rotateX(-Math.PI / 2).translate(r.x + r.w / 2, 0.06, r.y + r.h / 2)));
      const mesh = new THREE.Mesh(geo, PREVIEW_MATS[color] ??= new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthTest: false }));
      mesh.renderOrder = 10;
      this.walkwayPreview.add(mesh);
    };
    layer(gapRects(check), 0x4c9bff);
    layer(check.cuts.flatMap((c) => c.cells), 0xf0605d);
    f.group.add(this.walkwayPreview);
  }

  elevation(floorId: string) {
    const f = store.floor(floorId);
    return f ? store.floorElevation(f) : 0;
  }

  /** Floor cells (x, y) and height above the floor (h) → world space. */
  toWorld(floorId: string, x: number, y: number, h = 0): THREE.Vector3 {
    const f = this.floors.get(floorId);
    const pt = new THREE.Vector3(x, h, y);
    if (!f) return pt;
    f.group.updateWorldMatrix(true, false);
    return pt.applyMatrix4(f.group.matrixWorld);
  }

  /** World point → floor-local cell coordinates (fractional). */
  toFloor(floorId: string, world: THREE.Vector3): { x: number; y: number } {
    const f = this.floors.get(floorId);
    if (!f) return { x: world.x, y: world.z };
    f.group.updateWorldMatrix(true, false);
    const local = world.clone().applyMatrix4(new THREE.Matrix4().copy(f.group.matrixWorld).invert());
    return { x: local.x, y: local.z };
  }

  rebuild() {
    for (const obj of [...this.root.children]) if (obj !== this.links) this.root.remove(obj);
    this.disposeAll();
    const map = store.map;
    if (!map) return;

    const t = themeOf(map.settings.theme);
    for (const floor of map.floors) this.buildFloor(floor);
    for (const block of map.blocks) this.buildBlock(block);
    for (const floor of map.floors) this.buildFloorWalls(floor);
    this.buildLinks();
    this.highlightMat.color.set(contrast(t.primary, t.ground) >= 3 ? t.primary : t.secondary);
    // Meshes were rebuilt: re-attach the outline to the new one.
    const hl = this.highlightId;
    this.highlightId = null;
    this.setHighlight(hl && this.blockMeshes.has(hl) ? hl : null);
    this.applyStyles();
    this.setSelected([...this.selectedIds]);
  }

  private disposeAll() {
    this.selectionEdges.removeFromParent();
    this.extraEdges.forEach((e) => e.removeFromParent());
    this.extraEdges = [];
    this.blockMeshes.forEach((m) => {
      (m.material as THREE.Material).dispose();
      const we = m.userData.walkwayEdges as THREE.LineSegments | undefined;
      if (we) (we.material as THREE.Material).dispose();
      if (m.userData.edges) { m.geometry.dispose(); (m.userData.edges as THREE.BufferGeometry).dispose(); }
    });
    this.floors.forEach((f) => {
      f.grid.geometry.dispose();
      f.slab.geometry.dispose();
      f.outline.geometry.dispose();
      f.walls.forEach((w) => { w.geometry.dispose(); (w.material as THREE.Material).dispose(); });
    });
    this.labels.forEach((l) => l.element.remove());
    this.floors.forEach((f) => f.tag.element.remove());
    this.blockMeshes.clear();
    this.floors.clear();
    this.labels.clear();
    this.links.children.forEach((c) => (c as THREE.Line).geometry.dispose());
    this.links.clear();
  }

  private buildFloor(floor: Floor) {
    const p = floorPlacement(store.map!, floor);
    const group = new THREE.Group();
    group.position.set(p.x, p.elevation, p.y);
    group.rotation.y = (-p.rotation * Math.PI) / 180;
    group.userData.floorId = floor.id;
    this.root.add(group);
    group.updateWorldMatrix(true, false);
    const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();

    const shape = floor.shape && floor.shape.kind !== 'grid' ? floor.shape : null;
    const slabGeo = shape ? shapedSlab(shape)
      : floor.surface === 'blocks' ? footprintSlab(floor) : new THREE.BoxGeometry(floor.gridW, SLAB_THICKNESS, floor.gridH)
        .translate(floor.gridW / 2, -SLAB_THICKNESS / 2 - 0.005, floor.gridH / 2);
    const theme = themeOf(store.map?.settings.theme);
    this.outlineColor = mix(theme.floor, theme.text, 0.28);
    const slab = new THREE.Mesh(slabGeo, new THREE.MeshStandardMaterial({ color: theme.floor, roughness: 0.95 }));
    slab.receiveShadow = true;
    slab.userData.floorId = floor.id;

    const grid = new THREE.LineSegments(
      gridLines(floor.gridW, floor.gridH),
      new THREE.LineBasicMaterial({ color: mix(theme.floor, theme.text, 0.16), transparent: true, opacity: 0.55 }),
    );
    grid.position.y = 0.002;
    if (shape) clipToShape(grid.material as THREE.Material, shape, inv);

    // "Only under blocks" floors have an irregular edge: outline the grid instead of every slab piece.
    const outline = new THREE.LineSegments(
      shape ? shapeEdges(shape) : new THREE.EdgesGeometry(floor.surface === 'blocks'
        ? new THREE.PlaneGeometry(floor.gridW, floor.gridH).rotateX(-Math.PI / 2).translate(floor.gridW / 2, -0.01, floor.gridH / 2)
        : slabGeo),
      new THREE.LineBasicMaterial({ color: this.outlineColor, transparent: true }),
    );

    const tagEl = document.createElement('div');
    tagEl.className = 'scene-tag scene-tag--floor';
    tagEl.textContent = store.floorTitle(floor.id) || floor.name;
    const tag = new CSS2DObject(tagEl);
    tag.position.set(0, 0, floor.gridH + 0.8);
    tag.center.set(0, 0);

    group.add(slab, grid, outline, tag);
    this.floors.set(floor.id, { group, slab, grid, outline, tag, walls: [], inv });
  }

  /** Creates one thin wall mesh for a floor or room outline. */
  private makeWallMesh(segments: WallSegment[], height: number, color: string, wallBlockId?: string): THREE.Mesh | null {
    const geo = wallSegmentsGeometry(segments);
    if (!geo) return null;
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.scale.set(1, height, 1);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { wallHeight: height, ...(wallBlockId ? { wallBlockId } : {}) };
    return mesh;
  }

  /** Builds thin outline walls for a floor (`floor.walls`) and any walled rooms (`room.walls`) on it. */
  private buildFloorWalls(floor: Floor) {
    const f = this.floors.get(floor.id);
    const map = store.map;
    if (!f || !map) return;
    const theme = themeOf(map.settings.theme);
    const blocksOnFloor = map.blocks.filter((b) => b.floorId === floor.id);
    const addWalls = (segments: WallSegment[], height: number, color: string, wallBlockId?: string) => {
      const mesh = this.makeWallMesh(segments, height, color, wallBlockId);
      if (!mesh) return;
      f.group.add(mesh);
      f.walls.push(mesh);
    };

    if (floor.walls) {
      addWalls(floorWallSegments(floor, blocksOnFloor), storeyHeight(map, floor), blockColor(theme, 'wall', TYPE_DEFAULTS.wall.color));
    }
    for (const b of blocksOnFloor) {
      if (b.type !== 'room' || !b.walls) continue;
      const door = roomDoor(b, blocksOnFloor, floor);
      // Default rooms are 1 m high; give thin walls a full 3 m height unless the room is already tall (>= 2 m).
      const h = b.height < 2 ? 3 : b.height;
      addWalls(roomWallSegments(b, door, floor), h, mix(blockColor(theme, 'room', b.color), '#000000', 0.25), b.id);
    }
  }

  /** Rebuilds one walled room's thin wall mesh using `door` (or the room's stored door when null). */
  previewRoomDoor(blockId: string, door: BlockDoor | null): RoomDoor | null {
    const map = store.map;
    const b = store.block(blockId);
    const floor = b ? store.floor(b.floorId) : null;
    const f = floor ? this.floors.get(floor.id) : null;
    if (!map || !b || !floor || !f || b.type !== 'room' || !b.walls) return null;

    for (let i = f.walls.length - 1; i >= 0; i--) {
      const w = f.walls[i];
      if (w.userData.wallBlockId !== blockId) continue;
      w.removeFromParent();
      w.geometry.dispose();
      (w.material as THREE.Material).dispose();
      f.walls.splice(i, 1);
    }

    const blocksOnFloor = map.blocks.filter((x) => x.floorId === floor.id);
    const candidate = door ? { ...b, door } : b;
    const resolved = roomDoor(candidate, blocksOnFloor, floor);
    const theme = themeOf(map.settings.theme);
    const h = b.height < 2 ? 3 : b.height;
    const mesh = this.makeWallMesh(
      roomWallSegments(b, resolved, floor),
      h,
      mix(blockColor(theme, 'room', b.color), '#000000', 0.25),
      b.id,
    );
    if (mesh) {
      const editing = store.mode === 'edit' && !store.readOnly;
      const hideWalls = editing && store.hiddenTypes.has('wall');
      const dim = editing ? floor.id !== store.activeFloorId : false;
      mesh.visible = !hideWalls && !store.isHiddenInEditor(b);
      mesh.scale.y = editing ? h : Math.min(h, WALL_CUTAWAY_HEIGHT);
      this.fade(mesh.material as THREE.Material, dim ? DIM_OPACITY : 1);
      mesh.castShadow = !dim && mesh.scale.y > 0.1;
      f.group.add(mesh);
      f.walls.push(mesh);
    }
    return resolved;
  }

  private buildBlock(b: Block) {
    const floor = this.floors.get(b.floorId);
    if (!floor) return;
    const flat = b.type === 'walkway';
    const baseColor = blockColor(themeOf(store.map?.settings.theme), b.type, b.color);
    const mat = new THREE.MeshStandardMaterial({
      color: baseColor,
      roughness: flat ? 1 : 0.75,
      metalness: 0,
    });
    const floorData = store.floor(b.floorId);
    const shaped = !isPoint(b.type) && !isPlainBox(b, floorData) ? shapedBlock(b, floorData) : null;
    if (isConnector(b.type)) {
      const tex = pattern(b.type).clone();
      // Extruded shapes carry UVs in cells already; the unit box needs the repeat.
      if (shaped) {
        tex.repeat.set(1, 1);
        const deg = blockRotation(b);
        if (deg) {
          tex.center.set(b.w / 2, b.h / 2);
          tex.rotation = (deg * Math.PI) / 180;
        }
      } else tex.repeat.set(b.w, b.h);
      tex.needsUpdate = true;
      mat.map = tex;
    }
    if (b.type === 'kiosk' || b.type === 'marker') {
      mat.emissive.set(b.color);
      mat.emissiveIntensity = 0.25;
    }
    // On shaped floors, walkways are trimmed exactly at the outline and the hole (unless switched off: a bridge).
    const fshape = store.floor(b.floorId)?.shape;
    if (flat && fshape && trimsTo(b, floorData)) clipToShape(mat, fshape, floor.inv);
    const mesh = new THREE.Mesh(b.type === 'kiosk' ? KIOSK_BOX : b.type === 'marker' ? MARKER_PIN : shaped?.geometry ?? UNIT_BOX, mat);
    mesh.position.set(b.x, flat ? 0.004 : 0, b.y);
    mesh.scale.set(b.w, b.height, b.h);
    mesh.castShadow = !flat;
    mesh.receiveShadow = true;
    let walkwayEdges: THREE.LineSegments | undefined;
    if (flat && !store.readOnly) {
      const edgeMat = new THREE.LineBasicMaterial({ color: this.walkwayAccent, transparent: true });
      if (fshape && trimsTo(b, floorData)) clipToShape(edgeMat, fshape, floor.inv);
      walkwayEdges = new THREE.LineSegments(shaped?.edges ?? UNIT_EDGES, edgeMat);
      walkwayEdges.position.y = 0.002 / Math.max(b.height, 0.01);
      mesh.add(walkwayEdges);
    }
    mesh.userData = { blockId: b.id, floorId: b.floorId, edges: shaped?.edges, center: shaped?.center, baseColor, walkwayEdges, geoW: b.w, geoH: b.h };
    floor.group.add(mesh);
    this.blockMeshes.set(b.id, mesh);

    if (b.label && b.type !== 'walkway' && b.type !== 'obstacle' && b.type !== 'wall') {
      const el = document.createElement('div');
      const logo = logoSrc(b);
      el.className = `scene-tag scene-tag--${b.type}${logo ? ' scene-tag--img' : ''}`;
      if (logo) {
        const img = document.createElement('img');
        img.src = logo;
        img.alt = '';
        img.loading = 'lazy';
        el.append(img);
      }
      el.append(b.label);
      const label = new CSS2DObject(el);
      floor.group.add(label);
      this.labels.set(b.id, label);
      this.placeLabel(b.id);
    }
  }

  /** Live-updates a block mesh while dragging or stretching (re-extrudes rotated shapes so they never shear). */
  setBlockTransform(b: Block, x: number, y: number, w: number, h: number) {
    const mesh = this.blockMeshes.get(b.id);
    if (!mesh) return;
    const flat = b.type === 'walkway';
    mesh.position.set(x, flat ? 0.004 : 0, y);
    mesh.scale.set(w, b.height, h);
    if (!isPoint(b.type) && blockRotation(b) !== 0 && (mesh.userData.geoW !== w || mesh.userData.geoH !== h)) {
      const floorData = store.floor(b.floorId);
      const shaped = shapedBlock({ ...b, x, y, w, h }, floorData);
      if (mesh.userData.edges) {
        mesh.geometry.dispose();
        (mesh.userData.edges as THREE.BufferGeometry).dispose();
      }
      mesh.geometry = shaped.geometry;
      mesh.userData.edges = shaped.edges;
      mesh.userData.center = shaped.center;
      mesh.userData.geoW = w;
      mesh.userData.geoH = h;
      if (this.selectionEdges.parent === mesh) this.selectionEdges.geometry = shaped.edges;
      const we = mesh.userData.walkwayEdges as THREE.LineSegments | undefined;
      if (we) we.geometry = shaped.edges;
    }
    mesh.updateWorldMatrix(true, false);
    this.placeLabel(b.id);
  }

  /** Keeps a block's label centred on top of its mesh (also used live while dragging). */
  placeLabel(blockId: string) {
    const mesh = this.blockMeshes.get(blockId);
    const label = this.labels.get(blockId);
    if (!mesh || !label) return;
    const [cu, cv] = (mesh.userData.center as [number, number] | undefined) ?? [0.5, 0.5];
    const lx = mesh.scale.x * cu, lz = mesh.scale.z * cv;
    const phi = mesh.rotation.y;
    const cos = Math.cos(phi), sin = Math.sin(phi);
    label.position.set(
      mesh.position.x + lx * cos + lz * sin,
      mesh.scale.y + 0.25,
      mesh.position.z - lx * sin + lz * cos,
    );
  }

  private buildLinks() {
    const map = store.map!;
    const groups = new Map<string, Block[]>();
    map.blocks.forEach((b) => b.linkId && (groups.get(b.linkId) ?? groups.set(b.linkId, []).get(b.linkId)!).push(b));
    const addLine = (a: Block, b: Block, ay: number, by: number) => {
      const pa = this.toWorld(a.floorId, a.x + a.w / 2, a.y + a.h / 2, ay);
      const pb = this.toWorld(b.floorId, b.x + b.w / 2, b.y + b.h / 2, by);
      if (pa.distanceTo(pb) < 0.05) return;
      const geo = new THREE.BufferGeometry().setFromPoints([pa, pb]);
      const line = new THREE.Line(
        geo,
        new THREE.LineDashedMaterial({ color: a.color, dashSize: 0.35, gapSize: 0.25, transparent: true, opacity: 0.9 }),
      );
      line.computeLineDistances();
      line.userData = { floors: [a.floorId, b.floorId] };
      this.links.add(line);
    };
    for (const group of groups.values()) {
      const sorted = group
        .filter((b) => store.floor(b.floorId))
        .sort((a, b) => store.floor(a.floorId)!.level - store.floor(b.floorId)!.level);
      if (sorted.every((b) => b.type === 'doorway')) {
        for (let i = 0; i < sorted.length; i++) {
          for (let j = i + 1; j < sorted.length; j++) {
            const a = sorted[i], b = sorted[j];
            if (a.floorId !== b.floorId) addLine(a, b, a.height + 0.04, b.height + 0.04);
          }
        }
        continue;
      }
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i], b = sorted[i + 1];
        addLine(a, b, a.height, 0.02);
      }
    }
  }

  /** Active floor fully visible; other floors faded while editing; hidden floors removed. */
  applyStyles() {
    const editing = store.mode === 'edit' && !store.readOnly;
    const cutaway = !editing;
    const hideWalls = editing && store.hiddenTypes.has('wall');
    for (const [id, f] of this.floors) {
      const floor = store.floor(id)!;
      const active = id === store.activeFloorId;
      const visible = floor.visible;
      const offRoute = !editing && !!this.routeFloors && !this.routeFloors.has(id);
      // Play: a floor picked in the floor list stays solid; the other visible floors fade to 20%.
      const unfocused = this.isUnfocused(id);
      const dim = editing ? !active : offRoute || unfocused;
      const fadeKind = editing ? this.editFade(id) : null;
      const blockDim = fadeKind === 'far' ? 0.06 : fadeKind === 'near' ? 0.35 : DIM_OPACITY;
      f.group.visible = visible;
      f.grid.visible = editing && active;
      f.tag.visible = visible && (!dim || unfocused) && fadeKind !== 'far';
      f.tag.element.classList.toggle('is-active', (editing && active) || (!editing && id === store.focusFloorId));
      (f.outline.material as THREE.LineBasicMaterial).color.set(editing && active ? 0x4c9bff : this.outlineColor);
      this.fade(f.slab.material as THREE.Material, fadeKind === 'far' ? 0.04 : dim ? 0.1 : editing ? 0.92 : 0.4);
      this.fade(f.outline.material as THREE.Material, fadeKind === 'far' ? 0.12 : dim ? 0.3 : 1, false);
      f.group.children.forEach((child) => {
        if (child instanceof THREE.Mesh && child.userData.blockId) {
          const blk = store.block(child.userData.blockId);
          child.visible = !(blk && store.isHiddenInEditor(blk));
          if (blk?.type === 'wall') {
            child.scale.y = cutaway ? Math.min(blk.height, WALL_CUTAWAY_HEIGHT) : blk.height;
          }
          if (blk?.type === 'walkway') {
            const base = child.userData.baseColor as string;
            (child.material as THREE.MeshStandardMaterial).color.set(editing ? mix(base, this.walkwayAccent, 0.35) : base);
            const we = child.userData.walkwayEdges as THREE.LineSegments | undefined;
            if (we) {
              we.visible = editing;
              if (editing) this.fade(we.material as THREE.Material, dim ? blockDim : 0.75, false);
            }
          }
          this.fade(child.material as THREE.Material, dim ? blockDim : 1);
          child.castShadow = !dim && child.scale.y > 0.1;
        }
      });
      f.walls.forEach((w) => {
        const owner = w.userData.wallBlockId ? store.block(w.userData.wallBlockId) : null;
        w.visible = !hideWalls && !(owner && store.isHiddenInEditor(owner));
        const fullH = (w.userData.wallHeight as number) ?? 3;
        w.scale.y = cutaway ? Math.min(fullH, WALL_CUTAWAY_HEIGHT) : fullH;
        this.fade(w.material as THREE.Material, dim ? blockDim : 1);
        w.castShadow = !dim && w.scale.y > 0.1;
      });
    }
    // "Current floor": the active floor, or the top visible floor if the active one is hidden.
    const shown = store.sortedFloors().filter((f) => f.visible);
    const current = shown.some((f) => f.id === store.activeFloorId) ? store.activeFloorId : shown[shown.length - 1]?.id ?? null;
    for (const [id, label] of this.labels) {
      const b = store.block(id);
      const routeDim = !editing && !!b && !!this.routeFloors && !this.routeFloors.has(b.floorId);
      const offRoute = !editing && !!this.routeLabels && !this.routeLabels.has(id);
      // Always kept: what explains what you're looking at (route, selection, highlight, "You are here").
      const keep = id === this.highlightId || (editing ? this.selectedIds.has(id)
        : (!!this.routeLabels && this.routeLabels.has(id)) || (!!b && b.type === 'kiosk' && b.label.startsWith('You are here')));
      const byMode = this.labelMode === 'all' || (this.labelMode === 'floor' && b?.floorId === current);
      // Visitors don't need the names of other screens; their own shows as "You are here".
      const otherScreen = !editing && b?.type === 'kiosk' && !keep;
      const faded = !!b && this.isUnfocused(b.floorId) && !keep;
      const far = editing && !!b && this.editFade(b.floorId) === 'far' && !keep;
      label.visible = !!b && !store.isHiddenInEditor(b) && !routeDim && !offRoute && !otherScreen && !faded && !far && !!store.floor(b.floorId)?.visible && (byMode || keep);
    }
    this.links.children.forEach((line) => {
      const [a, b] = line.userData.floors as string[];
      line.visible = !!store.floor(a)?.visible && !!store.floor(b)?.visible;
    });
  }

  /**
   * Hides labels that would overlap a more important one, or sit under floating UI.
   * Order: highlighted/selected, route and "You are here", places, then stairs/escalators and the rest.
   */
  cullLabels(obstacles: DOMRect[]) {
    const rank = (id: string) => {
      const b = store.block(id);
      if (id === this.highlightId || this.selectedIds.has(id)) return 0;
      if (this.routeLabels?.has(id) || (b?.type === 'kiosk' && b.label.startsWith('You are here'))) return 1;
      if (b?.type === 'room') return 2;
      if (b?.type === 'marker') return 3;
      return 4;
    };
    const shown = [...this.labels].filter(([, l]) => l.visible && l.element.style.display !== 'none')
      .map(([id, l]) => ({ id, el: l.element, r: rank(id) }))
      // Floor names last: they give way to places and to the panels.
      .concat([...this.floors.values()].filter((f) => f.tag.visible && f.group.visible).map((f) => ({ id: '', el: f.tag.element, r: 5 })))
      .sort((a, b) => a.r - b.r);
    const taken: DOMRect[] = [];
    const hit = (a: DOMRect, b: DOMRect, pad: number) =>
      a.left < b.right + pad && a.right + pad > b.left && a.top < b.bottom + pad && a.bottom + pad > b.top;
    for (const s of shown) {
      const rect = s.el.getBoundingClientRect();
      const blocked = s.r > 0 && (taken.some((t) => hit(rect, t, 2)) || obstacles.some((o) => hit(rect, o, 0)));
      s.el.classList.toggle('is-culled', blocked);
      if (!blocked) taken.push(rect);
    }
  }

  /** Outlines every selected block (one, several, or a group's). */
  setSelected(ids: string[]) {
    this.selectedIds = new Set(ids);
    this.selectionEdges.removeFromParent();
    this.extraEdges.forEach((e) => e.removeFromParent());
    this.extraEdges = [];
    this.labels.forEach((l, bid) => l.element.classList.toggle('is-selected', this.selectedIds.has(bid)));
    this.applyStyles(); // selected blocks keep their labels while labels are off
    ids.forEach((id, i) => {
      const mesh = this.blockMeshes.get(id);
      if (!mesh) return;
      const geo = (mesh.userData.edges as THREE.EdgesGeometry | undefined) ?? UNIT_EDGES;
      const line = i === 0 ? this.selectionEdges : new THREE.LineSegments(geo, this.selectionEdges.material);
      line.geometry = geo;
      line.renderOrder = 10;
      mesh.add(line);
      if (i > 0) this.extraEdges.push(line);
    });
  }

  setHover(id: string | null) {
    if (id === this.hoverId) return;
    const prev = this.hoverId && this.blockMeshes.get(this.hoverId);
    const prevBlock = this.hoverId ? store.block(this.hoverId) : null;
    if (prev) (prev.material as THREE.MeshStandardMaterial).emissive.set(prevBlock && isPoint(prevBlock.type) ? prevBlock.color : 0x000000);
    this.hoverId = id;
    const next = id && this.blockMeshes.get(id);
    if (next && !isPoint(store.block(id)?.type ?? 'room')) (next.material as THREE.MeshStandardMaterial).emissive.setHex(0x1d2a3d);
  }

  /** World-space bounds of a block, for camera focus. */
  blockBox(id: string) {
    const mesh = this.blockMeshes.get(id);
    if (!mesh) return null;
    mesh.updateWorldMatrix(true, false);
    return new THREE.Box3().setFromObject(mesh);
  }

  /** World-space bounds of a floor's grid (accounts for building position, turn and elevation). */
  floorBox(id: string) {
    const f = store.floor(id);
    if (!f) return null;
    const box = new THREE.Box3();
    for (const [x, y] of [[0, 0], [f.gridW, 0], [f.gridW, f.gridH], [0, f.gridH]]) {
      box.expandByPoint(this.toWorld(id, x, y, 0));
      box.expandByPoint(this.toWorld(id, x, y, 1));
    }
    return box;
  }

  /** World-space bounds of one building's floors, or of the whole map when no id is given. */
  buildingBox(buildingId?: string) {
    const box = new THREE.Box3();
    const floors = buildingId !== undefined ? store.floorsIn(buildingId) : (store.map?.floors ?? []);
    const shown = floors.filter((f) => f.visible);
    (shown.length ? shown : floors).forEach((f) => { const b = this.floorBox(f.id); if (b) box.union(b); });
    return box;
  }

  /**
   * Meshes that can be clicked: active-floor blocks while editing. In play mode, places and screens on any
   * visible floor; visitors can also tap blocks that carry details (a named walkway, a fountain…).
   */
  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.blockMeshes.forEach((mesh) => {
      const b = store.block(mesh.userData.blockId);
      if (!b || !store.floor(b.floorId)?.visible || store.isHiddenInEditor(b)) return;
      const tappable = visitorRole(b) !== 'none' && (store.readOnly || isStartPoint(b.type));
      if (store.mode === 'edit' ? b.floorId === store.activeFloorId : tappable) out.push(mesh);
    });
    return out;
  }
}

const DIM_OPACITY = 0.2;
const PREVIEW_MATS: Record<number, THREE.MeshBasicMaterial> = {};
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

function setOpacity(mat: THREE.Material, opacity: number) {
  const transparent = opacity < 1;
  if (mat.transparent !== transparent) mat.needsUpdate = true;
  mat.transparent = transparent;
  mat.opacity = opacity;
  mat.depthWrite = !transparent || opacity > 0.5;
}

/** Merged unit-height thin wall boxes (y ∈ [0, 1]) along floor-cell segments [x0, y0, x1, y1]. */
function wallSegmentsGeometry(segments: WallSegment[], thickness = WALL_THICKNESS): THREE.BufferGeometry | null {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x0, y0, x1, y1] of segments) {
    const dx = x1 - x0, dz = y1 - y0;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    // Extending each segment by `thickness` closes corner miters cleanly without notches.
    const box = new THREE.BoxGeometry(len + thickness, 1, thickness);
    box.rotateY(-Math.atan2(dz, dx));
    box.translate((x0 + x1) / 2, 0.5, (y0 + y1) / 2);
    parts.push(box);
  }
  if (!parts.length) return null;
  const merged = mergeGeometries(parts) ?? parts[0];
  parts.forEach((p) => p !== merged && p.dispose());
  return merged;
}

/** Slab made only of the cells covered by this floor's blocks (round buildings, open atriums). */
function footprintSlab(floor: Floor): THREE.BufferGeometry {
  const mask = Array.from({ length: floor.gridH }, () => Array<boolean>(floor.gridW).fill(false));
  for (const b of store.map?.blocks ?? []) {
    if (b.floorId !== floor.id) continue;
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let y = Math.max(0, y0); y < Math.min(floor.gridH, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(floor.gridW, x1); x++) mask[y][x] = true;
    }
  }
  const parts = maskToRects(mask).map((r) =>
    new THREE.BoxGeometry(r.w, SLAB_THICKNESS, r.h).translate(r.x + r.w / 2, -SLAB_THICKNESS / 2 - 0.005, r.y + r.h / 2));
  if (!parts.length) return new THREE.BoxGeometry(0.001, 0.001, 0.001);
  const merged = mergeGeometries(parts) ?? parts[0];
  parts.forEach((p) => p !== merged && p.dispose());
  return merged;
}

/** Smooth slab for a shaped floor (outline with optional hole), top at y = 0. */
function shapedSlab(s: FloorShape): THREE.BufferGeometry {
  const { outer, hole } = shapeOutline(s);
  const shape = new THREE.Shape(outer.map(([x, y]) => new THREE.Vector2(x, y)));
  if (hole) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
  return new THREE.ExtrudeGeometry(shape, { depth: SLAB_THICKNESS, bevelEnabled: false, curveSegments: 1 })
    .rotateX(Math.PI / 2) // plan y → world z, extrusion goes downwards
    .translate(0, -0.005, 0);
}

/** Outline (outer edge and hole) as line segments at slab level. */
function shapeEdges(s: FloorShape): THREE.BufferGeometry {
  const { outer, hole } = shapeOutline(s);
  const pts: number[] = [];
  for (const loop of [outer, hole]) {
    if (!loop) continue;
    loop.forEach(([x, y], i) => {
      const [nx, ny] = loop[(i + 1) % loop.length];
      pts.push(x, 0, y, nx, 0, ny);
    });
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
}

/**
 * Extruded geometry for a shaped block (rounded corners, oval, trimmed to the floor…). It is built
 * in cells, then normalised to the unit cube so the mesh keeps the usual scale of (w, height, h)
 * that the move and scale tools rely on.
 */
function shapedBlock(b: Block, floor: Floor | null | undefined) {
  const { outer, holes } = blockOutline(b, floor);
  const ring = (pts: [number, number][]) => {
    const local = pts.map(([x, y]) => new THREE.Vector2(x - b.x, y - b.y));
    return polygonArea(pts) < 0 ? local.reverse() : local;
  };
  const shape = new THREE.Shape(ring(outer));
  for (const hole of holes) shape.holes.push(new THREE.Path(ring(hole).reverse()));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false, curveSegments: 1 })
    .rotateX(Math.PI / 2);
  // rotateX(+90°) maps the extrusion to y ∈ [0, -1]: lift it back onto the floor.
  geometry.translate(0, 1, 0);
  // Compute edges in true cell proportions before normalising so narrow turned blocks keep every corner edge.
  const edges = new THREE.EdgesGeometry(geometry, 25).scale(1 / b.w, 1, 1 / b.h);
  geometry.scale(1 / b.w, 1, 1 / b.h);
  return { geometry, edges, center: labelPoint(outer, b) };
}

/** A point well inside the outline (as fractions of the block), for its label: the centroid, else the inside cell centre nearest to it. */
function labelPoint(pts: [number, number][], b: Block): [number, number] {
  let a = 0, cx = 0, cy = 0;
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const k = p[0] * q[1] - q[0] * p[1];
    a += k; cx += (p[0] + q[0]) * k; cy += (p[1] + q[1]) * k;
  });
  if (Math.abs(a) < 1e-6) return [0.5, 0.5];
  let x = cx / (3 * a), y = cy / (3 * a);
  if (!pointInPolygon(pts, x, y)) {
    let best = Infinity;
    const { x0, y0, x1, y1 } = blockCellBounds(b);
    for (let gy = y0; gy < y1; gy++) for (let gx = x0; gx < x1; gx++) {
      const px = gx + 0.5, py = gy + 0.5, d = Math.hypot(px - x, py - y);
      if (d < best && pointInPolygon(pts, px, py)) { best = d; x = px; y = py; }
    }
  }
  return [(x - b.x) / b.w, (y - b.y) / b.h];
}

/** Discards fragments outside the floor shape (same maths as shape.ts), for walkways and grid lines. */
function clipToShape(mat: THREE.Material, s: FloorShape, floorInv: THREE.Matrix4) {
  const holeR = holeRadii(s);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uFloorInv: { value: floorInv },
      uClipC: { value: new THREE.Vector2(s.cx, s.cy) },
      uClipSize: { value: new THREE.Vector2(s.w, s.h) },
      uClipRot: { value: (s.rotation * Math.PI) / 180 },
      uClipRad: { value: new THREE.Vector4(...shapeRadii(s)) },
      uClipKind: { value: s.kind === 'oval' ? 0 : 1 },
      uClipHole: { value: new THREE.Vector2(s.holeW, s.holeH) },
      uClipHoleOff: { value: new THREE.Vector2(s.holeX, s.holeY) },
      uClipHoleRad: { value: new THREE.Vector4(...holeR) },
    });
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'uniform mat4 uFloorInv;\nvarying vec2 vClipPlan;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvClipPlan = (uFloorInv * modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', `
varying vec2 vClipPlan;
uniform vec2 uClipC, uClipSize, uClipHole, uClipHoleOff;
uniform float uClipRot;
uniform vec4 uClipRad, uClipHoleRad;
uniform int uClipKind;
float clipTest(vec2 q, vec2 size, vec4 rad) {
  if (size.x <= 0.0 || size.y <= 0.0) return 1.0;
  if (uClipKind == 0) { vec2 e = q / (size * 0.5); return dot(e, e) - 1.0; }
  // Corner radius for q's quarter: x top-left, y top-right, z bottom-right, w bottom-left.
  float cr = q.x < 0.0 ? (q.y < 0.0 ? rad.x : rad.w) : (q.y < 0.0 ? rad.y : rad.z);
  float r = max(0.0, min(cr, min(size.x, size.y) * 0.5));
  vec2 d = abs(q) - (size * 0.5 - r);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}
void main() {
  vec2 dd = vClipPlan - uClipC;
  float cr = cos(uClipRot), sr = sin(uClipRot);
  vec2 q = vec2(dd.x * cr + dd.y * sr, -dd.x * sr + dd.y * cr);
  if (clipTest(q, uClipSize, uClipRad) > 0.0) discard;
  if (uClipHole.x > 0.0 && uClipHole.y > 0.0 && clipTest(q - uClipHoleOff, uClipHole, uClipHoleRad) < 0.0) discard;
`);
  };
  mat.customProgramCacheKey = () => 'floor-clip';
}
