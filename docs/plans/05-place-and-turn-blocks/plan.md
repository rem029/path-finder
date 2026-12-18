# 05 · Place and turn blocks: drag from the bar, quick actions, any-angle rotation, automatic doorways

Status: Done 2026-12-18. Steps 1–9 built (step 7 replaced by the one-entrance-doorway fix; the step 9 design review fixes are listed in [result.md](result.md)). Steps 1–6: (bounds, block rotation, rotate gizmo `E`, floating bottom bar with Draw / Drag, building rotation, quick actions bar). On phones the bar wraps to two rows so Move, Scale and Rotate stay in view. In the editor the floor list (with the eyes) opens from the floor name in the bar instead of floating over the scene, grouped as Site, then each building with its floors; each group has ▼ ▲ to step floors (or jump into that building at its ground floor). Play and the visitor page keep it as before. Step 5: a building turns around its centre (Rotation field, Turn 90°, rotate gizmo), and x, y stays the top-left of its turned footprint, as with `turn` before; a half-cell tie rounds so four 90° turns come back to the start. Deviation: `turn` on triangles and hexagons is kept (it orients the shape inside its box) and `rotation` turns the whole block on top of it; converting `turn` to `rotation` would break triangles where w ≠ h.

**Handover (2026-12-18):** steps 1–6 committed (a2f07e6). Quick fix after step 6 (asked 2026-12-18, replaces part 5 below): a building's entrance is ONE doorway on its floor's outline; the route finder joins it to the same-height floor outside by itself (`withEntrances` in pathfinder.ts, nothing saved); doorways on building floors stay on the nearest wall, along it, with no free rotation; Tidy fills walkway up to the walls on walled floors. Old linked pairs work as before. So step 7 is done by this fix. Step 8 done: demo "Demo Crescent Lane" (`/v/demo-crescent-lane`, `server/crescentSeed.ts`) and `result.md`. Step 9 done: design review (25/40) and its five fixes. Test map: "Test · Entrance doorways".

## Goal

1. **Rotate any block and any building**, freely or in steps (e.g. a shop turned 25° to follow a curved
   street, or a building that sits at an angle on its site).
2. **Drag blocks from the bottom bar into the scene.** Press a block in the bar (Room, Walkway,
   Stairs…), drag it onto the floor and let go: a block of the default size is placed there.
   Clicking a block in the bar to draw it stays as it is.
3. **Quick actions on a clicked block.** When a block is selected in the scene, a small floating bar
   shows next to it with Move, Scale, Rotate and the other common actions. It works by touch (iPad) as
   well as with a mouse, so you don't need the top toolbar or shortcuts.
4. **A doorway drawn inside a building also makes the door in the floor outside**, so an entrance is one
   step, wherever in the building it is drawn.

## Decisions (answered 2026-12-18)

1. **Rotation: free and by step.**
   - The rotate gizmo and the Inspector have a "Snap" switch (15° steps), on by default.
   - With Snap off the angle is free. Shift flips the switch while dragging.
   - Turn 90° stays as a quick button.
2. **Several blocks rotate as a group** around the selection's centre, like Figma.
3. **Quick actions:**
   - Move, Scale, Rotate, Duplicate, Delete.
   - **Group** / **Ungroup**.
   - For stairs, escalators and lifts, **Add on floor above** / **Add on floor below**.
4. **Doorway inside a building:**
   - Drawing it also creates the door on the floor outside at the same spot (usually the site).
   - If it was drawn away from the building's edge, it first moves to the nearest edge, so the door is in
     the building's wall and the outside door can be reached.
5. **Buildings rotate like blocks: free or by step.** Not every building sits square to the site, so the
   90° buttons become a Rotation field with the same Snap switch.

## Today

- A block is an axis-aligned box of cells: `x, y, w, h` on its floor's grid. Triangles and hexagons have
  `turn` (0–3 quarter turns); every other shape can only swap W and H.
- Buildings have `turn` (0–3). `toSite` / `fromSite` (`src/core/buildings.ts`) map cells between a
  building floor and the site with quarter turns only.
