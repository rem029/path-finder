import './env.ts';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as repo from './db.ts';
import { parseMap } from './validate.ts';
import { authApp, meApp } from './authRoutes.ts';
import { seedAccounts } from './accountSeed.ts';
import { requireUser, sameOrigin } from './guard.ts';
import type { AppEnv } from './guard.ts';

seedAccounts();

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', bodyLimit({ maxSize: 2 * 1024 * 1024 }));
app.use('*', sameOrigin);
app.onError((err, c) => c.json({ error: err.message }, err instanceof repo.HttpError ? err.status : 400));

app.route('/auth', authApp);
app.route('/me', meApp);

app.use('/maps', requireUser);
app.use('/maps/*', requireUser);

/** Refuses maps owned by someone else with 404, the same as a missing map. */
function ownMap(c: Context<AppEnv>, id: string): void {
  if (repo.mapOwner(id) !== c.get('user').id) throw new repo.HttpError(404, 'Map not found');
}

app.get('/maps', (c) => c.json(repo.listMaps(c.get('user').id)));

// Images for places: raw body, sniffed and size-limited server-side.
app.post('/maps/:id/images', async (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  const data = new Uint8Array(await c.req.arrayBuffer());
  return c.json({ id: repo.saveImage(id, data) }, 201);
});

// Font files for a map's theme: raw body, sniffed and size-limited server-side.
app.post('/maps/:id/fonts', async (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  const data = new Uint8Array(await c.req.arrayBuffer());
  return c.json({ id: repo.saveFont(id, data) }, 201);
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
  return c.json(repo.createMap(name, c.get('user').id), 201);
});

app.get('/maps/:id', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  const map = repo.getMap(id);
  return map ? c.json(map) : c.json({ error: 'Map not found' }, 404);
});

app.put('/maps/:id', async (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  if (!repo.getMap(id)) return c.json({ error: 'Map not found' }, 404);
  const map = parseMap(id, await c.req.json());
  return c.json(repo.saveMap(map));
});

app.get('/maps/:id/publish', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  const info = repo.getPublishInfo(id);
  return info ? c.json(info) : c.json({ error: 'Map not found' }, 404);
});

app.post('/maps/:id/publish', async (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  const body = (await c.req.json().catch(() => ({}))) as { slug?: unknown };
  const info = repo.publishMap(id, typeof body.slug === 'string' ? body.slug : undefined);
  return info ? c.json(info) : c.json({ error: 'Map not found' }, 404);
});

app.delete('/maps/:id/publish', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  repo.unpublishMap(id);
  return c.body(null, 204);
});

/** Read-only visitor endpoint: the published snapshot only, never the editable map. */
app.get('/public/:publishId', (c) => {
  const map = repo.getPublished(c.req.param('publishId'));
  return map ? c.json(map) : c.json({ error: 'This map is not published' }, 404);
});

app.post('/maps/:id/archive', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  return repo.archiveMap(id, true) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404);
});

app.delete('/maps/:id/archive', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  return repo.archiveMap(id, false) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404);
});

// Registered before /maps/:id so ':id' does not swallow 'archived'.
app.delete('/maps/archived', (c) => c.json({ deleted: repo.deleteArchived(c.get('user').id) }));

app.delete('/maps/:id', (c) => {
  const id = c.req.param('id');
  ownMap(c, id);
  return repo.deleteMap(id) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404);
});
