# 07 · Layout tree: result

Plan: [plan.md](plan.md). Demo: "Demo Lantern Quay", `/v/demo-lantern-quay`. Built 2026-12-18.

## What was built

- **"Site" is now "Layout" (step 1).** Every editor string (hierarchy, floor switcher, inspector, badges)
  says "Layout". The visitor page is unchanged and never says "layout".
- **Stands on (step 2).** A building has an optional `standsOn`: the layout floor it belongs to in the
  tree. The inspector has a "Stands on" select. `buildingLayout(map, building)` returns it, or works it out
  as before (the layout floor at the building's elevation, else the lowest one).
- **Hierarchy tree (step 3).** Layout levels are the top groups. Each one lists its buildings first (each
  with its floors), then its own blocks. Dragging a building onto another layout level moves it there (sets
  `standsOn` and the elevation in one `store.update`, so one Ctrl Z undoes it).
- **Floor switcher (step 4).** The bottom bar shows the same tree: Layout · Quay → Harbour Market → B1 / G / 1F.
- **Focus on a layout level (step 5).** Editing a layout level shows its buildings at 35 % and the other
  layout levels at 6 %, with no tags or names, and clicks only reach the focused level.
- **Test map (step 6).** "Test · Plan 07: layout tree" (`/v/test-plan-07-layout-tree`): two layout levels,
  three buildings, one building that is the only way between the levels. Routes checked in a script and in
  the browser.
- **Maps page (step 7).** The map button in the top bar opens a full-screen Maps page: a card per map with
  an angled preview drawn from the map's data in its theme colours, the open map marked "Open", a search
  box, Recent / A–Z sort and "New map". A card's ⋯ menu has "Archive". Archived maps sit under an
  "Archived" tab with "Restore", "Delete now" and "Delete all now", and are deleted for good 30 days after
  archiving. The old map menu and "Delete this map" are gone.
- **Demo (step 8).** "Demo Lantern Quay": a harbour quarter with two layout levels.
  - **Quay** (street level) holds Harbour Market (B1, G, 1F), Lantern Hotel (G, 1F, 2F) and Ferry House (G),
    plus Boat Hire, Fish Steps Café, a Lantern Kiosk and the "Quay map" screen.
  - **Concourse** (underground, level −1) holds Station Hall (G, `standsOn` Concourse), Night Noodles,
    Umbrella Stand, Harbour News and the "Concourse map" screen.
  - The levels join two ways: the Concourse escalator and stairs, and Harbour Market, whose G opens onto the
    Quay and whose B1 opens onto the Concourse. It is listed once, under Quay.

- **Play mode laid out like the visitor page (asked 2026-12-18, after step 8).** In the editor's Play
  mode the floors are a row of pill buttons at the bottom right, lowest floor first, like the visitor page.
  The Wayfinding panel (From / To) floats as a card at the bottom left over the map, and the right column
  closes while playing; it comes back on Stop. The hint line moves to the top. On phones the Wayfinding
  panel stays the bottom sheet and the floor pills sit just above it. Built by agy Gemini Helium (High).
- **Floor pills grouped by building (asked 2026-12-19).** On the visitor page and in Play the row has one
  pill per layout level, followed by the buildings that stand on it, instead of one pill per floor. A building
  with several floors opens a list of its floors above its pill (top floor first, each with its eye). The
  list's height is capped: half the map at most, and it stays below the top bar; it scrolls inside. Picking
  a floor, Escape or a tap outside closes it. The pill then reads "Harbour Market · G". A building with
  one floor is a plain pill. The Edit mode floor menu is unchanged (`ui/floorToggle.ts`, `style.css`).
  Built by agy Gemini Helium (High).

## Where it lives (paths relative to `poc/`)

- Model: `Building.standsOn` (`src/core/types.ts`, `server/validate.ts`, `server/db.ts`, inspector);
  `buildingLayout` in `src/core/buildings.ts`; the tree in `src/core/tree.ts`.
- `src/ui/hierarchy.ts` (tree, drag a building to a layout level), `src/ui/floorToggle.ts` (switcher),
  `src/scene/mapView.ts` (fading).
- Maps page: `src/ui/mapsPage.ts`, `src/ui/mapPreview.ts`; `src/ui/toolbar.ts` (map button);
  archive routes in `server/api.ts` and `server/db.ts` (`archiveMap`, `purgeArchived`, `deleteArchived`).
- `src/core/walkways.ts`: Tidy only keeps a building's footprint clear on the layout level it stands on or
  has a floor at.
- Demo: `server/lanternSeed.ts`.

## Decisions (as built)

- Name: **Layout**. Demo floors named "Site" keep that name; it is map data, not editor text.
- Other layout levels are **shown faded** when one is focused; clicks reach only the focused level.
- A building with doors on two layout levels is **listed once**, under its "Stands on" level.
- A layout level lists its **buildings first, then its blocks** (on Demo Oasis the hotel sat under ~210 blocks).
- Links still cross the tree (skybridges, a building opening onto two levels); routes did not change.
- Maps page: previews are **drawn on the page** from each map's data (no stored images, no database change
  for them), sort is **most recent first** with A–Z, search filters by name.
- **Archive instead of delete** in the editor, kept 30 days, checked when the server starts and when the
  maps list loads. Archiving leaves the publish state as it is. Database: one added column `maps.archived_at`.
- Found while building the demo: **Tidy walkways cleared every building's footprint on every layout level**,
  so a building on the Quay blanked walkway on the Concourse below. Tidy now clears only for buildings that
  stand on that level or have a floor at its height. All earlier demos are unchanged by this (checked).
- Demo Oasis was split into "Oasis mall" and Palm Court Hotel while testing the tree (`oasisSeed.ts` matches).

## Checks

- `npm run typecheck` and `npm run build` pass.
- Demo Lantern Quay: 0 problems, 73 blocks. Quay map → Platforms 50.7 m (escalator down);
  Quay map → Roof Terrace 27.9 m step-free (hotel lift); Concourse map → Chart Room 35.1 m step-free (up
  through Harbour Market); Night Noodles → Fish Counter 20.0 m.
- Browser, public URL: the visitor page shows 26 places and never says "layout"; the editor tree shows Quay →
  Harbour Market / Lantern Hotel / Ferry House and Concourse → Station Hall; no console errors.
- Maps page: search, sort, archive, restore, delete now and the 30-day clean-up were checked on throwaway maps
  (since deleted).
- Not checked by hand: a real fold phone (only a narrow desktop window).

## Left for later

- Previews skip labels and the walls drawn round a building floor.
- A map archived while it is open has no "Back to map" on the Maps page; pick another map.
- From earlier: shorter Oasis mall floor names, and an outdoor layout level for Demo Oasis (not asked yet).
- The 9 overlapping blocks in Demo Oasis (plan 06) are still there.
