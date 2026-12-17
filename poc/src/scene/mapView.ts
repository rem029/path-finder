import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { maskToRects } from '../core/rects.ts';
import { shapeOutline } from '../core/shape.ts';
import type { FloorShape } from '../core/types.ts';
import { store } from '../core/store.ts';
import type { Block, BlockType, Floor } from '../core/types.ts';
import { isConnector, isPoint, isStartPoint, logoSrc } from '../core/types.ts';
import { blockColor, contrast, mix, themeOf } from '../core/theme.ts';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

/** all: every visible floor · floor: the current floor only · off: only route, selection and "you are here". */
export type LabelMode = 'all' | 'floor' | 'off';
export const LABEL_MODES: { value: LabelMode; label: string; hint: string }[] = [
  { value: 'floor', label: 'Current floor', hint: 'Labels on the floor you are looking at' },
  { value: 'all', label: 'All floors', hint: 'Labels on every floor shown' },
  { value: 'off', label: 'Off', hint: 'Only the route and the selected place' },
];
const readLabelMode = (): LabelMode => {
  const v = localStorage.getItem('wayfinder:labels');
  return v === 'all' || v === 'off' ? v : 'floor';
};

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
}

/** Renders the map from the store: one group per floor, one mesh per block. */
export class MapView {
  readonly root = new THREE.Group();
  readonly blockMeshes = new Map<string, THREE.Mesh>();
  readonly floors = new Map<string, FloorObjects>();
  private labels = new Map<string, CSS2DObject>();
  private links = new THREE.Group();
  private selectedId: string | null = null;
  private hoverId: string | null = null;
  private selectionEdges: THREE.LineSegments;
  /** Floor outline colour under the map's theme (the active floor is highlighted in the editor). */
  private outlineColor = '#5a5f6a';
  /** In play mode, floors not on the route are dimmed. */
  routeFloors: Set<string> | null = null;
  /** In play mode with a route, only these blocks keep their labels. */
  routeLabels: Set<string> | null = null;
  /** Which labels show (saved per browser). Route, selection and highlight labels always stay. */
  labelMode: LabelMode = readLabelMode();
  get showLabels() { return this.labelMode !== 'off'; }

  setLabelMode(mode: LabelMode) {
    this.labelMode = mode;
    localStorage.setItem('wayfinder:labels', mode);
    this.applyStyles();
  }

