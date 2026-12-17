import { api } from './api.ts';
import { Emitter } from './emitter.ts';
import type { RouteResult } from './pathfinder.ts';
import type { Block, BlockGroup, BlockType, Floor, MapData } from './types.ts';
import { TYPE_DEFAULTS, isConnector, isPoint } from './types.ts';
import { checkWalkways, gapRects, type WalkwayCheck } from './walkways.ts';
import { unreachablePlaces } from './pathfinder.ts';
import type { PickableShape } from './blockShape.ts';
import { ringShops, type RingOptions } from './ring.ts';

export type Tool = 'hand' | 'move' | 'scale' | 'draw';
export type Mode = 'edit' | 'play';
export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
/** One block, several blocks (same floor), a group (acts like its blocks), or a floor. */
export type Selection =
  | { kind: 'block'; id: string }
  | { kind: 'blocks'; ids: string[] }
  | { kind: 'group'; id: string }
  | { kind: 'floor'; id: string }
  | null;
export type FocusTarget = { kind: 'block' | 'floor'; id: string } | { kind: 'blocks'; ids: string[] };

type Events = {
  map: { structural: boolean };
  selection: Selection;
  tool: Tool;
  mode: Mode;
  activeFloor: string | null;
  save: SaveStatus;
  route: RouteResult | null;
  history: void;
  focus: FocusTarget;
  publish: string | null;
  here: string | null;
  highlight: string | null;
  focusFloor: string | null;
  clipboard: void;
  /** The Show filter changed (block types hidden in the editor). */
  view: void;
};

/** Show filter: block types that can be hidden while editing, as one switch each. */
export const SHOW_TYPES: { key: string; label: string; types: BlockType[] }[] = [
  { key: 'walkway', label: 'Walkways', types: ['walkway'] },
  { key: 'room', label: 'Rooms', types: ['room'] },
  { key: 'obstacle', label: 'Obstacles', types: ['obstacle'] },
  { key: 'connector', label: 'Stairs & escalators', types: ['stairs', 'escalator'] },
  { key: 'kiosk', label: 'Screens', types: ['kiosk'] },
  { key: 'marker', label: 'Markers', types: ['marker'] },
];
const HIDDEN_TYPES = 'wayfinder:hidden-types';

/** What Tidy walkways did, for the toast. */
export interface TidyResult {
  /** Gap cells filled, and the walkway blocks added for them. */
  filled: number;
  added: number;
  /** Walkways cut back (or removed when nothing was left). */
  cut: number;
  /** Walkways with a drawn outline that overlap but were left alone. */
  skipped: Block[];
  /** Places on the floor that still can't be walked to. */
  unreachable: Block[];
}

/** What Ctrl C / Ctrl Shift C keep: a whole block, or only its look. Saved per browser so it works across maps. */
interface BlockClip { mapId: string; blocks: Block[]; categories: (string | null)[]; group: { name: string } | null }
interface PropsClip { mapId: string; category: string | null; props: Partial<Block>; from: string; details?: boolean }
const CLIP_BLOCK = 'wayfinder:clip-block';
const CLIP_PROPS = 'wayfinder:clip-props';
const readClip = <T,>(key: string): T | null => {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
};
/** Properties copied by "Copy properties": the look and outline, not the name, place or size. */
const PROP_KEYS = ['color', 'height', 'shape', 'radius', 'turn', 'fit', 'points', 'categoryId'] as const;
/** Added by "Copy with details": what visitors read on the card (not the name or link name). */
const DETAIL_KEYS = ['brand', 'description', 'imageId', 'logo', 'photos', 'info', 'url', 'visitor', 'notice'] as const;
const EMPTY_DETAILS: Partial<Block> = { brand: '', description: '', imageId: null, logo: null, photos: [], info: undefined, url: null, visitor: undefined, notice: undefined };

/** Drops groups that no longer hold any block. */
function pruneGroups(m: MapData) {
  if (!m.settings.groups?.length) return;
  const used = new Set(m.blocks.map((b) => b.groupId).filter(Boolean));
  m.settings.groups = m.settings.groups.filter((g) => used.has(g.id));
}

const HISTORY_LIMIT = 100;
const COALESCE_MS = 800;

export const uid = () => crypto.randomUUID();

