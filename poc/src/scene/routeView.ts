import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { RouteResult } from '../core/pathfinder.ts';

/** Turns floor-local (x, y) cells + height above floor into world coordinates. */
export type ToWorld = (floorId: string, x: number, y: number, h?: number) => THREE.Vector3;

const ROUTE_COLOR = 0xffb02e;
const LIFT = 0.35;
const WALK_SPEED = 4; // metres per second
const WAIT_SECONDS = 1.5;
const BOB_AMP = 0.04;
const SWAY_AMP = 0.06;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Draws the found route: a glowing dashed line, start/end pins and a walking person. */
export class RouteView {
  readonly group = new THREE.Group();
  private dash: LineMaterial;
  private under: LineMaterial;
  private ghost: LineMaterial;
  private curve: THREE.Vector3[] = [];
  private lengths: number[] = [];
  private total = 0;
  private t = 0;
  private heading = 0;
  private targetHeading = 0;
  private walker = new THREE.Group();
  private figure = new THREE.Group();
  private walkerMat: THREE.MeshBasicMaterial;
  private startPin: THREE.Group;
  private endPin: THREE.Group;
  private lines: Line2[] = [];
  private toWorld: ToWorld;

  constructor(toWorld: ToWorld) {
    this.toWorld = toWorld;
    this.dash = new LineMaterial({ color: ROUTE_COLOR, linewidth: 5, dashed: true, dashSize: 0.9, gapSize: 0.45, transparent: true });
    this.under = new LineMaterial({ color: 0x1b1408, linewidth: 9, transparent: true, opacity: 0.6 });
    // Faint copy drawn through geometry, so hidden parts of the route are still hinted.
    this.ghost = new LineMaterial({ color: ROUTE_COLOR, linewidth: 3, depthTest: false, transparent: true, opacity: 0.22 });
    this.walkerMat = new THREE.MeshBasicMaterial({ color: ROUTE_COLOR });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.55, 8, 16), this.walkerMat);
    body.position.y = 0.495; // feet at y = 0 (capsule height = 0.55 + 2 * 0.22 = 0.99)
    body.renderOrder = 22;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), this.walkerMat);
    head.position.y = 1.14; // top of head at ~1.34 m
    head.renderOrder = 22;
    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.08, 0.08),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    visor.position.set(0, 1.16, 0.17); // +Z is forward for Math.atan2(dx, dz)
    visor.renderOrder = 22;
    this.figure.position.y = -LIFT;
    this.figure.add(body, head, visor);
    this.walker.add(this.figure);
    this.startPin = pin(0x3fbf7f);
    this.endPin = pin(ROUTE_COLOR);
    this.group.add(this.walker, this.startPin, this.endPin);
    this.group.visible = false;
  }

  /** Route colour from the map's theme. */
  setColor(color: string) {
    this.dash.color.set(color);
    this.ghost.color.set(color);
    this.walkerMat.color.set(color);
    this.endPin.children.forEach((m) => ((m as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(color));
  }

  setResolution(w: number, h: number) {
    this.dash.resolution.set(w, h);
    this.under.resolution.set(w, h);
    this.ghost.resolution.set(w, h);
  }

  show(route: RouteResult | null) {
    this.lines.forEach((l) => { l.geometry.dispose(); l.removeFromParent(); });
    this.lines = [];
    if (!route?.found || route.points.length < 2) {
      this.group.visible = false;
      return;
    }
    this.curve = route.points.map((p) => this.toWorld(p.floorId, p.x, p.y, LIFT));
    this.lengths = [0];
    for (let i = 1; i < this.curve.length; i++) this.lengths.push(this.lengths[i - 1] + this.curve[i].distanceTo(this.curve[i - 1]));
    this.total = this.lengths[this.lengths.length - 1];
    this.resetWalker();

    const geo = new LineGeometry().setPositions(this.curve.flatMap((v) => v.toArray()));
    const under = new Line2(geo, this.under);
    const dash = new Line2(geo, this.dash);
    dash.computeLineDistances();
    const ghost = new Line2(geo, this.ghost);
    ghost.renderOrder = 19;
    under.renderOrder = 20;
    dash.renderOrder = 21;
    this.group.add(ghost, under, dash);
    this.lines = [ghost, under, dash];

    this.startPin.position.copy(this.curve[0]).setY(this.curve[0].y - LIFT);
    this.endPin.position.copy(this.curve[this.curve.length - 1]).setY(this.curve[this.curve.length - 1].y - LIFT);
    this.endPin.children[0].position.y = 1.6;
    this.group.visible = true;
  }

  box() {
    return new THREE.Box3().setFromPoints(this.curve);
  }

  update(dt: number, time: number) {
    if (!this.group.visible || !this.total) return;
    this.dash.dashOffset -= dt * 2.2;
    if (REDUCED_MOTION.matches) {
      this.resetWalker();
      this.endPin.children[0].position.y = 1.6;
      return;
    }

    const prevT = this.t;
    this.t = (this.t + dt * WALK_SPEED) % (this.total + WAIT_SECONDS * WALK_SPEED);
    const waiting = this.t >= this.total;
    const d = Math.min(this.t, this.total);
    let i = 1;
    while (i < this.lengths.length - 1 && this.lengths[i] < d) i++;
    const a = this.curve[i - 1];
    const b = this.curve[i];
    const seg = this.lengths[i] - this.lengths[i - 1] || 1;
    this.walker.position.lerpVectors(a, b, (d - this.lengths[i - 1]) / seg);

    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const horiz = Math.hypot(dx, dz);
    if (this.t < prevT) {
      this.targetHeading = horiz >= 0.01 ? Math.atan2(dx, dz) : initialHeading(this.curve);
      this.heading = this.targetHeading;
    } else {
      if (horiz >= 0.01) this.targetHeading = Math.atan2(dx, dz);
      const turn = 1 - Math.exp(-dt * 12);
      this.heading += shortestAngle(this.heading, this.targetHeading) * turn;
    }
    this.walker.rotation.y = this.heading;

    const flat = horiz >= 0.01 && Math.abs(b.y - a.y) < horiz;
    if (!waiting && flat) {
      const phase = (this.t / WALK_SPEED) * Math.PI * 2;
      this.figure.position.y = -LIFT + Math.abs(Math.sin(phase)) * BOB_AMP;
      this.figure.rotation.z = Math.sin(phase) * SWAY_AMP;
    } else {
      this.figure.position.y = -LIFT;
      this.figure.rotation.z = 0;
    }

    this.endPin.children[0].position.y = 1.6 + Math.sin(time * 3) * 0.18;
  }

  private resetWalker() {
    this.t = 0;
    this.heading = initialHeading(this.curve);
    this.targetHeading = this.heading;
    this.walker.position.copy(this.curve[0]);
    this.walker.rotation.y = this.heading;
    this.figure.position.y = -LIFT;
    this.figure.rotation.z = 0;
  }
}

function initialHeading(curve: THREE.Vector3[]) {
  for (let i = 1; i < curve.length; i++) {
    const dx = curve[i].x - curve[i - 1].x;
    const dz = curve[i].z - curve[i - 1].z;
    if (Math.hypot(dx, dz) >= 0.01) return Math.atan2(dx, dz);
  }
  return 0;
}

function shortestAngle(from: number, to: number) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function pin(color: number) {
  const g = new THREE.Group();
  const head = new THREE.Mesh(
    new THREE.ConeGeometry(0.45, 1, 20).rotateX(Math.PI),
    new THREE.MeshBasicMaterial({ color, depthTest: false }),
  );
  head.position.y = 1.6;
  head.renderOrder = 23;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 0.8, 32).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7, depthTest: false, side: THREE.DoubleSide }),
  );
  ring.position.y = 0.05;
  ring.renderOrder = 23;
  g.add(head, ring);
  return g;
}
