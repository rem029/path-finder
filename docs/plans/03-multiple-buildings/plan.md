# 03 · Multiple buildings (everything is a block)

Status: Done (2026-12-18). Steps 1–3 built 2026-12-17; steps 4–6 (walls and elevators; doorways across grids; visitor page and demo) built 2026-12-18. See [result.md](result.md).

## Goal

One map holds a whole property: several buildings, each with its own floors and floor heights, set on a
site and joined by outdoor paths, bridges or tunnels. Visitors search everything and get one route:
"Leave Tower A by the North entrance, follow the garden path to the Mall, take the lift to 2F".

The way there: **everything is a block**, nested like frames in Figma. A building is a block, a floor is a
block, a wall is a block. One base (position, size, shape, height) for all of them, a kind that says what
the block does, and the optional details from plan 02. Multiple buildings then fall out of the model
instead of being bolted on.

## The model, in Figma terms

| Figma | Wayfinder | Notes |
|---|---|---|
| Page | **Layout** (the map) | The site. Holds buildings and outdoor floors. |
| Frame | **Block** | Every item. Can hold child blocks. Position is relative to its parent. |
| Frame inside frame | Building → Floor → blocks | Moving a building moves its floors and everything on them. |
| Layer properties | **Base**: position, size, turn, shape, height, colour | The same for every kind, always shown in the inspector. |
| Component props | **Kind** fields | Walkway: walkable. Floor: level, storey height. Stairs: link. |
| Plugin data | **Details** (plan 02) | Title, description, photos, info rows, link. Optional on any block. |

What gets built:

```
Layout "Riverside Campus"
├─ Floor "Site" (ground: garden paths, parking, gates)
├─ Building "Tower A"           x, y, turn, ground elevation
│  ├─ Floor "G"  height 5 m     any shape, may be bigger than the building (a podium, a terrace)
│  │  ├─ Walkway "Lobby"
│  │  ├─ Wall ×n                hidden when you look from outside
│  │  ├─ Room "Café Nomad"      + details
│  │  ├─ Escalator ↔ 1F
│  │  ├─ Elevator ↔ 1F, 2F
│  │  └─ Group "Food court"     (plan 01 groups become plain container blocks)
│  └─ Floor "1F" height 4 m
└─ Building "Mall"
```

## Block base and kinds

```ts
interface Block {
  id: string;
  parentId: string | null;     // null = on the layout
  kind: BlockKind;
  label: string;
  // Base, in the parent's space (cells), same for every kind
  x: number; y: number; w: number; h: number;
  turn?: number;
  shape?: BlockShape; radius?: number[]; points?: [number, number][];
  height: number;              // metres; for a floor this is its storey height
  color: string;
  // Kind fields (only the ones the kind uses are set)
  level?: number;              // floor
  elevation?: number;          // building: ground level on the site (slopes, sunken courts)
  linkId?: string | null; direction?: Direction;   // stairs, escalator, elevator, doorway
  // …plus plan 02 details: slug, categoryId, description, photos, info, url, visitor, notice, closed
}
type BlockKind =
  | 'building' | 'floor' | 'group'                       // containers
  | 'walkway' | 'room' | 'wall' | 'obstacle'             // on a floor
  | 'stairs' | 'escalator' | 'elevator' | 'doorway'      // links between floors and grids
  | 'kiosk' | 'marker';                                  // points
```

- **Floor**: a block of any shape (replaces `gridW/gridH`, `FloorShape` and "Surface"). Its own storey
  height, so a 6 m lobby and 3.5 m office floors stack correctly. A floor's base height is the building's
  elevation plus the heights of the floors below it.
- **Building**: placement (position, turn, ground elevation) for its floors. No outline of its own; the
  floors are the outline.
- **Wall**: a thin, tall block. Blocks routes like an obstacle. Hidden when the camera is outside the
  building, shown when you are inside or looking at one floor. A "Walls" switch in the Show menu.
- **Elevator**: like stairs, but one link joins many floors and it is step-free.
- **Doorway**: a link between grids that are not one above the other: building ↔ site (entrance),
  building ↔ building (bridge, tunnel).
- **No textures**: flat colours only, as today.

## Routes

- Still A* over cell grids: **one grid per floor block**, in the floor's own cells. Children are painted
  onto their floor's grid through their parents' transforms (groups flatten away).
