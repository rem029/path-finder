# 06 · Builder mode: pick, hover, place; warnings that a place can't be reached; your settings

Status: Done 2026-12-18 ([result](result.md), demo `/v/demo-builder-yard`). Branch `plan-06-builder-mode`. Questions answered; see Decisions. Step 1 built 2026-12-18: `src/core/placement.ts` (`checkFit`, `fitMessage`); 2021 of 2030 demo blocks fit, the 9 misfits are real overlaps in Demo oasis (restrooms and a restaurant over escalators, three entrance rooms overlapping). Step 2 built 2026-12-18: the Drag button is now Place; pick a block and a green or red ghost follows the pointer over the site or a building (`ghostAt` in editorTools.ts), click drops it and keeps placing, Esc or right-click stops; touch taps move the ghost and a Place / Done chip (`src/ui/placeChip.ts`) drops it; dragging from the menu uses the same check. Step 3 built 2026-12-18: `src/core/snap.ts` (`snapRect`, `blockTargets`, `buildingTargets`); the place ghost, the touch ghost and the Move gizmo (one block, several, a building) snap to the centres and edges of the floor or site, nearby blocks and other buildings within about 10 px, with an amber guide line; a Snap switch in the bottom bar (`wayfinder:snap`), Alt held skips it. Step 4 built 2026-12-18: while placing, the quick bar docks above the bottom bar with Turn (R; 90°, or 15° with Snap off), Smaller / Bigger (- / =; 0.5× to 3×), Shape (cycles the outline) and Stop (Esc); on touch it also has Place, replacing the old Place / Done chip (`placeChip.ts` removed); the ghost turns and snaps by its turned outline, and the drop keeps the turn (`addBlock(..., rotation)`). Step 5 built 2026-12-18: with one block selected (Move or Scale), drag its middle to move it and 8 handles on its outline to stretch it (turned blocks too), with snap; red snaps back with a message, one Ctrl Z per drag; the gizmo stays and still moves without the fit check. Rooms with walls get an amber door handle: drag it along the walls and round corners, double-click (or Door: Auto in the inspector) for automatic; new field `door?: {side, at}` (room frame, turns with the room) read by `roomDoor`, so the gap and routes agree; a door against a wall or another room makes the room unreachable (step 6 warns). Step 6 built 2026-12-18: `src/core/checks.ts` (`findProblems`) over a new `reachability(map)` in pathfinder.ts (the same grids, door cells and floor links as routes; `buildLinks` pulled out of `findRoute`), starting from every screen (or the largest walkable area). It gives one line per cut-off floor ("No way in: add a doorway to House 3 · G", "Can't reach House 2 · 1F: add stairs, an escalator or a lift") or per unreachable place. An amber "N problems" badge next to the Tidy badge opens the list (a click selects and focuses). Publish shows the count with Show and says "Publish anyway" / "Update anyway"; it is never blocked. Demos: no problems except Demo build helpers (2 shops left bare on purpose for Tidy). Step 7 built 2026-12-18: a gear in the top bar opens Settings (`src/core/settings.ts`, `src/ui/settingsPanel.ts`), saved in this browser as `wayfinder:settings` (the old label, snap, 15° and place-mode keys are read once and moved in). Look: Dark / Light editor colours (the scene keeps the map theme), labels, hints on/off. Building: Snap, Turn in 15° steps, arrow keys move 1 / 2 / 5 cells, add blocks by Place or Draw. Controls: left drag Pan or Orbit, right drag Look around / Orbit / Pan (Alt swaps, middle always pans; the hint strip follows). Units: metres or feet in the inspector and the Play directions (the map stays in metres; the visitor page always shows metres and never reads these settings). Reset to defaults. Step 8 built 2026-12-18 (agy gemini-4-neon-high): the walker dot in `routeView.ts` is now a small figure in the route colour (capsule body, round head, white face mark) that walks at 4 m/s, turns smoothly to face the way it goes, bobs a little on flat ground, rides stairs, escalators and lifts (keeps its heading on a lift), waits 1.5 s at the end and starts again; with reduced motion it stands at the start and the end pin stays still. Checked on the visitor page (Riverside Campus, Main gate → Wren Studio): walks the path and climbs the South stairs, no console errors; phone frame rate not checked by hand (three small meshes). Step 9 built 2026-12-18 (agy gemini-4-neon-high): "Demo Builder Yard" (`server/builderSeed.ts`), every block snapped and fit-checked like Place, 0 problems; `result.md`. Plan grew 2026-12-18: snap and guides (new step 3) and dragging a room's door (in step 5).

