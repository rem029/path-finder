# 10 · Map MCP: let an AI build and edit maps, and see them

Status: Planned (2026-12-23), all questions answered. Needs plan 09 first.

## Goal

An MCP server that lets an AI assistant (Claude or another) build a whole map on its own:

- create maps, floors and buildings;
- add, change, turn, merge and delete blocks;
- tidy walkways, check problems, try routes, publish;
- **take screenshots** to see what it made and fix it.

It works on the signed-in user's own maps, with the same rules as the editor.

## How it fits the model

- **Same rules as the editor:**
  - Every change goes through the existing core code: `merge.ts`, `walkways.ts` (Tidy), `checks.ts`,
    `pathfinder.ts`, `placement.ts` (fit check).
  - The result is saved through `validate.ts` `parseMap` like any other save. The MCP has no rules of
    its own.
- **Where it runs:** at `/mcp` on the same server (Streamable HTTP), so any MCP client can use it from
  the public URL.
- **Auth:** an **API key** each user makes in their settings (plan 09).
  - A new add-only table `api_tokens` holds `id`, `user_id`, `name`, `token_hash`, `created_at`,
    `last_used_at` and `revoked_at`.
  - The token is shown once; it can be named and revoked.
  - The MCP only sees that user's maps.
- **No clash with an open editor:**
  - Today the editor saves the whole map.
  - Saves get a version check: the editor sends the `updated_at` it loaded, and the server answers 409
    when it's out of date.
  - On a 409 the editor reloads the map and says "This map was changed elsewhere".
  - The MCP does the same, so neither side silently overwrites the other.
- **Words the AI can use:**
  - Blocks are found by id or by label.
  - Tools take cells (x, y, w, h), like the inspector.
  - Answers are short summaries instead of the whole JSON: block counts, problems with their places,
    route lengths.

## Tools (first set)

| Tool | Does |
|---|---|
| `list_maps`, `get_map` | Your maps; a summary of one map (floors, buildings, blocks with ids, labels, boxes and shape). |
| `create_map`, `rename_map`, `archive_map` | Map-level actions. |
| `add_floor`, `add_building`, `update_floor`, `update_building` | Layout levels, buildings and their floors. |
| `add_blocks`, `update_blocks`, `delete_blocks` | Many blocks per call (type, box, shape, rotation, label, details, walls, links). Each block is fit-checked, and the answer lists what was placed and what wasn't, with the reason. |
| `merge_blocks` | Same as Merge in the editor. |
| `tidy_walkways` | Same as Tidy. |
| `check_map` | The problems list from `checks.ts`. |
| `find_route` | From/to by label, with a step-free option; answers the length and directions. |
| `publish_map` | Publish or update, and return the `/v/...` link. |
| `screenshot` | A PNG of the map, see below. |

## Screenshot

`screenshot(mapId, view = top | angle | route, floor?, from?, to?)` returns a PNG image that the AI can
look at.

- *Suggested:* render the real page in headless Chromium (Playwright). Open the editor's scene for that
  map and floor with a read-only "capture" flag, wait for the scene, and screenshot it. The AI then sees
  exactly what people see, including routes.
- **Cost:** Playwright and Chromium are about 150 MB. They are installed under `/config`, so a container
  update keeps them.
- **The capture page needs the user's session:** the MCP makes a short-lived one for its own
  browser and never shows it.

## Build order

1. Version check on map saves (server, editor and a 409 message), with a check script.
2. `api_tokens` and an "API keys" section in the user's settings to make, name and revoke keys.
3. `/mcp` with the SDK and the map tools (`list_maps` … `publish_map`) on top of the core code.
   A check script drives the tools through an in-process client and builds a small map end to end.
4. `screenshot` with Playwright and the capture view.
5. A real run: an AI client with a token builds a new demo map from one prompt, checks it with screenshots,
   fixes its problems and publishes it. That map is the plan's demo.
6. `result.md`, the README row, and CLAUDE.md (how to connect a client, security notes).

## Open questions

1. **New packages:**
   - `@modelcontextprotocol/sdk`, the official MCP SDK, which needs `zod`;
   - `playwright`, for screenshots.

   OK to add both?
2. **Where should the MCP run?**
   *Suggested:* `/mcp` on the public server with a token, so cloud AI clients can reach it.
   A local stdio version can come later if wanted.
3. **How should screenshots be made?**
   - **a)** The real 3D view in headless Chromium (suggested, ~150 MB).
   - **b)** A light top-down drawing made on the server with no browser, cheaper but not the real look.
4. **How much should a token allow?**
   *Suggested:* full access to that user's maps, but no account changes.
   Later, a read-only token or a token for one map only.

## Answers (2026-12-23)

1. **Packages:** OK to add the MCP SDK (with zod).
2. **Where it runs:** `/mcp` on the public server. Each user makes their API key in their settings.
3. **Screenshots:** option a, drawn on the server, with no browser.
   - Keep the images small: just clear enough for an AI to read the labels and judge the layout.
   - At most about 1024 px on the long side, in a few flat colours, saved as a compressed PNG (palette
     PNG) or as WebP if resvg's output is too large.
   - Aim for under ~100 KB an image.
   - The tool takes an optional `size` (small / medium), with medium as the default.
4. **What a key can do:** full access to that user's maps, including every block, floor, building and map
   setting. No account changes.

## Screenshot (light), replacing the Playwright idea

- **a) Drawn on the server (chosen).**
  - Reuse the Maps page preview's drawing (`src/ui/mapPreview.ts`), split so it can output SVG.
  - Add a top-down view per floor with labels and the route line.
  - Turn the SVG into a PNG with `@resvg/resvg-js` (a few MB, no browser).
  - Not the real 3D scene, but it shows shapes, labels, problems and routes, which is what the AI needs.
- **b) Ask an open editor tab.** If the user has the map open, the server asks that tab for a picture of
  its real 3D view. Nothing to install, but it only works while a tab is open.
- **c) Both:** a) always, and b) when a tab happens to be open.
