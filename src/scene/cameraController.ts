import * as THREE from 'three';

export type DragMode = 'orbit' | 'look' | 'pan' | null;

interface CamState {
  pivot: THREE.Vector3;
  yaw: number;
  pitch: number;
  distance: number;
}

const PITCH_LIMIT = Math.PI / 2 - 0.0001;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Unity-style scene camera.
 *  Alt + LMB  orbit around the pivot
 *  RMB        free look; with WASD / Q E to fly (Shift = faster)
 *  MMB        pan (also LMB while the Hand tool is active)
 *  Wheel      zoom toward the cursor
 * The camera is stored as pivot + yaw/pitch + distance so orbit, focus and
 * view-snapping all share one representation. Perspective and orthographic
 * cameras are kept in sync so switching between them keeps the framing.
 */
export class CameraController {
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
  isOrtho = false;

  pivot = new THREE.Vector3(20, 0, 14);
  yaw = 0.6;
  pitch = -0.75;
  distance = 45;

  /** Plane used to find what the cursor points at when zooming. */
  zoomPlaneY = 0;
  /** Returns true when the Hand tool makes LMB pan. */
  handTool = () => false;
  /** Returns false to ignore input (e.g. while a gizmo is being dragged). */
  enabled = () => true;
  onChange: () => void = () => {};

  private drag: DragMode = null;
  private last = new THREE.Vector2();
  private keys = new Set<string>();
  private flySpeed = 1;
  private anim: { from: CamState; to: CamState; t0: number; dur: number } | null = null;
  private dom: HTMLElement;