## Goal

Make the editor as easy as a game's build mode: you pick a block, carry it over the map, see straight
away whether it fits, and drop it. After that you can drag the block itself to make it bigger, or turn it,
without hunting for gizmo handles. The editor also says when something you built can't be walked
through, and you get a place for your own settings.

1. **Pick, hover, place.** Pick a block in the bottom bar. It follows the pointer over the site or a
   building as a ghost. Green means it fits; red means it can't go there (it overlaps another block or
   sticks out of the floor). Click or tap to drop it. The ghost stays, so you can drop more of the same.
   Esc or right-click stops.
2. **Snap and guides** (asked 2026-12-18). While placing, moving or stretching, the block snaps to the
   centre and edges of what it sits in, with a thin guide line showing what it snapped to:
   - **Block**: the centre and edges of the blocks around it (line up shops in a row).
   - **Floor**: the centre and edges of the floor.
   - **Building**: a building on the site snaps to the site's centre and to other buildings' edges and centres.
   - **Site**: blocks on the site snap to the site's centre and edges, like a floor.
   One Snap switch in the bottom bar turns it on or off (Alt held = no snap for one move), next to the
   grid snap that is always on. Saved in this browser (decision 4's building defaults).
3. **Quick actions while carrying.** The quick actions bar (plan 05 step 6) also shows on the ghost:
   Rotate (turn 90°, or free with Snap off), Scale (bigger or smaller before dropping), Shape, Cancel.
4. **Drag the block to extend it.** On a placed block, drag an edge or a corner to stretch it (when its
   type can be stretched; markers and screens can't). Drag the middle to move it. Same red / green rule
   while dragging; letting go on red snaps back.
   - **Drag the door of a room with walls** (asked 2026-12-18): the door gap gets a handle; drag it along
     the wall, past a corner onto another side. Today the door goes on the side with the most walkway;
     that stays the default until you move it. Double-click the handle (or "Door: Auto" in the
     inspector) puts it back to automatic.
5. **Warnings when a place can't be walked into.**
   - A building floor with walls and no doorway: "No way in: add a doorway to North Tower · G".
   - A building or site with more than one floor and no stairs, escalator or lift between two floors:
     "Can't reach 2F: add stairs, an escalator or a lift".
   - Places no route can reach (today Tidy already finds these on one floor).
6. **Your settings.** A settings panel for the person using the editor (not the map), saved in this browser.
7. **A walking person on the route** (asked 2026-12-18). In Play and on the visitor page, a simple figure
   walks the route instead of today's walker dot: a capsule body with a round head, in the route colour.
   It walks at a steady pace, faces the way it goes, rides stairs, escalators and lifts to the next floor,
   and waits a moment at the end before starting again. Not realistic on purpose. Reduced motion: it
   stands at the start, no loop.

## How it fits the model

- **Door position: one new room field** (`door?: { side: 'top' | 'right' | 'bottom' | 'left'; at: number }`,
  `at` = 0..1 along that side, in the room's own frame so it turns with the room). Absent = today's automatic
  door. `roomDoor` in `walls.ts` reads it, so the drawn gap and the route finder stay in step. Four places:
  `types.ts`, `validate.ts`, `db.ts` `formJson`, inspector. If no walkway touches the chosen spot the room
  can't be reached; the step 6 warnings list it.
- **Snap: no data model change.** Positions stay whole cells, so "centre" means the nearest cell to the
  centre (half a cell off when the sizes don't divide evenly). Snap targets are worked out from the map
  in one pure function (`src/core/snap.ts`), used by Place, drag-to-move and drag-to-stretch.
- **No data model change for 1–4 otherwise.** The ghost, the fit check and the warnings are editor-only. Blocks
  are stored as today (`x, y, w, h, rotation`).
- **Fit check** (one pure function, `src/core/placement.ts`): a block fits when every cell it covers
  (`blockCellBounds` + `blockCellTest`, plan 05) is inside the floor's outline, and no cell is covered by
  another block that isn't a walkway. Walkways may sit under places (Tidy trims them later); doorways may
  sit on a floor wall; stairs, escalators and lifts may overlap walkways only. The same function is used by
  the ghost, by drag-to-extend and by drag-to-move.
- **Warnings** (one pure function, `src/core/checks.ts`): reads the map and lists problems, each with a
  short text and the block or floor to select. Uses the walkable masks and links the route finder already
  builds, so the warnings and the routes always agree. Shown as one badge in the bottom bar ("2 problems"),
  next to (or replacing) the Tidy badge; clicking a line selects and focuses the thing it is about.
- **Settings**: stored in `localStorage` (`wayfinder:settings`), like the label mode and panel layout
  today, which move into it. Nothing goes to the server, so no login is needed.

## What changes from today

- Today's Draw mode (drag a box to draw any size) and Drag mode (drag from the bar) become one way:
  **Place** (this plan). Drawing a box stays for walkways and walls, where size matters more than position
  (decision 1).
- The Move / Scale gizmo stays for exact work, but you no longer need it: dragging the block moves it,
  dragging its edges stretches it, and the quick bar turns it.

## Build order

Each step ships on its own and keeps every demo working.

1. **Fit check** (`placement.ts`) with a check script over every demo map (every placed block should fit
   on its own map, or the rule is wrong).
2. **Pick, hover, place**: the ghost follows the pointer, green or red, click to drop, stays for more,
   Esc stops. Mouse and touch (touch: drag the ghost, then tap Place in the quick bar).
3. **Snap and guides** (`snap.ts`): targets at block, floor, building and site level, guide lines in
   the scene, the Snap switch (Alt = off for one move). Used by Place now; the gizmo's Move and step 5
   use it too.
4. **Quick actions on the ghost**: Rotate, Scale, Shape, Cancel.
5. **Drag a placed block**: middle moves it, edges and corners stretch it, red snaps back, with snap.
   One `store.update` per drag. Then **drag the door** of a room with walls (the `door` field).
6. **Warnings** (`checks.ts`): no way into a walled building floor, floors with no stairs / escalator /
   lift between them, unreachable places. Badge and list.
7. **Settings panel**.
8. **Walking person** (`routeView.ts`): capsule + sphere head replacing the walker dot, facing along the
   path, changing floors with the route; check on a phone (frame rate) and with reduced motion.
9. **Wrap-up**: a demo map built only with Place, `result.md`.

## Decisions (answered 2026-12-18)

1. **Draw mode: keep both.** Place (carry and drop) for rooms, stairs, screens and other blocks placed by
   position; drawing a box stays for walkways and walls, where size matters more. Place grows out of
   today's Drag mode in the bottom bar.
2. **Not allowed = overlapping only.** Red when the block overlaps another non-walkway block or sticks
   out of the floor. Touching edge to edge is fine; over a walkway is fine (Tidy trims it).
3. **Warnings: badge always, Publish warns.** A badge like the Tidy one whenever there is a problem;
   Publish asks "Publish anyway?" (in the editor, not a browser dialog) but is never blocked.
4. **Settings hold all four groups:** look (theme, label mode, hint strip), building defaults (Snap on by
   default, grid step, Draw or Drag for new blocks), controls (mouse buttons for orbit and pan), units
   (m / ft in the inspector and the directions).
5. **Settings are saved in this browser** (`localStorage` `wayfinder:settings`). Per person waits for accounts.
6. **Walking person: about 3× walking pace (about 4 m/s), in both the editor's Play and the visitor page.**