- Cells a block covers come from `blockCellTest` / `blockCellFull` (`src/core/blockShape.ts`), which
  already handles ovals, triangles, hexagons and custom outlines inside the block's box.
- About 25 places loop over `x … x + w, y … y + h` and assume the block stays inside that box:
  - `pathfinder.ts` (5)
  - `walls.ts` (2)
  - `walkways.ts`
  - `store.ts` (2)
  - `editorTools.ts` (2)
  - `mapView.ts`
  - `inspector.ts`
  - `buildings.ts`
  - `ring.ts`
  - `tree.ts`
  - the seeds
- The bottom bar (`src/ui/palette.ts`) only has click-to-draw. The Move / Scale gizmo
  (`editorTools.ts`, three.js `TransformControls`) is picked from the top toolbar (`W`, `R`). Buildings
  can be dragged with the Move tool (built 2026-12-18).
- New doorways auto-link only to a floor of another container at the same height under the doorway's
  centre (`addDoorwayOtherSideIn`, limit 0.5 m).

## 1 · Rotation for blocks

**Model.** A new block field, `rotation?: number`, in degrees clockwise, in the range −180 to 180.
Absent = 0, so old maps load unchanged.
- `x, y, w, h` stay the block's own size before turning, around the same centre. Turning a block
  never changes its size.
- `turn` on triangles and hexagons is read as `turn × 90` into `rotation`; new saves write `rotation`.
- It touches the four usual places:
  - `types.ts`, with a doc comment
  - `validate.ts`: clamp to −180–180 and round to 0.5°
  - `db.ts` `formJson`: stored only when set
  - the inspector

**Cells.** The block covers a cell when the cell's centre is inside the turned outline (for walkways and
connectors: any part, like curved edges today).
- One helper, `blockCellBounds(b)`, gives the box of cells the turned outline can touch.
- Every `x … x + w` loop above switches to it plus `blockCellTest`. This is most of the work and must
  be done everywhere, or routes and walls will disagree with what the scene shows.
- A check script compares every demo map's routes before and after (all blocks unrotated): they must
  match exactly.

**Scene.**
- Block meshes turn around their centre (`mesh.rotation.y`).
- Labels stay upright.
- Room walls follow the turned outline, and the door gap turns with it.

**Editor.**
- The Base section gets a Rotation field (degrees), the Snap switch and Turn 90°.
- The gizmo gets a rotate mode (`E`): around the vertical axis only, snapping to 15° when Snap is on.
- Several selected blocks turn together around the selection's centre. Each block's position and its
  own rotation change, in one undo step.

**Routes.** Nothing new in the route finder: it already works on cells. A turned walkway is a staircase
of cells along its edge, which is fine for walking.

## 2 · Rotation for buildings

**Model.** `Building.rotation?: number`, in degrees, the same as blocks.
- The old `turn` (0–3) is read as `turn × 90`; absent = 0.
- The building's position stays the top-left corner of its footprint before turning. It turns around
  that point, as today.

**Maths.** `toSite` / `fromSite` become a real rotation (cos and sin) instead of four quarter-turn cases.
The route finder already joins grids only through doorways, with the cost being the site distance
between their centres. That works at any angle, and so does the heuristic.

**Doorways at an angle.** A turned building's cells no longer sit on site cells.
- Pairing a doorway with its other side ("covering the same site cells") becomes "the other side
  covers the site point under the doorway's centre".
- "Add the other side" and the auto-link (part 5) round the outside door to the nearest site cells.
- Floor walls still open where a doorway crosses the outline.

**Scene and editor.**
- Building groups use `rotation.y` from the angle.
- The building inspector's 0° / 90° / 180° / 270° buttons become a Rotation field with Snap and Turn 90°.
- The building gizmo gets the rotate mode too.

## 3 · A floating bottom bar: Mode, Blocks, Shape (asked 2026-12-18)

