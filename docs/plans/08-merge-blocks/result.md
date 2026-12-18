# 08 · Merge blocks: result

Plan: [plan.md](plan.md). Demo: "Demo Copperleaf Studios", `/v/demo-copperleaf-studios`. Built 2026-12-19.

## What was built

- **Merge (steps 1–2).** `mergeBlocks(map, ids)` joins the blocks' own outlines with `polygon-clipping`
  and returns one `shape: 'custom'` block (points and holes as fractions of its box), or a reason it can't.
  Rectangles come out exact; ovals, turned blocks and rounded corners stay smooth. Rings keep their hole.
- **In the editor (step 3).** With two or more touching rooms, walkways or obstacles selected, the quick
  actions bar shows **Merge** (also Ctrl+M). When the other blocks have details, the first press says so
  ("Merge 2 rooms? Annex's details will be removed. Click Merge again.") and a second press within 3 s
  merges. Otherwise it merges at once. One Ctrl+Z undoes it. When Merge can't be used, it is greyed out
  and its tip says why.
- **Select several (step 3b, asked for phones).** A toggle in the top bar: while on, taps on blocks in the
  scene or the hierarchy add or remove them, and blocks don't drag. Escape, Play, Draw/Place or a new map
  turn it off.
- **Walls and door (step 4).** A merged room with walls gets walls along its whole outline, and the gap
  is cut where the door is, next to the walkway, including on the inner corner of an L. Routes go in through it.
- **Demo (step 5).** "Demo Copperleaf Studios", an arts centre on one floor. Every shape that isn't a
  rectangle was made with `mergeBlocks`:
  - Long Gallery is an L with walls and its door on the inner corner.
  - Print Workshop is a T with walls and its door at the foot of the stem.
  - Twin Dome Café is two ovals merged into a figure 8.
  - Courtyard Garden is a ring of four rooms around a lily pond.
  - Ticket Desk is a plain block joined to one turned 30°.
  - The Gallery path walkway and the Fern bed planter are both L shapes.
  - Clay Studio, Frame Shop, Reading Room, Supply Shop, Toilets and the "Studios map" screen are plain
    blocks around them.

## Where it lives (paths relative to `poc/`)

- `src/core/merge.ts` (`mergeBlocks`), `src/core/blockShape.ts` (`rawHoles` exported); check
  `node scripts/checkMerge.ts` (15 cases).
- Store: `mergeSelection`, `mergeCheck`, `mergeQuestion`, `multiSelect` / `setMultiSelect` (`src/core/store.ts`).
- UI: `src/ui/mergeAction.ts` (the second-press state), `quickBar.ts` (Merge), `shortcuts.ts` (Ctrl+M,
  Escape), `toolbar.ts` (Select several), `hierarchy.ts` and `src/scene/editorTools.ts` (taps), `dom.ts` (icons).
- Walls: `roomWallSegments` in `src/core/walls.ts`; check `node scripts/checkWalls.ts` (5 cases).
- Demo: `server/mergeSeed.ts`.

## Decisions (as built)

- **One polygon merge for every block** (`polygon-clipping`, MIT, no dependencies). Step 2 (a separate
  path for curves) was folded into step 1.
- **No new fields.** A merged block is a `custom` block. It has a whole-cell box because `validate.ts`
  rounds x/y/w/h and keeps points in 0..1. It is unturned.
- **The first selected block wins**: its name, colour, height, details and walls are kept. The merged
  room's door is set back to automatic.
- **Ctrl+Z only**, no Unmerge. The original blocks are not kept.
- **Same type only**: rooms, walkways or obstacles. They must be on the same floor and share an edge or
  overlap. Touching only at a corner does not count.
- **The confirm is a second press** on Merge or Ctrl+M within 3 s, shown in a toast, not a browser
  dialog. Its state sits in `mergeAction.ts` so it survives quick bar rebuilds.
- **Select several is editor state**, not saved with the map. It can be on with nothing selected.
- **Door gap at the door cells.** `roomDoor` already put the door next to the real outline. Only the wall
  cut was wrong: it was made at the box edge. It now runs along the door cells, and the tiny wall pieces
  left at the jambs are dropped. Plain and turned rooms are unchanged.

## Checks

- `npm run typecheck` and `npm run build` pass. `checkMerge.ts` 15/15, `checkWalls.ts` 5/5.
- Demo Copperleaf Studios: 0 problems, 16 blocks after Tidy. From the Studios map screen:
  - Ticket Desk 6.2 m
  - Courtyard Garden 12.5 m
  - Long Gallery 24.1 m
  - Twin Dome Café 29.0 m
  - Print Workshop 34.9 m
  - Reading Room 47.2 m
- **Browser, public URL (visitor page).** It shows 10 places in 5 categories with every merged shape
  drawn. The route to Print Workshop is 35 m and goes in at the foot of the T.
- **Browser, public URL (editor).** On "Test · Plan 08 step 5: merge in the editor":
  - Select several, then Gallery + Annex, then Merge showed the details question. A second press gave one
    10×8 Gallery with its walls kept.
  - Ctrl+Z brought both rooms back.
  - Ctrl+M on two ovals merged at once into a figure 8.
  - No console errors.
- **Browser, step 4.** "Test · Plan 08 step 4: walls on merged rooms": the wall gaps are at the inner-corner
  door and the T-stem door, and the Studio → Workshop route goes out through the inner-corner door.
- Not checked by hand: a real phone (Select several was tried with mouse taps only).

## Left for later

- A merged block has no edge handles or Corners (as for any custom shape). Move, turn and scale work.
- Tidy puts walkway under obstacles, including the courtyard's lily pond. It is covered, and visitors
  never see it.