class Store extends Emitter<Events> {
  map: MapData | null = null;
  activeFloorId: string | null = null;
  selection: Selection = null;
  tool: Tool = 'move';
  drawType: BlockType = 'room';
  /** Outline given to newly drawn blocks. */
  drawShape: PickableShape = 'rect';
  mode: Mode = 'edit';
  saveStatus: SaveStatus = 'saved';
  saveError = '';
  route: RouteResult | null = null;
  /** Visitor mode: the map can be viewed and routed, never edited or saved. */
  readOnly = false;
  /** Public id of the loaded map's visitor snapshot, if published. */
  publishId: string | null = null;
  /** Show filter (editor only, saved per browser): block types not drawn or pickable while editing. */
  hiddenTypes = new Set<BlockType>(readClip<BlockType[]>(HIDDEN_TYPES) ?? []);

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
  /** The one selected block (null when none, several, or a group is selected). */
  selectedBlock(): Block | null {
    return this.selection?.kind === 'block' ? this.block(this.selection.id) : null;
  }
  /** Every selected block: one, several, or a group's. */
  selectedIds(): string[] {
    const s = this.selection;
    if (!s) return [];
    if (s.kind === 'block') return this.block(s.id) ? [s.id] : [];
    if (s.kind === 'blocks') return s.ids.filter((id) => this.block(id));
    if (s.kind === 'group') return this.groupBlocks(s.id).map((b) => b.id);
    return [];
  }
  selectedBlocks(): Block[] {
    return this.selectedIds().map((id) => this.block(id)!).filter(Boolean);
  }
  /** Selection for a list of block ids: none, one or several. */
  selectionFor(ids: string[]): Selection {
    const live = [...new Set(ids)].filter((id) => this.block(id));
    return live.length === 0 ? null : live.length === 1 ? { kind: 'block', id: live[0] } : { kind: 'blocks', ids: live };
  }
  private selectionValid(s: Selection) {
    if (!s) return true;
    if (s.kind === 'floor') return !!this.floor(s.id);
    if (s.kind === 'group') return !!this.group(s.id) && this.groupBlocks(s.id).length > 0;
    if (s.kind === 'block') return !!this.block(s.id);
    return s.ids.some((id) => this.block(id));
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
    if (!this.selectionValid(this.selection)) this.select(this.selection?.kind === 'blocks' ? this.selectionFor(this.selection.ids) : null);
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
    const floorOf = !sel ? null
      : sel.kind === 'floor' ? sel.id
      : sel.kind === 'block' ? this.block(sel.id)?.floorId
      : sel.kind === 'group' ? this.group(sel.id)?.floorId
      : this.block(sel.ids[0])?.floorId;
    if (floorOf && floorOf !== this.activeFloorId) {
      this.selection = null; // switching floors must not drop the new selection
      this.setActiveFloor(floorOf);
    }
    if (JSON.stringify(sel) === JSON.stringify(this.selection)) return;
    this.selection = sel;
    this.emit('selection', sel);
  }