  /** Play mode: the place being looked at, drawn with a thick pulsing outline. */
  private highlightId: string | null = null;
  private highlightMat = new LineMaterial({ color: 0x4c9bff, linewidth: 3.5, depthTest: false, transparent: true });
  private highlightEdges = new LineSegments2(new LineSegmentsGeometry().fromEdgesGeometry(UNIT_EDGES), this.highlightMat);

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
    if (mesh) mesh.add(this.highlightEdges);
    this.applyStyles();
  }

  /** Called every frame: the highlighted place gently brightens and dims. */
  /** Play: true for a visible floor that isn't the one picked in the floor list. */
  private isUnfocused(floorId: string) {
    const focus = store.focusFloorId;
    return store.mode === 'play' && !!focus && floorId !== focus && !!store.floor(focus)?.visible
      && store.sortedFloors().filter((f) => f.visible).length > 1;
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

  elevation(floorId: string) {
    const f = store.floor(floorId);
    return f ? store.floorElevation(f) : 0;
  }

  rebuild() {
    for (const obj of [...this.root.children]) if (obj !== this.links) this.root.remove(obj);
    this.disposeAll();
    const map = store.map;
    if (!map) return;

    for (const floor of map.floors) this.buildFloor(floor);
    for (const block of map.blocks) this.buildBlock(block);
    this.buildLinks();
    const t = themeOf(map.settings.theme);
    this.highlightMat.color.set(contrast(t.primary, t.ground) >= 3 ? t.primary : t.secondary);
    // Meshes were rebuilt: re-attach the outline to the new one.
    const hl = this.highlightId;
    this.highlightId = null;
    this.setHighlight(hl && this.blockMeshes.has(hl) ? hl : null);
    this.applyStyles();
    this.setSelected(this.selectedId);
  }

  private disposeAll() {
    this.selectionEdges.removeFromParent();
    this.blockMeshes.forEach((m) => (m.material as THREE.Material).dispose());
    this.floors.forEach((f) => {
      f.grid.geometry.dispose();
      f.slab.geometry.dispose();
      f.outline.geometry.dispose();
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
    const group = new THREE.Group();
    group.position.y = store.floorElevation(floor);
    group.userData.floorId = floor.id;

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
    if (shape) clipToShape(grid.material as THREE.Material, shape);

    // "Only under blocks" floors have an irregular edge: outline the grid instead of every slab piece.
    const outline = new THREE.LineSegments(
      shape ? shapeEdges(shape) : new THREE.EdgesGeometry(floor.surface === 'blocks'
        ? new THREE.PlaneGeometry(floor.gridW, floor.gridH).rotateX(-Math.PI / 2).translate(floor.gridW / 2, -0.01, floor.gridH / 2)
        : slabGeo),
      new THREE.LineBasicMaterial({ color: this.outlineColor, transparent: true }),
    );

    const tagEl = document.createElement('div');
    tagEl.className = 'scene-tag scene-tag--floor';
    tagEl.textContent = floor.name;
    const tag = new CSS2DObject(tagEl);
    tag.position.set(0, 0, floor.gridH + 0.8);
    tag.center.set(0, 0);

    group.add(slab, grid, outline, tag);
    this.root.add(group);
    this.floors.set(floor.id, { group, slab, grid, outline, tag });
  }

  private buildBlock(b: Block) {
    const floor = this.floors.get(b.floorId);
    if (!floor) return;
    const flat = b.type === 'walkway';
    const mat = new THREE.MeshStandardMaterial({
      color: blockColor(themeOf(store.map?.settings.theme), b.type, b.color),
      roughness: flat ? 1 : 0.75,
      metalness: 0,
    });
    if (isConnector(b.type)) {
      const tex = pattern(b.type).clone();
      tex.repeat.set(b.w, b.h);
      tex.needsUpdate = true;
      mat.map = tex;
    }
    if (b.type === 'kiosk' || b.type === 'marker') {
      mat.emissive.set(b.color);
      mat.emissiveIntensity = 0.25;
    }
    // On shaped floors, walkways are trimmed exactly at the outline (and the hole).
    const fshape = store.floor(b.floorId)?.shape;
    if (flat && fshape && fshape.kind !== 'grid') clipToShape(mat, fshape);
    const mesh = new THREE.Mesh(b.type === 'kiosk' ? KIOSK_BOX : b.type === 'marker' ? MARKER_PIN : UNIT_BOX, mat);
    mesh.position.set(b.x, flat ? 0.004 : 0, b.y);
    mesh.scale.set(b.w, b.height, b.h);
    mesh.castShadow = !flat;
    mesh.receiveShadow = true;
    mesh.userData = { blockId: b.id, floorId: b.floorId };
    floor.group.add(mesh);
    this.blockMeshes.set(b.id, mesh);

    if (b.label && b.type !== 'walkway' && b.type !== 'obstacle') {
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

  /** Keeps a block's label centred on top of its mesh (also used live while dragging). */
  placeLabel(blockId: string) {
    const mesh = this.blockMeshes.get(blockId);
    const label = this.labels.get(blockId);
    if (!mesh || !label) return;
    label.position.set(mesh.position.x + mesh.scale.x / 2, mesh.scale.y + 0.25, mesh.position.z + mesh.scale.z / 2);
  }

  private buildLinks() {
    const map = store.map!;
    const groups = new Map<string, Block[]>();
    map.blocks.forEach((b) => b.linkId && (groups.get(b.linkId) ?? groups.set(b.linkId, []).get(b.linkId)!).push(b));
    for (const group of groups.values()) {
      const sorted = group
        .filter((b) => store.floor(b.floorId))
        .sort((a, b) => store.floor(a.floorId)!.level - store.floor(b.floorId)!.level);
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i], b = sorted[i + 1];
        const pa = new THREE.Vector3(a.x + a.w / 2, this.elevation(a.floorId) + a.height, a.y + a.h / 2);
        const pb = new THREE.Vector3(b.x + b.w / 2, this.elevation(b.floorId) + 0.02, b.y + b.h / 2);
        const geo = new THREE.BufferGeometry().setFromPoints([pa, pb]);
        const line = new THREE.Line(
          geo,
          new THREE.LineDashedMaterial({ color: a.color, dashSize: 0.35, gapSize: 0.25, transparent: true, opacity: 0.9 }),
        );
        line.computeLineDistances();
        line.userData = { floors: [a.floorId, b.floorId] };
        this.links.add(line);
      }
    }
  }

  /** Active floor fully visible; other floors faded while editing; hidden floors removed. */
  applyStyles() {
    const editing = store.mode === 'edit';
    for (const [id, f] of this.floors) {
      const floor = store.floor(id)!;
      const active = id === store.activeFloorId;
      const visible = floor.visible;
      const offRoute = !editing && !!this.routeFloors && !this.routeFloors.has(id);
      // Play: a floor picked in the floor list stays solid; the other visible floors fade to 20%.
      const unfocused = this.isUnfocused(id);
      const dim = editing ? !active : offRoute || unfocused;
      f.group.visible = visible;
      f.grid.visible = editing && active;
      f.tag.visible = visible && (!dim || unfocused);
      f.tag.element.classList.toggle('is-active', (editing && active) || (!editing && id === store.focusFloorId));
      (f.outline.material as THREE.LineBasicMaterial).color.set(editing && active ? 0x4c9bff : this.outlineColor);
      this.fade(f.slab.material as THREE.Material, dim ? 0.1 : editing ? 0.92 : 0.4);
      this.fade(f.outline.material as THREE.Material, dim ? 0.3 : 1, false);
      f.group.children.forEach((child) => {
        if (child instanceof THREE.Mesh && child.userData.blockId) {
          this.fade(child.material as THREE.Material, dim ? DIM_OPACITY : 1);
          child.castShadow = !dim && child.scale.y > 0.1;
        }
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
      const keep = id === this.highlightId || (editing ? id === this.selectedId
        : (!!this.routeLabels && this.routeLabels.has(id)) || (!!b && b.type === 'kiosk' && b.label.startsWith('You are here')));
      const byMode = this.labelMode === 'all' || (this.labelMode === 'floor' && b?.floorId === current);
      // Visitors don't need the names of other screens; their own shows as "You are here".
      const otherScreen = !editing && b?.type === 'kiosk' && !keep;
      const faded = !!b && this.isUnfocused(b.floorId) && !keep;
      label.visible = !!b && !routeDim && !offRoute && !otherScreen && !faded && !!store.floor(b.floorId)?.visible && (byMode || keep);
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
      if (id === this.highlightId || id === this.selectedId) return 0;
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

  setSelected(id: string | null) {
    this.selectedId = id;
    this.selectionEdges.removeFromParent();
    this.labels.forEach((l, bid) => l.element.classList.toggle('is-selected', bid === id));
    if (!this.showLabels) this.applyStyles(); // the selected block keeps its label while labels are off
    const mesh = id ? this.blockMeshes.get(id) : null;
    if (mesh) mesh.add(this.selectionEdges);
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
    return mesh ? new THREE.Box3().setFromObject(mesh) : null;
  }

  floorBox(id: string) {
    const f = store.floor(id);
    if (!f) return null;
    const y = store.floorElevation(f);
    return new THREE.Box3(new THREE.Vector3(0, y, 0), new THREE.Vector3(f.gridW, y + 1, f.gridH));
  }

  buildingBox() {
    const box = new THREE.Box3();
    const floors = store.map?.floors ?? [];
    const shown = floors.filter((f) => f.visible);
    (shown.length ? shown : floors).forEach((f) => box.union(this.floorBox(f.id)!));
    return box;
  }

  /** Meshes that can be clicked: active-floor blocks while editing, rooms on any visible floor in play mode. */
  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.blockMeshes.forEach((mesh) => {
      const b = store.block(mesh.userData.blockId);
      if (!b || !store.floor(b.floorId)?.visible) return;
      if (store.mode === 'edit' ? b.floorId === store.activeFloorId : isStartPoint(b.type)) out.push(mesh);
    });
    return out;
  }
}

const DIM_OPACITY = 0.2;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

function setOpacity(mat: THREE.Material, opacity: number) {
  const transparent = opacity < 1;
  if (mat.transparent !== transparent) mat.needsUpdate = true;
  mat.transparent = transparent;
  mat.opacity = opacity;
  mat.depthWrite = !transparent || opacity > 0.5;
}

/** Slab made only of the cells covered by this floor's blocks (round buildings, open atriums). */
function footprintSlab(floor: Floor): THREE.BufferGeometry {
  const mask = Array.from({ length: floor.gridH }, () => Array<boolean>(floor.gridW).fill(false));
  for (const b of store.map?.blocks ?? []) {
    if (b.floorId !== floor.id) continue;
    for (let y = Math.max(0, b.y); y < Math.min(floor.gridH, b.y + b.h); y++) {
      for (let x = Math.max(0, b.x); x < Math.min(floor.gridW, b.x + b.w); x++) mask[y][x] = true;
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

/** Discards fragments outside the floor shape (same maths as shape.ts), for walkways and grid lines. */
function clipToShape(mat: THREE.Material, s: FloorShape) {
  const holeR = s.radius * Math.min(s.holeW / s.w, s.holeH / s.h) || 0;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uClipC: { value: new THREE.Vector2(s.cx, s.cy) },
      uClipSize: { value: new THREE.Vector2(s.w, s.h) },
      uClipRot: { value: (s.rotation * Math.PI) / 180 },
      uClipRad: { value: s.radius },
      uClipKind: { value: s.kind === 'oval' ? 0 : 1 },
      uClipHole: { value: new THREE.Vector2(s.holeW, s.holeH) },
      uClipHoleOff: { value: new THREE.Vector2(s.holeX, s.holeY) },
      uClipHoleRad: { value: holeR },
    });
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'varying vec2 vClipPlan;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvClipPlan = (modelMatrix * vec4(transformed, 1.0)).xz;');
    shader.fragmentShader = shader.fragmentShader.replace('void main() {', `
varying vec2 vClipPlan;
uniform vec2 uClipC, uClipSize, uClipHole, uClipHoleOff;
uniform float uClipRot, uClipRad, uClipHoleRad;
uniform int uClipKind;
float clipTest(vec2 q, vec2 size, float rad) {
  if (size.x <= 0.0 || size.y <= 0.0) return 1.0;
  if (uClipKind == 0) { vec2 e = q / (size * 0.5); return dot(e, e) - 1.0; }
  float r = min(rad, min(size.x, size.y) * 0.5);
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
