# path-finder (Wayfinder): notes for Claude

Multi-floor map builder with way finding: an editor to lay out floors and blocks (rooms, walkways, stairs,
escalators, screens, markers), and a public visitor page that finds routes across floors.
`docs/` at the repo root is the planning folder: plans, decisions and other project docs, shared by every
part of the repo (not only `poc/`). Read `docs/plans/README.md` first. Host context: `/config/CLAUDE.md`.

## Rules from the user
- **Plan first, in `docs/`.** Bigger changes get a numbered folder `docs/plans/<number>-<name>/` with `plan.md`
  (goal, how it fits the model, build order, open questions) and a row in the README index before any code.
  Ask before starting each plan. When a plan is built, set its status in `plan.md`, write `result.md`
  (what was built, "Decisions (as built)", the demo) and publish a demo map for it.
- **KISS.** Straightforward and easy to debug. No abstraction for its own sake; some duplication is fine
  if each file stays readable. Explicit over clever, small modules, typed contracts at boundaries.
- **Editor = a minimal Unity**: scene camera (orbit, pan, fly, focus), hierarchy, inspector, gizmos,
  Play = way finding. It must stay easy to use. Don't add features beyond blocks, floors and way finding
  without asking.
- **Visitors come first**: mobile-first, plain words, nothing editor-only on the visitor page.
- UI text is short and plain. Say what something does, not how it works.
- Design reviews and polish go through the impeccable plugin (snapshots in `poc/.impeccable/`, not in git).
- **Remind about context**: after finishing a feature or plan step in a long session, end the reply with
  one line: `/compact` when the next work is related, `/clear` (after committing or noting the state in
  `docs/` or memory) when switching to something unrelated. When there is a next step or stage, the same line
  gives the exact prompt to type afterwards, e.g. `` `/compact`, then say "proceed step 4" ``.
- Commit only when asked. Branch off `main` first; `main` changes reach GitHub through PRs.
- Demo content is made up: no real brands, people or places, and no recreations of existing products.

## Who builds: agy builds, Claude plans, reviews and tests
- **agy is the builder.** Claude writes the plan, splits it into small self-contained tasks and hands each
  one to `mcp__agy-bridge__delegate` (`cwd` = this repo, a complete prompt with the files, the exact change
  and the rules from this file that apply). Use `follow_up` with the session_id for fixes. Claude does not
  write the feature code itself, apart from small fixes found in review.
- **Claude checks every agy output; never trust it unchecked:** read `git diff`, check it against the plan
  and these rules (KISS, security, add-only migrations, one `store.update` per change), run
  `npm run typecheck` / `npm run build` and a real check in the app (public URL). Send problems back via
  `follow_up`. Report a task as done only after it passes.
- **Models: top models first, Gemini when they run out.** Pass `model` explicitly: `claude-opus-5-5-high`,
  then `claude-sonnet-5-5-high`, then `gemini-4-neon-high` → `gemini-4-hydrogen-high` →
  `gemini-4-carbon-high`. Move to the next on quota or rate-limit errors (`agy models` lists them). Say in
  the reply which model built each task.
- Never send `.env`, `data/*.db*`, `public/media/` or other secrets to agy. Git stays with Claude.

## Security (this server is public)
- The dev server listens on `0.0.0.0:3025` → https://c.app.rem029.com. Anything it serves is public.
- The editor needs a sign-in (plan 09). Every `/api/maps*` route goes through `requireUser`, and a map that
  isn't yours answers 404 (`ownMap` in `server/api.ts`). New map routes must do both. Writes from a
  foreign `Origin` get a 403. Still never put secrets or debug endpoints in the editor.
- Accounts: the server stores only hashes (scrypt passwords, sha256 session and link tokens). Links in
  emails use `APP_URL` from `.env`, never the Host header. Forgot and resend never reveal whether an
  account exists.
- Visitors only ever get the published snapshot (`/api/public/:publishId`), never the editable map or its id.
- Every map that reaches the server goes through `server/validate.ts` (`parseMap`): coerce, clamp and drop
  unknown values. Links are http(s) only (`safeUrl`), images only our own (`isMediaSrc`), uploads are
  sniffed by magic bytes. Untrusted text is rendered with `textContent` (the `h()` `text` prop), never `html`.
- Never commit `.env`, `data/*.db*` or `public/media/`.

## Layout (all code lives in `poc/`)
- Stack: Vite + vanilla TypeScript + three.js. A Hono API runs inside the Vite process (`vite.config.ts`
  mounts `server/api.ts` on `/api/*`). SQLite through `node:sqlite`. Node runs `.ts` directly.
- `src/core/`: `types.ts` (the data model: `MapData` → `floors[]`, `blocks[]`; type defaults and helpers
  such as `visitorRole`, `isDestination`), `store.ts` (editor state, selection, undo, clipboards, actions),
  `pathfinder.ts` (A* over per-floor cell grids, joined by linked stairs and escalators; builds the
  directions), `blockShape.ts` / `shape.ts` / `ring.ts` (block and floor outlines), `slug.ts` (link names),
  `walkways.ts` (gaps and walkway under blocks, for Tidy walkways), `theme.ts` (per-map themes), `api.ts` (fetch client).
