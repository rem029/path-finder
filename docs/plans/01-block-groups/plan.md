# 01 · Block groups

Status: Done (demo: "Demo food hall", `/v/demo-food-hall`). What was built: [result.md](result.md)

## Goal

Work with many blocks at once, like Unity's multi-select and parent objects:

- Select several blocks (Shift-click, Ctrl-click, drag a box on the floor, or Ctrl A on a floor).
- Move, delete, duplicate, copy and paste the whole selection.
- Save a selection as a named **group** ("Food court", "North wing shops") that shows in the hierarchy
  and can be selected, hidden, moved, copied or pasted again as one.
- Paste properties onto every selected block at once.

## Today

- Selection is a single item: `store.selection` is `{ kind: 'block' | 'floor', id } | null`.
- Duplicate, copy/paste and copy/paste properties work on one block.
- The gizmo (`editorTools.ts`) attaches to one mesh.

## Model

```ts
// types.ts
interface BlockGroup {
  id: string;
  name: string;
  floorId: string;        // groups stay on one floor (multi-floor groups: later, if ever)
  hidden?: boolean;       // editor only: hide while working on what's under it
}
interface Block { /* … */ groupId?: string | null }
interface MapSettings { /* … */ groups?: BlockGroup[] }   // as built: in the settings JSON
```

As built: groups live in `settings.groups` and a block's `groupId` in the blocks table's `form`
JSON, so no migration was needed. `validate.ts` drops unknown `groupId`s, groupIds whose floor
doesn't match, and groups left with no blocks; the store prunes empty groups after every change.
Hierarchy fold state is kept in the panel, not saved.

```
```

- A block is in at most one group. Groups don't nest (keep it flat; revisit if people ask).
- Store: `groups` in the map's settings JSON or a new `groups` table. A table is cleaner for renames and
  deletes; the settings JSON is enough for a proof of concept. Either way `validate.ts` drops
  `groupId`s that point at nothing.

Selection becomes a list:

```ts
type Selection =
  | { kind: 'block'; id: string }         // as built: one block keeps its own kind
  | { kind: 'blocks'; ids: string[] }     // two or more blocks
  | { kind: 'group'; id: string }         // a whole group (acts like its blocks)
  | { kind: 'floor'; id: string }
  | null;
```

`selectedBlock()` stays (the one block, or null when several or a group are selected), so existing code
keeps working; `selectedIds()` / `selectedBlocks()` give every selected block.

## Editor

**Selecting**
- Click: select one. Shift- or Ctrl-click: add or remove. Ctrl A: every block on the active floor.
- Box select: drag on empty floor with the Move tool while holding Shift (plain drag keeps panning).
- Hierarchy: Shift-click for a range, Ctrl-click to add; clicking a group selects all its blocks.

**Moving and sizing**
- Gizmo sits at the centre of the selection's bounding box; moving shifts every block by whole cells.
- Scale with a multi-selection: scales positions and sizes from the box's corner, rounding to cells.
  (Custom outlines stretch with their block, so curved shops scale fine.)
- Arrow keys nudge the selection one cell (Shift: five).

**Inspector with several blocks**
- Header: "5 blocks" plus the types involved.
- Fields that all blocks share show their value; mixed values show "—" and setting one applies to all
  (colour, height, shape, corners, trim, category).
- Actions: Group (Ctrl G), Ungroup (Ctrl Shift G), Duplicate, Copy, Paste properties, Delete.

**Groups**
- Hierarchy shows each group as a folder under its floor, with its blocks inside; rename by double-click.
- Group inspector: name, block count, Select blocks, Ungroup, Delete group (keeps blocks), Delete with blocks.
- Copy/paste a group: pastes the blocks with a new group of the same name (" 2" if taken).

**Undo**: every multi-block action is one `store.update`, so one Ctrl Z undoes it.

## Visitors

Groups are an editing tool and are invisible to visitors, with one possible later use: a group can
become an "area" in search ("Food court" lists its places). Leave for plan 02/03.

## Build order

1. Selection as a list in the store; hierarchy and scene highlight many; Delete/Duplicate/Copy work on all.
2. Multi-block inspector (shared fields, mixed values) and paste properties onto all.
3. Moving a multi-selection with the gizmo and arrow keys; box select.
4. Groups: model, save/validate, hierarchy folders, Ctrl G / Ctrl Shift G, group copy/paste.
