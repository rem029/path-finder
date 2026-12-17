import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { RouteResult } from '../core/pathfinder.ts';

/** Turns floor-local (x, y) cells + height above floor into world coordinates. */
export type ToWorld = (floorId: string, x: number, y: number, h?: number) => THREE.Vector3;

const ROUTE_COLOR = 0xffb02e;
const LIFT = 0.35;
const MARKER_SPEED = 9; // metres per second

/** Draws the found route: a glowing dashed line, start/end pins and a walker dot. */
export class RouteView {
  readonly group = new THREE.Group();
  private dash: LineMaterial;
  private under: LineMaterial;
  private ghost: LineMaterial;
  private curve: THREE.Vector3[] = [];
  private lengths: number[] = [];
  private total = 0;
  private t = 0;
  private walker: THREE.Mesh;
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
    this.walker = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    this.walker.renderOrder = 22;
    this.startPin = pin(0x3fbf7f);
    this.endPin = pin(ROUTE_COLOR);
    this.group.add(this.walker, this.startPin, this.endPin);
    this.group.visible = false;
  }

  /** Route colour from the map's theme. */
  setColor(color: string) {
    this.dash.color.set(color);
    this.ghost.color.set(color);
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
    this.t = 0;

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
    this.group.visible = true;
  }

  box() {
    return new THREE.Box3().setFromPoints(this.curve);
  }

  update(dt: number, time: number) {
    if (!this.group.visible || !this.total) return;
    this.dash.dashOffset -= dt * 2.2;
    this.t = (this.t + dt * MARKER_SPEED) % (this.total + 6);
    const d = Math.min(this.t, this.total);
    let i = 1;
    while (i < this.lengths.length - 1 && this.lengths[i] < d) i++;
    const seg = this.lengths[i] - this.lengths[i - 1] || 1;
    this.walker.position.lerpVectors(this.curve[i - 1], this.curve[i], (d - this.lengths[i - 1]) / seg);
    this.endPin.children[0].position.y = 1.6 + Math.sin(time * 3) * 0.18;
  }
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
