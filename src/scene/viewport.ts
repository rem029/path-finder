import * as THREE from 'three';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { store } from '../core/store.ts';
import { CameraController } from './cameraController.ts';
import { EditorTools } from './editorTools.ts';
import { MapView } from './mapView.ts';
import { RouteView } from './routeView.ts';
import { ViewCube } from './viewCube.ts';

/** The scene view: renderer, lights, camera, map, tools and route, wired to the store. */
export class Viewport {
  readonly cam: CameraController;
  readonly mapView = new MapView();
  readonly routeView = new RouteView();
  readonly tools: EditorTools;
  readonly cube: ViewCube;
  private renderer: THREE.WebGLRenderer;
  private labels = new CSS2DRenderer();
  private scene = new THREE.Scene();
  private sun: THREE.DirectionalLight;
  private clock = new THREE.Clock();
  private host: HTMLElement;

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
    this.cube = new ViewCube(this.cam);
    host.appendChild(this.cube.el);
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
      this.mapView.rebuild();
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
    store.on('selection', (sel) => {
      this.mapView.setSelected(sel?.kind === 'block' ? sel.id : null);
      this.tools.sync();
    });
    store.on('tool', () => this.tools.sync());
    store.on('mode', () => {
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
      if (route?.found) this.cam.focus(this.routeView.box(), 1.9);
    });
    store.on('focus', ({ kind, id }) => {
      const box = kind === 'block' ? this.mapView.blockBox(id) : this.mapView.floorBox(id);
      if (box) this.cam.focus(box);
    });
  }

  /** Frames the whole building from a 3/4 view. */
  frameAll(animate = false) {
    const box = this.mapView.buildingBox();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const distance = Math.max(size.x, size.z) * 1.25 + size.y;
    if (animate) this.cam.animateTo({ pivot: center, distance, yaw: 0.55, pitch: -0.8 });
    else {
      Object.assign(this.cam, { yaw: 0.55, pitch: -0.8, distance });
      this.cam.pivot.copy(center);
      this.cam.apply();
    }
  }

  focusSelection() {
    const sel = store.selection;
    if (sel) store.focus(sel.kind, sel.id);
    else if (store.activeFloorId) store.focus('floor', store.activeFloorId);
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

  private resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.cam.setAspect(w, h);
    this.routeView.setResolution(w, h);
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.cam.update(dt);
    this.routeView.update(dt, this.clock.elapsedTime);
    const camera = this.cam.camera;
    if (this.tools.gizmo.camera !== camera) this.tools.gizmo.camera = camera;
    this.renderer.render(this.scene, camera);
    this.labels.render(this.scene, camera);
    this.cube.render();
  };
}
