# 05 · Place and turn blocks: result

Plan: [plan.md](plan.md). Demo: "Demo Crescent Lane", `/v/demo-crescent-lane`. Built 2026-12-18.

## What was built

- **Cell bounds (step 1).** `blockCellBounds(b)` gives the box of cells a block can touch, turned or not.
  Every loop over a block's cells (route finder, walls, walkways, store, tools, scene, seeds) uses it with
  `blockCellTest`, so routes, walls and the scene always agree. A check script showed every demo route
  unchanged.
- **Block rotation (step 2).**
  - `Block.rotation` in degrees clockwise (−180 to 180), absent = 0. `x, y, w, h` stay the block's own
    size, around the same centre.
  - The inspector's Base section has Rotation, Snap (15° steps, on by default) and Turn 90°.
  - Meshes, room walls and door gaps turn with the block; labels stay upright.
- **Rotate gizmo (step 3).** `E`, around the vertical axis only, with Snap. Several selected blocks turn
  together around the selection's centre, in one undo step.
- **Floating bottom bar (step 4).** Mode (Draw / Drag), one Blocks button with a menu in sections,
  Shape, and the floor switcher. In Drag mode a block is dragged from the bar into the scene: a ghost of
  its default size follows the pointer and turns red where it can't go. Mouse and touch. On phones the
  bar wraps to two rows so Move, Scale and Rotate stay in view. Obstacles now block every cell they touch.
- **Building rotation (step 5).** `Building.rotation` at any angle (old `turn` read as `turn × 90`).
  `toSite` / `fromSite` use real angles; doorways pair by the site point under their centre. The
  building inspector has Rotation, Snap and Turn 90°; the gizmo turns buildings too. In the editor the
  floor list opens from the floor name in the bar, grouped as Site, then each building with ▼ ▲.
- **Quick actions bar (step 6).** A small bar next to the selection in the scene, following the camera:
  Move, Scale, Rotate (with Snap while rotating), Duplicate, Group / Ungroup, "Add on <floor>" for
  stairs, escalators and lifts, Delete. For a building or building floor: Move, Rotate, Add floor.
  Hidden in Play, while dragging the gizmo, and never on the visitor page.
- **One entrance doorway (quick fix, replaces step 7).** A building's entrance is one doorway in its
  floor's wall. The route finder joins it to the same-height floor outside by itself (nothing is saved).
  Doorways on building floors stay on the nearest wall, along it, wherever they are dragged.
- **Demo (step 8).** "Demo Crescent Lane": shops turned along a curved lane and Lantern Hall, a
  two-floor building turned 25° with one Main door.

## Where it lives (paths relative to `poc/`)

- `src/core/blockShape.ts`: `blockCellBounds`, turned outlines in `blockCellTest` / `blockCellFull`.
- `src/core/buildings.ts`: `buildingRotation`, `rotTrig`, `toSite` / `fromSite` with angles,
  `floorCoversSitePoint`, `placeAroundCentre`.
- `src/core/pathfinder.ts`: `withEntrances` / `entranceOutside` (phantom outside door for an unlinked
  building doorway on the wall).
- `src/core/walls.ts`: `doorwayOnWall`, `floorOutlineSegments`; `src/core/store.ts`: `snapDoorways`.
- `src/scene/editorTools.ts`: rotate gizmo, drag-from-bar ghost; `src/ui/palette.ts`: the bottom bar;
  `src/ui/floorToggle.ts`: grouped floor list; `src/ui/quickBar.ts`: quick actions bar.
- Model: `Block.rotation`, `Building.rotation` (types, `validate.ts` clamps and rounds to 0.5°, `db.ts`).
- Demo: `server/crescentSeed.ts`.

## Decisions (as built)

- `turn` on triangles and hexagons is kept (it orients the shape inside its box) and `rotation` turns the
  whole block on top of it; converting `turn` to `rotation` would break triangles where w ≠ h.
- A building turns around its centre, and x, y stays the top-left of its turned footprint (as with
  `turn` before). A half-cell tie rounds so four 90° turns come back to the start.
- Tidy makes one walkway per connected area; on walled floors it fills up to the walls (no gap strip).
- **Step 7 changed (asked 2026-12-18).** The planned "doorway inside a building also makes the door
  outside" (two linked doorways) was built and then dropped: the user wanted one doorway that belongs to
  the building. So an entrance is one doorway in the wall, joined to the outside by the route finder.
  Building-floor doorways have no free rotation; they follow the wall. Old maps with linked pairs work
  as before. An unlinked doorway on an upper floor with nothing beside it says "Not linked yet: link it
  to a doorway on the next building."
- The quick bar sits above the selection's outline on screen, below it when there's no room, and is
  pinned to the top when the selection fills the view.
- Shift flipping Snap while dragging the rotate gizmo is built but was not tested by hand.

## Step 9: design review (2026-12-18)

The impeccable critique of the editor scored 25/40 (snapshot in `poc/.impeccable/critique/`, not in git).
All five issues it found were fixed:
- The quick bar keeps clear of the view cube (moves left of it, or below it), and the cube is drawn above
  the bar (`quickBar.ts` `position()`, `.view-cube` z-index 12).
- Draw / Drag in the bottom bar is only filled while a block is being placed; otherwise the chosen one is
  shown quietly, so it no longer looks like the current tool (`palette.ts` `syncMode()`).
- A pan glides at most 1200 px/s (was 2500), and a "Show map" button appears when the map is fully out of
  view; it fits the map back (`cameraController.ts`, `viewport.ts` `syncShowMap()`).
- On touch or narrow screens the editor's keyboard hint strip is hidden, and the bottom bar stays on one
  row (names shrink, the block name goes icon-only under 560px) instead of wrapping or being cut off.
- Escape closes an open Show or Labels menu first (focus goes back to its button) instead of clearing
  the selection.
- The automated detector ran on the source files only (0 findings); it could not run on the live page
  (the browser can't reach the container's localhost).

## Walkway fix (2026-12-18, after step 9)

- Tidy no longer keeps a bare 1-cell strip outside walled rooms (it cut 2-wide halls between walled rooms into
  unreachable pieces). Walkway now runs up to room walls; the walls still make routes use the door.
- Demo Crescent Lane: the lane is one curved walkway (was 7 turned pieces) and the seed runs Tidy on every floor, so
  each open area is one walkway (was 71 on the site). Loom Loft on 1F now fills the corner that no route reached.

## Left for later

- From the review, not fixed: "228 overlapping" on the site floor reads like an error; "Persp" is jargon;
  the palette number keys don't follow the list order; a click on a room on another floor selects the
  floor first; keyboard focus doesn't move to the quick bar on selection.
- Plan 06 (builder mode) has open questions.
