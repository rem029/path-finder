# 02 · Details on every block

Status: Done (demo: "Demo souq", `/v/demo-souq`). What was built: [result.md](result.md)

## Goal

Any block can carry details, not only rooms and screens: a title, description, logo or icon, photos,
and a few extra fields. Examples:

- A walkway called "Palm Promenade" with a photo, shown when a visitor taps it or a route passes it.
- An escalator with "Closed for maintenance until 20 Dec".
- An obstacle that is really a fountain or a sculpture, with a description and photos.
- A marker for an ATM with opening hours and a phone number.

## Today

- Block fields: `label`, `brand`, `description`, `imageId` / `logo`, `photos`, `categoryId` (`types.ts`).
- The inspector shows the **Details** section only for rooms, markers and screens
  (`isStartPoint` in `inspector.ts`).
- Visitors can only look up places (`isPlace`: rooms and markers); the place card lives in `playPanel.ts`.

## Model

Keep the existing fields (they already fit every type) and add a small, open-ended part:

```ts
interface Block {
  /* existing: label, brand, description, imageId, logo, photos, categoryId */
  /** Extra details as label → value, e.g. "Opening hours" → "10:00–22:00". Shown in order. */
  info?: { label: string; value: string }[];
  /** Link to a website or menu (http/https only). */
  url?: string | null;
  /** Visitor visibility: 'place' = searchable destination, 'info' = tappable but not a destination, 'none'. */
  visitor?: 'place' | 'info' | 'none';
}
```

Defaults keep today's behaviour: rooms and markers are `place`; screens `info`; walkways, obstacles,
stairs and escalators `none` until they get details, then `info`.

Validation (`validate.ts`): at most 12 `info` rows, label ≤ 40 and value ≤ 200 characters; `url` must
parse as http(s) and is shown with `rel="noopener noreferrer"`. Stored in the same JSON `form`-style
column, or a new `details` column.

## Editor

- **Details** section for every block type, collapsed by default for walkways and obstacles.
- Fields: Title (the label), Brand, Description, Logo or icon, Photos, Extra details (add/remove rows,
  drag to reorder), Link.
- "Shown to visitors as": Place / Info only / Hidden (the `visitor` field), with a one-line explanation.
- Copy properties (Ctrl Shift C) gains a "with details" variant, so ten kiosks can share opening hours.
- Ties in with plan 01: editing details for a multi-selection sets them on all.

## Visitors

- Places stay as today (search, categories, routes).
- Info blocks: tapping shows the same place card without "Directions"; routes that pass an info block
  can mention it ("Walk along Palm Promenade").
- Connectors with a notice show it as a warning step in the directions ("North escalator: closed for
  maintenance"); later the route finder can skip closed connectors (a `closed` flag).
- Extra details render as a short definition list on the card; the link opens in a new tab.

## Build order

1. Model and validation (`info`, `url`, `visitor`); Details section for every type.
2. Visitor card for info blocks; extra details and link on all cards.
3. Directions mention named walkways and connector notices.
4. Copy details along with properties; multi-select editing (after plan 01).

## Open questions

- Do we want per-language titles and descriptions now, or later? (Doha audiences: English and Arabic.)
- Should "closed" on a connector change routes right away (route around it), or only show a notice?
