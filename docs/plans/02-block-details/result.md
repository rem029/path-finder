# 02 · Details on every block: result

Plan: [plan.md](plan.md). Demo: "Demo souq", `/v/demo-souq`.

## Decisions (as built)

- Languages: later. One title and description per block for now.
- Closed connectors: a `closed` flag on stairs and escalators. Routes go around them right away, and
  a notice says why. If no route is left, the message says some connectors are closed.
- Any block can carry a `notice` (≤ 120 characters). Visitors see it as a warning on the card, and on
  a connector it is also shown in the directions step.
- Only rooms and markers can be places. Other blocks are Info only or Hidden. With nothing chosen,
  walkways, obstacles and connectors become Info only once they have any details.
- Directions name a walkway ("Walk 30 m along Palm Promenade") when it has a label, is Info only, and
  covers at least 40% of that walk (and at least 4 cells).
- The Details section is folded for non-place blocks until they have details.
- "Copy with details" is a button next to Copy properties, with no shortcut. Pasting replaces the
  target's details. Uploaded logos are dropped when pasting into another map.
- Multi-select: the Details section sets visitors and notice on every selected block. Everything
  else goes through Copy with details → Paste properties.
- Extra details: rows are reordered with up/down buttons instead of drag. Empty rows are dropped on save.
