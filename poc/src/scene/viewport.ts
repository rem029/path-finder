import { BLOCK_TYPES, isPoint } from '../core/types.ts';
import * as THREE from 'three';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { SHOW_TYPES, store } from '../core/store.ts';
import { applyTheme, themeOf } from '../core/theme.ts';
import { CameraController } from './cameraController.ts';
import { EditorTools } from './editorTools.ts';
import { LABEL_MODES, MapView } from './mapView.ts';
import type { LabelMode } from './mapView.ts';
import { RouteView } from './routeView.ts';
import { ViewCube } from './viewCube.ts';

/** The scene view: renderer, lights, camera, map, tools and route, wired to the store. */
export class Viewport {
  readonly cam: CameraController;
  readonly mapView = new MapView();
  readonly routeView = new RouteView((id, x, y, h) => this.mapView.toWorld(id, x, y, h));
  readonly tools: EditorTools;
  readonly cube: ViewCube;
  private renderer: THREE.WebGLRenderer;
  private labels = new CSS2DRenderer();
  private scene = new THREE.Scene();
  private sun: THREE.DirectionalLight;
  private clock = new THREE.Clock();
  private host: HTMLElement;
  private showMapBtn: HTMLButtonElement;
  private mapBox = new THREE.Box3();
  private frustum = new THREE.Frustum();
  private projScreenMatrix = new THREE.Matrix4();

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    const canvas = this.renderer.domElement;
    canvas.className = 'viewport__canvas';
    canvas.tabIndex = 0;
    host.appendChild(canvas);

    this.labels.domElement.className = 'viewport__labels';
    host.appendChild(this.labels.domElement);