- Links: stairs, escalators and elevators join floors of one building; doorways join any two grids.
- The heuristic uses world positions (each grid transformed by its building), so A* points the right
  way across buildings. New step text: "Leave by…", "Walk 120 m to…", "Enter by…", "Take the lift to 3F".

## Storage

- The map becomes one JSON document: a new `maps.doc` column (add-only). `parseMap` validates the tree:
  every `parentId` exists, no cycles, kind fields clamped, details as today.
- Old maps (rows in `floors` and `blocks`) are converted on load by `upgradeMap`: one building, each floor
  becomes a floor block (rect of its grid, or its smooth shape), each block becomes a child of its floor
  (or of its group). The old tables are kept and only read.
- Published snapshots use the same tree; `/v/<map>/<screen>?to=<place>` links keep working.

## Scene and editor

- three.js groups mirror the tree, so nested transforms come for free. Floor stacking per building.
- Hierarchy is the tree: drag to reparent, collapse buildings and floors. Add building, add floor.
- Inspector: **Base** (position, size, turn, height) always on top and always visible, then the kind's
  fields, then Details. The gizmo moves and sizes in the parent's space.
- Floor focus and dimming work per building; "Whole site" framing.

## Visitors

- Floor picker: building → floor ("Tower A · 3F"), or the site when outside.
- Search covers every building; results show it ("Café Nomad · Mall · 2F").
- Walls follow the same rule: hidden from outside, so the map stays readable.

## Build order

Each step ships on its own and keeps every demo working.

1. **Tree model + converter.** `types.ts` tree, `upgradeMap`, `parseMap`, `maps.doc`. A check script
   converts every demo map and compares routes before and after: they must match.
2. **Nested groups and the hierarchy as a tree** (see "Step 2 in detail"): groups inside groups, drag to
   move rows in the hierarchy, a Base section in the inspector. No new kinds yet.
3. **Buildings and floor heights.** Add building, move/turn it, per-floor storey height, site floor.
4. **Walls and elevators.** Wall kind with cutaway, elevator kind.
5. **Doorways across grids.** Entrances and bridges, world heuristic, new step text.
6. **Visitor page and demo.** Building-aware floor picker and search; demo "Riverside Campus" (two towers
   and a small mall, a garden path and a skybridge, all made up). `result.md`.

## Decisions (answered 2026-12-17)

1. **One kind per block.** A block is a walkway *or* a shop, with that kind's fields.
2. **Fixed nesting.** Layout → building → floor → blocks; groups anywhere below a floor (groups may hold
   groups); a floor may also sit on the layout (the site).
3. **Walls: blocks and a switch.** Wall blocks can be drawn, and a "Walls" switch on a room or floor puts
   walls along its outline, with a gap for the door.
4. **Keep cells** for snapping and routes, with a cell size per map.
5. Outdoor vs indoor walking and covered paths: later, not in this plan.
6. One theme per map.

## Step 1 in detail: tree model + converter

Nothing changes for the editor, the scene or visitors yet: they keep working on `MapData`. Storage moves
to the tree, and the converter is proved lossless.

- `src/core/tree.ts` (new): `BlockKind`, `TreeBlock`, `MapDoc`, `NESTING` rules, `upgradeMap(MapData)
  → MapDoc`, `flattenDoc(MapDoc) → MapData`, `checkTree(doc) → string[]` (problems: unknown parent,
  cycle, a kind under a parent it may not sit in).
- `TreeBlock` = today's `Block` without `floorId`, `type`, `groupId`, plus `parentId`, `kind` and the
  container fields: floor (`level`, `visible`, `onDemand`, `surface`, `floorShape`, `walkwayMinGap`),
  group (`hidden`), building (`elevation`). Positions are in the parent's cells.
