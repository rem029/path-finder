# 07 · Layout tree: layout levels hold their buildings, buildings hold their floors

Status: Done (2026-12-18, branch `plan-07-layout-tree`). Steps 2–5, 7 and the demo seed built by agy Gemini Helium (High). See [result.md](result.md); demo "Demo Lantern Quay", `/v/demo-lantern-quay`.

## Goal

Make a map easier to read and work on by showing it as one tree, with the layout at the top:

```
Layout · Ground
  Building A
    G · 1F · 2F
  Building B
    G · 1F
  blocks on the layout (walkways, plaza, kiosks…)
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
3. Hierarchy: layout levels as top groups, each with its buildings first and then its blocks (each building
   with its floors). Drag a building onto another layout level to move it there (sets `standsOn` and the
   building's elevation to that level, one `store.update`).
4. Floor switcher in the bottom bar: the same tree (Layout · Ground → buildings → floors).
5. Focus on a layout level: the scene shows that level and its buildings; other layout levels fade.
6. Test map "Test · Plan 07: layout tree" (two layout levels, three buildings, one building reached from
   both levels), route checks, browser check on the public URL.
7. Maps page (asked 2026-12-18): a page that lists every map as a card with an overall preview, like a
   design tool's file browser, opened from the map menu. Easy to scroll on a phone. Details (how previews are
   made, sort, search) are settled before building.
8. Demo map and `result.md`.

## Decisions (answered 2026-12-18)

1. Name: **Layout** ("Layout · Ground"). Demo floors named "Site" keep that name: it is map data, not editor text.
2. Focus on a layout level: the other layout levels are **shown faded**, and clicks only reach the focused level.
3. A building with doors on two layout levels is **listed once**, under its "Stands on" level (default: the lower one).
4. Plan 06 is done; this is its own plan.
5. In the hierarchy a layout level lists its buildings first, then its blocks (found on Demo Oasis: the hotel sat under ~210 blocks).
6. Until the maps page exists, the map menu's list scrolls on its own and opens at the current map; "New map"
   and "Delete this map" stay in view under it (hard to scroll on a fold phone with 34 maps).
7. Maps page (answered 2026-12-18):
   - **Preview**: drawn on the page from each map's data, angled like the ortho view (floors stacked by
     height, blocks as flat-coloured boxes in the map's theme colours, no labels). Always current; no database change for it.
   - **Sort**: most recently changed first (default), or A–Z.
   - **Search**: one box that filters by map name as you type.
   - **Opening it**: the map menu button in the top bar becomes **"Maps"** (back to the maps page). The page has
     **"New map"**. Tapping a card opens that map.
   - **No delete from the editor any more: archive.** A card's ⋯ menu has "Archive". Archived maps sit under an
     "Archived" tab with "Restore" and "Delete now" per map, plus "Delete all now". Archived maps are deleted
     for good 30 days after archiving (checked when the server starts and when the maps list loads).
     Archiving leaves the publish state as it is. Database: one added column `maps.archived_at` (add-only).
