# 04 · Build helpers: tidy walkways (fill gaps, clear overlaps), show/hide by type

Status: Done (demo: "Demo build helpers", `/v/demo-build-helpers`). What was built: [result.md](result.md)

## Goal

Two small things that make laying out a floor faster:

1. **Tidy walkways.** After placing shops, some floor is left with no walkway: a cell between two shops, a
   strip along a curved wall, a corner. Visitors can't be routed across bare floor, so a place next to
   a gap can end up unreachable. And the other way round: a shop drawn on top of a walkway leaves walkway
   hidden under it (extra blocks, a hall that looks walkable in the hierarchy but isn't). One button
   fills the gaps with walkway **and** removes walkway from cells a room or other block already covers.
2. **Show/hide by type.** While editing, switch block types on and off: walkways, rooms,
   obstacles, stairs and escalators, screens, markers. Hide the walkways to see the shop layout clearly,
   or hide everything but walkways to check the paths.

## Today

- `store.fillFloorWithWalkway(floorId)` already exists. It fills every cell of the floor outline that no
  block covers, merged into rectangles (`maskToRects`). It is only reachable from the floor inspector and
  the Shop ring section, so it's easy to miss.
- Floors can be hidden (hierarchy eye) and groups can be hidden in the editor (plan 01), but there's no
  way to hide a block type.
- Labels have their own menu in the scene (`Labels`), next to `Persp` and `Fit`.

## 1 · Tidy walkways: fill gaps and clear overlaps

**Finding gaps.** A gap is a cell inside the floor outline (`cellTouchesFloor`) that no block covers
(`blockCellFull`, so walkway also runs under the curved edges of shaped shops). This is what
`fillFloorWithWalkway` does today. Gaps are counted with a short debounce after each change, on the
active floor only.

**Finding overlaps.** An overlap is a walkway cell that another block fully covers (`blockCellFull`, the
same rule as gaps, so walkway stays under the curved edges of shaped shops and round tables). Covering
blocks: rooms, obstacles, stairs and escalators. **Screens and markers don't count**: they are pins that
stand on a walkway on purpose. Walkway on walkway isn't changed here.

**Where the button lives.**
- A small badge in the scene's bottom bar: "12 gaps · 3 overlaps · Tidy" (only the parts that apply).
  It shows only when the active floor has gaps or overlaps; click it to tidy. Hover shows gaps as a soft
  striped overlay and overlaps in a warning tint, so you can see what will change before you click.
- The same action in the floor inspector (the existing "Fill with walkway" button, renamed "Tidy walkways").
- Shortcut: Ctrl Shift W (tidy walkways on the active floor).

**What gets added.**
- Walkway blocks named "Walkway", merged into as few rectangles as possible.
- Single cells squeezed between two blocks count too (that's the usual miss).

**What gets removed.**
- Each walkway that overlaps is cut back to its free cells, merged into as few rectangles as possible
  (`maskToRects`). A walkway left with no free cells is deleted.
- Pieces keep everything of the original: label, colour, group, and details from plan 02 (a named
  "Palm Promenade" stays named, so directions still mention it). If a cut splits one walkway into
  several, they all carry the same name and details.
- Walkways with a custom outline (oval, triangle, custom points) are cut only where whole cells are
  covered; if cutting would change their shape, they are left alone and listed in the toast instead.

**One step.** Fill and clear run together as one undo step, with a toast:
"Filled 12 gaps with 4 walkway blocks · cleared walkway under 3 blocks". Undo restores everything.
- Option (in the floor inspector): "Ignore gaps smaller than N cells" (default 0), for floors where a
  few bare cells are on purpose, such as a void or a planter.

**Warnings.** After a fill, places that still can't be reached from the floor's first screen or
connector are listed in the toast ("2 places still unreachable: Book Nook, Spice Route"), with a
click to select them. This uses the existing route finder.

## 2 · Show/hide by type

**Control.** A "Show" menu in the scene toolbar, next to `Labels`, with a checkbox per type:

| Toggle | Types |
|---|---|
| Walkways | walkway |
| Rooms | room |
| Obstacles | obstacle |
| Stairs & escalators | stairs, escalator |
| Screens | kiosk |
| Markers | marker |

Plus "Show all" and "Only walkways" quick buttons. Number keys are taken (they pick the draw tool),
so the shortcut is Alt 1–6 to toggle each type.

**Behaviour.**
- Editor only. The visitor page and Play mode always show everything.
- Saved per browser (localStorage), not in the map: it's a working view, like the camera.
- Hidden blocks are not drawn, can't be clicked, and are skipped by box select, Ctrl A, and the
  hierarchy filter (rows stay listed but dimmed, with a "hidden by Show filter" hint, so nothing seems
  to have disappeared).
- Drawing a block of a hidden type turns that type back on, so you can see what you draw.
- When any type is hidden, the Show button shows a dot, so it's clear the view is filtered.
- Same path as hidden groups: `mapView.applyStyles` decides visibility through one helper,
  `store.isHiddenInEditor(b)`, which gains the type check.

## Build order (tidy walkways reuses the gap mask)

1. Store: `hiddenTypes: Set<BlockType>` (localStorage), `toggleType`, `showAll`. Extend
   `isHiddenInEditor`; emit a `view` event so the scene and hierarchy refresh.
2. Scene "Show" menu (reuse the Labels menu pattern), Alt 1–6, the dot on the button.
3. `store.walkwayCheck(floorId)`: the gap mask and the overlap mask with counts, shared with
   `fillFloorWithWalkway`, plus the minimum-size option.
4. `store.tidyWalkways(floorId)`: fill gaps and cut overlapping walkways, in one `store.update`.
5. Badge, hover overlay, Ctrl Shift W, toast with unreachable places.
6. Demo: "Demo build helpers", a floor with shops placed but walkway gaps left on purpose and a few
   shops drawn on top of a hall walkway, so Tidy walkways and the Show menu can be tried right away.

## Open questions

- Should two walkways overlapping each other also be merged by Tidy? (Suggest: not now; they are harmless
  for routes, and merging could lose a name.)

- Should Fill gaps also run on every floor at once (a "Fill all floors" in the map inspector)?
- Should obstacles that sit on walkway (benches, tables) count as gaps underneath? (Suggest: no,
  they block the cell, like today.)

Answers (2026-12-17, going with the suggestions):
- Overlapping walkways: Tidy leaves them alone for now.
- Fill all floors: not now; Tidy works on the active floor only (KISS, can be added later).
- Obstacles on walkway: not gaps; they keep blocking their cells.