  constructor(dom: HTMLElement) {
    this.dom = dom;
    this.persp = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 3000);
    dom.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    this.apply();
  }

  get camera(): THREE.Camera {
    return this.isOrtho ? this.ortho : this.persp;
  }

  /** True while RMB is held: WASD then flies the camera instead of triggering shortcuts. */
  get flying() {
    return this.drag === 'look';
  }
  get dragging() {
    return this.drag !== null;
  }

  forward(out = new THREE.Vector3()) {
    return out.set(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }

  position(out = new THREE.Vector3()) {
    return out.copy(this.pivot).addScaledVector(this.forward(), -this.distance);
  }

  setAspect(w: number, h: number) {
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.apply();
  }

  apply() {
    const pos = this.position();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    for (const cam of [this.persp, this.ortho]) {
      cam.position.copy(pos);
      cam.quaternion.copy(q);
    }
    // Match the ortho frustum to what the perspective camera sees at the pivot.
    const halfH = this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const halfW = halfH * this.persp.aspect;
    Object.assign(this.ortho, { left: -halfW, right: halfW, top: halfH, bottom: -halfH });
    this.persp.updateMatrixWorld();
    this.ortho.updateProjectionMatrix();
    this.ortho.updateMatrixWorld();
    this.onChange();
  }

  // ── Programmatic control ────────────────────────────────
  private state(): CamState {
    return { pivot: this.pivot.clone(), yaw: this.yaw, pitch: this.pitch, distance: this.distance };
  }

  animateTo(to: Partial<CamState>, dur = 350) {
    const from = this.state();
    const target = { ...from, ...to, pivot: (to.pivot ?? from.pivot).clone() };
    // Take the short way round.
    let dy = target.yaw - from.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    target.yaw = from.yaw + dy;
    this.anim = { from, to: target, t0: performance.now(), dur };
  }

  /** Frames a bounding box, keeping the current view angle. */
  focus(box: THREE.Box3, padding = 1.35) {
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.z, size.y, 2) * 0.5;
    const fit = radius / Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    this.animateTo({ pivot: box.getCenter(new THREE.Vector3()), distance: Math.max(4, fit * padding) });
  }

  /** Snaps the view to look along -normal (view-cube faces). */
  snapToAxis(normal: THREE.Vector3) {
    if (Math.abs(normal.y) > 0.5) {
      this.animateTo({ pitch: normal.y > 0 ? -PITCH_LIMIT : PITCH_LIMIT, yaw: 0 });
    } else {
      this.animateTo({ pitch: 0, yaw: Math.atan2(normal.x, normal.z) });
    }
  }

  setOrtho(on: boolean) {
    this.isOrtho = on;
    this.apply();
  }

  getView() {
    return { position: this.position().toArray(), target: this.pivot.toArray(), ortho: this.isOrtho };
  }

  setView(v: { position: number[]; target: number[]; ortho: boolean }) {
    const pos = new THREE.Vector3().fromArray(v.position);
    const pivot = new THREE.Vector3().fromArray(v.target);
    const dir = pivot.clone().sub(pos);
    const distance = Math.max(0.5, dir.length());
    dir.normalize();
    this.isOrtho = v.ortho;
    this.animateTo({ pivot, distance, yaw: Math.atan2(-dir.x, -dir.z), pitch: Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)) });
  }

  // ── Per-frame update ────────────────────────────────────
  update(dt: number) {
    if (this.anim) {
      const t = Math.min(1, (performance.now() - this.anim.t0) / this.anim.dur);
      const k = easeOut(t);
      const { from, to } = this.anim;
      this.pivot.lerpVectors(from.pivot, to.pivot, k);
      this.yaw = from.yaw + (to.yaw - from.yaw) * k;
      this.pitch = from.pitch + (to.pitch - from.pitch) * k;
      this.distance = from.distance + (to.distance - from.distance) * k;
      if (t >= 1) this.anim = null;
      this.apply();
    }

    if (this.drag === 'look' && this.keys.size) {
      const k = this.keys;
      const fwd = this.forward();
      const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
      const move = new THREE.Vector3();
      if (k.has('KeyW')) move.add(fwd);
      if (k.has('KeyS')) move.sub(fwd);
      if (k.has('KeyD')) move.add(right);
      if (k.has('KeyA')) move.sub(right);
      if (k.has('KeyE')) move.y += 1;
      if (k.has('KeyQ')) move.y -= 1;
      if (move.lengthSq()) {
        // Accelerate while held, like Unity's fly-through.
        this.flySpeed = Math.min(this.flySpeed + dt * 1.5, 4);
        const speed = Math.max(6, this.distance * 0.6) * this.flySpeed * (k.has('ShiftLeft') || k.has('ShiftRight') ? 3 : 1);
        this.pivot.addScaledVector(move.normalize(), speed * dt);
        this.apply();
      } else {
        this.flySpeed = 1;
      }
    }
  }

  // ── Input ───────────────────────────────────────────────
  /** Returns true when the event starts a camera drag (so tools should ignore it). */
  wantsPointer(e: PointerEvent) {
    return e.button === 1 || e.button === 2 || (e.button === 0 && (e.altKey || this.handTool()));
  }

  private onDown = (e: PointerEvent) => {
    if (!this.enabled() || !this.wantsPointer(e)) return;
    this.anim = null;
    this.drag = e.button === 2 ? (e.altKey ? 'pan' : 'look') : e.button === 1 ? 'pan' : e.altKey ? 'orbit' : 'pan';
    this.last.set(e.clientX, e.clientY);
    this.dom.setPointerCapture(e.pointerId);
    this.dom.dataset.cameraDrag = this.drag;
  };

  private onMove = (e: PointerEvent) => {
    if (!this.drag) return;
    const dx = e.clientX - this.last.x;
    const dy = e.clientY - this.last.y;
    this.last.set(e.clientX, e.clientY);

    if (this.drag === 'orbit') {
      this.yaw -= dx * 0.005;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.005, -PITCH_LIMIT, PITCH_LIMIT);
    } else if (this.drag === 'look') {
      // Rotate in place: keep the eye fixed and move the pivot.
      const eye = this.position();
      this.yaw -= dx * 0.004;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.004, -PITCH_LIMIT, PITCH_LIMIT);
      this.pivot.copy(eye).addScaledVector(this.forward(), this.distance);
    } else if (this.drag === 'pan') {
      const perPx = (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / this.dom.clientHeight;
      const q = this.persp.quaternion;
      this.pivot
        .addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(q), -dx * perPx)
        .addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(q), dy * perPx);
    }
    this.apply();
  };

  private onUp = (e: PointerEvent) => {
    if (!this.drag) return;
    this.drag = null;
    this.flySpeed = 1;
    delete this.dom.dataset.cameraDrag;
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.enabled()) return;
    e.preventDefault();
    this.anim = null;
    const scale = Math.exp(THREE.MathUtils.clamp(e.deltaY, -100, 100) * 0.0015);
    const nextDistance = THREE.MathUtils.clamp(this.distance * scale, 1, 800);
    const s = nextDistance / this.distance;

    // Zoom toward the point under the cursor so it stays put on screen.
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.zoomPlaneY);
    const target = ray.ray.intersectPlane(plane, hit) && hit.distanceTo(ray.ray.origin) < 2000 ? hit : this.pivot.clone();

    const eye = this.position();
    const newEye = target.clone().add(eye.sub(target).multiplyScalar(s));
    this.distance = nextDistance;
    this.pivot.copy(newEye).addScaledVector(this.forward(), this.distance);
    this.apply();
  };
}
