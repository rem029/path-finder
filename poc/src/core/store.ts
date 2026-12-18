import { api } from './api.ts';
import { Emitter } from './emitter.ts';
import { DEFAULT_EDITOR_SETTINGS, getSettings, setSettings } from './settings.ts';
import type { RouteResult } from './pathfinder.ts';
import type { Block, BlockGroup, BlockType, Building, Floor, MapData } from './types.ts';
import { TYPE_DEFAULTS, isConnector, isPoint } from './types.ts';
import { blockSiteRect, buildingCentre, buildingOf, floorCoversSitePoint, floorElevation as calcFloorElevation, floorPlacement, floorsIn as containerFloors, floorTitle as formatFloorTitle, floorWorldRect, fromSite, placeAroundCentre } from './buildings.ts';
import { applyTidyPlan, checkWalkways, gapWalkways, planTidyFloor, type WalkwayCheck } from './walkways.ts';
import { unreachablePlaces } from './pathfinder.ts';
import { blockCellBounds, blockRotation, normalizeRotation, type PickableShape } from './blockShape.ts';
import { ringShops, type RingOptions } from './ring.ts';
import { doorwayOnWall } from './walls.ts';
import { mergeBlocks, type MergeResult } from './merge.ts';

export type Tool = 'hand' | 'move' | 'scale' | 'rotate' | 'draw' | 'place';
export type DrawPreset = 'walledRoom' | null;
export type PlaceMode = 'draw' | 'drag';
export const PLACE_SCALES = [0.5, 0.75, 1, 1.5, 2, 3] as const;
export type Mode = 'edit' | 'play';
export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';
/** One block, several blocks (same floor), a group (acts like its blocks), a floor, or a building. */
export type Selection =
  | { kind: 'block'; id: string }
  | { kind: 'blocks'; ids: string[] }
  | { kind: 'group'; id: string }
  | { kind: 'floor'; id: string }
  | { kind: 'building'; id: string }
  | null;
export type FocusTarget = { kind: 'block' | 'floor' | 'building'; id: string } | { kind: 'blocks'; ids: string[] };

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
  /** "Select several" mode changed (editor UI state). */
  multiSelect: boolean;
};

/** Show filter: block types that can be hidden while editing, as one switch each. */
export const SHOW_TYPES: { key: string; label: string; types: BlockType[] }[] = [
  { key: 'walkway', label: 'Walkways', types: ['walkway'] },
  { key: 'room', label: 'Rooms', types: ['room'] },
  { key: 'obstacle', label: 'Obstacles', types: ['obstacle'] },
  { key: 'wall', label: 'Walls', types: ['wall'] },
  { key: 'connector', label: 'Stairs, lifts & doors', types: ['stairs', 'escalator', 'elevator', 'doorway'] },
  { key: 'kiosk', label: 'Screens', types: ['kiosk'] },
  { key: 'marker', label: 'Markers', types: ['marker'] },
];
const HIDDEN_TYPES = 'wayfinder:hidden-types';
const isVisitorPath = () => typeof location !== 'undefined' && /^\/v\/[A-Za-z0-9-]+(?:\/[^/]+)?\/?$/.test(location.pathname);

