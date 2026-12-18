# 04 · Build helpers: result

Plan: [plan.md](plan.md). Demo: "Demo build helpers", `/v/demo-build-helpers` (built 2026-12-17).

## What was built

- **Tidy walkways** (`T`, the badge in the scene's bottom-right corner, or Floor inspector → Walkways).
  Fills bare floor with walkway and trims walkway hidden under rooms, obstacles, stairs and escalators,
  in one undo step. The toast says what changed; places that still can't be reached are listed and selected.
- **Badge**: "80 bare cells · 21 under blocks · Tidy", only while the active floor has something to tidy.
  Hovering it marks the cells in the scene (blue: to fill, red: to trim).
- **Skip gaps under N cells** (Floor inspector → Walkways): bare patches smaller than this stay bare.
- **Show menu** next to Labels (editor only): a switch per block type, "All" and "Only walkways",
  `Shift 1–6`. Saved per browser. The Show button gets a dot while something is hidden.

## Where it lives (paths relative to `poc/`)

- `src/core/walkways.ts`: `checkWalkways(floor, blocks)` (gaps, cuts, skipped) and `gapRects`. Pure.
- `src/core/pathfinder.ts`: `unreachablePlaces(map, floorId)`, using the route finder's grid and moves.
- `src/core/store.ts`: `walkwayCheck`, `tidyWalkways`, `fillFloorWithWalkway` (shop ring), `hiddenTypes`,
  `setHiddenTypes`, `toggleShow`, `SHOW_TYPES`, the `view` event; `isHiddenInEditor` checks the type.
- `src/ui/tidyBadge.ts`: `runTidy` (shared by the badge, inspector and `T`) and the badge.
- `src/scene/viewport.ts`: the Show menu; `src/scene/mapView.ts`: `showWalkwayPreview`.
- Model: `Floor.walkwayMinGap` (types, `validate.ts` 0–400, `db.ts` column `walkway_min_gap`).
- Demo: `server/buildHelpersSeed.ts`.

## Decisions (as built)

- Shortcuts differ from the plan: `Alt 1–9` already opens saved views, so Show uses `Shift 1–6`; browsers
  reserve `Ctrl Shift W` (close window), so Tidy is `T`.
- The badge floats in the scene's bottom-right corner rather than in the bottom bar, which was already full
  and scrolled sideways once the badge was added.
- The floor inspector's "Fill with walkway" button became a Walkways section (Tidy walkways and Skip gaps)
  shown for every floor, not only for shaped floors. The shop ring still only fills (no trimming).
- New walkway blocks have no name (the hierarchy shows "Walkway"), like drawn ones.
- A cut walkway keeps its block (id, link name) for the first piece; the other pieces are copies with
  every field (name, details, group) and no link name.
- Walkways with a drawn outline (oval, rounded, custom) are never cut. They are named in the toast instead.
- Unreachable means: not reachable on that floor from its screens, stairs or escalators, or from the
  largest walkway area when the floor has none of those.
- Answers to the open questions: walkway on walkway is left alone; Tidy works on the active floor only;
  obstacles on walkway are not gaps.
- Hiding a type deselects those blocks. Drawing a hidden type shows it again.

## Follow-up (2026-12-18)

- **One traced walkway per connected area.** Both Tidy walkways and the shop-ring Fill now merge plain
  walkways and bare floor into a single seamless walkway block per 4-connected walkable area (`src/core/trace.ts`),
  with interior cutouts stored in `Block.holes` (0..1 box fractions like `points`; `validate.ts` allows up to
  200 holes and 2000 points per loop; `db.ts` rounds points and holes to `1e-6`).
- **Kept-clear cells.** Fill and Tidy now leave three zones bare (and trim existing walkway out of them):
  1. **Building footprints** on site floors (all site cells under any building's floors, respecting quarter turns).
  2. **Walled room margins** (the 1-cell ring outside rooms with `walls: true`, except their door threshold cells
     picked by `roomDoor` against the upcoming walkable mask).
  3. **Floor edge strip** (a 1-cell strip along the floor's outer edge).
- **Plain vs kept walkways.** Unnamed, ungrouped, unrotated plain-rectangle walkways (and traced cell-corner custom
  walkways from an earlier Tidy) with no visitor details are merged and re-traced, reusing the id of the largest
  overlapping plain walkway per component. Named, grouped or detailed walkways stay separate; when trimmed, each
  remaining area becomes one traced shape that keeps the block (name, link, details). Rotated and curved
  walkways are still left alone. Already-tidy floors make no edit (no undo entry).
