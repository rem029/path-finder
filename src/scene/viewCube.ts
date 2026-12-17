import * as THREE from 'three';
import type { CameraController } from './cameraController.ts';

const FACES = [
  { label: 'RIGHT', normal: new THREE.Vector3(1, 0, 0) },
  { label: 'LEFT', normal: new THREE.Vector3(-1, 0, 0) },
  { label: 'TOP', normal: new THREE.Vector3(0, 1, 0) },
  { label: 'BOTTOM', normal: new THREE.Vector3(0, -1, 0) },
  { label: 'FRONT', normal: new THREE.Vector3(0, 0, 1) },
  { label: 'BACK', normal: new THREE.Vector3(0, 0, -1) },
];

function faceTexture(label: string, hover: boolean) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = hover ? '#3a6fd8' : '#3b3e45';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#5b5f69';
  g.lineWidth = 6;
  g.strokeRect(3, 3, 122, 122);
  g.fillStyle = hover ? '#ffffff' : '#d4d7dd';
  g.font = '600 22px Inter, system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, 64, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Orientation gizmo in the corner of the scene view. Click a face to snap the camera. */
export class ViewCube {
  readonly el: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 20);
  private cube: THREE.Mesh;
  private materials: THREE.MeshBasicMaterial[];
  private textures: { normal: THREE.Texture; hover: THREE.Texture }[];
  private hovered = -1;
  private ray = new THREE.Raycaster();
  private projBtn: HTMLButtonElement;
  /** Frames the whole building. */
  onFrame: () => void = () => {};
  onLabels: () => void = () => {};
  readonly labelsBtn = document.createElement('button');
  private cam: CameraController;

  constructor(cam: CameraController) {
    this.cam = cam;
    this.el = document.createElement('div');
    this.el.className = 'view-cube';
    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(96, 96);
    this.el.appendChild(this.renderer.domElement);

    this.textures = FACES.map((f) => ({ normal: faceTexture(f.label, false), hover: faceTexture(f.label, true) }));
    this.materials = this.textures.map((t) => new THREE.MeshBasicMaterial({ map: t.normal }));
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.7, 1.7), this.materials);
    this.scene.add(this.cube);

    this.projBtn = document.createElement('button');
    this.projBtn.className = 'view-cube__proj';
    this.projBtn.title = 'Toggle perspective / orthographic';
    this.projBtn.addEventListener('click', () => {
      cam.setOrtho(!cam.isOrtho);
      this.syncLabel();
    });
    const frameBtn = document.createElement('button');
    frameBtn.className = 'view-cube__proj';
    frameBtn.textContent = 'Fit';
    frameBtn.title = 'Show the whole building (Shift+F)';
    frameBtn.addEventListener('click', () => this.onFrame());
    const row = document.createElement('div');
    row.className = 'view-cube__row';
    this.labelsBtn.className = 'view-cube__proj';
    this.labelsBtn.textContent = 'Labels';
    this.labelsBtn.addEventListener('click', () => this.onLabels());
    row.append(this.projBtn, frameBtn, this.labelsBtn);
    this.el.appendChild(row);
    this.syncLabel();

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointermove', (e) => this.setHover(this.pick(e)));
    canvas.addEventListener('pointerleave', () => this.setHover(-1));
    canvas.addEventListener('click', (e) => {
      const i = this.pick(e);
      if (i >= 0) cam.snapToAxis(FACES[i].normal);
    });
  }

  syncLabel() {
    this.projBtn.textContent = this.cam.isOrtho ? 'Ortho' : 'Persp';
  }

  private pick(e: PointerEvent | MouseEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObject(this.cube)[0];
    return hit?.face ? hit.face.materialIndex : -1;
  }

  private setHover(i: number) {
    if (i === this.hovered) return;
    if (this.hovered >= 0) this.materials[this.hovered].map = this.textures[this.hovered].normal;
    if (i >= 0) this.materials[i].map = this.textures[i].hover;
    this.hovered = i;
    this.renderer.domElement.style.cursor = i >= 0 ? 'pointer' : 'default';
  }

  render() {
    const fwd = this.cam.forward();
    this.camera.position.copy(fwd).multiplyScalar(-5);
    this.camera.quaternion.copy(this.cam.persp.quaternion);
    this.renderer.render(this.scene, this.camera);
  }
}
