import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import * as repo from './db.ts';
import { parseMap } from './validate.ts';

export const app = new Hono().basePath('/api');

app.use('*', bodyLimit({ maxSize: 2 * 1024 * 1024 }));
app.onError((err, c) => c.json({ error: err.message }, 400));

app.get('/maps', (c) => c.json(repo.listMaps()));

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

app.delete('/maps/:id', (c) =>
  repo.deleteMap(c.req.param('id')) ? c.body(null, 204) : c.json({ error: 'Map not found' }, 404),
);
