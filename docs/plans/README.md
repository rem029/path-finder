# Plans

Design notes for bigger changes, written before the code. Each plan is a folder,
`docs/plans/<number>-<name>/`, with:

- `plan.md`: written before the code. What we want, how it fits the current model, the build order,
  open questions. Update its status line as work lands.
- `result.md`: written when the plan is built. What was built, the decisions made on the way
  ("Decisions (as built)"), and the demo map that shows it.

| # | Plan | Status |
|---|------|--------|
| 01 | [Block groups](01-block-groups/plan.md): select many blocks, group them, move and copy them together | Done · [result](01-block-groups/result.md) · demo food hall |
| 02 | [Details on every block](02-block-details/plan.md): title, description, images and more on any block, not only rooms | Done · [result](02-block-details/result.md) · demo souq |
| 03 | [Multiple buildings](03-multiple-buildings/plan.md): everything is a block (layout → building → floor → blocks), per-floor heights, walls, elevators, links between buildings | Done · [result](03-multiple-buildings/result.md) · demo riverside campus |
| 04 | [Build helpers](04-build-helpers/plan.md): tidy walkways with one button (fill gaps, remove walkway under blocks); show/hide blocks by type while editing | Done · [result](04-build-helpers/result.md) · demo build helpers |
| 05 | [Place and turn blocks](05-place-and-turn-blocks/plan.md): rotate blocks and buildings freely or by step, drag blocks from the bottom bar, quick actions on a selected block, doorways inside a building make the door outside | Done ([result](05-place-and-turn-blocks/result.md)) |
| 06 | [Builder mode](06-builder-mode/plan.md): pick a block, carry it over the map (red where it can't go), drop it; drag a block to stretch it; warnings when a place can't be walked into (no doorway, no stairs between floors); your own settings; a walking person on the route | Done · [result](06-builder-mode/result.md) · demo builder yard |
| 07 | [Layout tree](07-layout-tree/plan.md): "Site" becomes "Layout"; each layout level holds its buildings, each building its floors, in the hierarchy and floor switcher; focus on one layout level; a Maps page with previews and archive | Done · [result](07-layout-tree/result.md) · demo lantern quay |
| 08 | [Merge blocks](08-merge-blocks/plan.md): select touching blocks and merge them into one shape (L-shaped rooms, figure-8 rooms), walls and door follow the new outline | Done · [result](08-merge-blocks/result.md) · demo copperleaf studios |
| 09 | [User accounts](09-user-accounts/plan.md): sign in with email and password, forgot and reset password, settings per user, maps per user; a demo account owns today's maps, plus two more accounts | Done · [result](09-user-accounts/result.md) · seed accounts |
| 10 | [Map MCP](10-map-mcp/plan.md): an MCP server so an AI can create, edit, check and publish maps on its own, with screenshots; needs 09 | Planned |

Suggested order: 01 → 04 → 02 → 03 (built as 01 → 02 → 04 → 03; all done). Build helpers are small and help with every map after them. Groups and details are small and self-contained. Buildings change the
data model, the route finder and the visitor page, and are easier once groups exist, because a building's
contents can be moved as one.

## Where things live today (for reference)

Paths are relative to `poc/`.

- Data model: `src/core/types.ts` (`MapData` → `floors[]`, `blocks[]`; a block belongs to one floor).
- Editor state, undo and actions: `src/core/store.ts`.
- 3D scene: `src/scene/mapView.ts`; tools and gizmo: `src/scene/editorTools.ts`.
- Inspector: `src/ui/inspector.ts`; hierarchy: `src/ui/hierarchy.ts`.
- Routes: `src/core/pathfinder.ts` (A* over per-floor cell grids, joined by linked stairs and escalators).
- Storage and checks: `server/db.ts`, `server/validate.ts`.
