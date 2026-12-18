# 07 · Layout tree: layout levels hold their buildings, buildings hold their floors

Status: Planned (asked 2026-12-18). Not started. Open questions below need answers before step 1.

## Goal

Make a map easier to read and work on by showing it as one tree, with the layout at the top:

```
Layout · Ground
  blocks on the layout (walkways, plaza, kiosks…)
  Building A
    G · 1F · 2F
  Building B
    G · 1F
Layout · Underground concourse
  blocks
```

1. **"Site" becomes "Layout"** everywhere in the editor (hierarchy, bottom bar floor switcher, inspector,
   badges). The visitor page keeps plain place names and never says "layout".
2. **Buildings sit under the layout level they stand on** in the hierarchy and in the floor switcher,
   instead of being listed beside the layout floors.
3. **Focus on one layout level.** Picking a layout level shows that level with its buildings (their floors
   above it as now), and dims or hides the other layout levels. Picking a building floor works as today.
4. **Each layout level can hold many buildings, and a map can have many layout levels** (street and
   underground, a mall's ground and deck levels). This already works in the data; the tree makes it visible.

## How it fits the model

Today a map already has layout floors (floors with no `buildingId`) and buildings with their own floors.
A building is not tied to a layout level: it stands at `elevation`, and its ground floor joins the
layout floor at the same height through its entrance doorway (`withEntrances`, plan 05).

- **One new, optional building field:** `standsOn?: string` — the layout floor the building belongs to in
  the tree. Absent = worked out as today (the layout floor at the building's elevation, else the lowest
  one), so old maps load unchanged. Four places as usual: `types.ts`, `validate.ts` (must name a layout
  floor, else dropped), `db.ts` (stored only when set), the inspector (a "Stands on" select).
- **Not a strict tree.** Links still cross the tree: a skybridge between two buildings, stairs from a
  building down to the underground level, a building on a slope with doors on two levels. Routes do not
  change.
- **No separate layouts inside one map.** Two areas that never connect are two maps. Connected areas at
  different heights are layout levels of one map.

## Build order

1. Rename "Site" to "Layout" in editor text (no data change). Check every string with a grep; the
   visitor page is untouched.
2. `standsOn` field (types, validate, db, inspector "Stands on" select) and a helper
   `buildingLayout(map, building)` that returns the field or the worked-out level.
3. Hierarchy: layout levels as top groups, each with its blocks and then its buildings (each building
   with its floors). Drag a building onto another layout level to move it there (sets `standsOn` and the
   building's elevation to that level, one `store.update`).
4. Floor switcher in the bottom bar: the same tree (Layout · Ground → buildings → floors).
5. Focus on a layout level: the scene shows that level and its buildings; other layout levels fade.
6. Test map "Test · Plan 07: layout tree" (two layout levels, three buildings, one building reached from
   both levels), route checks, browser check on the public URL.
7. Demo map and `result.md`.

## Open questions

1. Name: "Layout" for the top level? Other plain options: "Ground", "Area", "Site".
2. When a layout level is focused, should the other layout levels be hidden, or shown faded?
3. A building with doors on two layout levels: list it under the lower level only, or under both?
4. Fold this into plan 06 (builder mode), or build it as its own plan before or after 06?