  /** Shift/Ctrl-click: adds or removes a block (a block on another floor starts a new selection). */
  toggleSelect(id: string) {
    const b = this.block(id);
    if (!b) return;
    const cur = this.selectedBlocks();
    if (cur.length && cur[0].floorId !== b.floorId) return this.select({ kind: 'block', id });
    const ids = cur.map((x) => x.id);
    this.select(this.selectionFor(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  /** Ctrl A: every block on the active floor (not those in groups hidden in the editor). */
  selectAll() {
    if (!this.activeFloorId) return;
    this.select(this.selectionFor(this.blocksOn(this.activeFloorId).filter((b) => !this.isHiddenInEditor(b)).map((b) => b.id)));
  }

  setActiveFloor(id: string | null) {
    if (id === this.activeFloorId) return;
    this.activeFloorId = id;
    const b = this.selectedBlocks()[0];
    const g = this.selection?.kind === 'group' ? this.group(this.selection.id) : null;
    if ((b && b.floorId !== id) || (g && g.floorId !== id)) {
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

  setDrawShape(shape: PickableShape) {
    this.drawShape = shape;
    this.emit('tool', this.tool);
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
  focusBlocks(ids: string[]) {
    if (ids.length === 1) this.focus('block', ids[0]);
    else if (ids.length) this.emit('focus', { kind: 'blocks', ids });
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
      ...(this.drawShape !== 'rect' && !isPoint(type) ? { shape: this.drawShape } : {}),
    };
    if (this.hiddenTypes.has(type)) {
      const key = SHOW_TYPES.find((t) => t.types.includes(type))!.key;
      this.toggleShow(key);
    }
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

  deleteBlocks(ids: string[]) {
    const set = new Set(ids);
    if (!set.size) return;
    this.update((m) => {
      const gone = m.blocks.filter((x) => set.has(x.id));
      m.blocks = m.blocks.filter((x) => !set.has(x.id));
      // A link group of one is no longer a link.
      for (const linkId of new Set(gone.map((b) => b.linkId).filter(Boolean))) {
        const rest = m.blocks.filter((x) => x.linkId === linkId);
        if (rest.length === 1) rest[0].linkId = null;
      }
      pruneGroups(m);
    });
    if (!this.selectionValid(this.selection) || this.selectedIds().length === 0) this.select(null);
    else if (this.selection?.kind === 'blocks') this.select(this.selectionFor(this.selection.ids));
  }
  deleteBlock(id: string) { this.deleteBlocks([id]); }

  /**
   * Copies blocks one cell over on their floor. Duplicating a whole group makes a new group
   * ("Food court 2"); duplicating some members keeps the copies in the same group.
   */
  duplicateBlocks(ids: string[]) {
    const src = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!src.length) return;
    const floor = this.floor(src[0].floorId)!;
    const x1 = Math.max(...src.map((b) => b.x + b.w)), y1 = Math.max(...src.map((b) => b.y + b.h));
    const dx = x1 < floor.gridW ? 1 : 0, dy = y1 < floor.gridH ? 1 : 0;
    const sel = this.selection;
    const whole = sel?.kind === 'group' ? this.group(sel.id) : null;
    const group: BlockGroup | null = whole ? { id: uid(), name: this.uniqueGroupName(whole.name), floorId: whole.floorId } : null;
    const copies: Block[] = src.map((b) => ({
      ...b, id: uid(), linkId: null, slug: null, x: b.x + dx, y: b.y + dy,
      groupId: group ? group.id : b.groupId ?? null,
    }));
    this.update((m) => {
      if (group) (m.settings.groups ??= []).push(group);
      m.blocks.push(...copies);
    });
    this.select(group ? { kind: 'group', id: group.id } : this.selectionFor(copies.map((b) => b.id)));
  }
  duplicateBlock(id: string) { this.duplicateBlocks([id]); }

  /** Moves blocks by whole cells, as one set (stops at the grid edge). */
  moveBlocks(ids: string[], dx: number, dy: number, coalesce?: string) {
    const blocks = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!blocks.length) return;
    const floor = this.floor(blocks[0].floorId)!;
    const x0 = Math.min(...blocks.map((b) => b.x)), y0 = Math.min(...blocks.map((b) => b.y));
    const x1 = Math.max(...blocks.map((b) => b.x + b.w)), y1 = Math.max(...blocks.map((b) => b.y + b.h));
    dx = Math.max(-x0, Math.min(dx, floor.gridW - x1));
    dy = Math.max(-y0, Math.min(dy, floor.gridH - y1));
    if (!dx && !dy) return;
    const set = new Set(blocks.map((b) => b.id));
    this.update((m) => m.blocks.forEach((b) => { if (set.has(b.id)) { b.x += dx; b.y += dy; } }), { coalesce });
  }

  /** Sets the same values on several blocks, as one undo step. */
  patchBlocks(ids: string[], patch: Partial<Block> | ((b: Block) => Partial<Block>), coalesce?: string) {
    const set = new Set(ids);
    this.update((m) => m.blocks.forEach((b) => set.has(b.id) && Object.assign(b, typeof patch === 'function' ? patch(b) : patch)), { coalesce });
  }

  // ── Clipboard ──────────────────────────────────────────
  /** Category of this map with the same id, else the same name (pasting from another map), else none. */
  private categoryFor(mapId: string, id: string | null | undefined, name: string | null) {
    const cats = this.map?.settings.categories ?? [];
    if (mapId === this.map?.id && id && cats.some((c) => c.id === id)) return id;
    return (name && cats.find((c) => c.name === name)?.id) || null;
  }
  private categoryName(id: string | null | undefined) {
    return this.map?.settings.categories.find((c) => c.id === id)?.name ?? null;
  }

  get hasBlockClip() { return !!readClip<BlockClip>(CLIP_BLOCK)?.blocks?.length; }
  get propsClip() { return readClip<PropsClip>(CLIP_PROPS); }

  /** Copies blocks (and, for a whole group, the group's name) to paste on any floor or map. */
  copyBlocks(ids: string[]) {
    const blocks = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!blocks.length || !this.map) return false;
    const sel = this.selection;
    const group = sel?.kind === 'group' ? this.group(sel.id) : null;
    const clip: BlockClip = {
      mapId: this.map.id, blocks,
      categories: blocks.map((b) => this.categoryName(b.categoryId)),
      group: group ? { name: group.name } : null,
    };
    localStorage.setItem(CLIP_BLOCK, JSON.stringify(clip));
    this.emit('clipboard', undefined);
    return true;
  }
  copyBlock(id: string) { return this.copyBlocks([id]); }

  /**
   * Pastes the copied blocks onto the active floor: same place, or one cell over if that place is
   * where they came from. A copied group comes back as a new group of the same name.
   */
  pasteBlocks(): Block[] {
    const clip = readClip<BlockClip>(CLIP_BLOCK);
    const floor = this.activeFloor();
    if (!clip?.blocks?.length || !floor || !this.map) return [];
    const src = clip.blocks;
    const sameSpot = src.some((s) => this.map!.blocks.some((o) => o.floorId === floor.id && o.x === s.x && o.y === s.y && o.w === s.w && o.h === s.h && o.type === s.type));
    const off = sameSpot ? 1 : 0;
    // Keep the set together: shift it as a whole so it stays on the grid.
    const x0 = Math.min(...src.map((b) => b.x)), y0 = Math.min(...src.map((b) => b.y));
    const x1 = Math.max(...src.map((b) => b.x + Math.min(b.w, floor.gridW))), y1 = Math.max(...src.map((b) => b.y + Math.min(b.h, floor.gridH)));
    const dx = Math.max(-x0, Math.min(off, floor.gridW - x1)), dy = Math.max(-y0, Math.min(off, floor.gridH - y1));
    const sameMap = clip.mapId === this.map.id;
    const group: BlockGroup | null = clip.group ? { id: uid(), name: this.uniqueGroupName(clip.group.name), floorId: floor.id } : null;
    const pasted: Block[] = src.map((s, i) => {
      const w = Math.min(s.w, floor.gridW), h = Math.min(s.h, floor.gridH);
      return {
        ...s, id: uid(), floorId: floor.id, linkId: null, slug: null, w, h,
        x: Math.max(0, Math.min(s.x + dx, floor.gridW - w)), y: Math.max(0, Math.min(s.y + dy, floor.gridH - h)),
        categoryId: this.categoryFor(clip.mapId, s.categoryId, clip.categories?.[i] ?? null),
        // Uploaded logos belong to their own map.
        imageId: sameMap ? s.imageId ?? null : null,
        groupId: group?.id ?? null,
      };
    });
    this.update((m) => {
      if (group) (m.settings.groups ??= []).push(group);
      m.blocks.push(...pasted);
    });
    this.select(group ? { kind: 'group', id: group.id } : this.selectionFor(pasted.map((b) => b.id)));
    return pasted;
  }

  /** Copies a block's look; with `withDetails`, also what visitors read about it (opening hours, photos…). */
  copyProps(id: string, withDetails = false) {
    const b = this.block(id);
    if (!b || !this.map) return false;
    const props: Partial<Block> = {};
    for (const k of PROP_KEYS) if (b[k] !== undefined) (props as Record<string, unknown>)[k] = b[k];
    // Details are copied whole, empty fields included, so pasting replaces the target's details.
    if (withDetails) for (const k of DETAIL_KEYS) (props as Record<string, unknown>)[k] = b[k] ?? EMPTY_DETAILS[k] ?? null;
    localStorage.setItem(CLIP_PROPS, JSON.stringify({
      mapId: this.map.id, category: this.categoryName(b.categoryId), props, from: b.label || b.type, ...(withDetails ? { details: true } : {}),
    } satisfies PropsClip));
    this.emit('clipboard', undefined);
    return true;
  }

  /** The copied properties that make sense for this block's type. */
  private propsFor(b: Block, clip: PropsClip): Partial<Block> {
    const p: Partial<Block> = { ...clip.props };
    const pin = b.type === 'kiosk' || b.type === 'marker';
    if (pin || b.type === 'walkway') delete p.height;
    if (pin) { delete p.shape; delete p.radius; delete p.turn; delete p.points; delete p.fit; }
    if ('categoryId' in p) {
      if (b.type === 'room' || b.type === 'marker') p.categoryId = this.categoryFor(clip.mapId, p.categoryId, clip.category);
      else delete p.categoryId;
    }
    if (p.shape !== 'custom') delete p.points;
    // JSON has no undefined: null stands for "not set" in copied details.
    for (const k of ['info', 'visitor', 'notice'] as const) if (k in p && p[k] == null) p[k] = undefined;
    // Uploaded images belong to their map; a logo from another map is left out.
    if (clip.mapId !== this.map?.id && p.imageId) delete p.imageId;
    return p;
  }

  /** Applies copied properties to blocks, as one undo step. Returns how many blocks changed. */
  pasteProps(ids: string | string[]): number {
    const clip = readClip<PropsClip>(CLIP_PROPS);
    if (!clip) return 0;
    const changes = (Array.isArray(ids) ? ids : [ids]).flatMap((id) => {
      const b = this.block(id);
      if (!b) return [];
      const p = this.propsFor(b, clip);
      const changed = (Object.keys(p) as (keyof Block)[]).some((k) => JSON.stringify(b[k]) !== JSON.stringify(p[k]));
      return changed ? [[id, p] as const] : [];
    });
    if (!changes.length) return 0;
    this.update((m) => changes.forEach(([id, p]) => Object.assign(m.blocks.find((x) => x.id === id)!, p)));
    return changes.length;
  }

  // ── Groups ─────────────────────────────────────────────
  groups(floorId?: string): BlockGroup[] {
    const all = this.map?.settings.groups ?? [];
    return floorId ? all.filter((g) => g.floorId === floorId) : all;
  }
  group(id: string | null | undefined) {
    return this.groups().find((g) => g.id === id) ?? null;
  }
  groupBlocks(id: string) {
    return this.map?.blocks.filter((b) => b.groupId === id) ?? [];
  }
  private uniqueGroupName(base: string) {
    const names = new Set(this.groups().map((g) => g.name));
    if (!names.has(base)) return base;
    let n = 2;
    while (names.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  /** Puts blocks (all on one floor) into a new group and selects it. */
  groupSelection(ids: string[], name?: string): BlockGroup | null {
    const blocks = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!blocks.length) return null;
    const floorId = blocks[0].floorId;
    const group: BlockGroup = { id: uid(), name: this.uniqueGroupName(name?.trim() || `Group ${this.groups().length + 1}`), floorId };
    const set = new Set(blocks.filter((b) => b.floorId === floorId).map((b) => b.id));
    this.update((m) => {
      (m.settings.groups ??= []).push(group);
      m.blocks.forEach((b) => set.has(b.id) && (b.groupId = group.id));
      pruneGroups(m);
    });
    this.select({ kind: 'group', id: group.id });
    return group;
  }

  /** Dissolves a group; its blocks stay, selected. */
  ungroup(id: string) {
    const ids = this.groupBlocks(id).map((b) => b.id);
    this.update((m) => {
      m.blocks.forEach((b) => b.groupId === id && (b.groupId = null));
      pruneGroups(m);
    });
    this.select(this.selectionFor(ids));
  }

  /** Removes blocks from whatever group they're in. */
  removeFromGroup(ids: string[]) {
    const set = new Set(ids);
    this.update((m) => {
      m.blocks.forEach((b) => set.has(b.id) && (b.groupId = null));
      pruneGroups(m);
    });
  }

  renameGroup(id: string, name: string) {
    const n = name.trim().slice(0, 60);
    if (!n) return;
    this.update((m) => { const g = m.settings.groups?.find((x) => x.id === id); if (g) g.name = n; }, { coalesce: `group-name:${id}`, structural: false });
  }

  setGroupHidden(id: string, hidden: boolean) {
    this.update((m) => {
      const g = m.settings.groups?.find((x) => x.id === id);
      if (g) { if (hidden) g.hidden = true; else delete g.hidden; }
    });
  }

  /** Editor: blocks in a hidden group or of a type switched off in Show are not drawn or pickable (visitors always see them). */
  isHiddenInEditor(b: Block) {
    if (this.mode !== 'edit' || this.readOnly) return false;
    return this.hiddenTypes.has(b.type) || (!!b.groupId && !!this.group(b.groupId)?.hidden);
  }

  /** Show filter: hides exactly these types (an empty list shows everything). */
  setHiddenTypes(types: Iterable<BlockType>) {
    this.hiddenTypes = new Set(types);
    localStorage.setItem(HIDDEN_TYPES, JSON.stringify([...this.hiddenTypes]));
    // Hidden blocks can't stay selected.
    const ids = this.selectedIds();
    if (ids.some((id) => this.hiddenTypes.has(this.block(id)?.type as BlockType))) {
      this.select(this.selectionFor(ids.filter((id) => !this.hiddenTypes.has(this.block(id)!.type))));
    }
    this.emit('view', undefined);
  }

  /** Turns one Show switch (see SHOW_TYPES) on or off. */
  toggleShow(key: string) {
    const types = SHOW_TYPES.find((t) => t.key === key)?.types ?? [];
    const next = new Set(this.hiddenTypes);
    const hidden = types.every((t) => next.has(t));
    types.forEach((t) => (hidden ? next.delete(t) : next.add(t)));
    this.setHiddenTypes(next);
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

  /** Gaps and overlaps on a floor (see walkways.ts). */
  walkwayCheck(floorId: string): WalkwayCheck | null {
    const floor = this.floor(floorId);
    return floor ? checkWalkways(floor, this.blocksOn(floorId)) : null;
  }

  /**
   * Tidy walkways, one undo step: fills bare floor with walkway and cuts walkway back where a room,
   * obstacle, stairs or escalator covers it. Cut pieces keep everything of the original (name, details…).
   */
  tidyWalkways(floorId: string): TidyResult | null {
    const check = this.walkwayCheck(floorId);
    if (!check) return null;
    const rects = gapRects(check);
    const skipped = check.skipped.map((id) => this.block(id)!);
    if (rects.length || check.cuts.length) {
      this.update((m) => {
        for (const r of rects) {
          m.blocks.push({ id: uid(), floorId, type: 'walkway', ...r, ...TYPE_DEFAULTS.walkway, label: '', linkId: null, direction: 'both' });
        }
        for (const cut of check.cuts) {
          const i = m.blocks.findIndex((b) => b.id === cut.id);
          const src = m.blocks[i];
          // The first piece keeps the block (its id and link name); the rest are copies.
          const pieces = cut.keep.map((r, k) => (k === 0 ? Object.assign(src, r) : { ...structuredClone(src), ...r, id: uid(), slug: null }));
          m.blocks.splice(i, 1, ...pieces);
        }
        pruneGroups(m);
      });
      if (!this.selectionValid(this.selection)) this.select(null);
      else if (this.selection?.kind === 'blocks') this.select(this.selectionFor(this.selection.ids));
    }
    return {
      filled: check.gaps, added: rects.length, cut: check.cuts.length, skipped,
      unreachable: this.map ? unreachablePlaces(this.map, floorId) : [],
    };
  }

  /** Covers every free cell of the floor's shape with walkway, nothing else. Returns how many blocks were added. */
  fillFloorWithWalkway(floorId: string): number {
    const check = this.walkwayCheck(floorId);
    const rects = check ? gapRects(check) : [];
    if (!rects.length) return 0;
    this.update((m) => {
      for (const r of rects) m.blocks.push({ id: uid(), floorId, type: 'walkway', ...r, ...TYPE_DEFAULTS.walkway, label: '', linkId: null, direction: 'both' });
    });
    return rects.length;
  }

  /**
   * Shop ring layout: curved shops along the floor's outline (see ring.ts), as one undoable step.
   * Returns how many shops were added.
   */
  addShopRing(floorId: string, opts: RingOptions, height = 4): number {
    const floor = this.floor(floorId);
    if (!floor) return 0;
    const shops = ringShops(floor, this.blocksOn(floorId), opts);
    if (!shops.length) return 0;
    const palette = ['#6c8ebf', '#9a7fbf', '#bf6c7a', '#c98b6b', '#d1a54a', '#8fae6f', '#5fa8a0', '#7f9cb3'];
    let n = this.map!.blocks.filter((b) => b.type === 'room').length;
    this.update((m) => {
      shops.forEach((s, i) => m.blocks.push({
        id: uid(), floorId, type: 'room', x: s.x, y: s.y, w: s.w, h: s.h, height,
        color: palette[i % palette.length], label: `Shop ${++n}`, linkId: null, direction: 'both',
        shape: 'custom', points: s.points,
      }));
    });
    return shops.length;
  }

  patchFloor(id: string, patch: Partial<Floor>, coalesce?: string) {
    this.update((m) => Object.assign(m.floors.find((f) => f.id === id)!, patch), { coalesce });
  }
}

export const store = new Store();
