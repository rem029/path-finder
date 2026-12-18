# 06 · Builder mode: result

Plan: [plan.md](plan.md). Demo: "Demo Builder Yard", `/v/demo-builder-yard`. Built 2026-12-18.

## What was built

- **Fit check (step 1).** `checkFit(map, block)` says whether a block fits where it is: every cell it
  covers is on the floor, and no cell is taken by a block it may not overlap (walkways may sit under
  places; stairs, escalators and lifts only over walkways). `fitMessage` gives the plain reason. A check
  over every demo found 2021 of 2030 blocks fitting; the 9 misfits are real overlaps in Demo oasis.
- **Place (step 2).** The bottom bar's Drag became Place: pick a block and a green or red ghost follows
  the pointer over the site or a building. A click drops it and keeps placing; Esc or right-click stops.
  On touch a tap moves the ghost and Place in the quick bar drops it.
- **Snap and guides (step 3).** The ghost, the Move gizmo (one block, several, a building) and dragging
  snap to the centres and edges of the floor or site, nearby blocks and other buildings within about
  10 px, with an amber guide line. A Snap switch in the bottom bar; Alt held skips it.
- **Quick actions while placing (step 4).** The quick bar docks above the bottom bar: Turn (R; 90°, or
  15° with Snap off), Smaller / Bigger (- / =; 0.5× to 3×), Shape, Stop (Esc), and Place on touch.
  The drop keeps the turn.
- **Drag a placed block (step 5).** With one block selected, drag its middle to move it and 8 handles on
  its outline to stretch it (turned blocks too), with snap. Red snaps back with a message; one Ctrl Z per
  drag. Rooms with walls get an amber door handle: drag it along the walls and round corners;
  double-click it (or Door: Auto in the inspector) for the automatic door.
- **Warnings (step 6).** `findProblems` lists floors with no way in, floors with no stairs, escalator or
  lift to them, and places no route reaches, using the same grids and links as routes. An amber
  "N problems" badge opens the list (a click selects and focuses). Publish shows the count and says
  "Publish anyway"; it is never blocked.
- **Settings (step 7).** A gear in the top bar: Dark / Light editor, labels, hints; Snap, 15° turns,
  arrow-key step, Place or Draw for new blocks; mouse buttons for pan, orbit and look around; metres or
  feet in the inspector and Play directions. Saved in this browser; Reset to defaults.
- **Walking person (step 8).** In Play and on the visitor page a small figure in the route colour walks
  the route at 4 m/s, turns to face the way it goes, rides stairs, escalators and lifts, and waits 1.5 s
  at the end. With reduced motion it stands at the start.
- **Demo (step 9).** "Demo Builder Yard": a makers' yard with two rows of shops snapped edge to edge,
  two turned rooms in a plaza, a scaled walled Timber Shed with its door moved to face the yard, and Tool
  Hall (two floors, stairs and lift, one entrance doorway, a walled Welding Bay with a moved door).

## Where it lives (paths relative to `poc/`)

- `src/core/placement.ts` (`checkFit`, `fitMessage`), `src/core/snap.ts` (`snapRect`, `blockTargets`,
  `buildingTargets`), `src/core/checks.ts` (`findProblems`), `src/core/settings.ts`.
- `src/core/pathfinder.ts`: `reachability(map)`, `buildLinks` pulled out of `findRoute`.
- `src/core/walls.ts`: `roomDoor` reads `Block.door`.
- `src/scene/editorTools.ts`: ghost (`ghostAt`), drag to move and stretch, door handle, snap guides.
- `src/scene/routeView.ts`: the walking figure.
- `src/ui/quickBar.ts` (placing actions), `src/ui/problemsBadge.ts`, `src/ui/settingsPanel.ts`,
  `src/ui/palette.ts` (Place, Snap switch).
- Model: `Block.door?: { side, at }` (types, `validate.ts`, `db.ts` `formJson`, inspector).
- Demo: `server/builderSeed.ts`.

## Decisions (as built)

- Draw stays for walkways and walls; Place is for everything placed by position (decision 1).
- Not allowed = overlapping or off the floor only; touching edge to edge is fine (decision 2).
- The door is stored in the room's own frame (`side`, `at` 0..1), so it turns with the room. A door
  against a wall or another room makes the room unreachable, and the warnings list it.
- Snap works in whole cells, so "centre" is the nearest cell to the centre.
- Settings live in `localStorage` `wayfinder:settings`; the old label, snap, 15° and place-mode keys are
  read once and moved in. The visitor page never reads them and always shows metres.
- The walking figure keeps its heading while riding a lift and only bobs on flat ground.
- **The demo is built by a seed that does what Place does**, not by hand in the browser: every block
  goes through the same `snapRect` (against the floor and the blocks already placed) and `checkFit`, and
  the seed throws if one doesn't fit or if `findProblems` finds anything. Walkways are drawn (decision 1)
  and Tidy runs at the end. Result: 29 blocks, 0 problems.

## Checks

- `npm run typecheck` passes.
- Demo Builder Yard: 0 problems; Timber Shed → Drafting Loft finds a 46 m route through the Hall entrance
  and the stairs, and a step-free one by the lift. On the visitor page the route draws and the figure
  walks it, no console errors.
- Not checked by hand: the walking figure's frame rate on a real phone, and reduced motion live (code
  review only).

## Left for later

- The 9 overlapping blocks in Demo oasis (step 1's check) are still there.
- Plans 07 (layout tree) and 08 (merge blocks) have open questions.