- `upgradeMap`: one building `building-1` at 0,0 holding every floor (in order). Each floor → floor block
  at 0,0, size gridW × gridH, height = `settings.floorHeight`, its smooth outline kept as `floorShape`
  (holes and free rotation don't fit a block shape; simplified in a later step). Each plan 01 group → a
  group block on its floor, placed at its members' bounding box; members move into it with relative
  positions. `settings.groups` is dropped from the doc. Order: building, floors, groups, then the other
  blocks in their original order.
- `flattenDoc`: the reverse, adding parent offsets down to the floor. `flattenDoc(upgradeMap(m))` gives
  back `m` exactly (the check script proves it on every demo map and every saved map).
- Storage: new `maps.doc` column (add-only). `saveMap` writes `upgradeMap(map)` to it and stops writing
  `floors`/`blocks` rows; `getMap` reads the doc when set (then `flattenDoc`), else the old rows. The old
  rows stay as they are. Published snapshots stay `MapData` for now.
- `scripts/checkTree.ts` (`npm run check:tree`): for every demo map, round trip, deep-compare, compare
  routes between every pair of places (both `avoidStairs` values), and run `checkTree`.

## Step 2 in detail: nested groups, hierarchy as a tree, Base section

**Change of approach (2026-12-17):** the editor keeps the flat `MapData` in memory. The tree is the storage
format (step 1), and each container is added to the flat model as a small list: groups now, buildings in
step 3. Every store action, the scene, the pathfinder and the visitor page keep working unchanged. Rewriting
about 50 store actions and every reader to work on a tree would gain nothing the visitor sees.

Positions work like Figma: **a floor is a frame, a group is a group.** Block positions stay in the floor's
cells. A group has no position of its own; it hugs its blocks, so moving a group moves its blocks. Storage
keeps group-relative positions, as step 1 already does.

- **Model:** `BlockGroup.parentId?: string | null`, the group it sits in (on the same floor). Absent or null
  means it sits directly on the floor. `validate.ts`: the parent must be a known group on the same floor,
  with no cycles (otherwise null). A group is kept while it holds any block, directly or through child
  groups. `tree.ts`: a group goes inside its parent group, at the bounding box of everything under it.
  `flattenDoc` gives the parent back. The round trip check still passes.
- **Store:** "a group's blocks" means every block under it, including nested groups, for select, move, copy,
  delete and hide. A block is hidden in the editor when any group above it is hidden. Grouping blocks that
  all sit in one group makes the new group inside that group. Ungroup moves the group's blocks and child
  groups up to its parent. New `moveInto(ids, target)`: blocks and groups go to a floor or a group in one
  `store.update`.
  - Moving to another floor keeps x/y, clamped to that floor's grid.
  - Stairs or escalators whose link would end on the same floor get unlinked.
  - A group can't go inside itself or inside a group below it.
- **Hierarchy:** groups nest as folders, indented by depth. The count is every block under the group. Rows
  can be dragged onto a floor or a group to move them there; dragging a selected block takes the whole
  selection.
- **Clicking in the scene** works like Figma. The first click on a grouped block selects its outermost
  group. Each further click goes one level deeper, down to the block. Alt-click selects the block directly.
- **Inspector:** a **Base** section always at the top. For a block: X, Y, W, H, Turn, Height (today's fields,
  moved together). For a group: X and Y (moves the whole group) and its size as text. The "Group" row of a
  block shows the path ("Food court › Stalls").
- **Copy and paste** of a nested group keeps only the outer group: nested blocks are pasted into it.
- Out of scope: ordering rows by hand; new kinds (step 3 on).

## Step 3 in detail: buildings and floor heights

Same approach as step 2: buildings are a small list on the flat model, the tree stays the storage format.
Old maps have no buildings: every floor sits on the layout (the site), stacked as today.

- **Model** (`types.ts`):
  - `Building { id, name, x, y, turn?, elevation? }`: x/y = top-left of its footprint in site cells, `turn` in
    quarter turns (0–3, like blocks, so cells stay square to the site; it turns in place, like Figma, so x/y
    stays the top-left), `elevation` in metres. Its size is its largest floor.
  - `MapData.buildings?: Building[]`. Absent or empty = no buildings.
  - `Floor.buildingId?: string | null`: absent or null = on the layout (the site).
  - `Floor.height?: number`: storey height in metres. Absent = `settings.floorHeight`.
- **Stacking** (`src/core/buildings.ts`, new):
  - A floor's base height = its building's elevation (0 on the site) plus the storey heights of the levels
    between 0 and its own level, counted among the floors of the same building (or of the site).
  - A missing level counts as `settings.floorHeight`, so old maps stack exactly as before
    (`level × floorHeight`).
  - Helpers: `storeyHeight`, `floorElevation`, `floorsIn(buildingId)`, `buildingOf(floor)`, and the floor's
    placement on the site (x, y, turn).
- **Validate**: up to 20 buildings; x/y clamped to ±2000, turn 0–3, elevation −50…500 m, name as other
  names. `buildingId` must name a known building (otherwise removed). Floor `height` 1…50 m.
- **Tree** (`tree.ts`): docs become `version: 2`.
  - Each building is a building block. Its floors go inside it; site floors have `parentId: null`.
  - A floor block's `height` is its storey height; `ownHeight: true` marks that `Floor.height` was set.
  - `flattenDoc` reads version 1 docs (saved since step 1) the old way: their one `building-1` is dropped
    and its floors go on the site, so maps saved since step 1 load unchanged.
- **Store**:
  - New selection `{ kind: 'building', id }`.
  - `addBuilding()`: a new building to the right of everything, holding one floor "G" (level 0), in one
    update.
  - `deleteBuilding(id)`: deletes its floors and their blocks, unless they are the map's last floors.
  - `setFloorBuilding(floorId, buildingId | null)`: moves a floor in or out; it takes the next free level
    there.
  - `addFloor()` adds on top of the selected or active floor's building.
  - `floorElevation` uses the new stacking.
- **Scene**: every floor's three.js group sits inside its building's group (position x, elevation, y;
  turn about the vertical axis).
  - Each place that turns floor cells into world positions or back goes through that group: picking,
    drawing, the gizmo, the route line, the stair/escalator lines, labels and camera focus.
  - Floor focus fades floors above the focused one in the same building only.
- **Editor UI**:
  - Hierarchy: buildings as folders holding their floors; site floors at the top level. "Add building" in
    the hierarchy header.
  - Inspector for a building: Name, then Base (X, Y, Turn, Elevation) and its floor count; Delete.
  - Inspector for a floor: Storey height (empty = map default) and a Building picker (Site, or a building).
  - The map's "Floor height" field becomes the default storey height.
- **Not in this step**: building names in the visitor floor picker and search (step 6); routes between
  buildings (step 5, doorways).

## Step 4 in detail: walls and elevators

Still the flat model: two new block types, and a "Walls" switch on rooms and floors.

- **Model** (`types.ts`): `BlockType` gains `'wall'` and `'elevator'`.
  - `isConnector` covers elevators.
  - `Block.walls?: boolean` (rooms) and `Floor.walls?: boolean` (outline walls). Absent = no walls.
  - Defaults: wall dark grey, 3 m high; elevator steel blue, 0.3 m high.
- **Wall blocks** are drawn like rooms; a wall is usually a 1-cell-wide line.
  - Routes treat a wall like an obstacle. Tidy walkways cuts walkway under walls.
  - Walls are never places and are hidden from visitors' lists.
- **Walls switch on a room** (`src/core/walls.ts`, new; scene only, never painted on the grid):
  - Thin walls (0.15 m) follow the room's outline, with a 2-cell door.
  - The door is on the side that touches the most walkway, as near the middle of that side as possible.
  - Routes reach a walled room only through its door, so the route ends where the door is drawn.
- **Walls switch on a floor:** thin walls along the floor's outline (rectangle or smooth shape), with no
  gaps yet. Doorways (step 5) will cut the entrances.
- **Cutaway:**
  - In the editor, walls stand at full height; the Show menu has a "Walls" item to hide them.
  - In Play and on the visitor page, every wall (blocks and switches) is cut down to 1 m, so you can always
    see into rooms from above.
  - This replaces "hidden from outside" in the plan above: simpler, and readable from every angle.
- **Elevator:** a connector like stairs, but step-free.
  - Elevators sharing a link join every pair of their floors (one ride from G to 3F), both ways.
  - The cost is a fixed wait plus a little per level, so routes take the lift for longer trips.
  - Inspector: "Add on every floor" puts a linked elevator at the same cells on every other floor of its
    building (or the site).
  - Step text: "Take <label> to <floor>".
- **Storage:** both new fields go through `validate.ts`, `db.ts` (`storedBlock`/`storedFloor` must keep
  them) and the tree (TreeBlock kinds `wall` and `elevator` already exist; `flattenDoc` keeps them).
- **Not in this step:** doors in floor walls (step 5, doorways); wall thickness other than whole cells for
  wall blocks.

## Step 5 in detail: doorways across grids

Still the flat model: one new block type that joins two grids side by side (building ↔ site, building ↔
building), and a world heuristic so routes find their way between buildings.

- **Model** (`types.ts`): `BlockType` gains `'doorway'` (draw key 0). `isConnector` covers it, so it is
  walkable, linkable and listed under the Show menu's "Stairs, lifts & doors". Default: warm sand colour,
  0.1 m high. Visitors: hidden until it gets details (like stairs). The tree kind `doorway` already exists;
  `flattenDoc` now keeps it.
- **Site positions** (`buildings.ts`): `toSite(map, floor, x, y)` and `fromSite(map, floor, sx, sy)` turn
  floor cells into site cells and back (building position and quarter turns), plus `blockSiteRect`.
- **Routes** (`pathfinder.ts`):
  - Doorways sharing a link join every pair, both ways, step-free (allowed when avoiding stairs), unless
    closed. Direction is ignored.
  - Cost = the site distance between the two doorway centres in cells (at least 1), so a skybridge drawn
    as two doorways costs its real length. That distance counts as walking in `distance`; it is not a
    floor change.
  - Mixed link groups (a doorway linked to stairs) keep the old consecutive-level behaviour.
  - Heuristic: on a grid in the destination's building (or on the site when the destination is there):
    as today. On any other grid: straight-line site distance to the destination's rectangle. This assumes
    linked stairs and lifts sit at about the same cells on each floor, as "Add on…" places them.
  - Old maps (no doorways, everything on the site) route exactly as before.
- **Step text** (`playPanel.ts`), from the floors on each side:
  - Into a building: "Enter Tower A by North door". Out to the site: "Leave by North door".
  - Between buildings: "Cross Skybridge to Mall · 2F".
  - An unnamed doorway reads "the door". Icon: door. Doorways add no extra time beyond walking.
- **Floor walls get gaps:** `floorWallSegments(floor, blocksOnFloor)` cuts the wall where a doorway on that
  floor overlaps the outline.
- **Editor:**
  - Inspector "Floor link" for a doorway: no "Add on floor above/below" or Direction; instead
    "Add the other side": a linked doorway at the same site cells on the nearest-in-height floor of another
    building or the site that covers that spot, in one update. Toast "Added on <floor>" or
    "No floor there to link to".
  - "Link to existing…" works as for stairs.
- **Not in this step:** building names in the visitor floor picker and search (step 6); outdoor or covered
  paths (decision 5).

## Step 6 in detail: visitor page and demo

- **Floor order:** `store.floorsInOrder()` lists the site's floors first, then each building in map
  order, with each building's floors by level. Maps without buildings keep `sortedFloors()`. The
  visitor floor row, the room lists, the start picker and "group by floor" all use it.
- **Floor names:** every visitor surface shows `store.floorTitle()` ("Tower A · 3F", "Site"):
  - floor row
  - section titles
  - place rows ("Café Nomad" over "Mall · 2F")
  - the start line
  - the floor tags in the scene

  Search matches it too, so "mall" finds every place in the Mall.
- **Nearest entrance:** the guessed start is the entrance closest in site distance plus height
  (`toSite`, `floorElevation`), instead of the floor index.
- **No route yet:** visitors see the ground level of the whole place: the site's floors and each
  building's lowest everyday floor.
- **Demo "Riverside Campus"** (`server/riversideSeed.ts`, published as `/v/demo-riverside-campus`):
  - Two office towers and a small mall on a site with a riverside garden path.
  - A skybridge joins the towers on 1F.
  - It uses entrances (doorways), walls, lifts and stairs, categories and short descriptions.
  - All the names are made up.

## Open questions (answered above)

1. **Kinds or stackable modifiers?** Suggest one kind per block (a block is a walkway *or* a shop) with
   its own fields. Stackable modifiers (a shop that is also walkable) are more flexible but harder to
   edit and debug.
2. **How free is nesting?** Suggest fixed rules: layout → building → floor → blocks, groups anywhere
   below a floor; a floor may also sit on the layout (the site). Fully free nesting (a shop inside a
   shop) adds little for way finding.
3. **Walls:** only drawn as blocks, or also a "Walls" switch on a room or floor that puts walls along its
   outline (with a gap for the door)? The switch saves a lot of drawing.
4. **Grid:** keep cells for snapping and routes (suggest yes, cell size per map), or free positions in
   metres with a snap setting?
5. Outdoor vs indoor walking, covered paths (prefer shade)? Suggest later, not in this plan.
6. A theme per building, or one per map? Suggest one per map.