/** What Tidy walkways did, for the toast. */
export interface TidyResult {
  /** Gap cells filled, and the walkway blocks produced for plain walkways. */
  filled: number;
  added: number;
  /** Walkways cut back (or removed when nothing was left). */
  cut: number;
  /** Number of traced walkways plain walkways were merged into (0 when not merged). */
  merged: number;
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
const PROP_KEYS = ['color', 'height', 'shape', 'radius', 'turn', 'fit', 'points', 'holes', 'categoryId'] as const;
/** Added by "Copy with details": what visitors read on the card (not the name or link name). */
const DETAIL_KEYS = ['brand', 'description', 'imageId', 'logo', 'photos', 'info', 'url', 'visitor', 'notice'] as const;
const EMPTY_DETAILS: Partial<Block> = { brand: '', description: '', imageId: null, logo: null, photos: [], info: undefined, url: null, visitor: undefined, notice: undefined };

/** Groups from the outermost down to `id` (empty when unknown; stops if parents loop). */
function groupPathIn(groups: BlockGroup[], id: string | null | undefined): BlockGroup[] {
  const path: BlockGroup[] = [];
  for (let g = groups.find((x) => x.id === id); g && !path.includes(g); g = groups.find((x) => x.id === g!.parentId)) path.unshift(g);
  return path;
}

/** Ids of the group and of every group below it, at any depth. */
function groupTreeIds(groups: BlockGroup[], id: string): Set<string> {
  const ids = new Set([id]);
  const todo = [id];
  while (todo.length) {
    const cur = todo.pop()!;
    for (const g of groups) if (g.parentId === cur && !ids.has(g.id)) { ids.add(g.id); todo.push(g.id); }
  }
  return ids;
}

const MERGE_PLURAL: Partial<Record<BlockType, string>> = { room: 'rooms', walkway: 'walkways', obstacle: 'obstacles' };
export const mergePlural = (type: BlockType) => MERGE_PLURAL[type] ?? `${type}s`;

/** Drops groups with no block under them (directly or through nested groups); clears parents that went. */
function pruneGroups(m: MapData) {
  const groups = m.settings.groups;
  if (!groups?.length) return;
  const used = new Set<string>();
  for (const b of m.blocks) if (b.groupId) for (const g of groupPathIn(groups, b.groupId)) used.add(g.id);
  m.settings.groups = groups.filter((g) => used.has(g.id));
  for (const g of m.settings.groups) if (g.parentId && !used.has(g.parentId)) g.parentId = null;
}

/**
 * Finds the closest-in-elevation floor of another container covering a doorway's site centre and
 * prepares the linked copy to add there, or returns null when no eligible floor covers that spot.
 */
function planDoorwayOtherSide(map: MapData, blockId: string, maxElevDiff = Infinity): { targetId: string; linkId: string; copy: Block } | null {
  const src = map.blocks.find((b) => b.id === blockId);
  const srcFloor = src ? map.floors.find((f) => f.id === src.floorId) : null;
  if (!src || !srcFloor || src.type !== 'doorway') return null;

  const rect = blockSiteRect(map, srcFloor, src);
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const srcContainer = buildingOf(map, srcFloor)?.id ?? null;
  const srcElev = calcFloorElevation(map, srcFloor);

  const linkedDoorFloors = new Set<string>();
  if (src.linkId) {
    for (const b of map.blocks) {
      if (b.type === 'doorway' && b.linkId === src.linkId) linkedDoorFloors.add(b.floorId);
    }
  }

  let target: Floor | null = null;
  let bestDiff = Infinity;
  for (const f of map.floors) {
    if ((buildingOf(map, f)?.id ?? null) === srcContainer) continue;
    if (linkedDoorFloors.has(f.id)) continue;
    if (!floorCoversSitePoint(map, f, cx, cy)) continue;
    const diff = Math.abs(calcFloorElevation(map, f) - srcElev);
    if (diff <= maxElevDiff && diff < bestDiff) { bestDiff = diff; target = f; }
  }
  if (!target) return null;

  const srcRot = floorPlacement(map, srcFloor).rotation;
  const targetRot = floorPlacement(map, target).rotation;
  let rawW = src.w;
  let rawH = src.h;
  if (srcRot % 90 === 0 && targetRot % 90 === 0) {
    const a = fromSite(map, target, rect.x0, rect.y0);
    const c = fromSite(map, target, rect.x1, rect.y1);
    rawW = Math.abs(a.x - c.x);
    rawH = Math.abs(a.y - c.y);
  } else if (((srcRot - targetRot) % 180 + 180) % 180 === 90) {
    rawW = src.h;
    rawH = src.w;
  }
  const w = Math.max(1, Math.min(target.gridW, Math.round(rawW)));
  const h = Math.max(1, Math.min(target.gridH, Math.round(rawH)));
  const centre = fromSite(map, target, cx, cy);
  const x = Math.max(0, Math.min(target.gridW - w, Math.round(centre.x - w / 2)));
  const y = Math.max(0, Math.min(target.gridH - h, Math.round(centre.y - h / 2)));

  const linkId = src.linkId ?? uid();
  const { groupId: _groupId, ...base } = src;
  const copy: Block = {
    ...base,
    id: uid(),
    floorId: target.id,
    linkId,
    slug: null,
    x, y, w, h,
  };
  return { targetId: target.id, linkId, copy };
}

/**
 * Mutates `map` (inside an update) to create the matching doorway on the other side and link both.
 * `maxElevDiff` (metres) limits it to floors at about the same height (auto-link of a newly drawn doorway).
 */
function addDoorwayOtherSideIn(map: MapData, blockId: string, maxElevDiff = Infinity): string | null {
  const plan = planDoorwayOtherSide(map, blockId, maxElevDiff);
  if (!plan) return null;
  const live = map.blocks.find((b) => b.id === blockId);
  if (live) live.linkId = plan.linkId;
  map.blocks.push(plan.copy);
  return plan.targetId;
}

/** True when a patch changes where a block sits (so a building doorway must be put back on its wall). */
const movesBlock = (p: Partial<Block>) => ['x', 'y', 'w', 'h', 'rotation', 'type', 'floorId'].some((k) => k in p);

const HISTORY_LIMIT = 100;
const COALESCE_MS = 800;

export const uid = () => crypto.randomUUID();

class Store extends Emitter<Events> {
  map: MapData | null = null;
  activeFloorId: string | null = null;
  selection: Selection = null;
  tool: Tool = 'move';
  drawType: BlockType = 'room';
  /** Add-block menu preset applied on top of drawType. */
  drawPreset: DrawPreset = null;
  /** Outline given to newly drawn blocks. */
  drawShape: PickableShape = 'rect';
  /** Ghost rotation in degrees while placing (editor only, not saved). */
  placeRotation = 0;
  /** Ghost size multiplier while placing (step in PLACE_SCALES; editor only, not saved). */
  placeScale = 1;
  /** Visitor mode: the map can be viewed and routed, never edited or saved. */
  readOnly = isVisitorPath();
  /** How the bottom bar places blocks: draw a box on the floor, or drag from the bar. */
  placeMode: PlaceMode = this.readOnly ? DEFAULT_EDITOR_SETTINGS.placeMode : getSettings().placeMode;
  mode: Mode = 'edit';
  saveStatus: SaveStatus = 'saved';
  saveError = '';
  route: RouteResult | null = null;
  /** Public id of the loaded map's visitor snapshot, if published. */
  publishId: string | null = null;
  /** Show filter (editor only, saved per browser): block types not drawn or pickable while editing. */
  hiddenTypes = new Set<BlockType>(readClip<BlockType[]>(HIDDEN_TYPES) ?? []);
  /** Editor rotation snap (saved per browser): true = 15° steps in the inspector and rotate gizmo; false = 0.5° free. */
  rotateSnap: boolean = this.readOnly ? DEFAULT_EDITOR_SETTINGS.rotateSnap : getSettings().rotateSnap;
  /** Editor position snap (saved per browser): true = snap to centres and edges with guide lines. */
  snap: boolean = this.readOnly ? DEFAULT_EDITOR_SETTINGS.snap : getSettings().snap;
  /** "Select several" mode for touch users (editor UI only, not saved or in undo). */
  multiSelect = false;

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
    this.setMultiSelect(false);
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
  /** Floors in display order: by level when there are no buildings, else site floors then each building's floors by level. */
  floorsInOrder(): Floor[] {
    if (!this.map) return [];
    const bs = this.buildings();
    if (!bs.length) return this.sortedFloors();
    return [...this.floorsIn(null), ...bs.flatMap((b) => this.floorsIn(b.id))];
  }
  buildings(): Building[] {
    return this.map?.buildings ?? [];
  }
  building(id: string | null | undefined) {
    return this.buildings().find((b) => b.id === id) ?? null;
  }
  /** Floors in one building (or on the site when null), sorted bottom → top. */
  floorsIn(buildingId: string | null): Floor[] {
    return this.map ? containerFloors(this.map, buildingId) : [];
  }
  /** Floor name for pickers: the floor's own name, with its building in front for floors inside a building ("North Tower · 2F"). */
  floorTitle(floorId: string | null): string {
    const f = this.floor(floorId);
    if (!f || !this.map) return '';
    // Floors on the site keep their own name ("Site", "G · Theme park"); building floors get the building's.
    return formatFloorTitle(this.map, f);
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
    if (s.kind === 'building') return !!this.building(s.id);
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
    return this.map ? calcFloorElevation(this.map, floor) : floor.level * 4;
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
      : sel.kind === 'building' ? null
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

  setMultiSelect(on: boolean) {
    if (on && (this.tool === 'draw' || this.tool === 'place')) this.setTool('move');
    if (this.multiSelect === on) return;
    this.multiSelect = on;
    this.emit('multiSelect', on);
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
    if (!this.map) return;
    const active = this.activeFloor();
    const floors = active ? containerFloors(this.map, buildingOf(this.map, active)?.id ?? null) : this.sortedFloors();
    const i = floors.findIndex((f) => f.id === this.activeFloorId);
    const next = floors[i + dir];
    if (next) this.select({ kind: 'floor', id: next.id });
  }

  setDrawShape(shape: PickableShape) {
    this.drawShape = shape;
    this.emit('tool', this.tool);
  }

  /** Turns the placement ghost clockwise by 90° when Snap is on, or 15° when off. */
  turnPlace() {
    if (isPoint(this.drawType) || this.drawType === 'doorway') return;
    this.placeRotation = normalizeRotation(this.placeRotation + (this.snap ? 90 : 15));
    this.emit('tool', this.tool);
  }

  /** Steps the placement ghost's size up or down in PLACE_SCALES (clamped). */
  scalePlace(dir: 1 | -1) {
    if (isPoint(this.drawType) || this.drawType === 'doorway') return;
    const i = PLACE_SCALES.indexOf(this.placeScale as (typeof PLACE_SCALES)[number]);
    const idx = i === -1 ? PLACE_SCALES.indexOf(1) : i;
    const next = PLACE_SCALES[Math.max(0, Math.min(PLACE_SCALES.length - 1, idx + dir))];
    if (next === this.placeScale) return;
    this.placeScale = next;
    this.emit('tool', this.tool);
  }

  setDrawType(type: BlockType, preset: DrawPreset = null) {
    const nextPreset = type === 'room' ? preset : null;
    if (this.drawType === type && this.drawPreset === nextPreset) return;
    this.drawType = type;
    this.drawPreset = nextPreset;
    this.placeRotation = 0;
    this.placeScale = 1;
    this.emit('tool', this.tool);
  }

  setPlaceMode(mode: PlaceMode) {
    if (this.placeMode === mode) return;
    this.placeMode = mode;
    if (!this.readOnly) setSettings({ placeMode: mode });
    if (mode === 'drag' && this.tool === 'draw') this.tool = 'place';
    else if (mode === 'draw' && this.tool === 'place') this.tool = 'draw';
    this.emit('tool', this.tool);
  }

  /** Picks a block to place or draw, matching the active placement mode. */
  pickBlock(type: BlockType, preset: DrawPreset = null) {
    this.setTool(this.placeMode === 'drag' ? 'place' : 'draw', type, preset);
  }

  setTool(tool: Tool, drawType?: BlockType, drawPreset: DrawPreset = null) {
    if (drawType) {
      const nextPreset = drawType === 'room' ? drawPreset : null;
      if (this.drawType !== drawType || this.drawPreset !== nextPreset) {
        this.placeRotation = 0;
        this.placeScale = 1;
      }
      this.drawType = drawType;
      this.drawPreset = nextPreset;
    }
    this.tool = tool;
    if (tool === 'draw' || tool === 'place') this.setMultiSelect(false);
    this.emit('tool', tool);
  }

  setMode(mode: Mode) {
    if (mode === this.mode || (this.readOnly && mode === 'edit')) return;
    this.mode = mode;
    if (mode === 'play') {
      this.setMultiSelect(false);
      this.select(null);
      if (this.tool === 'place') this.setTool('move');
    } else this.setRoute(null);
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

  focus(kind: 'block' | 'floor' | 'building', id: string) {
    this.emit('focus', { kind, id });
  }
  focusBlocks(ids: string[]) {
    if (ids.length === 1) this.focus('block', ids[0]);
    else if (ids.length) this.emit('focus', { kind: 'blocks', ids });
  }

  // ── Domain actions ───────────────────────────────────────
  /** Keeps doorways on building floors hugging their nearest wall, with no free rotation. */
  private snapDoorways(m: MapData, ids: string[]) {
    const set = new Set(ids);
    for (const b of m.blocks) {
      if (!set.has(b.id) || b.type !== 'doorway') continue;
      const floor = m.floors.find((f) => f.id === b.floorId);
      if (!floor || !buildingOf(m, floor)) continue;
      const spot = doorwayOnWall(floor, b);
      if (!spot) continue;
      b.x = spot.x;
      b.y = spot.y;
      b.w = spot.w;
      b.h = spot.h;
      delete b.rotation;
    }
  }

  addBlock(type: BlockType, floorId: string, x: number, y: number, w: number, h: number, rotation = 0): Block {
    const d = TYPE_DEFAULTS[type];
    const walledRoom = type === 'room' && this.drawPreset === 'walledRoom';
    const count = this.map!.blocks.filter((b) => b.type === type).length + 1;
    const rot = isPoint(type) || type === 'doorway' ? 0 : normalizeRotation(rotation);
    const block: Block = {
      id: uid(), floorId, type, x, y, w, h,
      height: walledRoom ? 0.1 : d.height, color: d.color,
      label: type === 'walkway' ? '' : `${d.label} ${count}`,
      linkId: null, direction: 'both',
      ...(walledRoom ? { walls: true } : {}),
      ...(this.drawShape !== 'rect' && !isPoint(type) ? { shape: this.drawShape } : {}),
      ...(rot ? { rotation: rot } : {}),
    };
    if (this.hiddenTypes.has(type)) {
      const entry = SHOW_TYPES.find((t) => t.types.includes(type));
      if (entry) this.toggleShow(entry.key);
      else {
        const next = new Set(this.hiddenTypes);
        next.delete(type);
        this.setHiddenTypes(next);
      }
    }
    this.update((m) => {
      m.blocks.push(block);
      if (type === 'doorway') {
        const floor = m.floors.find((f) => f.id === floorId);
        if (floor && buildingOf(m, floor)) {
          this.snapDoorways(m, [block.id]);
        } else if (!block.linkId) {
          // Site doorways: a new doorway over a floor at the same height links to it right away.
          addDoorwayOtherSideIn(m, block.id, 0.5);
        }
      }
    });
    this.select({ kind: 'block', id: block.id });
    return this.block(block.id) ?? block;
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
      if (patch.type && patch.type !== 'room') { delete b.walls; delete b.door; }
      if (patch.type && isPoint(patch.type)) delete b.rotation;
      if (patch.walls === false) delete b.walls;
      if ('door' in patch && !patch.door) delete b.door;
      if ('rotation' in patch) {
        const r = blockRotation(b);
        if (r && !isPoint(b.type)) b.rotation = r;
        else delete b.rotation;
      }
      if (movesBlock(patch)) this.snapDoorways(m, [id]);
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

  /** Checks whether the given blocks (default: current selection) can be merged. */
  mergeCheck(ids = this.selectedIds()): MergeResult {
    if (!this.map) return { ok: false, reason: 'Select two or more blocks.' };
    return mergeBlocks(this.map, ids);
  }

  /** Confirmation question for merging the given blocks (empty when they cannot be merged). */
  mergeQuestion(ids = this.selectedIds()): string {
    const res = this.mergeCheck(ids);
    if (!res.ok) return '';
    const head = `Merge ${res.removedIds.length + 1} ${mergePlural(res.block.type)}?`;
    if (!res.lostDetails.length) return head;
    const names = res.lostDetails.length === 1
      ? res.lostDetails[0]
      : `${res.lostDetails.slice(0, -1).join(', ')} and ${res.lostDetails[res.lostDetails.length - 1]}`;
    return `${head} ${names}'s details will be removed.`;
  }

  /** Merges the selected blocks into one undo step, keeping the first block's position and metadata. */
  mergeSelection(): boolean {
    const res = this.mergeCheck();
    if (!res.ok) return false;
    const removed = new Set(res.removedIds);
    this.update((m) => {
      const idx = m.blocks.findIndex((b) => b.id === res.block.id);
      if (idx !== -1) m.blocks[idx] = res.block;
      m.blocks = m.blocks.filter((b) => !removed.has(b.id));
      pruneGroups(m);
      this.snapDoorways(m, [res.block.id]);
    });
    this.select(this.selectionFor([res.block.id]));
    return true;
  }

  /**
   * Copies blocks one cell over on their floor. Duplicating a whole group makes a new group
   * ("Food court 2") next to it, holding every block under the original (nested groups are not
   * copied); duplicating some members keeps the copies in the same group.
   */
  duplicateBlocks(ids: string[]) {
    const src = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!src.length) return;
    const floor = this.floor(src[0].floorId)!;
    const x1 = Math.max(...src.map((b) => blockCellBounds(b).x1)), y1 = Math.max(...src.map((b) => blockCellBounds(b).y1));
    const dx = x1 < floor.gridW ? 1 : 0, dy = y1 < floor.gridH ? 1 : 0;
    const sel = this.selection;
    const whole = sel?.kind === 'group' ? this.group(sel.id) : null;
    const group: BlockGroup | null = whole ? {
      id: uid(), name: this.uniqueGroupName(whole.name), floorId: whole.floorId,
      ...(whole.parentId && this.group(whole.parentId) ? { parentId: whole.parentId } : {}),
    } : null;
    const copies: Block[] = src.map((b) => ({
      ...b, id: uid(), linkId: null, slug: null, x: b.x + dx, y: b.y + dy,
      groupId: group ? group.id : b.groupId ?? null,
    }));
    this.update((m) => {
      if (group) (m.settings.groups ??= []).push(group);
      m.blocks.push(...copies);
      this.snapDoorways(m, copies.map((b) => b.id));
    });
    this.select(group ? { kind: 'group', id: group.id } : this.selectionFor(copies.map((b) => b.id)));
  }
  duplicateBlock(id: string) { this.duplicateBlocks([id]); }

  /** Moves blocks by whole cells, as one set (stops at the grid edge). */
  moveBlocks(ids: string[], dx: number, dy: number, coalesce?: string) {
    const blocks = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!blocks.length) return;
    const floor = this.floor(blocks[0].floorId)!;
    const bs = blocks.map(blockCellBounds);
    const x0 = Math.min(...bs.map((r) => r.x0)), y0 = Math.min(...bs.map((r) => r.y0));
    const x1 = Math.max(...bs.map((r) => r.x1)), y1 = Math.max(...bs.map((r) => r.y1));
    dx = Math.max(-x0, Math.min(dx, floor.gridW - x1));
    dy = Math.max(-y0, Math.min(dy, floor.gridH - y1));
    if (!dx && !dy) return;
    const set = new Set(blocks.map((b) => b.id));
    this.update((m) => {
      m.blocks.forEach((b) => { if (set.has(b.id)) { b.x += dx; b.y += dy; } });
      this.snapDoorways(m, ids);
    }, { coalesce });
  }

  /** Sets the same values on several blocks, as one undo step. */
  patchBlocks(ids: string[], patch: Partial<Block> | ((b: Block) => Partial<Block>), coalesce?: string) {
    const set = new Set(ids);
    const moved: string[] = [];
    this.update((m) => {
      m.blocks.forEach((b) => {
        if (!set.has(b.id)) return;
        const p = typeof patch === 'function' ? patch(b) : patch;
        Object.assign(b, p);
        if (movesBlock(p)) moved.push(b.id);
        if (p.type && p.type !== 'room') { delete b.walls; delete b.door; }
        if (p.type && isPoint(p.type)) delete b.rotation;
        if (p.walls === false) delete b.walls;
        if ('door' in p && !p.door) delete b.door;
        if ('rotation' in p) {
          const r = blockRotation(b);
          if (r && !isPoint(b.type)) b.rotation = r;
          else delete b.rotation;
        }
      });
      this.snapDoorways(m, moved);
    }, { coalesce });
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
   * where they came from. A copied group comes back as a new group of the same name, on the floor,
   * holding every copied block (groups that were nested in it are not kept).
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
      this.snapDoorways(m, pasted.map((b) => b.id));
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
    if (pin) { delete p.shape; delete p.radius; delete p.turn; delete p.rotation; delete p.points; delete p.holes; delete p.fit; }
    else if ('rotation' in p && !blockRotation(p)) delete p.rotation;
    if ('categoryId' in p) {
      if (b.type === 'room' || b.type === 'marker') p.categoryId = this.categoryFor(clip.mapId, p.categoryId, clip.category);
      else delete p.categoryId;
    }
    if (p.shape !== 'custom') { delete p.points; delete p.holes; }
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
  /** Groups from the outermost down to this one (empty when unknown). */
  groupPath(id: string | null | undefined): BlockGroup[] {
    return groupPathIn(this.groups(), id);
  }
  /** Groups sitting directly in this group. */
  childGroups(id: string): BlockGroup[] {
    return this.groups().filter((g) => g.parentId === id);
  }
  /** Every block under the group, including those in groups nested in it. */
  groupBlocks(id: string) {
    const ids = groupTreeIds(this.groups(), id);
    return this.map?.blocks.filter((b) => !!b.groupId && ids.has(b.groupId)) ?? [];
  }
  /** The outermost group the block sits in (directly or through nested groups), or null. */
  outermostGroup(blockId: string): BlockGroup | null {
    return this.groupPath(this.block(blockId)?.groupId)[0] ?? null;
  }
  private uniqueGroupName(base: string) {
    const names = new Set(this.groups().map((g) => g.name));
    if (!names.has(base)) return base;
    let n = 2;
    while (names.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  /**
   * Puts blocks (all on one floor) into a new group and selects it. When every block sits in the same
   * group, the new group goes inside that group; otherwise inside the deepest group that holds every
   * selected block, or on the floor.
   */
  groupSelection(ids: string[], name?: string): BlockGroup | null {
    const all = ids.map((id) => this.block(id)).filter((b): b is Block => !!b);
    if (!all.length) return null;
    const floorId = all[0].floorId;
    const blocks = all.filter((b) => b.floorId === floorId);
    const paths = blocks.map((b) => this.groupPath(b.groupId));
    let common: BlockGroup | null = null;
    for (let i = 0; i < paths[0].length; i++) {
      const g = paths[0][i];
      if (paths.every((p) => p[i]?.id === g.id)) common = g;
      else break;
    }
    const parentId = common?.id ?? null;
    const group: BlockGroup = {
      id: uid(), name: this.uniqueGroupName(name?.trim() || `Group ${this.groups().length + 1}`), floorId,
      ...(parentId ? { parentId } : {}),
    };
    const set = new Set(blocks.map((b) => b.id));
    this.update((m) => {
      (m.settings.groups ??= []).push(group);
      m.blocks.forEach((b) => set.has(b.id) && (b.groupId = group.id));
      pruneGroups(m);
    });
    this.select({ kind: 'group', id: group.id });
    return group;
  }

  /** Dissolves a group: its blocks and child groups move up to its parent (or the floor) and stay selected. */
  ungroup(id: string) {
    const g = this.group(id);
    if (!g) return;
    const parent = this.group(g.parentId)?.id ?? null;
    const ids = this.groupBlocks(id).map((b) => b.id);
    this.update((m) => {
      m.blocks.forEach((b) => b.groupId === id && (b.groupId = parent));
      m.settings.groups = (m.settings.groups ?? []).filter((x) => x.id !== id);
      m.settings.groups.forEach((x) => x.parentId === id && (x.parentId = parent));
      pruneGroups(m);
    });
    this.select(this.selectionFor(ids));
  }

  /** Takes blocks out of their group, into the group around it (or onto the floor). */
  removeFromGroup(ids: string[]) {
    const set = new Set(ids);
    this.update((m) => {
      const groups = m.settings.groups ?? [];
      for (const b of m.blocks) {
        if (!set.has(b.id) || !b.groupId) continue;
        const parentId = groups.find((g) => g.id === b.groupId)?.parentId;
        b.groupId = groups.some((g) => g.id === parentId) ? parentId! : null;
      }
      pruneGroups(m);
    });
    if (!this.selectionValid(this.selection)) this.select(null);
  }

  /**
   * Moves blocks and groups onto a floor or into a group, as one undo step. Groups take everything
   * under them along. On another floor x/y stay, clamped to its grid; stairs and escalators whose
   * linked partner ends up on the same floor are unlinked. Refused (false) when a group would go into
   * itself or a group below it, or the target group isn't on the target floor.
   */
  moveInto(ids: string[], groupIds: string[], target: { floorId: string; groupId: string | null }): boolean {
    const floor = this.floor(target.floorId);
    if (!this.map || !floor) return false;
    if (target.groupId !== null && this.group(target.groupId)?.floorId !== target.floorId) return false;
    const intoPath = this.groupPath(target.groupId).map((g) => g.id);
    if (groupIds.some((id) => intoPath.includes(id))) return false;

    // What moves: the groups and every group below them, their blocks, and the given blocks.
    const ownGroups = new Set(groupIds.filter((id) => this.group(id)));
    const movedGroups = new Set<string>();
    for (const id of ownGroups) for (const x of groupTreeIds(this.groups(), id)) movedGroups.add(x);
    const ownBlocks = new Set(ids.filter((id) => this.block(id)));
    const movedBlocks = new Set(ownBlocks);
    for (const b of this.map.blocks) if (b.groupId && movedGroups.has(b.groupId)) movedBlocks.add(b.id);
    if (!movedBlocks.size && !movedGroups.size) return false;

    this.update((m) => {
      for (const g of m.settings.groups ?? []) {
        if (ownGroups.has(g.id)) g.parentId = target.groupId;
        if (movedGroups.has(g.id)) g.floorId = target.floorId;
      }
      for (const b of m.blocks) {
        if (!movedBlocks.has(b.id)) continue;
        if (ownBlocks.has(b.id)) b.groupId = target.groupId;
        if (b.floorId === target.floorId) continue;
        b.floorId = target.floorId;
        b.w = Math.min(b.w, floor.gridW);
        b.h = Math.min(b.h, floor.gridH);
        b.x = Math.max(0, Math.min(b.x, floor.gridW - b.w));
        b.y = Math.max(0, Math.min(b.y, floor.gridH - b.h));
      }
      // A link between two connectors on the same floor goes nowhere: unlink both (see unlink).
      const broken = new Set<string>();
      for (const b of m.blocks) {
        if (!movedBlocks.has(b.id) || !b.linkId) continue;
        const mates = m.blocks.filter((o) => o !== b && o.linkId === b.linkId && o.floorId === b.floorId);
        if (!mates.length) continue;
        broken.add(b.linkId);
        b.linkId = null;
        mates.forEach((o) => (o.linkId = null));
      }
      for (const link of broken) {
        const rest = m.blocks.filter((o) => o.linkId === link);
        if (rest.length === 1) rest[0].linkId = null;
      }
      this.snapDoorways(m, [...movedBlocks]);
      pruneGroups(m);
    });
    if (!this.selectionValid(this.selection)) this.select(null);
    return true;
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

  /** Editor: blocks under a hidden group (at any depth) or of a type switched off in Show are not drawn or pickable (visitors always see them). */
  isHiddenInEditor(b: Block) {
    if (this.mode !== 'edit' || this.readOnly) return false;
    return this.hiddenTypes.has(b.type) || (!!b.groupId && this.groupPath(b.groupId).some((g) => g.hidden));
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

  /** Toggles 15° rotation snapping (persisted in editor settings; shared by the inspector and rotate gizmo). */
  setRotateSnap(snap: boolean) {
    if (this.rotateSnap === snap) return;
    this.rotateSnap = snap;
    if (!this.readOnly) setSettings({ rotateSnap: snap });
    this.emit('view', undefined);
  }

  /** Toggles snapping to centres and edges (persisted in editor settings). */
  setSnap(on: boolean) {
    if (this.snap === on) return;
    this.snap = on;
    if (!this.readOnly) setSettings({ snap: on });
    this.emit('view', undefined);
  }

  /** Creates a copy of a connector on the floor above/below in the same building (or site) and links the two. */
  addLinkedConnector(id: string, dir: 1 | -1) {
    if (!this.map) return;
    const src = this.block(id);
    const srcFloor = src ? this.floor(src.floorId) : null;
    if (!src || !srcFloor) return;
    const floors = containerFloors(this.map, buildingOf(this.map, srcFloor)?.id ?? null);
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

  /**
   * Adds a linked copy of an elevator on every other floor of the same container (building or site)
   * that does not already have one in its link, in one undoable update. Returns how many were added.
   */
  addElevatorOnEveryFloor(blockId: string): number {
    if (!this.map) return 0;
    const src = this.block(blockId);
    const srcFloor = src ? this.floor(src.floorId) : null;
    if (!src || !srcFloor || src.type !== 'elevator') return 0;
    const floors = containerFloors(this.map, buildingOf(this.map, srcFloor)?.id ?? null);
    const linkedFloors = new Set<string>([src.floorId]);
    if (src.linkId) {
      for (const b of this.map.blocks) if (b.linkId === src.linkId) linkedFloors.add(b.floorId);
    }
    const targets = floors.filter((f) => !linkedFloors.has(f.id));
    if (!targets.length) return 0;
    const linkId = src.linkId ?? uid();
    const { groupId: _groupId, ...base } = src;
    const copies: Block[] = targets.map((target) => {
      const w = Math.min(src.w, target.gridW);
      const h = Math.min(src.h, target.gridH);
      return {
        ...base,
        id: uid(),
        floorId: target.id,
        linkId,
        slug: null,
        w,
        h,
        x: Math.max(0, Math.min(src.x, target.gridW - w)),
        y: Math.max(0, Math.min(src.y, target.gridH - h)),
      };
    });
    this.update((m) => {
      const live = m.blocks.find((b) => b.id === blockId);
      if (live) live.linkId = linkId;
      m.blocks.push(...copies);
    });
    return copies.length;
  }

  /**
   * Adds a linked copy of a doorway at the same site cells on the closest-in-elevation floor of
   * another building (or the site) that covers the doorway's site centre, in one undoable update.
   * Returns the target floor's id, or null when no eligible floor covers that spot.
   */
  addDoorwayOtherSide(blockId: string): string | null {
    if (!this.map || !planDoorwayOtherSide(this.map, blockId)) return null;
    let targetId: string | null = null;
    this.update((m) => { targetId = addDoorwayOtherSideIn(m, blockId); });
    return targetId;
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

  // ── Buildings ───────────────────────────────────────────
  /** Adds a building 8 cells to the right of everything on the site, with one ground floor "G", in one update. */
  addBuilding(): Building | null {
    if (!this.map) return null;
    const x = this.map.floors.length
      ? Math.max(-2000, Math.min(2000, Math.round(Math.max(...this.map.floors.map((f) => floorWorldRect(this.map!, f).x1))) + 8))
      : 0;
    const building: Building = {
      id: uid(),
      name: `Building ${(this.map.buildings?.length ?? 0) + 1}`,
      x,
      y: 0,
    };
    const floor: Floor = {
      id: uid(), name: 'G', level: 0, gridW: 40, gridH: 28, visible: true,
      buildingId: building.id,
    };
    this.update((m) => {
      (m.buildings ??= []).push(building);
      m.floors.push(floor);
    });
    this.selection = null;
    this.setActiveFloor(floor.id);
    this.select({ kind: 'building', id: building.id });
    return building;
  }

  patchBuilding(id: string, patch: Partial<Building>, coalesce?: string) {
    this.update((m) => {
      const b = m.buildings?.find((x) => x.id === id);
      if (!b) return;
      Object.assign(b, patch);
      if (!b.turn) delete b.turn;
      if (!b.rotation) delete b.rotation;
      if (!b.elevation) delete b.elevation;
    }, { coalesce });
  }

  /** Turns a building around its site centre in one undoable update (replaces any legacy `turn`). */
  rotateBuilding(id: string, rotation: number, coalesce?: string) {
    this.update((m) => {
      const b = m.buildings?.find((x) => x.id === id);
      if (!b) return;
      const centre = buildingCentre(m, b);
      const next = normalizeRotation(rotation);
      delete b.turn;
      if (next) b.rotation = next;
      else delete b.rotation;
      const pos = placeAroundCentre(m, b, next, centre);
      b.x = pos.x;
      b.y = pos.y;
    }, { coalesce });
  }

  /** Removes a building, its floors, blocks and groups in one update; refused (false) if no floors would remain. */
  deleteBuilding(id: string): boolean {
    if (!this.map || !this.building(id)) return false;
    const gone = new Set(this.map.floors.filter((f) => f.buildingId === id).map((f) => f.id));
    if (this.map.floors.length - gone.size <= 0) return false;
    this.update((m) => {
      m.buildings = (m.buildings ?? []).filter((b) => b.id !== id);
      if (!m.buildings.length) delete m.buildings;
      const removed = new Set(m.blocks.filter((b) => gone.has(b.floorId)).map((b) => b.linkId).filter(Boolean));
      m.floors = m.floors.filter((f) => !gone.has(f.id));
      m.blocks = m.blocks.filter((b) => !gone.has(b.floorId));
      removed.forEach((link) => {
        const rest = m.blocks.filter((b) => b.linkId === link);
        if (rest.length === 1) rest[0].linkId = null;
      });
      if (m.settings.groups?.length) {
        m.settings.groups = m.settings.groups.filter((g) => !gone.has(g.floorId));
        if (!m.settings.groups.length) delete m.settings.groups;
      }
    });
    if (!this.selectionValid(this.selection)) this.select(null);
    if (!this.floor(this.activeFloorId)) this.setActiveFloor(this.sortedFloors()[0]?.id ?? null);
    return true;
  }

  /** Moves a floor into a building (or onto the site when null); takes the next free level in the target. */
  setFloorBuilding(floorId: string, buildingId: string | null) {
    if (!this.map) return;
    const floor = this.floor(floorId);
    if (!floor) return;
    if (buildingId !== null && !this.building(buildingId)) return;
    const cur = buildingOf(this.map, floor)?.id ?? null;
    if (cur === buildingId && (buildingId !== null || floor.buildingId === undefined)) return;
    const target = containerFloors(this.map, buildingId);
    const level = target.length ? target[target.length - 1].level + 1 : 0;
    this.update((m) => {
      const f = m.floors.find((x) => x.id === floorId);
      if (!f) return;
      if (buildingId === null) delete f.buildingId;
      else f.buildingId = buildingId;
      f.level = level;
    });
  }

  addFloor() {
    if (!this.map) return;
    const sel = this.selection;
    const selFloor = sel?.kind === 'floor' ? this.floor(sel.id) : null;
    const selBuilding = sel?.kind === 'building' ? this.building(sel.id) : null;
    const active = this.activeFloor();
    const containerId = selFloor ? (buildingOf(this.map, selFloor)?.id ?? null)
      : selBuilding ? selBuilding.id
      : active ? (buildingOf(this.map, active)?.id ?? null)
      : null;
    const floors = containerFloors(this.map, containerId);
    const top = floors[floors.length - 1];
    const level = top ? top.level + 1 : 0;
    const floor: Floor = {
      id: uid(), name: level === 0 ? 'Ground floor' : `Floor ${level + 1}`, level,
      gridW: top?.gridW ?? 40, gridH: top?.gridH ?? 28, visible: true,
      ...(containerId ? { buildingId: containerId } : {}),
    };
    this.update((m) => m.floors.push(floor));
    this.select({ kind: 'floor', id: floor.id });
  }

  /** Copies a floor and all its blocks to a new floor on top of the same building (or the site). */
  duplicateFloor(id: string) {
    if (!this.map) return;
    const src = this.floor(id);
    if (!src) return;
    const containerId = buildingOf(this.map, src)?.id ?? null;
    const floors = containerFloors(this.map, containerId);
    const level = floors[floors.length - 1].level + 1;
    const floor: Floor = { ...src, id: uid(), name: `${src.name} copy`, level };
    if (containerId) floor.buildingId = containerId;
    else delete floor.buildingId;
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
      if (m.settings.groups?.length) {
        m.settings.groups = m.settings.groups.filter((g) => g.floorId !== id);
        if (!m.settings.groups.length) delete m.settings.groups;
      }
    });
    this.select(null);
    if (this.activeFloorId === id) this.setActiveFloor(this.sortedFloors()[0]?.id ?? null);
  }

  /** Gaps and overlaps on a floor (see walkways.ts). */
  walkwayCheck(floorId: string): WalkwayCheck | null {
    const floor = this.floor(floorId);
    return floor ? checkWalkways(floor, this.blocksOn(floorId), this.map ?? undefined) : null;
  }

  /**
   * Tidy walkways, one undo step: merges plain walkways and bare floor into one traced walkway block
   * per 4-connected area (with holes for rooms, buildings, etc.) and cuts named/non-plain walkways
   * back where covered. Already-tidy floors do nothing (no undo entry).
   */
  tidyWalkways(floorId: string): TidyResult | null {
    if (!this.map) return null;
    const floor = this.floor(floorId);
    if (!floor) return null;
    const plan = planTidyFloor(floor, this.blocksOn(floorId), this.map, uid);
    const skipped = plan.skippedIds.map((id) => this.block(id)!).filter(Boolean);
    if (plan.changed) {
      this.update((m) => {
        applyTidyPlan(m, plan, uid);
        pruneGroups(m);
      });
      if (!this.selectionValid(this.selection)) this.select(null);
      else if (this.selection?.kind === 'blocks') this.select(this.selectionFor(this.selection.ids));
    }
    return {
      filled: plan.filled, added: plan.added, cut: plan.cut, merged: plan.merged, skipped,
      unreachable: this.map ? unreachablePlaces(this.map, floorId) : [],
    };
  }

  /** Covers every free cell of the floor's shape with traced walkway blocks, nothing else. Returns how many blocks were added. */
  fillFloorWithWalkway(floorId: string): number {
    const check = this.walkwayCheck(floorId);
    const blocks = check ? gapWalkways(floorId, check, uid) : [];
    if (!blocks.length) return 0;
    this.update((m) => { m.blocks.push(...blocks); });
    return blocks.length;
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
    this.update((m) => {
      const f = m.floors.find((x) => x.id === id);
      if (!f) return;
      Object.assign(f, patch);
      if (f.height === undefined) delete f.height;
      if (f.walls === false) delete f.walls;
    }, { coalesce });
  }
}

export const store = new Store();