The row of ten block buttons becomes one small floating bar at the bottom centre of the scene, so
there is less to scan. From left to right:
- **Mode**: **Draw** or **Drag**, a two-button switch.
  - Draw: pick a block, then drag a box on the floor to draw it at any size (as today).
  - Drag: press the Blocks button and drag it into the scene. A ghost of the block (default size for
    its type) follows the cell under the pointer on the active floor and turns red where it can't go.
    Letting go places it there in one `store.update` (one Ctrl Z) and selects it; letting go outside
    the scene cancels. Pointer events, so it works by touch on an iPad. Screens and markers place one cell.
    Doorways placed this way auto-link like drawn ones (part 5).
- **Blocks**: one button showing the current type (swatch and name). It opens a menu in sections:
  - Places: Room, Screen, Marker
  - Paths: Walkway, Doorway
  - Between floors: Stairs, Escalator, Elevator
  - Barriers: Obstacle, Wall

  The number keys 1–0 still pick a type and start drawing.
- **Shape**: rectangle, oval, triangle, hexagon (today's shape picker), hidden for screens and markers.
- **Floor switcher**: ▼ Ground floor ▲, as today.
- **On phones**: Move, Scale, Rotate stay in the bar.

The hint line stays, just above the bar. The bar never shows on the visitor page or in Play.

## 4 · Quick actions on a selected block

A small floating bar above the selected block, in screen space, following it as the camera moves.
- **Move**, **Scale** and **Rotate** switch the gizmo mode. With Rotate active, the bar also shows the
  Snap switch.
- **Duplicate** places a copy one cell to the side.
- **Group** (several blocks) or **Ungroup** (a group).
- For stairs, escalators and lifts, **Add on floor above** and **Add on floor below**, as in the
  Inspector.
- **Delete**.

How it behaves:
- Icons with short tooltips; big enough targets on touch screens.
- It hides while the gizmo is dragging and in Play, and there's never one on the visitor page.
- For several selected blocks: the same bar at the selection's centre (no Scale).
- For a selected building or building floor, a small version: Move, Rotate, Add floor.
- It doesn't replace the top toolbar or the shortcuts (`W`, `R`, new `E` for rotate).

## 5 · Doorway inside a building makes the door outside

Today's rule stays: a new doorway over a same-height floor of another container links to it right away.
New, for a doorway drawn or dropped on a building floor:
1. **Away from the edge:** it moves to the nearest point of the floor's outline, so it sits in the
   building's wall. The toast says so, and one Ctrl Z undoes everything.
2. **The door outside:** the matching doorway is made on the floor outside at the same spot, at the same
   height (usually the site), and the two are linked. The floor wall opens there.
3. **Nothing outside at that height** (an upper floor with no floor beside it): it stays unlinked. The
   Inspector says "Not linked yet: draw the other end on the next building, then link them". This is how
   a skybridge starts.

All of it is one `store.update` with the drawing.

## Build order

Each step ships on its own and keeps every demo working.

1. **Cell bounds refactor, no behaviour change.**
   - `blockCellBounds` everywhere.
   - The check script proves every demo route is unchanged.
2. **Block rotation in the model and scene.**
   - The field, `validate`, `db`, the inspector Rotation field with Snap and Turn 90°.
   - Meshes, cells, walls.
   - `turn` read as `rotation`.
3. **Rotate gizmo mode** (`E`), with Snap, Shift, and group rotation around the centre.
4. **Floating bottom bar** (part 3): Mode (Draw / Drag), Blocks menu, Shape, floor switcher; drag from the bar
   with mouse and touch.
5. **Building rotation.**
   - `toSite` / `fromSite` with real angles; doorway pairing by site point.
   - The building inspector and gizmo.
   - The check scripts (Riverside, Oasis) still pass at 0°, and pass again with a building turned 25°.
6. **Quick actions bar** (blocks, groups, connectors, buildings).
7. **Doorway inside a building**, as in part 5.
8. **Wrap-up.**
   - A demo map with a building turned at an angle and turned shops along a curved street, placed with
     drag and drop.
   - `result.md`.
9. **Design review of the editor UI** (asked 2026-12-18): run the impeccable plugin over the whole editor
   (top bar, hierarchy, inspector, bottom bar and its menus, gizmos, quick actions bar). Snapshots go in
   `poc/.impeccable/` (not in git). Fix what it finds that fits this plan; anything bigger becomes a new plan.

## Open questions

None left. New ones go here as the build finds them.