    this.scene.background = new THREE.Color(0x202226);
    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x2a2622, 1.5));
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.mapView.root, this.routeView.group);

    this.cam = new CameraController(canvas);
    this.showMapBtn = document.createElement('button');
    this.showMapBtn.type = 'button';
    this.showMapBtn.className = 'show-map-chip';
    this.showMapBtn.textContent = 'Show map';
    this.showMapBtn.hidden = true;
    this.showMapBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.showMapBtn.addEventListener('click', () => this.frameAll(true));
    (host.querySelector('#viewport-stack') ?? host).prepend(this.showMapBtn);
    this.cam.onChange = () => this.syncShowMap();
    this.cube = new ViewCube(this.cam);
    host.appendChild(this.cube.el);
    this.cube.onFrame = () => this.frameAll(true);
    this.cube.onLabels = () => this.toggleLabelsMenu();
    this.buildLabelsMenu();
    this.buildShowMenu();
    this.tools = new EditorTools(canvas, this.scene, this.cam, this.mapView);
    this.cam.enabled = () => !this.tools.busy;
    this.cam.handTool = () => store.mode === 'edit' && store.tool === 'hand';

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bindStore();
    this.loop();
  }

  private bindStore() {
    store.on('map', () => {
      const theme = themeOf(store.map?.settings.theme);
      (this.scene.background as THREE.Color).set(theme.ground);
      this.routeView.setColor(theme.route);
      applyTheme(theme, { ui: false, target: this.host });
      this.cube.retheme();
      this.mapView.rebuild();
      this.mapBox = this.mapView.buildingBox();
      this.syncShowMap();
      this.fitShadows();
      this.tools.sync();
      if (store.route) this.routeView.show(store.route);
    });
    store.on('activeFloor', () => {
      this.mapView.applyStyles();
      const f = store.activeFloor();
      this.cam.zoomPlaneY = f ? store.floorElevation(f) : 0;
      this.tools.sync();
    });
    store.on('selection', () => {
      this.mapView.setSelected(store.selectedIds());
      this.tools.sync();
    });
    store.on('tool', () => this.tools.sync());
    store.on('view', () => {
      this.mapView.applyStyles();
      this.tools.sync();
      this.syncShowMenu();
    });
    // Play mode: the place being looked at is outlined, and its floor becomes the current floor (for labels).
    store.on('focusFloor', () => this.mapView.applyStyles());
    store.on('highlight', (id) => {
      this.mapView.setHighlight(id);
      const b = id ? store.block(id) : null;
      if (b && store.mode === 'play') store.setActiveFloor(b.floorId);
    });
    store.on('here', (id) => {
      const b = id ? store.block(id) : null;
      if (b && store.mode === 'play' && !store.highlightId) store.setActiveFloor(b.floorId);
    });
    store.on('mode', (mode) => {
      this.syncShowMenu();
      if (mode === 'edit') store.setHighlight(null);
      this.mapView.routeFloors = null;
      this.mapView.routeLabels = null;
      this.mapView.applyStyles();
      this.tools.sync();
    });
    store.on('route', (route) => {
      this.routeView.show(route);
      this.mapView.routeFloors = route?.found ? new Set(route.points.map((p) => p.floorId)) : null;
      this.mapView.routeLabels = route?.found
        ? new Set([route.fromId, route.toId, ...route.steps.flatMap((s) => (s.kind === 'connector' ? [s.blockId] : []))])
        : null;
      this.mapView.applyStyles();
      if (route?.found) this.cam.focus(this.routeView.box(), 1.6);
    });
    store.on('focus', (t) => {
      if (t.kind === 'blocks') {
        const box = new THREE.Box3();
        t.ids.forEach((id) => { const b = this.mapView.blockBox(id); if (b) box.union(b); });
        if (!box.isEmpty()) this.cam.focus(box);
        return;
      }
      const { kind, id } = t;
      const box = kind === 'block' ? this.mapView.blockBox(id)
        : kind === 'building' ? this.mapView.buildingBox(id)
        : this.mapView.floorBox(id);
      // A screen is one cell: show its surroundings, not just the pillar.
      if (box && kind === 'block' && isPoint(store.block(id)?.type ?? 'room')) box.expandByVector(new THREE.Vector3(13, 0, 13));
      if (box && !box.isEmpty()) this.cam.focus(box);
    });
  }

  /** Frames the whole building from a 3/4 view. */
  private labelsMenu!: HTMLElement;

  /** L key: cycles Current floor → All floors → Off. */
  toggleLabels() {
    const order = LABEL_MODES.map((m) => m.value);
    this.setLabelMode(order[(order.indexOf(this.mapView.labelMode) + 1) % order.length]);
  }

  setLabelMode(mode: LabelMode) {
    this.mapView.setLabelMode(mode);
    this.syncLabelsMenu();
  }

  /** Labels menu under the view cube, styled like the floor list. */
  private buildLabelsMenu() {
    const btn = this.cube.labelsBtn;
    btn.setAttribute('aria-haspopup', 'true');
    this.labelsMenu = document.createElement('div');
    this.labelsMenu.className = 'labels-menu';
    this.labelsMenu.setAttribute('role', 'radiogroup');
    this.labelsMenu.setAttribute('aria-label', 'Labels');
    this.labelsMenu.hidden = true;
    const title = document.createElement('div');
    title.className = 'labels-menu__title';
    title.textContent = 'Labels';
    this.labelsMenu.append(title, ...LABEL_MODES.map((m) => {
      const b = document.createElement('button');
      b.className = 'labels-menu__item';
      b.type = 'button';
      b.dataset.mode = m.value;
      b.setAttribute('role', 'radio');
      b.title = m.hint;
      b.innerHTML = '<span class="labels-menu__dot" aria-hidden="true"></span>';
      b.append(m.label);
      b.addEventListener('click', () => { this.setLabelMode(m.value); this.labelsMenu.hidden = true; this.syncLabelsMenu(); });
      return b;
    }));
    this.cube.el.append(this.labelsMenu);
    document.addEventListener('pointerdown', (e) => {
      if (!this.labelsMenu.hidden && !this.labelsMenu.contains(e.target as Node) && e.target !== btn) {
        this.labelsMenu.hidden = true;
        this.syncLabelsMenu();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.labelsMenu.hidden) {
        e.stopPropagation();
        this.labelsMenu.hidden = true;
        this.syncLabelsMenu();
        btn.focus();
      }
    });
    this.syncLabelsMenu();
  }

  private showMenu!: HTMLElement;

  /** Show menu under the view cube (editor only): switch block types on and off while editing. */
  private buildShowMenu() {
    const btn = this.cube.showBtn;
    btn.setAttribute('aria-haspopup', 'true');
    const close = () => { this.showMenu.hidden = true; this.syncShowMenu(); };
    const item = (text: string, title: string, onclick: () => void, data: Record<string, string> = {}) => {
      const b = document.createElement('button');
      b.className = 'labels-menu__item';
      b.type = 'button';
      b.title = title;
      Object.assign(b.dataset, data);
      b.innerHTML = '<span class="show-menu__box" aria-hidden="true"></span>';
      b.append(text);
      b.addEventListener('click', onclick);
      return b;
    };
    this.showMenu = document.createElement('div');
    this.showMenu.className = 'labels-menu';
    this.showMenu.setAttribute('role', 'group');
    this.showMenu.setAttribute('aria-label', 'Show block types');
    this.showMenu.hidden = true;
    const title = document.createElement('div');
    title.className = 'labels-menu__title';
    title.textContent = 'Show while editing';
    const quick = document.createElement('div');
    quick.className = 'show-menu__quick';
    const all = item('All', 'Show every block type', () => store.setHiddenTypes([]));
    const walk = item('Only walkways', 'Hide everything but walkways, to check the paths', () => store.setHiddenTypes(BLOCK_TYPES.filter((t) => t !== 'walkway')));
    [all, walk].forEach((b) => { b.querySelector('.show-menu__box')!.remove(); b.classList.add('show-menu__chip'); });
    quick.append(all, walk);
    this.showMenu.append(title, ...SHOW_TYPES.map((t, i) => {
      const b = item(t.label, `Show or hide ${t.label.toLowerCase()} (Shift ${i + 1})`, () => store.toggleShow(t.key), { key: t.key });
      b.setAttribute('role', 'checkbox');
      const k = document.createElement('kbd');
      k.textContent = `⇧${i + 1}`;
      b.append(k);
      return b;
    }), quick);
    this.cube.el.append(this.showMenu);
    btn.addEventListener('click', () => {
      this.showMenu.hidden = !this.showMenu.hidden;
      if (!this.labelsMenu.hidden) { this.labelsMenu.hidden = true; this.syncLabelsMenu(); }
      this.syncShowMenu();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.showMenu.hidden && !this.showMenu.contains(e.target as Node) && e.target !== btn) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.showMenu.hidden) {
        e.stopPropagation();
        close();
        btn.focus();
      }
    });
    this.syncShowMenu();
  }

  private syncShowMenu() {
    const btn = this.cube.showBtn;
    const editing = store.mode === 'edit' && !store.readOnly;
    btn.hidden = !editing;
    if (!editing) this.showMenu.hidden = true;
    const filtered = store.hiddenTypes.size > 0;
    btn.classList.toggle('has-dot', filtered);
    btn.classList.toggle('is-open', !this.showMenu.hidden);
    btn.setAttribute('aria-expanded', String(!this.showMenu.hidden));
    btn.title = filtered ? 'Show: some block types are hidden while editing' : 'Show or hide block types while editing';
    this.showMenu.querySelectorAll<HTMLElement>('[data-key]').forEach((b) => {
      const t = SHOW_TYPES.find((x) => x.key === b.dataset.key)!;
      const on = !t.types.every((x) => store.hiddenTypes.has(x));
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }

  /** Visitors: the labels control lives with the floor selector instead of under the view cube. */
  mountLabels(host: HTMLElement) {
    host.prepend(this.cube.labelsBtn, this.labelsMenu);
    this.labelsMenu.classList.add('labels-menu--up');
  }

  private toggleLabelsMenu() {
    this.labelsMenu.hidden = !this.labelsMenu.hidden;
    if (!this.showMenu.hidden) { this.showMenu.hidden = true; this.syncShowMenu(); }
    this.syncLabelsMenu();
    if (!this.labelsMenu.hidden) (this.labelsMenu.querySelector('.is-active') as HTMLElement | null)?.focus();
  }

  private syncLabelsMenu() {
    const mode = this.mapView.labelMode;
    const btn = this.cube.labelsBtn;
    btn.classList.toggle('is-off', mode === 'off');
    btn.classList.toggle('is-open', !this.labelsMenu.hidden);
    btn.setAttribute('aria-expanded', String(!this.labelsMenu.hidden));
    btn.title = `Labels: ${LABEL_MODES.find((m) => m.value === mode)!.label} (L to switch)`;
    this.labelsMenu.querySelectorAll<HTMLElement>('.labels-menu__item').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }

  frameAll(animate = false) {
    const box = this.mapView.buildingBox();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    // Fit the footprint to the visible area (narrower of the two FOVs), never wider than the classic framing.
    const halfV = THREE.MathUtils.degToRad(this.cam.persp.fov / 2);
    const halfH = Math.atan(Math.tan(halfV) * this.cam.persp.aspect);
    const fit = (Math.max(size.x, size.z) * 0.5) / Math.tan(Math.min(halfV, halfH)) * 1.08 + size.y;
    const distance = Math.min(Math.max(size.x, size.z) * 1.25 + size.y, fit);
    // Visitors on a fixed angle keep it; a top-down plan faces north.
    const yaw = this.cam.lock === 'angle' ? this.cam.yaw : this.cam.lock === 'top' ? 0 : 0.55;
    const pitch = this.cam.lock === 'angle' ? this.cam.pitch : -0.8;
    if (animate) this.cam.animateTo({ pivot: center, distance, yaw, pitch });
    else {
      Object.assign(this.cam, { yaw, pitch, distance });
      this.cam.pivot.copy(center);
      this.cam.apply();
    }
  }

  focusSelection() {
    const sel = store.selection;
    const ids = store.selectedIds();
    if (ids.length) store.focusBlocks(ids);
    else if (sel?.kind === 'building') store.focus('building', sel.id);
    else if (sel?.kind === 'floor') store.focus('floor', sel.id);
    else if (store.activeFloorId) store.focus('floor', store.activeFloorId);
  }

  /** Shows the "Show map" chip only when the map bounding box is completely outside the view. */
  private syncShowMap() {
    let out = false;
    if (!this.mapBox.isEmpty()) {
      const cam = this.cam.camera;
      this.projScreenMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.projScreenMatrix);
      out = !this.frustum.intersectsBox(this.mapBox);
    }
    const hide = !out;
    if (this.showMapBtn.hidden !== hide) this.showMapBtn.hidden = hide;
  }

  /** Keeps the shadow camera wrapped around the building. */
  private fitShadows() {
    const box = this.mapView.buildingBox();
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2 + 2;
    this.sun.position.copy(c).add(new THREE.Vector3(-0.5, 1, 0.35).normalize().multiplyScalar(r * 2));
    this.sun.target.position.copy(c);
    const sc = this.sun.shadow.camera;
    Object.assign(sc, { left: -r, right: r, top: r, bottom: -r, near: 0.5, far: r * 4 });
    sc.updateProjectionMatrix();
  }

  private bottomInset = 0;
  private cullFrame = 0;

  /** Pixels at the bottom covered by an overlay; the camera frames the area above them. */
  private leftInset = 0;
  /** Screen area covered by visitor UI: a bottom sheet, or a left side panel on wide screens. */
  setInsets(bottom: number, left = 0) {
    this.insetTarget = { bottom, left };
    // First layout, or reduced motion: take the new framing at once. Otherwise loop() eases towards it.
    if (!this.insetsReady || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.insetsReady = true;
      this.bottomInset = bottom;
      this.leftInset = left;
      this.resize();
    }
  }

  private insetTarget = { bottom: 0, left: 0 };
  private insetsReady = false;

  /** Eases the framed area towards the panel's new size, so the building glides instead of jumping. */
  private easeInsets(dt: number) {
    const t = this.insetTarget;
    if (Math.abs(t.bottom - this.bottomInset) < 0.5 && Math.abs(t.left - this.leftInset) < 0.5) {
      if (t.bottom === this.bottomInset && t.left === this.leftInset) return;
      this.bottomInset = t.bottom;
      this.leftInset = t.left;
    } else {
      const k = 1 - Math.exp(-dt / 0.12);
      this.bottomInset += (t.bottom - this.bottomInset) * k;
      this.leftInset += (t.left - this.leftInset) * k;
    }
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (w && h) this.cam.setAspect(w, h, Math.min(this.bottomInset, h * 0.6), Math.min(this.leftInset, w * 0.5));
  }

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.cam.setAspect(w, h, Math.min(this.bottomInset, h * 0.6), Math.min(this.leftInset, w * 0.5));
    this.routeView.setResolution(w, h);
    this.mapView.setResolution(w, h);
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.easeInsets(dt);
    this.cam.update(dt);
    this.routeView.update(dt, this.clock.elapsedTime);
    this.mapView.tick(this.clock.elapsedTime);
    const camera = this.cam.camera;
    if (this.tools.gizmo.camera !== camera) this.tools.gizmo.camera = camera;
    this.tools.updateHandles();
    this.renderer.render(this.scene, camera);
    this.labels.render(this.scene, camera);
    this.cube.render();
    // Every few frames: hide labels that collide with each other or with the floating panels.
    if (++this.cullFrame % 8 === 0) {
      const obstacles = [...this.host.querySelectorAll<HTMLElement>('.floor-toggle:not([hidden]), .view-cube, .visitor-views, .labels-menu:not([hidden]), .palette:not([hidden]), .tidy-badge:not([hidden]), .quick-bar:not([hidden])')]
        .concat([...document.querySelectorAll<HTMLElement>('#where, #topbar .map-chip')])
        .map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height);
      this.mapView.cullLabels(obstacles);
    }
  };
}
