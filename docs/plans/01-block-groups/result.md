# 01 · Block groups: result

Plan: [plan.md](plan.md). Demo: "Demo food hall", `/v/demo-food-hall`.

## Decisions (as built)

- Box select is Shift-drag on the floor (walkways are skipped so a box doesn't grab the whole hall).
- Hiding a group only affects the editor; visitors always see every block.
- Clicking a grouped block in the scene selects its group; a second click (or Alt-click) picks the block.
- Shift or Ctrl-click adds or removes blocks; in the hierarchy Shift-click selects a range.
- Ctrl A selects every block on the active floor; arrow keys nudge (Shift: 5 cells).
- Copying a whole group and pasting makes a new group ("Food court 2") on the active floor.
