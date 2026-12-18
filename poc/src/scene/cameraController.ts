import * as THREE from 'three';
import { getSettings } from '../core/settings.ts';
import { store } from '../core/store.ts';

export type DragMode = 'orbit' | 'look' | 'pan' | null;

interface CamState {
  pivot: THREE.Vector3;
  yaw: number;
  pitch: number;
  distance: number;
}

const PITCH_LIMIT = Math.PI / 2 - 0.0001;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Unity-style scene camera.
 *  LMB        click to select; click and drag to pan
 *  Alt + LMB  orbit around the pivot
 *  RMB        free look; with WASD / Q E to fly (Shift = faster)
 *  MMB        pan (also LMB while the Hand tool is active)
 *  Wheel      zoom toward the cursor
 * Touch:
 *  1 finger   orbit (pan with the Hand tool; tools may claim it, e.g. drawing)
 *  2 fingers  pan, pinch to zoom, twist to rotate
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
  /** Whether a single finger should orbit. False while drawing, or when dragging the placement ghost. */
  touchOrbit: (e?: PointerEvent) => boolean = () => true;
  /** Whether a plain left-drag may pan. False while drawing, grabbing a gizmo handle, or dragging a selected block. */
  mousePan: (e?: PointerEvent) => boolean = () => true;
  /** Visitors: free 3D, a fixed angle (pan and zoom only), or a flat top-down plan. */
  lock: 'free' | 'angle' | 'top' = 'free';
  /** Called when a second finger lands, so tools can abandon a one-finger action. */
  onMultiTouch: () => void = () => {};

  private drag: DragMode = null;
  /** A plain left press that becomes a pan or orbit once it moves past the click slop. */
  private pendingPan: { id: number; x: number; y: number; mode: 'pan' | 'orbit' } | null = null;
  private last = new THREE.Vector2();
  private keys = new Set<string>();
  private flySpeed = 1;
  /** Momentum after a drag is released (px/s), and the drag it continues. */
  private glide: { mode: 'pan' | 'orbit'; vx: number; vy: number } | null = null;
  private vel = { x: 0, y: 0, t: 0 };
  /** Wheel zoom not yet applied (log scale), eased in over a few frames. */
  private zoomPending = { amount: 0, x: 0, y: 0 };
  private anim: { from: CamState; to: CamState; t0: number; dur: number; lift: number } | null = null;
  private dom: HTMLElement;
  private touches = new Map<number, { x: number; y: number }>();
  private touchMode: 'none' | 'pending' | 'orbit' | 'pan' | 'gesture' = 'none';
  private touchStart = { x: 0, y: 0 };
  private gesture: { cx: number; cy: number; dist: number; angle: number } | null = null;

  constructor(dom: HTMLElement) {
    this.dom = dom;
    this.persp = new THREE.PerspectiveCamera(50, 1, 0.1, 2000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 3000);
    dom.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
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
    return this.drag !== null || this.touchMode === 'orbit' || this.touchMode === 'pan' || this.touchMode === 'gesture';
  }

  forward(out = new THREE.Vector3()) {
    return out.set(0, 0, -1).applyEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
  }

  position(out = new THREE.Vector3()) {
    return out.copy(this.pivot).addScaledVector(this.forward(), -this.distance);
  }

  /**
   * `bottom` / `left` px are covered by UI (the visitor sheet or side panel): framing and the
   * view's centre use only the uncovered area, while the picture still fills the whole canvas.
   */
  setAspect(w: number, h: number, bottom = 0, left = 0) {
    const vw = Math.max(1, w - left), vh = Math.max(1, h - bottom);
    this.persp.aspect = vw / vh;
    for (const cam of [this.persp, this.ortho]) {
      if (bottom > 0 || left > 0) cam.setViewOffset(vw, vh, -left, 0, w, h);
      else cam.clearViewOffset();
    }
    this.persp.updateProjectionMatrix();
    this.apply();
  }

  apply() {
    if (this.lock === 'top') this.pitch = -PITCH_LIMIT;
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

  animateTo(to: Partial<CamState>, dur = 700) {
    const from = this.state();
    const target = { ...from, ...to, pivot: (to.pivot ?? from.pivot).clone() };
    // Take the short way round.
    let dy = target.yaw - from.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    target.yaw = from.yaw + dy;
    this.stopMotion();
    // Long trips lift the camera a little on the way, so the move reads as a flight, not a slide.
    const travel = from.pivot.distanceTo(target.pivot);
    const lift = Math.min(0.35, travel / (from.distance + target.distance + 1) * 0.6);
    this.anim = { from, to: target, t0: performance.now(), dur: REDUCED_MOTION.matches ? 1 : dur, lift };
  }

  /** Cancels momentum and pending wheel zoom (a new gesture or a programmed move takes over). */
  private stopMotion() {
    this.glide = null;
    this.zoomPending.amount = 0;
  }

  /** Frames a bounding box, keeping the current view angle. */
  focus(box: THREE.Box3, padding = 1.35) {
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.z, size.y, 2) * 0.5;
    // Fit against the narrower of the vertical and horizontal field of view (portrait phones).
    const halfV = THREE.MathUtils.degToRad(this.persp.fov / 2);
    const halfH = Math.atan(Math.tan(halfV) * this.persp.aspect);
    const fit = radius / Math.tan(Math.min(halfV, halfH));
    this.animateTo({ pivot: box.getCenter(new THREE.Vector3()), distance: Math.max(4, fit * padding) });
  }

  /** Snaps the view to look along -normal (view-cube faces). */
  snapToAxis(normal: THREE.Vector3) {
    if (this.lock !== 'free') return;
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
    this.isOrtho = this.lock === 'top' || v.ortho;
    this.animateTo({ pivot, distance, yaw: Math.atan2(-dir.x, -dir.z), pitch: Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)) });
  }

  // ── Per-frame update ────────────────────────────────────
  update(dt: number) {
    if (this.anim) {
      const t = Math.min(1, (performance.now() - this.anim.t0) / this.anim.dur);
      const k = easeInOut(t);
      const { from, to, lift } = this.anim;
      this.pivot.lerpVectors(from.pivot, to.pivot, k);
      this.yaw = from.yaw + (to.yaw - from.yaw) * k;
      this.pitch = from.pitch + (to.pitch - from.pitch) * k;
      // Zoom at an even pace (log scale), plus the mid-flight lift.
      this.distance = Math.exp(Math.log(from.distance) + (Math.log(to.distance) - Math.log(from.distance)) * k) * (1 + lift * Math.sin(Math.PI * k));
      if (t >= 1) this.anim = null;
      this.apply();
    }

    // Wheel zoom eases in over ~0.1 s instead of jumping per notch.
    const zp = this.zoomPending;
    if (zp.amount) {
      const part = Math.abs(zp.amount) < 0.002 ? zp.amount : zp.amount * (1 - Math.exp(-dt / 0.07));
      zp.amount -= part;
      this.zoomAt(zp.x, zp.y, Math.exp(part));
    }

    // Momentum: a released drag keeps going and slows to a stop.
    const g = this.glide;
    if (g && !this.drag && this.touches.size === 0) {
      if (g.mode === 'pan') this.panBy(g.vx * dt, g.vy * dt);
      else {
        this.yaw -= g.vx * dt * 0.005;
        this.pitch = THREE.MathUtils.clamp(this.pitch - g.vy * dt * 0.005, -PITCH_LIMIT, PITCH_LIMIT);
      }
      this.apply();
      const decay = Math.exp(-dt / 0.2);
      g.vx *= decay;
      g.vy *= decay;
      if (Math.hypot(g.vx, g.vy) < 15) this.glide = null;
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
    if (e.pointerType === 'touch') return this.touches.size >= 2 || this.handTool();
    return e.button === 1 || e.button === 2 || (e.button === 0 && (e.altKey || this.handTool()));
  }

  private mouseControls() {
    if (store.readOnly) return { leftDrag: 'pan' as const, rightDrag: 'look' as const };
    const s = getSettings();
    return { leftDrag: s.leftDrag, rightDrag: s.rightDrag };
  }

  private onDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return this.touchDown(e);
    if (!this.enabled()) return;
    const { leftDrag, rightDrag } = this.mouseControls();
    if (!this.wantsPointer(e)) {
      // A plain click still reaches the tools; only dragging turns it into a camera move.
      if (e.button === 0 && this.mousePan(e)) {
        const mode: 'pan' | 'orbit' = this.lock !== 'free' ? 'pan' : leftDrag;
        this.pendingPan = { id: e.pointerId, x: e.clientX, y: e.clientY, mode };
      }
      return;
    }
    this.anim = null;
    this.stopMotion();
    this.vel = { x: 0, y: 0, t: e.timeStamp };
    if (e.button === 2) {
      this.drag = e.altKey ? (rightDrag === 'pan' ? 'orbit' : 'pan') : rightDrag;
    } else if (e.button === 1) {
      this.drag = 'pan';
    } else if (e.altKey) {
      this.drag = leftDrag === 'pan' ? 'orbit' : 'pan';
    } else {
      this.drag = 'pan';
    }
    if (this.lock !== 'free') this.drag = 'pan';
    this.last.set(e.clientX, e.clientY);
    this.dom.setPointerCapture(e.pointerId);
    this.dom.dataset.cameraDrag = this.drag;
  };

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return this.touchMove(e);
    const p = this.pendingPan;
    if (p && p.id === e.pointerId) {
      if (!this.enabled() || !(e.buttons & 1)) { this.pendingPan = null; return; }
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 4) return;
      this.pendingPan = null;
      this.anim = null;
      this.stopMotion();
      this.vel = { x: 0, y: 0, t: e.timeStamp };
      this.drag = p.mode;
      this.last.set(p.x, p.y);
      this.dom.setPointerCapture(e.pointerId);
      this.dom.dataset.cameraDrag = p.mode;
    }
    if (!this.drag) return;
    const dx = e.clientX - this.last.x;
    const dy = e.clientY - this.last.y;
    this.last.set(e.clientX, e.clientY);
    this.track(dx, dy, e.timeStamp);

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
      this.panBy(dx, dy);
    }
    this.apply();
  };

  /** Smoothed pointer velocity (px/s), used for momentum when the drag ends. */
  private track(dx: number, dy: number, time: number) {
    const dt = Math.max(1, time - this.vel.t) / 1000;
    const k = Math.min(1, dt / 0.05);
    this.vel.x += (dx / dt - this.vel.x) * k;
    this.vel.y += (dy / dt - this.vel.y) * k;
    this.vel.t = time;
  }

  /** Starts momentum if the pointer was still moving when released. */
  private startGlide(mode: 'pan' | 'orbit', time: number) {
    const fresh = time - this.vel.t < 80;
    const speed = Math.hypot(this.vel.x, this.vel.y);
    if (REDUCED_MOTION.matches || !fresh || speed < 120) return;
    const max = mode === 'pan' ? 1200 : 2500;
    const s = Math.min(1, max / speed);
    this.glide = { mode, vx: this.vel.x * s, vy: this.vel.y * s };
  }

  /** Moves the pivot so the scene follows the pointer by (dx, dy) pixels. */
  private panBy(dx: number, dy: number) {
    const perPx = (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / this.dom.clientHeight;
    const q = this.persp.quaternion;
    this.pivot
      .addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(q), -dx * perPx)
      .addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(q), dy * perPx);
  }

  // ── Touch ───────────────────────────────────────────────
  private measure() {
    const [a, b] = [...this.touches.values()];
    return {
      cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2,
      dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  }

  private touchDown(e: PointerEvent) {
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.anim = null;
    this.stopMotion();
    this.vel = { x: 0, y: 0, t: e.timeStamp };
    if (this.touches.size === 1) {
      this.touchStart = { x: e.clientX, y: e.clientY };
      this.last.set(e.clientX, e.clientY);
      this.touchMode = this.handTool() ? 'pan' : this.touchOrbit(e) ? 'pending' : 'none';
    } else if (this.touches.size === 2) {
      this.touchMode = 'gesture';
      this.gesture = this.measure();
      this.onMultiTouch();
    }
  }

  private touchMove(e: PointerEvent) {
    if (!this.touches.has(e.pointerId)) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touchMode === 'gesture' && this.touches.size >= 2 && this.gesture) {
      const m = this.measure();
      const g = this.gesture;
      this.panBy(m.cx - g.cx, m.cy - g.cy);
      let twist = m.angle - g.angle;
      twist = Math.atan2(Math.sin(twist), Math.cos(twist));
      if (this.lock === 'free') this.yaw += twist;
      this.gesture = m;
      this.apply();
      this.zoomAt(m.cx, m.cy, g.dist / m.dist);
      return;
    }
    // A gizmo drag or a drawing stroke owns the finger.
    if (!this.enabled()) return;
    if (this.touchMode === 'pending') {
      if (Math.hypot(e.clientX - this.touchStart.x, e.clientY - this.touchStart.y) < 8) return;
      this.touchMode = this.lock === 'free' ? 'orbit' : 'pan';
      this.dom.dataset.cameraDrag = this.touchMode;
    }
    const dx = e.clientX - this.last.x;
    const dy = e.clientY - this.last.y;
    this.last.set(e.clientX, e.clientY);
    this.track(dx, dy, e.timeStamp);
    if (this.touchMode === 'orbit') {
      this.yaw -= dx * 0.007;
      this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.007, -PITCH_LIMIT, PITCH_LIMIT);
      this.apply();
    } else if (this.touchMode === 'pan') {
      this.panBy(dx, dy);
      this.apply();
    }
  }

  private touchUp(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    // Lifting one finger of a pinch must not turn the other into an orbit jump.
    if (this.touches.size === 1 && this.touchMode === 'gesture') this.touchMode = 'none';
    if (this.touches.size === 0) {
      // Touch orbit turns 0.007 rad/px; the glide uses 0.005, so scale it to match.
      if (this.touchMode === 'pan') this.startGlide('pan', e.timeStamp);
      else if (this.touchMode === 'orbit') { this.startGlide('orbit', e.timeStamp); if (this.glide) { this.glide.vx *= 1.4; this.glide.vy *= 1.4; } }
      this.touchMode = 'none';
      this.gesture = null;
      delete this.dom.dataset.cameraDrag;
    }
  }

  private onUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return this.touchUp(e);
    this.pendingPan = null;
    if (!this.drag) return;
    if (this.drag === 'pan' || this.drag === 'orbit') this.startGlide(this.drag, e.timeStamp);
    this.drag = null;
    this.flySpeed = 1;
    delete this.dom.dataset.cameraDrag;
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.enabled()) return;
    e.preventDefault();
    this.anim = null;
    this.glide = null;
    const amount = THREE.MathUtils.clamp(e.deltaY, -100, 100) * 0.0015;
    if (REDUCED_MOTION.matches) return this.zoomAt(e.clientX, e.clientY, Math.exp(amount));
    this.zoomPending = { amount: this.zoomPending.amount + amount, x: e.clientX, y: e.clientY };
  };

  /** Scales the view distance by `scale`, keeping the point under (x, y) fixed on screen. */
  private zoomAt(x: number, y: number, scale: number) {
    const nextDistance = THREE.MathUtils.clamp(this.distance * scale, 1, 800);
    const s = nextDistance / this.distance;
    const rect = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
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
  }
}
