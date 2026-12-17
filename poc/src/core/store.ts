import { api } from './api.ts';
import { Emitter } from './emitter.ts';
import type { RouteResult } from './pathfinder.ts';
import type { Block, BlockType, Floor, MapData } from './types.ts';
import { TYPE_DEFAULTS, isConnector } from './types.ts';
import { cellTouchesFloor } from './shape.ts';
import { maskToRects } from './rects.ts';

export type Tool = 'hand' | 'move' | 'scale' | 'draw';
export type Mode = 'edit' | 'play';
export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
export type Selection = { kind: 'block' | 'floor'; id: string } | null;

type Events = {
  map: { structural: boolean };
  selection: Selection;
  tool: Tool;
  mode: Mode;
  activeFloor: string | null;
  save: SaveStatus;
  route: RouteResult | null;
  history: void;
  focus: { kind: 'block' | 'floor'; id: string };
  publish: string | null;
  here: string | null;
  highlight: string | null;
  focusFloor: string | null;
};

const HISTORY_LIMIT = 100;
const COALESCE_MS = 800;

export const uid = () => crypto.randomUUID();

class Store extends Emitter<Events> {
  map: MapData | null = null;
  activeFloorId: string | null = null;
  selection: Selection = null;
  tool: Tool = 'move';
  drawType: BlockType = 'room';
  mode: Mode = 'edit';
  saveStatus: SaveStatus = 'saved';
  saveError = '';
  route: RouteResult | null = null;
  /** Visitor mode: the map can be viewed and routed, never edited or saved. */
  readOnly = false;
  /** Public id of the loaded map's visitor snapshot, if published. */
  publishId: string | null = null;

  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private lastCoalesce: { key: string; at: number } | null = null;
  private saveTimer: number | undefined;

  // ── Loading ──────────────────────────────────────────────
  load(map: MapData) {
    this.map = map;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;
    this.route = null;
    const floors = this.sortedFloors();
    this.activeFloorId = floors.length ? floors[floors.length - 1].id : null;
    this.saveStatus = 'saved';
    this.emit('map', { structural: true });
    this.emit('activeFloor', this.activeFloorId);
    this.emit('selection', null);
    this.emit('history', undefined);
    this.emit('save', 'saved');
    this.emit('route', null);
  }

  // ── Queries ──────────────────────────────────────────────
  /** Floors ordered bottom → top. */
  sortedFloors(): Floor[] {
    return [...(this.map?.floors ?? [])].sort((a, b) => a.level - b.level);
  }
  floor(id: string | null) {
    return this.map?.floors.find((f) => f.id === id) ?? null;
  }
  block(id: string | null) {
    return this.map?.blocks.find((b) => b.id === id) ?? null;
  }
  blocksOn(floorId: string) {
    return this.map?.blocks.filter((b) => b.floorId === floorId) ?? [];
  }
  activeFloor() {
    return this.floor(this.activeFloorId);
  }
  selectedBlock(): Block | null {
    return this.selection?.kind === 'block' ? this.block(this.selection.id) : null;
  }
  linkedBlocks(block: Block): Block[] {
    if (!block.linkId || !this.map) return [];
    return this.map.blocks.filter((b) => b.linkId === block.linkId && b.id !== block.id);
  }
  floorElevation(floor: Floor) {
    return floor.level * (this.map?.settings.floorHeight ?? 4);
  }

  // ── Mutations with history ───────────────────────────────
  /**
   * Mutates the map. Every call is one undo step, except calls sharing a
   * coalesce key within a short window (e.g. typing in a text field).
   */
  update(fn: (map: MapData) => void, opts: { coalesce?: string; structural?: boolean } = {}) {
    if (!this.map) return;
    if (this.readOnly) {
      fn(this.map);
      this.emit('map', { structural: true });
      return;
    }
    const now = performance.now();
    const coalesce =
      opts.coalesce && this.lastCoalesce?.key === opts.coalesce && now - this.lastCoalesce.at < COALESCE_MS;
    if (!coalesce) {
      this.undoStack.push(JSON.stringify(this.map));
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.redoStack = [];
    }
    this.lastCoalesce = opts.coalesce ? { key: opts.coalesce, at: now } : null;
    fn(this.map);
    this.afterChange(opts.structural ?? true);
  }

