# 06 · Builder mode: pick, hover, place; warnings that a place can't be reached; your settings

Status: Planned (asked 2026-12-18). Not started; plan 05 is done. Open questions below need answers before step 1.

## Goal

Make the editor as easy as a game's build mode: you pick a block, carry it over the map, see straight
away whether it fits, and drop it. After that you can drag the block itself to make it bigger, or turn it,
without hunting for gizmo handles. The editor also says when something you built can't be walked
through, and you get a place for your own settings.

1. **Pick, hover, place.** Pick a block in the bottom bar. It follows the pointer over the site or a
   building as a ghost. Green means it fits; red means it can't go there (it overlaps another block or
   sticks out of the floor). Click or tap to drop it. The ghost stays, so you can drop more of the same.
   Esc or right-click stops.
2. **Quick actions while carrying.** The quick actions bar (plan 05 step 6) also shows on the ghost:
   Rotate (turn 90°, or free with Snap off), Scale (bigger or smaller before dropping), Shape, Cancel.
3. **Drag the block to extend it.** On a placed block, drag an edge or a corner to stretch it (when its
   type can be stretched; markers and screens can't). Drag the middle to move it. Same red / green rule
   while dragging; letting go on red snaps back.
4. **Warnings when a place can't be walked into.**
   - A building floor with walls and no doorway: "No way in: add a doorway to North Tower · G".
   - A building or site with more than one floor and no stairs, escalator or lift between two floors:
     "Can't reach 2F: add stairs, an escalator or a lift".
   - Places no route can reach (today Tidy already finds these on one floor).
5. **Your settings.** A settings panel for the person using the editor (not the map), saved in this browser.
6. **A walking person on the route** (asked 2026-12-18). In Play and on the visitor page, a simple figure
   walks the route instead of today's walker dot: a capsule body with a round head, in the route colour.
   It walks at a steady pace, faces the way it goes, rides stairs, escalators and lifts to the next floor,
   and waits a moment at the end before starting again. Not realistic on purpose. Reduced motion: it
   stands at the start, no loop.

## How it fits the model

- **No data model change for 1–4.** The ghost, the fit check and the warnings are editor-only. Blocks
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
  **Place** (this plan). Drawing a box stays for walkways and walls, where size matters more than position.
  See open question 1.
- The Move / Scale gizmo stays for exact work, but you no longer need it: dragging the block moves it,
  dragging its edges stretches it, and the quick bar turns it.

## Build order

Each step ships on its own and keeps every demo working.

1. **Fit check** (`placement.ts`) with a check script over every demo map (every placed block should fit
   on its own map, or the rule is wrong).
2. **Pick, hover, place**: the ghost follows the pointer, green or red, click to drop, stays for more,
   Esc stops. Mouse and touch (touch: drag the ghost, then tap Place in the quick bar).
3. **Quick actions on the ghost**: Rotate, Scale, Shape, Cancel.
4. **Drag a placed block**: middle moves it, edges and corners stretch it, red snaps back. One
   `store.update` per drag.
5. **Warnings** (`checks.ts`): no way into a walled building floor, floors with no stairs / escalator /
   lift between them, unreachable places. Badge and list.
6. **Settings panel**.
7. **Walking person** (`routeView.ts`): capsule + sphere head replacing the walker dot, facing along the
   path, changing floors with the route; check on a phone (frame rate) and with reduced motion.
8. **Wrap-up**: a demo map built only with Place, `result.md`.

## Open questions

1. **Draw mode**: should Place replace Draw for every block, or stay beside it (Place for rooms, stairs,
   screens…; Draw a box for walkways and walls)?
2. **What counts as "not allowed"**: is a room overlapping a walkway fine (Tidy trims it), or red too?
   Can two rooms touch edge to edge (yes, I'd say), and can they overlap at all (no)?
3. **Warnings**: always shown as a badge, or only when you press Play / Publish? Should Publish be
   blocked when there is a problem, or only warn?
4. **Settings: what goes in them?** Ideas: theme (light / dark), Snap on by default, grid step, label
   mode, show the hint line, units (m / ft), mouse buttons for orbit and pan, language later. Or did you
   mean settings for the whole map (name, cell size, floor height), which today live in the inspector?
5. **Settings per person or per browser?** The editor has no login yet, so per browser is the simple
   choice. Per person needs accounts first (a separate plan).
6. **Walking person**: how fast should it walk (real walking pace, about 1.4 m/s, or faster so long routes
   don't drag)? Should it also show in the editor's Play, or only on the visitor page?