- `src/scene/`: `mapView.ts` (meshes, labels, highlight, `pickables()`), `editorTools.ts` (picking,
  drawing, gizmo), `viewport.ts`, `cameraController.ts`, `routeView.ts`, `viewCube.ts`.
- `src/ui/`: `inspector.ts` (right panel), `hierarchy.ts`, `playPanel.ts` (Play panel and the visitor
  "Where to?" sheet), `toolbar.ts`, `palette.ts`, `shortcuts.ts`, `fields.ts` (bound form controls),
  `dom.ts` (`h()`, icons, toast). `style.css` holds every style.
- `server/`: `api.ts` (routes), `db.ts` (tables and add-only migrations; extra block fields go in the JSON
  `form` column via `formJson`), `validate.ts`, `seed.ts` + `*Seed.ts` (demo maps), `media.ts`, `prod.ts`, `auth.ts` + `guard.ts` + `authRoutes.ts` (accounts, sessions, `/api/auth/*`, `/api/me*`), `mail.ts`, `env.ts`, `accountSeed.ts`.
- `src/main.ts`: `/v/<publishId>` (optionally `/v/<publishId>/<screen>`) opens the read-only visitor view;
  anything else opens the editor.

## Adding to the model
- A new block or map field touches four places: `types.ts` (with a doc comment), `validate.ts` (limits),
  `db.ts` `formJson` (store only when set), and the inspector. Old maps must load unchanged: absent = old
  behaviour.
- Database migrations only add (new tables or columns, never drop or rename).
- Every editor change goes through one `store.update` so a single Ctrl Z undoes it.

## Run / debug
- Dev server: tmux session `wayfinder`, `npm run dev` in `poc/` (port 3025, HMR through the public URL).
  Changing `server/*.ts` restarts it by itself. Check the port with `netstat -ltnp` before starting another.
- `npm run typecheck` (in `poc/`) before calling something done; `npm run build` for a production build.
- Quick logic checks: a script in the scratchpad that imports `server/*Seed.ts`, `server/validate.ts` and
  `src/core/pathfinder.ts` and prints routes (`node script.ts`).
- Demo maps are seeded only into an empty DB. To add one to the running app: `POST /api/maps` →
  `PUT /api/maps/:id` with the map → `POST /api/maps/:id/publish {slug}` (via `http://127.0.0.1:3025/api`).
- Demo media (logos, photos with credits) lives in `public/media/` with `manifest.json`
  (`"<map name>::<label>"` → files), not in git. Reuse existing licensed photos; keep their credits.
- Browser checks: use the public URL. The editor keeps the open map in localStorage `wayfinder:map`;
  put the user's value back after a test, and sign out of any account you signed into (the session cookie).
- Accounts for testing: the seed accounts `demo@`, `noor@` and `theo@wayfinder.test` have their passwords in
  `poc/.env`. Claude must not type them into the public site; check signed-in flows through the API
  (curl or `fetch` with the `wf_session` cookie), and leave the browser part to the user. Emails go
  to Mailpit (its API takes the SMTP login from `.env`). Checks: `npm run check:auth`, `check:api`,
  `check:seed` and `check:mail`.
- Test new features on their own map, never on the user's maps: create one (`POST /api/maps`) and name it
  after what it tests, e.g. `Test · Plan 03 step 4: walls & elevators`. Keep it so the user can open it,
  and say its name in the reply.

## Demos (published)
`/v/demo-office`, `/v/demo-mall`, `/v/demo-theme-park`, `/v/demo-oasis`, `/v/demo-food-hall` (plan 01: groups),
`/v/demo-souq` (plan 02: details on every block), `/v/demo-build-helpers` (plan 04: tidy walkways, Show menu),
`/v/demo-riverside-campus` (plan 03: buildings, walls, lifts, entrances and a skybridge),
`/v/demo-crescent-lane` (plan 05: shops turned along a curved lane, a building turned 25° with one entrance doorway),
`/v/demo-builder-yard` (plan 06: every block placed with snap and the fit check, moved doors on walled rooms, 0 problems),
`/v/demo-lantern-quay` (plan 07: two layout levels, Quay and an underground Concourse, each holding its buildings; Harbour Market opens onto both),
`/v/demo-copperleaf-studios` (plan 08: L, T, figure-8, ring and turned rooms, a walkway and a planter, all made with Merge; walled rooms with doors on the inner corner and at the foot of the T).

## Next
Plan order: 01 groups (done) → 02 details (done) → 04 build helpers (done) → 03 multiple buildings (done) → 05 place and turn blocks (done) → 06 builder mode (done) → 07 layout tree (done) → 08 merge blocks (done) → 09 user accounts (done) → 10 map MCP (planned, needs 09).
See `docs/plans/README.md` for the status of each.