  undo() {
    this.swapHistory(this.undoStack, this.redoStack);
  }
  redo() {
    this.swapHistory(this.redoStack, this.undoStack);
  }
  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }

  private swapHistory(from: string[], to: string[]) {
    if (!this.map || !from.length) return;
    to.push(JSON.stringify(this.map));
    this.map = JSON.parse(from.pop()!);
    this.lastCoalesce = null;
    if (this.selection && !(this.selection.kind === 'block' ? this.block(this.selection.id) : this.floor(this.selection.id))) {
      this.select(null);
    }
    if (!this.floor(this.activeFloorId)) this.setActiveFloor(this.sortedFloors()[0]?.id ?? null);
    this.afterChange(true);
  }

  private afterChange(structural: boolean) {
    this.emit('map', { structural });
    this.emit('history', undefined);
    this.setSaveStatus('dirty');
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.save(), 700);
  }

  async save() {
    if (!this.map || this.readOnly) return;
    clearTimeout(this.saveTimer);
    const snapshot = JSON.stringify(this.map);
    this.setSaveStatus('saving');
    try {
      await api.saveMap(JSON.parse(snapshot));
      // Edits made while saving leave the map dirty and trigger another save.
      if (JSON.stringify(this.map) === snapshot) this.setSaveStatus('saved');
      else this.saveTimer = window.setTimeout(() => this.save(), 300);
    } catch (err) {
      this.saveError = (err as Error).message;
      this.setSaveStatus('error');
    }
  }

  private setSaveStatus(s: SaveStatus) {
    if (this.saveStatus === s) return;
    this.saveStatus = s;
    this.emit('save', s);
  }

  // ── Editor state ─────────────────────────────────────────
  select(sel: Selection) {
    if (sel?.kind === 'block') {
      const b = this.block(sel.id);
      if (b && b.floorId !== this.activeFloorId) this.setActiveFloor(b.floorId);
    }
    if (sel?.kind === 'floor' && sel.id !== this.activeFloorId) this.setActiveFloor(sel.id);
    if (sel?.kind === this.selection?.kind && sel?.id === this.selection?.id) return;
    this.selection = sel;
    this.emit('selection', sel);
  }

  setActiveFloor(id: string | null) {
    if (id === this.activeFloorId) return;
    this.activeFloorId = id;
    const b = this.selectedBlock();
    if (b && b.floorId !== id) {
      this.selection = null;
      this.emit('selection', null);
    }
    this.emit('activeFloor', id);
  }

  stepFloor(dir: 1 | -1) {
    const floors = this.sortedFloors();
    const i = floors.findIndex((f) => f.id === this.activeFloorId);
    const next = floors[i + dir];
    if (next) this.select({ kind: 'floor', id: next.id });
  }

  setTool(tool: Tool, drawType?: BlockType) {
    if (drawType) this.drawType = drawType;
    this.tool = tool;
    this.emit('tool', tool);
  }

  setMode(mode: Mode) {
    if (mode === this.mode || (this.readOnly && mode === 'edit')) return;
    this.mode = mode;
    if (mode === 'play') this.select(null);
    else this.setRoute(null);
    this.setFocusFloor(null);
    this.emit('mode', mode);
  }

  /** Play mode: a floor the viewer picked in the floor list; the other visible floors fade back. */
  focusFloorId: string | null = null;
  setFocusFloor(id: string | null) {
    if (id === this.focusFloorId) return;
    this.focusFloorId = id;
    this.emit('focusFloor', id);
  }

  /** Play mode: the place being looked at (info card open, or the destination), outlined in the scene. */
  highlightId: string | null = null;
  setHighlight(id: string | null) {
    if (id === this.highlightId) return;
    this.highlightId = id;
    this.emit('highlight', id);
  }

  /** Play mode: the block the visitor starts from ("you are here"), if any. */
  hereId: string | null = null;
  setHere(id: string | null) {
    if (id === this.hereId) return;
    this.hereId = id;
    this.emit("here", id);
  }

  setRoute(route: RouteResult | null) {
    this.route = route;
    // A new route is seen whole: no floor stays faded.
    if (route) this.setFocusFloor(null);
    this.emit('route', route);
  }

  setPublishId(id: string | null) {
    if (id === this.publishId) return;
    this.publishId = id;
    this.emit('publish', id);
  }

  focus(kind: 'block' | 'floor', id: string) {
    this.emit('focus', { kind, id });
  }

  // ── Domain actions ───────────────────────────────────────
  addBlock(type: BlockType, floorId: string, x: number, y: number, w: number, h: number): Block {
    const d = TYPE_DEFAULTS[type];
    const count = this.map!.blocks.filter((b) => b.type === type).length + 1;
    const block: Block = {
      id: uid(), floorId, type, x, y, w, h,
      height: d.height, color: d.color,
      label: type === 'walkway' ? '' : `${d.label} ${count}`,
      linkId: null, direction: 'both',
    };
    this.update((m) => m.blocks.push(block));
    this.select({ kind: 'block', id: block.id });
    return block;
  }

  patchBlock(id: string, patch: Partial<Block>, coalesce?: string) {
    this.update((m) => {
      const b = m.blocks.find((x) => x.id === id);
      if (!b) return;
      Object.assign(b, patch);
      // Connector direction applies to the whole linked group.
      if (patch.direction && b.linkId) {
        m.blocks.forEach((o) => o.linkId === b.linkId && (o.direction = patch.direction!));
      }
      if (patch.type && !isConnector(patch.type)) b.linkId = null;
    }, { coalesce });
  }

  deleteBlock(id: string) {
    this.update((m) => {
      const b = m.blocks.find((x) => x.id === id);
      m.blocks = m.blocks.filter((x) => x.id !== id);
      // A link group of one is no longer a link.
      if (b?.linkId) {
        const rest = m.blocks.filter((x) => x.linkId === b.linkId);
        if (rest.length === 1) rest[0].linkId = null;
      }
    });
    if (this.selection?.id === id) this.select(null);
  }

  duplicateBlock(id: string) {
    const src = this.block(id);
    if (!src) return;
    const floor = this.floor(src.floorId)!;
    const copy: Block = {
      ...src, id: uid(), linkId: null, slug: null,
      x: Math.min(src.x + 1, floor.gridW - src.w), y: Math.min(src.y + 1, floor.gridH - src.h),
    };
    this.update((m) => m.blocks.push(copy));
    this.select({ kind: 'block', id: copy.id });
  }

  /** Creates a copy of a connector on the floor above/below and links the two. */
  addLinkedConnector(id: string, dir: 1 | -1) {
    const src = this.block(id);
    if (!src) return;
    const floors = this.sortedFloors();
    const target = floors[floors.findIndex((f) => f.id === src.floorId) + dir];
    if (!target) return;
    const linkId = src.linkId ?? uid();
    const copy: Block = {
      ...src, id: uid(), floorId: target.id, linkId,
      x: Math.min(src.x, target.gridW - src.w), y: Math.min(src.y, target.gridH - src.h),
    };
    this.update((m) => {
      m.blocks.find((b) => b.id === id)!.linkId = linkId;
      m.blocks.push(copy);
    });
  }

  linkConnectors(a: string, b: string) {
    const A = this.block(a);
    const B = this.block(b);
    if (!A || !B) return;
    const linkId = A.linkId ?? B.linkId ?? uid();
    const oldB = B.linkId;
    this.update((m) => {
      m.blocks.forEach((x) => {
        if (x.id === a || x.id === b || (oldB && x.linkId === oldB)) {
          x.linkId = linkId;
          x.direction = A.direction;
        }
      });
    });
  }

  unlink(id: string) {
    const b = this.block(id);
    if (!b?.linkId) return;
    const link = b.linkId;
    this.update((m) => {
      m.blocks.find((x) => x.id === id)!.linkId = null;
      const rest = m.blocks.filter((x) => x.linkId === link);
      if (rest.length === 1) rest[0].linkId = null;
    });
  }

  addFloor() {
    const floors = this.sortedFloors();
    const top = floors[floors.length - 1];
    const level = top ? top.level + 1 : 0;
    const floor: Floor = {
      id: uid(), name: level === 0 ? 'Ground floor' : `Floor ${level + 1}`, level,
      gridW: top?.gridW ?? 40, gridH: top?.gridH ?? 28, visible: true,
    };
    this.update((m) => m.floors.push(floor));
    this.select({ kind: 'floor', id: floor.id });
  }

  /** Copies a floor and all its blocks to a new floor on top of the building. */
  duplicateFloor(id: string) {
    const src = this.floor(id);
    if (!src) return;
    const floors = this.sortedFloors();
    const level = floors[floors.length - 1].level + 1;
    const floor: Floor = { ...src, id: uid(), name: `${src.name} copy`, level };
    const blocks = this.blocksOn(id).map((b) => ({ ...b, id: uid(), floorId: floor.id, linkId: null, slug: null }));
    this.update((m) => {
      m.floors.push(floor);
      m.blocks.push(...blocks);
    });
    this.select({ kind: 'floor', id: floor.id });
  }

  deleteFloor(id: string) {
    if ((this.map?.floors.length ?? 0) <= 1) return;
    this.update((m) => {
      const removed = new Set(m.blocks.filter((b) => b.floorId === id).map((b) => b.linkId).filter(Boolean));
      m.floors = m.floors.filter((f) => f.id !== id);
      m.blocks = m.blocks.filter((b) => b.floorId !== id);
      removed.forEach((link) => {
        const rest = m.blocks.filter((b) => b.linkId === link);
        if (rest.length === 1) rest[0].linkId = null;
      });
    });
    this.select(null);
    if (this.activeFloorId === id) this.setActiveFloor(this.sortedFloors()[0]?.id ?? null);
  }

  /** Covers every free cell of the floor's shape with walkway (trimmed smoothly at the edge). Returns how many blocks were added. */
  fillFloorWithWalkway(floorId: string): number {
    const floor = this.floor(floorId);
    if (!floor) return 0;
    const used = Array.from({ length: floor.gridH }, () => Array<boolean>(floor.gridW).fill(false));
    for (const b of this.blocksOn(floorId)) {
      for (let y = Math.max(0, b.y); y < Math.min(floor.gridH, b.y + b.h); y++)
        for (let x = Math.max(0, b.x); x < Math.min(floor.gridW, b.x + b.w); x++) used[y][x] = true;
    }
    const mask = used.map((row, y) => row.map((u, x) => !u && cellTouchesFloor(floor, x, y)));
    const rects = maskToRects(mask);
    if (!rects.length) return 0;
    this.update((m) => {
      for (const r of rects) {
        m.blocks.push({ id: uid(), floorId, type: 'walkway', ...r, ...TYPE_DEFAULTS.walkway, label: 'Floor walkway', linkId: null, direction: 'both' });
      }
    });
    return rects.length;
  }

  patchFloor(id: string, patch: Partial<Floor>, coalesce?: string) {
    this.update((m) => Object.assign(m.floors.find((f) => f.id === id)!, patch), { coalesce });
  }
}

export const store = new Store();
