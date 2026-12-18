import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as repo from './db.ts';
import { parseMap } from './validate.ts';

export const app = new Hono().basePath('/api');

app.use('*', bodyLimit({ maxSize: 2 * 1024 * 1024 }));
app.onError((err, c) => c.json({ error: err.message }, err instanceof repo.HttpError ? err.status : 400));

app.get('/maps', (c) => c.json(repo.listMaps()));

// Images for places: raw body, sniffed and size-limited server-side.
app.post('/maps/:id/images', async (c) => {
  const data = new Uint8Array(await c.req.arrayBuffer());
  return c.json({ id: repo.saveImage(c.req.param('id'), data) }, 201);
});

// Font files for a map's theme: raw body, sniffed and size-limited server-side.
app.post('/maps/:id/fonts', async (c) => {
  const data = new Uint8Array(await c.req.arrayBuffer());
  return c.json({ id: repo.saveFont(c.req.param('id'), data) }, 201);
});

app.get('/images/:id', (c) => {
  const img = repo.getImage(c.req.param('id'));
  if (!img) return c.json({ error: 'Image not found' }, 404);
  return c.body(img.data as Uint8Array<ArrayBuffer>, 200, {
    'Content-Type': img.mime,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
  });
});

app.post('/maps', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'Untitled map';
  return c.json(repo.createMap(name), 201);
});

app.get('/maps/:id', (c) => {
  const map = repo.getMap(c.req.param('id'));
  return map ? c.json(map) : c.json({ error: 'Map not found' }, 404);
});

app.put('/maps/:id', async (c) => {
  const id = c.req.param('id');
  if (!repo.getMap(id)) return c.json({ error: 'Map not found' }, 404);
  const map = parseMap(id, await c.req.json());
  return c.json(repo.saveMap(map));
});

app.get('/maps/:id/publish', (c) => {
  const info = repo.getPublishInfo(c.req.param('id'));
  return info ? c.json(info) : c.json({ error: 'Map not found' }, 404);
});

app.post('/maps/:id/publish', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { slug?: unknown };
  const info = repo.publishMap(c.req.param('id'), typeof body.slug === 'string' ? body.slug : undefined);
  return info ? c.json(info) : c.json({ error: 'Map not found' }, 404);
});

app.delete('/maps/:id/publish', (c) => {
  repo.unpublishMap(c.req.param('id'));
  return c.body(null, 204);
});

/** Read-only visitor endpoint: the published snapshot only, never the editable map. */
app.get('/public/:publishId', (c) => {
  const map = repo.getPublished(c.req.param('publishId'));
  return map ? c.json(map) : c.json({ error: 'This map is not published' }, 404);
});

app.post('/maps/:id/archive', (c) =>
  repo.archiveMap(c.req.param('id'), true) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404),
);

app.delete('/maps/:id/archive', (c) =>
  repo.archiveMap(c.req.param('id'), false) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404),
);

// Registered before /maps/:id so ':id' does not swallow 'archived'.
app.delete('/maps/archived', (c) => c.json({ deleted: repo.deleteArchived() }));

app.delete('/maps/:id', (c) =>
  repo.deleteMap(c.req.param('id')) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404),
);
