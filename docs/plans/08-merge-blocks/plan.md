# 08 · Merge blocks: combine touching blocks into one shape (L-shaped rooms, figure-8 rooms)

Status: Done (2026-12-19, branch `plan-08-merge-blocks`). See [result.md](result.md). Demo: `/v/demo-copperleaf-studios`.

## Goal

Build complex rooms from simple ones instead of drawing outlines by hand: draw two rectangles, select
both, Merge, and you have one L-shaped room. Two ovals make a figure-8 room.

1. **Merge.** Select two or more rooms, walkways or obstacles of the same type on the same floor that touch or overlap. The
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
- **One way for every block:** their own outlines (`rawOutline`, before trimming to the floor) are merged as
  polygons with `polygon-clipping` (MIT, no dependencies). Rectangles on whole cells come out exact; ovals,
  triangles, hexagons, rounded corners and turned blocks stay smooth. The merged block is unturned; its box
  is the union's bounds and `points` / `holes` are fractions of that box.
- **Door on custom outlines:** `roomDoor` / `roomWallSegments` (walls.ts) today cut the gap on the box edge
  for unturned rooms; they change to cut it on the outline edge next to the chosen walkway cells.
- Custom-outline blocks keep move, turn and scale as a whole; edge handles and Corners don't apply (as
  today for custom shapes).

## Build order

1. `merge.ts`: `mergeBlocks(map, ids) → Block | reason` with `polygon-clipping`; check script over test
   cases (L, T, a ring with a hole, two touching ovals, a turned block, blocks that don't touch, blocks
   touching only at a corner, wrong types).
2. (Folded into step 1: one polygon merge for every block.)
3. Store action `mergeSelection()` (one `store.update`), quick bar button, Ctrl+M, the "details will be
   removed" confirm in the editor (no browser dialog).
3b. **Select several (asked 2026-12-19, for touch: no Shift or Ctrl on a phone).** A "Select several" toggle in the top bar, next to the transform tools and also shown on phones (`store.multiSelect`, editor UI state, not saved). While on, a tap on a block in the scene or the hierarchy adds or removes it, a tap on empty floor keeps the selection, and blocks don't drag. It turns off with Escape, Play, Draw/Place or a new map; it can be on with nothing selected.
4. Walls and door on custom outlines; route checks into merged walled rooms.
5. Test map "Test · Plan 08: merge blocks", browser check on the public URL, demo map and `result.md`.

## Answers (2026-12-19)

1. **Smooth curves:** yes, add `polygon-clipping`.
2. **Split back:** Ctrl+Z is enough; no Unmerge, the original blocks are not kept.
3. **Types:** rooms, walkways and obstacles (same type only). Points and floor links can't be merged.
