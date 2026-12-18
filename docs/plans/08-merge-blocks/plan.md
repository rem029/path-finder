# 08 · Merge blocks: combine touching blocks into one shape (L-shaped rooms, figure-8 rooms)

Status: Planned (asked 2026-12-18). Not started. Open questions below need answers before step 1.

## Goal

Build complex rooms from simple ones instead of drawing outlines by hand: draw two rectangles, select
both, Merge, and you have one L-shaped room. Two ovals make a figure-8 room.

1. **Merge.** Select two or more blocks of the same type on the same floor that touch or overlap. The
   quick actions bar shows **Merge** (also Ctrl+M). The result is one block with the combined outline.
2. **What the merged block keeps:** the first selected block's name, colour, height, details and walls.
   The others' names and details go; Merge says so first when the others have any ("Merge 2 rooms? Kitchen's
   details will be removed."). One Ctrl+Z undoes it.
3. **Walls and door.** A merged room with walls gets walls along its whole outline, and its door goes on
   the outline edge that faces the walkway (not on the outer box, which on an L shape can be an inner
   corner).
4. **Not allowed** (Merge greyed out with a tip): different types, different floors, blocks that don't
   touch, screens and markers (points), stairs / escalators / lifts / doorways (they link to other floors).

## How it fits the model

- **No new fields.** A merged block is a block with `shape: 'custom'`, `points` and maybe `holes` (0..1 of
  its box), which the model, `validate.ts`, `db.ts`, the renderer, walls and the route finder already
  handle (Tidy makes walkways this way, `trace.ts` / `walkwayFromTrace`).
- **Grid blocks** (unturned rectangles): merged cell by cell with `traceMask`, exact.
- **Curved or turned blocks** (ovals, triangles, hexagons, rounded corners, any rotation): their outlines
  (`blockOutline`) are merged as polygons, so curves stay smooth. This needs a small polygon-union library
  (open question 1); without it they are merged by cells and curves come out stepped.
- **Door on custom outlines:** `roomDoor` / `roomWallSegments` (walls.ts) today cut the gap on the box edge
  for unturned rooms; they change to cut it on the outline edge next to the chosen walkway cells.
- Custom-outline blocks keep move, turn and scale as a whole; edge handles and Corners don't apply (as
  today for custom shapes).

## Build order

1. `merge.ts`: `mergeBlocks(map, ids) → Block | reason`, cell merge for grid blocks; check script over
   test cases (L, T, U with a hole, two touching ovals, blocks that don't touch).
2. Polygon merge for curved and turned blocks (after question 1).
3. Store action `mergeSelection()` (one `store.update`), quick bar button, Ctrl+M, the "details will be
   removed" confirm in the editor (no browser dialog).
4. Walls and door on custom outlines; route checks into merged walled rooms.
5. Test map "Test · Plan 08: merge blocks", browser check on the public URL, demo map and `result.md`.

## Open questions

1. **Smooth curves:** OK to add a small polygon-union library (for example `polygon-clipping`, MIT, no
   dependencies) so merged ovals stay round? Or keep it library-free and accept stepped curves?
2. **Split back:** is Ctrl+Z enough, or do you want an "Unmerge" later (the original blocks are not kept)?
3. **Walkways too?** Tidy already merges walkways; should Merge also work on walkways, obstacles and walls,
   or only on rooms?
