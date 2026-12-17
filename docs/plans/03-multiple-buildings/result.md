# 03 · Multiple buildings: result

Plan: [plan.md](plan.md). Demo: "Riverside Campus", `/v/demo-riverside-campus`. Built 2026-12-17 to 2026-12-18.

## What was built

- **Tree storage (step 1).** Maps are stored as a tree (layout → building → floor → groups → blocks,
  `MapDoc`). The editor keeps working on the flat `MapData`, and a converter goes both ways. Old maps load
  unchanged, and `check:tree` compares the demo routes before and after.
- **Nested groups and the hierarchy as a tree (step 2).**
  - Groups can hold groups.
  - Rows can be dragged to move blocks.
  - A Base section (position, size, turn, height) sits at the top of the inspector.
- **Buildings and floor heights (step 3).**
  - "Add building" in the hierarchy.
  - A building has a position, a turn and a ground elevation on the site, and its own floors.
  - Each floor can set its storey height.
  - Floors outside any building are on the site.
- **Walls and elevators (step 4).**
  - Wall blocks can be drawn, and a "Walls" switch puts walls along a room's or a floor's outline, with a
    gap for the door.
  - Walls are cut down in Play so rooms stay readable.
  - The elevator (lift) kind joins every floor of its link group. Routes count the lift's wait and ride.
- **Doorways across grids (step 5).**
  - A doorway kind links grids:
    - building entrances, with one doorway on the site and one on the building floor
    - skybridges between two buildings
  - Floor walls open where a doorway crosses them.
  - The inspector has "Add the other side".
  - New step text: "Enter North Tower by …", "Leave by …", "Cross Skybridge to South Tower".
- **Visitor page (step 6).**
  - The floor row, room lists, the start picker, "group by floor", place rows and scene tags all name the
    building ("North Tower · 2F", "Site").
  - Search matches building names too: "arcade" lists every place in The Arcade.
  - Before a route is chosen, visitors see the ground level of the whole place: the site plus each
    building's lowest everyday floor.
  - The guessed start ("From the nearest entrance") uses site distance and height.

## Where it lives (paths relative to `poc/`)

- `src/core/tree.ts`: the tree format and converter.
- `src/core/buildings.ts`: `buildingOf`, `floorsIn`, `floorElevation`, `floorPlacement`, `toSite` /
  `fromSite`, `blockSiteRect`.
- `src/core/walls.ts`: room and floor wall segments, with door and doorway gaps.
- `src/core/pathfinder.ts`: elevator and doorway link groups, and the site-distance heuristic.
- `src/core/store.ts`:
  - `addBuilding`, `floorTitle`, `floorsInOrder`, `addDoorwayOtherSide`
  - the tree moves
- `src/ui/hierarchy.ts` (tree, drag), `inspector.ts` (Base, building and floor sections, doorway
  buttons), `floorToggle.ts` and `playPanel.ts` (building-aware visitor page).
- Model fields:
  - `MapData.buildings`
  - `Floor.buildingId`, `Floor.height`, `Floor.walls`
  - `Block.walls`
  - block types `wall`, `elevator`, `doorway`

  All are checked in `server/validate.ts` and stored only when set.
- Checks: `npm run check:tree`, `node scripts/checkRiverside.ts`.
- Demo: `server/riversideSeed.ts`.

## Decisions (as built)

- **The editor stays flat.** The tree is the storage format; the editor and the route finder keep the flat
  `MapData`. That kept every existing tool working.
- **Fixed nesting.** Layout → building → floor → groups → blocks, and floors may sit on the site.
- **One kind per block.** Cells stay; each map keeps one cell size.
- **Doorway routing.** Every pair in a doorway link group is joined both ways and step-free. The cost is the
  site distance between the two centres, counted as walking, not as a floor change.
  - Linked doorways map by offset, so on a turned building the cost can be off by about a cell.
- **Heuristic across grids.** Grids in the destination's building use the per-floor heuristic. Other grids
  use the straight-line site distance to the destination.
- **Nearest entrance.** Site distance in cells plus 100 × the height difference in metres, so an entrance
  on the same level wins, as before.
- **Visitors' first view.** The site and each building's ground floor, not one floor: one floor alone
  would hide most of a campus.
- **Not built:** outdoor vs covered paths (decision 5), and building names in visitor links.

## Demo: Riverside Campus

A made-up campus on a 70 × 40 site:

- **River walk:** the garden path along the south edge, with the Main gate, the Boathouse café and a
  picnic lawn.
- **North Tower:** G–2F.
- **South Tower:** G–1F, turned 90°.
- **The Arcade:** a small mall on G–1F, with shops, a food corner and escalators.

Each building has an entrance from the River walk, a lift and stairs, and walls. A skybridge joins the two
towers on 1F. All 37 places can be reached from the Main gate, including step-free.

Example routes:
- Main gate → Thread & Loom: 50 m, in by the Arcade entrance and up the escalator.
- Kestrel Room → Wren Studio: 32 m, across the skybridge.
